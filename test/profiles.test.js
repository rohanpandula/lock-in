import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDb } from '../src/db.js';
import { invite, inviteURL, pairing } from '../src/pairing.js';

// Only the test runner issues requests, all to loopback. Fail immediately if
// the throwaway server tries to contact Tonal or any other external service.
const bootstrap = `
  import { Socket } from 'node:net';
  globalThis.fetch = Socket.prototype.connect = () => {
    console.error('Unexpected outbound request from the test server');
    process.exit(1);
  };
  await import('./server.js');
`;

async function start(t, paired, legacy = false) {
  const dir = mkdtempSync(join(tmpdir(), 'lockin-profile-'));
  let server, origin;
  async function stop() {
    if (server && server.exitCode == null && server.signalCode == null) {
      const stopped = once(server, 'exit');
      server.kill();
      await stopped;
    }
  }
  t.after(async () => {
    await stop();
    rmSync(dir, { recursive: true, force: true });
  });

  const store = openDb(dir);
  const auth = pairing(store);
  const code = paired ? auth.create() : null;
  const env = { LOCKIN_PUBLIC_ORIGIN:'https://gym.example.org', DATA_DIR: dir, LOCKIN_HOST: '127.0.0.1', LOCKIN_PAIRING: paired ? '1' : '0', TONAL_SYNC_HOURS: '0' };
  let owner;
  if (legacy) {
    owner = {cookie: auth.redeem(code, 'Original phone', true).split(';')[0]};
    const [device] = store.kv.get('devices');
    delete device.profile; // Simulate an existing paired installation before profiles.
    store.kv.set('devices', [device]);
    store.kv.set('tonal_tokens', {refresh_token:'synthetic'});
    env.LOCKIN_HA_SNAPSHOT = join(dir, 'sensors.json');
    env.HA_ENTITY_READINESS = 'sensor.synthetic_owner';
    writeFileSync(env.LOCKIN_HA_SNAPSHOT, JSON.stringify({
      at: Date.now(), sensors: {'sensor.synthetic_owner': {state:'83', last_updated:new Date().toISOString()}},
    }));
  }
  store.db.close();

  async function restart() {
    await stop();
    const probe = createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const port = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    origin = 'http://127.0.0.1:' + port;
    server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '--eval', bootstrap], {
      cwd: resolve(import.meta.dirname, '..'), stdio: ['ignore', 'pipe', 'inherit'], env: {...env, PORT:String(port)},
    });
    await Promise.race([
      once(server.stdout, 'data'),
      once(server, 'exit').then(() => { throw new Error('Temporary server failed to start'); }),
    ]);
  }
  await restart();

  const request = (path, body, headers) => fetch(origin + path, {
    method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  async function api(headers, path, body, status = 200) {
    const response = await request('/api/' + path, body, headers);
    const data = await response.json();
    assert.equal(response.status, status, path + ' ' + (data.error || ''));
    return data;
  }
  async function pair(invitation, name) {
    assert.match(invitation.code, /^\d{8}$/);
    assert.match(invitation.qr, /^<svg/);
    assert.equal(invitation.qr, invite(invitation.code,env.LOCKIN_PUBLIC_ORIGIN).qr);
    const reply = await request('/api/login', {code: invitation.code, name}, https);
    assert.equal(reply.status, 200);
    const cookie = reply.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /Secure/);
    return {cookie: cookie.split(';')[0]};
  }
  return {code, owner, post: request, api, pair, restart};
}

const https = { 'x-forwarded-proto': 'https' };
const connect = '/api/tonal/connect';

test('Tonal connection requires pairing mode even over an HTTPS proxy', async t => {
  const { post } = await start(t, false);
  const response = await post(connect, {}, https);
  assert.equal(response.status, 403);
  assert.match((await response.json()).error, /paired device over HTTPS/);
});

