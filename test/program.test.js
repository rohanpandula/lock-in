import test from 'node:test';
import assert from 'node:assert/strict';
import { progress, stepUp, pickMove, decideEffort, decideKind, orderMains, pairAccessories, patternStatus, prescribeLift, prescribeAero, allItems, DEFAULT_PREFS, MINUTES, MOVES, PATTERNS, ACCESSORIES } from '../src/program.js';
import { buildTonalSets, matchMovement } from '../src/tonal.js';
import { MOVEMENTS } from './mock.js';

const keys = (s) => allItems(s).map((i) => i.key);
const mains = (s) => allItems(s).filter((i) => i.main).map((i) => i.key);
const day = (n) => new Date(Date.UTC(2026, 10, 30 + n)).toISOString().slice(0, 10);
const patternOf = (key) => Object.values(PATTERNS).find((p) => p.moves.includes(key));
// Run a training history: on each listed day, do the prescribed session in full.
function run(days, minutes, opts = {}) {
  const last = {}; const out = [];
  for (const n of days) { const s = prescribeLift({ minutes, today: day(n), last, ...opts }); for (const k of keys(s)) last[k] = day(n); out.push(s); }
  return out;
}

test('every session fits its time budget and ends with strap abs', () => {
  for (const minutes of MINUTES) for (const prefs of [{}, DEFAULT_PREFS]) for (const s of [...run([0, 2, 4, 7, 9, 14, 21, 28], minutes, { prefs, effort: minutes === 60 ? 'push' : 'normal' }), prescribeAero({ minutes })]) {
    assert.ok(s.est <= minutes, `${s.title}@${minutes} estimates ${s.est}`);
    assert.ok(s.est >= minutes * 0.6, `${s.title}@${minutes} is too thin at ${s.est}`);
    assert.equal(allItems(s).at(-1).key, 'revcrunch');
    assert.equal(new Set(allItems(s).map((i) => i.id)).size, allItems(s).length);
  }
});

test('same history in, same workout out', () => {
  const args = { minutes: 45, today: day(9), last: { deadlift: day(0), incline: day(3), csrow: day(8) } };
  assert.deepEqual(prescribeLift(args), prescribeLift(args));
});

test('once a week: every session is full body and consecutive sessions barely overlap', () => {
  const [a, b] = run([0, 7], 45);
  for (const s of [a, b]) { assert.equal(s.title, 'Full Body'); assert.equal(new Set(mains(s).map((k) => patternOf(k).family)).size, 3); }
  assert.equal(mains(a).filter((k) => mains(b).includes(k)).length, 0, 'week 2 repeats no main lift from week 1');
  const hit = new Set([...mains(a), ...mains(b)]);
  for (const p of Object.values(PATTERNS)) assert.ok(p.moves.some((k) => hit.has(k)), `${p.label} was skipped`);
});

test('training daily: it splits itself and never repeats what was lifted yesterday', () => {
  const sessions = run([0, 1, 2, 3, 4, 5], 20);
  for (let i = 1; i < sessions.length; i++) {
    const prev = allItems(sessions[i - 1]).filter((x) => x.main).map((x) => x.pattern);
    assert.equal(allItems(sessions[i]).filter((x) => x.main && prev.includes(x.pattern)).length, 0, `day ${i} repeated yesterday`);
  }
  assert.equal(new Set(sessions.slice(0, 3).flatMap((s) => mains(s).map((k) => patternOf(k).label))).size, 6, 'three short days cover all six patterns');
});

test('a long gap after one muscle group puts the neglected ones first', () => {
  const s = prescribeLift({ minutes: 20, today: day(10), last: { incline: day(9), pulldown: day(9), deadlift: day(8), frontsquat: day(1), csrow: day(5), seatedohp: day(6) } });
  assert.deepEqual(mains(s), ['backsquat', 'row']); // quads 9 days stale and due a new variant; chest and lats trained yesterday are resting
  assert.match(s.why, /Quads \(9 days ago\)/);
  assert.match(s.why, /resting/);
});

