import { allItems, MOVES, progress } from './program.js';

// Choose a single goal from the same working sets and progression rules as
// the editor. In particular, don't promise a weight increase on a deload.
export function workoutGoal(session) {
  const items = allItems(session);
  if (session.kind === 'AERO') {
    const interval = items.find(i => i.aero);
    return interval ? `Start with ${interval.rounds} rounds of ${interval.name}. Work for ${interval.work}s, then rest for ${interval.rest}s.` : null;
  }
  if (session.equipment === 'bodyweight') return 'Aim for a steady pace and full range of motion. No equipment needed.';
  if (session.effort === 'easy') return 'Fewer working sets today. Finish each set with three reps to spare.';
  const lifts = items.filter(i => i.reps && i.suggest && i.last?.sets.length);
  const name = i => i.customName || i.name;
  for (const i of lifts) {
    const { sets } = i.last;
    const hi = i.reps[1], weight = i.suggest.weight;
    if (i.suggest.move !== 'hold' || sets.length !== i.sets || weight <= 0 ||
        !sets.every(s => s.weight === weight && s.reps >= i.reps[0])) continue;
    if (sets.reduce((sum, s) => sum + Math.max(0, hi - s.reps), 0) === 1) {
      return `${name(i)} · One rep to go. Your last working sets at ${weight} lb were ${sets.map(s => s.reps).join(', ')}. Aim for ${hi} on every set.`;
    }
  }
  const lift = lifts.find(i => i.suggest.move === 'up') || lifts[0];
  if (lift) return `${name(lift)} · ${lift.target}`;
  const first = items.find(i => i.reps);
  return first ? `${name(first)} · Start with ${first.sets} sets of ${first.reps.join('–')} reps to establish your baseline.` : null;
}

// Include the originating request so a lost reply can be confirmed without
// exposing the trainer payload. Movement IDs are retained to
// distinguish similarly named custom moves, never as activity identifiers.
export function receipt(record, autoSync) {
  if (!record || record.dismissed) return null;
  const { key, requestId, title, workout, minutes, sentAt, result } = record;
  return { key, requestId, status:result ? 'completed' : record.reviewId ? 'review' : 'sent', title, workout, minutes, sentAt, autoSync, result };
}

export function matchesSent(record, activity) {
  return sentMatch(record, activity) === 'completed';
}

export function sentMatch(record, { title, at, sets }) {
  if (!record || record.result || record.dismissed || title !== record.title ||
      !Number.isFinite(at) || at < record.sentAt - 30000 || at > record.sentAt + 86400000) return false;
  const ids = new Set(sets.map(s => s.movementId));
  if (!ids.size || [...ids].some(id => !record.moves.some(m => m.id === id))) return false;
  // Tonal can omit zero-rep, timed Aero intervals.
  if (record.moves.every(m => m.timed || ids.has(m.id))) return 'completed';
  // A unique subset suggests a changed session. It cannot confirm the template.
  return record.moves.some(m => !m.timed && ids.has(m.id)) ? 'review' : false;
}

export function completedResult(plan, sessionId, sets, duration, date, historyFor, manual = false) {
  const minutes = duration > 0 ? Math.max(1, Math.round(duration / 60)) : null;
  const summary = { id:sessionId, sets:sets.length, minutes };
  if (plan.effort === 'easy' && plan.kind !== 'AERO') return { ...summary, headline:'Easy day complete',
    detail:'You finished the lighter plan. These sets stay out of your working-weight calculation.',
    next:'Keep your usual working weights for your next regular session.' };
  if (plan.kind === 'AERO') return { ...summary, headline:'Conditioning complete',
    detail:'Your Tonal session is in History. Timed intervals can appear without rep counts.',
    next:'Today will use this conditioning session when choosing your next workout.' };
  let fallback;
  for (const item of plan.moves) {
    const move = MOVES[item.key];
    if (!move?.reps) continue;
    const rows = sets.filter(s => s.movementId === item.id);
    if (!rows.length || rows.some(s => !Number.isFinite(s.weight) || s.weight <= 0 || !s.reps)) continue;
    const last = { date, sets: rows };
    const prior = historyFor(item.key, item.variant, sessionId).filter(s => s.date <= date);
    const step = progress({ ...move, sets:item.sets }, [last, ...prior], date);
    const label = rows[0].name;
    const same = rows.every(s => s.weight === rows[0].weight);
    const detail = same ? `${label} · ${rows[0].weight} lb for ${rows.map(s => s.reps).join(', ')} reps.` :
      `${label} · ${rows.length} sets, up to ${Math.max(...rows.map(s => s.weight))} lb.`;
    const [lo,hi] = move.reps;
    if (step.move === 'up') return { ...summary, headline:'Ready to add weight', detail,
      next:`You hit ${hi} reps on every set. Try ${step.weight} lb for ${lo} reps next time.` };
    fallback ??= { ...summary, headline:'Workout complete', detail, next:step.move === 'down'
      ? `Next time, try ${step.weight} lb after two sessions below ${lo} reps.`
      : step.note };
  }
  return fallback || (manual ? null : { ...summary, headline:'Workout complete', detail:'Your completed sets are in History.',
    next:'Today will use these sets to choose the next exercises.' });
}
