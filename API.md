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
| `GET /api/v1/weeks?limit=` | Weekly session and set counts, volume, recorded seconds and planned minutes |
| `GET /api/v1/body` | Latest Home Assistant readings and Tonal strength score |
| `GET /api/v1/swaps?from=&to=` | Every exercise swap and its reason |
| `GET /api/v1/shots?from=&to=` | The TRT / GLP-1 dose log |
| `GET /api/v1/settings` | Exercise preferences, resting injuries, Tonal movement matches, HA entity IDs |
| `GET /api/v1/export` | All sessions with sets, weeks with activity, swaps and shots, plus the summary, lift statistics, settings and current body readings |

`move` is the app's short key for an exercise (`incline`, `deadlift`, `csrow`, ...). `GET /api/v1/lifts` lists them all.

## Time and history

A week starts on Monday in the server’s time zone. `recorded_seconds` sums measured durations. `planned_minutes` counts only workouts with no measured duration. The combined `minutes` field adds the plan minutes to the recorded seconds rounded once to minutes. For example, a 20-minute plan and two recordings totaling 4,300 seconds give 20 planned minutes and 72 recorded minutes, or 92 combined.

Session, swap and shot lists return at most 5,000 records per call. The sets endpoint returns up to 50,000 rows. The weeks endpoint returns up to 520 weeks and includes weeks with no activity. Use `/api/v1/export` for the full training log, including older records. Check `sessions.length` against `summary.total_sessions`. The export omits private connection details, paired Health summaries and active drafts. Keep a copy of the database for a full installation restore.

## Examples

Download up to 50,000 sets as a spreadsheet.

```sh
curl -H "Authorization: Bearer $API_TOKEN" "https://<server>/api/v1/sets?format=csv&limit=50000" -o sets.csv
```

Save a dated copy of your training log.

```sh
curl -fsS -H "Authorization: Bearer $API_TOKEN" https://<server>/api/v1/export -o "lockin-$(date +%F).json"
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
