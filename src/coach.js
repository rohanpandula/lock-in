import { BODY_AREAS, groupOf, MOVES, PATTERNS, TONAL_MUSCLES } from './program.js';

// ISO calendar arithmetic on date-only values. Caller chooses the server's local day.
const shift = (date, n) => new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10);
const sum = values => values.reduce((total, n) => total + n, 0);
const inWeek = (day, start, end) => day >= start && day <= end;

// A reconciled workout retains its plan length for progression. Count the
// trainer recording once. Untimed work contributes only to the plan budget.
export function trainingTime(sessions) {
  let plannedMinutes = 0, recordedSeconds = 0;
  for (const session of sessions) {
    if (session.duration_s > 0) recordedSeconds += session.duration_s;
    else if (session.minutes > 0) plannedMinutes += session.minutes;
  }
  return {plannedMinutes, recordedSeconds, minutes: plannedMinutes + Math.round(recordedSeconds / 60)};
}

function groups(set, byId) {
  if (Object.hasOwn(BODY_AREAS, set.key)) return [BODY_AREAS[set.key]];
  if (set.key === 'revcrunch' || set.key === 'pallof') return ['Core'];
  const group = groupOf(set.key);
  if (group) return [group.label === 'Chest isolation' ? 'Chest' : group.label.includes('delts') ? 'Shoulders' : group.label];
  // Imported movements without an app key can still have catalog muscles.
  const muscles = byId.get(set.movement_id) || [];
  return [...new Set(muscles.flatMap(m => (Object.hasOwn(TONAL_MUSCLES,m) ? TONAL_MUSCLES[m] : []).map(id => PATTERNS[id].label)))];
}

function totals(end, sessions, sets, zones, byId) {
  const start = shift(end, -6);
  const inside = date => inWeek(date, start, end);
  const yesterday = shift(end,-1), twoDaysAgo = shift(end,-2);
  const week = sessions.filter(s => inside(s.date));
  const days = Object.entries(zones).filter(([date]) => inside(date));
  const zoneMinutes = [0,1,2,3,4].map(index => sum(days.map(([,row]) => row[index])));
  const muscles = new Set(), weightedDays = new Set(), byMuscle = new Map();
  let volume = 0;
  for (const set of sets) {
    if (!inside(set.date)) continue;
    const weighted = set.weight > 0 && set.reps > 0;
    if (weighted) {
      weightedDays.add(set.date);
      volume += set.weight * set.reps;
    }
    for (const label of groups(set, byId)) {
      muscles.add(label);
      if (!weighted || set.date < twoDaysAgo) continue;
      if (!byMuscle.has(label)) byMuscle.set(label, {});
      const counts = byMuscle.get(label);
      counts[set.date] = (counts[set.date] || 0) + 1;
    }
  }
  const repeated = [...byMuscle].filter(([,d]) => d[yesterday] >= 3 &&
    (d[end] >= 3 || d[twoDaysAgo] >= 3)).map(([label]) => label);
  const aero = week.filter(s => s.kind === 'AERO').length;
  return {
    start, end, sessions: week.length, lifts: week.length - aero, aero,
    ...trainingTime(week),
    volumeLb: Math.round(volume), muscles: [...muscles].sort(), zoneMinutes, daysWithZones: days.length,
    weightedDays: weightedDays.size, repeated,
    hardMinutes: sum(days.filter(([date]) => date >= yesterday).map(([,z]) => z[3] + z[4])),
  };
}

// These are conservative scheduling heuristics, not clinical cutoffs. Volume
// needs two measured days on each side. No inference from a missing week.
function compare(week, previous) {
  const {weightedDays, repeated, hardMinutes, ...stats} = week;
  const reasons = [];
  if (weightedDays >= 2 && previous.weightedDays >= 2 && previous.volumeLb > 0 && week.volumeLb >= 1.3 * previous.volumeLb) {
    reasons.push('Logged lifting volume rose ' + Math.round((week.volumeLb / previous.volumeLb - 1) * 100) + '% over the prior seven days');
  }
  if (hardMinutes >= 25) reasons.push(hardMinutes + ' min in zones 4–5 in the last two days');
  if (repeated.length) reasons.push('Back-to-back lifting days for ' + repeated.join(', ').toLowerCase());
  return { ...stats, weightedDays, previousVolumeLb: previous.volumeLb, reasons };
}

// Use dated Oura nights only. Never include undated states or a replacement
// sensor's earlier history. A single missing measurement is not a zero.
function weekMetric(history, entities, field, start, end, minimum = 1) {
  const data = history?.[field];
  if (!data || data.id !== entities[field]) return null;
  const values = Object.entries(data.nights).filter(([date]) => inWeek(date, start, end)).map(([,v]) => v.value);
  if (values.length < minimum) return null;
  return +(sum(values) / values.length).toFixed(1);
}

