# Pharma ESG Dashboard — Build Brief for Claude Code

This is the document to paste into Claude Code as your project instructions. It covers
(1) what you're building and why, (2) the 17 finalized metrics, (3) the data schema,
(4) the exact page-by-page UX spec, (5) the input-layer validation rules, and (6) a
step-by-step build order.

---

## 1. What we're building

A single-page HTML/JS web app ("MediCorp Pharma ESG Dashboard") that demonstrates a
BRSR-aligned ESG reporting tool for the Indian pharma sector, illustrated on a fictitious
company using Dr. Reddy's public BRSR FY2023-24 as the real sample data source, benchmarked
against 4 peers (Sun Pharma, Cipla, Lupin, Biocon).

Three views, navigated as tabs/routes in one app:
1. **Executive Overview** — top-line scorecard, all three pillars
2. **Pillar Deep-Dive** (Environmental / Social / Governance) — full metric list + drill-down
3. **Data Entry** — user-supplied values, CSV upload or manual entry, with validation

No backend is required for the prototype — everything can run client-side against a
local dataset (JSON/CSV loaded at page load) with in-memory state for user-entered data.
If persistence across sessions is wanted, use the browser-storage-free pattern below
(local JS state + optional export-to-CSV), since this will likely be shared as a
standalone HTML file or hosted static site.

---

## 2. The 17 finalized metrics

Locked scope: **4 Environmental + 5 Social + 8 Governance = 17 metrics.** Do not add more —
the team explicitly locked this to keep data collection manageable.

| ID | Pillar | Metric | Unit | Landing page tier |
|---|---|---|---|---|
| E01 | Environmental | GHG Emissions (Scope 1+2) | tCO2e | Top-5 (landing) |
| E02 | Environmental | GHG Emissions Intensity (S1+2) | tCO2e / 1M hrs | Pillar view |
| E03 | Environmental | Renewable Energy Share | % | Top-5 (landing) |
| E04 | Environmental | Water Consumption | Million KL | Top-5 (landing) |
| E05 | Environmental | Hazardous Waste Recycled | % | Top-5 (landing) |
| S01 | Social | Employee Safety (LTIFR) | per 1M hrs | Top-5 (landing) |
| S02 | Social | H&S / Skill Training Compliance | % | Pillar view |
| S03 | Social | Community Healthcare (CSR) Spend | % | Pillar view |
| S04 | Social | DEI — Women on Board/Workforce | % | Top-5 (landing) |
| S05 | Social | Access to Medicine Score | Index/rank | Pillar view |
| G01 | Governance | Drug Compliance (NSQ Alerts) | Count | Pillar view |
| G02 | Governance | Supply Chain Transparency (Supplier ESG Screening) | % | Pillar view |
| G03 | Governance | Board Composition & Independence | % | Pillar view |
| G04 | Governance | Regulatory Reporting (Inspection Observations) | Count | Pillar view |
| G05 | Governance | Product Quality & Recalls | Count | Top-5 (landing) |
| G06 | Governance | Clinical Trials Registered & Compliant | Count/% | Pillar view |
| G07 | Governance | Adverse Drug Reporting (PV Timeliness) | % | Pillar view |
| G08 | Governance | Enterprise Risk Management Maturity | Rating | Top-5 (landing) |

Since Environmental only has 4 metrics and Social only has 5, "top 5 per pillar" on the
landing page simply means: **show all of E and S, and the 5 highest-priority of
Governance's 8** (G05, G04, G08, G01, G03 are the strongest candidates — recalls,
inspections, risk maturity, drug compliance, board independence).

Full metric definitions, source documents, and links are in `esg_metrics_master.csv`
(attached) — load this as the single source of truth. Do not hardcode metric metadata
in the HTML; read it from the CSV/JSON so the team can update figures without touching code.

