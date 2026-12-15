"""Fixed Home Assistant export for the SSH app. No client input or arbitrary paths."""
import datetime as dt
import json
import os
from pathlib import Path
import re
from urllib.request import Request, urlopen

FIELDS = ('readiness', 'sleep', 'ourahours', 'withings', 'wakeups', 'light', 'deep', 'rem')
OPTIONAL = ('hrv',)


def get(path):
    request = Request('http://supervisor/core/api/' + path,
                      headers={'Authorization': 'Bearer ' + os.environ['SUPERVISOR_TOKEN']})
    with urlopen(request, timeout=6) as response:
        return json.load(response)


def compact(record):
    attrs = record.get('attributes') or {}
    return {
        'entity_id': record['entity_id'], 'state': record['state'],
        'last_updated': record.get('last_updated') or record.get('last_changed'),
        'attributes': {key: attrs.get(key) for key in ('data_date', 'unit_of_measurement')},
    }


def export(entities, now):
    if not set(FIELDS) <= set(entities) <= set(FIELDS + OPTIONAL) or not all(
            isinstance(v, str) and re.fullmatch(r'sensor\.[a-z0-9_]+', v) for v in entities.values()):
        raise ValueError('Invalid sensor configuration')
    sensors = {}
    for entity in entities.values():
        try:
            record = compact(get('states/' + entity))
            if record['entity_id'] == entity:
                sensors[entity] = record
        except (OSError, KeyError, ValueError):
            continue
    if not sensors:
        raise RuntimeError('No readings')
    oura = [entities[field] for field in FIELDS[:3] + OPTIONAL if field in entities]
    start = (now - dt.timedelta(days=30)).isoformat().replace('+00:00', 'Z')
    end = now.isoformat().replace('+00:00', 'Z')
    try:
        series = get(f"history/period/{start}?filter_entity_id={','.join(oura)}&end_time={end}&skip_initial_state")
        sensors['_ouraHistory'] = [compact(s) for group in series for s in group if s.get('entity_id') in oura]
    except (OSError, KeyError, ValueError):
        pass  # Current readings and the app's rolling history still work.
    return {'at': int(now.timestamp() * 1000), 'sensors': sensors}


if __name__ == '__main__':
    config = json.loads(Path(__file__).with_name('entities.json').read_text())
    print(json.dumps(export(config, dt.datetime.now(dt.timezone.utc)), separators=(',', ':')))
