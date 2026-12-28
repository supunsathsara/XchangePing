# XchangePing

Monitors USD/LKR exchange rates and sends an SMS alert via Dialog eSMS when the rate crosses a configured threshold.

## How it works

1. Fetches the current USD buying rate (TTBUY) from a configured exchange rate API
2. Compares it against a threshold (`LIMIT`)
3. If the rate exceeds the threshold, sends an SMS notification via the Dialog eSMS API — at most once per cooldown window (`COOLDOWN_HOURS`, default 22h).

### Alerting rules

- **Above the limit** → SMS, as long as the cooldown has elapsed since the last SMS. A rate that stays high re-alerts at most once per cooldown; rapid swings around the limit cannot spam you.
- **At or below the limit** → no SMS. The next time the rate exceeds the limit (and the cooldown has elapsed) you are notified again, even if the rate is the same value as an earlier alert.
- **Cooldown**: if the rate is above the limit but the last SMS was sent less than `COOLDOWN_HOURS` ago, the notification is skipped. Set `COOLDOWN_HOURS=0` to disable the cooldown and alert on every run while above the limit.
- **Failed sends are retried**: the notification state is only saved after the SMS was actually sent. If the exchange API or eSMS fails, the run exits non-zero (so the GitHub Actions run turns red) and the next run tries again.

The last notified rate and time are persisted in a local cache file (`.cache/last-rate.json` by default). The GitHub Actions workflow carries this file between runs using `actions/cache`.

Designed to run as a **GitHub Actions cron job** (twice daily by default) or locally.

## Prerequisites

- Node.js 22+ (any supported LTS line; CI runs on the Active LTS, Node 26)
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
| `COOLDOWN_HOURS`     | ❌       | Minimum hours between two SMS alerts (default: `22`, `0` = no cooldown)  |
| `SMS_RECIPIENT`      | ✅       | Phone number to receive the SMS alert (Sri Lankan mobile, e.g. `0771234567` or `+94771234567`) |
| `ESMS_USERNAME`      | ✅       | Dialog eSMS API username                                                 |
| `ESMS_PASSWORD`      | ✅       | Dialog eSMS API password                                                 |
| `SMS_SOURCE_ADDRESS` | ❌       | Sender name shown on the SMS (default: `Chutte`)                         |

Invalid values (for example a non-numeric `LIMIT` or a malformed phone number) fail the run with a clear error instead of silently disabling alerts.

## GitHub Actions

The workflow runs automatically at **04:17 UTC** and **14:17 UTC** daily (09:47 and 19:47 Sri Lanka time). You can also trigger it manually via the GitHub UI with an optional `limit` override.

Every run executes the test suite before the monitor.

### Cron timing and reliability

GitHub Actions `schedule` is best-effort, so the alerting is designed not to depend on exact start times:

- **Runs can be delayed** (most at the top of the hour, which is why the cron uses `:17`) **or occasionally dropped** under load. A dropped or late run just means that run is skipped — the next one (10h or 14h later) evaluates the rate again.
- **Why the default cooldown is 22h, not 24h:** runs are 10h/14h apart and the standard cadence is one alert per day. A 24h window lands exactly on the next-day run boundary, so a few minutes of scheduler jitter would skip the daily reminder and stretch it to ~34h. 22h absorbs up to 2h of delay while staying above the 14h overnight gap, so the two runs in one day never both alert. If a run is delayed by more than 2h, the alert moves to the other run slot (~34h gap) and then continues daily in that slot. In all cases at least 22h passes between two SMS.
- **Scheduled workflows in public repositories are disabled after 60 days without repository activity.** GitHub emails the owner, and the workflow can be re-enabled from the Actions tab.
- A manual `workflow_dispatch` run that sends an SMS also starts a new cooldown window.
- Runs are serialized (`concurrency` group) so a scheduled run and a manual run cannot overlap and send duplicates.

### Required repository secrets

- `EXCHANGE_API`
- `SMS_RECIPIENT`
- `ESMS_USERNAME`
- `ESMS_PASSWORD`

### Optional repository variables

- `EXCHANGE_RATE_LIMIT` — used as the default threshold when `LIMIT` is not overridden manually
- `COOLDOWN_HOURS` — minimum hours between two SMS alerts (default: `22`)

A `CI` workflow (`.github/workflows/ci.yml`) runs `npm test` on every push to `main` and on pull requests.
