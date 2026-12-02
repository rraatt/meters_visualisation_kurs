"""Panel builders: call ElectricalAnalysisAPI and shape answers into chart-ready JSON.

Every builder returns a plain dict. The browser only draws; all joining,
aggregation and sweeps over parameters happen here so that other services can
consume the same view models through /api/v1/datasets/{id}/panels/{panel}.
"""
import asyncio
from collections import defaultdict
from datetime import datetime
from statistics import mean, median
from zoneinfo import ZoneInfo

QUALITY_PARAMS = ("window_end", "silence_hours", "frozen_ratio", "unit_ratio")
READING_PARAMS = ("meter_id", "start", "end")
MODELS = ("perceptron", "decision_tree", "svm", "knn", "naive_bayes")
ALPHAS = (0.0001, 0.001, 0.01, 0.1, 1.0)
RULE_COUNTS = (2, 3, 4, 5, 6)
RADII = (0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0)


def pick(params, names):
    return {name: params[name] for name in names if params.get(name) not in (None, "")}


def flag(value):
    return str(value).lower() in ("1", "true", "yes", "on")


def quantiles(values):
    """Tukey box statistics (fences at 1.5 IQR, clipped to observed values)."""
    ordered = sorted(values)
    n = len(ordered)

    def q(p):
        position = (n - 1) * p
        low = int(position)
        high = min(low + 1, n - 1)
        return ordered[low] + (ordered[high] - ordered[low]) * (position - low)

    q1, q2, q3 = q(0.25), q(0.5), q(0.75)
    iqr = q3 - q1
    lower = min(v for v in ordered if v >= q1 - 1.5 * iqr)
    upper = max(v for v in ordered if v <= q3 + 1.5 * iqr)
    outliers = [v for v in ordered if v < lower or v > upper]
    return {"q1": q1, "median": q2, "q3": q3, "lowerfence": lower, "upperfence": upper,
            "mean": mean(ordered), "count": n, "outlier_count": len(outliers)}


