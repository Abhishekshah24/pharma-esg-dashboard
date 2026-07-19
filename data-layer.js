/**
 * Data access layer for the Pharma ESG Dashboard prototype.
 * Loads esg_metrics_master.csv (metric dictionary) and metric_timeseries.csv
 * (synthetic long-format series, real-value metrics only) via PapaParse, and
 * exposes getMetric / getPillarMetrics / getTimeseries / computePercentile.
 *
 * NOTE: metric_timeseries.csv only contains rows for the 9 metrics that had a
 * real company_value at generation time (E01-E05, S01, S02, S04, G05).
 * getTimeseries() returns an empty array for any other metric_id -- callers
 * must handle that as "no chart data" / TBD, not as an error.
 */

const TBD = "TBD";

let _metrics = [];       // rows from esg_metrics_master.csv, keyed by metric_id
let _metricsById = new Map();
let _timeseries = [];    // rows from metric_timeseries.csv
let _timeseriesById = new Map(); // metric_id -> array of {date, value, is_synthetic}, sorted asc

function isTBD(value) {
  return value === undefined || value === null || String(value).trim() === "" || String(value).trim().toUpperCase() === "TBD";
}

// Numeric fields get parsed to Number when present; TBD/blank stays null.
// company_value is left as a raw string when it doesn't parse cleanly as a
// number (e.g. G05's "22 voluntary / 0 forced", G08's "Active") -- callers
// should check metric.company_value_numeric for the parsed form and fall back
// to metric.company_value (raw) for display.
function parseMetricRow(row) {
  const numericFields = ["peer_avg", "industry_median", "trend_yoy_pct"];
  const parsed = { ...row };
  for (const field of numericFields) {
    parsed[field] = isTBD(row[field]) ? null : Number(row[field]);
  }
  parsed.company_value = isTBD(row.company_value) ? null : row.company_value;
  parsed.company_value_numeric =
    parsed.company_value !== null && !isNaN(Number(parsed.company_value))
      ? Number(parsed.company_value)
      : null;
  parsed.percentile_bucket = isTBD(row.percentile_bucket) ? null : row.percentile_bucket;
  parsed.has_data = parsed.company_value !== null;
  return parsed;
}

async function loadData({ metricsUrl = "esg_metrics_master.csv", timeseriesUrl = "metric_timeseries.csv" } = {}) {
  const [metricsText, timeseriesText] = await Promise.all([
    fetch(metricsUrl).then((r) => r.text()),
    fetch(timeseriesUrl).then((r) => r.text()),
  ]);

  const metricsParsed = Papa.parse(metricsText, { header: true, skipEmptyLines: true }).data;
  const timeseriesParsed = Papa.parse(timeseriesText, { header: true, skipEmptyLines: true }).data;

  _metrics = metricsParsed.map(parseMetricRow);
  _metricsById = new Map(_metrics.map((m) => [m.metric_id, m]));

  _timeseries = timeseriesParsed.map((row) => ({
    metric_id: row.metric_id,
    date: row.date,
    value: Number(row.value),
    is_synthetic: row.is_synthetic === "true" || row.is_synthetic === true,
  }));

  _timeseriesById = new Map();
  for (const row of _timeseries) {
    if (!_timeseriesById.has(row.metric_id)) _timeseriesById.set(row.metric_id, []);
    _timeseriesById.get(row.metric_id).push(row);
  }
  for (const arr of _timeseriesById.values()) {
    arr.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }

  return { metricCount: _metrics.length, timeseriesMetricCount: _timeseriesById.size };
}

/** Returns the parsed metric dictionary row for metric_id, or undefined if unknown. */
function getMetric(metricId) {
  return _metricsById.get(metricId);
}

/** Returns all metric rows for a pillar: "Environmental" | "Social" | "Governance". */
function getPillarMetrics(pillar) {
  return _metrics.filter((m) => m.pillar === pillar);
}

/** Returns all 17 metric dictionary rows, in CSV order. */
function getAllMetrics() {
  return _metrics.slice();
}

/** True if metric_id has a synthetic time-series (i.e. had a real company_value at generation time). */
function hasTimeseries(metricId) {
  const s = _timeseriesById.get(metricId);
  return !!s && s.length > 0;
}

/**
 * Returns [{date, value, is_synthetic}, ...] for metric_id, filtered to the
 * trailing window.
 * - windowDays <= 60 ("14d"/"30d" sparklines, 15d/30d detail charts): daily
 *   points, most recent `windowDays` days.
 * - windowDays > 60 ("1yr"/"2yr" detail charts): resampled to one point per
 *   month (last available day of each month) over the trailing window, since
 *   metric_timeseries.csv stores daily granularity throughout -- this avoids
 *   maintaining a second, separately-generated coarser series.
 * Returns [] if metric_id has no synthetic series (TBD metric, or G08).
 */
function getTimeseries(metricId, windowDays) {
  const series = _timeseriesById.get(metricId);
  if (!series || series.length === 0) return [];

  const lastDate = new Date(series[series.length - 1].date);
  const startDate = new Date(lastDate);
  startDate.setDate(startDate.getDate() - windowDays);
  const inWindow = series.filter((row) => new Date(row.date) >= startDate);

  if (windowDays <= 60) {
    return inWindow;
  }

  // Coarser view: last point of each calendar month within the window.
  const byMonth = new Map();
  for (const row of inWindow) {
    const monthKey = row.date.slice(0, 7); // "YYYY-MM"
    byMonth.set(monthKey, row); // later rows overwrite earlier ones -> last day wins
  }
  return Array.from(byMonth.values()).sort((a, b) => (a.date < b.date ? -1 : 1));
}

/**
 * Best-effort percentile/positioning info for a metric, given what this
 * dataset actually contains: a single peer_avg (aggregate of 4 peers), not
 * individual peer values -- so a true percentile rank is not computable here.
 * Returns:
 *   - { status: "insufficient_data" } if company_value or peer_avg is TBD/missing,
 *     or company_value isn't numeric (e.g. G05, G08).
 *   - { status: "labeled", bucket } if the master CSV already has a non-TBD
 *     percentile_bucket label for this metric -- that label is returned as-is.
 *   - { status: "derived", position } where position is "ahead" | "behind" | "at_par",
 *     computed as a simple two-point comparison of company_value vs peer_avg,
 *     used only when percentile_bucket itself is TBD but both values exist.
 */
function computePercentile(metricId) {
  const m = getMetric(metricId);
  if (!m) return { status: "insufficient_data" };

  if (m.percentile_bucket) {
    return { status: "labeled", bucket: m.percentile_bucket };
  }

  if (m.company_value_numeric === null || m.peer_avg === null) {
    return { status: "insufficient_data" };
  }

  const diff = m.company_value_numeric - m.peer_avg;
  const position = diff === 0 ? "at_par" : diff > 0 ? "ahead" : "behind";
  return { status: "derived", position, company_value: m.company_value_numeric, peer_avg: m.peer_avg };
}

window.ESGDataLayer = {
  loadData,
  getMetric,
  getAllMetrics,
  getPillarMetrics,
  getTimeseries,
  hasTimeseries,
  computePercentile,
};
