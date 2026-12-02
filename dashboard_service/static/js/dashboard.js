/* Electrical Analysis Dashboard — browser side.
 * The page only draws: every number comes from /api/v1/datasets/{id}/panels/{panel},
 * which the microservice builds from ElectricalAnalysisAPI answers. */
"use strict";

// ------------------------------------------------------------------ utilities
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const NF = (digits = 1) => new Intl.NumberFormat("uk-UA", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
const fmt = (v, d = 1) => (v === null || v === undefined || Number.isNaN(v) ? "—" : NF(d).format(v));
const pct = (v, d = 1) => (v === null || v === undefined ? "—" : NF(d).format(v * 100) + " %");
const SERIES = () => [1, 2, 3, 4, 5, 6, 7, 8].map((i) => css(`--series-${i}`));
const SYMBOLS = ["circle", "square", "diamond", "triangle-up", "x", "cross", "star", "hexagon"];
const FEATURE_NAMES = {
  avg_daily_kwh: "Середнє кВт·год/добу", night_share: "Нічна частка", seasonality: "Сезонність",
  weekend_ratio: "Вихідні / будні", stability: "Стабільність", churned: "Частка відтоку", ind_1985: "Частка IND_1985",
  annual_charge_uah: "Річна оплата", avg_price_uah_kwh: "Ціна грн/кВт·год", voltage_dev_mean: "Відхилення напруги",
  loss_index_mean: "Індекс втрат",
};
const MODEL_NAMES = { perceptron: "Перцептрон", decision_tree: "Дерево рішень", svm: "SVM", knn: "k-NN", naive_bayes: "Наївний Баєс" };

function rgba(hex, alpha) {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}
function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v; else if (k === "text") node.textContent = v; else node.setAttribute(k, v);
  }
  for (const child of [].concat(children)) if (child) node.append(child);
  return node;
}
function isPlain(o) { return o && typeof o === "object" && !Array.isArray(o); }
function merge(target, source) {
  for (const [k, v] of Object.entries(source || {})) {
    target[k] = isPlain(v) && isPlain(target[k]) ? merge({ ...target[k] }, v) : v;
  }
  return target;
}
function toast(message, ms = 4000) {
  const t = $("#toast");
  t.textContent = message;
  t.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove("show"), ms);
}
function store(key, value) {
  try { if (value === undefined) return localStorage.getItem(key); localStorage.setItem(key, value); } catch (e) { return null; }
  return null;
}

async function api(path, options = {}) {
  const response = await fetch(path, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = body.error || { message: response.statusText };
    throw Object.assign(new Error(error.message || "Помилка запиту"), { info: error, status: response.status });
  }
  return body;
}

// ------------------------------------------------------------------ chart scaffolding
function axis(extra = {}) {
  return merge({
    gridcolor: css("--grid"), linecolor: css("--axis"), zerolinecolor: css("--axis"), tickcolor: css("--axis"),
    showline: true, automargin: true, title: { font: { size: 12, color: css("--text-secondary") }, standoff: 8 },
    tickfont: { color: css("--text-muted") },
  }, extra);
}
function baseLayout(extra = {}) {
  const layout = merge({
    paper_bgcolor: css("--surface-1"), plot_bgcolor: css("--surface-1"),
    font: { family: css("--font"), size: 12, color: css("--text-secondary") },
    margin: { l: 56, r: 20, t: 22, b: 44 },
    hoverlabel: { bgcolor: css("--surface-1"), bordercolor: css("--axis"), font: { color: css("--text-primary"), family: css("--font") } },
    legend: { orientation: "h", x: 0, y: 1.02, yanchor: "bottom", font: { color: css("--text-secondary") }, bgcolor: "rgba(0,0,0,0)" },
    showlegend: false, bargap: 0.25,
  }, extra);
  for (const key of Object.keys(layout)) {
    if (/^[xy]axis\d*$/.test(key)) layout[key] = axis(layout[key]);
  }
  if (!layout.xaxis) layout.xaxis = axis();
  if (!layout.yaxis) layout.yaxis = axis();
  return layout;
}
const PLOT_CONFIG = { displaylogo: false, responsive: true, locale: "uk",
  modeBarButtonsToRemove: ["lasso2d", "select2d", "autoScale2d", "toggleSpikelines"] };