test('Tonal connection checks the session and transport before validating login fields', async t => {
  const { code, post } = await start(t, true);
  const anonymous = await post(connect, {}, https);
  assert.equal(anonymous.status, 401);
  assert.equal((await anonymous.json()).paired, true);

  const login = await post('/api/login', { code, name: 'Temporary test device' }, https);
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const insecure = await post(connect, {}, { cookie });
  assert.equal(insecure.status, 403);
  assert.match((await insecure.json()).error, /paired device over HTTPS/);

  const wrongType = await post(connect, {}, { cookie, ...https, 'content-type': 'text/plain' });
  assert.equal(wrongType.status, 400);
  assert.match((await wrongType.json()).error, /JSON object/);

  for (const body of [{}, { email: 'nobody@example.invalid' }, { email: '', password: '' }, { email: null }, { password: false }]) {
    const response = await post(connect, body, { cookie, ...https });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /Tonal email and password/);
  }
});

test('an invite puts the one-time code in the fragment of the HTTPS origin', () => {
  for (const origin of [undefined,'']) {
    assert.deepEqual(invite('00001234',origin),{code:'00001234',qr:null});
  }
  assert.equal(inviteURL('00001234','https://gym.example.org'), 'https://gym.example.org/#pair=00001234');
  assert.equal(inviteURL('00001234', 'https://example.invalid/path?query=yes'), 'https://example.invalid/#pair=00001234');
  assert.throws(() => inviteURL('00001234', 'http://example.invalid'), /HTTPS/);
  assert.throws(() => inviteURL('00001234', 'https://user@example.invalid'), /HTTPS/);
});

test('existing owner and new profile keep separate devices, sensors, histories, drafts and persistent scopes', async t => {
  const {owner, api, pair, restart} = await start(t, true, true);
  const initial = await api(owner, 'state');
  assert.ok(initial.scope);
  assert.equal((await api(owner, 'profile')).owner, true);
  assert.equal(initial.body.readiness.value, 83);
  assert.equal(initial.ha.configured, true);
  assert.equal(initial.tonal.configured, true);
  const zoneMinutes = [2, 3, 4, 5, 6];
  await api(owner, 'health/summary', {days:[{date:initial.today, zoneMinutes}]});
  await api(owner, 'log', {...initial.live, kind:'LIFT', minutes:20, notes:'Original workout',
    sets:[{key:'incline', weight:57, reps:8}]});
  await api(owner, 'shots', {kind:'Owner only'});
  const ownerDraft = {'deadlift-main':[{done:false, w:'94'}]};
  const plan = {kind:'LIFT', minutes:20, effort:'normal'};
  await api(owner, 'live', {...await api(owner, 'live'), plan, draft:ownerDraft});
  for (const name of ['', '   ', 'a'.repeat(41), 'bad\nname']) await api(owner, 'profiles', {name}, 400);

  const invite = await api(owner, 'profiles', {name:'  Test athlete  '});
  const phone = await pair(invite, 'Personal phone');
  await api({}, 'login', {code:invite.code}, 401);
  const athlete = await api(phone, 'profile');
  assert.equal(athlete.owner, false);
  assert.equal(athlete.name, 'Test athlete');
  assert.equal(athlete.recap.workouts, 0);
  const isolated = await api(phone, 'state');
  assert.ok(isolated.scope);
  assert.notEqual(isolated.scope, initial.scope);
  // An older tab whose cookie changed in a different tab must never write into the new log.
  const stale = {...phone, 'X-LockIn-Scope': initial.scope};
  await api(stale, 'state', undefined, 401);
  await api(stale, 'shots', {kind:'Wrong account'}, 401);
  await api({...phone, 'X-LockIn-Scope':isolated.scope}, 'profile');
  assert.equal(isolated.body, null);
  assert.equal(isolated.ha.configured, false);
  assert.equal(isolated.ha.entities.readiness, '');
  assert.equal(isolated.tonal.configured, false);
  assert.equal(isolated.recovery.load.daysWithZones, 0);
  assert.deepEqual(isolated.live.draft, {});
  assert.deepEqual(isolated.shots, []);
  assert.deepEqual((await api(phone, 'history')).sessions, []);
  await api(phone, 'profiles', {name:'Another profile'}, 403);

  const ownDevices = await api(owner, 'devices');
  assert.deepEqual(ownDevices.map(d => d.name), ['Original phone']);
  await api(phone, 'devices/revoke', {id:ownDevices[0].id});
  assert.equal((await api(owner, 'state')).scope, initial.scope);

  // Different logs can each have a pending code without replacing one another.
  const deviceInvite = await api(phone, 'devices/code', {});
  const ownerInvite = await api(owner, 'devices/code', {});
  const second = await pair(deviceInvite, 'Personal tablet');
  const ownerTablet = await pair(ownerInvite, 'Owner tablet');
  assert.deepEqual((await api(phone, 'devices')).map(d => d.name), ['Personal phone','Personal tablet']);
  assert.deepEqual((await api(ownerTablet, 'devices')).map(d => d.name), ['Original phone','Owner tablet']);
  assert.equal((await api(second, 'state')).scope, isolated.scope);
  assert.equal((await api(ownerTablet, 'state')).scope, initial.scope);

  const draft = {'deadlift-main':[{done:true, w:'72', r:'9'}]};
  const saved = await api(phone, 'live', {...isolated.live, plan, draft});
  assert.deepEqual((await api(second, 'live')).draft, draft);
  await api(second, 'log', {...saved, ...plan, sets:[{key:'deadlift', weight:72, reps:9}]});
  assert.equal((await api(phone, 'history')).sessions[0].moves[0].sets[0].weight, 72);
  await api(phone, 'health/clear', {});
  await restart();
  const original = await api(owner, 'state');
  assert.equal(original.scope, initial.scope);
  assert.deepEqual(original.live.draft, ownerDraft);
  assert.deepEqual(original.recovery.load.zoneMinutes, zoneMinutes);
  assert.equal((await api(owner, 'history')).sessions[0].moves[0].sets[0].weight, 57);
  assert.equal((await api(second, 'state')).scope, isolated.scope);
  assert.equal((await api(second, 'profile')).recap.workouts, 1);
  assert.equal((await api(second, 'history')).sessions[0].moves[0].sets[0].weight, 72);

  const tablet = (await api(phone, 'devices')).find(d => !d.current);
  await api(phone, 'devices/revoke', {id:tablet.id});
  await api(second, 'state', undefined, 401);
  assert.equal((await api(phone, 'state')).scope, isolated.scope);
});

