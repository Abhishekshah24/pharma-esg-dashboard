/**
 * App shell: router, view renderers, charts, scoring, and Data Entry wiring.
 * Depends on ESGDataLayer (data-layer.js) and ESGValidation (validation.js).
 */

const DL = window.ESGDataLayer;

// In-memory only (no localStorage) -- third table from the brief's data schema.
const userEntries = [];

// Charts get destroyed/recreated on re-render so Chart.js doesn't leak canvases.
let activeCharts = [];
function destroyCharts() {
  activeCharts.forEach((c) => c.destroy());
  activeCharts = [];
}

// ---------------------------------------------------------------------------
// Pillar scoring
//
// Formula (documented here + surfaced in the "i" tooltip next to each pillar
// score): each pillar score is the average of its metrics' normalized 0-100
// sub-scores. A metric contributes a sub-score only if it has BOTH a real
// company_value AND a way to normalize it:
//   - Percentage metrics where higher is better contribute their raw value
//     directly (already a 0-100 "goodness" scale).
//   - The categorical risk-maturity rating (G08) contributes a fixed rubric
//     value (Active=100 / Developing=60 / Not Established=20).
//   - Other numeric metrics contribute a score of 50 (at par) shifted toward
//     0 or 100 by their relative distance from peer_avg, capped at +-50.
//   - Metrics with a TBD company_value, OR a non-percentage metric with a
//     TBD peer_avg (no benchmark to compare against), are EXCLUDED from the
//     average -- never scored as 0.
// The UI always shows "scored N of TOTAL metrics" so a thin pillar score
// (e.g. Governance, mostly TBD) is never presented as if it were complete.
// ---------------------------------------------------------------------------

const SCORING_RUBRIC = {
  E01: { kind: "relative_peer", direction: "lower" },
  E02: { kind: "relative_peer", direction: "lower" },
  E03: { kind: "raw_percent" },
  E04: { kind: "relative_peer", direction: "lower" },
  E05: { kind: "raw_percent" },
  S01: { kind: "relative_peer", direction: "lower" },
  S02: { kind: "raw_percent" },
  S04: { kind: "raw_percent" },
  G05: { kind: "relative_peer", direction: "lower" },
  G08: { kind: "fixed_rubric", rubric: { Active: 100, Developing: 60, "Not Established": 20 } },
};

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

function normalizedSubscore(metric) {
  const cfg = SCORING_RUBRIC[metric.metric_id];
  if (!cfg || metric.company_value === null) return null;
  if (cfg.kind === "raw_percent") return clamp(metric.company_value_numeric, 0, 100);
  if (cfg.kind === "fixed_rubric") return cfg.rubric[metric.company_value] ?? null;
  if (cfg.kind === "relative_peer") {
    if (metric.peer_avg === null || metric.company_value_numeric === null) return null;
    const cv = metric.company_value_numeric;
    const pa = metric.peer_avg;
    const denom = Math.max(Math.abs(cv), Math.abs(pa), 1e-9);
    let rel = (pa - cv) / denom; // positive => company better if lower-is-better
    if (cfg.direction !== "lower") rel = -rel;
    return clamp(50 + 50 * clamp(rel, -1, 1), 0, 100);
  }
  return null;
}

function computePillarScore(pillar) {
  const metrics = DL.getPillarMetrics(pillar);
  const subscores = metrics.map(normalizedSubscore).filter((s) => s !== null);
  if (subscores.length === 0) return { score: null, scored: 0, total: metrics.length };
  const avg = subscores.reduce((a, b) => a + b, 0) / subscores.length;
  return { score: Math.round(avg), scored: subscores.length, total: metrics.length };
}

const SCORE_TOOLTIP =
  "Pillar score = average of each scored metric's normalized 0-100 sub-score. " +
  "Higher-is-better percentage metrics use their raw value; the risk-maturity rating uses a fixed rubric " +
  "(Active=100/Developing=60/Not Established=20); other numeric metrics score 50 (at par) shifted by relative " +
  "distance from peer_avg. Metrics with a pending value, or no peer benchmark to compare against, are excluded " +
  "from the average -- not scored as zero.";

