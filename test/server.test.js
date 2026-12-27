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

test('weekly export counts the recorded duration of a reconciled plan once', async t => {
  const call = await plannedImport(t);
  await call('/api/log', {kind:'LIFT', minutes:20, effort:'normal', sets:[]});
  const weekly = async () => (await call('/api/v1/weeks?limit=1')).data.weeks[0];
  const manual = await weekly();
  assert.equal(manual.minutes, 20);
  await call('/api/tonal/sync', {});
  const timed = await weekly();
  assert.deepEqual([timed.sessions, timed.minutes], [2, 72]);
  assert.deepEqual([manual.planned_minutes, manual.recorded_seconds], [20, 0]);
  assert.deepEqual([timed.planned_minutes, timed.recorded_seconds], [0, 4300]);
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
  const next = s.blocks.at(-1).items[0];
  assert.equal(next.lastPerformed.easy, true);
  assert.deepEqual(next.lastPerformed.sets, [15,15,15].map(reps => ({ weight:10, reps })));
  assert.deepEqual(next.last.sets, [15,15,15].map(reps => ({ weight:20, reps })));
  assert.deepEqual(next.suggest, { weight: 22, move: 'up' });
});

test('combined history includes records and active weeks beyond the list limits', async t => {
  const app = await startApp();
  t.after(app.stop);
  const {db} = openDb(app.dir);
  try {
    db.exec(`BEGIN;
      WITH RECURSIVE days(n) AS (VALUES(0) UNION ALL SELECT n + 1 FROM days WHERE n < 5000)
      INSERT INTO sessions (date, kind, minutes, notes, created_at)
        SELECT CASE WHEN n = 0 THEN '2001-03-01' ELSE '2021-05-04' END, 'LIFT', 20, 'entry ' || n, 'fixture' FROM days;
      INSERT INTO sets (session_id, idx, key, name, weight, reps)
        SELECT id, 0, 'bench', 'Bench', 40, 8 FROM sessions;
      INSERT INTO swaps (date, from_key, to_key, reason)
        SELECT date, 'bench', 'incline', notes FROM sessions ORDER BY id;
      INSERT INTO shots (date, kind, dose, note)
        SELECT date, 'TRT', 'example', notes FROM sessions ORDER BY id;
      COMMIT;`);
  } finally { db.close(); }

  const {status, data} = await app.call('/api/v1/export');
  assert.equal(status, 200);
  assert.equal(data.summary.total_sessions, 5001);
  for (const [field, text] of [['sessions','notes'], ['swaps','reason'], ['shots','note']]) {
    assert.equal(data[field].length, 5001);
    assert.equal(data[field][0][text], 'entry 5000');
    assert.equal(data[field].at(-1)[text], 'entry 0');
    const page = await app.call('/api/v1/' + field + '?limit=6000');
    assert.equal(page.data[field].length, 5000);
  }
  assert.equal(data.sessions.at(-1).sets[0].weight_lb, 40);
  assert.deepEqual(data.weeks.map(w => [w.week_start,w.sessions,w.sets_logged,w.volume_lb]), [
    ['2021-05-03', 5000, 5000, 1600000], ['2001-02-26', 1, 1, 320],
  ]);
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

test('checked movement counts survive malformed and mismatched submissions', async t => {
  const app = await startApp();
  t.after(app.stop);
  const { call } = app;
  const plan = { kind: 'LIFT', minutes: 20, effort: 'normal' };
  const row = { w: '47.5', r: '8', done: true };
  const draft = { 'deadlift-main': [row, row] };
  const start = (await call('/api/live')).data;
  const live = (await call('/api/live', { ...start, plan, draft })).data;
  const lift = { key: 'deadlift', reps: 8, weight: 47.5 };
  const other = { ...lift, key: 'incline' };
  for (const sets of [[null, lift], [{ ...lift, mode: [] }, lift], [lift, other], [lift], [], 'invalid']) {
    assert.equal((await call('/api/log', { ...live, ...plan, sets })).status, 400);
  }
  assert.deepEqual((await call('/api/live')).data.draft, draft);
  assert.equal((await call('/api/history')).data.sessions.length, 0);
  const result = await call('/api/log', { ...live, ...plan, sets: [lift, lift] });
  assert.equal(result.status, 200);
  const [saved] = (await call('/api/history')).data.sessions;
  assert.equal(saved.volume, 760);
  assert.deepEqual((await call('/api/live')).data.draft, {});
});

test('a swap replaces only the unchecked rows for the chosen movement', async t => {
  const app = await startApp();
  t.after(app.stop);
  const { call } = app;
  const plan = { kind: 'LIFT', minutes: 20, effort: 'normal' };
  const partial = { w: '47.5', r: '8', done: false };
  const draft = { 'deadlift-main': [partial], 'incline-main': [{ ...partial, done: true }] };
  const live = (await call('/api/live')).data;
  await call('/api/live', { ...live, plan, draft });
  const replace = await call('/api/swap', { from: 'deadlift', to: 'rdl', reason: 'pain' });
  assert.equal(replace.status, 200);
  assert.deepEqual((await call('/api/live')).data.draft, { 'incline-main': draft['incline-main'] });
  const workout = (await call('/api/session?minutes=20&kind=LIFT&effort=normal')).data;
  assert.ok(workout.blocks.flatMap(b => b.items).some(i => i.key === 'rdl'));
  assert.equal((await call('/api/swap', { from: 'incline', to: 'bench', reason: 'today' })).status, 400);
});

test('rejects impossible and future entries and inverted filters, accepts leap day', async t => {
  const app = await startApp();
  t.after(app.stop);
  const { call } = app;
  for (const date of ['2025-02-29', '2024-02-30', '9999-12-01', '2024-00-01']) {
    assert.equal((await call('/api/shots', { date, kind: 'Example' })).status, 400);
  }
  assert.equal((await call('/api/shots', { date: '2024-02-29', kind: 'Example' })).status, 200);
  assert.equal((await call('/api/v1/sets?to=2025-02-29')).status, 400);
  assert.equal((await call('/api/v1/sessions?from=2024-08-15&to=2024-08-13')).status, 400);
  assert.equal((await call('/api/v1/shots')).data.shots.length, 1);
});

test('week totals count reps-only lifts but not timed blocks, and targets agree with the plan', async t => {
  const app = await startApp();
  t.after(app.stop);
  const { call } = app;
  const item = (await call('/api/session?minutes=45&kind=LIFT&effort=normal')).data.blocks
    .flatMap(b => b.items).find(i => i.id.endsWith('-acc') && i.sets === 2);
  const set = { key: item.key, weight: 25, reps: item.reps[1], mode: item.mode };
  const lift = await call('/api/log', { minutes: 45, kind: 'LIFT', effort: 'normal',
    sets: [set, set, { key: 'deadlift', reps: 10, weight: null }] });
  assert.equal(lift.status, 200);
  const aero = await call('/api/log', { minutes: 20, kind: 'AERO', sets: [{ key: 'aeropull', mode: 'aero', reps: 8 }] });
  assert.equal(aero.status, 200);
  const [week] = (await call('/api/v1/weeks?limit=1')).data.weeks;
  assert.equal(week.sets_logged, 3);
  assert.equal(week.volume_lb, 50 * set.reps);
  const exported = (await call('/api/v1/lifts')).data.lifts.find(x => x.move === item.key);
  assert.equal(exported.next.direction, 'up');
  assert.equal(exported.next.weight_lb, 27);
});

test('a personal log change refreshes Body without conflicting with set edits', async t => {
  const { call, stop } = await startApp();
  t.after(stop);
  const plan = { kind: 'LIFT', minutes: 20, effort: 'normal' };
  const current = async () => (await call('/api/live')).data;
  const typeWeight = ({ day, revision }, w) => call('/api/live', {
    day, revision, plan, draft: { 'deadlift-main': [{ w, done: false }] },
  });
  const first = (await typeWeight(await current(), '4')).data;
  const shot = { kind: 'Example', date: first.day };
  assert.equal((await call('/api/shots', shot)).status, 200);
  const added = await current();
  assert.notEqual(added.update, first.update);
  assert.equal(added.revision, first.revision);
  const second = await typeWeight(first, '46');
  assert.equal(second.status, 200);
  const [{ id }] = (await call('/api/state')).data.shots;
  assert.equal((await call('/api/shots/delete', { id })).status, 200);
  const removed = await current();
  assert.notEqual(removed.update, second.data.update);
  assert.equal(removed.revision, second.data.revision);
  assert.equal((await typeWeight(second.data, '46.5')).status, 200);
  assert.equal((await typeWeight(second.data, '47')).status, 409);
  assert.equal((await current()).draft['deadlift-main'][0].w, '46.5');
});

test('a retried receipt never records the same workout or personal entry twice', async t => {
  const app = await startApp();
  t.after(app.stop);
  const { call } = app;
  const live = (await call('/api/live')).data;
  const workout = { day: live.day, revision: live.revision, requestId: crypto.randomUUID(),
    kind: 'LIFT', minutes: 20, sets: [{ key: 'deadlift', weight: 40, reps: 8 }] };
  const first = await call('/api/log', workout);
  assert.equal(first.status, 200);
  const retry = await call('/api/log', workout);
  assert.equal(retry.status, 200);
  assert.deepEqual(retry.data, first.data);
  const report = (kind, requestId) => call('/api/receipt?kind='+kind+'&requestId='+requestId);
  const found = await report('workout', workout.requestId);
  assert.deepEqual(found.data, {saved:true, result:first.data});
  assert.deepEqual((await report('shot', workout.requestId)).data, {saved:false});
  assert.equal((await report('workout', 'missing')).status, 400);
  assert.equal((await call('/api/log', { ...workout, notes:'different' })).status, 400);
  assert.equal((await call('/api/history')).data.sessions.length, 1);
  assert.equal((await call('/api/log', { ...workout, requestId: crypto.randomUUID() })).status, 409);
  const shot = { requestId: crypto.randomUUID(), kind: 'Example', date: live.day };
  const replies = await Promise.all([call('/api/shots', shot), call('/api/shots', shot)]);
  assert.deepEqual(replies.map(r => r.status), [200, 200]);
  assert.equal((await call('/api/state')).data.shots.length, 1);
  assert.equal((await call('/api/shots', { ...shot, requestId: crypto.randomUUID() })).status, 200);
  assert.equal((await call('/api/state')).data.shots.length, 2);
  assert.deepEqual((await report('shot', shot.requestId)).data, {saved:true,result:{ok:true}});
  await call('/api/sessions/delete',{id:first.data.id});
  assert.deepEqual((await report('workout', workout.requestId)).data, {saved:false});
  assert.equal((await call('/api/log', workout)).status, 400);
  assert.equal((await call('/api/history')).data.sessions.length, 0);
  for (const entry of (await call('/api/state')).data.shots) await call('/api/shots/delete',{id:entry.id});
  assert.deepEqual((await report('shot', shot.requestId)).data, {saved:false});
  assert.equal((await call('/api/shots', shot)).status, 400);
  assert.equal((await call('/api/state')).data.shots.length, 0);
});

test('a partial trainer match points to History without declaring completion or exposing the template', async t => {
  const { call, state, preview, save, reviewed } = await reviewedPlan(t);
  const sent = (await call('/api/tonal/push', save)).data.handoff;
  state.workoutTitle = preview.title;
  state.workoutSets = [{ movementId: reviewed.deadlift, avgWeight: 45, repCount: 8 }];
  for (let i = 0; i < 2; i++) {
    await call('/api/tonal/sync', {});
    const card = (await call('/api/state')).data.tonal.handoff;
    assert.equal(card.key, sent.key);
    assert.equal(card.status, 'review');
    assert.ok(!card.result && !card.moves && !card.templateId);
  }
  const list = async () => (await call('/api/history')).data.sessions.filter(s => s.title === sent.title);
  assert.equal((await list()).length, 1);
  await call('/api/tonal/dismiss', { key: sent.key });
  assert.equal((await list()).length, 1);
});

test('a stale swap decision cannot discard another client’s typed entry', async t => {
  const app = await startApp();
  t.after(app.stop);
  const { call } = app;
  const live = (await call('/api/live')).data;
  const plan = { kind: 'LIFT', minutes: 20, effort: 'normal' };
  const draft = { 'deadlift-main': [{ w: '75', r: '8', done: false }] };
  await call('/api/live', { ...live, plan, draft });
  const changed = await call('/api/swap', { from: 'deadlift', to: 'rdl', reason: 'today', day: live.day, revision: live.revision });
  assert.equal(changed.status, 409);
  assert.deepEqual((await call('/api/live')).data.draft, draft);
  assert.deepEqual((await call('/api/v1/swaps')).data.swaps, []);
});

test('notes and short entries stay intact at Unicode character limits across devices', async t => {
  const app = await startApp();
  t.after(app.stop);
  const { call } = app;
  const plan = { kind: 'LIFT', minutes: 20, effort: 'normal' };
  const live = (await call('/api/live')).data;
  const notes = 'n'.repeat(1999) + '🏋🏾‍♀️';
  const dose = 'x'.repeat(59) + '🔵';
  const draft = (await call('/api/live', { ...live, plan, notes: notes + 'x' })).data;
  assert.equal(draft.notes, notes);
  assert.equal((await call('/api/log', { ...plan, day: draft.day, revision: draft.revision, sets: [], notes: notes + 'y' })).status, 200);
  assert.equal((await call('/api/history')).data.sessions[0].notes, notes);
  assert.equal((await call('/api/shots', { date: live.day, kind: 'Example', dose: dose + 'z' })).status, 200);
  assert.equal((await call('/api/state')).data.shots[0].dose, dose);
});

test('paired notes follow the active plan through a legacy client edit and clear on completion', async t => {
  const app = await startApp();
  t.after(app.stop);
  const { call } = app;
  const plan = { kind: 'LIFT', minutes: 20, effort: 'normal' };
  const live = (await call('/api/live')).data;
  const notes = 'Controlled tempo';
  const draft = { 'deadlift-main': [{ w: '32.5', r: '10', done: true }] };
  const saved = (await call('/api/live', { ...live, plan, notes, draft })).data;
  assert.equal(saved.notes, notes);
  const { day, revision } = saved;
  const olderClient = (await call('/api/live', { day, revision, plan, draft })).data;
  assert.equal(olderClient.notes, notes);
  const completed = await call('/api/log', { ...plan, day, revision: olderClient.revision, sets: [{ key: 'deadlift', reps: 10, weight: 32.5 }] });
  assert.equal(completed.status, 200);
  assert.equal((await call('/api/history')).data.sessions[0].notes, notes);
  assert.ok(!(await call('/api/live')).data.notes);
});

test('an easy session reduces volume without lowering the threshold for more weight', async t => {
  const {call,stop} = await startApp();
  t.after(stop);
  const set = { key:'revcrunch', weight:50, reps:15 };
  const log = await call('/api/log', {minutes:45, kind:'LIFT', effort:'normal', sets:[set,set]});
  assert.equal(log.status,200);
  for (const effort of ['normal','easy']) {
    const session = (await call('/api/session?kind=LIFT&minutes=45&effort='+effort)).data;
    const core = session.blocks.flatMap(b => b.items).find(i => i.key === 'revcrunch');
    assert.equal(core.sets,effort==='normal' ? 3 : 2);
    assert.equal(core.suggest.weight,50);
  }
});

test('changes of duration keep the target earned in the last working session', async t => {
  const {call,stop} = await startApp();
  t.after(stop);
  const crunch = { key:'revcrunch', weight:50, reps:15 };
  const press = { key:'pallof', weight:50, reps:12 };
  const check = async (key, expected) => {
    const report = (await call('/api/v1/lifts')).data.lifts.find(x => x.move === key);
    assert.equal(report.next.weight_lb, expected);
    for (const target of ['LIFT&minutes=20', 'LIFT&minutes=45', 'AERO&minutes=20', 'AERO&minutes=60']) {
      for (const effort of ['normal','easy']) {
        const session = (await call('/api/session?kind=' + target + '&effort=' + effort)).data;
        const item = session.blocks.flatMap(b => b.items).find(i => i.key === key);
        if (key === 'pallof' && target !== 'AERO&minutes=60') continue;
        assert.equal(item.suggest.weight, expected, key+' '+target+' '+effort);
      }
    }
  };
  const log = async (kind, minutes, sets) => {
    const result = await call('/api/log', {kind, minutes, effort:'normal', sets});
    assert.equal(result.status, 200);
  };
  await log('LIFT',20,[crunch]);
  await check('revcrunch',50);
  await log('LIFT',20,[crunch,crunch]);
  await check('revcrunch',52);
  await log('AERO',20,[crunch,crunch]);
  await check('revcrunch',50);
  await log('AERO',45,[press,press]);
  await check('pallof',52);
});

test('a trainer session uses the planned budget for progression and elapsed seconds for History', async t => {
  const mock = await startMock();
  const base = 'http://127.0.0.1:' + mock.port;
  const app = await startApp({ TONAL_EMAIL:'tester@example.invalid', TONAL_PASSWORD:'pw',
    TONAL_AUTH_BASE:base, TONAL_API_BASE:base, TONAL_SYNC_HOURS:'0' });
  t.after(async () => { await app.stop(); mock.close(); });
  const plan = { minutes:20, kind:'LIFT', effort:'normal' };
  const preview = await app.call('/api/tonal/preview?' + new URLSearchParams(plan));
  assert.equal(preview.status,200);
  const prev = preview.data;
  const crunch = prev.items.find(i => i.key === 'revcrunch');
  mock.state.workoutTitle = prev.title;
  mock.state.workoutSets = [1,2].map(() => ({movementId:crunch.match.id, avgWeight:50, repCount:15}));
  assert.equal((await app.call('/api/tonal/sync',{})).status,200);
  const item = (await app.call('/api/history')).data.sessions.find(s => s.title === prev.title);
  assert.equal(item.duration_s,2500);
  const report = (await app.call('/api/v1/lifts')).data.lifts.find(x => x.move === 'revcrunch');
  assert.equal(report.next.weight_lb,52);
});

test('short-term missed-rep advice clears after an easy lift or a week, without changing working history', async t => {
  const app = await startApp();
  t.after(() => app.stop());
  const { db } = openDb(app.dir);
  t.after(() => db.close());
  const today = (await app.call('/api/state')).data.today;
  const ago = days => new Date(Date.parse(today) - days * 86400000).toISOString().slice(0, 10);
  const add = (days, effort, weight, reps) => {
    const { lastInsertRowid } = db.prepare("INSERT INTO sessions(date,kind,minutes,effort,created_at) VALUES(?,'LIFT',45,?,?)")
      .run(ago(days), effort, ago(days));
    for (const [i, key] of ['deadlift', 'incline'].entries()) {
      db.prepare('INSERT INTO sets(session_id,idx,key,name,weight,reps) VALUES(?,?,?,?,?,?)')
        .run(lastInsertRowid, i, key, key, weight, reps);
    }
  };
  const effort = async () => (await app.call('/api/session?kind=LIFT&minutes=45')).data.autoEffort;
  add(8, 'normal', 35, 4);
  assert.equal(await effort(), 'normal');
  add(7, 'normal', 35, 4);
  assert.equal(await effort(), 'easy');
  add(2, 'easy', 26, 10);
  assert.equal(await effort(), 'normal');
  const lift = (await app.call('/api/v1/lifts')).data.lifts.find(m => m.move === 'deadlift');
  assert.equal(lift.last_working_sets[0].weight_lb, 35);
});

test('a warm-up is never heavier than a zero or fractional working weight', async t => {
  const app = await startApp();
  t.after(() => app.stop());
  const { MOVES } = await import('../src/program.js');
  for (const weight of [0, 0.5]) {
    const sets = Object.entries(MOVES).filter(([, m]) => m.reps)
      .map(([key, m]) => ({ key, weight, reps: m.reps[0] }));
    const logged = await app.call('/api/log', { kind: 'LIFT', effort: 'normal', minutes: 45, sets });
    assert.ok(logged.data.id);
    const { data } = await app.call('/api/session?kind=LIFT&minutes=45');
    const first = data.blocks[0].items[0];
    assert.equal(first.suggest.weight, weight);
    assert.ok(first.warmup.length > 0);
    for (const set of first.warmup) assert.ok(set.weight != null && set.weight <= weight);
  }
});

for (const kind of ['workout', 'shot']) {
  test('a stale delete leaves the replacement ' + kind + ' and its save receipt intact', async t => {
    const app = await startApp();
    t.after(app.stop);
    const {call} = app;
    const workout = kind === 'workout';
    const read = async () => workout ? (await call('/api/history')).data.sessions : (await call('/api/state')).data.shots;
    const remove = id => call(workout ? '/api/sessions/delete' : '/api/shots/delete', {id});
    const saved = async requestId => (await call('/api/receipt?kind=' + kind + '&requestId=' + requestId)).data.saved;
    async function add(note) {
      const requestId = crypto.randomUUID();
      const body = workout ? { minutes:20, notes:note, sets:[{key:'deadlift', weight:32, reps:7}] } : {kind:'Example', note};
      assert.equal((await call(workout ? '/api/log' : '/api/shots', {...body, requestId})).status, 200);
      return requestId;
    }
    const first = await add('First');
    const [{id}] = await read();
    await remove(id);
    assert.equal((await read()).length, 0);
    const replacement = await add('Second');
    const [entry] = await read();
    assert.equal(entry.notes ?? entry.note, 'Second');
    assert.equal((await remove(id)).status, 200);
    assert.deepEqual(await read(), [entry]);
    assert.notEqual(entry.id, id);
    assert.equal(await saved(first), false);
    assert.equal(await saved(replacement), true);
  });
}

test('a note split inside a UTF-8 character is preserved on save and retry', async t => {
  const { request } = await import('node:http');
  const app = await startApp();
  t.after(app.stop);
  const shot = {kind:'Example', note:'Café · 4 sets 💪', requestId:crypto.randomUUID()};
  const bytes = Buffer.from(JSON.stringify(shot));
  const split = bytes.indexOf(Buffer.from('💪')) + 2;
  const code = await new Promise((resolve, reject) => {
    const req = request(app.url + '/api/shots', {
      method:'POST', headers:{'Content-Type':'application/json','Content-Length':bytes.length}
    }, res => {
      res.resume();
      res.once('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.write(bytes.subarray(0, split), () => setTimeout(() => req.end(bytes.subarray(split)), 100));
  });
  assert.equal(code, 200);
  assert.equal((await app.call('/api/state')).data.shots[0].note, shot.note);
  assert.equal((await app.call('/api/shots', shot)).status, 200);
  assert.equal((await app.call('/api/state')).data.shots.length, 1);
});

test('a recent late workout crosses midnight while idle previews and stale edits expire', async () => {
  const {liveWorkout} = await import('../src/live.js');
  let day = '2026-12-27';
  const db = new Map();
  const kv = {get:key=>structuredClone(db.get(key)), set:(key,value)=>db.set(key,structuredClone(value))};
  const live = liveWorkout(kv, () => day, plan => plan, Error, () => Error('Conflict'), () => ({}));
  const plan = {kind:'LIFT', minutes:20, effort:'normal'};
  const put = (data = {}) => live.write({...live.read(), plan, draft:{}, ...data});
  const preview = put();
  day = '2026-12-28';
  assert.equal(live.read().plan, null);
  assert.throws(() => live.write(preview), /Conflict/);

  const late = put({draft:{'incline-main':[{w:'42',r:'8',done:true}]}, notes:'Last press'});
  day = '2026-12-29';
  assert.deepEqual(live.read(), late);
  put({notes:'Only the note remains'});
  assert.equal(live.read().day, late.day);
  live.touch(true);
  assert.equal(live.read().day, day);
  assert.equal(live.read().plan, null);
  assert.throws(() => live.write(late), /Conflict/);

  const old = put({notes:'Overnight'});
  kv.set('live', {...old, editedAt:Date.now() - 5 * 3600e3});
  day = '2026-12-30';
  assert.equal(live.read().day, day);
  assert.equal(live.read().plan, null);
});

test('a swap releases an empty workout but protects any remaining notes', async t => {
  const {call} = await withMoves(t);
  const plan = {kind:'LIFT', minutes:20, effort:'normal'};
  const profile = {goal:'strength', experience:'regular', equipment:'full', minutes:20};
  const read = async () => (await call('/api/live')).data;
  const draft = {'deadlift-main':[{w:'42',r:'8',done:false}]};
  for (const notes of ['Keep this note','']) {
    const {day,revision} = (await call('/api/live', {...await read(), plan, draft, notes})).data;
    const swap = await call('/api/swap', {from:'deadlift', to:'rdl', reason:'today', day, revision});
    assert.equal(swap.status, 200);
    assert.deepEqual((await read()).draft, {});
    assert.equal((await call('/api/profile', profile)).status, notes ? 409 : 200);
  }
});

test('a checked movement retains its custom identity after another device relinks it', async t => {
  const {call,state} = await withMoves(t);
  state.custom = ['one','two'].map(id => ({id, name:'Variation '+id, isCustom:true}));
  const link = id => call('/api/tonal/library', {links:{incline:{id}}});
  const plan = {kind:'LIFT', minutes:20, effort:'normal'};
  const session = async () => (await call('/api/session?minutes=20&kind=LIFT&effort=normal')).data;
  const press = async () => (await session()).blocks.flatMap(b => b.items).find(i => i.key==='incline');
  const current = async () => (await call('/api/live')).data;
  assert.equal((await link('one')).status,200);
  const first = await press();
  assert.equal(first.customName, 'Variation one');
  const draft = {[first.id]:[{w:'44',r:'8',done:true}]};
  assert.equal((await call('/api/live',{...await current(), plan, draft})).status,200);
  assert.equal((await link('two')).status,200);
  assert.equal((await press()).id,first.id);
  const {day,revision} = await current();
  const result = await call('/api/log',{...plan,day,revision,sets:[{key:'incline', weight:44, reps:8}]});
  assert.equal(result.status,200);
  const [entry] = (await call('/api/history')).data.sessions;
  assert.equal(entry.moves[0].movementId,'one');
  assert.equal(entry.moves[0].name,'Variation one');
  assert.equal((await call('/api/sessions/delete',{id:entry.id})).status,200);
  assert.equal((await press()).customName,'Variation two');
});

test('a direct Home Assistant refresh reaches other screens and keeps live revisions valid', async t => {
  const mock = await startMock();
  const app = await startApp({HA_URL:'http://127.0.0.1:' + mock.port, HA_TOKEN:'hatoken', HA_ENTITY_READINESS:'sensor.readiness'});
  t.after(async () => { await app.stop(); mock.close(); });
  const {call} = app;
  const first = (await call('/api/state')).data;
  assert.equal(first.next.readiness,82);
  mock.state.readiness = '58';
  assert.equal((await call('/api/ha/refresh',{})).status,200);
  const next = (await call('/api/live')).data;
  assert.notEqual(next.update,first.live.update);
  assert.equal(next.revision,first.live.revision);
  assert.equal((await call('/api/state')).data.next.minutes,20);
  assert.equal((await call('/api/live')).data.update,next.update);
});

test('default plan and recovery exports follow the training preference and a shorter night', async t => {
  const mock = await startMock();
  const app = await startApp({HA_URL:'http://127.0.0.1:' + mock.port, HA_TOKEN:'hatoken', HA_ENTITY_READINESS:'sensor.readiness'});
  t.after(async () => { await app.stop(); mock.close(); });
  const {call} = app;
  const settings = {goal:'strength',experience:'regular',equipment:'full',minutes:60};
  assert.equal((await call('/api/profile',settings)).status,200);
  for (const [readiness,expected] of [['82',60],['55',20]]) {
    mock.state.readiness = readiness;
    await call('/api/ha/refresh',{});
    const state = (await call('/api/state')).data;
    assert.equal(state.next.minutes,expected);
    assert.equal(state.recovery.suggestedMinutes,expected);
    assert.equal((await call('/api/v1/body')).data.recovery.suggestedMinutes,expected);
    assert.equal((await call('/api/v1/today')).data.minutes,expected);
    assert.equal((await call('/api/v1/today?minutes=45')).data.minutes,45);
  }
});

test('Aero counts leave lifting totals and the heaviest set to the actual lift', async t => {
  const app = await startApp();
  t.after(app.stop);
  const { call } = app;
  const entry = await call('/api/log', { kind:'AERO', minutes:20, sets:[
    { key:'aeropull', weight:112, reps:8 },
    { key:'aerochop', mode:'aero', weight:102, reps:4 },
    { key:'revcrunch', weight:45, reps:10 },
  ]});
  assert.equal(entry.status, 200);
  assert.equal(entry.data.celebration.volume, 450);
  const [week] = (await call('/api/v1/weeks?limit=1')).data.weeks;
  assert.deepEqual([week.sets_logged, week.volume_lb], [1, 450]);
  assert.equal((await call('/api/state')).data.recovery.load.volumeLb, 450);
  assert.equal((await call('/api/profile')).data.recap.sets, 1);
  assert.equal((await call('/api/v1/sets?move=aeropull')).data.sets[0].mode, 'aero');
});

test('a bodyweight circuit counts toward rotation and never seeds a weighted target', async t => {
  const app = await startApp();
  t.after(app.stop);
  const { call } = app;
  const configure = equipment => call('/api/profile', { goal:'strength', equipment, experience:'regular', minutes:20 });
  await configure('bodyweight');
  const entry = await call('/api/log', { kind:'LIFT', minutes:20,
    sets:['bwSquat','bwBridge','bwPush','bwDog'].map(key => ({ key, reps:8 })) });
  assert.equal(entry.status, 200);
  await configure('full');
  const summary = (await call('/api/v1/summary')).data;
  const trained = summary.muscle_groups.filter(g => g.days_since_trained === 0).map(g => g.group).sort();
  assert.deepEqual(trained, ['Chest','Hamstrings and glutes','Quads']);
  const [circuit] = (await call('/api/v1/sessions')).data.sessions;
  assert.deepEqual(circuit.sets.map(s => s.group), ['Quads','Hamstrings and glutes','Chest','Core']);
  assert.ok((await call('/api/v1/lifts')).data.lifts.every(l => !l.last_working_sets.length));
  assert.equal((await call('/api/state')).data.recovery.load.volumeLb, 0);
});

test('older shot and workout pages stay in order across tied dates and deletes', async t => {
  const app = await startApp();
  t.after(app.stop);
  const { db } = openDb(app.dir);
  try {
    const save = db.prepare("INSERT INTO sessions(date,kind,minutes,notes,created_at) VALUES(?,'LIFT',20,?,?)");
    for (let i = 1; i <= 42; ++i) save.run('2021-04-12', 'Workout ' + i, '2021-04-12');
  } finally { db.close(); }
  const history = (await app.call('/api/history')).data;
  assert.equal(history.sessions.length, 40);
  assert.ok(history.next);
  assert.equal((await app.call('/api/sessions/delete', {id:history.sessions.at(-1).id})).status, 200);
  const earlier = (await app.call('/api/history?before=' + history.next)).data;
  assert.deepEqual(earlier.sessions.map(row => row.notes), ['Workout 2','Workout 1']);
  assert.equal(earlier.next, null);
  for (let i = 1; i <= 12; ++i) {
    assert.equal((await app.call('/api/shots', {kind:'TRT', date:'2021-04-12', dose:'Item ' + i})).status, 200);
  }
  const older = {kind:'TRT', date:'2020-04-12', dose:'Earlier entry', note:'From last year'};
  assert.equal((await app.call('/api/shots', older)).status, 200);
  const state = (await app.call('/api/state')).data;
  assert.equal(state.shots.length, 12);
  assert.equal(state.shots[0].dose, 'Item 12');
  assert.deepEqual(state.lastAddedShot, {id:state.lastAddedShot.id, ...older});
  assert.ok(state.shotsNext);
  assert.equal((await app.call('/api/shots/delete', {id:state.shots.at(-1).id})).status, 200);
  const last = (await app.call('/api/shots?before=' + state.shotsNext)).data;
  assert.deepEqual(last, {shots:[state.lastAddedShot], next:null});
  const refreshed = (await app.call('/api/state')).data;
  assert.equal(refreshed.lastAddedShot, null);
  assert.equal(refreshed.shotsNext, null);
  for (const value of ['2021-02-29.1','2021-04-12.0','2021-04-12.99999999999999999999','']) {
    assert.equal((await app.call('/api/history?before=' + value)).status, 400);
    assert.equal((await app.call('/api/shots?before=' + value)).status, 400);
  }
});
