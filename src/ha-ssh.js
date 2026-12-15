// Optional local preview transport for an existing HA SSH app. No token
// leaves HA. The SSH command is constant and accepts only allowlisted sensors.
import { execFile } from 'node:child_process';

export function readSensors(host, ids, historyPath = '') {
  if (!/^[\w.]+@[\w.-]+$/.test(host)) throw new Error('Invalid HA SSH destination.');
  const allowed = [...new Set(ids.filter(id => /^sensor\.[a-z0-9_]+$/.test(id)))];
  const script = `
import json, os, urllib.request
out = {}
def get(path, timeout):
    req = urllib.request.Request('http://supervisor/core' + path, headers={'Authorization':'Bearer ' + os.environ['SUPERVISOR_TOKEN']})
    with urllib.request.urlopen(req, timeout=timeout) as response:
        return json.load(response)
def compact(s):
    a = s.get('attributes', {})
    return dict(entity_id=s.get('entity_id'), state=s['state'], last_updated=s.get('last_updated') or s.get('last_changed'),
                attributes={k:a.get(k) for k in ['data_date','unit_of_measurement']})
allowed = ${JSON.stringify(allowed)}
for name in allowed:
    try:
        out[name] = compact(get('/api/states/' + name, 3))
    except Exception:
        continue
path = ${JSON.stringify(historyPath)}
if path:
    try:
        out['_ouraHistory'] = [compact(s) for series in get(path, 5) for s in series if s.get('entity_id') in allowed]
    except Exception:
        pass
print(json.dumps(out))
`;
  return new Promise((resolve,reject) => {
    const child = execFile('ssh', ['-o','BatchMode=yes','-o','ConnectTimeout=4', host,
      'sudo -n docker exec -i app_a0d7b954_ssh python3 -'], { timeout:15000, maxBuffer:1024*1024 }, (err,stdout) => {
      try {
        if (!err) return resolve(JSON.parse(stdout));
      } catch {}
      reject(new Error('Home Assistant SSH read failed. Check the local connection.'));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(script);
  });
}