// Compare only the same movement variation, mode and rep count. Names come
// from the app's fixed catalog, never user-entered workout titles or notes.
function liftingHighlights(sets, week) {
  const peaks = new Map(), gains = new Map();
  for (const set of sets) {
    if (!MOVES[set.key]?.reps || set.effort === 'easy' || !(set.reps > 0 && set.weight > 0) || set.date > week.end) continue;
    const key = JSON.stringify([set.key, set.variant, set.mode, set.reps]);
    const peak = peaks.get(key) || { key:set.key, custom:set.variant != null, reps:set.reps, prior:0, current:0 };
    const side = set.date >= week.start ? 'current' : 'prior';
    peak[side] = Math.max(peak[side], set.weight);
    peaks.set(key,peak);
  }
  for (const p of peaks.values()) {
    const delta = +(p.current - p.prior).toFixed(1);
    if (p.prior > 0 && delta > (gains.get(p.key)?.delta ?? 0)) gains.set(p.key, { ...p, delta });
  }
  const top = [...gains.values()].sort((a,b) => b.delta - a.delta).slice(0,3).map(p =>
    MOVES[p.key].name + (p.custom ? ' (custom)' : '') + ' · ' + p.current + ' lb for ' + p.reps + ' reps, up ' + p.delta + ' lb at the same reps.');
  return { gains:top, matched:[...peaks.values()].some(p => p.prior > 0 && p.current > 0) };
}

export function trainingInsights({db, kv, date, zones = {}, entities = {}, weekly = true}) {
  const sunday = shift(date, -new Date(date).getUTCDay());
  const first = shift(weekly ? sunday : date, -13);
  const sessions = db.prepare('SELECT date, kind, minutes, duration_s FROM sessions WHERE date BETWEEN ? AND ?').all(first, date);
  const sets = db.prepare(`SELECT s.date, s.effort, t.key, t.movement_id, t.weight, t.reps, t.mode, t.variant
    FROM recorded_sets t JOIN sessions s ON s.id=t.session_id
    WHERE t.mode IS NOT 'aero' AND s.date BETWEEN ? AND ?`).all(first, date);
  const byId = new Map((kv.get('tonal_movements')?.list || []).map(m => [String(m.id),m.muscles]));
  const summarize = end => totals(end, sessions, sets, zones, byId);
  const pair = end => compare(summarize(end), summarize(shift(end,-7)));
  const load = pair(date);
  if (!weekly) return { load };

  const week = sunday === date ? load : pair(sunday);
  const history = kv.get('oura_history');
  const mean = field => weekMetric(history, entities, field, week.start, week.end);
  const readiness = mean('readiness'), sleepHours = mean('ourahours'), hrv = mean('hrv');
  const highlights = [];
  const current = sunday === date;
  const upcoming = current ? 'next week' : 'this week';
  const bodyweight = kv.get('training_profile')?.equipment === 'bodyweight';
  const {gains,matched} = liftingHighlights(sets, week);
  const missed = Object.values(PATTERNS).map(p => p.label).filter(label => !week.muscles.includes(label));
  if (!week.sessions) highlights.push(current ? 'No workouts logged for this week.' : 'No workouts logged last week.');
  else {
    highlights.push(...gains);
    if (!bodyweight && !gains.length && week.lifts) highlights.push(matched
      ? 'No heavier sets recorded at matching reps and mode versus the prior week.'
      : current ? 'No matching sets from last week to compare.' : 'No matching sets from the week before to compare.');
    if (week.muscles.length) highlights.push(missed.length ? 'Main groups absent from the log · ' + missed.join(', ') : 'All six main muscle groups appear in the log.');
    else highlights.push('No muscle groups identified from the logged sets.');
  }
  if (week.previousVolumeLb && week.volumeLb) {
    const diff = week.volumeLb - week.previousVolumeLb;
    highlights.push(diff ? Math.abs(diff).toLocaleString('en-US') + ' lb ' + (diff > 0 ? 'more' : 'less') +
      ' recorded lifting volume than the week before.' : 'Recorded lifting volume matched the week before.');
  }
  if (week.daysWithZones) highlights.push((week.zoneMinutes[3] + week.zoneMinutes[4]) + ' min in zones 4–5 across ' +
    week.daysWithZones + (week.daysWithZones === 1 ? ' shared day.' : ' shared days.'));
  const ours = [readiness != null && 'readiness ' + readiness, sleepHours != null && sleepHours + ' h asleep',
    hrv != null && hrv + ' ms HRV'].filter(Boolean);
  if (ours.length) highlights.push('Oura averages on recorded nights · ' + ours.join(' · '));
  const trend = [];
  for (const [field, name, unit] of [['readiness','readiness',' points'],['ourahours','sleep',' h'],['hrv','HRV',' ms']]) {
    const value = weekMetric(history, entities, field, week.start, week.end, 3);
    const prior = weekMetric(history, entities, field, shift(week.start,-7), shift(week.end,-7), 3);
    if (value == null || prior == null) continue;
    const change = +(value - prior).toFixed(1);
    trend.push(change === 0 ? name + ' unchanged' : name + ' ' + (change > 0 ? '+' : '') + change + unit);
  }
  if (trend.length) highlights.push('Compared with the prior week · ' + trend.join(' · '));
  else if (ours.length) highlights.push('Weekly changes need three dated readings in each week.');
  const next = week.reasons.length >= 2 ? 'Consider an easier ' + (current ? 'first session next week' : 'session this week') + '. Check in with how you feel after warming up.'
    : !week.sessions ? 'Start with a short session and record the sets you complete.'
    : bodyweight ? 'Keep logging reps. Compare the same exercises ' + upcoming + ' at a steady pace.'
    : week.lifts >= 3 && !week.aero ? 'Consider an Aero session next time you feel rested.'
    : !week.volumeLb && week.lifts ? 'Log reps and resistance on your next lift to track changes in volume.'
    : 'Use Today’s rotation to give recently trained muscles a break.';
  const coach = { ...week, sunday: current, readiness, sleepHours, hrv, highlights, next, gains, missed, trend };
  return {load, coach};
}
