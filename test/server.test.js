import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { connectTonal } from '../src/connect-tonal.js';
import { openDb } from '../src/db.js';
import { startMock } from './mock.js';

const ROOT = path.resolve(import.meta.dirname, '..');

async function startApp(extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lockin-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], {
    cwd: ROOT, env: { PATH: process.env.PATH, PORT: String(port), DATA_DIR: dir, TONAL_DELAY_MS: '0', ...extraEnv }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => { child.stdout.once('data', resolve); child.once('exit', () => reject(new Error('server exited'))); });
  const call = async (p, body, headers = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${p}`, body === undefined ? { headers } : { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => null), headers: res.headers };
  };
  // Wait for the server to exit before deleting its data dir: Windows keeps the SQLite file locked until then.
  const stop = async () => {
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await exited;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  };
  return { dir, call, url: `http://127.0.0.1:${port}`, stop };
}

const names = (session) => session.blocks.flatMap((b) => b.items).map((i) => i.name);

async function fetchText(app, p, headers) {
  const res = await fetch(`${app.url}${p}`, { headers });
  return { type: res.headers.get('content-type'), text: await res.text() };
}

test('prescription, logging and adaptation', async (t) => {
  const app = await startApp();
  t.after(app.stop);

  let st = (await app.call('/api/state')).data;
  assert.deepEqual(st.next, { kind: 'LIFT', minutes: 45, readiness: null });
  assert.equal(st.doneToday, false);
  assert.equal(st.tonal.configured, false);

  // No choice of workout: the server prescribes one.
  const first = (await app.call('/api/session?minutes=20')).data;
  assert.equal(first.kind, 'LIFT');
  assert.deepEqual(names(first), ['Neutral Grip Deadlift', 'Incline Chest Press', 'Reverse Crunch']);
  assert.match(first.blocks[0].items[1].bench, /Incline/);
  assert.match(first.blocks[0].items[0].target, /First time/);

  const sets = [...[10, 10, 10].map((reps) => ({ key: 'incline', weight: 100, reps, mode: 'chains' })), ...[15, 15].map((reps) => ({ key: 'revcrunch', weight: 20, reps }))];
  assert.equal((await app.call('/api/log', { minutes: 20, sets })).status, 200);
  st = (await app.call('/api/state')).data;
  assert.equal(st.week.done, 1);
  assert.equal(st.doneToday, true);
  assert.equal(st.patterns.find((p) => p.short === 'Chest').rested, false);

  // Only chest was actually logged, so chest rests and hamstrings are still due.
  const second = (await app.call('/api/session?minutes=20')).data;
  assert.deepEqual(names(second), ['Neutral Grip Deadlift', 'Neutral Lat Pulldown', 'Reverse Crunch']);
  assert.match(second.why, /Chest got hit in the last day/);
  // Progression is wired through: every rep hit at 20, so abs go up.
  assert.deepEqual(second.blocks.at(-1).items[0].suggest, { weight: 22, move: 'up' });
  assert.match(second.blocks.at(-1).items[0].target, /22 lb today/);

  // "Done" with nothing ticked records the prescription, so the rotation still moves on.
  assert.equal((await app.call('/api/log', { minutes: 20, sets: [] })).status, 200);
  const third = (await app.call('/api/session?minutes=20')).data;
  assert.deepEqual(names(third), ['Barbell Front Squat', 'Chest Supported Row', 'Reverse Crunch']);

  // Three lifts this week, no cardio yet: Aero is prescribed. Lifting is still one tap away.
  await app.call('/api/log', { minutes: 20, sets: [] });
  st = (await app.call('/api/state')).data;
  assert.equal(st.next.kind, 'AERO');
  const aero = (await app.call('/api/session?minutes=20')).data;
  assert.equal(aero.title, 'Aero HIIT');
  assert.match(aero.why, /Three lifts/);
  const override = (await app.call('/api/session?minutes=20&kind=LIFT')).data;
  assert.equal(override.kind, 'LIFT');
  assert.match(override.why, /Your call/);

  // Bad input is rejected, not stored.
  assert.equal((await app.call('/api/log', { kind: 'Z', minutes: 45 })).status, 400);
  assert.equal((await app.call('/api/log', { minutes: 33 })).status, 400);
  assert.equal((await app.call('/api/log', { minutes: 45, sets: [{ key: 'bench', weight: -5, reps: 8 }] })).status, 400);

  const hist = (await app.call('/api/history')).data.sessions;
  assert.equal(hist.length, 3);
  assert.equal(hist.at(-1).moves[0].sets.length, 3);
  await app.call('/api/sessions/delete', { id: hist[0].id });
  assert.equal((await app.call('/api/history')).data.sessions.length, 2);

  await app.call('/api/shots', { kind: 'GLP-1', dose: '2.5 mg' });
  assert.equal((await app.call('/api/state')).data.shots[0].dose, '2.5 mg');
  assert.equal((await app.call('/..%2f..%2fpackage.json')).status, 404);
});

test('a private Tonal history imports once on the correct local day even with an empty activity feed', async t => {
  const timestamp = '2026-01-02T03:20:00Z';
  const mock = await startMock({activityTime:timestamp});
  const base = `http://127.0.0.1:${mock.port}`;
  mock.state.history = [
    {id:'watch', userId:'u1', completed:true, activityType:'External', timestamp},
    {id:'first', userId:'u1', completed:true, activityType:'Internal', timestamp,
      name:'Day one', duration:1200, totalVolume:300},
  ];
  const app = await startApp({ TZ:'America/Los_Angeles', TONAL_EMAIL:'me@example.com', TONAL_PASSWORD:'pw',
    TONAL_API_BASE:base, TONAL_AUTH_BASE:base, TONAL_SYNC_HOURS:'0' });
  t.after(async () => { await app.stop(); mock.close(); });
  assert.equal((await app.call('/api/tonal/sync', {})).data.imported, 1);
  assert.equal((await app.call('/api/tonal/sync', {})).data.imported, 0);
  const { sessions } = (await app.call('/api/history')).data;
  assert.equal(sessions.length, 1);
  const [workout] = sessions;
  assert.deepEqual([workout.tonal_id, workout.date, workout.title, workout.minutes, workout.volume],
    ['first', '2026-01-01', 'Day one', 20, 300]);
  assert.deepEqual(workout.moves[0].sets, [{weight:50, reps:6}]);
  assert.equal(mock.state.created.length, 0);
});

