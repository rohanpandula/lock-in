// Run on macOS with Xcode and Node 22.5+ using node --test ios/Tests/models.test.js
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { startMock } from '../../test/mock.js';
import { promisify } from 'node:util';

const run = promisify(execFile);
const cwd = resolve(import.meta.dirname, '../..');

async function exercise(t, suite, sources) {
  const dir = mkdtempSync(join(tmpdir(), 'lockin-models-'));
  const binary = join(dir, suite);
  let server;
  t.after(async () => {
    if (server?.exitCode === null && !server.signalCode) {
      const stopped = once(server, 'exit');
      server.kill();
      await stopped;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  await run('xcrun', ['--sdk', 'macosx', 'swiftc', 'ios/LockIn/Models.swift',
    ...sources, 'ios/Tests/' + suite + '.swift', '-o', binary], { cwd });

  // Only synthetic readings and the temporary database are visible to server.js.
  const snapshot = join(dir, 'readings.json');
  const reading = state => ({ state, last_updated: new Date().toISOString() });
  writeFileSync(snapshot, JSON.stringify({ at: Date.now(), sensors: {
    'sensor.test_oura': reading('84'), 'sensor.test_withings': reading('40'),
  } }));
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = String(listener.address().port);
  await new Promise(resolve => listener.close(resolve));

  const tonal = {};
  if (suite === 'SyncTests') {
    const mock = await startMock();
    t.after(() => mock.close());
    tonal.TONAL_AUTH_BASE = tonal.TONAL_API_BASE = 'http://127.0.0.1:' + mock.port;
    tonal.TONAL_EMAIL = 'test@example.invalid';
    tonal.TONAL_PASSWORD = 'pw';
  }
  server = spawn(process.execPath, ['server.js'], {
    cwd, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...tonal, DATA_DIR: dir, PORT: port, LOCKIN_HOST: '127.0.0.1', TONAL_SYNC_HOURS: '0',
      LOCKIN_HA_SNAPSHOT: snapshot, HA_ENTITY_READINESS: 'sensor.test_oura',
      HA_ENTITY_WITHINGS: 'sensor.test_withings' },
  });
  await Promise.race([
    once(server.stdout, 'data'),
    once(server, 'exit').then(() => { throw new Error('Test server failed to start'); }),
  ]);
  const { stdout } = await run(binary, [port], { cwd, timeout: 30_000 });
  t.diagnostic(stdout.trim());
}

test('native workout models against a fresh Lock In server', t => exercise(t, 'ModelTests', ['ios/LockIn/WatchBridge.swift']));
test('native offline drafts and concurrent devices', t =>
  exercise(t, 'SyncTests', ['-DLOCKIN_SYNC_TESTS', 'ios/LockIn/TrainingStore.swift', 'ios/LockIn/WorkoutAttributes.swift', 'ios/LockIn/WorkoutActivity.swift', 'ios/LockIn/WorkoutCommands.swift',
    'ios/LockIn/ZoneTotals.swift', 'ios/LockIn/WidgetSnapshot.swift']));

test('native practice, QR validation and phone-only logs', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'lockin-first-'));
  const binary = join(dir, 'FirstRunTests');
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  await run('xcrun', ['--sdk', 'macosx', 'swiftc', 'ios/LockIn/Models.swift',
    'ios/LockIn/FirstRun.swift', 'ios/Tests/FirstRunTests.swift', '-o', binary], {cwd});
  const {stdout} = await run(binary, ['public/Starters.json'], {cwd});
  t.diagnostic(stdout.trim());
});
