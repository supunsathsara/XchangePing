import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_COOLDOWN_HOURS,
  EMPTY_STATE,
  evaluateRate,
  extractUsdRate,
  parseCooldownHours,
  parseLimit,
} from "../rateLogic.js";

const HOUR = 60 * 60 * 1000;
const NOW = Date.parse("2026-07-11T04:00:00.000Z");

describe("parseLimit", () => {
  it("returns null when unset, empty, or zero (monitoring only)", () => {
    assert.equal(parseLimit(undefined), null);
    assert.equal(parseLimit(null), null);
    assert.equal(parseLimit(""), null);
    assert.equal(parseLimit("   "), null);
    assert.equal(parseLimit("0"), null);
    assert.equal(parseLimit("0.00"), null);
  });

  it("parses positive numbers", () => {
    assert.equal(parseLimit("300.00"), 300);
    assert.equal(parseLimit(" 294.5 "), 294.5);
  });

  it("rejects non-numeric, negative, and malformed values", () => {
    for (const raw of ["abc", "-1", "294,50", "Infinity", "NaN"]) {
      assert.throws(() => parseLimit(raw), /Invalid LIMIT/);
    }
  });
});

describe("parseCooldownHours", () => {
  it("defaults to 22 hours when unset or empty", () => {
    assert.equal(DEFAULT_COOLDOWN_HOURS, 22);
    assert.equal(parseCooldownHours(undefined), DEFAULT_COOLDOWN_HOURS);
    assert.equal(parseCooldownHours(""), 22);
    assert.equal(parseCooldownHours("  "), 22);
  });

  it("parses zero and positive values", () => {
    assert.equal(parseCooldownHours("0"), 0);
    assert.equal(parseCooldownHours("12"), 12);
    assert.equal(parseCooldownHours("1.5"), 1.5);
  });

  it("rejects negative or non-numeric values", () => {
    assert.throws(() => parseCooldownHours("-1"), /Invalid COOLDOWN_HOURS/);
    assert.throws(() => parseCooldownHours("abc"), /Invalid COOLDOWN_HOURS/);
  });
});

describe("extractUsdRate", () => {
  const validBody = {
    data: [
      { CurrCode: "GBP", TTBUY: "380.1234" },
      { CurrCode: "USD", TTBUY: "301.4567" },
    ],
  };

  it("extracts the USD TTBUY rate", () => {
    assert.equal(extractUsdRate(validBody), 301.4567);
  });

  it("accepts numeric TTBUY values", () => {
    assert.equal(
      extractUsdRate({ data: [{ CurrCode: "USD", TTBUY: 305.5 }] }),
      305.5
    );
  });

  it("throws on malformed response shapes", () => {
    assert.throws(() => extractUsdRate(null), /Invalid API response/);
    assert.throws(() => extractUsdRate({}), /Invalid API response/);
    assert.throws(() => extractUsdRate({ data: "nope" }), /Invalid API response/);
  });

  it("throws when USD is missing", () => {
    assert.throws(
      () => extractUsdRate({ data: [{ CurrCode: "GBP", TTBUY: "380.1" }] }),
      /USD rate not found/
    );
  });

  it("throws instead of returning NaN when TTBUY is missing or invalid", () => {
    for (const TTBUY of [undefined, null, "", "N/A", "0", "-5", "301.5abc"]) {
      assert.throws(
        () => extractUsdRate({ data: [{ CurrCode: "USD", TTBUY }] }),
        /Invalid USD TTBUY/,
        `expected TTBUY ${JSON.stringify(TTBUY)} to be rejected`
      );
    }
  });
});