test('Tonal sync, push and Home Assistant metrics', async (t) => {
  const mock = await startMock();
  const base = `http://127.0.0.1:${mock.port}`;
  const app = await startApp({ TONAL_EMAIL: 'me@example.com', TONAL_PASSWORD: 'pw', TONAL_AUTH_BASE: base, TONAL_API_BASE: base, TONAL_SYNC_HOURS: '0',
    HA_URL: base, HA_TOKEN: 'hatoken', HA_ENTITY_WEIGHT: 'sensor.weight', HA_ENTITY_READINESS: 'sensor.readiness', HA_ENTITY_SLEEP: 'sensor.sleep' });
  t.after(async () => { await app.stop(); mock.close(); });

  // Preview, fix one match by hand, push.
  const prev = (await app.call('/api/tonal/preview?minutes=20')).data;
  assert.match(prev.title, /^Lock In \d{4} 20$/);
  assert.deepEqual(prev.items.map((i) => i.match.name), ['Neutral Grip Deadlift', 'Incline Chest Press', 'Reverse Crunch']);
  assert.equal((await app.call('/api/tonal/push', { minutes: 20, picks: { deadlift: 'Nope Lift' } })).status, 400);
  const push = (await app.call('/api/tonal/push', { minutes: 20, picks: { deadlift: 'Barbell RDL' } })).data;
  assert.deepEqual([push.id, push.skipped], ['w-1', []]);
  assert.equal(mock.state.created[0].sets.length, 9); // 1 warm-up, 6 superset, 2 abs
  assert.equal((await app.call('/api/tonal/preview?minutes=20')).data.items[0].match.name, 'Barbell RDL'); // remembered

  assert.equal((await app.call('/api/tonal/sync', {})).data.imported, 2);
  assert.equal((await app.call('/api/tonal/sync', {})).data.imported, 0);
  const hist = (await app.call('/api/history')).data.sessions;
  assert.equal(hist.length, 2);
  const ours = hist.find((s) => s.kind === 'LIFT');
  assert.equal(ours.source, 'tonal');
  assert.deepEqual(ours.moves.map((m) => [m.name, m.sets.length]), [['Incline Chest Press', 3], ['Barbell Front Squat', 3]]); // warm-up dropped
  assert.equal(hist.find((s) => s.kind === 'T').moves[0].name, 'Goblet Squat');

  let st = (await app.call('/api/state')).data;
  assert.equal(st.week.done, 2);
  assert.equal(st.tonal.status.ok, true);
  // Imported work moves the clock: chest and quads were trained today, hamstrings were not.
  const rested = Object.fromEntries(st.patterns.map((p) => [p.short, p.rested]));
  assert.deepEqual([rested.Chest, rested.Quads, rested.Hams, rested.Lats], [false, false, true, true]);
  const next = (await app.call('/api/session?minutes=45')).data;
  assert.ok(!names(next).includes('Incline Chest Press') && !names(next).includes('Barbell Front Squat'));

  assert.equal(st.body.weight.value, 212.4);
  assert.deepEqual([st.body.weight.d7, st.body.weight.d30], [-2, -5.6]);
  assert.deepEqual(st.weightTrend, { pctPerWeek: 0.9, fast: false }); // 2 lb off 214.4 in a week: under the 1% line
  assert.equal(st.body.readiness.value, 82);
  assert.equal(st.body.sleep, undefined); // "unavailable" is not a number
  assert.deepEqual(st.body.errors, []);

  // An expired token is refreshed without bothering the user.
  mock.state.expireNext = true;
  assert.equal((await app.call('/api/tonal/strength')).data.overall, 501);

  await app.call('/api/settings/ha', { weight: 'sensor.weight', bodyfat: 'sensor.fat', readiness: 'sensor.readiness' });
  mock.state.readiness = '58';
  st = (await app.call('/api/state')).data;
  assert.equal(st.body.bodyfat.value, 27.5);
  assert.deepEqual([st.next.minutes, st.next.readiness], [20, 58]);
});

async function plannedImport(t) {
  const { call, state } = await withMoves(t);
  const preview = (await call('/api/tonal/preview?kind=LIFT&minutes=20&effort=normal')).data;
  state.workoutTitle = preview.title;
  state.workoutSets = preview.items.map(({ match }) => ({ movementId: match.id, repCount: 8, avgWeight: 65 }));
  return call;
}

test('Tonal upgrades one matching placeholder in place, preserving notes and planned minutes', async t => {
  const call = await plannedImport(t);
  const { id } = (await call('/api/log', { kind: 'LIFT', minutes: 20, effort: 'normal', sets: [], notes: 'Morning session' })).data;
  assert.equal((await call('/api/tonal/sync', {})).data.imported, 2);
  assert.equal((await call('/api/tonal/sync', {})).data.imported, 0);
  const { sessions } = (await call('/api/history')).data;
  assert.equal(sessions.length, 2);
  const lifted = sessions.find(s => s.id === id);
  assert.deepEqual([lifted.source, lifted.tonal_id, lifted.minutes, lifted.duration_s, lifted.notes],
    ['tonal', 'act-1', 20, 2500, 'Morning session']);
  assert.equal(lifted.moves.length, 3);
  for (const move of lifted.moves) assert.deepEqual(move.sets, [{ weight: 65, reps: 8 }]);
});