test('Tonal workouts from outside the app still move the clock', () => {
  assert.equal(patternStatus(day(3), {}, { quads: day(2) }).find((p) => p.id === 'quads').rested, false);
  assert.ok(!mains(prescribeLift({ minutes: 20, today: day(3), last: {}, extra: { quads: day(2), hams: day(2) } })).some((k) => patternOf(k).family === 'legs'));
});

test('modes: spotter on main lifts, chains only on the glute bridge, burnouts and drop sets only on isolation', () => {
  const isMain = (k) => !!patternOf(k);
  for (const [k, mv] of Object.entries(MOVES)) {
    if (mv.mode === 'chains') assert.equal(k, 'glutebridge');
    if (['burnout', 'dropset'].includes(mv.mode)) assert.ok(!isMain(k), `${k} is a main lift with ${mv.mode}`);
  }
  for (const k of ['incline', 'bench', 'seatedohp', 'pulldown', 'csrow', 'row', 'frontsquat', 'backsquat', 'deadlift']) assert.equal(MOVES[k].mode, 'spotter');
  // Rep ranges are wide enough to progress on reps for weeks.
  for (const p of Object.values(PATTERNS)) for (const k of p.moves) assert.ok(MOVES[k].reps[1] - MOVES[k].reps[0] >= 2, k);
});

test('session shape: rest, sets, warm-up, and what 60 minutes buys', () => {
  const [short, mid, long] = MINUTES.map((minutes) => prescribeLift({ minutes, today: day(0), prefs: DEFAULT_PREFS, effort: minutes === 60 ? 'push' : 'normal' }));
  const m = (s) => allItems(s).filter((i) => i.main);
  assert.deepEqual([m(short)[0].rest, m(mid)[0].rest, m(long)[0].rest], [90, 120, 120]);
  assert.deepEqual([m(short).length, m(mid).length, m(long).length], [2, 4, 4]);
  // 45 minutes: 3 sets each. 60 minutes: a 4th set on one leg lift and one upper lift, and no cardio finisher.
  assert.deepEqual(m(mid).map((i) => i.sets), [3, 3, 3, 3]);
  assert.deepEqual(m(long).map((i) => i.sets).sort(), [3, 3, 4, 4]);
  assert.deepEqual(m(long).filter((i) => i.sets === 4).map((i) => i.family === 'legs').sort(), [false, true]);
  assert.ok(!allItems(long).some((i) => i.aero));
  assert.equal(allItems(long).filter((i) => !i.main && i.key !== 'revcrunch').length, 4);
  // Warm-up ramp on the first lift only.
  assert.deepEqual(m(mid)[0].warmup, [{ pct: 50, reps: 8 }, { pct: 75, reps: 3 }]);
  assert.deepEqual(m(short)[0].warmup, [{ pct: 60, reps: 6 }]);
  assert.ok(allItems(mid).slice(1).every((i) => !i.warmup));
  // All-out last sets on push days: upper-body main lifts only, never squats or deadlifts.
  assert.ok(m(long).every((i) => i.amrap === !i.lower));
  assert.ok(m(long).some((i) => i.amrap) && m(long).some((i) => !i.amrap));
  assert.ok(allItems(long).filter((i) => !i.main).every((i) => !i.amrap));
});

