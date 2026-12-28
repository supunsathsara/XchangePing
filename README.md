# XchangePing

Monitors USD/LKR exchange rates and sends an SMS alert via Dialog eSMS when the rate crosses a configured threshold.

## How it works

1. Fetches the current USD buying rate (TTBUY) from a configured exchange rate API
2. Compares it against a threshold (`LIMIT`)
3. If the rate exceeds the threshold, sends an SMS notification via the Dialog eSMS API — at most once per cooldown window (`COOLDOWN_HOURS`, default 24h).

### Alerting rules

- **Above the limit** → SMS, as long as the cooldown has elapsed since the last SMS. A rate that stays high re-alerts at most once per cooldown; rapid swings around the limit cannot spam you.
- **At or below the limit** → no SMS. The next time the rate exceeds the limit (and the cooldown has elapsed) you are notified again, even if the rate is the same value as an earlier alert.
- **Cooldown**: if the rate is above the limit but the last SMS was sent less than `COOLDOWN_HOURS` ago, the notification is skipped. Set `COOLDOWN_HOURS=0` to disable the cooldown and alert on every run while above the limit.
- **Failed sends are retried**: the notification state is only saved after the SMS was actually sent. If the exchange API or eSMS fails, the run exits non-zero (so the GitHub Actions run turns red) and the next run tries again.

The last notified rate and time are persisted in a local cache file (`.cache/last-rate.json` by default). The GitHub Actions workflow carries this file between runs using `actions/cache`.

Designed to run as a **GitHub Actions cron job** (twice daily by default) or locally.

## Prerequisites

- Node.js 18+
- A Dialog eSMS account (Sri Lanka)
- An exchange rate API endpoint

## Setup

```bash
# Clone and install
npm install

# Copy the environment file and fill in your values
cp .env.example .env

# Run manually
npm start

# Run the tests (uses the built-in node:test runner, no extra dependencies)
npm test
```

## Environment Variables

| Variable             | Required | Description                                                              |
|----------------------|----------|--------------------------------------------------------------------------|
| `EXCHANGE_API`       | ✅       | Full URL to the exchange rate JSON endpoint                              |
| `LIMIT`              | ❌       | Rate threshold (e.g. `300.00`). Unset or `0` = monitoring only (no alerts) |
| `COOLDOWN_HOURS`     | ❌       | Minimum hours between two SMS alerts (default: `24`, `0` = no cooldown)  |
| `SMS_RECIPIENT`      | ✅       | Phone number to receive the SMS alert (Sri Lankan mobile, e.g. `0771234567` or `+94771234567`) |
| `ESMS_USERNAME`      | ✅       | Dialog eSMS API username                                                 |
| `ESMS_PASSWORD`      | ✅       | Dialog eSMS API password                                                 |
| `SMS_SOURCE_ADDRESS` | ❌       | Sender name shown on the SMS (default: `Chutte`)                         |

Invalid values (for example a non-numeric `LIMIT` or a malformed phone number) fail the run with a clear error instead of silently disabling alerts.

## GitHub Actions

The workflow runs automatically at **4:00 UTC** and **14:00 UTC** daily. You can also trigger it manually via the GitHub UI with an optional `limit` override.

Every run executes the test suite before the monitor.

### Required repository secrets

- `EXCHANGE_API`
- `SMS_RECIPIENT`
- `ESMS_USERNAME`
- `ESMS_PASSWORD`

### Optional repository variables

- `EXCHANGE_RATE_LIMIT` — used as the default threshold when `LIMIT` is not overridden manually
- `COOLDOWN_HOURS` — minimum hours between two SMS alerts (default: `24`)

A `CI` workflow (`.github/workflows/ci.yml`) runs `npm test` on every push to `main` and on pull requests.
