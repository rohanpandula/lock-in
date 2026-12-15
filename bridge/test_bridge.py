import datetime as dt
import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch
import subprocess

import export
import pull


class ExportTests(unittest.TestCase):
    entities = {field: 'sensor.' + field for field in export.FIELDS}
    now = dt.datetime.now(dt.timezone.utc)

    def record(self, entity):
        return {'entity_id': entity, 'state': '70', 'last_updated': self.now.isoformat(),
                'attributes': {'data_date': '2026-01-01', 'private': 'omit-me'}}

    def test_only_expected_fields_and_oura_history_leave_ha(self):
        def get(path):
            if path.startswith('states/'):
                self.assertIn(path.split('/')[1], self.entities.values())
                return self.record(path.split('/')[1])
            self.assertIn('filter_entity_id=sensor.readiness,sensor.sleep,sensor.ourahours&', path)
            return [[self.record('sensor.sleep'), self.record('sensor.other')]]
        with patch.object(export, 'get', side_effect=get):
            data = export.export(self.entities, self.now)
        self.assertEqual(len(data['sensors']), 9)
        self.assertNotIn('omit-me', json.dumps(data))
        self.assertNotIn('sensor.other', json.dumps(data))
        self.assertTrue(pull.valid(data, 120))

    def test_history_failure_keeps_states_but_full_failure_is_rejected(self):
        def get(path):
            if path == 'states/sensor.readiness':
                return self.record('sensor.readiness')
            raise OSError()
        with patch.object(export, 'get', side_effect=get):
            self.assertEqual(list(export.export(self.entities, self.now)['sensors']), ['sensor.readiness'])
        with patch.object(export, 'get', side_effect=OSError), self.assertRaises(RuntimeError):
            export.export(self.entities, self.now)

    def test_hrv_is_optional_and_selected_history_stays_narrow(self):
        config = {**self.entities, 'hrv': 'sensor.nightly_hrv'}
        def get(path):
            if path.startswith('states/'):
                return self.record(path.split('/')[1])
            self.assertIn('sensor.ourahours,sensor.nightly_hrv&', path)
            return [[self.record('sensor.nightly_hrv'), self.record('sensor.unrelated')]]
        with patch.object(export, 'get', side_effect=get):
            result = export.export(config, self.now)['sensors']
        self.assertIn('sensor.nightly_hrv', result)
        self.assertEqual([v['entity_id'] for v in result['_ouraHistory']], ['sensor.nightly_hrv'])
        with patch.object(export, 'get') as get, self.assertRaises(ValueError):
            export.export({**config, 'hr': 'sensor.pulse'}, self.now)
        get.assert_not_called()

    def test_bad_sensor_path_cannot_change_the_query(self):
        with patch.object(export, 'get') as get, self.assertRaises(ValueError):
            export.export({**self.entities, 'sleep': 'sensor.sleep?extra=1'}, self.now)
        get.assert_not_called()


class PullTests(unittest.TestCase):
    def test_atomic_replacement_and_bad_response_retention(self):
        with tempfile.TemporaryDirectory() as root, patch.dict('os.environ', {'BRIDGE_SSH':'admin@ha.local'}), \
                patch.object(subprocess, 'run') as run, patch.object(pull, 'SNAPSHOT', Path(root) / 'sensors.json'):
            snapshot = {'at': int(time.time()*1000), 'sensors': {'sensor.sleep': {'entity_id':'sensor.sleep','state':'69'}}}
            run.return_value.stdout = json.dumps(snapshot)
            pull.read()
            self.assertIn('StrictHostKeyChecking=yes', run.call_args.args[0])
            self.assertEqual(pull.SNAPSHOT.stat().st_mode & 0o777, 0o600)
            for broken in ('', '{}', '{"sensors":{},"at":0}', json.dumps({**snapshot, 'at':0})):
                run.return_value.stdout = broken
                with self.assertRaises((ValueError, KeyError)):
                    pull.read()
                self.assertEqual(json.loads(pull.SNAPSHOT.read_text()), snapshot)


if __name__ == '__main__':
    unittest.main()
