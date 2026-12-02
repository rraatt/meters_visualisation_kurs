"""Generate a deterministic NDJSON demo dataset for ElectricalAnalysisAPI.

The bundled examples of the API contain one record of each kind, which is not
enough for segmentation, SOM, association rules, model evaluation or the cost
model. This script produces a synthetic dataset (contract v1.0) that exercises
every analytical route and deliberately plants the anomalies the API is meant
to detect, so that every dashboard panel has something to show:

* readings: hourly data, retransmissions, one silent meter, one frozen meter,
  one meter with a kWh/Wh scale error and one meter that reports in Wh;
* customer profiles: latent segments, churn driven by events and price
  (T-3), an IND_1985 meter type with inflated seasonality (T-2) and a
  district-level confounder between voltage deviation and losses (T-1);
* equipment: target leakage through ``work_order_opened`` (M-1), partial
  coverage of the history cohort (M-2) and load drift in prediction (M-3);
* service cases: non-linear cost with a few cases left without a cost.

Usage:
    python tools/generate_demo_dataset.py [output.ndjson] [--seed 42]

The dashboard service also imports it directly: POST /api/v1/datasets/demo.
"""
import argparse
import json
import math
import random
from datetime import datetime, timedelta, timezone
from pathlib import Path

KYIV = timezone(timedelta(hours=2))  # January: EET, no DST ambiguity
START = datetime(2026, 1, 5, tzinfo=KYIV)
DAYS = 14
DISTRICTS = ["Obolon", "Podil", "Pechersk", "Darnytsia", "Holosiiv"]


def iso(moment):
    return moment.isoformat(timespec="seconds")


# --------------------------------------------------------------------------- meters & readings
def hourly_shape(hour, weekend, business):
    if business:
        base = 0.35 + (1.0 if 8 <= hour < 19 and not weekend else 0.0)
        return base * (0.5 if weekend else 1.0)
    morning = math.exp(-((hour - 7.5) ** 2) / 3)
    evening = math.exp(-((hour - 19.5) ** 2) / 5)
    night = 0.25
    return night + 0.6 * morning + 1.0 * evening + (0.15 if weekend and 10 <= hour < 17 else 0)