function seqScale() {
  return [[0, css("--seq-100")], [0.25, css("--seq-250")], [0.5, css("--seq-400")], [0.75, css("--seq-550")], [1, css("--seq-700")]];
}
function divScale() {
  return [[0, css("--div-neg-2")], [0.25, css("--div-neg-1")], [0.5, css("--neutral-mid")], [0.75, css("--div-pos-1")], [1, css("--div-pos-2")]];
}
/** Pick dark or light ink for a label drawn on a colorscale cell (WCAG relative luminance). */
function inkOn(scale, t) {
  const pos = Math.min(1, Math.max(0, t));
  let i = 1;
  while (i < scale.length - 1 && scale[i][0] < pos) i += 1;
  const [p0, c0] = scale[i - 1];
  const [p1, c1] = scale[i];
  const f = p1 === p0 ? 0 : (pos - p0) / (p1 - p0);
  const rgb = (hex) => { const n = parseInt(hex.replace("#", ""), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
  const mix = rgb(c0).map((v, k) => v + (rgb(c1)[k] - v) * f);
  const lin = mix.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  const lum = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  return lum > 0.36 ? "#0b0b0b" : "#ffffff";
}
/** Cell labels as annotations so each one gets readable ink. */
function cellLabels(x, y, z, text, scale, zmin, zmax) {
  const out = [];
  y.forEach((yv, i) => x.forEach((xv, j) => {
    if (z[i][j] === null || z[i][j] === undefined) return;
    out.push({ x: xv, y: yv, text: text[i][j], showarrow: false, font: { size: 12, color: inkOn(scale, (z[i][j] - zmin) / ((zmax - zmin) || 1)) } });
  }));
  return out;
}
function grayScale() {
  const dark = document.documentElement.dataset.theme === "dark" ||
    (!document.documentElement.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches);
  const ramp = dark ? ["#1a1a19", "#383835", "#52514e", "#898781"] : ["#fcfcfb", "#e1e0d9", "#c3c2b7", "#898781"];
  return ramp.map((c, i) => [i / (ramp.length - 1), c]);
}
function refLine(axisName, value, label, extra = {}) {
  const vertical = axisName === "x";
  return {
    shape: merge({
      type: "line", xref: vertical ? "x" : "paper", yref: vertical ? "paper" : "y",
      x0: vertical ? value : 0, x1: vertical ? value : 1, y0: vertical ? 0 : value, y1: vertical ? 1 : value,
      line: { color: css("--text-secondary"), width: 1, dash: "dot" },
    }, extra),
    annotation: label ? {
      xref: vertical ? "x" : "paper", yref: vertical ? "paper" : "y", x: vertical ? value : 1, y: vertical ? 1 : value,
      text: label, showarrow: false, xanchor: vertical ? "left" : "right", yanchor: "bottom",
      font: { size: 11, color: css("--text-secondary") }, xshift: vertical ? 4 : 0,
    } : null,
  };
}
function withRefs(layout, refs) {
  layout.shapes = [...(layout.shapes || []), ...refs.map((r) => r.shape)];
  layout.annotations = [...(layout.annotations || []), ...refs.map((r) => r.annotation).filter(Boolean)];
  return layout;
}

/** Render one card: status badge, optional toggles, the plot and its table twin. */
function card(id, spec) {
  const root = document.getElementById(id);
  if (!root) return;
  root.classList.remove("loading");
  $$(".gen", root).forEach((n) => { if (n.classList.contains("chart")) Plotly.purge(n); n.remove(); });
  if (spec.error) {
    root.append(el("div", { class: "gen error", text: `Немає результату: ${spec.error.code || ""} — ${spec.error.message || ""}` }));
    return;
  }
  if (spec.badge) {
    root.append(el("span", { class: `gen badge ${spec.badge.kind}`, text: spec.badge.text, title: spec.badge.title || "" }));
  }
  if (spec.subtitle) root.append(el("p", { class: "gen q", text: spec.subtitle }));
  const chart = el("div", { class: `gen chart ${spec.size || ""}`, role: "img", "aria-label": root.querySelector("h2").textContent });
  if (spec.height) chart.style.height = `${spec.height}px`;
  if (spec.tools) {
    const tools = el("div", { class: "gen chart-tools" });
    spec.tools.forEach((tool, index) => {
      const button = el("button", { type: "button", "aria-pressed": String(index === 0), text: tool.label });
      button.addEventListener("click", () => {
        $$("button", tools).forEach((b) => b.setAttribute("aria-pressed", "false"));
        button.setAttribute("aria-pressed", "true");
        const view = tool.build();
        Plotly.react(chart, view.traces, view.layout, PLOT_CONFIG);
      });
      tools.append(button);
    });
    root.append(tools);
  }
  root.append(chart);
  const first = spec.tools ? spec.tools[0].build() : spec;
  Plotly.newPlot(chart, first.traces, first.layout, PLOT_CONFIG);
  if (spec.table) root.append(tableView(spec.table));
}

function tableView({ columns, rows }) {
  const details = el("details", { class: "gen table-view" });
  details.append(el("summary", { text: `Таблиця даних (${rows.length})` }));
  const table = el("table");
  const head = el("tr", {}, columns.map((c) => el("th", { class: c.num ? "num" : "", text: c.label })));
  table.append(el("thead", {}, head));
  const body = el("tbody");
  for (const row of rows) {
    body.append(el("tr", {}, columns.map((c) => {
      const value = typeof c.value === "function" ? c.value(row) : row[c.key];
      const text = c.fmt ? c.fmt(value, row) : (typeof value === "number" ? fmt(value, c.digits ?? 3) : value ?? "—");
      return el("td", { class: c.num ? "num" : "", text: String(text) });
    })));
  }
  table.append(body);
  details.append(el("div", { class: "table-wrap" }, table));
  return details;
}

function kpis(slot, tiles) {
  const root = $(`[data-slot="${slot}"]`);
  root.replaceChildren(...tiles.map((t) => el("div", { class: "kpi", title: t.title || "" }, [
    el("div", { class: "label", text: t.label }),
    el("div", { class: "value", text: t.value }),
    t.sub ? el("div", { class: "sub", text: t.sub }) : null,
  ])));
}

function detectedBadge(detected, yes = "Виявлено", no = "Не виявлено") {
  if (detected === null || detected === undefined) return { kind: "na", text: "Невизначено" };
  return detected ? { kind: "warning", text: yes } : { kind: "good", text: no };
}

// ------------------------------------------------------------------ tab: consumption
function drawConsumption(d) {
  const [s1, s2] = SERIES();
  const k = d.kpi;
  kpis("consumption-kpi", [
    { label: "Лічильники", value: fmt(k.meter_count, 0), sub: `${fmt(k.days, 0)} днів спостереження` },
    { label: "Погодинні покази", value: fmt(k.reading_count, 0), sub: `після дедуплікації (API: ${fmt(d.api_summary.reading_count, 0)})` },
    { label: "Енергія за період", value: `${fmt(k.total_kwh, 0)} кВт·год`, sub: `API без виключень: ${fmt(d.api_summary.total_kwh, 0)}` },
    { label: "Медіана показу", value: `${fmt(k.median_kwh, 3)} кВт·год`, sub: "стійка до викидів оцінка" },
    { label: "Пік-день", value: k.peak_day ? new Date(k.peak_day).toLocaleDateString("uk-UA") : "—", sub: "максимум добової енергії" },
  ]);
  const note = $('[data-slot="consumption-note"]');
  note.hidden = !d.suspected_meters.length;
  note.textContent = d.excluded_meters.length
    ? `Графіки нижче не враховують ${d.excluded_meters.join(", ")}: перевірка масштабу API підозрює покази у Wh, задекларовані як kWh. Зніміть прапорець, щоб побачити сирі дані.`
    : `Увага: ${d.suspected_meters.join(", ")} має підозру на помилку масштабу і домінує на графіках.`;
  if (d.readings_loaded < d.readings_total) {
    note.hidden = false;
    note.textContent += ` Завантажено ${fmt(d.readings_loaded, 0)} з ${fmt(d.readings_total, 0)} показів (ліміт DASHBOARD_MAX_READINGS).`;
  }

  card("c-daily", {
    traces: [{
      type: "scatter", mode: "lines+markers", x: d.daily.map((r) => r.date), y: d.daily.map((r) => r.total_kwh),
      line: { color: s1, width: 2 }, marker: { size: 8, color: s1, line: { color: css("--surface-1"), width: 2 } },
      fill: "tozeroy", fillcolor: rgba(s1, 0.10), customdata: d.daily.map((r) => [r.meter_hours, r.max_kwh]),
      hovertemplate: "%{x|%d.%m.%Y}<br><b>%{y:,.1f} кВт·год</b><br>%{customdata[0]} лічильнико-годин<extra></extra>",
    }],
    layout: baseLayout({ yaxis: { title: { text: "кВт·год за добу" }, rangemode: "tozero" },
      xaxis: { type: "date", tickformat: "%d.%m", dtick: 86400000 * 2 }, hovermode: "x unified" }),
    table: { columns: [{ key: "date", label: "Дата" }, { key: "total_kwh", label: "Всього, кВт·год", num: true, digits: 2 },
      { key: "mean_kwh", label: "Середній показ", num: true }, { key: "max_kwh", label: "Максимум", num: true },
      { key: "meter_hours", label: "Лічильнико-годин", num: true }], rows: d.daily },
  });

  const prof = d.hourly_profile;
  const last = prof[prof.length - 1];
  card("c-profile", {
    traces: [
      { type: "scatter", mode: "lines", name: "Будні", x: prof.map((r) => r.hour), y: prof.map((r) => r.weekday_kwh),
        line: { color: s1, width: 2, shape: "spline" }, hovertemplate: "Будні, %{x}:00 — %{y:.3f} кВт·год<extra></extra>" },
      { type: "scatter", mode: "lines", name: "Вихідні", x: prof.map((r) => r.hour), y: prof.map((r) => r.weekend_kwh),
        line: { color: s2, width: 2, shape: "spline" }, hovertemplate: "Вихідні, %{x}:00 — %{y:.3f} кВт·год<extra></extra>" },
    ],
    layout: baseLayout({
      showlegend: true, hovermode: "x unified", margin: { r: 64 },
      xaxis: { title: { text: `Година (${d.timezone})` }, dtick: 3, range: [0, 23] },
      yaxis: { title: { text: "кВт·год на лічильник" }, rangemode: "tozero" },
      annotations: [
        { x: 23, y: last.weekday_kwh, text: "Будні", showarrow: false, xanchor: "left", xshift: 6, font: { color: css("--text-secondary") } },
        { x: 23, y: last.weekend_kwh, text: "Вихідні", showarrow: false, xanchor: "left", xshift: 6, font: { color: css("--text-secondary") } },
      ],
    }),
    table: { columns: [{ key: "hour", label: "Година" }, { key: "weekday_kwh", label: "Будні, кВт·год", num: true },
      { key: "weekend_kwh", label: "Вихідні, кВт·год", num: true }], rows: prof },
  });

  const hm = d.heatmap;
  card("c-heatmap", {
    height: Math.max(300, hm.days.length * 20 + 80),
    traces: [{
      type: "heatmap", x: hm.hours, y: hm.days, z: hm.values, colorscale: seqScale(), xgap: 2, ygap: 2,
      colorbar: { title: { text: "кВт·год", side: "right" }, thickness: 10, outlinewidth: 0, tickfont: { color: css("--text-muted") } },
      hovertemplate: "%{y}, %{x}:00<br><b>%{z:.3f} кВт·год</b> на лічильник<extra></extra>",
    }],
    layout: baseLayout({ xaxis: { title: { text: `Година (${d.timezone})` }, dtick: 2, showline: false, showgrid: false },
      yaxis: { type: "category", autorange: "reversed", showgrid: false, showline: false, tickfont: { size: 11 } },
      margin: { l: 84 } }),
    table: { columns: [{ key: "day", label: "Дата" }, ...hm.hours.map((h) => ({ key: h, label: `${h}:00`, num: true }))],
      rows: hm.days.map((day, i) => ({ day, ...Object.fromEntries(hm.values[i].map((v, h) => [h, v])) })) },
  });

  const values = d.histogram.values;
  const sorted = [...values].sort((a, b) => a - b);
  const med = sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
  const histView = (log) => ({
    traces: [{ type: "histogram", x: values, nbinsx: 60, marker: { color: s1, line: { color: css("--surface-1"), width: 1 } },
      hovertemplate: "%{x} кВт·год<br>%{y} показів<extra></extra>" }],
    layout: withRefs(baseLayout({ xaxis: { title: { text: "Енергія за годину, кВт·год" } },
      yaxis: { title: { text: "Кількість показів" }, type: log ? "log" : "linear" }, bargap: 0.02 }),
    med === null ? [] : [refLine("x", med, `медіана ${fmt(med, 3)}`)]),
  });
  const bins = {};
  values.forEach((v) => { const b = Math.floor(v * 10) / 10; bins[b] = (bins[b] || 0) + 1; });
  card("c-hist", {
    tools: [{ label: "Лінійна шкала", build: () => histView(false) }, { label: "Логарифмічна шкала", build: () => histView(true) }],
    table: { columns: [{ key: "bin", label: "Інтервал, кВт·год" }, { key: "count", label: "Показів", num: true }],
      rows: Object.entries(bins).sort((a, b) => a[0] - b[0]).map(([b, c]) => ({ bin: `${fmt(+b, 1)}–${fmt(+b + 0.1, 1)}`, count: c })) },
  });

  const boxes = d.boxes;
  card("c-box", {
    height: Math.max(300, boxes.length * 22 + 70),
    traces: [{
      type: "box", orientation: "h", y: boxes.map((b) => b.meter_id), q1: boxes.map((b) => b.q1), median: boxes.map((b) => b.median),
      q3: boxes.map((b) => b.q3), lowerfence: boxes.map((b) => b.lowerfence), upperfence: boxes.map((b) => b.upperfence),
      mean: boxes.map((b) => b.mean), boxmean: true, fillcolor: rgba(s1, 0.18), line: { color: s1, width: 1.5 },
      hoverinfo: "y+x",
    }],
    layout: baseLayout({ xaxis: { title: { text: "Енергія за годину, кВт·год (вуса — 1.5 IQR)" }, rangemode: "tozero" },
      yaxis: { type: "category", tickfont: { size: 11 } }, margin: { l: 84 } }),
    table: { columns: [{ key: "meter_id", label: "Лічильник" }, { key: "median", label: "Медіана", num: true },
      { key: "q1", label: "Q1", num: true }, { key: "q3", label: "Q3", num: true }, { key: "mean", label: "Середнє", num: true },
      { key: "count", label: "Показів", num: true, digits: 0 }, { key: "outlier_count", label: "Викидів", num: true, digits: 0 }],
    rows: [...boxes].reverse() },
  });

  const reg = d.regression;
  if (reg.error) { card("c-regression", { error: reg.error }); return; }
  const heat = reg.coefficients.electric_heating;
  const dual = reg.coefficients.dual_zone;
  card("c-regression", {
    subtitle: `R² = ${fmt(reg.r_squared, 3)} · домогосподарств: ${reg.meter_count}` +
      (reg.rescaled_meter_ids.length ? ` · перераховано з Wh: ${reg.rescaled_meter_ids.join(", ")}` : ""),
    traces: [{
      type: "waterfall", orientation: "v",
      x: ["База", "+ опалення", "+ 2 зони", "Опалення + 2 зони"],
      measure: ["absolute", "relative", "relative", "total"], y: [reg.intercept, heat, dual, 0],
      text: [fmt(reg.intercept, 2), (heat >= 0 ? "+" : "") + fmt(heat, 2), (dual >= 0 ? "+" : "") + fmt(dual, 2), fmt(reg.intercept + heat + dual, 2)],
      textposition: "outside", textfont: { color: css("--text-primary") },
      increasing: { marker: { color: s2 } }, decreasing: { marker: { color: s1 } }, totals: { marker: { color: css("--text-muted") } },
      connector: { line: { color: css("--axis"), width: 1 } },
      hovertemplate: "%{x}<br>%{y:.2f} кВт·год/добу<extra></extra>",
    }],
    layout: baseLayout({ yaxis: { title: { text: "кВт·год на добу" }, rangemode: "tozero" }, xaxis: { tickfont: { size: 11 } } }),
    table: { columns: [{ key: "term", label: "Член моделі" }, { key: "value", label: "кВт·год/добу", num: true }], rows: [
      { term: "Вільний член (intercept)", value: reg.intercept }, { term: "electric_heating", value: heat },
      { term: "dual_zone", value: dual }, { term: "R² (навчальний)", value: reg.r_squared }] },
  });
}

// ------------------------------------------------------------------ tab: quality
function drawQuality(d) {
  const r = d.report;
  const s1 = SERIES()[0];
  const crit = css("--critical");
  const unit = r.unit_check;
  const dupShare = r.counts.readings ? r.counts.duplicate_readings / r.counts.readings : 0;
  kpis("quality-kpi", [
    { label: "Покази у файлі", value: fmt(r.counts.readings, 0), sub: `лічильників: ${r.counts.meters_with_readings}` },
    { label: "Після дедуплікації", value: fmt(r.counts.deduplicated_readings, 0), sub: "остання передача на інтервал" },
    { label: "Повторні передачі", value: fmt(r.counts.duplicate_readings, 0), sub: `${pct(dupShare)} сирих рядків` },
    { label: "Замовклі", value: `${r.silent_meters.length ? "⚠ " : "✓ "}${r.silent_meters.length}`, sub: `тиша > ${fmt(r.thresholds.silence_hours, 0)} год` },
    { label: "Завмерлі", value: `${r.frozen_meters.length ? "⚠ " : "✓ "}${r.frozen_meters.length}`, sub: `унікальних < ${pct(r.thresholds.frozen_ratio, 0)}` },
    { label: "Підозра масштабу", value: unit ? `${unit.suspected_meters.length ? "⚠ " : "✓ "}${unit.suspected_meters.length}` : "—",
      sub: unit ? `оцінено ${unit.evaluated_meters} лічильників` : "немає реєстру meters" },
  ]);

  const c = d.completeness;
  card("q-completeness", {
    height: Math.max(260, c.meters.length * 18 + 90),
    traces: [{ type: "heatmap", x: c.days, y: c.meters, z: c.hours, zmin: 0, zmax: 24, colorscale: seqScale(), xgap: 2, ygap: 2,
      colorbar: { title: { text: "год", side: "right" }, thickness: 10, outlinewidth: 0, tickvals: [0, 6, 12, 18, 24], tickfont: { color: css("--text-muted") } },
      hovertemplate: "%{y} · %{x}<br><b>%{z} з 24 год</b><extra></extra>" }],
    layout: baseLayout({ xaxis: { type: "category", showgrid: false, showline: false, tickangle: -45 },
      yaxis: { type: "category", autorange: "reversed", showgrid: false, showline: false, tickfont: { size: 11 } }, margin: { l: 84, b: 70 } }),
    table: { columns: [{ key: "meter", label: "Лічильник" }, ...c.days.map((day) => ({ key: day, label: day.slice(5), num: true, digits: 0 }))],
      rows: c.meters.map((m, i) => ({ meter: m, ...Object.fromEntries(c.hours[i].map((v, j) => [c.days[j], v])) })) },
  });

  const pr = d.priorities;
  const silence = [...pr].sort((a, b) => a.hours_since_last_reading - b.hours_since_last_reading);
  const silenceT = r.thresholds.silence_hours;
  card("q-silence", {
    badge: r.silent_meters.length ? { kind: "critical", text: `Замовклих: ${r.silent_meters.length}` } : { kind: "good", text: "Усі на зв’язку" },
    height: Math.max(300, silence.length * 16 + 70),
    traces: [{ type: "bar", orientation: "h", y: silence.map((p) => p.meter_id), x: silence.map((p) => p.hours_since_last_reading),
      marker: { color: silence.map((p) => (p.hours_since_last_reading > silenceT ? crit : css("--deemph"))) },
      hovertemplate: "%{y}: %{x:.0f} год без показів<extra></extra>" }],
    layout: withRefs(baseLayout({ xaxis: { title: { text: "Годин від початку останнього інтервалу" }, rangemode: "tozero" },
      yaxis: { type: "category", tickfont: { size: 10 } }, margin: { l: 84 }, bargap: 0.15 }), [refLine("x", silenceT, `поріг ${silenceT} год`)]),
    table: { columns: [{ key: "meter_id", label: "Лічильник" }, { key: "hours_since_last_reading", label: "Годин", num: true },
      { key: "last_interval_start", label: "Останній інтервал (UTC)" }], rows: [...silence].reverse() },
  });

  const frozen = [...pr].sort((a, b) => b.unique_ratio - a.unique_ratio);
  const frozenT = r.thresholds.frozen_ratio;
  card("q-frozen", {
    badge: r.frozen_meters.length ? { kind: "critical", text: `Завмерлих: ${r.frozen_meters.length}` } : { kind: "good", text: "Не виявлено" },
    height: Math.max(300, frozen.length * 16 + 70),
    traces: [{ type: "bar", orientation: "h", y: frozen.map((p) => p.meter_id), x: frozen.map((p) => p.unique_ratio),
      marker: { color: frozen.map((p) => (p.unique_ratio < frozenT ? crit : css("--deemph"))) },
      customdata: frozen.map((p) => [p.unique_values, p.reading_count]),
      hovertemplate: "%{y}: %{x:.1%} унікальних<br>%{customdata[0]} різних із %{customdata[1]}<extra></extra>" }],
    layout: withRefs(baseLayout({ xaxis: { title: { text: "Частка різних значень енергії" }, range: [0, 1.05], tickformat: ".0%" },
      yaxis: { type: "category", tickfont: { size: 10 } }, margin: { l: 84 }, bargap: 0.15 }), [refLine("x", frozenT, `поріг ${pct(frozenT, 0)}`)]),
    table: { columns: [{ key: "meter_id", label: "Лічильник" }, { key: "unique_ratio", label: "Частка унікальних", num: true },
      { key: "unique_values", label: "Різних", num: true, digits: 0 }, { key: "reading_count", label: "Показів", num: true, digits: 0 }], rows: frozen },
  });

  const sf = d.surface;
  const maxH = sf.hours_since_last_reading[sf.hours_since_last_reading.length - 1];
  // label only meters that need escalation (or the leader), so labels never pile up near the origin
  const top = pr.filter((p, i) => i === 0 || p.priority_score >= 50).slice(0, 5).map((p) => p.meter_id);
  const pts = pr.map((p) => ({ ...p, hx: Math.min(p.hours_since_last_reading, maxH) }));
  const map2d = () => ({
    traces: [
      { type: "contour", x: sf.hours_since_last_reading, y: sf.repetition_ratio, z: sf.priority_scores, colorscale: seqScale(),
        contours: { coloring: "heatmap", showlabels: true, labelfont: { color: "#fff", size: 10 }, start: 10, end: 90, size: 10 },
        line: { width: 0.5, color: "rgba(255,255,255,.5)" },
        colorbar: { title: { text: "бал", side: "right" }, thickness: 10, outlinewidth: 0, tickfont: { color: css("--text-muted") } },
        hovertemplate: "затримка %{x:.0f} год, повтори %{y:.0%}<br>бал %{z:.0f}<extra></extra>" },
      { type: "scatter", mode: "markers+text", x: pts.map((p) => p.hx), y: pts.map((p) => p.repetition_ratio),
        text: pts.map((p) => (top.includes(p.meter_id) ? p.meter_id : "")), textposition: "top center",
        textfont: { color: css("--text-primary"), size: 11 },
        marker: { size: 10, color: css("--series-2"), line: { color: css("--surface-1"), width: 2 } },
        customdata: pts.map((p) => [p.meter_id, p.priority_score, p.hours_since_last_reading]),
        hovertemplate: "<b>%{customdata[0]}</b><br>бал %{customdata[1]:.1f}<br>%{customdata[2]:.0f} год, повтори %{y:.1%}<extra></extra>" },
    ],
    layout: baseLayout({ xaxis: { title: { text: "Годин від останнього показу (≥ 96 — однаково)" }, range: [0, maxH] },
      yaxis: { title: { text: "Частка повторюваних значень" }, range: [0, 1], tickformat: ".0%" } }),
  });
  const map3d = () => ({
    traces: [
      { type: "surface", x: sf.hours_since_last_reading, y: sf.repetition_ratio, z: sf.priority_scores, colorscale: seqScale(), showscale: false,
        opacity: 0.92, hovertemplate: "затримка %{x:.0f} год<br>повтори %{y:.0%}<br>бал %{z:.0f}<extra></extra>" },
      { type: "scatter3d", mode: "markers", x: pts.map((p) => p.hx), y: pts.map((p) => p.repetition_ratio), z: pts.map((p) => p.priority_score + 1),
        marker: { size: 4, color: css("--series-2") }, text: pts.map((p) => p.meter_id), hovertemplate: "%{text}: %{z:.0f}<extra></extra>" },
    ],
    layout: baseLayout({ margin: { l: 0, r: 0, t: 0, b: 0 }, scene: {
      xaxis: { title: { text: "год" }, gridcolor: css("--grid"), color: css("--text-secondary") },
      yaxis: { title: { text: "повтори" }, gridcolor: css("--grid"), color: css("--text-secondary") },
      zaxis: { title: { text: "бал" }, gridcolor: css("--grid"), color: css("--text-secondary") },
      bgcolor: css("--surface-1"), camera: { eye: { x: 1.6, y: -1.6, z: 0.9 } } } }),
  });
  card("q-priority-map", {
    size: "tall",
    tools: [{ label: "Контурна карта", build: map2d }, { label: "3D-поверхня", build: map3d }],
    table: { columns: [{ key: "repetition", label: "Повтори \\ години" }, ...sf.hours_since_last_reading.filter((_, i) => i % 4 === 0)
      .map((h) => ({ key: h, label: fmt(h, 0), num: true, digits: 0 }))],
    rows: sf.repetition_ratio.map((rep, i) => ({ repetition: pct(rep, 0),
      ...Object.fromEntries(sf.hours_since_last_reading.map((h, j) => [h, sf.priority_scores[i][j]])) })) },
  });

  const rank = pr.slice(0, 15).reverse();
  card("q-priority-rank", {
    size: "tall",
    traces: [{ type: "bar", orientation: "h", y: rank.map((p) => p.meter_id), x: rank.map((p) => p.priority_score),
      marker: { color: rank.map((p) => (p.priority_score >= 50 ? crit : s1)) },
      text: rank.map((p) => fmt(p.priority_score, 0)), textposition: "outside", textfont: { color: css("--text-primary") }, cliponaxis: false,
      customdata: rank.map((p) => [p.rule_strengths.escalate, p.rule_strengths.routine]),
      hovertemplate: "%{y}: бал %{x:.1f}<br>escalate %{customdata[0]:.2f} · routine %{customdata[1]:.2f}<extra></extra>" }],
    layout: withRefs(baseLayout({ xaxis: { title: { text: "Бал пріоритету (0–100)" }, range: [0, 105] },
      yaxis: { type: "category", tickfont: { size: 11 } }, margin: { l: 84 } }), [refLine("x", 50, "ескалація")]),
    table: { columns: [{ key: "meter_id", label: "Лічильник" }, { key: "priority_score", label: "Бал", num: true, digits: 1 },
      { key: "hours_since_last_reading", label: "Годин", num: true, digits: 0 }, { key: "repetition_ratio", label: "Повтори", num: true, fmt: (v) => pct(v) },
      { label: "escalate", value: (p) => p.rule_strengths.escalate, num: true, digits: 2 }], rows: pr },
  });

  if (!unit) { card("q-unit", { error: { code: "meters_missing", message: "у наборі немає реєстру meters" } }); return; }
  const sus = unit.suspected_meters;
  card("q-unit", {
    badge: sus.length ? { kind: "critical", text: `Підозр: ${sus.length}` } : { kind: "good", text: "Масштаб у нормі" },
    size: "short",
    // dumbbell on a log axis: bars would need a zero baseline, which a log scale does not have
    traces: sus.length ? [
      ...sus.map((m) => ({ type: "scatter", mode: "lines", x: [m.customer_type_median_kwh, m.meter_median_kwh], y: [m.meter_id, m.meter_id],
        line: { color: css("--axis"), width: 3 }, hoverinfo: "skip", showlegend: false })),
      { type: "scatter", mode: "markers", name: "Медіана групи споживачів", y: sus.map((m) => m.meter_id), x: sus.map((m) => m.customer_type_median_kwh),
        marker: { size: 12, color: css("--text-muted"), line: { color: css("--surface-1"), width: 2 } },
        hovertemplate: "%{y}: %{x:.3f} кВт·год<extra>медіана групи</extra>" },
      { type: "scatter", mode: "markers", name: "Медіана лічильника", y: sus.map((m) => m.meter_id), x: sus.map((m) => m.meter_median_kwh),
        marker: { size: 12, color: crit, symbol: "diamond", line: { color: css("--surface-1"), width: 2 } },
        hovertemplate: "%{y}: %{x:.3f} кВт·год<extra>медіана лічильника</extra>" },
    ] : [],
    layout: baseLayout({ showlegend: true, xaxis: { type: "log", title: { text: "Медіана погодинної енергії, кВт·год (логарифмічна шкала)" } },
      yaxis: { type: "category" }, margin: { l: 84, r: 60 },
      annotations: sus.length ? sus.map((m) => ({ x: Math.log10(m.meter_median_kwh), y: m.meter_id, text: `×${fmt(m.ratio, 0)}`,
        showarrow: false, xanchor: "left", xshift: 10, font: { color: css("--text-primary") } }))
        : [{ text: "Лічильників із підозрою на помилку масштабу немає", xref: "paper", yref: "paper", x: 0.5, y: 0.5, showarrow: false }] }),
    table: { columns: [{ key: "meter_id", label: "Лічильник" }, { key: "customer_type", label: "Тип" },
      { key: "meter_median_kwh", label: "Медіана лічильника", num: true }, { key: "customer_type_median_kwh", label: "Медіана групи", num: true },
      { key: "ratio", label: "Відношення", num: true, digits: 1 }], rows: sus },
  });
}

// ------------------------------------------------------------------ tab: customers
function segmentName(id) { return `Сегмент ${id}`; }

function drawCustomers(d) {
  const S = SERIES();
  const [s1, s2] = S;
  const seg = d.segmentation, som = d.som, churn = d.churn, pit = d.pitfalls;
  kpis("customers-kpi", [
    { label: "Профілі споживачів", value: seg.error ? "—" : fmt(seg.customer_count, 0) },
    { label: "Відомий статус відтоку", value: churn.error ? "—" : fmt(churn.labeled_customer_count, 0),
      sub: churn.error ? "" : `перейшли: ${churn.churned_count}` },
    { label: "Базовий рівень відтоку", value: churn.error ? "—" : pct(churn.churn_rate) },
    { label: "Компонент за Кайзером", value: seg.error ? "—" : String(seg.pca.kaiser_components),
      sub: seg.error ? "" : `пояснюють ${pct(seg.pca.kaiser_explained_variance_ratio)}` },
    { label: "Узгодженість k-means і Варда", value: seg.error ? "—" : fmt(seg.adjusted_rand_index, 3), sub: "скоригований індекс Ренда" },
  ]);

  if (seg.error) {
    ["s-scree", "s-loadings", "s-kdiag", "s-profiles", "s-sizes", "s-contingency", "s-ward"].forEach((id) => card(id, { error: seg.error }));
  } else {
    const p = seg.pca;
    const labels = p.explained_variance_ratio.map((_, i) => `PC${i + 1}`);
    card("s-scree", {
      traces: [
        { type: "bar", name: "Частка дисперсії", x: labels, y: p.explained_variance_ratio,
          marker: { color: p.eigenvalues.map((e) => (e > 1 ? s1 : css("--deemph"))) }, customdata: p.eigenvalues,
          hovertemplate: "%{x}: %{y:.1%}<br>власне значення %{customdata:.2f}<extra></extra>" },
        { type: "scatter", mode: "lines+markers", name: "Накопичена", x: labels, y: p.cumulative_explained_variance_ratio,
          line: { color: s2, width: 2 }, marker: { size: 8, line: { color: css("--surface-1"), width: 2 } },
          hovertemplate: "до %{x}: %{y:.1%}<extra></extra>" },
      ],
      layout: baseLayout({ showlegend: true, yaxis: { tickformat: ".0%", range: [0, 1.05], title: { text: "Частка дисперсії" } } }),
      table: { columns: [{ key: "pc", label: "Компонента" }, { key: "eig", label: "Власне значення", num: true, digits: 3 },
        { key: "ratio", label: "Частка", num: true, fmt: (v) => pct(v) }, { key: "cum", label: "Накопичено", num: true, fmt: (v) => pct(v) }],
      rows: labels.map((pc, i) => ({ pc, eig: p.eigenvalues[i], ratio: p.explained_variance_ratio[i], cum: p.cumulative_explained_variance_ratio[i] })) },
    });

    // Loadings as two small multiples of diverging bars: exact values and signs stay readable even when
    // several features load on the same component (a correlation circle then piles labels on one line).
    const loadings = Object.entries(p.loadings).sort((a, b) => Math.abs(a[1].PC1) - Math.abs(b[1].PC1));
    const names = loadings.map(([k]) => FEATURE_NAMES[k] || k);
    const signColor = (v) => (v >= 0 ? css("--div-pos-2") : css("--div-neg-2"));
    card("s-loadings", {
      traces: ["PC1", "PC2"].map((pc, i) => ({ type: "bar", orientation: "h", y: names, x: loadings.map(([, v]) => v[pc]),
        xaxis: i ? "x2" : "x", yaxis: i ? "y2" : "y", marker: { color: loadings.map(([, v]) => signColor(v[pc])) },
        hovertemplate: `%{y}<br>${pc}: %{x:.2f}<extra></extra>` })),
      layout: baseLayout({ grid: { rows: 1, columns: 2, pattern: "independent" }, margin: { l: 130 },
        xaxis: { range: [-1, 1], title: { text: `PC1 (${pct(p.explained_variance_ratio[0], 0)})` }, zeroline: true, dtick: 0.5 },
        xaxis2: { range: [-1, 1], title: { text: `PC2 (${pct(p.explained_variance_ratio[1], 0)})` }, zeroline: true, dtick: 0.5 },
        yaxis: { type: "category", tickfont: { size: 11 } }, yaxis2: { type: "category", showticklabels: false } }),
      table: { columns: [{ key: "f", label: "Ознака" }, { key: "PC1", label: "PC1", num: true, digits: 3 }, { key: "PC2", label: "PC2", num: true, digits: 3 }],
        rows: loadings.map(([k, v]) => ({ f: FEATURE_NAMES[k] || k, ...v })) },
    });

    const cand = seg.kmeans_candidates;
    const marker = (key) => ({ size: cand.map((c) => (c.k === seg.k ? 13 : 8)), color: cand.map((c) => (c.k === seg.k ? s2 : s1)),
      line: { color: css("--surface-1"), width: 2 } });
    card("s-kdiag", {
      traces: [
        { type: "scatter", mode: "lines+markers", x: cand.map((c) => c.k), y: cand.map((c) => c.inertia), line: { color: s1, width: 2 },
          marker: marker(), hovertemplate: "k=%{x}: інерція %{y:.0f}<extra></extra>" },
        { type: "scatter", mode: "lines+markers", x: cand.map((c) => c.k), y: cand.map((c) => c.silhouette), xaxis: "x2", yaxis: "y2",
          line: { color: s1, width: 2 }, marker: marker(), hovertemplate: "k=%{x}: силует %{y:.3f}<extra></extra>" },
      ],
      layout: baseLayout({ grid: { rows: 2, columns: 1, pattern: "independent", roworder: "top to bottom" }, margin: { t: 18 },
        xaxis: { dtick: 1, showticklabels: false }, yaxis: { title: { text: "Інерція" } },
        xaxis2: { dtick: 1, title: { text: `k (обрано ${seg.k} — помаранчевий маркер)` } }, yaxis2: { title: { text: "Силует" } } }),
      table: { columns: [{ key: "k", label: "k", digits: 0 }, { key: "inertia", label: "Інерція", num: true, digits: 1 },
        { key: "silhouette", label: "Силует", num: true, digits: 3 }], rows: cand },
    });

    const feats = ["avg_daily_kwh", "night_share", "seasonality", "weekend_ratio", "stability", "ind_1985", "churned"];
    const base = seg.baseline;
    const prof = seg.profiles;
    const z = feats.map((f) => prof.map((s) => (s[f] && base[f] ? Math.log2(s[f] / base[f]) : null)));
    const lim = Math.max(1, ...z.flat().filter((v) => v !== null).map(Math.abs));
    const profX = prof.map((s) => segmentName(s.segment_id));
    const profY = feats.map((f) => FEATURE_NAMES[f]);
    card("s-profiles", {
      traces: [{ type: "heatmap", x: profX, y: profY, z,
        zmin: -lim, zmax: lim, zmid: 0, colorscale: divScale(), xgap: 3, ygap: 3,
        customdata: feats.map((f) => prof.map((s) => [s[f], base[f]])),
        hovertemplate: "%{x} · %{y}<br>сегмент %{customdata[0]:.3f} / база %{customdata[1]:.3f}<extra></extra>",
        colorbar: { title: { text: "log₂ від бази", side: "right" }, thickness: 10, outlinewidth: 0, tickfont: { color: css("--text-muted") } } }],
      layout: baseLayout({ xaxis: { side: "top", showline: false, showgrid: false }, yaxis: { autorange: "reversed", showline: false, showgrid: false },
        margin: { l: 150, t: 30 }, annotations: cellLabels(profX, profY, z,
          feats.map((f) => prof.map((s) => (s[f] === null ? "—" : `×${fmt(s[f] / base[f], 2)}`))), divScale(), -lim, lim) }),
      table: { columns: [{ key: "segment_id", label: "Сегмент", digits: 0 }, { key: "count", label: "Споживачів", num: true, digits: 0 },
        ...feats.map((f) => ({ key: f, label: FEATURE_NAMES[f], num: true, digits: 3 }))], rows: [...prof, { segment_id: "база", ...base }] },
    });

    card("s-sizes", {
      traces: [
        { type: "bar", x: prof.map((s) => segmentName(s.segment_id)), y: prof.map((s) => s.count),
          marker: { color: prof.map((s) => S[s.segment_id % 8]) }, hovertemplate: "%{x}: %{y} споживачів<extra></extra>" },
        { type: "bar", x: prof.map((s) => segmentName(s.segment_id)), y: prof.map((s) => s.churned), xaxis: "x2", yaxis: "y2",
          marker: { color: prof.map((s) => S[s.segment_id % 8]) }, hovertemplate: "%{x}: відтік %{y:.1%}<extra></extra>" },
      ],
      layout: withRefs(baseLayout({ grid: { rows: 1, columns: 2, pattern: "independent" },
        yaxis: { title: { text: "Споживачів" } }, yaxis2: { title: { text: "Частка відтоку" }, tickformat: ".0%", rangemode: "tozero" },
        xaxis: { tickangle: -30 }, xaxis2: { tickangle: -30 } }),
      [{ shape: { type: "line", xref: "x2 domain", yref: "y2", x0: 0, x1: 1, y0: base.churned, y1: base.churned,
        line: { color: css("--text-secondary"), width: 1, dash: "dot" } },
        annotation: { xref: "x2 domain", yref: "y2", x: 1, y: base.churned, text: "база", showarrow: false, xanchor: "right", yanchor: "bottom",
          font: { size: 11, color: css("--text-secondary") } } }]),
      table: { columns: [{ key: "segment_id", label: "Сегмент", digits: 0 }, { key: "count", label: "Споживачів", num: true, digits: 0 },
        { key: "churned", label: "Частка відтоку", num: true, fmt: (v) => pct(v) }], rows: prof },
    });

    const ct = seg.contingency;
    const ctX = ct.ward_ids.map((w) => `Вард ${w}`);
    const ctY = ct.segment_ids.map(segmentName);
    const ctMax = Math.max(1, ...ct.counts.flat());
    card("s-contingency", {
      subtitle: `Скоригований індекс Ренда = ${fmt(seg.adjusted_rand_index, 3)} (1 — повний збіг)`,
      traces: [{ type: "heatmap", x: ctX, y: ctY, z: ct.counts, zmin: 0, zmax: ctMax,
        colorscale: seqScale(), xgap: 3, ygap: 3, showscale: false, hovertemplate: "%{y} ∩ %{x}: %{z}<extra></extra>" }],
      layout: baseLayout({ xaxis: { side: "top", showline: false }, yaxis: { autorange: "reversed", showline: false }, margin: { l: 84, t: 30 },
        annotations: cellLabels(ctX, ctY, ct.counts, ct.counts.map((r) => r.map(String)), seqScale(), 0, ctMax) }),
      table: { columns: [{ key: "s", label: "k-середніх \\ Вард" }, ...ct.ward_ids.map((w, j) => ({ key: j, label: `Вард ${w}`, num: true, digits: 0 }))],
        rows: ct.segment_ids.map((s, i) => ({ s: segmentName(s), ...Object.fromEntries(ct.counts[i].map((v, j) => [j, v])) })) },
    });

    const gaps = seg.ward_cut_gaps;
    const best = gaps.reduce((a, b) => (b.height_gap > a.height_gap ? b : a), gaps[0] || {});
    card("s-ward", {
      size: "short",
      traces: [{ type: "bar", x: gaps.map((g) => `k = ${g.k}`), y: gaps.map((g) => g.height_gap),
        marker: { color: gaps.map((g) => (g.k === best.k ? s1 : css("--deemph"))) },
        text: gaps.map((g) => (g.k === best.k ? "найбільший розрив" : "")), textposition: "outside", textfont: { color: css("--text-primary") },
        cliponaxis: false, hovertemplate: "%{x}: розрив %{y:.2f}<extra></extra>" }],
      layout: baseLayout({ yaxis: { title: { text: "Різниця висот злиття" }, rangemode: "tozero" } }),
      table: { columns: [{ key: "k", label: "k", digits: 0 }, { key: "height_gap", label: "Розрив", num: true, digits: 3 }], rows: gaps },
    });
  }

  // Kohonen maps
  [0, 1].forEach((index) => {
    const id = `s-som-${index}`;
    if (som.error) { card(id, { error: som.error }); return; }
    const m = som.maps[index];
    const n = som.grid_size;
    const u = Array.from({ length: n }, (_, y) => Array.from({ length: n }, (_, x) => m.distance_map[x][y]));
    const segments = [...new Set(m.hits.map((h) => h.segment_id))].sort((a, b) => a - b);
    const maxCount = Math.max(...m.hits.map((h) => h.count));
    card(id, {
      subtitle: `Топографічна помилка ${pct(m.topographic_error)} · ${som.iterations.toLocaleString("uk-UA")} ітерацій`,
      size: "tall",
      traces: [
        { type: "heatmap", z: u, colorscale: grayScale(), showscale: true, zmin: 0, zmax: 1, xgap: 1, ygap: 1,
          colorbar: { title: { text: "відстань", side: "right" }, thickness: 10, outlinewidth: 0, tickfont: { color: css("--text-muted") } },
          hovertemplate: "вузол (%{x}, %{y})<br>U = %{z:.2f}<extra></extra>" },
        ...segments.map((s) => {
          const hits = m.hits.filter((h) => h.segment_id === s);
          return { type: "scatter", mode: "markers", name: segmentName(s), x: hits.map((h) => h.x), y: hits.map((h) => h.y),
            marker: { symbol: SYMBOLS[s % 8], color: S[s % 8], size: hits.map((h) => 6 + 12 * Math.sqrt(h.count / maxCount)),
              line: { color: css("--surface-1"), width: 1.5 } },
            customdata: hits.map((h) => [h.count, h.purity]),
            hovertemplate: `${segmentName(s)}<br>вузол (%{x}, %{y}): %{customdata[0]} спож.<br>чистота %{customdata[1]:.0%}<extra></extra>` };
        }),
      ],
      layout: baseLayout({ showlegend: true, legend: { y: -0.12, yanchor: "top" },
        xaxis: { range: [-0.5, n - 0.5], showgrid: false, showline: false, dtick: 2, constrain: "domain" },
        yaxis: { range: [-0.5, n - 0.5], showgrid: false, showline: false, scaleanchor: "x", dtick: 2, constrain: "domain" }, margin: { b: 60 } }),
      table: { columns: [{ key: "x", label: "x", digits: 0 }, { key: "y", label: "y", digits: 0 }, { key: "count", label: "Споживачів", num: true, digits: 0 },
        { key: "segment_id", label: "Домінантний сегмент", digits: 0 }, { key: "purity", label: "Чистота", num: true, fmt: (v) => pct(v, 0) }], rows: m.hits },
    });
  });

  // churn rules
  if (churn.error) { card("r-rules", { error: churn.error }); card("r-lift", { error: churn.error }); } else {
    const report = churn.reports.reduce((a, b) => (b.min_support < a.min_support ? b : a));
    const rules = report.rules;
    const name = (r) => r.antecedents.join(" + ");
    const maxLift = Math.max(1, ...rules.map((r) => r.lift));
    card("r-rules", {
      subtitle: `Підтримка ≥ ${report.min_support} · достовірність ≥ ${churn.min_confidence} · правил: ${report.rule_count}` +
        churn.reports.filter((r) => r !== report).map((r) => ` (≥ ${r.min_support}: ${r.rule_count})`).join(""),
      traces: [{ type: "scatter", mode: "markers+text", x: rules.map((r) => r.support), y: rules.map((r) => r.confidence),
        // only the strongest rule is named: the lift ranking next to this chart names the rest
        text: rules.map((r, i) => (i === 0 ? `${name(r)} (ліфт ${fmt(r.lift, 2)})` : "")), textposition: "middle right",
        textfont: { size: 11, color: css("--text-primary") },
        marker: { size: rules.map((r) => 8 + 22 * (r.lift / maxLift)), color: rgba(s1, 0.75), line: { color: css("--surface-1"), width: 2 } },
        customdata: rules.map((r) => [name(r), r.lift]),
        hovertemplate: "<b>%{customdata[0]} → відтік</b><br>підтримка %{x:.1%}<br>достовірність %{y:.1%}<br>ліфт %{customdata[1]:.2f}<extra></extra>" }],
      layout: withRefs(baseLayout({ xaxis: { title: { text: "Підтримка (частка абонентів з умовою і відтоком)" }, tickformat: ".0%" },
        yaxis: { title: { text: "Достовірність" }, tickformat: ".0%", range: [0, 1.05] } }),
      [refLine("y", churn.churn_rate, `базовий відтік ${pct(churn.churn_rate)} (ліфт = 1)`)]),
      table: { columns: [{ label: "Умови", value: name }, { key: "support", label: "Підтримка", num: true, fmt: (v) => pct(v) },
        { key: "confidence", label: "Достовірність", num: true, fmt: (v) => pct(v) }, { key: "lift", label: "Ліфт", num: true, digits: 2 }], rows: rules },
    });
    const top = rules.slice(0, 12).reverse();
    card("r-lift", {
      height: Math.max(260, top.length * 26 + 70),
      traces: [{ type: "bar", orientation: "h", y: top.map(name), x: top.map((r) => r.lift), marker: { color: s1 },
        text: top.map((r) => `×${fmt(r.lift, 2)}`), textposition: "outside", cliponaxis: false, textfont: { color: css("--text-primary") },
        hovertemplate: "%{y}<br>ліфт %{x:.2f}<extra></extra>" }],
      layout: withRefs(baseLayout({ xaxis: { title: { text: "Ліфт" }, rangemode: "tozero" }, yaxis: { type: "category", tickfont: { size: 11 } },
        margin: { r: 48 } }), [refLine("x", 1, "1")]),
      table: { columns: [{ label: "Умови", value: name }, { key: "lift", label: "Ліфт", num: true, digits: 2 }], rows: rules },
    });
  }

  // pitfalls
  if (pit.error) { ["t-1", "t-2", "t-3"].forEach((id) => card(id, { error: pit.error })); return; }
  const t1 = pit.t1;
  const districts = Object.entries(t1.district_correlations);
  card("t-1", {
    badge: detectedBadge(t1.detected),
    size: "short",
    traces: [{ type: "bar", x: ["Уся база", ...districts.map(([k]) => k)], y: [t1.total_correlation, ...districts.map(([, v]) => v)],
      marker: { color: [s2, ...districts.map(() => s1)] }, hovertemplate: "%{x}: r = %{y:.3f}<extra></extra>" }],
    layout: baseLayout({ yaxis: { title: { text: "r Пірсона" }, range: [-1, 1] }, xaxis: { tickangle: -30 },
      shapes: [{ type: "rect", xref: "paper", x0: 0, x1: 1, y0: -t1.district_threshold, y1: t1.district_threshold, fillcolor: rgba(css("--text-muted"), 0.15), line: { width: 0 } },
        { type: "line", xref: "paper", x0: 0, x1: 1, y0: t1.total_threshold, y1: t1.total_threshold, line: { color: css("--text-secondary"), width: 1, dash: "dot" } }],
      annotations: [{ xref: "paper", x: 1, y: t1.total_threshold, text: `|r| > ${t1.total_threshold}`, showarrow: false, xanchor: "right", yanchor: "bottom", font: { size: 11 } },
        { xref: "paper", x: 1, y: -t1.district_threshold, text: `смуга |r| < ${t1.district_threshold}`, showarrow: false, xanchor: "right", yanchor: "top", font: { size: 11 } }] }),
    table: { columns: [{ key: "g", label: "Група" }, { key: "r", label: "r", num: true, digits: 3 }],
      rows: [{ g: "Уся база", r: t1.total_correlation }, ...districts.map(([g, r]) => ({ g, r }))] },
  });
  const t2 = pit.t2;
  card("t-2", {
    badge: detectedBadge(t2.detected),
    subtitle: `Відношення ${fmt(t2.ratio, 2)}; норма [${t2.lower_threshold}; ${t2.upper_threshold}]`,
    size: "short",
    traces: [{ type: "bar", x: ["IND_1985", "Інші лічильники"], y: [t2.mean_ind_1985, t2.mean_other], marker: { color: [s2, s1] },
      text: [fmt(t2.mean_ind_1985, 2), fmt(t2.mean_other, 2)], textposition: "outside", cliponaxis: false, textfont: { color: css("--text-primary") },
      hovertemplate: "%{x}: середня сезонність %{y:.3f}<extra></extra>" }],
    layout: baseLayout({ yaxis: { title: { text: "Середня сезонність" }, rangemode: "tozero" } }),
    table: { columns: [{ key: "g", label: "Група" }, { key: "v", label: "Сезонність", num: true, digits: 3 }],
      rows: [{ g: "IND_1985", v: t2.mean_ind_1985 }, { g: "Інші", v: t2.mean_other }, { g: "Відношення", v: t2.ratio }] },
  });
  const t3 = pit.t3;
  const t3v = [t3.top.correlation, t3.other.correlation];
  card("t-3", {
    badge: detectedBadge(t3.detected, "Знаки протилежні", "Знак однаковий"),
    size: "short",
    traces: [{ type: "bar", x: [`Топ ${pct(t3.top_fraction, 0)} за оплатою`, "Решта"], y: t3v,
      marker: { color: t3v.map((v) => (v === null ? css("--deemph") : v >= 0 ? css("--div-pos-2") : css("--div-neg-2"))) },
      text: t3v.map((v) => fmt(v, 3)), textposition: "outside", cliponaxis: false, textfont: { color: css("--text-primary") },
      hovertemplate: "%{x}: r(ціна, відтік) = %{y:.3f}<extra></extra>" }],
    layout: baseLayout({ yaxis: { title: { text: "r(ціна, відтік)" }, zeroline: true, zerolinewidth: 1.5,
      range: [-Math.max(0.2, ...t3v.map(Math.abs)) * 1.4, Math.max(0.2, ...t3v.map(Math.abs)) * 1.4] } }),
    table: { columns: [{ key: "g", label: "Група" }, { key: "n", label: "З міткою", num: true, digits: 0 }, { key: "r", label: "r", num: true, digits: 3 }],
      rows: [{ g: "Топ за оплатою", n: t3.top.labeled_count, r: t3.top.correlation }, { g: "Решта", n: t3.other.labeled_count, r: t3.other.correlation }] },
  });
}

// ------------------------------------------------------------------ tab: equipment
function drawEquipment(d) {
  const [s1, s2] = SERIES();
  const a = d.audit;
  if (a.error) {
    kpis("equipment-kpi", []);
    ["m-1", "m-2", "m-3"].forEach((id) => card(id, { error: a.error }));
  } else {
    kpis("equipment-kpi", [
      { label: "Обладнання в реєстрі", value: fmt(a.equipment_count, 0) },
      { label: "Навчальні спостереження", value: fmt(a.training_count, 0), sub: `відмов: ${a.failed_count}` },
      { label: "Для прогнозу", value: fmt(a.prediction_count, 0) },
      { label: "Частка відмов", value: pct(a.failure_rate), sub: "серед training" },
    ]);
    const scores = [...a.m1.scores].reverse();
    card("m-1", {
      badge: detectedBadge(a.m1.detected, `Витік: ${a.m1.flagged_columns.join(", ")}`, "Витоку немає"),
      height: Math.max(320, scores.length * 18 + 70),
      // bars start at 0.5 (a random classifier), so their length is the information content
      traces: [{ type: "bar", orientation: "h", y: scores.map((s) => s.column), x: scores.map((s) => s.roc_auc_adjusted - 0.5),
        base: 0.5, marker: { color: scores.map((s) => (s.roc_auc_adjusted > a.m1.threshold ? css("--critical") : s1)) },
        customdata: scores.map((s) => [s.roc_auc_adjusted, s.roc_auc]),
        hovertemplate: "%{y}<br>max(AUC, 1−AUC) = %{customdata[0]:.3f}<br>ROC AUC %{customdata[1]:.3f}<extra></extra>" }],
      layout: withRefs(baseLayout({ xaxis: { title: { text: "Скоригований ROC AUC відносно failed" }, range: [0.5, 1] },
        yaxis: { type: "category", tickfont: { size: 11 } }, bargap: 0.2 }), [refLine("x", a.m1.threshold, `поріг ${a.m1.threshold}`)]),
      table: { columns: [{ key: "column", label: "Ознака" }, { key: "roc_auc", label: "ROC AUC", num: true }, { key: "roc_auc_adjusted", label: "Скоригований", num: true }],
        rows: a.m1.scores },
    });

    const m2 = a.m2;
    card("m-2", {
      badge: detectedBadge(m2.detected, "Зміщена вибірка", "Покриття достатнє"),
      subtitle: `Охоплено ${m2.covered_history_count} з ${m2.history_count} (поріг ${pct(m2.threshold, 0)}). ` +
        `Середній рік встановлення: охоплені ${fmt(m2.mean_install_year_covered, 0)}, пропущені ${fmt(m2.mean_install_year_uncovered, 0)}.`,
      height: 150,
      traces: [{ type: "indicator", mode: "number+gauge", value: m2.coverage * 100,
        number: { suffix: " %", valueformat: ".1f", font: { size: 28, color: css("--text-primary") } },
        gauge: { shape: "bullet", axis: { range: [0, 100], tickcolor: css("--axis"), tickfont: { color: css("--text-muted") } },
          bar: { color: m2.detected ? css("--critical") : s1, thickness: 0.5 }, bgcolor: css("--neutral-mid"), borderwidth: 0,
          threshold: { line: { color: css("--text-primary"), width: 2 }, thickness: 0.9, value: m2.threshold * 100 } },
        domain: { x: [0, 0.7], y: [0.25, 0.85] } }],
      layout: baseLayout({ margin: { l: 16, r: 16, t: 10, b: 10 } }),
      table: { columns: [{ key: "k", label: "Показник" }, { key: "v", label: "Значення", num: true, digits: 3 }], rows: [
        { k: "Покриття", v: m2.coverage }, { k: "history", v: m2.history_count }, { k: "охоплено", v: m2.covered_history_count },
        { k: "рік (охоплені)", v: m2.mean_install_year_covered }, { k: "рік (пропущені)", v: m2.mean_install_year_uncovered }] },
    });

    // A signed deviation needs a mark positioned from zero, not a gauge bar growing from the axis minimum.
    const m3 = a.m3;
    const span = Math.max(1.5, Math.abs(m3.drift || 0) * 1.3);
    card("m-3", {
      badge: detectedBadge(m3.detected, "Зсув виявлено", "Без зсуву"),
      subtitle: `load_mean: training ${fmt(m3.train_mean, 3)} → prediction ${fmt(m3.prediction_mean, 3)}, σ(training) ${fmt(m3.train_std, 3)}. ` +
        `Сіра смуга — допустимі ±${m3.threshold} σ.`,
      height: 150,
      traces: m3.drift === null ? [] : [{ type: "scatter", mode: "markers+text", x: [m3.drift], y: [0],
        marker: { size: 16, symbol: "diamond", color: m3.detected ? css("--critical") : s1, line: { color: css("--surface-1"), width: 2 } },
        text: [`${m3.drift >= 0 ? "+" : ""}${fmt(m3.drift, 2)} σ`], textposition: "top center", textfont: { size: 14, color: css("--text-primary") },
        hovertemplate: "зсув %{x:.3f} σ<extra></extra>" }],
      layout: baseLayout({ margin: { l: 16, r: 16, t: 10, b: 36 },
        xaxis: { range: [-span, span], zeroline: true, zerolinewidth: 2, zerolinecolor: css("--text-secondary"), title: { text: "зсув середнього, σ" } },
        yaxis: { visible: false, range: [-1, 1.2] },
        shapes: [{ type: "rect", x0: -m3.threshold, x1: m3.threshold, y0: -0.6, y1: 0.6, fillcolor: css("--neutral-mid"), line: { width: 0 }, layer: "below" }] }),
      table: { columns: [{ key: "k", label: "Показник" }, { key: "v", label: "Значення", num: true, digits: 4 }], rows: [
        { k: "Середнє training", v: m3.train_mean }, { k: "Середнє prediction", v: m3.prediction_mean },
        { k: "σ training", v: m3.train_std }, { k: "Зсув, σ", v: m3.drift }] },
    });
  }

  const models = d.models.filter((m) => !m.error);
  if (!models.length) { card("e-models", { error: d.models[0].error }); card("e-alpha", { error: d.models[0].error }); return; }
  const names = models.map((m) => MODEL_NAMES[m.model] || m.model);
  const dumbbell = (metric, xa, ya) => [
    ...models.map((m, i) => ({ type: "scatter", mode: "lines", x: [m.validation[metric], m.training[metric]], y: [names[i], names[i]],
      line: { color: css("--axis"), width: 3 }, hoverinfo: "skip", showlegend: false, xaxis: xa, yaxis: ya })),
    { type: "scatter", mode: "markers", name: "Навчання", x: models.map((m) => m.training[metric]), y: names, xaxis: xa, yaxis: ya,
      marker: { size: 12, color: s1, line: { color: css("--surface-1"), width: 2 } }, showlegend: metric === "pr_auc",
      hovertemplate: `%{y}: навчання %{x:.3f}<extra>${metric === "pr_auc" ? "PR-AUC" : "ROC AUC"}</extra>` },
    { type: "scatter", mode: "markers", name: "Валідація", x: models.map((m) => m.validation[metric]), y: names, xaxis: xa, yaxis: ya,
      marker: { size: 12, color: s2, symbol: "diamond", line: { color: css("--surface-1"), width: 2 } }, showlegend: metric === "pr_auc",
      hovertemplate: `%{y}: валідація %{x:.3f}<extra>${metric === "pr_auc" ? "PR-AUC" : "ROC AUC"}</extra>` },
  ];
  card("e-models", {
    subtitle: `Виключено з ознак: ${models[0].excluded_features.join(", ")} · валідація ${pct(models[0].validation_fraction, 0)}`,
    traces: [...dumbbell("pr_auc", "x", "y"), ...dumbbell("roc_auc", "x2", "y2")],
    layout: baseLayout({ showlegend: true, grid: { rows: 1, columns: 2, pattern: "independent" },
      xaxis: { title: { text: "PR-AUC (average precision)" }, range: [0, 1.02] }, xaxis2: { title: { text: "ROC AUC" }, range: [0.4, 1.02] },
      yaxis: { type: "category", tickfont: { size: 12 } }, yaxis2: { type: "category", showticklabels: false }, margin: { l: 110 } }),
    table: { columns: [{ label: "Модель", value: (m) => MODEL_NAMES[m.model] }, { label: "PR-AUC навч.", value: (m) => m.training.pr_auc, num: true },
      { label: "PR-AUC вал.", value: (m) => m.validation.pr_auc, num: true }, { label: "ROC навч.", value: (m) => m.training.roc_auc, num: true },
      { label: "ROC вал.", value: (m) => m.validation.roc_auc, num: true }, { key: "pr_auc_gap", label: "Розрив PR-AUC", num: true }], rows: models },
  });

  const sweep = d.alpha_sweep.filter((r) => !r.error);
  const lastA = sweep[sweep.length - 1];
  card("e-alpha", {
    traces: [
      { type: "scatter", mode: "lines+markers", name: "Навчання", x: sweep.map((r) => r.alpha), y: sweep.map((r) => r.training.pr_auc),
        line: { color: s1, width: 2 }, marker: { size: 9, line: { color: css("--surface-1"), width: 2 } }, hovertemplate: "alpha %{x}: %{y:.3f}<extra>навчання</extra>" },
      { type: "scatter", mode: "lines+markers", name: "Валідація", x: sweep.map((r) => r.alpha), y: sweep.map((r) => r.validation.pr_auc),
        line: { color: s2, width: 2 }, marker: { size: 9, symbol: "diamond", line: { color: css("--surface-1"), width: 2 } },
        fill: "tonexty", fillcolor: rgba(css("--text-muted"), 0.12), hovertemplate: "alpha %{x}: %{y:.3f}<extra>валідація</extra>" },
    ],
    layout: baseLayout({ showlegend: true, margin: { r: 80 }, xaxis: { type: "log", title: { text: "alpha (L2-регуляризація), логарифмічна шкала" },
        tickvals: sweep.map((r) => r.alpha), ticktext: sweep.map((r) => String(r.alpha)) },
      yaxis: { title: { text: "PR-AUC" }, range: [0, 1.05] },
      annotations: lastA ? [
        { x: Math.log10(lastA.alpha), y: lastA.training.pr_auc, text: "Навчання", showarrow: false, xanchor: "left", xshift: 8 },
        { x: Math.log10(lastA.alpha), y: lastA.validation.pr_auc, text: "Валідація", showarrow: false, xanchor: "left", xshift: 8 }] : [] }),
    table: { columns: [{ key: "alpha", label: "alpha", fmt: (v) => String(v) }, { label: "PR-AUC навч.", value: (r) => r.training.pr_auc, num: true },
      { label: "PR-AUC вал.", value: (r) => r.validation.pr_auc, num: true }, { key: "pr_auc_gap", label: "Розрив", num: true }], rows: sweep },
  });
}

// ------------------------------------------------------------------ tab: service cost
function drawService(d) {
  const [s1, s2] = SERIES();
  const m = d.selected;
  if (!m || m.error) {
    kpis("service-kpi", []);
    ["v-rmse", "v-rules", "v-radius", "v-pred"].forEach((id) => card(id, { error: (m && m.error) || { message: "немає даних" } }));
    return;
  }
  const gain = 1 - m.tuned.test_rmse_kuah / m.baseline.test_rmse_kuah;
  kpis("service-kpi", [
    { label: "Навчальних / тестових випадків", value: `${m.training_count} / ${m.test_count}` },
    { label: "RMSE на тесті", value: `${fmt(m.tuned.test_rmse_kuah, 3)} тис. грн`, sub: `база: ${fmt(m.baseline.test_rmse_kuah, 3)}` },
    { label: "Покращення над середнім", value: pct(gain), sub: "зменшення тестової RMSE" },
    { label: "Оптимізація L-BFGS-B", value: m.optimization.converged ? "✓ збіглася" : "⚠ не збіглася", sub: `${m.optimization.iterations} ітерацій` },
    { label: "Без відомої вартості", value: fmt(m.predictions.length, 0), sub: "отримали прогноз" },
  ]);
  const stages = [["Прогноз середнім", m.baseline], ["Початкова (c-means)", m.initial], ["Налаштована", m.tuned]];
  card("v-rmse", {
    subtitle: `Правил Сугено: ${m.rule_count}`,
    traces: [
      { type: "bar", name: "Навчання", x: stages.map((s) => s[0]), y: stages.map((s) => s[1].train_rmse_kuah), marker: { color: s1 },
        hovertemplate: "%{x}: %{y:.3f} тис. грн<extra>навчання</extra>" },
      { type: "bar", name: "Тест", x: stages.map((s) => s[0]), y: stages.map((s) => s[1].test_rmse_kuah), marker: { color: s2 },
        text: stages.map((s) => fmt(s[1].test_rmse_kuah, 2)), textposition: "outside", cliponaxis: false, textfont: { color: css("--text-primary") },
        hovertemplate: "%{x}: %{y:.3f} тис. грн<extra>тест</extra>" },
    ],
    layout: baseLayout({ showlegend: true, barmode: "group", bargroupgap: 0.08, yaxis: { title: { text: "RMSE, тис. грн" }, rangemode: "tozero" } }),
    table: { columns: [{ key: 0, label: "Модель" }, { label: "RMSE навч.", value: (s) => s[1].train_rmse_kuah, num: true },
      { label: "RMSE тест", value: (s) => s[1].test_rmse_kuah, num: true }, { label: "Розрив", value: (s) => s[1].rmse_gap_kuah, num: true }], rows: stages },
  });

  const sweep = d.rule_sweep.filter((r) => !r.error);
  const baseTest = m.baseline.test_rmse_kuah;
  card("v-rules", {
    traces: [
      { type: "scatter", mode: "lines+markers", name: "Навчання", x: sweep.map((r) => r.rules), y: sweep.map((r) => r.tuned.train_rmse_kuah),
        line: { color: s1, width: 2 }, marker: { size: 9, line: { color: css("--surface-1"), width: 2 } }, hovertemplate: "%{x} правил: %{y:.3f}<extra>навчання</extra>" },
      { type: "scatter", mode: "lines+markers", name: "Тест", x: sweep.map((r) => r.rules), y: sweep.map((r) => r.tuned.test_rmse_kuah),
        line: { color: s2, width: 2 }, marker: { size: sweep.map((r) => (r.rules === d.selected_rules ? 14 : 9)), symbol: "diamond", line: { color: css("--surface-1"), width: 2 } },
        hovertemplate: "%{x} правил: %{y:.3f}<extra>тест</extra>" },
    ],
    layout: withRefs(baseLayout({ showlegend: true, xaxis: { title: { text: "Кількість правил (кластерів c-means)" }, dtick: 1 },
      // shapes do not take part in autorange, so make room for the baseline explicitly
      yaxis: { title: { text: "RMSE налаштованої моделі, тис. грн" },
        range: [0, 1.12 * Math.max(baseTest, ...sweep.flatMap((r) => [r.tuned.train_rmse_kuah, r.tuned.test_rmse_kuah]))] } }),
    [refLine("y", baseTest, "прогноз середнім (тест)")]),
    table: { columns: [{ key: "rules", label: "Правил", digits: 0 }, { label: "RMSE навч.", value: (r) => r.tuned.train_rmse_kuah, num: true },
      { label: "RMSE тест", value: (r) => r.tuned.test_rmse_kuah, num: true }, { label: "Ітерацій", value: (r) => r.optimization.iterations, num: true, digits: 0 }], rows: sweep },
  });

  const radius = d.radius_sweep.filter((r) => !r.error);
  card("v-radius", {
    traces: [{ type: "scatter", mode: "lines+markers", x: radius.map((r) => r.radius), y: radius.map((r) => r.rule_count),
      line: { color: s1, width: 2, shape: "hv" }, marker: { size: 9, color: s1, line: { color: css("--surface-1"), width: 2 } },
      hovertemplate: "радіус %{x}: %{y} правил<extra></extra>" }],
    layout: baseLayout({ xaxis: { title: { text: "Радіус впливу кластера (нормовані дані)" } }, yaxis: { title: { text: "Кількість правил" }, rangemode: "tozero" } }),
    table: { columns: [{ key: "radius", label: "Радіус", digits: 2 }, { key: "rule_count", label: "Правил", num: true, digits: 0 }], rows: radius },
  });

  const preds = [...m.predictions].sort((a, b) => a.predicted_service_cost_kuah - b.predicted_service_cost_kuah);
  card("v-pred", {
    height: Math.max(280, preds.length * 20 + 70),
    traces: [{ type: "bar", orientation: "h", y: preds.map((p) => p.case_id), x: preds.map((p) => p.predicted_service_cost_kuah), marker: { color: s1 },
      hovertemplate: "%{y}: %{x:.2f} тис. грн<extra></extra>" }],
    layout: withRefs(baseLayout({ xaxis: { title: { text: "Прогнозована вартість, тис. грн" }, rangemode: "tozero" },
      yaxis: { type: "category", tickfont: { size: 11 } }, margin: { l: 110 } }),
    [refLine("x", m.baseline.mean_prediction_kuah, "середня вартість")]),
    table: { columns: [{ key: "case_id", label: "Випадок" }, { key: "predicted_service_cost_kuah", label: "Прогноз, тис. грн", num: true }], rows: [...preds].reverse() },
  });
}

const DRAW = { consumption: drawConsumption, quality: drawQuality, customers: drawCustomers, equipment: drawEquipment, service: drawService };

// ------------------------------------------------------------------ state & navigation
const url = new URL(location.href);
const state = {
  dataset: url.searchParams.get("dataset_id") || store("ead-dataset") || document.body.dataset.defaultDataset || "",
  tab: url.searchParams.get("tab") || "consumption",
  embed: url.searchParams.get("embed") === "1",
  cards: (url.searchParams.get("cards") || "").split(",").filter(Boolean),
  data: {},
  pending: {},
};

function formParams(tab) {
  const form = $(`form[data-params="${tab}"]`);
  const params = new URLSearchParams();
  if (!form) return params;
  for (const input of $$("input, select", form)) {
    if (input.type === "checkbox") params.set(input.name, input.checked ? "1" : "0");
    else if (input.value !== "") params.set(input.name, input.value);
  }
  // URL overrides (embed links can preset parameters)
  for (const [k, v] of url.searchParams) if ($(`[name="${k}"]`, form)) params.set(k, v);
  return params;
}

function syncUrl() {
  if (state.embed) return;
  const u = new URL(location.href);
  if (state.dataset) u.searchParams.set("dataset_id", state.dataset); else u.searchParams.delete("dataset_id");
  u.searchParams.set("tab", state.tab);
  history.replaceState(null, "", u);
}

async function loadTab(tab, { force = false } = {}) {
  if (!state.dataset) return;
  const params = formParams(tab);
  const key = `${state.dataset}|${tab}|${params}`;
  if (!force && state.data[tab]?.key === key) { DRAW[tab](state.data[tab].payload); return; }
  const section = $(`[data-panel="${tab}"]`);
  $$(".card", section).forEach((c) => c.classList.add("loading"));
  state.pending[tab] = key;
  try {
    const payload = await api(`api/v1/datasets/${state.dataset}/panels/${tab}?${params}`);
    if (state.pending[tab] !== key) return; // a newer request superseded this one
    state.data[tab] = { key, payload };
    DRAW[tab](payload);
  } catch (error) {
    $$(".card", section).forEach((c) => card(c.id, { error: error.info || { message: error.message } }));
    toast(`Не вдалося завантажити розділ: ${error.message}`);
  }
}

function showTab(tab) {
  state.tab = tab;
  $$(".tabs [role=tab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === tab)));
  $$(".tab-panel").forEach((p) => { p.hidden = p.dataset.panel !== tab; });
  syncUrl();
  loadTab(tab);
}

async function refreshDatasets(select) {
  const { datasets } = await api("api/v1/datasets");
  const box = $("#dataset-select");
  box.replaceChildren(...datasets.map((d) => el("option", { value: d.dataset_id, text: `${d.label} · ${d.dataset_id.slice(0, 8)}` })));
  if (state.dataset && !datasets.some((d) => d.dataset_id === state.dataset)) {
    box.prepend(el("option", { value: state.dataset, text: `${state.dataset.slice(0, 8)} (не в реєстрі)` }));
  }
  if (select) state.dataset = select;
  if (!state.dataset && datasets.length) state.dataset = datasets[0].dataset_id;
  box.value = state.dataset;
  const empty = !state.dataset;
  $("#main").classList.toggle("is-empty", empty);
  if (empty) {
    $$(".tab-panel").forEach((p) => { p.hidden = true; });
    if (!$("#empty")) {
      $("#main").append(el("div", { class: "empty", id: "empty" }, [
        el("h2", { text: "Немає жодного набору даних" }),
        el("p", { text: "Натисніть «Демо-набір», щоб згенерувати синтетичні дані й імпортувати їх у ElectricalAnalysisAPI, або імпортуйте власний JSON/NDJSON." }),
      ]));
    }
  } else {
    $("#empty")?.remove();
  }
  return !empty;
}

function selectDataset(id) {
  state.dataset = id;
  state.data = {};
  store("ead-dataset", id);
  showTab(state.tab);
}

async function withBusy(button, work) {
  button.disabled = true;
  const label = button.textContent;
  try { await work(); } catch (error) { toast(error.message); } finally { button.disabled = false; button.textContent = label; }
}

function setupEmbed() {
  document.body.classList.add("embed");
  if (!state.cards.length) return;
  const wanted = new Set(state.cards);
  $$(".card").forEach((c) => c.classList.toggle("hidden-embed", !wanted.has(c.id)));
  $$(".kpis").forEach((k) => k.classList.toggle("hidden-embed", !wanted.has(k.dataset.slot)));
  const owner = $(`#${CSS.escape(state.cards[0])}`)?.closest(".tab-panel") || $(`[data-slot="${state.cards[0]}"]`)?.closest(".tab-panel");
  if (owner) state.tab = owner.dataset.panel;
}

function init() {
  $("[data-tz]").textContent = document.body.dataset.timezone;
  if (state.embed) setupEmbed();
  $$(".tabs [role=tab]").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
  $$("form[data-params]").forEach((f) => f.addEventListener("submit", (e) => { e.preventDefault(); loadTab(f.dataset.params); }));
  $("#dataset-select").addEventListener("change", (e) => selectDataset(e.target.value));
  $("#btn-demo").addEventListener("click", (e) => withBusy(e.currentTarget, async () => {
    e.currentTarget.textContent = "Генерація…";
    const receipt = await api("api/v1/datasets/demo", { method: "POST" });
    await refreshDatasets(receipt.dataset_id);
    toast(`Імпортовано ${Object.values(receipt.counts).reduce((a, b) => a + b, 0).toLocaleString("uk-UA")} записів`);
    selectDataset(receipt.dataset_id);
  }));
  $("#file-input").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const type = file.name.endsWith(".ndjson") ? "application/x-ndjson" : "application/json";
    try {
      toast(`Імпорт ${file.name}…`, 60000);
      const receipt = await api(`api/v1/datasets?label=${encodeURIComponent(file.name)}`, { method: "POST", headers: { "Content-Type": type }, body: file });
      await refreshDatasets(receipt.dataset_id);
      toast(`Імпортовано: ${JSON.stringify(receipt.counts)}`);
      selectDataset(receipt.dataset_id);
    } catch (error) {
      const info = error.info || {};
      toast(`Помилка імпорту (${info.code || error.status}): ${info.message}${info.line ? `, рядок ${info.line}` : ""}${info.path ? `, ${info.path}` : ""}`, 10000);
    }
    e.target.value = "";
  });
  $("#btn-register").addEventListener("click", (e) => withBusy(e.currentTarget, async () => {
    const id = prompt("dataset_id, отриманий від POST /v1/datasets:");
    if (!id) return;
    const label = prompt("Назва для списку (необов’язково):") || "";
    const entry = await api("api/v1/datasets/register", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dataset_id: id.trim(), label }) });
    await refreshDatasets(entry.dataset_id);
    selectDataset(entry.dataset_id);
  }));
  $("#btn-theme").addEventListener("click", () => {
    const root = document.documentElement;
    const dark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    root.dataset.theme = dark ? "light" : "dark";
    store("ead-theme", root.dataset.theme);
    if (state.data[state.tab]) DRAW[state.tab](state.data[state.tab].payload);
  });
  refreshDatasets().then((ok) => { if (ok) showTab(state.tab); }).catch((error) => toast(error.message));
}

init();