test('Tonal preserves a numbered workout and a different placeholder on the same day', async t => {
  const call = await plannedImport(t);
  const plan = { kind: 'LIFT', minutes: 20, effort: 'normal' };
  const sets = ['deadlift', 'incline', 'revcrunch'].map(key => ({ key, weight: 97, reps: 11 }));
  await call('/api/log', { ...plan, sets });
  // Logging the first plan changes the second prescription, even with the same minutes.
  await call('/api/log', { ...plan, sets: [] });
  const before = (await call('/api/history')).data.sessions;
  assert.equal(before.length, 2);
  assert.equal((await call('/api/tonal/sync', {})).data.imported, 2);
  const { sessions } = (await call('/api/history')).data;
  assert.equal(sessions.length, 4);
  assert.deepEqual(sessions.filter(s => s.source === 'manual'), before);
});

test('connecting Tonal after startup automatically imports and notifies clients without invalidating a draft', async t => {
  const mock = await startMock();
  const base = `http://127.0.0.1:${mock.port}`;
  const endpoints = { TONAL_AUTH_BASE: base, TONAL_API_BASE: base };
  const app = await startApp({ ...endpoints, TONAL_SYNC_HOURS: '3' });
  t.after(async () => { await app.stop(); mock.close(); });
  const initial = (await app.call('/api/state')).data;
  assert.equal(initial.tonal.configured, false);
  const plan = { kind: 'LIFT', minutes: 20, effort: 'normal' };
  const session = async () => (await app.call('/api/session?kind=LIFT&minutes=20&effort=normal')).data;
  const start = await session();
  const item = start.blocks.flatMap(b => b.items).find(it => it.key === 'incline');
  const draft = { [item.id]: [{ w: '97', r: '11', done: true }] };
  const before = (await app.call('/api/live', { ...initial.live, plan, draft })).data;
  assert.deepEqual(before.draft, draft);

  const store = openDb(app.dir);
  try { await connectTonal(store, 'test@example.com', 'pw', endpoints); }
  finally { store.db.close(); }
  const connected = (await app.call('/api/live')).data;
  assert.notEqual(connected.update, before.update);
  assert.equal(connected.revision, before.revision);

  // The first scheduled check runs five seconds after startup. Never trigger a manual sync.
  const deadline = Date.now() + 10000;
  let sessions;
  do {
    await delay(200);
    sessions = (await app.call('/api/history')).data.sessions;
  } while (!sessions.length && Date.now() < deadline);
  assert.equal(sessions.length, 2);
  const after = (await app.call('/api/live')).data;
  assert.notEqual(after.update, connected.update);
  assert.equal(after.revision, before.revision);
  assert.deepEqual(after.plan, plan);
  assert.deepEqual(after.draft, draft);
  assert.deepEqual(names(await session()), names(start));
  assert.equal((await app.call('/api/swap', {from:'incline',to:'bench',reason:'today'})).status, 400);
  assert.equal((await app.call('/api/log', {...after, ...plan, sets:[]})).status, 400);
  assert.deepEqual((await app.call('/api/live')).data.draft, draft);
  assert.equal((await app.call('/api/log', {...after, ...plan, sets:[{key:'incline',weight:97,reps:11}]})).status, 200);
  assert.notDeepEqual(names(await session()), names(start));
});

test('swaps: one-offs, learned dislikes, injuries', async (t) => {
  const app = await startApp();
  t.after(app.stop);
  const session = async () => (await app.call('/api/session?minutes=20')).data;
  const pref = async (key) => (await app.call('/api/state')).data.groups.flatMap((g) => g.moves).find((m) => m.key === key).pref;

  // What the owner said up front is already in: incline is the go-to, RDLs and split squats are out.
  assert.deepEqual([await pref('incline'), await pref('rdl'), await pref('splitsquat'), await pref('bench')], ['favorite', 'avoid', 'avoid', 'normal']);
  assert.deepEqual(names(await session()), ['Neutral Grip Deadlift', 'Incline Chest Press', 'Reverse Crunch']);

  // A one-off swap changes today only, and has to stay in the muscle group.
  assert.equal((await app.call('/api/swap', { from: 'deadlift', to: 'incline', reason: 'today' })).status, 400);
  assert.equal((await app.call('/api/swap', { from: 'deadlift', to: 'glutebridge', reason: 'bored' })).status, 400);
  assert.equal((await app.call('/api/swap', { from: 'deadlift', to: 'glutebridge', reason: 'today' })).status, 200);
  let s = await session();
  assert.deepEqual(names(s), ['Barbell Glute Bridge', 'Incline Chest Press', 'Reverse Crunch']);
  assert.equal(s.blocks[0].items[0].swappedFrom, 'Neutral Grip Deadlift');
  assert.deepEqual((await app.call('/api/state')).data.nudges, []);
  await app.call('/api/swap', { from: 'glutebridge', to: 'deadlift', reason: 'today' }); // and back

  // Three "don't like it" swaps and the app asks. Saying yes rewrites the rotation.
  for (let i = 0; i < 3; i++) await app.call('/api/swap', { from: 'incline', to: 'bench', reason: 'dislike' });
  let st = (await app.call('/api/state')).data;
  assert.equal(st.nudges.length, 1);
  assert.match(st.nudges[0].text, /swapped out Incline Chest Press 3 times, usually for Bench Press/);
  await app.call('/api/nudge', { from: 'incline', reason: 'dislike', accept: true });
  assert.deepEqual([await pref('incline'), await pref('bench')], ['avoid', 'favorite']);
  assert.deepEqual((await app.call('/api/state')).data.nudges, []);

  // Saying no keeps things as they are and stops the question, until it happens again.
  for (let i = 0; i < 3; i++) await app.call('/api/swap', { from: 'deadlift', to: 'glutebridge', reason: 'dislike' });
  await app.call('/api/nudge', { from: 'deadlift', reason: 'dislike', accept: false });
  assert.equal(await pref('deadlift'), 'normal');
  assert.deepEqual((await app.call('/api/state')).data.nudges, []);
  await app.call('/api/swap', { from: 'deadlift', to: 'glutebridge', reason: 'dislike' });
  assert.equal((await app.call('/api/state')).data.nudges.length, 1);

  // Pain rests the move for two weeks; the session routes around it.
  const r = (await app.call('/api/swap', { from: 'bench', to: 'incline', reason: 'pain' })).data;
  assert.match(r.restUntil, /^\d{4}-\d{2}-\d{2}$/);
  st = (await app.call('/api/state')).data;
  assert.deepEqual(st.benched.map((b) => b.name), ['Bench Press']);
  assert.ok(!names(await session()).includes('Bench Press'));
  assert.equal((await app.call('/api/swap', { from: 'incline', to: 'bench', reason: 'today' })).status, 400); // can't swap onto an injured move
  await app.call('/api/benched/clear', { key: 'bench' });
  assert.deepEqual((await app.call('/api/state')).data.benched, []);

  // Preferences can be set by hand, and skipping a whole group still leaves a lift in the session.
  for (const key of ['frontsquat', 'gobletsquat', 'splitsquat']) assert.equal((await app.call('/api/prefs', { key, pref: 'avoid' })).status, 200);
  assert.equal((await app.call('/api/prefs', { key: 'nope', pref: 'avoid' })).status, 400);
  const full = (await app.call('/api/session?minutes=45')).data;
  assert.ok(names(full).some((n) => /Squat/.test(n)), 'quads still get trained');
});

