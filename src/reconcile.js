import { MINUTES, MOVES } from './program.js';

// Compare exercise identities once per workout. A manual placeholder has one row
// per exercise, whereas Tonal reports each working set, sometimes interleaved.
const identity = t => JSON.stringify([t.key, t.variant == null ? null : String(t.variant)]);

function sameMoves(planned, performed, aero) {
  if (!planned?.length || planned.some(t => !Object.hasOwn(MOVES, t.key))) return false;
  const expected = new Set(planned.map(identity));
  for (const move of performed) if (!expected.has(move)) return false;
  // The importer skips zero-rep sets, including timed Aero intervals.
  return planned.every(t => performed.has(identity(t)) || (aero && !MOVES[t.key].reps));
}

// Only replace a unique "done" placeholder. Ambiguous imports get a separate row
// so a sync can never silently erase weights, reps or a different workout.
export function matchManual(incoming, candidates) {
  const { date, kind, title, sets } = incoming;
  // The generated title encodes the planned minutes. Elapsed duration can be
  // much shorter or longer, and it cannot identify a renamed or reused plan.
  const plan = /^Lock In (?:(Aero Easy|Aero|Easy) )?(\d{4}) (\d+)$/i.exec(title);
  if (!plan || !/^\d{4}-\d{2}-\d{2}$/.test(date) || plan[2] !== date.slice(5).replace('-', '')) return null;
  const aero = /^Aero/i.test(plan[1]);
  const easy = /Easy$/i.test(plan[1]);
  const minutes = Number(plan[3]);
  if (kind !== (aero ? 'AERO' : 'LIFT') || !MINUTES.includes(minutes)) return null;
  if (!sets?.length || sets.some(t => !Object.hasOwn(MOVES, t.key))) return null;
  const performed = new Set(sets.map(identity));
  const matches = candidates.filter(s =>
    s.source === 'manual' && s.tonal_id == null && s.date === date && s.kind === kind &&
    s.minutes === minutes && (s.effort === 'easy') === easy && sameMoves(s.sets, performed, aero)
  );
  if (matches.length !== 1) return null;
  const [manual] = matches;
  return manual.sets.every(t => t.reps === null && t.weight === null) ? manual : null;
}