describe("evaluateRate", () => {
  it("never notifies when no limit is configured", () => {
    const result = evaluateRate({ rate: 500, limit: null, state: EMPTY_STATE, now: NOW });
    assert.equal(result.notify, false);
    assert.equal(result.reason, "no-limit");
  });

  it("does not notify when the rate is at or below the limit", () => {
    for (const rate of [299.99, 300]) {
      const result = evaluateRate({ rate, limit: 300, state: EMPTY_STATE, now: NOW });
      assert.equal(result.notify, false);
      assert.equal(result.reason, "below-limit");
    }
  });

  it("notifies the first time the rate exceeds the limit", () => {
    const result = evaluateRate({ rate: 301.25, limit: 300, state: EMPTY_STATE, now: NOW });
    assert.equal(result.notify, true);
    assert.equal(result.reason, "threshold-exceeded");
    assert.deepEqual(result.nextState, {
      lastNotifiedRate: 301.25,
      lastNotifiedAt: new Date(NOW).toISOString(),
    });
  });

  it("suppresses notifications while within the cooldown window", () => {
    const state = { lastNotifiedRate: 301.25, lastNotifiedAt: new Date(NOW).toISOString() };
    const result = evaluateRate({ rate: 305, limit: 300, state, now: NOW + 10 * HOUR });
    assert.equal(result.notify, false);
    assert.equal(result.reason, "cooldown");
    assert.deepEqual(result.nextState, state);
  });

  it("sends a reminder once the cooldown has elapsed while still above the limit", () => {
    const state = { lastNotifiedRate: 301.25, lastNotifiedAt: new Date(NOW).toISOString() };
    const result = evaluateRate({ rate: 305, limit: 300, state, now: NOW + 24 * HOUR });
    assert.equal(result.notify, true);
    assert.deepEqual(result.nextState, {
      lastNotifiedRate: 305,
      lastNotifiedAt: new Date(NOW + 24 * HOUR).toISOString(),
    });
  });

  it("re-notifies when the rate drops below the limit and crosses back after the cooldown", () => {
    // The old exact-rate dedupe skipped this because the rate matched the last notification.
    const state = { lastNotifiedRate: 301, lastNotifiedAt: new Date(NOW).toISOString() };
    const below = evaluateRate({ rate: 299, limit: 300, state, now: NOW + 10 * HOUR });
    assert.equal(below.notify, false);

    const back = evaluateRate({
      rate: 301,
      limit: 300,
      state: below.nextState,
      now: NOW + 30 * HOUR,
    });
    assert.equal(back.notify, true);
    assert.equal(back.nextState.lastNotifiedRate, 301);
  });

  it("still respects the cooldown when the rate crosses back shortly after an alert", () => {
    const state = { lastNotifiedRate: 301, lastNotifiedAt: new Date(NOW).toISOString() };
    const back = evaluateRate({ rate: 301, limit: 300, state, now: NOW + 20 * HOUR });
    assert.equal(back.notify, false);
    assert.equal(back.reason, "cooldown");
  });

  it("treats missing or unparsable timestamps as cooldown elapsed", () => {
    const missing = evaluateRate({
      rate: 305,
      limit: 300,
      state: { lastNotifiedRate: 305, lastNotifiedAt: null },
      now: NOW,
    });
    assert.equal(missing.notify, true);

    const corrupt = evaluateRate({
      rate: 305,
      limit: 300,
      state: { lastNotifiedRate: 305, lastNotifiedAt: "not-a-date" },
      now: NOW,
    });
    assert.equal(corrupt.notify, true);
  });

  it("alerts on every run while above the limit when cooldown is 0", () => {
    const state = { lastNotifiedRate: 305, lastNotifiedAt: new Date(NOW).toISOString() };
    const result = evaluateRate({
      rate: 305,
      limit: 300,
      state,
      now: NOW + 1000,
      cooldownHours: 0,
    });
    assert.equal(result.notify, true);
  });

  it("keeps a daily cadence with realistic GitHub Actions cron jitter", () => {
    // Cron runs at 04:17 and 14:17 UTC. Alert run starts 1h50m late (06:07 UTC).
    const first = evaluateRate({
      rate: 305,
      limit: 300,
      state: EMPTY_STATE,
      now: Date.parse("2026-07-11T06:07:00.000Z"),
    });
    assert.equal(first.notify, true);

    // Same-day 14:17 run is only ~8h later — suppressed.
    const sameDay = evaluateRate({
      rate: 305,
      limit: 300,
      state: first.nextState,
      now: Date.parse("2026-07-11T14:17:00.000Z"),
    });
    assert.equal(sameDay.notify, false);
    assert.equal(sameDay.reason, "cooldown");

    // Next-day 04:17 run starts on time: 22h10m after the delayed alert — still sends.
    const nextDay = evaluateRate({
      rate: 305,
      limit: 300,
      state: first.nextState,
      now: Date.parse("2026-07-12T04:17:00.000Z"),
    });
    assert.equal(nextDay.notify, true);
  });

  it("does not double-alert across the 14h overnight gap when the next run is slightly delayed", () => {
    const first = evaluateRate({
      rate: 305,
      limit: 300,
      state: EMPTY_STATE,
      now: Date.parse("2026-07-11T14:17:00.000Z"),
    });
    assert.equal(first.notify, true);

    // Next-day 04:17 run arrives an hour late: 15h after the previous alert.
    const nextDay = evaluateRate({
      rate: 305,
      limit: 300,
      state: first.nextState,
      now: Date.parse("2026-07-12T05:17:00.000Z"),
    });
    assert.equal(nextDay.notify, false);
    assert.equal(nextDay.reason, "cooldown");
  });

  it("supports custom cooldowns", () => {
    const state = { lastNotifiedRate: 305, lastNotifiedAt: new Date(NOW).toISOString() };
    const within = evaluateRate({
      rate: 305,
      limit: 300,
      state,
      now: NOW + 5 * HOUR,
      cooldownHours: 6,
    });
    assert.equal(within.notify, false);

    const elapsed = evaluateRate({
      rate: 305,
      limit: 300,
      state,
      now: NOW + 6 * HOUR,
      cooldownHours: 6,
    });
    assert.equal(elapsed.notify, true);
  });
});