test('order: squat, then hip work, then upper body; isolation after every main lift, supersetted', () => {
  for (const prefs of [{}, DEFAULT_PREFS]) for (const s of run([0, 3, 7, 10, 14, 17, 21, 24, 28, 31], 60, { prefs })) {
    const items = allItems(s).filter((i) => i.key !== 'revcrunch');
    const firstAcc = items.findIndex((i) => !i.main);
    assert.ok(items.slice(firstAcc).every((i) => !i.main), 'isolation never comes before a main lift');
    const ms = items.filter((i) => i.main);
    const legs = ms.filter((i) => i.family === 'legs');
    assert.deepEqual(ms.slice(0, legs.length), legs, 'leg lifts open the session');
    if (legs.length === 2) assert.ok(legs[0].squat && !legs[1].squat, 'squat before the hip lift');
    // A superset never needs two bench settings.
    for (const b of s.blocks.filter((x) => x.superset)) assert.ok(new Set(b.items.map((i) => i.bench).filter(Boolean)).size <= 1);
    assert.equal(items.filter((i) => i.benchChange).length, s.benchSetups);
  }
  // 20 minutes: the two lifts are supersetted, so they share one bench setting at most, and are never two leg lifts.
  for (const prefs of [{}, DEFAULT_PREFS]) for (const s of run([0, 1, 2, 3, 4, 5, 8, 9, 10], 20, { prefs })) {
    assert.ok(s.benchSetups <= 1, `${keys(s)} moves the bench mid-superset`);
    assert.ok(new Set(mains(s).map((k) => patternOf(k).family)).size === 2);
  }
  const I = (key, bench) => ({ key, bench });
  assert.deepEqual(pairAccessories([I('a', 'Flat'), I('b', 'Incline 45°'), I('c', null), I('d', 'Incline 45°')], 'Incline 45°').map((b) => b.items.map((i) => i.key)), [['b', 'd'], ['a', 'c']]);
  assert.deepEqual(orderMains([{ key: 'press', family: 'push', bench: 'Flat' }, { key: 'dl', family: 'legs' }, { key: 'pd', family: 'pull' }, { key: 'sq', family: 'legs', squat: true }]).map((i) => i.key), ['sq', 'dl', 'pd', 'press']);
});

test('the bench barely moves', () => {
  const setups = run([0, 3, 7, 10, 14, 17, 21, 24, 28, 31], 60, { prefs: DEFAULT_PREFS }).map((s) => s.benchSetups);
  assert.ok(Math.max(...setups) <= 3 && setups.reduce((a, b) => a + b, 0) / setups.length <= 2, `bench setups per session: ${setups}`);
});

test('isolation waits a day after its muscle family did heavy work', () => {
  // Push patterns trained yesterday and not picked today: triceps, delts and chest isolation are held back.
  const s = prescribeLift({ minutes: 45, today: day(10), last: { incline: day(9), seatedohp: day(9), deadlift: day(3), frontsquat: day(3), pulldown: day(3), csrow: day(3) } });
  const accs = allItems(s).filter((i) => !i.main && i.key !== 'revcrunch');
  assert.equal(accs.length, 2);
  assert.ok(accs.every((i) => i.family !== 'push'), `${accs.map((i) => i.name)}`);
});

test('effort: easy keeps the weight and cuts a set; triggers come from load, misses, readiness', () => {
  assert.equal(decideEffort({ minutes: 60 }).effort, 'push');
  assert.equal(decideEffort({ minutes: 45 }).effort, 'normal');
  assert.equal(decideEffort({ minutes: 20 }).effort, 'normal');
  assert.equal(decideEffort({ minutes: 45, readiness: 90 }).effort, 'push');
  for (const tired of [{ recent7: 4 }, { lastFails: 2 }, { readiness: 58 }]) {
    assert.equal(decideEffort({ minutes: 20, ...tired }).effort, 'easy');
    assert.equal(decideEffort({ minutes: 45, ...tired }).effort, 'easy');
    assert.equal(decideEffort({ minutes: 60, ...tired }).effort, 'normal');
  }
  // Three days in a row is fine now; it is not a trigger on its own.
  assert.equal(decideEffort({ minutes: 45, recent7: 3, lastFails: 1, readiness: 70 }).effort, 'normal');
  // Losing weight too fast switches off all-out sets but is not an easy day.
  assert.equal(decideEffort({ minutes: 60, fastLoss: true }).effort, 'normal');
  assert.equal(decideEffort({ minutes: 45, readiness: 90, fastLoss: true }).effort, 'normal');
  assert.equal(decideEffort({ minutes: 45, fastLoss: true }).effort, 'normal');

  const normal = allItems(prescribeLift({ minutes: 45, today: day(0), prefs: DEFAULT_PREFS }));
  const easy = allItems(prescribeLift({ minutes: 45, today: day(0), prefs: DEFAULT_PREFS, effort: 'easy' }));
  assert.deepEqual(easy.map((i) => i.key), normal.map((i) => i.key));
  assert.ok(easy.every((i, n) => i.sets === normal[n].sets - 1));
  assert.ok(easy.every((i) => !['burnout', 'dropset', 'eccentric'].includes(i.mode) && !i.amrap));
});