**Data status:** several G-pillar and S05 values are still `TBD` in the CSV pending team
sourcing (see `quality_flag` column). Build the app to render `TBD` cleanly (e.g. "Data
pending" badge) rather than breaking or showing blank/zero — this will happen for real
during the sprint as data gets filled in incrementally.

---

## 3. Data schema

Use `esg_metrics_master.csv` as the metric dictionary. Columns:

```
metric_id, pillar, metric_name, definition, unit, data_type, numerator, denominator,
source_document, source_link, company_value, peer_avg, industry_median,
percentile_bucket, trend_yoy_pct, frequency, owner, quality_flag, last_updated
```

For time-series (the 14d/30d momentum view and 1yr/2yr line charts), you need a second,
long-format table — this doesn't exist yet from real sources (BRSR is annual, not daily),
so **synthesize a `metric_timeseries.csv`** for the prototype:

```
metric_id, date, value, is_synthetic
```

Generate synthetic daily/monthly points around each metric's `company_value` with light
realistic noise (±3-5%), clearly flagged `is_synthetic = true`, so the dashboard is
honest about what's real annual BRSR data vs. illustrative time-series for the momentum
UI. Label this in the UI: *"Illustrative time-series — underlying metric is
disclosed annually; daily/monthly variation is simulated for demonstration."*

User-entered data (from the Data Entry view) becomes a third in-memory table:
```
metric_id, entry_date, raw_value, unit_entered, converted_si_value, geography (e.g. pincode),
numerator, denominator, entered_by, validation_status, validation_notes
```

---

## 4. Page-by-page UX spec

### 4.1 Landing page (Executive Overview)
- Header: company name (MediCorp Pharma — illustrative), FY label, "sample data sourced
  from Dr. Reddy's public BRSR FY23-24" disclaimer, and pillar score badges (E/S/G,
  0-100, computed as an average of normalized metric percentiles — document the formula
  in an "i" tooltip).
- Three columns/cards: Environmental, Social, Governance.
  - Each card shows: pillar score, its top-5 (or all, if <5) metrics with current value
    and a small up/down arrow vs. peer average.
  - Click a pillar card → navigate to Pillar Deep-Dive view for that pillar.
- Small "i" info icon next to every metric name everywhere in the app → hover/tap shows
  a one-line definition pulled from the CSV's `definition` column (not a modal; a
  lightweight tooltip/popover).

### 4.2 Pillar Deep-Dive view
- Shows all metrics for that pillar (up to the full set — 4, 5, or 8).
- For each metric row: current value, unit, industry median (peer_avg), percentile
  bucket badge (e.g. "Top quartile", "Below median"), source name (short label, links out
  to `source_link`), and a mini sparkline.
- **Toggle control** (X-day / Y-day momentum): a segmented control letting the user
  switch the sparkline window between 14 days and 30 days — both x and y are
  user-configurable per your spec ("x and y are toggleable"); implement as two
  independent toggle buttons (e.g. "Short window: 14d / 30d" and comparison overlay).
  Since underlying BRSR data is annual, this operates on the synthetic time-series table
  — label it as such.
- Clicking a metric row → navigate to Metric Detail view.

### 4.3 Metric Detail view
- Full definition, unit, calculation (numerator/denominator shown explicitly),
  source document + clickable source link, owner, reporting frequency, quality flag.
- Percentile bucket visual (e.g. a horizontal gauge showing where company_value sits
  vs. peer_avg / industry_median).
- Two line charts:
  - 15-day vs. 30-day (from synthetic time-series)
  - 1-year vs. 2-year (from synthetic time-series, coarser granularity — monthly points)
- **Outlier detection**: run a simple z-score or IQR check on the time-series values;
  flag points beyond ±2.5 SD (or outside 1.5×IQR) with a marker on the chart and a
  small note ("2 potential outliers detected — review source data"). Keep the method
  simple and transparent (show the threshold used), not a black box.
- Right-hand panel / drawer: "Add your own data for this metric" → opens the Data Entry
  flow pre-filtered to this metric_id.

### 4.4 Data Entry view
Two entry modes:
1. **Manual single-value entry** — a form matching the metric's `numerator`/`denominator`
   structure where applicable (e.g. LTIFR needs "lost time injuries" and "person-hours");
   auto-computes the ratio and shows it before submit.
2. **CSV upload** — bulk entry, e.g. pincode-wise or plant-wise numerator/denominator rows.

CSV upload columns expected (mirrors the "questions to ask" pattern — one row per data point):
```
metric_id, geography (e.g. pincode/plant_code), period (date or FY), numerator, numerator_unit,
denominator, denominator_unit, notes
```