test('effort adapts to load, and easy days do not touch progression', async (t) => {
  const mock = await startMock();
  const base = `http://127.0.0.1:${mock.port}`;
  const app = await startApp({ HA_URL: base, HA_TOKEN: 'hatoken', HA_ENTITY_READINESS: 'sensor.readiness' });
  t.after(async () => { await app.stop(); mock.close(); });
  const get = async (q) => (await app.call(`/api/session?${q}`)).data;

  // Recovered (readiness 82): short stays at working weight, long becomes a push day with longer rests.
  let s = await get('minutes=20');
  assert.deepEqual([s.effort, s.effortLabel, s.blocks[0].items[0].rest], ['normal', 'Working day', 90]);
  assert.deepEqual(s.blocks[0].items[0].warmup, [{ pct: 60, reps: 6, weight: null }]);
  s = await get('minutes=60');
  const mainLifts = s.blocks.flatMap((b) => b.items).filter((i) => i.main);
  assert.deepEqual([s.effort, mainLifts[0].rest, mainLifts[0].lower, mainLifts[0].amrap, mainLifts.at(-1).amrap], ['push', 120, true, false, true]);
  assert.ok(s.benchSetups <= 2);

  // Establish a working weight on the strap crunch (it is in every session), hitting every rep.
  await app.call('/api/log', { minutes: 20, sets: [15, 15, 15].map((reps) => ({ key: 'revcrunch', weight: 20, reps })) });

  // Oura says tired: easy day. Lighter weight, no burnouts, and the override is one tap.
  mock.state.readiness = '55';
  await app.call('/api/settings/ha', { readiness: 'sensor.readiness' }); // clears the cache
  s = await get('minutes=45');
  assert.equal(s.effort, 'easy');
  assert.match(s.effortWhy, /Oura readiness is 55/);
  assert.ok(s.blocks.flatMap((b) => b.items).every((i) => !['burnout', 'dropset', 'eccentric'].includes(i.mode)));
  assert.equal((await get('minutes=45&effort=normal')).effort, 'normal');
  assert.equal((await get('minutes=45&effort=nope')).error, 'Effort must be easy, normal or push.');

  // On the easy day the weight stays at the working weight and a set comes off.
  assert.equal(s.blocks.at(-1).items[0].suggest.weight, 22);
  assert.equal(s.blocks.at(-1).items[0].sets, 2);
  assert.match(s.blocks.at(-1).items[0].target, /Stop 3 reps short/);
  // Log an easy session with light sets. It is recorded as easy and ignored by progression:
  // the next working day still prescribes from 20, not from the light day.
  const id = (await app.call('/api/log', { minutes: 45, effort: 'easy', kind: 'LIFT', sets: [15, 15, 15].map((reps) => ({ key: 'revcrunch', weight: 10, reps })) })).data.id;
  const logged = (await app.call('/api/history')).data.sessions.find((x) => x.id === id);
  assert.equal(logged.effort, 'easy');
  assert.match(logged.title, /easy/);
  mock.state.readiness = '82';
  await app.call('/api/settings/ha', { readiness: 'sensor.readiness' });
  s = await get('minutes=60&kind=LIFT&effort=normal');
  assert.deepEqual(s.blocks.at(-1).items[0].suggest, { weight: 22, move: 'up' });
});