test('progressive overload: steps sized to the lift, hold on a miss, back off on two', () => {
  const it = { reps: [6, 10], sets: 3, step: 'lower' };
  const sess = (n, weight, ...reps) => ({ date: day(n), sets: reps.map((r) => ({ weight, reps: r })) });
  assert.equal(progress(it, [], day(7)), null);
  assert.deepEqual([progress(it, [sess(0, 200, 10, 10, 10)], day(7)).weight, progress(it, [sess(0, 200, 10, 10, 10)], day(7)).move], [205, 'up']);
  assert.deepEqual([stepUp(200, 'lower'), stepUp(100, 'upper'), stepUp(40, 'upper'), stepUp(30, 'small'), stepUp(12, 'small')], [205, 104, 42, 32, 13]);
  assert.equal(progress(it, [sess(0, 200, 10, 8, 7)], day(7)).move, 'hold'); // in range: add reps first
  assert.equal(progress(it, [sess(0, 200, 10, 10)], day(7)).move, 'hold'); // a skipped set is not a sweep
  assert.equal(progress({ ...it, sets: 4 }, [sess(0, 200, 10, 10, 10)], day(7)).move, 'up'); // three clean sets is enough, even on a 4-set day
  const miss = progress(it, [sess(7, 205, 6, 5, 4), sess(0, 200, 10, 10, 10)], day(14));
  assert.deepEqual([miss.weight, miss.move], [205, 'hold']);
  assert.match(miss.note, /working sets/);
  const differentLoads = progress(it, [sess(14, 205, 5, 5, 4), sess(7, 190, 6, 5, 4)], day(21));
  assert.equal(differentLoads.move, 'down');
  assert.match(differentLoads.note, /two working sessions/);
  assert.doesNotMatch(differentLoads.note, /at 205/);
  const twice = progress(it, [sess(14, 205, 5, 5, 4), sess(7, 205, 6, 5, 4)], day(21));
  assert.deepEqual([twice.weight, twice.move], [185, 'down']);
  assert.equal(progress(it, [sess(21, 185, 5, 5, 5), sess(14, 205, 5, 5, 4)], day(28)).move, 'hold'); // fresh first miss after the back-off
  // A variant that comes around every three weeks is not reset; a real layoff is, gently.
  assert.equal(progress(it, [sess(0, 200, 10, 10, 10)], day(22)).move, 'up');
  const layoff = progress(it, [sess(0, 200, 10, 10, 10)], day(30));
  assert.deepEqual([layoff.weight, layoff.move], [190, 'down']);
});

