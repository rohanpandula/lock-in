# Lock In data API

Read-only training data under `/api/v1`. A paired device sees its own log. A standalone bearer token reads the original owner’s log. Local browser and phone-only logs stay on their devices.

## Auth

Set `API_TOKEN` in `.env` (`openssl rand -hex 32`), restart, then send it as a bearer token over HTTPS.

```sh
curl -H "Authorization: Bearer $API_TOKEN" https://<server>/api/v1/summary
```

The token only opens `GET /api/v1/...`. It cannot log workouts, change settings or reach anything else. Passwords and Tonal / Home Assistant tokens are never returned.

Dates are `YYYY-MM-DD` in the server's timezone. Weights are pounds.

## Endpoints

| Endpoint | What you get |
|---|---|
| `GET /api/v1` | This list, as JSON |
| `GET /api/v1/summary` | Days since last session, this week's counts, each muscle group's clock |
| `GET /api/v1/today?minutes=20\|45\|60` | The session the app would prescribe right now, with weights. Optional `kind=LIFT\|AERO`, `effort=easy\|normal\|push` |
| `GET /api/v1/sessions?from=&to=&limit=` | Workouts, newest first, each with its sets |
| `GET /api/v1/sets?move=&from=&to=&limit=&format=csv` | Every logged set as flat rows. `format=csv` for spreadsheets |
| `GET /api/v1/lifts` | One row per exercise: preference, last trained, heaviest, last working sets, next prescribed weight and why |
| `GET /api/v1/weeks?limit=` | Per-week totals: sessions, sets, volume, minutes |
| `GET /api/v1/body` | Latest Home Assistant readings and Tonal strength score |
| `GET /api/v1/swaps?from=&to=` | Every exercise swap and its reason |
| `GET /api/v1/shots?from=&to=` | The TRT / GLP-1 dose log |
| `GET /api/v1/settings` | Exercise preferences, resting injuries, Tonal movement matches, HA entity IDs |
| `GET /api/v1/export` | Everything above in one document. Use it for backups |

`move` is the app's short key for an exercise (`incline`, `deadlift`, `csrow`, ...). `GET /api/v1/lifts` lists them all.

## Examples

All sets as a spreadsheet:

```sh
curl -H "Authorization: Bearer $API_TOKEN" "http://<server>:8787/api/v1/sets?format=csv" -o sets.csv
```

Nightly backup:

```sh
curl -fsS -H "Authorization: Bearer $API_TOKEN" http://<server>:8787/api/v1/export -o "lockin-$(date +%F).json"
```

Home Assistant sensor for "days since last workout" (`configuration.yaml`), which you can then use in a notification automation:

```yaml
rest:
  - resource: https://<server>/api/v1/summary
    headers:
      Authorization: !secret lockin_api_token   # "Bearer <token>"
    scan_interval: 900
    sensor:
      - name: Lock In days since last session
        value_template: "{{ value_json.days_since_last_session }}"
      - name: Lock In sessions this week
        value_template: "{{ value_json.sessions_this_week }}"
```

## Sleep data

`GET /api/v1/body` includes `recovery` with the active source, fatigue estimate, explanation, excluded readings, suggestedMinutes, rebound, per-metric baseline counts and medians, and a dated readiness series. The source is `oura`, `withings` or null. See the README for the freshness and priority rules.
