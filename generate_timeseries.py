#!/usr/bin/env python3
"""
Generates metric_timeseries.csv (long format: metric_id, date, value, is_synthetic)
for the Pharma ESG Dashboard prototype.

Scope, per CLAUDE_CODE_BUILD_BRIEF.md Section 3 + user instruction:
- Only metrics with a real company_value get a synthetic series. TBD metrics are
  skipped entirely (S03, S05, G01, G02, G03, G04, G06, G07).
- G08 (Enterprise Risk Management Maturity) is also skipped: its value ("Active")
  is categorical, not numeric, so a "+/-3-5% noise" model doesn't apply to it.
- G05 (Product Quality & Recalls) has a real but compound value in the master CSV
  ("22 voluntary / 0 forced"). It's parsed into a single total-recalls count (22)
  for the purposes of this synthetic series; this is a parsing choice, not a value
  present verbatim in the source BRSR disclosure.

Noise model: value = company_value * (1 + noise_pct), noise_pct ~ Normal(0, 0.035)
clipped to [-0.05, 0.05] per point, independent per day (no drift/trend applied --
trend_yoy_pct from the master CSV is intentionally NOT baked in, since the brief
only asked for noise around the current value, not a simulated historical trend).
Daily granularity is generated for a full 2-year window; the data-access layer
resamples this same series down to monthly points for the 1yr/2yr views rather
than maintaining a second, separately-generated coarser series.
"""
import random
import csv
from datetime import date, timedelta

random.seed(42)

END_DATE = date(2026, 7, 19)  # anchor "today" per session context
DAYS_BACK = 730  # 2 years of daily points

# (metric_id, base_value, round_ndigits, clip_min, clip_max)
METRICS = [
    ("E01", 304185, 0, 0, None),          # GHG Emissions (Scope 1+2), tCO2e
    ("E02", 1.1, 2, 0, None),             # GHG Emissions Intensity
    ("E03", 48, 1, 0, 100),               # Renewable Energy Share, %
    ("E04", 1.89, 3, 0, None),            # Water Consumption, Million KL
    ("E05", 99, 1, 0, 100),               # Hazardous Waste Recycled, %
    ("S01", 0.14, 2, 0, None),            # LTIFR
    ("S02", 42.5, 1, 0, 100),             # H&S / Skill Training Compliance, %
    ("S04", 36.4, 1, 0, 100),             # DEI - Women on Board/Workforce, %
    ("G05", 22, 0, 0, None),              # Product Quality & Recalls (total = 22 voluntary + 0 forced)
]

SKIPPED_TBD = ["S03", "S05", "G01", "G02", "G03", "G04", "G06", "G07"]
SKIPPED_NON_NUMERIC = ["G08"]

def noisy_value(base, ndigits, clip_min, clip_max):
    noise_pct = random.gauss(0, 0.035)
    noise_pct = max(-0.05, min(0.05, noise_pct))
    v = base * (1 + noise_pct)
    if clip_min is not None:
        v = max(clip_min, v)
    if clip_max is not None:
        v = min(clip_max, v)
    v = round(v, ndigits)
    if ndigits == 0:
        v = int(v)
    return v

rows = []
for metric_id, base, ndigits, clip_min, clip_max in METRICS:
    for i in range(DAYS_BACK, -1, -1):
        d = END_DATE - timedelta(days=i)
        v = noisy_value(base, ndigits, clip_min, clip_max)
        rows.append((metric_id, d.isoformat(), v, "true"))

out_path = "esg_metrics_master.csv".replace("esg_metrics_master.csv", "metric_timeseries.csv")
with open(out_path, "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(["metric_id", "date", "value", "is_synthetic"])
    w.writerows(rows)

print(f"Wrote {len(rows)} rows to {out_path}")
print(f"Metrics included ({len(METRICS)}): {[m[0] for m in METRICS]}")
print(f"Skipped as TBD ({len(SKIPPED_TBD)}): {SKIPPED_TBD}")
print(f"Skipped as non-numeric ({len(SKIPPED_NON_NUMERIC)}): {SKIPPED_NON_NUMERIC}")
