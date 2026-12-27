// The training brain. Deterministic: same history in, same workout out.
//
// How a lift day is chosen:
//   1. Every movement pattern has a "days since last trained" clock, read from your log.
//   2. Patterns trained today or yesterday are resting and go to the back of the line.
//   3. The most overdue patterns get picked, balanced across push / pull / legs.
//   4. Each pattern rotates its exercise variants, so back-to-back sessions never look the same.
// Train once a week and every session comes out full body. Train often and it splits itself.

export const MODES = {
  spotter: 'Spotter',
  eccentric: 'Eccentric',
  chains: 'Chains',
  burnout: 'Burnout on last set',
  dropset: 'Drop set on last set',
};

// The number is working minutes per set (rest is added per session). alt = other names to look for in Tonal's catalog.
// bench = one of three settings, kept to three on purpose so the bench moves as little as possible. setup = how to sit on it.
const M = (name, cost, o = {}) => ({ name, cost, tonal: [name, ...(o.alt || [])], ...o });
export const MOVES = {
  // Main lifts. Spotter is the default: it makes it safe to take a set close to failure.
  // Chains lighten the stretched position, so they stay off everything except the glute bridge,
  // where the hard part really is the lockout.
  standingpress: M('Standing Chest Press', 0.75, { reps:[8,12], mode:'spotter', step:'upper' }),
  incline: M('Incline Chest Press', 0.75, { reps: [8, 12], mode: 'spotter', step: 'upper', bench: 'Incline 45°', alt: ['Incline Bench Press', 'Incline Press'] }),
  bench: M('Bench Press', 0.75, { reps: [6, 10], mode: 'spotter', step: 'upper', bench: 'Flat', alt: ['Barbell Bench Press'] }),
  seatedohp: M('Seated Overhead Press', 0.75, { reps: [6, 10], mode: 'spotter', step: 'upper', bench: 'Upright', alt: ['Seated Shoulder Press', 'Overhead Press'] }),
  ohp: M('Standing Overhead Press', 0.75, { reps: [8, 12], mode: 'spotter', step: 'upper', alt: ['Overhead Press'] }),
  pulldown: M('Neutral Lat Pulldown', 0.75, { reps: [8, 12], mode: 'spotter', step: 'upper', alt: ['Lat Pulldown', 'Seated Lat Pulldown'] }),
  pullover: M('Straight Arm Pulldown', 0.7, { reps: [10, 12], mode: 'eccentric', step: 'small', alt: ['Straight Arm Pullover', 'Lat Pullover'] }),
  csrow: M('Chest Supported Row', 0.75, { reps: [8, 12], mode: 'spotter', step: 'upper', bench: 'Incline 45°', setup: 'Chest on the pad, facing down', alt: ['Incline Row', 'Bench Row', 'Seated Row'] }),
  row: M('Barbell Bent Over Row', 0.75, { reps: [8, 12], mode: 'spotter', step: 'upper', alt: ['Bent Over Row'] }),
  backsquat: M('Barbell Back Squat', 0.75, { reps: [6, 10], mode: 'spotter', step: 'lower', lower: true, alt: ['Back Squat', 'Barbell Squat'] }),
  frontsquat: M('Barbell Front Squat', 0.75, { reps: [6, 10], mode: 'spotter', step: 'lower', lower: true, alt: ['Front Squat'] }),
  gobletsquat: M('Goblet Squat', 0.75, { reps: [8, 12], mode: 'eccentric', step: 'upper', lower: true }),
  splitsquat: M('Bulgarian Split Squat', 1.2, { reps: [8, 12], mode: 'spotter', step: 'upper', lower: true, bench: 'Flat', setup: 'Back foot up on the bench', perSide: true, balance: true, alt: ['Split Squat'] }),
  deadlift: M('Neutral Grip Deadlift', 0.75, { reps: [6, 10], mode: 'spotter', step: 'lower', lower: true, alt: ['Deadlift', 'Barbell Deadlift'] }),
  glutebridge: M('Barbell Glute Bridge', 0.75, { reps: [8, 12], mode: 'chains', step: 'lower', lower: true, bench: 'Flat', setup: 'Shoulders on the bench', alt: ['Glute Bridge', 'Hip Thrust', 'Barbell Hip Thrust'] }),
  rdl: M('Barbell RDL', 0.75, { reps: [8, 12], mode: 'spotter', step: 'lower', lower: true, balance: true, alt: ['RDL', 'Romanian Deadlift'] }),
  // Isolation. Slow negatives, burnouts and drop sets live here, where the recovery cost is small.
  inclinecurl: M('Incline Biceps Curl', 0.6, { reps: [8, 12], mode: 'eccentric', step: 'small', bench: 'Incline 45°', alt: ['Seated Incline Curl', 'Seated Biceps Curl', 'Biceps Curl'] }),
  hammer: M('Hammer Curl', 0.6, { reps: [10, 12], mode: 'dropset', step: 'small', alt: ['Standing Hammer Curl'] }),
  triceps: M('Triceps Extension', 0.6, { reps: [10, 12], mode: 'burnout', step: 'small', alt: ['Overhead Triceps Extension', 'Standing Triceps Extension'] }),
  kickback: M('Triceps Kickback', 0.6, { reps: [10, 12], mode: 'dropset', step: 'small', alt: ['Standing Triceps Kickback'] }),
  rearfly: M('Reverse Fly', 0.6, { reps: [12, 15], mode: 'eccentric', step: 'small', alt: ['Standing Reverse Fly', 'Rear Delt Fly'] }),
  frontraise: M('Front Raise', 0.6, { reps: [12, 15], mode: null, step: 'small', alt: ['Standing Front Raise'] }),
  latraise: M('Lateral Raise', 0.6, { reps: [12, 15], mode: 'dropset', step: 'small', alt: ['Standing Lateral Raise'] }),
  facepull: M('Face Pull', 0.6, { reps: [12, 15], mode: null, step: 'small', alt: ['Standing Face Pull'] }),
  inclinefly: M('Incline Chest Fly', 0.6, { reps: [10, 12], mode: 'eccentric', step: 'small', bench: 'Incline 45°', setup: 'On your back', alt: ['Incline Fly', 'Bench Chest Fly', 'Chest Fly'] }),
  benchfly: M('Bench Chest Fly', 0.6, { reps: [10, 12], mode: 'eccentric', step: 'small', bench: 'Flat', setup: 'On your back', alt: ['Flat Bench Fly', 'Chest Fly'] }),
  pronefly: M('Chest Supported Reverse Fly', 0.6, { reps: [12, 15], mode: 'eccentric', step: 'small', bench: 'Incline 45°', setup: 'Chest on the pad, facing down', alt: ['Incline Reverse Fly', 'Bench Reverse Fly', 'Reverse Fly'] }),
  seatedraise: M('Seated Lateral Raise', 0.6, { reps: [12, 15], mode: 'dropset', step: 'small', bench: 'Upright', alt: ['Lateral Raise'] }),
  // Core and conditioning.
  pallof: M('Pallof Press', 0.9, { reps: [10, 12], mode: null, step: 'small', perSide: true, alt: ['Standing Pallof Press'] }),
  revcrunch: M('Reverse Crunch', 0.5, { reps: [12, 15], mode: null, step: 'small', straps: true, alt: ['Pilates Reverse Crunch', 'Reverse Crunch with Loops'] }),
  aeropull: M('Aero Pull', 0),
  aeromini: M('Aero Mini Pull', 0),
  aerochop: M('Aero Chop', 0),
  aerotwist: M('Aero Twist', 0),
  aerolunge: M('Aero Lunge', 0),
};