test('data API: everything readable, nothing writable, token required', async (t) => {
  const mock = await startMock();
  const base = `http://127.0.0.1:${mock.port}`;
  const app = await startApp({ APP_PASSWORD: 'hunter2', API_TOKEN: 'tok-123', HA_URL: base, HA_TOKEN: 'hatoken', HA_ENTITY_WEIGHT: 'sensor.weight',
    TONAL_EMAIL: 'me@example.com', TONAL_PASSWORD: 'pw', TONAL_AUTH_BASE: base, TONAL_API_BASE: base, TONAL_SYNC_HOURS: '0' });
  t.after(async () => { await app.stop(); mock.close(); });
  const auth = { Authorization: 'Bearer tok-123' };
  const get = (p, headers = auth) => app.call(p, undefined, headers);
  const cookie = (await app.call('/api/login', { password: 'hunter2' })).headers.get('set-cookie').split(';')[0];

  // Seed some data through the app itself.
  await app.call('/api/log', { minutes: 20, sets: [[100, 12], [100, 12], [100, 12]].map(([weight, reps]) => ({ key: 'incline', weight, reps, mode: 'chains' })) }, { Cookie: cookie });
  await app.call('/api/swap', { from: 'deadlift', to: 'glutebridge', reason: 'dislike' }, { Cookie: cookie });
  await app.call('/api/shots', { kind: 'GLP-1', dose: '2.5 mg, "starter"' }, { Cookie: cookie });

  // Token rules: required, read-only, and only for /api/v1.
  assert.equal((await get('/api/v1', {})).status, 401);
  assert.equal((await get('/api/v1', { Authorization: 'Bearer wrong' })).status, 401);
  assert.equal((await get('/api/state')).status, 401);
  assert.equal((await app.call('/api/log', { minutes: 20, sets: [] }, auth)).status, 401);
  assert.equal((await app.call('/api/v1/sessions', {}, auth)).status, 401);
  assert.equal((await get('/api/v1', { Cookie: cookie })).status, 200); // the app login works too

  const index = (await get('/api/v1')).data;
  assert.equal(index.read_only, true);
  for (const route of Object.keys(index.endpoints)) {
    const path = route.replace('GET ', '').split('?')[0];
    assert.equal((await get(path)).status, 200, `${path} is documented but does not answer`);
  }

  const summary = (await get('/api/v1/summary')).data;
  assert.deepEqual([summary.trained_today, summary.days_since_last_session, summary.sessions_this_week, summary.total_sessions], [true, 0, 1, 1]);
  assert.equal(summary.muscle_groups.find((g) => g.group === 'Chest').days_since_trained, 0);

  const sessions = (await get('/api/v1/sessions')).data.sessions;
  assert.equal(sessions.length, 1);
  assert.deepEqual(sessions[0].sets[0], { set: 1, move: 'incline', name: 'Incline Chest Press', group: 'Chest', weight_lb: 100, reps: 12, mode: 'chains' });
  assert.equal((await get('/api/v1/sessions?from=2999-01-01')).data.sessions.length, 0);
  assert.equal((await get('/api/v1/sessions?from=yesterday')).status, 400);
  assert.equal((await get('/api/v1/sessions?limit=0')).status, 400);

  assert.equal((await get('/api/v1/sets?move=incline')).data.sets.length, 3);
  assert.equal((await get('/api/v1/sets?move=bench')).data.sets.length, 0);
  assert.equal((await get('/api/v1/sets?move=nope')).status, 400);
  const csv = await fetchText(app, '/api/v1/sets?format=csv', auth);
  assert.match(csv.type, /text\/csv/);
  assert.equal(csv.text.trim().split('\n').length, 4);
  assert.match(csv.text, /^date,session_id,kind,effort,source,set,move,name,weight_lb,reps,mode\n/);

  const lifts = (await get('/api/v1/lifts')).data.lifts;
  const incline = lifts.find((l) => l.move === 'incline');
  assert.deepEqual([incline.preference, incline.heaviest_lb, incline.sessions_logged, incline.next.weight_lb, incline.next.direction], ['favorite', 100, 1, 104, 'up']);
  assert.equal(lifts.find((l) => l.move === 'rdl').preference, 'avoid');
  assert.equal(lifts.find((l) => l.move === 'bench').next, null);

  const weeks = (await get('/api/v1/weeks?limit=2')).data.weeks;
  assert.deepEqual([weeks.length, weeks[0].sessions, weeks[0].sets_logged, weeks[0].volume_lb, weeks[1].sessions], [2, 1, 3, 3600, 0]);

  const today = (await get('/api/v1/today?minutes=20')).data;
  assert.ok(today.title && today.blocks.length);
  assert.deepEqual((await get('/api/v1/swaps')).data.swaps.map((x) => [x.from, x.to, x.reason]), [['deadlift', 'glutebridge', 'dislike']]);
  assert.equal((await get('/api/v1/shots')).data.shots[0].dose, '2.5 mg, "starter"');
  const body = (await get('/api/v1/body')).data;
  assert.deepEqual([body.home_assistant.metrics.weight.value, body.tonal_strength_score.overall], [212.4, 501]);

  // The export has everything, and no secrets.
  const dump = await fetchText(app, '/api/v1/export', auth);
  const all = JSON.parse(dump.text);
  assert.deepEqual(Object.keys(all).sort(), ['body', 'exported_at', 'lifts', 'sessions', 'settings', 'shots', 'summary', 'swaps', 'weeks']);
  for (const secret of ['hunter2', 'tok-123', 'hatoken', 'id_token', 'refresh_token', 'me@example.com']) assert.ok(!dump.text.includes(secret), `export leaks ${secret}`);
});

test('bad Tonal login reports cleanly and the app keeps working', async (t) => {
  const mock = await startMock();
  const base = `http://127.0.0.1:${mock.port}`;
  const app = await startApp({ TONAL_EMAIL: 'me@example.com', TONAL_PASSWORD: 'wrong', TONAL_AUTH_BASE: base, TONAL_API_BASE: base, TONAL_SYNC_HOURS: '0' });
  t.after(async () => { await app.stop(); mock.close(); });
  const r = await app.call('/api/tonal/sync', {});
  assert.equal(r.status, 502);
  assert.match(r.data.error, /Wrong email or password/);
  const st = (await app.call('/api/state')).data;
  assert.equal(st.tonal.status.ok, false);
  assert.equal((await app.call('/api/log', { minutes: 20, sets: [] })).status, 200);
});

