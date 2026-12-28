import "dotenv/config";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { sendExchangeRateAlert } from "./smsNotify.js";
import {
  EMPTY_STATE,
  evaluateRate,
  extractUsdRate,
  parseCooldownHours,
  parseLimit,
} from "./rateLogic.js";

// ── Required environment variables ──────────────────────────────
const REQUIRED_ENV = [
  "EXCHANGE_API",
  "SMS_RECIPIENT",
  "ESMS_USERNAME",
  "ESMS_PASSWORD",
];

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36";

// ── Config ──────────────────────────────────────────────────────

function loadConfig(env = process.env) {
  const missing = REQUIRED_ENV.filter((key) => !env[key]);
  if (missing.length > 0) {
    throw new Error(`Missing required environment variable(s): ${missing.join(", ")}`);
  }

  return {
    exchangeApi: env.EXCHANGE_API,
    limit: parseLimit(env.LIMIT),
    cooldownHours: parseCooldownHours(env.COOLDOWN_HOURS),
    smsRecipient: env.SMS_RECIPIENT,
    cacheFile: resolve(env.CACHE_FILE || ".cache/last-rate.json"),
  };
}

// ── Cache helpers ───────────────────────────────────────────────

/**
 * Read the persisted notification state.
 * Falls back to an empty state when the file is missing or corrupted.
 * @param {string} cacheFile
 * @returns {{ lastNotifiedRate: number|null, lastNotifiedAt: string|null }}
 */
function readCache(cacheFile) {
  try {
    if (!existsSync(cacheFile)) return { ...EMPTY_STATE };
    const data = JSON.parse(readFileSync(cacheFile, "utf-8"));
    const state = {
      lastNotifiedRate:
        typeof data?.lastNotifiedRate === "number" ? data.lastNotifiedRate : null,
      // Older cache files only stored `updatedAt`, which was written right after a notification.
      lastNotifiedAt:
        typeof data?.lastNotifiedAt === "string"
          ? data.lastNotifiedAt
          : typeof data?.updatedAt === "string"
            ? data.updatedAt
            : null,
    };
    console.log(
      `Last notified: ${state.lastNotifiedRate ?? "never"}${
        state.lastNotifiedAt ? ` at ${state.lastNotifiedAt}` : ""
      }`
    );
    return state;
  } catch {
    // Corrupted or unreadable — treat as no previous notification
    return { ...EMPTY_STATE };
  }
}

/**
 * Persist the notification state atomically (write to a temp file, then rename).
 * @param {string} cacheFile
 * @param {{ lastNotifiedRate: number|null, lastNotifiedAt: string|null }} state
 * @returns {boolean} True if the cache was written
 */
function writeCache(cacheFile, state) {
  try {
    const dir = dirname(cacheFile);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const tmpFile = `${cacheFile}.${process.pid}.tmp`;
    writeFileSync(
      tmpFile,
      JSON.stringify(
        { ...state, updatedAt: new Date().toISOString() },
        null,
        2
      ),
      "utf-8"
    );
    renameSync(tmpFile, cacheFile);
    console.log(`Cache updated: ${cacheFile}`);
    return true;
  } catch (err) {
    console.error(`Failed to write cache: ${err.message}`);
    return false;
  }
}

// ── Helpers ─────────────────────────────────────────────────────

/**
 * Fetch with retries and exponential backoff.
 * Retries network errors, timeouts, HTTP 429, and 5xx responses; other 4xx
 * responses fail immediately since retrying them cannot succeed.
 * @param {string} url
 * @param {{ maxAttempts?: number, baseDelayMs?: number }} [options]
 * @returns {Promise<Response>}
 */
async function fetchWithRetry(url, { maxAttempts = 3, baseDelayMs = 1000 } = {}) {
  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(10_000),
        headers: { "User-Agent": USER_AGENT },
      });
      if (res.ok) return res;

      const error = new Error(`HTTP ${res.status}: ${res.statusText}`);
      error.retryable = res.status === 429 || res.status >= 500;
      throw error;
    } catch (error) {
      lastError = error;
      const retryable = error.retryable ?? true; // network errors and timeouts are retryable
      if (!retryable || attempt === maxAttempts) break;

      const delay = baseDelayMs * 2 ** (attempt - 1);
      console.log(
        `Retry ${attempt}/${maxAttempts - 1} after ${delay}ms — ${error.message}`
      );
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  throw lastError;
}

// ── Main ────────────────────────────────────────────────────────

function logSkipped(decision, rate, limit, cooldownHours, state) {
  if (decision.reason === "no-limit") {
    console.log(
      `Rate: ${rate}. No threshold set (LIMIT is 0 or unset) — monitoring only.`
    );
  } else if (decision.reason === "below-limit") {
    console.log(
      `Rate ${rate} is within threshold (limit: ${limit}). No action.`
    );
  } else if (decision.reason === "cooldown") {
    console.log(
      `Rate ${rate} exceeds threshold ${limit}, but the last SMS was sent at ${state.lastNotifiedAt} ` +
        `(cooldown: ${cooldownHours}h). Skipping notification.`
    );
  }
}

async function main(config) {
  console.log(`[${new Date().toISOString()}] Checking exchange rates...`);

  const res = await fetchWithRetry(config.exchangeApi);
  const body = await res.json();
  const usdRate = extractUsdRate(body);
  console.log(`Current USD TTBUY rate: ${usdRate}`);

  const state = readCache(config.cacheFile);
  const decision = evaluateRate({
    rate: usdRate,
    limit: config.limit,
    state,
    now: Date.now(),
    cooldownHours: config.cooldownHours,
  });

  if (!decision.notify) {
    logSkipped(decision, usdRate, config.limit, config.cooldownHours, state);
    return;
  }

  console.log(
    `Rate ${usdRate} exceeds threshold ${config.limit} — sending SMS notification`
  );
  await sendExchangeRateAlert(config.smsRecipient, usdRate);
  // Only record the notification after the SMS was actually sent, so a failed
  // send is retried on the next run instead of being silently skipped.
  writeCache(config.cacheFile, decision.nextState);
  console.log("Notification sent successfully");
}

try {
  await main(loadConfig());
} catch (err) {
  console.error("Monitor error:", err.message);
  process.exit(1);
}