// A trainer can report counts and resistance for timed work. Keep the raw
// numbers available without treating them as working sets.
export const INTERVAL_KEYS = new Set(Object.keys(MOVES).filter(key => !MOVES[key].reps));

// Circuits share recovery dates with loaded lifts, but keep their own
// exercise identity for preferences, substitutions and progression.
export const BODY_AREAS = {
  bwSquat: 'Quads', bwPush: 'Chest', bwBridge: 'Hamstrings and glutes', bwDog: 'Core',
  bwRaise: 'Calves', bwAngels: 'Shoulders', bwLunge: 'Quads', bwBug: 'Core', bwStep: 'Hamstrings and glutes',
};

// Main lift patterns. A pattern can never be dropped: preferences only choose between its variants.
export const PATTERNS = {
  hams: { short: 'Hams', label: 'Hamstrings and glutes', family: 'legs', moves: ['deadlift', 'glutebridge', 'rdl'] },
  quads: { short: 'Quads', label: 'Quads', family: 'legs', moves: ['frontsquat', 'backsquat', 'gobletsquat', 'splitsquat'] },
  chest: { short: 'Chest', label: 'Chest', family: 'push', moves: ['incline', 'bench'] },
  lats: { short: 'Lats', label: 'Lats', family: 'pull', moves: ['pulldown', 'pullover'] },
  row: { short: 'Back', label: 'Upper back', family: 'pull', moves: ['csrow', 'row'] },
  shoulders: { short: 'Shoulders', label: 'Shoulders', family: 'push', moves: ['seatedohp', 'ohp'] },
};
const ORDER = Object.keys(PATTERNS); // tie-break order when two patterns are equally overdue
// Isolation work. Fills the accessory slots; never replaces a main lift.
// Avoid extra strap changes for leg curls and extensions.
export const ACCESSORIES = [
  { label: 'Biceps', family: 'pull', moves: ['inclinecurl', 'hammer'] },
  { label: 'Triceps', family: 'push', moves: ['triceps', 'kickback'] },
  { label: 'Side and front delts', family: 'push', moves: ['seatedraise', 'latraise', 'frontraise'] },
  { label: 'Rear delts', family: 'pull', moves: ['pronefly', 'facepull', 'rearfly'] },
  { label: 'Chest isolation', family: 'push', moves: ['inclinefly', 'benchfly'] },
];
export const GROUPS = [...Object.values(PATTERNS), ...ACCESSORIES];
export const groupOf = (key) => key === 'standingpress' ? PATTERNS.chest : GROUPS.find((g) => g.moves.includes(key)) || null;

