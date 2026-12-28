import "dotenv/config";

// Token management (per-process; the monitor runs as a short-lived job)
let token = "";
let expiration = 0;

const ESMS_BASE = "https://esms.dialog.lk";
const REQUEST_TIMEOUT_MS = 10_000;
const SOURCE_ADDRESS = process.env.SMS_SOURCE_ADDRESS || "Chutte";

/**
 * Sends an SMS alert with the current exchange rate.
 * Throws if the message could not be sent.
 * @param {string} number - Recipient phone number
 * @param {string|number} rate - Current exchange rate
 * @returns {Promise<object>} API response
 */
export async function sendExchangeRateAlert(number, rate) {
  if (!number || String(number).trim() === "") {
    throw new Error("No recipient number provided");
  }

  const formattedNumber = formatMobileNumber(number);
  // Keep the message GSM-7 safe (plain ASCII) so it stays a single 160-char SMS segment.
  const message = `USD to LKR exchange rate is now ${Number(rate).toFixed(2)}.`;

  await ensureToken();

  let response = await postSms(formattedNumber, message);

  // Token may have expired or been revoked between login and send — re-authenticate once.
  if (response.status === 401) {
    token = "";
    expiration = 0;
    await ensureToken();
    response = await postSms(formattedNumber, message);
  }

  if (!response.ok) {
    throw new Error(`SMS API returned ${response.status}: ${await response.text()}`);
  }

  console.log("SMS sent successfully");
  return await response.json();
}

/**
 * POST an SMS to the eSMS API using the current token.
 * @param {string} mobile - Number formatted as 94XXXXXXXXX
 * @param {string} message
 * @returns {Promise<Response>}
 */
async function postSms(mobile, message) {
  return fetch(`${ESMS_BASE}/api/v2/sms`, {
    method: "POST",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      msisdn: [{ mobile }],
      sourceAddress: SOURCE_ADDRESS,
      message,
      transaction_id: generateTransactionId(),
      payment_method: 0,
    }),
  });
}

/**
 * Ensure a valid authentication token is available, logging in if needed.
 * Throws if login fails.
 */
async function ensureToken() {
  if (token && Date.now() < expiration) return;

  const response = await fetch(`${ESMS_BASE}/api/v1/login`, {
    method: "POST",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: process.env.ESMS_USERNAME,
      password: process.env.ESMS_PASSWORD,
    }),
  });

  if (!response.ok) {
    throw new Error(
      `eSMS login failed with HTTP ${response.status}: ${await response.text()}`
    );
  }

  const data = await response.json();
  if (data.status !== "success" || !data.token) {
    throw new Error(`eSMS login failed: ${data.comment ?? "unknown error"}`);
  }

  token = data.token;
  expiration = Date.now() + (Number(data.expiration) || 0) * 1000;
}

/**
 * Generate a unique transaction ID.
 * @returns {number} Epoch milliseconds, unique for one alert per run
 */
function generateTransactionId() {
  return Date.now();
}

/**
 * Format a Sri Lankan mobile number to the format required by eSMS (9477XXXXXXX).
 * Accepts 0771234567, 771234567, 94771234567, +94 77 123 4567, 0094 77 123 4567, etc.
 * Throws if the number is not a valid Sri Lankan mobile number.
 * @param {string} number - Mobile number in any common format
 * @returns {string} Formatted mobile number (94XXXXXXXXX)
 */
export function formatMobileNumber(number) {
  let digits = String(number ?? "").replace(/\D/g, "");
  if (digits.startsWith("0094")) digits = digits.slice(2);

  let national;
  if (digits.length === 11 && digits.startsWith("94")) {
    national = digits.slice(2);
  } else if (digits.length === 10 && digits.startsWith("0")) {
    national = digits.slice(1);
  } else if (digits.length === 9) {
    national = digits;
  } else {
    throw new Error(`Invalid Sri Lankan mobile number: ${number}`);
  }

  // Sri Lankan mobile numbers are 07X XXX XXXX (national part starts with 7).
  if (!/^7\d{8}$/.test(national)) {
    throw new Error(`Invalid Sri Lankan mobile number: ${number}`);
  }

  return `94${national}`;
}