test('preferences choose between variants but never drop a muscle group', () => {
  const ctx = (o = {}) => ({ last: {}, prefs: {}, benched: [], today: day(30), ...o });
  const chest = PATTERNS.chest.moves, hams = PATTERNS.hams.moves, quads = PATTERNS.quads.moves;
  const prefs = { incline: 'favorite' };
  assert.equal(pickMove(chest, ctx({ prefs })), 'incline');
  assert.equal(pickMove(chest, ctx({ prefs, last: { incline: day(25) } })), 'bench');
  assert.equal(pickMove(chest, ctx({ prefs, last: { incline: day(28), bench: day(25) } })), 'incline');
  assert.equal(pickMove(chest, ctx({ prefs, last: { incline: day(28), bench: day(5) } })), 'bench');
  assert.equal(pickMove(hams, ctx({ prefs: { rdl: 'avoid' }, last: { deadlift: day(20), glutebridge: day(25) } })), 'deadlift');
  assert.ok(quads.includes(pickMove(quads, ctx({ prefs: Object.fromEntries(quads.map((k) => [k, 'avoid'])) }))));
  assert.equal(pickMove(chest, ctx({ prefs, benched: ['incline'] })), 'bench');
  assert.equal(pickMove(chest, ctx({ benched: chest })), null);

  const seen = run([0, 4, 8, 12, 16, 20, 24, 28], 45, { prefs: DEFAULT_PREFS }).flatMap(keys);
  assert.ok(!seen.includes('rdl') && !seen.includes('splitsquat'));
  assert.ok(seen.filter((k) => k === 'incline').length > seen.filter((k) => k === 'bench').length);
  for (const p of Object.values(PATTERNS)) assert.ok(p.moves.some((k) => seen.includes(k)), `${p.label} dropped`);
  // No ankle-strap leg isolation: too much setup.
  assert.ok(!Object.keys(MOVES).some((k) => /curl|ext/.test(k) && MOVES[k].straps));
  for (const g of ACCESSORIES) assert.ok(g.moves.some((k) => seen.includes(k)), `${g.label} never prescribed`);
});

test('swaps and injuries reshape today without breaking the session', () => {
  const base = prescribeLift({ minutes: 45, today: day(0) });
  assert.deepEqual(mains(base), ['frontsquat', 'deadlift', 'pulldown', 'incline']);
  const swapped = prescribeLift({ minutes: 45, today: day(0), swaps: [['frontsquat', 'gobletsquat']] });
  assert.deepEqual(mains(swapped), ['gobletsquat', 'deadlift', 'pulldown', 'incline']);
  assert.equal(allItems(swapped)[0].swappedFrom, 'Barbell Front Squat');
  assert.ok(allItems(swapped)[0].alts.some((a) => a.key === 'frontsquat'));
  assert.deepEqual(mains(prescribeLift({ minutes: 45, today: day(0), swaps: [['frontsquat', 'gobletsquat'], ['gobletsquat', 'frontsquat']] })), mains(base));
  assert.equal(mains(prescribeLift({ minutes: 45, today: day(0), swaps: [['frontsquat', 'gobletsquat'], ['gobletsquat', 'frontsquat'], ['frontsquat', 'gobletsquat']] }))[0], 'gobletsquat');
  assert.deepEqual(mains(prescribeLift({ minutes: 45, today: day(0), swaps: [['frontsquat', 'incline']] })), mains(base));
  const hurt = prescribeLift({ minutes: 45, today: day(0), benched: PATTERNS.chest.moves });
  assert.equal(mains(hurt).length, 4);
  assert.ok(!mains(hurt).some((k) => PATTERNS.chest.moves.includes(k)));
  assert.match(hurt.why, /Chest is sitting out while the injury rests/);
});

test('lift or cardio', () => {
  const fresh = patternStatus(day(0));
  assert.equal(decideKind({ liftsThisWeek: 0, aeroThisWeek: 0, status: fresh }).kind, 'LIFT');
  assert.equal(decideKind({ liftsThisWeek: 3, aeroThisWeek: 0, status: fresh }).kind, 'AERO');
  assert.equal(decideKind({ liftsThisWeek: 3, aeroThisWeek: 1, status: fresh }).kind, 'LIFT');
  const cooked = patternStatus(day(1), Object.fromEntries(Object.values(PATTERNS).map((p) => [p.moves[0], day(0)])));
  assert.equal(decideKind({ liftsThisWeek: 1, aeroThisWeek: 0, status: cooked }).kind, 'AERO');
});

test('every move resolves against a Tonal-style catalog', () => {
  for (const [key, mv] of Object.entries(MOVES)) assert.ok(matchMovement(mv.tonal, MOVEMENTS), `${key} did not match`);
  assert.equal(matchMovement(['Zercher Carry'], MOVEMENTS), null);
});