// These starter preferences are editable in Setup
// and gets updated by swaps. 'favorite' = the go-to. 'avoid' = out of rotation unless nothing else is left.
// Bench-supported moves lead: the bench takes balance out of it, so the muscle is the limit.
export const DEFAULT_PREFS = { incline: 'favorite', csrow: 'favorite', seatedohp: 'favorite', inclinefly: 'favorite', inclinecurl: 'favorite', pronefly: 'favorite', rdl: 'avoid', splitsquat: 'avoid' };
export const ALT_EVERY_DAYS = 21; // how often a non-favorite variant comes around for variety

// How Tonal labels muscles, for workouts that didn't come from this app.
export const TONAL_MUSCLES = { Chest: ['chest'], Shoulders: ['shoulders'], Back: ['lats', 'row'], Quads: ['quads'], Glutes: ['hams'], Hamstrings: ['hams'] };

export const MINUTES = [20, 45, 60];
export const STALE_CAP = 14;
const WARMUP_MIN = 3;
// rest = seconds between sets for main lifts / accessories. Compounds get a full 2:00 so later
// sets don't lose reps. Time is saved by supersetting isolation work instead.
// extraSets = how many of the first main lifts get a 4th set (60 minutes buys volume, not cardio).
const SHAPE = {
  1: { mains: 2, acc: 0, accSets: 0, rest: [90, 45], extraSets: 0 },
  2: { mains: 4, acc: 2, accSets: 2, rest: [120, 45], extraSets: 0 },
  3: { mains: 4, acc: 4, accSets: 2, rest: [120, 45], extraSets: 2 },
};
// Ramp-up before the first lift of the session only. Later lifts are already warm.
const WARMUPS = { 1: [{ pct: 60, reps: 6 }], 2: [{ pct: 50, reps: 8 }, { pct: 75, reps: 3 }], 3: [{ pct: 50, reps: 8 }, { pct: 75, reps: 3 }] };

export const EFFORTS = {
  easy: { label: 'Easy day', how: 'Same weights, one set fewer on everything. Stop 3 reps short of failure. No burnouts, drop sets or slow negatives.' },
  normal: { label: 'Working day', how: 'Working weights. End every set with 1 to 2 good reps left in the tank.' },
  push: { label: 'Push day', how: 'Working weights, 1 to 2 reps left on most sets. On the last set of each upper-body main lift, go for as many clean reps as you can. Squats and deadlifts stay at 1 to 2 in the tank.' },
};