// ---------------------------------------------------------------------------
// Outlier detection: simple z-score, threshold |z| > 2.5, method shown in UI.
// ---------------------------------------------------------------------------
const OUTLIER_Z_THRESHOLD = 2.5;
function detectOutliers(series) {
  if (series.length < 3) return series.map((r) => ({ ...r, isOutlier: false }));
  const values = series.map((r) => r.value);
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  const sd = Math.sqrt(variance);
  return series.map((r) => ({
    ...r,
    isOutlier: sd > 0 && Math.abs((r.value - mean) / sd) > OUTLIER_Z_THRESHOLD,
  }));
}

// ---------------------------------------------------------------------------
// Small display helpers
// ---------------------------------------------------------------------------
function infoIcon(text) {
  return `<span class="info-icon" data-tooltip="${escapeHtml(text)}">i</span>`;
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function pendingBadge() {
  return `<span class="badge badge-pending">Data pending</span>`;
}
function benchmarkPendingBadge() {
  return `<span class="badge badge-pending">No benchmark yet</span>`;
}
function percentileBadge(metricId) {
  const m = DL.getMetric(metricId);
  if (m.company_value === null) return pendingBadge(); // TBD metric itself -- not merely a missing benchmark
  const p = DL.computePercentile(metricId);
  if (p.status === "insufficient_data") return benchmarkPendingBadge();
  if (p.status === "labeled") return `<span class="badge badge-atpar">${escapeHtml(p.bucket)}</span>`;
  const cls = p.position === "ahead" ? "badge-ahead" : p.position === "behind" ? "badge-behind" : "badge-atpar";
  const label = p.position === "ahead" ? "Ahead of peer avg" : p.position === "behind" ? "Behind peer avg" : "At peer avg";
  return `<span class="badge ${cls}">${label}</span>`;
}
function trendArrow(metric) {
  if (metric.peer_avg === null || metric.company_value_numeric === null) return "";
  const cv = metric.company_value_numeric, pa = metric.peer_avg;
  if (cv === pa) return "";
  const better = SCORING_RUBRIC[metric.metric_id]?.direction === "lower" ? cv < pa : cv > pa;
  return better
    ? `<span class="arrow-up" title="Better than peer avg (${pa})">&#9650;</span>`
    : `<span class="arrow-down" title="Worse than peer avg (${pa})">&#9660;</span>`;
}
function formatValue(metric) {
  if (metric.company_value === null) return pendingBadge();
  const unit = metric.unit && metric.unit.toLowerCase().includes("count") ? "" : ` ${metric.unit}`;
  return `${escapeHtml(String(metric.company_value))}${metric.data_type === "categorical" || metric.unit.includes("/") ? "" : escapeHtml(unit)}`;
}

const SYNTHETIC_LABEL =
  "Illustrative time-series &mdash; metric is disclosed annually; daily/monthly variation is simulated.";

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------
function parseHash() {
  const h = (location.hash || "#overview").slice(1);
  const parts = h.split("/").filter(Boolean);
  return { route: parts[0] || "overview", params: parts.slice(1) };
}

function navigate(hash) {
  location.hash = hash;
}

function render() {
  destroyCharts();
  const { route, params } = parseHash();
  document.querySelectorAll("#main-nav button").forEach((b) => b.classList.remove("active"));
  const app = document.getElementById("app");

  if (route === "overview") {
    document.getElementById("nav-overview").classList.add("active");
    app.innerHTML = renderOverview();
    wireOverview();
  } else if (route === "pillar") {
    const pillar = params[0];
    const navId = "nav-pillar-" + pillar;
    const navBtn = document.getElementById(navId);
    if (navBtn) navBtn.classList.add("active");
    app.innerHTML = renderPillar(pillar);
    wirePillar(pillar);
  } else if (route === "metric") {
    app.innerHTML = renderMetricDetail(params[0]);
    wireMetricDetail(params[0]);
  } else if (route === "entry") {
    document.getElementById("nav-entry").classList.add("active");
    app.innerHTML = renderDataEntry(params[0]);
    wireDataEntry(params[0]);
  } else {
    app.innerHTML = "<p>Not found.</p>";
  }
  window.scrollTo(0, 0);
}

// ---------------------------------------------------------------------------
// Executive Overview
// ---------------------------------------------------------------------------
const PILLARS = ["Environmental", "Social", "Governance"];
const GOVERNANCE_TOP5 = ["G05", "G04", "G08", "G01", "G03"];

function topMetricsFor(pillar) {
  const all = DL.getPillarMetrics(pillar);
  if (pillar !== "Governance") return all;
  return GOVERNANCE_TOP5.map((id) => all.find((m) => m.metric_id === id)).filter(Boolean);
}

function renderOverview() {
  const cards = PILLARS.map((pillar) => {
    const { score, scored, total } = computePillarScore(pillar);
    const metrics = topMetricsFor(pillar);
    const rows = metrics
      .map(
        (m) => `
      <div class="metric-row" data-metric="${m.metric_id}">
        <span class="mname">${escapeHtml(m.metric_name)} ${infoIcon(m.definition)}</span>
        <span class="mval">${trendArrow(m)} ${formatValue(m)}</span>
      </div>`
      )
      .join("");
    return `
      <div class="card pillar-card clickable" data-pillar="${pillar}">
        <h2>${pillar} ${infoIcon(SCORE_TOOLTIP)}</h2>
        <div class="pillar-score">${score === null ? "&mdash;" : score}</div>
        <div class="pillar-score-sub">scored ${scored} of ${total} metrics${score === null ? " (no scoreable data yet)" : ""}</div>
        ${rows}
      </div>`;
  }).join("");

  return `
    <header class="app-header">
      <h1>MediCorp Pharma &mdash; ESG Dashboard</h1>
      <div class="fy-label">FY2023-24 &middot; Executive Overview</div>
    </header>
    <div class="pillar-grid">${cards}</div>
    <p class="footnote">Click a pillar card to see its full metric list.</p>
  `;
}
function wireOverview() {
  document.querySelectorAll(".pillar-card").forEach((el) => {
    el.addEventListener("click", (e) => {
      if (e.target.closest(".metric-row")) return;
      navigate("pillar/" + el.dataset.pillar);
    });
  });
  document.querySelectorAll(".metric-row").forEach((el) => {
    el.addEventListener("click", () => navigate("metric/" + el.dataset.metric));
  });
}

// ---------------------------------------------------------------------------
// Pillar Deep-Dive
// ---------------------------------------------------------------------------
let pillarWindowDays = 30; // toggled 14 / 30

function renderPillar(pillar) {
  const metrics = DL.getPillarMetrics(pillar);
  const rows = metrics
    .map((m) => {
      const sourceShort = (m.source_document || "").split(";")[0].split("(")[0].trim().slice(0, 40);
      return `
      <tr data-metric="${m.metric_id}">
        <td>${escapeHtml(m.metric_name)} ${infoIcon(m.definition)}</td>
        <td>${formatValue(m)}</td>
        <td>${m.industry_median === null ? benchmarkPendingBadge() : escapeHtml(String(m.industry_median))}</td>
        <td>${percentileBadge(m.metric_id)}</td>
        <td><a class="source-link" href="${escapeHtml(m.source_link)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${escapeHtml(sourceShort || "source")}</a></td>
        <td class="sparkline-cell"><canvas data-spark="${m.metric_id}" width="100" height="30"></canvas></td>
      </tr>`;
    })
    .join("");

  return `
    <span class="back-link" id="back-overview">&larr; Executive Overview</span>
    <header class="app-header" style="padding:0 0 16px 0;">
      <h1>${pillar}</h1>
      <div class="fy-label">All ${metrics.length} metrics in this pillar</div>
    </header>
    <div class="segmented" id="window-toggle">
      <button data-days="14" class="${pillarWindowDays === 14 ? "active" : ""}">14d</button>
      <button data-days="30" class="${pillarWindowDays === 30 ? "active" : ""}">30d</button>
    </div>
    <p class="synthetic-note">${SYNTHETIC_LABEL}</p>
    <table class="metric-table">
      <thead><tr><th>Metric</th><th>Value</th><th>Industry median</th><th>Position</th><th>Source</th><th>Trend</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  `;
}

function drawSparkline(canvas, series) {
  if (!series.length) return;
  const ctx = canvas.getContext("2d");
  const chart = new Chart(ctx, {
    type: "line",
    data: {
      labels: series.map((r) => r.date),
      datasets: [
        {
          data: series.map((r) => r.value),
          borderColor: "#4fb8e8",
          borderWidth: 1.5,
          pointRadius: 0,
          tension: 0.3,
        },
      ],
    },
    options: {
      responsive: false,
      animation: false,
      plugins: { legend: { display: false }, tooltip: { enabled: false } },
      scales: { x: { display: false }, y: { display: false } },
    },
  });
  activeCharts.push(chart);
}

function wirePillar(pillar) {
  document.getElementById("back-overview").addEventListener("click", () => navigate("overview"));
  document.querySelectorAll("#window-toggle button").forEach((b) => {
    b.addEventListener("click", () => {
      pillarWindowDays = Number(b.dataset.days);
      render();
    });
  });
  document.querySelectorAll("tr[data-metric]").forEach((row) => {
    row.addEventListener("click", () => navigate("metric/" + row.dataset.metric));
    const canvas = row.querySelector("canvas[data-spark]");
    const series = DL.getTimeseries(row.dataset.metric, pillarWindowDays);
    if (series.length) drawSparkline(canvas, series);
  });
}

// ---------------------------------------------------------------------------
// Metric Detail
// ---------------------------------------------------------------------------
function renderMetricDetail(metricId) {
  const m = DL.getMetric(metricId);
  if (!m) return "<p>Unknown metric.</p>";

  const hasTS = DL.hasTimeseries(metricId);
  const hasBench = m.peer_avg !== null || m.industry_median !== null;

  let gaugeHtml;
  if (m.company_value === null) {
    gaugeHtml = `
      <div class="gauge-wrap">
        <div class="gauge-track pending"></div>
        <div class="gauge-labels"><span>${pendingBadge()} Value not yet sourced</span></div>
      </div>`;
  } else if (m.company_value_numeric === null || !hasBench) {
    gaugeHtml = `
      <div class="gauge-wrap">
        <div class="gauge-track pending"></div>
        <div class="gauge-labels"><span>${benchmarkPendingBadge()} ${m.company_value_numeric === null ? "(value is non-numeric/compound; no gauge)" : ""}</span></div>
      </div>`;
  } else {
    const pa = m.peer_avg ?? m.industry_median;
    const lo = Math.min(m.company_value_numeric, pa) * 0.7;
    const hi = Math.max(m.company_value_numeric, pa) * 1.3 || 1;
    const pct = clamp(((m.company_value_numeric - lo) / (hi - lo)) * 100, 0, 100);
    gaugeHtml = `
      <div class="gauge-wrap">
        <div class="gauge-track" style="position:relative;">
          <div class="gauge-marker" style="left:${pct}%;" title="Company value: ${m.company_value_numeric}"></div>
        </div>
        <div class="gauge-labels"><span>Company: ${m.company_value_numeric}</span><span>Peer avg: ${pa}</span></div>
      </div>`;
  }

  let chartsHtml;
  if (!hasTS) {
    chartsHtml = `<div class="chart-box"><p>${pendingBadge()} No time-series available for this metric (company_value is not yet sourced, or the value is non-numeric).</p></div>`;
  } else {
    chartsHtml = `
      <p class="synthetic-note">${SYNTHETIC_LABEL}</p>
      <div class="chart-box">
        <h4>15-day vs. 30-day</h4>
        <canvas id="chart-short"></canvas>
        <div id="outlier-short"></div>
      </div>
      <div class="chart-box">
        <h4>1-year vs. 2-year (monthly points)</h4>
        <canvas id="chart-long"></canvas>
        <div id="outlier-long"></div>
      </div>`;
  }

  return `
    <span class="back-link" id="back-pillar">&larr; ${m.pillar}</span>
    <header class="app-header" style="padding:0 0 8px 0;">
      <h1>${escapeHtml(m.metric_name)}</h1>
      <div class="fy-label">${m.pillar} &middot; ${escapeHtml(m.metric_id)}</div>
    </header>
    <div class="detail-grid">
      <div>
        ${gaugeHtml}
        ${chartsHtml}
      </div>
      <div>
        <dl class="kv-list">
          <dt>Definition</dt><dd>${escapeHtml(m.definition)}</dd>
          <dt>Unit</dt><dd>${escapeHtml(m.unit)}</dd>
          <dt>Calculation</dt><dd>${m.numerator ? escapeHtml(m.numerator) : "&mdash;"} ${m.denominator ? "/ " + escapeHtml(m.denominator) : ""}</dd>
          <dt>Current value</dt><dd>${formatValue(m)}</dd>
          <dt>Peer average</dt><dd>${m.peer_avg === null ? benchmarkPendingBadge() : escapeHtml(String(m.peer_avg))}</dd>
          <dt>Industry median</dt><dd>${m.industry_median === null ? benchmarkPendingBadge() : escapeHtml(String(m.industry_median))}</dd>
          <dt>Source</dt><dd>${escapeHtml(m.source_document)}<br><a href="${escapeHtml(m.source_link)}" target="_blank" rel="noopener">${escapeHtml(m.source_link)}</a></dd>
          <dt>Owner</dt><dd>${escapeHtml(m.owner)}</dd>
          <dt>Frequency</dt><dd>${escapeHtml(m.frequency)}</dd>
          <dt>Quality flag</dt><dd>${escapeHtml(m.quality_flag)}</dd>
        </dl>
        <button class="btn" id="add-data-btn">Add your own data for this metric</button>
      </div>
    </div>
  `;
}

function lineChart(canvasId, seriesA, labelA, seriesB, labelB, outlierElId) {
  const outA = detectOutliers(seriesA);
  const outB = detectOutliers(seriesB);
  const ctx = document.getElementById(canvasId).getContext("2d");
  const chart = new Chart(ctx, {
    type: "line",
    data: {
      labels: seriesB.map((r) => r.date),
      datasets: [
        {
          label: labelB,
          data: seriesB.map((r) => r.value),
          borderColor: "#9fb0c3",
          borderWidth: 1,
          pointRadius: (ctx) => (outB[ctx.dataIndex]?.isOutlier ? 4 : 0),
          pointBackgroundColor: "#e2604f",
          tension: 0.25,
        },
        {
          label: labelA,
          data: (() => {
            const offset = seriesB.length - seriesA.length;
            return seriesB.map((_, i) => {
              const a = seriesA[i - offset];
              return a ? a.value : null;
            });
          })(),
          borderColor: "#4fb8e8",
          borderWidth: 2,
          pointRadius: (ctx) => {
            const offset = seriesB.length - seriesA.length;
            const a = outA[ctx.dataIndex - offset];
            return a?.isOutlier ? 4 : 0;
          },
          pointBackgroundColor: "#e2604f",
          spanGaps: true,
          tension: 0.25,
        },
      ],
    },
    options: {
      responsive: true,
      plugins: { legend: { display: true, labels: { color: "#e7edf5" } } },
      scales: {
        x: { ticks: { color: "#9fb0c3", maxTicksLimit: 8 }, grid: { color: "#2a3648" } },
        y: { ticks: { color: "#9fb0c3" }, grid: { color: "#2a3648" } },
      },
    },
  });
  activeCharts.push(chart);

  const flaggedA = outA.filter((r) => r.isOutlier).length;
  const flaggedB = outB.filter((r) => r.isOutlier).length;
  const total = flaggedA + flaggedB;
  document.getElementById(outlierElId).innerHTML =
    total > 0
      ? `<div class="outlier-note">${total} potential outlier${total > 1 ? "s" : ""} detected (|z-score| &gt; ${OUTLIER_Z_THRESHOLD} SD) &mdash; review source data.</div>`
      : `<div class="outlier-note" style="opacity:0.6;">No outliers beyond |z-score| &gt; ${OUTLIER_Z_THRESHOLD} SD.</div>`;
}

function wireMetricDetail(metricId) {
  const m = DL.getMetric(metricId);
  document.getElementById("back-pillar").addEventListener("click", () => navigate("pillar/" + m.pillar));
  document.getElementById("add-data-btn").addEventListener("click", () => navigate("entry/" + metricId));

  if (!DL.hasTimeseries(metricId)) return;

  const s15 = DL.getTimeseries(metricId, 15);
  const s30 = DL.getTimeseries(metricId, 30);
  lineChart("chart-short", s15, "15-day", s30, "30-day", "outlier-short");

  const s1y = DL.getTimeseries(metricId, 365);
  const s2y = DL.getTimeseries(metricId, 730);
  lineChart("chart-long", s1y, "1-year (monthly)", s2y, "2-year (monthly)", "outlier-long");
}

// ---------------------------------------------------------------------------
// Data Entry
// ---------------------------------------------------------------------------
function renderDataEntry(prefillMetricId) {
  const allMetrics = DL.getAllMetrics();
  const options = allMetrics
    .map((m) => `<option value="${m.metric_id}" ${m.metric_id === prefillMetricId ? "selected" : ""}>${m.metric_id} &mdash; ${escapeHtml(m.metric_name)}${m.company_value === null ? " (pending)" : ""}</option>`)
    .join("");

  return `
    <header class="app-header" style="padding:0 0 16px 0;">
      <h1>Data Entry</h1>
      <div class="fy-label">Manual single-value entry or bulk CSV upload</div>
    </header>
    <div class="pill-tabs">
      <button data-mode="manual" class="active">Manual entry</button>
      <button data-mode="csv">CSV upload</button>
    </div>

    <div id="manual-panel" class="entry-panel">
      <h3>Manual single-value entry</h3>
      <div class="form-row">
        <div>
          <label>Metric</label>
          <select id="entry-metric">${options}</select>
        </div>
        <div>
          <label>Geography (pincode / plant code)</label>
          <input id="entry-geo" placeholder="e.g. 500034" />
        </div>
        <div>
          <label>Period (date or FY)</label>
          <input id="entry-period" placeholder="e.g. 2026-06 or FY25-26" />
        </div>
      </div>
      <div id="entry-fields"></div>
      <div id="entry-preview" class="synthetic-note"></div>
      <button class="btn" id="entry-submit">Validate &amp; add row</button>
    </div>

    <div id="csv-panel" class="entry-panel" style="display:none;">
      <h3>CSV upload (bulk)</h3>
      <p class="fy-label">Expected columns: metric_id, geography, period, numerator, numerator_unit, denominator, denominator_unit, notes</p>
      <input type="file" id="csv-file" accept=".csv" />
      <div id="csv-results"></div>
    </div>

    <div id="entry-table-wrap"></div>
  `;
}

function fieldsForMetric(metricId) {
  const m = DL.getMetric(metricId);
  const cfg = window.ESGValidation.VALIDATION_CONFIG[metricId];
  if (cfg.categorical) {
    return `
      <div class="form-row"><div>
        <label>Rating</label>
        <select id="f-numerator">${cfg.allowedValues.map((v) => `<option value="${v}">${v}</option>`).join("")}</select>
      </div></div>`;
  }
  if (cfg.hasRatio) {
    return `
      <div class="form-row">
        <div><label>Numerator (${escapeHtml(m.numerator || "value")})</label><input id="f-numerator" placeholder="e.g. 12" /></div>
        <div><label>Numerator unit</label><input id="f-numerator-unit" placeholder="e.g. count" /></div>
        <div><label>Denominator (${escapeHtml(m.denominator || "base")})</label><input id="f-denominator" placeholder="e.g. 8.4" /></div>
        <div><label>Denominator unit</label><input id="f-denominator-unit" placeholder="e.g. million_hours" /></div>
      </div>`;
  }
  return `
    <div class="form-row">
      <div><label>Value</label><input id="f-numerator" placeholder="e.g. 1.9" /></div>
      <div><label>Unit</label><input id="f-numerator-unit" placeholder="${escapeHtml(m.unit)}" /></div>
    </div>`;
}

function renderEntryTable() {
  const wrap = document.getElementById("entry-table-wrap");
  if (!wrap) return;
  if (userEntries.length === 0) {
    wrap.innerHTML = "";
    return;
  }
  const rows = userEntries
    .map(
      (e, i) => `
    <tr>
      <td>${i + 1}</td>
      <td>${escapeHtml(e.metric_id)}</td>
      <td>${escapeHtml(e.row.geography || "-")}</td>
      <td>${escapeHtml(e.row.period || "-")}</td>
      <td>${typeof e.computedValue === "number" ? e.computedValue.toFixed(2) : escapeHtml(String(e.computedValue))}</td>
      <td class="status-${e.status}">${e.status.replace("_", " ")}</td>
      <td>${[...e.errors, ...e.warnings].map((x) => escapeHtml(x)).join("<br>") || "&mdash;"}</td>
    </tr>`
    )
    .join("");
  wrap.innerHTML = `
    <h3>Submitted rows this session (in-memory only)</h3>
    <table class="metric-table">
      <thead><tr><th>#</th><th>Metric</th><th>Geography</th><th>Period</th><th>Value</th><th>Status</th><th>Notes</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

function wireDataEntry(prefillMetricId) {
  const entryFieldsEl = document.getElementById("entry-fields");
  const metricSelect = document.getElementById("entry-metric");

  function refreshFields() {
    entryFieldsEl.innerHTML = fieldsForMetric(metricSelect.value);
    document.getElementById("entry-preview").textContent = "";
  }
  metricSelect.addEventListener("change", refreshFields);
  refreshFields();
  if (prefillMetricId) metricSelect.value = prefillMetricId;
  if (prefillMetricId) refreshFields();

  document.querySelectorAll(".pill-tabs button").forEach((b) => {
    b.addEventListener("click", () => {
      document.querySelectorAll(".pill-tabs button").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      document.getElementById("manual-panel").style.display = b.dataset.mode === "manual" ? "" : "none";
      document.getElementById("csv-panel").style.display = b.dataset.mode === "csv" ? "" : "none";
    });
  });

  document.getElementById("entry-submit").addEventListener("click", () => {
    const metricId = metricSelect.value;
    const cfg = window.ESGValidation.VALIDATION_CONFIG[metricId];
    const row = {
      metric_id: metricId,
      geography: document.getElementById("entry-geo").value.trim(),
      period: document.getElementById("entry-period").value.trim(),
      numerator: document.getElementById("f-numerator")?.value?.trim(),
      numerator_unit: document.getElementById("f-numerator-unit")?.value?.trim(),
      denominator: cfg.hasRatio ? document.getElementById("f-denominator")?.value?.trim() : undefined,
      denominator_unit: cfg.hasRatio ? document.getElementById("f-denominator-unit")?.value?.trim() : undefined,
    };
    const result = window.ESGValidation.validateRow(row, userEntries.map((e) => e.row));
    if (result.status !== "rejected") userEntries.push(result);
    document.getElementById("entry-preview").innerHTML =
      result.status === "rejected"
        ? `<span class="status-rejected">Rejected:</span><ul class="error-list">${result.errors.map((e) => `<li>${escapeHtml(e)}</li>`).join("")}</ul>`
        : `Computed value: <strong>${typeof result.computedValue === "number" ? result.computedValue.toFixed(3) : result.computedValue}</strong>` +
          (result.warnings.length ? `<ul class="warning-list">${result.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join("")}</ul>` : "");
    renderEntryTable();
  });

  document.getElementById("csv-file").addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;
    Papa.parse(file, {
      header: true,
      skipEmptyLines: true,
      complete: (results) => {
        const running = userEntries.map((x) => x.row).slice();
        const validated = results.data.map((row) => {
          const r = window.ESGValidation.validateRow(row, running);
          running.push(row); // so duplicates WITHIN the same CSV batch are also caught
          return r;
        });
        const resultsEl = document.getElementById("csv-results");
        const rows = validated
          .map(
            (r, i) => `
          <tr>
            <td>${i + 1}</td>
            <td>${escapeHtml(r.row.metric_id || "-")}</td>
            <td class="status-${r.status}">${r.status.replace("_", " ")}</td>
            <td>${[...r.errors, ...r.warnings].map((x) => escapeHtml(x)).join("<br>") || "&mdash;"}</td>
          </tr>`
          )
          .join("");
        resultsEl.innerHTML = `
          <table class="metric-table">
            <thead><tr><th>#</th><th>Metric</th><th>Status</th><th>Notes</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
          <button class="btn" id="csv-commit">Commit accepted / needs-review rows (${validated.filter((r) => r.status !== "rejected").length})</button>`;
        document.getElementById("csv-commit").addEventListener("click", () => {
          validated.filter((r) => r.status !== "rejected").forEach((r) => userEntries.push(r));
          renderEntryTable();
          resultsEl.innerHTML += `<p class="synthetic-note">Committed to in-memory session table.</p>`;
        });
      },
    });
  });

  renderEntryTable();
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
window.addEventListener("hashchange", render);
DL.loadData()
  .then(() => {
    render();
  })
  .catch((err) => {
    document.getElementById("app").innerHTML = `<p style="color:#e2604f;">Failed to load data: ${escapeHtml(err.message)}. This app must be served over http(s) (fetch of local CSV files is blocked under file://) -- run <code>python3 -m http.server 8000</code> in this folder and open http://localhost:8000/index.html.</p>`;
  });