test('preferences are validated per profile and cannot discard a draft with typed numbers', async t => {
  const {owner, api, pair} = await start(t, true, true);
  const phone = await pair(await api(owner, 'profiles', {name:'Independent log'}), 'Phone');
  const initial = (await api(owner, 'profile')).profile;
  const prefs = {goal:'conditioning', experience:'new', equipment:'noBench', minutes:60};
  for (const invalid of [{goal:'other'}, {experience:'expert'}, {equipment:'none'}, {minutes:21}, {minutes:'45'}]) {
    await api(phone, 'profile', {...prefs, ...invalid}, 400);
  }
  assert.equal((await api(phone, 'profile')).profile.completed, false);
  const expected = {...prefs, completed:true};
  assert.deepEqual((await api(phone, 'profile', prefs)).profile, expected);
  assert.deepEqual((await api(owner, 'profile')).profile, initial);
  const state = await api(phone, 'state');
  assert.equal(state.next.kind, 'AERO');
  assert.equal(state.next.minutes, 60);
  const lift = await api(phone, 'session?minutes=60&kind=LIFT');
  assert.equal(lift.effort, 'easy');
  assert.ok(lift.blocks.flatMap(b => b.items).every(item => !item.bench));
  const plan = {kind:'LIFT', minutes:60, effort:'easy'};
  const draft = {[lift.blocks[0].items[0].id]:[{done:false,w:'32.5',r:'7'}]};
  const saved = await api(phone, 'live', {...state.live, plan, draft});
  const bodyweight = {...prefs, equipment:'bodyweight', minutes:20};
  await api(phone, 'profile', bodyweight, 409);
  assert.deepEqual((await api(phone, 'profile')).profile, expected);
  assert.deepEqual((await api(phone, 'live')).draft, draft);
  await api(phone, 'live', {...saved, draft:{}});
  await api(phone, 'profile', bodyweight);
  const fresh = await api(phone, 'state');
  assert.equal(fresh.live.plan, null);
  assert.equal(fresh.next.kind, 'LIFT');
  const circuit = await api(phone, 'session?minutes=20');
  assert.equal(circuit.equipment, 'bodyweight');
  const item = circuit.blocks[0].items[0];
  await api(phone, 'log', {...fresh.live, kind:'LIFT', minutes:20, sets:[{key:item.key, reps:8}]});
  const recorded = (await api(phone, 'history')).sessions[0].moves[0].sets[0];
  assert.equal(recorded.reps, 8);
  assert.equal(recorded.weight, null);
  const again = (await api(phone, 'session?minutes=20')).blocks[0].items[0];
  assert.deepEqual(again.lastPerformed.sets, [{ weight:null, reps:8 }]);
  assert.equal(again.suggest, undefined);
  assert.equal(again.last, undefined);
});