// How hard to go today. History first; Oura readiness only tips it when it is available.
//   recent7 = sessions in the previous 7 days, lastFails = misses on the most recent lift in that window,
//   fastLoss = body weight is dropping faster than 1% a week (muscle is at risk: hold, don't push).
export function decideEffort({ minutes, readiness = null, fatigue = null, rebound = false, recent7 = 0, lastFails = 0, fastLoss = false }) {
  const tired = fatigue || (readiness !== null && readiness < 70 ? `Oura readiness is ${readiness}`
    : recent7 >= 4 ? `${recent7} sessions in the last week`
    : lastFails >= 2 ? `you missed reps on ${lastFails} lifts in your last lifting session` : null);
  const long = tierFor(minutes) === 3;
  const cap = (s) => `${s[0].toUpperCase()}${s.slice(1)}`;
  // A rebound restores time, while the lower effort stays in place.
  if (tired) return long && !rebound ? { effort: 'normal', why: `${cap(tired)}, so no all-out sets today even with the extra time.` } : { effort: 'easy', why: `${cap(tired)}. Keep the weight on the bar, cut the volume.` };
  const wantsPush = long || (readiness !== null && readiness >= 85 && tierFor(minutes) === 2);
  if (wantsPush && fastLoss) return { effort: 'normal', why: 'Weight is dropping fast, so no all-out sets until it steadies.' };
  if (long) return { effort: 'push', why: 'Extra volume for the longer session.' };
  if (wantsPush) return { effort: 'push', why: `Oura readiness is ${readiness}.` };
  return { effort: 'normal', why: tierFor(minutes) === 1 ? 'Short session: fewer sets, same weights.' : 'Standard volume for this session.' };
}

// Order the main lifts.
//   1. Squats, then deadlifts and other hip work, always first. Moving the bench once more is
//      cheaper than squatting with a back already tired from something else.
//   2. Then upper-body lifts that need no bench.
//   3. Then one bench setting at a time, in whichever order moves the bench least.
export function orderMains(mains) {
  const legs = mains.filter((i) => i.family === 'legs').sort((a, b) => (b.squat === true) - (a.squat === true));
  const upper = mains.filter((i) => i.family !== 'legs');
  const start = legs.filter((i) => i.bench).at(-1)?.bench ?? null;
  const settings = [...new Set(upper.filter((i) => i.bench).map((i) => i.bench))].sort((a, b) => (b === start) - (a === start));
  return [...legs, ...upper.filter((i) => !i.bench), ...settings.flatMap((st) => upper.filter((i) => i.bench === st))];
}

// Isolation work comes after every main lift, paired into supersets to save time. Two moves
// are only paired when they don't need two different bench settings. Starts at whatever
// setting the bench is already in.
export function pairAccessories(accs, benchNow) {
  const settings = [...new Set(accs.map((i) => i.bench))].sort((a, b) => (b === benchNow) - (a === benchNow) || (a === null) - (b === null));
  const left = settings.flatMap((st) => accs.filter((i) => i.bench === st));
  const blocks = [];
  while (left.length) {
    const first = left.shift();
    const j = left.findIndex((x) => !x.bench || !first.bench || x.bench === first.bench);
    blocks.push(j === -1 ? { superset: false, items: [first] } : { superset: true, items: [first, left.splice(j, 1)[0]] });
  }
  return blocks;
}

function markBench(items) {
  let current = null, setups = 0;
  for (const it of items) {
    if (!it.bench) continue;
    it.benchChange = it.bench !== current;
    if (it.benchChange) { setups++; current = it.bench; }
  }
  return setups;
}

export const tierFor = (minutes) => (minutes <= 20 ? 1 : minutes <= 45 ? 2 : 3);
export const daysBetween = (from, to) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 864e5);
const latest = (dates) => dates.filter(Boolean).sort().at(-1) || null;

// Where every pattern stands today. last = { moveKey: 'YYYY-MM-DD' }, extra = { pattern: 'YYYY-MM-DD' }.
export function patternStatus(today, last = {}, extra = {}) {
  return ORDER.map((id, rank) => {
    const circuit = Object.keys(BODY_AREAS).filter(key => BODY_AREAS[key] === PATTERNS[id].label);
    const date = latest([...PATTERNS[id].moves, ...circuit].map(key => last[key])
      .concat(extra[id], id === 'chest' && last.standingpress));
    const days = date ? Math.max(0, daysBetween(date, today)) : null;
    return { id, rank, ...PATTERNS[id], days, stale: Math.min(days ?? STALE_CAP, STALE_CAP), rested: days === null || days >= 2 };
  }).sort((a, b) => b.rested - a.rested || b.stale - a.stale || a.rank - b.rank);
}

