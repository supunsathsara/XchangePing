/**
 * Pure rate-evaluation logic, kept free of I/O so it can be unit tested.
 */

// 22h (not 24h) on purpose: with twice-daily cron runs ~10h/14h apart, a 24h
// window sits exactly on the next-day run boundary, so normal GitHub Actions
// scheduling jitter (runs starting a few minutes late) skips the daily reminder
// and stretches the gap to ~34h. 22h absorbs up to 2h of jitter while staying
// above the 14h overnight gap, so the two runs in one day never both alert.
export const DEFAULT_COOLDOWN_HOURS = 22;

export const EMPTY_STATE = Object.freeze({
  lastNotifiedRate: null,
  lastNotifiedAt: null,
});

/**
 * Parse the LIMIT threshold. Unset, empty, or 0 means "monitoring only" (returns null).
 * @param {string|undefined|null} raw
 * @returns {number|null}
 */
export function parseLimit(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return null;

  const value = Number(String(raw).trim());
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(
      `Invalid LIMIT "${raw}" — expected a positive number (e.g. 300.00), or 0/unset to disable alerts`
    );
  }
  return value === 0 ? null : value;
}

/**
 * Parse COOLDOWN_HOURS: the minimum time between two SMS alerts.
 * @param {string|undefined|null} raw
 * @returns {number} Hours; defaults to 24 when unset or empty.
 */
export function parseCooldownHours(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return DEFAULT_COOLDOWN_HOURS;
  }

  const hours = Number(String(raw).trim());
  if (!Number.isFinite(hours) || hours < 0) {
    throw new Error(
      `Invalid COOLDOWN_HOURS "${raw}" — expected a non-negative number of hours`
    );
  }
  return hours;
}

/**
 * Extract the USD buying rate (TTBUY) from the exchange-rate API response.
 * @param {unknown} body - Parsed JSON response
 * @returns {number}
 */
export function extractUsdRate(body) {
  if (!body || !Array.isArray(body.data)) {
    throw new Error("Invalid API response format — expected { data: [...] }");
  }

  const usd = body.data.find((currency) => currency?.CurrCode === "USD");
  if (!usd) {
    throw new Error("USD rate not found in API response");
  }

  const rate =
    typeof usd.TTBUY === "number"
      ? usd.TTBUY
      : Number(String(usd.TTBUY ?? "").trim());

  if (!Number.isFinite(rate) || rate <= 0) {
    throw new Error(
      `Invalid USD TTBUY rate in API response: ${JSON.stringify(usd.TTBUY)}`
    );
  }
  return rate;
}

/**
 * Decide whether an SMS should be sent for the current rate.
 *
 * Policy: alert whenever the rate exceeds the limit, but never more than once per
 * cooldown window. A rate that stays above the limit gets a reminder at most once
 * per cooldown, and wobbling above/below cannot spam. A cooldown of 0 disables the
 * cooldown and alerts on every run while the rate is above the limit.
 *
 * @param {object} params
 * @param {number} params.rate - Current USD rate
 * @param {number|null} params.limit - Threshold; null = monitoring only
 * @param {{ lastNotifiedRate: number|null, lastNotifiedAt: string|null }} [params.state]
 * @param {number} [params.now] - Current time in epoch milliseconds
 * @param {number} [params.cooldownHours] - Minimum hours between two alerts
 * @returns {{
 *   notify: boolean,
 *   reason: "no-limit" | "below-limit" | "cooldown" | "threshold-exceeded",
 *   nextState: { lastNotifiedRate: number|null, lastNotifiedAt: string|null }
 * }}
 */
export function evaluateRate({
  rate,
  limit,
  state = EMPTY_STATE,
  now = Date.now(),
  cooldownHours = DEFAULT_COOLDOWN_HOURS,
}) {
  const current = {
    lastNotifiedRate:
      typeof state?.lastNotifiedRate === "number" ? state.lastNotifiedRate : null,
    lastNotifiedAt:
      typeof state?.lastNotifiedAt === "string" ? state.lastNotifiedAt : null,
  };

  if (limit === null || limit === undefined) {
    return { notify: false, reason: "no-limit", nextState: current };
  }

  if (rate <= limit) {
    return { notify: false, reason: "below-limit", nextState: current };
  }

  const cooldownMs = cooldownHours * 60 * 60 * 1000;
  const lastNotifiedMs = current.lastNotifiedAt
    ? Date.parse(current.lastNotifiedAt)
    : NaN;
  const cooldownElapsed =
    cooldownMs === 0 ||
    Number.isNaN(lastNotifiedMs) ||
    now - lastNotifiedMs >= cooldownMs;

  if (!cooldownElapsed) {
    return { notify: false, reason: "cooldown", nextState: current };
  }

  return {
    notify: true,
    reason: "threshold-exceeded",
    nextState: {
      lastNotifiedRate: rate,
      lastNotifiedAt: new Date(now).toISOString(),
    },
  };
}
