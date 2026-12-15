"""Periodic, fail-closed snapshot reader for one pinned SSH origin."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
from tempfile import NamedTemporaryFile

SNAPSHOT = Path('/snapshots/sensors.json')
INTERVAL = 600


def valid(snapshot, age):
    delay = time.time() - snapshot['at'] / 1000
    states = snapshot['sensors']
    return (-60 <= delay <= age and isinstance(states, dict)
            and any(k.startswith('sensor.') and v.get('entity_id') == k for k, v in states.items()))


def read():
    destination = os.environ['BRIDGE_SSH']
    if not re.fullmatch(r'[a-z_][a-z0-9_-]*@[a-z0-9][a-z0-9.-]*', destination):
        raise ValueError('Invalid SSH host')
    result = subprocess.run([
        'ssh', '-F', '/dev/null', '-T', '-n', '-i', '/identity/id_ed25519',
        '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8',
        '-o', 'StrictHostKeyChecking=yes', '-o', 'UserKnownHostsFile=/identity/known_hosts',
        '-o', 'GlobalKnownHostsFile=/dev/null', '-o', 'UpdateHostKeys=no',
        destination, 'lockin-read',
    ], capture_output=True, timeout=65, check=True)
    data = json.loads(result.stdout)
    if not valid(data, 120):
        raise ValueError('Stale or empty response')
    temp = None
    try:
        with NamedTemporaryFile(mode='w', dir=SNAPSHOT.parent, delete=False) as f:
            temp = Path(f.name)
            json.dump(data, f, separators=(',', ':'))
            f.flush()
            os.fsync(f.fileno())
        temp.replace(SNAPSHOT)
    finally:
        if temp:
            temp.unlink(missing_ok=True)


if __name__ == '__main__':
    os.umask(0o077)
    if '--health' in sys.argv:
        sys.exit(0 if SNAPSHOT.exists() and valid(json.loads(SNAPSHOT.read_text()), 3 * INTERVAL) else 1)
    while True:
        try:
            read()
            print('Updated Home Assistant readings', flush=True)
            if '--once' in sys.argv:
                break
            time.sleep(INTERVAL)
        except Exception as error:
            print('Sensor refresh failed:', type(error).__name__, flush=True)
            if '--once' in sys.argv:
                sys.exit(1)
            time.sleep(60)