// Least recently done first; never done wins; list order breaks ties.
const stalest = (keys, last) => [...keys].sort((a, b) => (last[a] || '').localeCompare(last[b] || ''))[0];

// Which variant of a group to do today. Returns null when every variant is resting an injury.
//   - Injured moves are out, full stop.
//   - Avoided moves are out unless nothing else is left (a muscle group can't be dropped).
//   - A favorite is the default. Other variants come around every few weeks so you don't go stale.
export function pickMove(moves, { last = {}, prefs = {}, benched = [], today }) {
  const pool = moves.filter((k) => !benched.includes(k));
  if (!pool.length) return null;
  const liked = pool.filter((k) => prefs[k] !== 'avoid');
  const allowed = liked.length ? liked : pool;
  const favs = allowed.filter((k) => prefs[k] === 'favorite');
  if (!favs.length) return stalest(allowed, last);
  const fav = stalest(favs, last);
  if (!last[fav]) return fav;
  const due = allowed.filter((k) => !favs.includes(k) && (!last[k] || daysBetween(last[k], today) >= ALT_EVERY_DAYS) && (last[k] || '') < last[fav]);
  return due.length ? stalest(due, last) : fav;
}

// Replay today's swaps in the order they were made: [[from, to], ...]. Swapping A to B and
// back again lands on A; doing it a third time lands on B.
// Use the most recent explicit choice in this slot. A pain swap may already
// have taken the original exercise out of the candidate pool.
function swappedMove(key, swaps, benched) {
  const group = groupOf(key);
  const choice = swaps.findLast(([from, to]) => group && groupOf(from) === group && groupOf(to) === group);
  if (!choice || benched.includes(choice[1])) return { key, from: null };
  return { key: choice[1], from: MOVES[choice[0]].name };
}

// Number of successful sets needed before adding weight on an ordinary day.
// Use the prescription that produced the working sets. Choosing a shorter
// or easier session today must not lower the threshold for yesterday's lift.
export function progressionSets(key, minutes, kind = 'LIFT') {
  if (key === 'pallof') return 2;
  if (ACCESSORIES.includes(groupOf(key))) return SHAPE[tierFor(minutes)].accSets || 2;
  if (key === 'revcrunch' && kind === 'LIFT' && minutes === 20) return 2;
  return 3;
}

function liftItem(key, n, sets, extra = {}) {
  const mv = MOVES[key];
  const alts = (groupOf(key)?.moves || []).filter((k) => k !== key).map((k) => ({ key: k, name: MOVES[k].name, bench: MOVES[k].bench === 'Any' ? null : MOVES[k].bench || null }));
  return { id: `${key}-${n}`, key, name: mv.name, alts, sets, reps: mv.reps, lower: !!mv.lower, mode: mv.mode, modeLabel: mv.mode ? MODES[mv.mode] : null, bench: mv.bench || null, setup: mv.setup || null, straps: !!mv.straps, perSide: !!mv.perSide, rest: 45, ...extra };
}
const aeroItem = (key, n, rounds, work, rest, lvl = [6, 8]) => ({ id: `${key}-${n}`, key, name: MOVES[key].name, aero: true, rounds, work, rest, lvl });

function blockMinutes(b) {
  if (b.superset) { const rounds = Math.max(...b.items.map((i) => i.sets)); return rounds * (b.items.reduce((s, i) => s + MOVES[i.key].cost, 0) + b.items[0].rest / 60); }
  return b.items.reduce((s, it) => s + (it.aero ? (it.rounds * (it.work + it.rest)) / 60 : it.sets * (MOVES[it.key].cost + it.rest / 60)), 0);
}

function estimatedMinutes(blocks) {
  // The final lift goes straight to review. The rest timer only runs when
  // another set follows. Timed intervals include their own recovery phase.
  const last = blocks.at(-1)?.items.at(-1);
  const trailingRest = last && !last.aero ? last.rest / 60 : 0;
  return WARMUP_MIN + blocks.reduce((s, b) => s + blockMinutes(b), 0) - trailingRest;
}

function finish(session) {
  const est = estimatedMinutes(session.blocks);
  return { ...session, est: Math.round(est), benchSetups: markBench(allItems(session)) };
}