test('Tonal set list carries warm-ups, modes, supersets and extra sets', () => {
  const map = Object.fromEntries(Object.entries(MOVES).map(([k, mv]) => [k, matchMovement(mv.tonal, MOVEMENTS)]));
  const byId = Object.fromEntries(MOVEMENTS.map((m) => [m.id, m]));

  const short = buildTonalSets(prescribeLift({ minutes: 20, today: day(0) }), map, byId); // 1 warm-up, deadlift + incline superset, 2 abs
  assert.equal(short.length, 9);
  assert.deepEqual([short[0].warmUp, short[0].weightPercentage, short[0].prescribedReps, short[0].blockStart], [true, 60, 6, true]);
  assert.deepEqual(short.slice(1, 5).map((s) => [s.setGroup, s.round]), [[1, 1], [2, 1], [1, 2], [2, 2]]);
  assert.ok(short.slice(1, 7).every((s) => s.spotter && !s.warmUp && s.weightPercentage === 100 && s.blockNumber === 1 && !s.blockStart));
  assert.equal(short[7].blockStart, true);

  const long = prescribeLift({ minutes: 60, today: day(0), prefs: DEFAULT_PREFS, effort: 'push' });
  const sets = buildTonalSets(long, map, byId);
  assert.equal(sets.filter((s) => s.warmUp).length, 2);
  assert.equal(sets.filter((s) => !s.warmUp).length, allItems(long).reduce((n, i) => n + i.sets, 0));
  const tri = sets.filter((s) => s.movementId === map.triceps.id);
  if (tri.length) assert.deepEqual(tri.map((s) => s.burnout), [false, true]);
  assert.ok(sets.every((s) => Object.values(s).every((v) => v !== null && v !== undefined)));
  // Supersetted isolation shares a block and alternates.
  const pair = long.blocks.find((b) => b.superset);
  const block = sets.filter((s) => pair.items.some((i) => map[i.key].id === s.movementId) && !s.warmUp);
  assert.equal(new Set(block.map((s) => s.blockNumber)).size, 1);
  assert.deepEqual(block.map((s) => s.setGroup), [1, 2, 1, 2]);
});

test('swaps keep explicit choices, respect rest, and never require a bench change inside a pair', () => {
  const input = { minutes: 45, today: '2026-12-27', last: {
    bench: '2026-12-24', csrow: '2026-12-06', splitsquat: '2026-12-24', deadlift: '2026-12-16', rdl: '2026-12-18',
  } };
  const layout = options => allItems(prescribeLift({ ...input, ...options })).map(i => i.key + '-' + i.sets).sort();
  const original = layout({});
  assert.ok(original.includes('glutebridge-3') && original.includes('row-3'));
  const neighbors = layout({ benched: ['row'], swaps: [['row','csrow']] });
  assert.deepEqual(neighbors, original.map(k => k === 'row-3' ? 'csrow-3' : k).sort());
  const short = options => prescribeLift({ minutes: 20, today: day(0), prefs: DEFAULT_PREFS, ...options });
  const bridge = short({ swaps: [['deadlift', 'glutebridge']] });
  const both = short({ swaps: [['deadlift', 'glutebridge'], ['bench', 'incline']] });
  assert.ok(mains(bridge).includes('glutebridge'));
  assert.deepEqual(mains(both).sort(), ['glutebridge', 'incline']);
  const pain = short({ swaps: [['deadlift', 'rdl']], benched: ['deadlift'] });
  assert.ok(mains(pain).includes('rdl'));
  assert.ok(!allItems(pain).some(i => i.key === 'deadlift' || i.alts.some(a => a.key === 'deadlift')));
  for (const session of [bridge, both, pain, short({ benched: ['bench', 'deadlift', 'rdl'] })]) {
    for (const block of session.blocks) {
      assert.equal(block.items.length, block.superset ? 2 : 1);
      assert.ok(new Set(block.items.map(i => i.bench).filter(Boolean)).size <= 1);
    }
    assert.ok(session.est <= 20);
  }
});