test('personal records compare earlier sets for the same reps and mode inside a single profile', async t => {
  const {owner, api, pair} = await start(t, true, true);
  const phone = await pair(await api(owner, 'profiles', {name:'Independent log'}), 'Phone');
  async function log(device, weight, reps, mode = 'spotter') {
    const live = await api(device, 'live');
    const result = await api(device, 'log', {...live, minutes:20, kind:'LIFT', sets:[{key:'deadlift', weight, reps, mode}]});
    assert.equal(result.celebration.volume, weight * reps);
    assert.equal(result.celebration.sets, 1);
    return result.celebration.records;
  }
  assert.deepEqual(await log(owner, 50, 8), []);
  assert.deepEqual(await log(phone, 60, 8), []);
  assert.deepEqual(await log(phone, 70, 7), []);
  assert.deepEqual(await log(phone, 80, 8, 'chains'), []);
  assert.deepEqual(await log(phone, 60, 8), []);
  const records = await log(phone, 65, 8);
  assert.equal(records.length, 1);
  assert.match(records[0], /65 lb × 8/);
  assert.deepEqual(await log(phone, 62, 8), []);
});

test('a stale preferences form cannot replace another device’s plan or reset a newer preview', async t => {
  const {owner, api, pair, restart} = await start(t, true, true);
  const phone = await pair(await api(owner, 'devices/code', {}), 'Paired phone');
  const previous = (await api(owner, 'profile')).profile;
  const update = {goal:'consistency', experience:'advanced', equipment:'bodyweight', minutes:45, previous};
  const changed = (await api(phone, 'profile', update)).profile;
  assert.deepEqual(changed, {goal:'consistency', experience:'advanced', equipment:'bodyweight', minutes:45, completed:true});
  await restart();
  const live = await api(phone, 'live');
  const plan = {kind:'LIFT', minutes:20, effort:'easy'};
  const preview = await api(phone, 'live', {...live, plan});
  const rejected = await api(owner, 'profile', {...previous, previous, minutes:60}, 412);
  assert.match(rejected.error, /another device/i);
  assert.deepEqual((await api(owner, 'profile')).profile, changed);
  assert.deepEqual((await api(owner, 'profile', update)).profile, changed);
  const retained = await api(owner, 'live');
  assert.equal(retained.revision, preview.revision);
  assert.deepEqual(retained.plan, plan);
  for (const wrong of [{...changed,goal:'strength'}, {...changed,experience:'regular'}, {...changed,equipment:'full'},
    {...changed,minutes:20}, {...changed,completed:false}, {}, null]) {
    await api(owner, 'profile', {...changed, previous:wrong, minutes:60}, 412);
  }
  const result = await api(owner, 'profile', {...changed, previous:changed, minutes:60});
  assert.deepEqual(result.profile, {...changed, minutes:60});
  assert.equal((await api(phone, 'state')).next.minutes, 60);
  assert.equal((await api(phone, 'live')).plan, null);
});