class PanelBuilder:
    def __init__(self, client, settings):
        self.api = client
        self.settings = settings
        self.tz = ZoneInfo(settings.timezone)

    def path(self, dataset_id, route):
        return self.api.dataset_path(dataset_id, route)

    async def _readings(self, dataset_id, params):
        rows, total = await self.api.all_readings(dataset_id, pick(params, READING_PARAMS))
        for row in rows:
            row["local"] = datetime.fromisoformat(row["interval_start"]).astimezone(self.tz)
        return rows, total

    # ------------------------------------------------------------------ consumption
    async def consumption(self, dataset_id, params):
        reading_filter = pick(params, READING_PARAMS)
        exclude = flag(params.get("exclude_suspect", "1"))
        summary, quality, regression, (rows, total) = await asyncio.gather(
            self.api.get_json(self.path(dataset_id, "readings/summary"), reading_filter),
            self.api.get_json(self.path(dataset_id, "readings/quality")),
            self.api.get_json_or_error(self.path(dataset_id, "readings/household-regression")),
            self._readings(dataset_id, params),
        )
        suspects = sorted(m["meter_id"] for m in (quality.get("unit_check") or {}).get("suspected_meters", []))
        excluded = suspects if exclude else []
        used = [row for row in rows if row["meter_id"] not in excluded]

        by_day = defaultdict(list)
        by_cell = defaultdict(list)
        by_meter = defaultdict(list)
        for row in used:
            day = row["local"].date().isoformat()
            by_day[day].append(row["energy_kwh"])
            by_cell[(day, row["local"].hour)].append(row["energy_kwh"])
            by_meter[row["meter_id"]].append(row["energy_kwh"])

        days = sorted(by_day)
        daily = [{"date": day, "total_kwh": sum(by_day[day]), "meter_hours": len(by_day[day]),
                  "mean_kwh": mean(by_day[day]), "max_kwh": max(by_day[day]), "min_kwh": min(by_day[day])}
                 for day in days]
        heatmap = {
            "days": days, "hours": list(range(24)),
            # mean energy per meter-hour: comparable even when a meter is silent part of the time
            "values": [[mean(by_cell[(d, h)]) if by_cell.get((d, h)) else None for h in range(24)] for d in days],
        }
        boxes = sorted(({"meter_id": meter, **quantiles(values)} for meter, values in by_meter.items()),
                       key=lambda box: box["median"])
        values = [row["energy_kwh"] for row in used]
        hourly_profile = []
        for hour in range(24):
            weekday = [r["energy_kwh"] for r in used if r["local"].hour == hour and r["local"].weekday() < 5]
            weekend = [r["energy_kwh"] for r in used if r["local"].hour == hour and r["local"].weekday() >= 5]
            hourly_profile.append({"hour": hour, "weekday_kwh": mean(weekday) if weekday else None,
                                   "weekend_kwh": mean(weekend) if weekend else None})
        return {
            "timezone": self.settings.timezone,
            "filters": reading_filter,
            "api_summary": summary,
            "readings_total": total,
            "readings_loaded": len(rows),
            "excluded_meters": excluded,
            "suspected_meters": suspects,
            "kpi": {
                "meter_count": len(by_meter), "reading_count": len(values),
                "total_kwh": sum(values), "median_kwh": median(values) if values else None,
                "days": len(days),
                "peak_day": max(daily, key=lambda d: d["total_kwh"])["date"] if daily else None,
            },
            "daily": daily,
            "heatmap": heatmap,
            "hourly_profile": hourly_profile,
            "histogram": {"values": values},
            "boxes": boxes,
            "regression": regression,
        }

    # ------------------------------------------------------------------ quality & inspection priority
    async def quality(self, dataset_id, params):
        thresholds = pick(params, QUALITY_PARAMS)
        quality, surface, (rows, _) = await asyncio.gather(
            self.api.get_json(self.path(dataset_id, "readings/quality"), thresholds),
            self.api.get_json("/v1/readings/inspection-priority/surface"),
            self._readings(dataset_id, {}),
        )
        meters = sorted({row["meter_id"] for row in rows})[: self.settings.max_priority_meters]
        window = {"window_end": params["window_end"]} if params.get("window_end") else {}
        priorities = await asyncio.gather(*(
            self.api.get_json_or_error(self.path(dataset_id, "readings/inspection-priority"),
                                       {"meter_id": meter, **window})
            for meter in meters))
        priority_rows = sorted((p for p in priorities if "error" not in p),
                               key=lambda p: -p["priority_score"])

        hours = defaultdict(int)
        days = set()
        for row in rows:
            day = row["local"].date().isoformat()
            days.add(day)
            hours[(row["meter_id"], day)] += row["interval_minutes"] / 60
        days = sorted(days)
        all_meters = sorted({row["meter_id"] for row in rows})
        completeness = {"meters": all_meters, "days": days,
                        "hours": [[round(hours.get((m, d), 0), 2) for d in days] for m in all_meters]}
        return {"report": quality, "surface": surface, "priorities": priority_rows,
                "completeness": completeness, "timezone": self.settings.timezone}

    # ------------------------------------------------------------------ customers
    async def customers(self, dataset_id, params):
        k = params.get("k", "4")
        churn_params = pick(params, ("min_support", "min_confidence"))
        segmentation, som, churn, pitfalls = await asyncio.gather(
            self.api.get_json_or_error(self.path(dataset_id, "customers/segmentation"), {"k": k}),
            self.api.get_json_or_error(self.path(dataset_id, "customers/som"), {"k": k}),
            self.api.get_json_or_error(self.path(dataset_id, "customers/churn-rules"), churn_params),
            self.api.get_json_or_error(self.path(dataset_id, "customers/pitfalls")),
        )
        if "error" not in segmentation:
            # assignments are 600+ rows the charts don't need; keep the counts only
            segmentation = {**segmentation, "assignments": len(segmentation["assignments"])}
        if "error" not in som:
            som = {**som, "maps": [self._som_map(m) for m in som["maps"]]}
        return {"segmentation": segmentation, "som": som, "churn": churn, "pitfalls": pitfalls}

    @staticmethod
    def _som_map(som_map):
        """Aggregate customers per SOM node: hit count and dominant k-means segment."""
        cells = defaultdict(lambda: defaultdict(int))
        for a in som_map["assignments"]:
            cells[(a["x"], a["y"])][a["segment_id"]] += 1
        hits = []
        for (x, y), segments in sorted(cells.items()):
            dominant = max(segments, key=segments.get)
            hits.append({"x": x, "y": y, "count": sum(segments.values()), "segment_id": dominant,
                         "purity": segments[dominant] / sum(segments.values())})
        return {"sigma": som_map["sigma"], "topographic_error": som_map["topographic_error"],
                "distance_map": som_map["distance_map"], "hits": hits}

    # ------------------------------------------------------------------ equipment
    async def equipment(self, dataset_id, params):
        route = self.path(dataset_id, "equipment/model-evaluation")
        audit, models, sweep = await asyncio.gather(
            self.api.get_json_or_error(self.path(dataset_id, "equipment/audit")),
            asyncio.gather(*(self.api.get_json_or_error(route, {"model": m}) for m in MODELS)),
            asyncio.gather(*(self.api.get_json_or_error(route, {"model": "perceptron", "alpha": a})
                             for a in ALPHAS)),
        )
        return {"audit": audit, "models": list(models),
                "alpha_sweep": [{"alpha": a, **r} for a, r in zip(ALPHAS, sweep)]}

    # ------------------------------------------------------------------ service cost (neuro-fuzzy)
    async def service(self, dataset_id, params):
        rules = int(params.get("rules", 3))
        cost_route = self.path(dataset_id, "service-cases/cost-model")
        clust_route = self.path(dataset_id, "service-cases/subtractive-clustering")
        models, clustering = await asyncio.gather(
            asyncio.gather(*(self.api.get_json_or_error(cost_route, {"rules": r}) for r in RULE_COUNTS)),
            asyncio.gather(*(self.api.get_json_or_error(clust_route, {"radius": r}) for r in RADII)),
        )
        by_rules = dict(zip(RULE_COUNTS, models))
        return {"selected_rules": rules, "selected": by_rules.get(rules),
                "rule_sweep": [{"rules": r, **m} for r, m in by_rules.items()],
                "radius_sweep": [{"radius": r, **c} for r, c in zip(RADII, clustering)]}

    PANELS = ("consumption", "quality", "customers", "equipment", "service")

    async def build(self, panel, dataset_id, params):
        return await getattr(self, panel)(dataset_id, params)
