/**
 * Validation module for the Data Entry view (brief Section 5).
 * Pure functions, no DOM/UI code -- app.js calls validateRow() per row and
 * renders the result table.
 *
 * Checks run IN ORDER, and (other than the unknown-metric_id case, where
 * nothing downstream is checkable) ALL of them run and ALL failures are
 * collected -- we never stop at the first error.
 *
 * Per-metric unit families / ratio structure below are validation-engine
 * config (how to check a submission), not display metadata -- metric names,
 * definitions, sources, and values still come only from esg_metrics_master.csv.
 */

const UNIT_TABLES = {
  energy: { factors: { kWh: 1, MWh: 1000, GJ: 277.778, kcal: 0.001163 } },
  water: { factors: { KL: 1, L: 0.001, litres: 0.001, liters: 0.001, gallons: 0.00378541, MLD: 1000 } },
  mass: { factors: { tonnes: 1, tonne: 1, kg: 0.001, quintal: 0.1, lb: 0.000453592 } },
  hours: { factors: { million_hours: 1, hours: 0.000001 } },
  count: { factors: { count: 1, "": 1 } },
};

// Per-metric validation config: how the entry maps to numerator/denominator,
// which unit family each side belongs to, and whether the ratio is expressed as a percent.
const VALIDATION_CONFIG = {
  E01: { hasRatio: false, numeratorFamily: "emissions" },
  E02: { hasRatio: true, numeratorFamily: "emissions", denominatorFamily: "hours", ratioAsPercent: false },
  E03: { hasRatio: true, numeratorFamily: "energy", denominatorFamily: "energy", ratioAsPercent: true },
  E04: { hasRatio: false, numeratorFamily: "water" },
  E05: { hasRatio: true, numeratorFamily: "mass", denominatorFamily: "mass", ratioAsPercent: true },
  S01: { hasRatio: true, numeratorFamily: "count", denominatorFamily: "hours", ratioAsPercent: false },
  S02: { hasRatio: true, numeratorFamily: "count", denominatorFamily: "count", ratioAsPercent: true },
  S03: { hasRatio: true, numeratorFamily: null, denominatorFamily: null, ratioAsPercent: true },
  S04: { hasRatio: true, numeratorFamily: "count", denominatorFamily: "count", ratioAsPercent: true },
  S05: { hasRatio: false, numeratorFamily: null },
  G01: { hasRatio: false, numeratorFamily: "count" },
  G02: { hasRatio: true, numeratorFamily: "count", denominatorFamily: "count", ratioAsPercent: true },
  G03: { hasRatio: true, numeratorFamily: "count", denominatorFamily: "count", ratioAsPercent: true },
  G04: { hasRatio: false, numeratorFamily: "count" },
  G05: { hasRatio: false, numeratorFamily: "count" },
  G06: { hasRatio: true, numeratorFamily: "count", denominatorFamily: "count", ratioAsPercent: true },
  G07: { hasRatio: true, numeratorFamily: "count", denominatorFamily: "count", ratioAsPercent: true },
  G08: { categorical: true, allowedValues: ["Active", "Developing", "Not Established"] },
};

const CLEAN_NUMBER_RE = /^-?\d+(\.\d+)?$/;

/** Strict numeric parse: rejects text, currency symbols, and stray commas outright (returns null). */
function parseNumericStrict(raw) {
  if (raw === undefined || raw === null) return null;
  const trimmed = String(raw).trim();
  if (!CLEAN_NUMBER_RE.test(trimmed)) return null;
  return Number(trimmed);
}

function normalizeUnit(family, submittedUnit, value) {
  if (value === null) return { value: null };
  const unitKey = (submittedUnit || "").trim();

  if (family === "percentage") {
    if (unitKey && !["%", "percent", "pct"].includes(unitKey.toLowerCase())) {
      return { error: `Unit "${submittedUnit}" not recognized for a percentage field (expected %).` };
    }
    return { value };
  }
  if (family === "emissions") {
    if (unitKey && unitKey.toLowerCase() !== "tco2e") {
      return {
        error: `Emissions must be submitted already converted to tCO2e. Unit "${submittedUnit}" looks like a raw fuel/energy quantity -- this app will not guess an emission factor.`,
      };
    }
    return { value };
  }
  if (!family) return { value }; // no conversion rule for this field (e.g. monetary amounts, index scores)

  const table = UNIT_TABLES[family];
  const factor = table.factors[unitKey] ?? table.factors[unitKey.toLowerCase()];
  if (factor === undefined) {
    return {
      error: `Unit "${submittedUnit}" is not in the allowed list for this field (${Object.keys(table.factors).filter(Boolean).join(", ")}) -- not converted, please fix.`,
    };
  }
  return { value: value * factor };
}

/**
 * Validates one submitted row against the metric dictionary.
 * @param {object} rawRow - {metric_id, geography, period, numerator, numerator_unit, denominator, denominator_unit, notes}
 *   For non-ratio metrics, `numerator` carries the single raw value.
 * @param {Array} existingEntries - already-committed in-memory entries, for duplicate detection.
 * @returns {{status: 'accepted'|'needs_review'|'rejected', errors: string[], warnings: string[], metric_id: string|null, computedValue: number|string|null, row: object}}
 */