test('password gate', async (t) => {
  const app = await startApp({ APP_PASSWORD: 'hunter2' });
  t.after(app.stop);
  assert.equal((await app.call('/api/state')).status, 401);
  assert.equal((await app.call('/api/login', { password: 'nope' })).status, 401);
  const ok = await app.call('/api/login', { password: 'hunter2' });
  const cookie = ok.headers.get('set-cookie').split(';')[0];
  assert.equal((await app.call('/api/state', undefined, { Cookie: cookie })).status, 200);
  assert.equal((await app.call('/api/state', undefined, { Cookie: 'lk=deadbeef' })).status, 401);
});

async function withMoves(t, extra = {}) {
  const mock = await startMock();
  const base = 'http://127.0.0.1:' + mock.port;
  const app = await startApp({ TONAL_EMAIL: 'test@example.com', TONAL_PASSWORD: 'pw',
    TONAL_AUTH_BASE: base, TONAL_API_BASE: base, TONAL_SYNC_HOURS: '0', ...extra });
  t.after(async () => { await app.stop(); mock.close(); });
  return { call: app.call, state: mock.state };
}

test('personal movement IDs survive duplicate names, renames and a deleted match blocks sending', async t => {
  const { call, state } = await withMoves(t);
  state.custom = [{ id: 'my-press', name: 'Incline Chest Press', isCustom: true }];
  const lib = async () => (await call('/api/tonal/library?refresh=1')).data;
  const link = links => call('/api/tonal/library', { links });
  const choices = (await lib()).movements.filter(m => m.name === 'Incline Chest Press');
  assert.deepEqual(choices.map(m => m.custom).sort(), [false, true]);
  assert.equal((await link({ incline: 'Incline Chest Press' })).status, 400);
  assert.equal((await link({ incline: { id: 'my-press' } })).status, 200);
  assert.equal((await link({ bench: { id: 'my-press' } })).status, 400);
  const send = () => call('/api/tonal/push', { minutes: 20 });
  assert.equal((await send()).status, 200);
  assert.equal(state.created[0].sets.filter(s => s.movementId === 'my-press' && s.spotter).length, 3);
  state.custom[0].name = 'My 45 degree press';
  assert.equal((await lib()).items.find(i => i.key === 'incline').match.name, 'My 45 degree press');
  state.custom = [];
  assert.equal((await lib()).items.find(i => i.key === 'incline').match, null);
  assert.equal((await send()).status, 400);
  assert.equal(state.created.length, 1);
  await link({ incline: null });
  assert.equal((await send()).status, 200);
});

test('history, baseline and best weight are isolated across two custom variations and the default', async t => {
  const { call, state } = await withMoves(t);
  state.custom = ['one','two'].map(id => ({ id, name: 'My press ' + id, isCustom: true }));
  state.additionalSets = [{ movementId: 'one', avgWeight: 63, repCount: 8 }, { customMovementId: 'two', avgWeight: 48, repCount: 9 }];
  const link = id => call('/api/tonal/library', { links: { incline: id && { id } } });
  assert.equal((await call('/api/tonal/sync', {})).status, 200);
  const lift = async () => (await call('/api/v1/lifts')).data.lifts.find(m => m.move === 'incline');
  assert.equal((await lift()).heaviest_lb, 95);
  await link('one');
  assert.equal((await lift()).last_working_sets[0].weight_lb, 63);
  await link('two');
  assert.equal((await lift()).heaviest_lb, 48);
  await call('/api/log', { minutes: 20, sets: [{ key: 'incline', weight: 52, reps: 10 }] });
  assert.equal((await lift()).heaviest_lb, 52);
  await link(null);
  assert.equal((await lift()).heaviest_lb, 95);
  await link('one');
  assert.equal((await lift()).heaviest_lb, 63);
});

test('optional separate catalog, unsupported types and unreviewed changes', async t => {
  const { call, state } = await withMoves(t, { TONAL_CUSTOM_MOVES_PATH: '/v6/fixtures/{userId}/custom' });
  state.extra = [{id: 'mine', name: 'My squat'}, {id: 'timed', name: 'Timed', countReps: false}];
  const { movements } = (await call('/api/tonal/library')).data;
  assert.equal(movements.find(m => m.id === 'mine').custom, true);
  assert.ok(!movements.some(m => m.id === 'timed'));
  for (const key of ['revcrunch', 'aeropull', 'toString']) {
    assert.equal((await call('/api/tonal/library', { links: { [key]: {id: 'mine'} } })).status, 400);
  }
  assert.equal((await call('/api/tonal/push', { minutes: 20, reviewed: { incline: 'old' } })).status, 400);
  assert.equal(state.created.length, 0);
});

test('a read-only Tonal connection check leaves workouts alone', async t => {
  const { call, state } = await withMoves(t);
  state.custom = [{id:'p1', name:'Personal press', isCustom:true}];
  const check = await call('/api/tonal/check');
  assert.equal(check.status, 200);
  assert.equal(check.data.custom, 1);
  assert.ok(check.data.count > 1);
  assert.equal(state.created.length, 0);
  assert.deepEqual((await call('/api/history')).data.sessions, []);
});