def meters_and_readings(rng):
    meters, readings = [], []
    special = {"UA100007": "silent", "UA100011": "frozen", "UA100015": "scale", "UA100019": "wh"}
    for index in range(24):
        meter_id = f"UA1000{index + 1:02d}"
        business = index % 4 == 3
        heating = (index % 3 == 0) and not business
        tariff = "dual_zone" if index % 2 else "single"
        if business:
            tariff = "single" if index % 8 == 3 else "commercial"
        year = rng.randint(1975, 2022)
        meters.append({
            "record_type": "meter", "meter_id": meter_id,
            "customer_type": "small_business" if business else "household",
            "tariff": tariff, "electric_heating": heating, "connection_year": year,
            "years_connected": 2026 - year, "district": DISTRICTS[index % len(DISTRICTS)],
        })
        kind = special.get(meter_id)
        scale = (2.4 if business else 0.55) * (1.6 if heating else 1.0) * rng.uniform(0.8, 1.2)
        if tariff == "dual_zone":
            scale *= 0.92
        hours = DAYS * 24 - (80 if kind == "silent" else 0)
        frozen_values = [0.41, 0.42, 0.43]
        for step in range(hours):
            start = START + timedelta(hours=step)
            weekend = start.weekday() >= 5
            energy = scale * hourly_shape(start.hour, weekend, business) * rng.lognormvariate(0, 0.18)
            if kind == "frozen":
                energy = frozen_values[(step // 9) % 3]
            energy = round(energy, 4)
            unit = "kWh"
            if kind == "scale":
                energy = round(energy * 1000, 1)  # Wh values declared as kWh
            elif kind == "wh":
                energy, unit = round(energy * 1000, 1), "Wh"
            received = start + timedelta(hours=1, minutes=rng.randint(1, 12))
            row = {"record_type": "reading", "meter_id": meter_id, "interval_start": iso(start),
                   "interval_minutes": 60, "received_at": iso(received), "energy": energy, "energy_unit": unit}
            readings.append(row)
            if rng.random() < 0.03:  # retransmission arrives later, usually with a correction
                again = dict(row, received_at=iso(received + timedelta(minutes=rng.randint(3, 50))))
                if rng.random() < 0.6 and kind != "frozen":
                    again["energy"] = round(energy * rng.uniform(0.97, 1.03), 4 if unit == "kWh" else 1)
                readings.append(again)
    return meters, readings


# --------------------------------------------------------------------------- customers
SEGMENTS = [  # avg_daily_kwh, night_share, seasonality, weekend_ratio, stability
    (6.0, 0.18, 1.25, 1.15, 0.80),   # urban flats
    (14.0, 0.42, 1.80, 1.05, 0.70),  # electric heating, night tariff
    (38.0, 0.12, 1.10, 0.45, 0.88),  # small business
    (9.0, 0.25, 1.45, 1.40, 0.55),   # country houses, weekend heavy
]
EVENT_TYPES = ["complaint", "outage_report", "late_payment", "tariff_inquiry", "competitor_offer", "app_login"]


def customers(rng, count=600):
    profiles, events = [], []
    district_offsets = {d: (i * 0.9, i * 0.6) for i, d in enumerate(DISTRICTS)}
    for index in range(count):
        customer_id = f"AB{10001 + index}"
        segment = index % 4 if rng.random() < 0.9 else rng.randrange(4)
        kwh, night, season, weekend, stability = SEGMENTS[segment]
        district = DISTRICTS[rng.randrange(len(DISTRICTS))]
        meter_type = rng.choices(["SMART_A", "SMART_B", "IND_1985"], [0.45, 0.4, 0.15])[0]
        avg_daily = kwh * rng.lognormvariate(0, 0.25)
        seasonality = season * rng.lognormvariate(0, 0.08) * (1.35 if meter_type == "IND_1985" else 1)
        price = rng.uniform(2.6, 4.8) + (0.6 if segment == 2 else 0)
        annual = avg_daily * 365 * price * rng.uniform(0.95, 1.05)
        v_off, l_off = district_offsets[district]
        voltage = 1.5 + v_off + rng.gauss(0, 0.5)     # correlated only across districts (T-1)
        loss = 3.0 + l_off + rng.gauss(0, 0.4)
        # events drive churn; price works in opposite directions for large and small payers (T-3)
        has = {e: rng.random() < p for e, p in zip(EVENT_TYPES, [0.3, 0.3, 0.25, 0.25, 0.22, 0.6])}
        logit = -2.2 + 2.0 * has["complaint"] + 2.6 * has["competitor_offer"] + 0.9 * has["late_payment"]
        logit += -1.0 * has["app_login"] + 0.7 * has["outage_report"]
        logit += (-1.2 if annual > 25000 else 1.0) * (price - 3.7)
        churned = rng.random() < 1 / (1 + math.exp(-logit))
        profile = {
            "record_type": "customer_profile", "customer_id": customer_id,
            "avg_daily_kwh": round(avg_daily, 3),
            "night_share": round(min(0.95, max(0.02, night + rng.gauss(0, 0.04))), 4),
            "seasonality": round(seasonality, 4),
            "weekend_ratio": round(max(0.1, weekend + rng.gauss(0, 0.08)), 4),
            "stability": round(min(0.99, max(0.05, stability + rng.gauss(0, 0.06))), 4),
            "annual_charge_uah": round(annual, 2), "avg_price_uah_kwh": round(price, 4),
            "voltage_dev_mean": round(voltage, 4), "loss_index_mean": round(loss, 4),
            "tariff": "business" if segment == 2 else rng.choice(["single", "dual_zone"]),
            "meter_type": meter_type, "district": district,
            "connection_year": rng.randint(1970, 2024),
        }
        if rng.random() > 0.05:  # a few customers have no known label
            profile["churned"] = churned
        profiles.append(profile)
        for event, present in has.items():
            for _ in range(rng.randint(1, 3) if present else 0):
                moment = datetime(2025, 1, 1, tzinfo=KYIV) + timedelta(hours=rng.randint(0, 24 * 360))
                events.append({"record_type": "customer_event", "customer_id": customer_id,
                               "event_at": iso(moment), "event_type": event})
    return profiles, events


# --------------------------------------------------------------------------- equipment
def equipment(rng, history_count=420, current_count=140):
    registry, observations = [], []
    types = ["transformer", "switchgear", "cable_line", "breaker"]
    for index in range(history_count + current_count):
        equipment_id = f"EQ{100001 + index}"
        history = index < history_count
        install = rng.randint(1965, 2020)
        registry.append({
            "record_type": "equipment", "equipment_id": equipment_id,
            "cohort": "history" if history else "current",
            "equipment_type": types[index % 4], "voltage_class": rng.choice(["kv04", "kv10", "kv35"]),
            "region": rng.choice(["north", "south", "east", "west"]),
            "install_year": install, "last_overhaul_year": rng.randint(max(install, 1995), 2025),
            "outdoor": rng.random() < 0.55,
        })
        if history and install < 1985 and rng.random() < 0.45:
            continue  # old records lost: training covers the history cohort only partly (M-2)
        age = 2026 - install
        load = rng.gauss(0.62, 0.12) + (0.12 if not history else 0)  # load drift in prediction (M-3)
        temp = 8 + 14 * load + 0.12 * age + rng.gauss(0, 2)
        pd = 20 + 0.9 * age + 30 * load + rng.gauss(0, 8)
        risk = -6.6 + 0.045 * age + 3.0 * load + 0.03 * pd
        failed = rng.random() < 1 / (1 + math.exp(-risk))
        row = {
            "record_type": "equipment_observation", "equipment_id": equipment_id,
            "role": "training" if history else "prediction",
            "load_mean": round(load, 4), "load_std": round(abs(rng.gauss(0.08, 0.02)), 4),
            "load_stability": round(rng.uniform(0.5, 0.95), 4),
            "load_weekend_ratio": round(rng.uniform(0.6, 1.1), 4),
            "temp_rise_mean": round(temp, 3), "temp_rise_std": round(abs(rng.gauss(2, 0.5)), 3),
            "temp_rise_median": round(temp + rng.gauss(0, 0.4), 3),
            "pd_mean": round(pd, 3), "pd_std": round(abs(rng.gauss(6, 2)), 3),
            "pd_stability": round(rng.uniform(0.4, 0.95), 4),
            "pd_per_load": round(pd / max(load, 0.05), 3), "temp_per_load": round(temp / max(load, 0.05), 3),
            # opened after the failure happened: leaks the target (M-1)
            "work_order_opened": failed if rng.random() < 0.95 else not failed,
        }
        if history:
            row["failed"] = failed
        observations.append(row)
    return registry, observations


# --------------------------------------------------------------------------- service cases
def service_cases(rng, count=170, unlabeled=18):
    cases = []
    for index in range(count):
        reactive = rng.uniform(0.01, 0.4)
        heat = rng.uniform(0.01, 0.3)
        power = rng.uniform(3, 60)
        outage = rng.uniform(0, 12)
        cost = 0.8 + 6 * reactive ** 1.5 + 4 * heat + 0.04 * power + 0.35 * outage * (1 + math.sin(outage / 3))
        row = {"record_type": "service_case", "case_id": f"sample-001:{index + 1}",
               "reactive_energy_mvarh": round(reactive, 4), "heat_energy_gcal": round(heat, 4),
               "contracted_power_kw": round(power, 3), "outage_hours": round(outage, 3)}
        if index < count - unlabeled:
            row["service_cost_kuah"] = round(cost * rng.lognormvariate(0, 0.07), 3)
        cases.append(row)
    return cases


def generate(seed=42):
    rng = random.Random(seed)
    meters, readings = meters_and_readings(rng)
    profiles, events = customers(rng)
    registry, observations = equipment(rng)
    cases = service_cases(rng)
    return [*meters, *readings, *profiles, *events, *registry, *observations, *cases]


HEADER = {"record_type": "dataset", "schema_version": "1.0", "source_timezone": "Europe/Kyiv"}


def to_ndjson(records):
    lines = [json.dumps(HEADER), *(json.dumps(record, ensure_ascii=False) for record in records)]
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("output", nargs="?", default="data/demo_dataset.ndjson")
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()
    records = generate(args.seed)
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(to_ndjson(records), encoding="utf-8", newline="\n")
    print(f"{output}: {len(records)} records")


if __name__ == "__main__":
    main()