function validateRow(rawRow, existingEntries = []) {
  const errors = [];
  const warnings = [];

  // 1. metric_id exists
  const metric = window.ESGDataLayer.getMetric(rawRow.metric_id);
  if (!metric) {
    return {
      status: "rejected",
      errors: [`Unknown metric_id "${rawRow.metric_id}" -- not found in the metric dictionary.`],
      warnings: [],
      metric_id: null,
      computedValue: null,
      row: rawRow,
    };
  }

  const cfg = VALIDATION_CONFIG[metric.metric_id];
  const dataType = metric.data_type;
  let numeratorVal = null;
  let denominatorVal = null;

  // 2. data type check
  if (cfg.categorical) {
    const submitted = rawRow.numerator ?? rawRow.raw_value;
    if (!cfg.allowedValues.includes(submitted)) {
      errors.push(`Value "${submitted}" must be one of: ${cfg.allowedValues.join(", ")}.`);
    }
  } else if (cfg.hasRatio) {
    numeratorVal = parseNumericStrict(rawRow.numerator);
    if (numeratorVal === null) errors.push(`Numerator "${rawRow.numerator}" is not a valid number.`);
    if (rawRow.denominator === undefined || rawRow.denominator === null || String(rawRow.denominator).trim() === "") {
      errors.push(`Denominator is required for ${metric.metric_id} (ratio metric).`);
    } else {
      denominatorVal = parseNumericStrict(rawRow.denominator);
      if (denominatorVal === null) errors.push(`Denominator "${rawRow.denominator}" is not a valid number.`);
    }
  } else {
    const raw = rawRow.numerator ?? rawRow.raw_value;
    numeratorVal = parseNumericStrict(raw);
    if (numeratorVal === null) errors.push(`Value "${raw}" is not a valid number.`);
  }

  // 3. unit normalization to SI (only meaningful once the raw values parsed cleanly)
  let convertedNumerator = numeratorVal;
  let convertedDenominator = denominatorVal;
  if (!cfg.categorical) {
    if (numeratorVal !== null && cfg.numeratorFamily !== undefined) {
      const conv = normalizeUnit(cfg.numeratorFamily, rawRow.numerator_unit, numeratorVal);
      if (conv.error) errors.push(conv.error);
      else convertedNumerator = conv.value;
    }
    if (cfg.hasRatio && denominatorVal !== null && cfg.denominatorFamily !== undefined) {
      const conv = normalizeUnit(cfg.denominatorFamily, rawRow.denominator_unit, denominatorVal);
      if (conv.error) errors.push(conv.error);
      else convertedDenominator = conv.value;
    }
  }

  // 5. denominator != 0 (hard reject)
  if (cfg.hasRatio && denominatorVal !== null && denominatorVal === 0) {
    errors.push(`Denominator is zero -- cannot compute a ratio for ${metric.metric_id}.`);
  }

  let computedValue = null;
  if (errors.length === 0) {
    if (cfg.categorical) {
      computedValue = rawRow.numerator ?? rawRow.raw_value;
    } else if (cfg.hasRatio) {
      computedValue = convertedNumerator / convertedDenominator;
      if (cfg.ratioAsPercent) computedValue *= 100;
    } else {
      computedValue = convertedNumerator;
    }
  }

  // 4. range/sanity check (soft flag -- needs_review, never a hard reject)
  if (typeof computedValue === "number") {
    if (dataType === "percentage" && (computedValue < 0 || computedValue > 100)) {
      warnings.push(`Value ${computedValue.toFixed(1)}% is outside the plausible 0-100% range -- needs review.`);
    }
    if (metric.metric_id === "S01" && computedValue > 20) {
      warnings.push(`LTIFR ${computedValue.toFixed(2)} is unusually high (>20) -- needs review.`);
    }
    if (["G01", "G04", "G05"].includes(metric.metric_id) && computedValue < 0) {
      warnings.push(`Recall/observation count cannot be negative -- needs review.`);
    }
  }

  // 6. geography validation (6-digit Indian pincode) -- flags the row, never rejects the whole file
  if (rawRow.geography !== undefined && rawRow.geography !== null && String(rawRow.geography).trim() !== "") {
    if (!/^\d{6}$/.test(String(rawRow.geography).trim())) {
      warnings.push(`Geography "${rawRow.geography}" is not a valid 6-digit Indian pincode -- flagged for review.`);
    }
  }

  // 7. duplicate detection
  const dup = existingEntries.find(
    (e) => e.metric_id === metric.metric_id && e.geography === rawRow.geography && e.period === rawRow.period
  );
  if (dup) {
    warnings.push(
      `Duplicate: ${metric.metric_id} / geography=${rawRow.geography || "-"} / period=${rawRow.period || "-"} was already submitted -- confirm overwrite vs. keep both.`
    );
  }

  const status = errors.length > 0 ? "rejected" : warnings.length > 0 ? "needs_review" : "accepted";
  return { status, errors, warnings, metric_id: metric.metric_id, computedValue, row: rawRow };
}

window.ESGValidation = { validateRow, VALIDATION_CONFIG, parseNumericStrict };