test('HA uses Oura first and falls back to Withings when Oura becomes unavailable', async t => {
  const mock = await startMock();
  const app = await startApp({ HA_URL:'http://127.0.0.1:' + mock.port, HA_TOKEN:'hatoken',
    HA_ENTITY_READINESS:'sensor.readiness', HA_ENTITY_WITHINGS:'sensor.withings' });
  t.after(async () => { await app.stop(); mock.close(); });
  const state = async () => (await app.call('/api/state')).data;
  assert.equal((await state()).next.minutes,45);
  assert.equal((await state()).recovery.source,'oura');
  mock.state.readiness = 'unavailable';
  await app.call('/api/ha/refresh', {});
  const st = await state();
  assert.equal(st.recovery.source, 'withings');
  assert.equal(st.next.minutes,20);
  assert.equal((await app.call('/api/session?minutes=45')).data.effort,'easy');
  assert.equal((await app.call('/api/session?minutes=45&effort=normal')).data.effort,'normal');
});

test('single-use pairing, shared draft, version conflicts, logout and one completed log', async t => {
  const { pairing } = await import('../src/pairing.js');
  const app = await startApp({LOCKIN_PAIRING:'1'});
  t.after(app.stop);
  const store = openDb(app.dir);
  const auth = pairing(store);
  const post = (code,name) => app.call('/api/login',{code,name});
  assert.equal((await app.call('/api/live')).status,401);
  const invalidated = auth.create();
  for (let n=0;n<5;n++) assert.equal((await post('x')).status,401);
  assert.equal((await post(invalidated)).status,401);
  const first = auth.create();
  store.db.close();
  const cookie = r => ({Cookie:r.headers.get('set-cookie').split(';')[0]});
  const one = cookie(await post(first,'one'));
  assert.equal((await post(first)).status,401);
  const next = await app.call('/api/devices/code',{},one);
  const two = cookie(await post(next.data.code,'two'));
  const start = (await app.call('/api/live',undefined,one)).data;
  const draft = {'bench-main':[{w:'125',r:'9',done:true}]};
  const edit = {...start,plan:{kind:'LIFT',minutes:45,effort:'easy'},draft};
  const saved = (await app.call('/api/live',edit,one)).data;
  assert.deepEqual((await app.call('/api/live',undefined,two)).data.draft,draft);
  assert.equal((await app.call('/api/live',edit,two)).status,409);
  const log = {...saved, minutes:45,sets:[{key:'bench',weight:125,reps:9}]};
  assert.equal((await app.call('/api/log',log,two)).status,200);
  assert.equal((await app.call('/api/log',log,one)).status,409);
  assert.deepEqual((await app.call('/api/live',undefined,one)).data.draft,{});
  const devices = (await app.call('/api/devices',undefined,one)).data;
  assert.equal(devices.length,2);
  assert.ok(devices.every(d=>!d.hash));
  await app.call('/api/devices/revoke',{id:devices.find(d=>!d.current).id},one);
  assert.equal((await app.call('/api/state',undefined,two)).status,401);
  assert.equal((await app.call('/api/state',undefined,one)).status,200);
});

test('zone sharing requires pairing, stays out of token exports and cannot invalidate a workout draft', async t => {
  const {pairing} = await import('../src/pairing.js');
  const plain = await startApp();
  t.after(plain.stop);
  assert.equal((await plain.call('/api/health/summary', {})).status,403);
  assert.equal((await plain.call('/api/health/clear', {})).status,403);
  const app = await startApp({LOCKIN_PAIRING:'1',API_TOKEN:'readonly',TZ:'America/Los_Angeles'});
  t.after(app.stop);
  const store = openDb(app.dir);
  const code = pairing(store).create();
  store.db.close();
  const token = {Authorization:'Bearer readonly'};
  assert.equal((await app.call('/api/health/summary', {}, token)).status,401);
  assert.equal((await app.call('/api/health/clear', {})).status,401);
  const login = await app.call('/api/login',{code,name:'Phone'});
  const auth = {Cookie:login.headers.get('set-cookie').split(';')[0]};
  const get = async path => (await app.call(path,undefined,auth)).data;
  const post = (path,body) => app.call(path,body,auth);
  const initial = await get('/api/state');
  assert.equal(initial.timeZone,'America/Los_Angeles');
  const shift = n => new Date(Date.parse(initial.today) + n * 86400000).toISOString().slice(0,10);
  const {db} = openDb(app.dir);
  for (const [i,w] of [[-11,75],[-9,75],[-4,100],[-2,125]]) {
    const {lastInsertRowid} = db.prepare("INSERT INTO sessions(date,kind,minutes,created_at) VALUES(?,'LIFT',20,?)").run(shift(i),shift(i));
    db.prepare("INSERT INTO sets(session_id,idx,key,name,weight,reps) VALUES(?,0,'bench','Bench',?,10)").run(lastInsertRowid,w);
  }
  db.close();
  const draft = {'bench-main':[{w:'97',r:'9',done:true}]};
  const saved = (await post('/api/live',{ ...initial.live, plan:{kind:'LIFT',minutes:45,effort:'normal'},draft })).data;
  const row = {date:initial.today,zoneMinutes:[11,12,13,14,15]};
  const upload = body => post('/api/health/summary',body);
  assert.equal((await upload({days:[{...row,heartRate:[100]}]})).status,400);
  assert.deepEqual((await upload({days:[row]})).data,{ok:true});
  const after = await get('/api/state');
  assert.notEqual(after.live.update,saved.update);
  assert.equal(after.live.revision,saved.revision);
  assert.deepEqual(after.live.draft,draft);
  assert.deepEqual(after.recovery.load.zoneMinutes,row.zoneMinutes);
  assert.equal(after.recovery.highLoad,true);
  assert.equal(after.next.minutes,20);
  assert.equal((await get('/api/session?minutes=45&kind=LIFT')).effort,'easy');
  assert.equal((await get('/api/session?minutes=60&kind=LIFT')).effort,'normal');
  assert.equal((await get('/api/session?minutes=45&kind=LIFT&effort=normal')).effort,'normal');
  const aero = await get('/api/session?minutes=20&kind=AERO');
  assert.deepEqual([aero.title,aero.effort,aero.autoEffort],['Easy Aero','easy','easy']);
  assert.match(aero.effortHow,/resistance/);
  const regular = await get('/api/session?minutes=20&kind=AERO&effort=normal');
  assert.deepEqual([regular.effort,regular.autoEffort],['normal','easy']);
  assert.equal(aero.blocks[0].items[0].lvl[0],regular.blocks[0].items[0].lvl[0]-2);
  assert.equal(aero.blocks[0].items[0].work,regular.blocks[0].items[0].work);
  assert.equal(aero.blocks.at(-1).items[0].sets,regular.blocks.at(-1).items[0].sets-1);
  assert.equal((await app.call('/api/v1/today?minutes=45&kind=LIFT',undefined,token)).data.effort,'normal');
  assert.doesNotMatch((await fetchText(app,'/api/v1/export',token)).text,/zoneMinutes|daysWithZones|health_zones|29 min in zones/);
  assert.equal((await upload({days:[row]})).status,200);
  assert.equal((await get('/api/live')).update,after.live.update);
  assert.equal((await post('/api/health/clear',{days:[]})).status,400);
  assert.deepEqual((await post('/api/health/clear',{})).data,{ok:true});
  const clear = await get('/api/state');
  assert.notEqual(clear.live.update,after.live.update);
  assert.equal(clear.live.revision,saved.revision);
  assert.equal(clear.recovery.load.daysWithZones,0);
  assert.equal(clear.next.minutes,45);
});