const ago = (days) => (days === null ? 'not trained yet' : days === 0 ? 'trained today' : days === 1 ? 'trained yesterday' : `${days} days ago`);
const list = (xs) => (xs.length < 3 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

export function prescribeLift({ minutes, today, last = {}, extra = {}, prefs = {}, benched = [], swaps = [], effort = 'normal', noBench = false }) {
  if (noBench) {
    benched = [...benched, ...Object.keys(MOVES).filter(key => MOVES[key].bench)];
  }
  const tier = tierFor(minutes);
  const shape = SHAPE[tier];
  const swapped = key => swappedMove(key, swaps, benched);
  // Rank the same base plan the user saw. Today's injured source is safe to
  // use for ranking only when a valid replacement will fill that slot.
  const rankingExclusions = benched.filter(key => (noBench && MOVES[key]?.bench) ||
    !swaps.some(([from]) => from === key && swapped(key).key !== key));
  const ctx = { last, prefs, benched: rankingExclusions, today };
  // A pattern whose every variant is resting an injury sits out until one is back.
  const status = patternStatus(today, last, extra).map(p => {
    const moves = noBench && p.id === 'chest' ? ['standingpress'] : p.moves;
    return { ...p, moves, move:pickMove(moves,ctx) };
  });
  const open = status.filter((p) => p.move);
  const out = status.filter((p) => !p.move);

  const chosen = [];
  const take = (p) => { if (p && !chosen.includes(p)) chosen.push(p); };
  if (shape.mains === 2) {
    take(open[0]);
    take(open.find((p) => p.family !== open[0]?.family) || open[1]);
  } else {
    // One rested pattern from each family first, so a rare session still covers the whole body.
    for (const fam of ['legs', 'push', 'pull']) take(open.find((p) => p.family === fam && p.rested));
    for (const p of open) if (chosen.length < shape.mains) take(p);
  }
  chosen.sort((a, b) => open.indexOf(a) - open.indexOf(b));

  // Keep it to two bench settings (one when the two lifts are supersetted, so the bench never
  // moves mid-superset). The odd one out is traded for a variant that fits, never an avoided or injured one.
  const usable = (k) => !rankingExclusions.includes(k) && prefs[k] !== 'avoid';
  const benchOf = (k) => MOVES[k].bench || null;
  for (let guard = 0; guard < 4; guard++) {
    const used = [...new Set(chosen.map((p) => benchOf(p.move)).filter(Boolean))];
    if (used.length <= (shape.mains === 2 ? 1 : 2)) break;
    const odd = [...used].sort((a, b) => chosen.filter((p) => benchOf(p.move) === a).length - chosen.filter((p) => benchOf(p.move) === b).length || used.indexOf(b) - used.indexOf(a))[0];
    const keep = used.filter((u) => u !== odd);
    let changed = false;
    for (const p of chosen.filter((x) => benchOf(x.move) === odd)) {
      const fits = p.moves.filter((k) => usable(k) && (!benchOf(k) || keep.includes(benchOf(k))));
      if (fits.length) { p.move = stalest(fits, last); changed = true; }
    }
    if (!changed) break;
  }
  const easy = effort === 'easy';
  const mains = orderMains(chosen.map((p) => {
    const m = swapped(p.move);
    return liftItem(m.key, 'main', 3, { family: p.family, squat: p.id === 'quads', pattern: p.label, due: p.days, swappedFrom: m.from, main: true, rest: shape.rest[0] });
  }));
  // 60 minutes: a 4th set on the most overdue leg lift and the most overdue upper-body lift.
  const fourth = new Set();
  if (shape.extraSets) for (const pick of [chosen.find((p) => p.family === 'legs'), chosen.find((p) => p.family !== 'legs')]) if (pick) fourth.add(pick.label);
  for (const it of mains) {
    it.sets = 3 + (fourth.has(it.pattern) ? 1 : 0);
    // All-out last sets are for upper-body lifts only. Grinding squats and deadlifts to failure is how form breaks.
    it.amrap = effort === 'push' && !it.lower;
  }
  if (mains[0]) mains[0].warmup = WARMUPS[tier];

  // Isolation for a muscle family that did its heavy work yesterday waits a day.
  const sore = new Set(status.filter((p) => p.days !== null && p.days <= 1 && !chosen.includes(p)).map((p) => p.family));
  // Isolation follows the bench: the preferred variant, unless it needs a different setting from
  // the one the bench is already in and another variant doesn't.
  // Choose the original accessories before applying any bench changes.
  // A swap may rearrange blocks but must never replace an adjacent lift.
  const originalOrder = orderMains(chosen.map(p => ({family:p.family, squat:p.id === 'quads', bench:benchOf(p.move)})));
  let originalBench = originalOrder.filter(i => i.bench).at(-1)?.bench ?? null;
  let benchNow = mains.filter(i => i.bench).at(-1)?.bench ?? null;
  const fits = (k) => !benchOf(k) || benchOf(k) === 'Any' || benchOf(k) === originalBench;
  const fitBench = (g, pick) => {
    if (fits(pick) || !originalBench) return pick; // with no bench out yet, the first pick decides the setting
    const ok = g.moves.filter((k) => usable(k) && fits(k));
    return ok.length ? stalest(ok, last) : pick;
  };
  const groupDate = (g) => latest(g.moves.map((k) => last[k])) || '';
  const ranked = ACCESSORIES.map((g) => ({ g, move: pickMove(g.moves, ctx) })).filter((x) => x.move).sort((a, b) => groupDate(a.g).localeCompare(groupDate(b.g)));
  const accs = [...ranked.filter((x) => !sore.has(x.g.family)), ...ranked.filter((x) => sore.has(x.g.family))].slice(0, shape.acc)
    .map(({g, move}) => {
      const original = fitBench(g, move);
      originalBench ||= benchOf(original) === 'Any' ? 'Flat' : benchOf(original);
      const m = swapped(original);
      const it = liftItem(m.key, 'acc', shape.accSets, { family:g.family, swappedFrom:m.from, rest:shape.rest[1] });
      if (it.bench === 'Any') it.bench = benchNow || 'Flat';
      benchNow ||= it.bench;
      return it;
    });
  const abs = liftItem('revcrunch', 'abs', progressionSets('revcrunch', minutes));

  const pair = tier === 1 && mains.length === 2 && new Set(mains.map(i => i.bench).filter(Boolean)).size <= 1;
  const blocks = pair ? [{ superset: true, items: mains }] : mains.map(it => ({ superset: false, items: [it] }));
  blocks.push(...pairAccessories(accs, benchNow), { superset: false, items: [abs] });

  for (const it of allItems({blocks})) {
    it.alts = it.alts.filter(a => !benched.includes(a.key));
    if (easy) {
      it.sets = Math.max(1, it.sets - 1);
      if (['burnout', 'dropset', 'eccentric'].includes(it.mode)) { it.mode = null; it.modeLabel = null; }
    }
  }

  // A split squat and two unpaired accessories can run just past 45 min.
  // Keep all working sets and main rests. Shorten isolation rests only on
  // these plans, where the two accessories cannot share the bench.
  const compact = estimatedMinutes(blocks) > minutes && accs.length > 0;
  if (compact) for (const item of accs) item.rest = 30;

  const families = new Set(chosen.map((p) => p.family));
  const resting = open.filter((p) => !p.rested && !chosen.includes(p));
  const why = [!chosen.length ? 'The main lifts are resting. Start with the exercises still available.' : chosen.every((p) => p.days === null)
    ? `Nothing logged for ${list(chosen.map((p) => p.label.toLowerCase()))} yet, so they go first.`
    : `${list(chosen.map((p) => `${p.label} (${ago(p.days)})`))}: the most overdue right now.`];
  if (resting.length) why.push(`${list(resting.map((p) => p.label))} got hit in the last day, so ${resting.length === 1 ? "it's" : "they're"} resting.`);
  if (out.length) why.push(`${list(out.map((p) => p.label))} ${out.length === 1 ? 'is' : 'are'} sitting out while the injury rests.`);

  if (compact) why.push('Accessory rests are 30 seconds to fit your time while keeping every set.');
  const title = families.size === 3 ? 'Full Body' : chosen.map(p => p.short).join(' + ') || (accs.length ? 'Accessories + Core' : 'Core');
  return finish({ kind: 'LIFT', effort, title, minutes, tier, why: why.join(' '), blocks });
}

export function prescribeAero({ minutes, effort = 'normal' }) {
  const tier = tierFor(minutes);
  const items = [aeroItem('aeropull', 1, 8, 40, 20), aeroItem('aerochop', 2, 4, 30, 30)];
  if (tier >= 2) items.push(aeroItem('aerolunge', 3, 6, 30, 30), aeroItem('aerotwist', 4, 6, 30, 30), aeroItem('aeropull', 5, 6, 60, 30, [5, 7]), liftItem('pallof', 'core', progressionSets('pallof', minutes, 'AERO')));
  if (tier === 3) items.push(aeroItem('aeromini', 6, 8, 20, 10, [7, 9]), aeroItem('aeropull', 7, 5, 60, 30, [5, 7]));
  items.push(liftItem('revcrunch', 'abs', progressionSets('revcrunch', minutes, 'AERO')));
  const easy = effort === 'easy';
  if (easy) for (const it of items) {
    if (it.aero) it.lvl = it.lvl.map(level => Math.max(1, level - 2));
    else it.sets = Math.max(1, it.sets - 1);
  }
  return finish({ kind: 'AERO', effort: easy ? 'easy' : 'normal', title: easy ? 'Easy Aero' : 'Aero HIIT',
    minutes, tier, why: '', blocks: items.map((it) => ({ superset: false, items: [it] })) });
}

// Lift or cardio today? Cardio once the week has three lifts and no Aero yet, or when nearly everything is still recovering.
export function decideKind({ liftsThisWeek, aeroThisWeek, status }) {
  if (liftsThisWeek >= 3 && aeroThisWeek === 0) return { kind: 'AERO', why: 'Three lifts in this week and no cardio yet. Aero day.' };
  if (status.filter((p) => p.rested).length < 2) return { kind: 'AERO', why: 'Nearly everything was lifted in the last day. Aero today, let the muscles recover.' };
  return { kind: 'LIFT', why: null };
}

// How much weight to add when a lift moves up. Small muscles can't absorb the jumps big ones can.
export const STEPS = { lower: 5, upper: 4, small: 2 };
export function stepUp(weight, step = 'upper') {
  if (step === 'small') return weight + (weight < 20 ? 1 : 2);
  if (step === 'upper') return weight + (weight < 60 ? 2 : 4);
  return weight + 5;
}
export const LAYOFF_DAYS = 28;
export const MAX_LOG_WEIGHT = 1000;

// Progressive overload, one lift at a time. history = that lift's past sessions, newest first,
// each { date, sets: [{ weight, reps }] }. Double progression: add reps until every set hits
// the top of the range, then add weight. Missing the bottom of the range is a fail. The rep
// ranges are wide on purpose: in a calorie deficit, reps keep moving when load can't.
export function progress({ reps: [lo, hi], sets, step }, history, today) {
  const [last, prev] = history;
  if (!last) return null;
  const top = (h) => Math.max(...h.sets.map((s) => s.weight));
  const failed = (h) => h.sets.some((s) => s.reps < lo);
  const w = top(last);
  const backOff = (fraction, reason) => {
    const target = Math.min(w, Math.max(1, Math.round(w * (1 - fraction))));
    if (target === w) return { weight: w, move: 'hold', note: `Keep ${w} lb. ${reason} Ease back in.` };
    return { weight: target, move: 'down', note: `${target} lb today. ${reason} Ease back in from ${w} lb.` };
  };
  const gap = daysBetween(last.date, today);
  if (gap > LAYOFF_DAYS) return backOff(0.05, `It’s been ${gap} days since your last working sets.`);
  if (failed(last)) {
    if (prev && failed(prev) && top(prev) <= w) return backOff(0.1, `You fell below ${lo} reps in two working sessions.`);
    return { weight: w, move: 'hold', note: `${w} lb again. One of your last working sets fell below ${lo} reps. Try this weight again.` };
  }
  const required = Math.min(sets, 3);
  if (last.sets.every((s) => s.reps >= hi)) {
    if (last.sets.some((s) => s.weight !== w)) {
      return { weight: w, move: 'hold', note: `You hit ${hi} reps with different weights. Use the same weight for ${required} working sets before increasing it.` };
    }
    if (last.sets.length < required) {
      return { weight: w, move: 'hold', note: `You hit ${hi} reps at ${w} lb. Aim for ${required} working sets at that weight before increasing it.` };
    }
    const up = Math.min(MAX_LOG_WEIGHT, stepUp(w, step));
    if (up === w) return { weight: w, move: 'hold', note: `${w} lb again. You reached the maximum weight the log accepts.` };
    return { weight: up, move: 'up', note: `${up} lb today. You hit ${hi} reps on every working set at ${w} lb.` };
  }
  return { weight: w, move: 'hold', note: `Keep ${w} lb. Build toward ${hi} reps on every set.` };
}

export const allItems = (session) => session.blocks.flatMap((b) => b.items);