For every metric that is a rate/ratio (LTIFR, %, intensity), the input layer should ask
for numerator + denominator separately rather than the pre-computed ratio, so the app can:
- validate both components,
- recompute the ratio itself (never trust a pre-computed ratio blindly),
- catch unit mismatches.

---

## 5. Input validation rules (build these as a validation module, not inline per-form)

For every uploaded/entered row, validate in this order and surface **all** failures per
row (don't stop at the first):

1. **`metric_id` exists** in the metric dictionary CSV. Reject unknown IDs.
2. **Data type check** per the metric's `data_type` (numeric / percentage / categorical).
   - numeric/percentage: must parse as a number; reject text, currency symbols, stray commas.
   - categorical: must match one of an allowed value list (e.g. Risk maturity: Active /
     Developing / Not Established).
3. **Unit normalization to SI**, per metric:
   - Energy → kWh or GJ (convert from MWh, kcal, etc.)
   - Water → KL (convert from litres, gallons, MLD)
   - Mass/waste → kg or tonnes (convert from lb, quintal)
   - Emissions → tCO2e (flag if a raw fuel-quantity is submitted instead of a converted
     emissions figure — don't silently guess an emission factor)
   - Percentages → stored as 0-100 float, not 0-1 fraction; validate range 0-100.
   - Reject/flag any value where the submitted unit isn't in the metric's allowed unit
     list, rather than guessing the conversion.
4. **Range/sanity check**: flag (don't hard-reject) values outside a plausible bound —
   e.g. LTIFR > 20, renewable % > 100, recalls count negative. Show as "needs review"
   rather than silently accepting.
5. **Denominator ≠ 0** for any ratio metric — hard reject with a clear message if zero
   or missing.
6. **Geography validation** (if pincode-level): 6-digit numeric Indian pincode format
   check; flag out-of-range or malformed codes rather than rejecting the whole file.
7. **Duplicate detection**: same `metric_id` + `geography` + `period` submitted twice →
   flag for the user to confirm overwrite vs. keep both.

Display validation results as a per-row table (accepted / needs review / rejected) before
committing to the in-memory dataset — never silently swallow bad rows.

---

## 6. Suggested tech stack

Keep it simple given the team is a 2-person build (Anisha + Abhishek) on a tight sprint:
- Plain HTML/CSS/vanilla JS, or a single-file React app (no build step) — whichever the
  team is faster in. Given "HTML web view" was the explicit scope decision, plain
  HTML/CSS/JS with a lightweight charting library is the safer choice to avoid tooling
  overhead.
- Charting: Chart.js (simplest) or D3 if more custom control is needed for percentile
  gauges/outlier markers.
- CSV parsing: PapaParse (client-side, no backend needed).
- Data: load `esg_metrics_master.csv` + `metric_timeseries.csv` at page load via fetch;
  keep all state in JS memory (no localStorage — this needs to run as a portable file/
  static site without browser storage dependencies).

---

## 7. Build order (give this to Claude Code as the task sequence)

1. Load and parse `esg_metrics_master.csv` and `metric_timeseries.csv`; build the data
   access layer (functions: `getMetric(id)`, `getPillarMetrics(pillar)`,
   `getTimeseries(id, windowDays)`, `computePercentile(id)`).
2. Build the Executive Overview (landing) page with the three pillar cards.
3. Build the Pillar Deep-Dive view with sparklines and the 14d/30d toggle.
4. Build the Metric Detail view with the two line charts and outlier flagging.
5. Build the Data Entry view: manual form + CSV upload, wired to the validation module
   in Section 5.
6. Wire navigation between all four (landing → pillar → detail → entry → back).
7. Polish: "i" tooltips everywhere, TBD/pending-data badges, source links, disclaimer
   banner ("illustrative company; real BRSR data used as sample source").

---

## 8. Files to hand to Claude Code alongside this brief
- `esg_metrics_master.csv` — the 17-metric dictionary (attached)
- You'll still need to generate `metric_timeseries.csv` (synthetic, per Section 3) —
  ask Claude Code to generate this from `company_value` in the master CSV during Step 1.