async function reviewedPlan(t) {
  const {call,state} = await withMoves(t);
  const live = (await call('/api/live')).data;
  const preview = (await call('/api/tonal/preview?kind=LIFT&minutes=20&effort=normal')).data;
  const reviewed = Object.fromEntries(preview.items.map(({key,match}) => [key,match.id]));
  const plan = {kind:'LIFT',minutes:20,effort:'normal'};
  const save = {...plan,day:live.day,revision:live.revision,reviewed};
  return {call, state, live, preview, plan, save, reviewed};
}

test('a single Tonal receipt survives retries, completes once and can be dismissed without losing history', async t => {
  const {call, state, live, preview, save, reviewed} = await reviewedPlan(t);
  const send = () => call('/api/tonal/push',save);
  const [a,b] = await Promise.all([send(),send()]);
  assert.equal(a.status,200);
  const {handoff} = a.data;
  assert.deepEqual(b.data.handoff,handoff);
  assert.equal(handoff.title,preview.title);
  assert.equal(handoff.status,'sent');
  assert.equal(handoff.autoSync,false);
  assert.ok(handoff.key && handoff.workout && handoff.sentAt);
  assert.equal((await send()).data.id,a.data.id);
  assert.equal(state.created.length,1);
  const after = (await call('/api/live')).data;
  assert.notEqual(after.update,live.update);
  assert.deepEqual(after.draft,{});
  assert.equal(after.revision,live.revision);
  const read = async () => (await call('/api/state')).data.tonal.handoff;
  assert.deepEqual(await read(),handoff);
  state.workoutTitle = preview.title;
  state.workoutSets = [['deadlift',3,80,8],['incline',3,40,12],['revcrunch',2,15,12]].flatMap(
    ([key,n,avgWeight,repCount]) => Array(n).fill({movementId:reviewed[key],avgWeight,repCount}));
  assert.equal((await call('/api/tonal/sync',{})).data.imported,2);
  const done = await read();
  assert.equal(done.status,'completed');
  assert.equal(done.result.sets,8);
  assert.match(done.result.detail,/Incline Chest Press.*40 lb/);
  assert.match(done.result.next,/42 lb/);
  assert.equal((await call('/api/tonal/sync',{})).data.imported,0);
  assert.deepEqual(await read(),done);
  assert.equal((await call('/api/tonal/dismiss',{key:'stale'})).status,400);
  assert.deepEqual(await read(),done);
  assert.equal((await call('/api/tonal/dismiss',{key:done.key})).status,200);
  assert.equal(await read(),null);
  assert.equal((await call('/api/history')).data.sessions.find(x => x.id===done.result.id).tonal_id,'act-1');
});

test('unrelated imports leave Today pending and stale plan saves never replace a manual draft', async t => {
  const {call,state,save,plan,live} = await reviewedPlan(t);
  const send = body => call('/api/tonal/push',body);
  const {handoff} = (await send(save)).data;
  await call('/api/tonal/dismiss',{key:handoff.key});
  assert.equal((await call('/api/state')).data.tonal.handoff,null);
  assert.deepEqual((await send(save)).data.handoff,handoff);
  state.workoutTitle = 'Something else';
  await call('/api/tonal/sync',{});
  assert.deepEqual((await call('/api/state')).data.tonal.handoff,handoff);
  const draft = {deadlift:[{w:'80',r:'7',done:true}]};
  const written = (await call('/api/live',{...live,plan,draft})).data;
  assert.equal((await send(save)).status,400);
  assert.equal((await send({...save,revision:written.revision})).status,400);
  assert.deepEqual((await call('/api/live')).data.draft,draft);
  assert.equal(state.created.length,1);
});

test('manual completion uses the actual working sets for the next target', async t => {
  const {call,plan} = await reviewedPlan(t);
  const sets = Array(3).fill({key:'incline',weight:40,reps:12});
  const {data} = await call('/api/log',{...plan,sets});
  assert.match(data.celebration.next,/Incline Chest Press.*42 lb/);
});