test('when every main lift is resting the remaining exercises still form a usable session', () => {
  for (const minutes of MINUTES) for (const keep of [0, 1]) {
    const benched = Object.values(PATTERNS).slice(keep).flatMap(p => p.moves);
    const s = prescribeLift({ minutes, benched, today: day(1) });
    assert.ok(s.title.trim() && !s.why.includes('for  yet'));
    assert.ok(s.est > 0 && s.est <= minutes);
    assert.equal(mains(s).length, keep);
    assert.ok(allItems(s).every(i => !benched.includes(i.key)));
    for (const b of s.blocks) assert.equal(b.items.length, b.superset ? 2 : 1);
  }
});

test('easy day drops one set from every lift, including the short core finish', () => {
  for (const minutes of MINUTES) {
    const plan = effort => allItems(prescribeLift({ minutes, today: day(0), effort }));
    const expected = plan('normal').map(i => [i.id, Math.max(1, i.sets - 1)]);
    assert.deepEqual(plan('easy').map(i => [i.id, i.sets]), expected);
  }
});

test('reaching the rep ceiling with lighter back-off sets does not raise the top load', () => {
  const next = (...weights) => progress({ reps: [8, 12], sets: 3, step: 'upper' },
    [{ date: day(0), sets: weights.map(weight => ({ weight, reps: 12 })) }], day(1));
  assert.equal(next(100, 75, 75).weight, 100);
  assert.equal(next(75, 100, 100).move, 'hold');
  assert.equal(next(100, 100, 100).move, 'up');
});

test('a slower requested replacement still fits a forty-five minute plan', () => {
  const input = { minutes: 45, today: '2026-12-27',
    last: { backsquat: '2026-12-06', frontsquat: '2026-12-10', kickback: '2026-12-18' },
    prefs: { frontraise: 'avoid', latraise: 'avoid' } };
  const before = prescribeLift(input);
  assert.ok(mains(before).includes('gobletsquat'));
  const after = prescribeLift({ ...input, swaps: [['gobletsquat', 'splitsquat']] });
  assert.ok(mains(after).includes('splitsquat'));
  assert.ok(after.est <= input.minutes);
  assert.ok(allItems(after).every(i => i.sets > 0));
  assert.deepEqual(allItems(after).filter(i => i.main).map(i => i.sets), [3, 3, 3, 3]);
  assert.deepEqual(allItems(after).filter(i => i.id.endsWith('-acc')).map(i => i.rest), [30, 30]);
});

test('rounding a back-off never adds weight or promises a drop at the same load', () => {
  const lift = { reps: [6, 10], sets: 3, step: 'lower' };
  for (const weight of [0, 0.5, 1, 4, 5, 10, 200]) {
    const last = { date: day(0), sets: [{ weight, reps: 4 }] };
    for (const result of [progress(lift, [last, last], day(2)), progress(lift, [last], day(30))]) {
      assert.ok(result.weight >= 0 && result.weight <= weight);
      assert.equal(result.move, result.weight < weight ? 'down' : 'hold');
      if (result.move === 'hold') assert.doesNotMatch(result.note, /lighter|drop.*%/i);
    }
  }
});

test('a completed lift never earns a weight beyond the log limit', () => {
  for (const step of ['lower', 'upper', 'small']) {
    for (const weight of [998.5, 999, 999.5, 1000]) {
      const last = { date: day(0), sets: Array.from({ length: 3 }, () => ({ weight, reps: 10 })) };
      const result = progress({ reps: [6, 10], sets: 3, step }, [last], day(2));
      assert.equal(result.weight, 1000);
      assert.equal(result.move, weight === 1000 ? 'hold' : 'up');
      if (weight === 1000) assert.match(result.note, /maximum/);
    }
  }
});
