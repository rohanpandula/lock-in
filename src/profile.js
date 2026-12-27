import { MINUTES } from './program.js';

export const defaults = {goal:'strength', experience:'regular', equipment:'full', minutes:45, completed:false};

export function preferences(input, bad) {
  const {goal,experience,equipment,minutes} = input || {};
  if (!['strength','consistency','conditioning'].includes(goal) ||
    !['new','regular','advanced'].includes(experience) || !['full','noBench','bodyweight'].includes(equipment) ||
    !MINUTES.includes(minutes)) throw bad('Choose a goal, experience level, available equipment and workout length.');
  return {goal,experience,equipment,minutes,completed:true};
}

export function recap(db, today, weekStart, addDays, patterns, profile, nextKind) {
  const workouts = db.prepare('SELECT count(*) AS n FROM sessions').get().n;
  const sets = db.prepare("SELECT count(*) AS n FROM recorded_sets WHERE reps>0 AND mode IS NOT 'aero'").get().n;
  const totalWeeks = 4;
  const first = addDays(weekStart(today),-7*(totalWeeks-1));
  const dates = db.prepare('SELECT DISTINCT date FROM sessions WHERE date BETWEEN ? AND ?').all(first,today);
  const activeWeeks = new Set(dates.map(r=>weekStart(r.date))).size;
  const highlights = [];
  if (workouts) {
    highlights.push('You trained in '+activeWeeks+' of the last four weeks, including this week.');
    const heaviest = db.prepare(`SELECT name,weight,reps FROM recorded_sets WHERE weight>0 AND reps>0 AND mode IS NOT 'aero'
      ORDER BY weight DESC, reps DESC, id DESC LIMIT 1`).get();
    if (heaviest) highlights.push('Heaviest recorded set · '+heaviest.name+' · '+ +heaviest.weight.toFixed(1)+' lb × '+heaviest.reps+'.');
    const most = db.prepare(`SELECT name,count(DISTINCT session_id) AS n FROM recorded_sets WHERE reps>0 AND mode IS NOT 'aero'
      GROUP BY name ORDER BY n DESC, name LIMIT 1`).get();
    if (most?.n > 1) highlights.push(most.name+' shows up most often, in '+most.n+' workouts.');
    if (profile.equipment !== 'bodyweight') {
      const missed = patterns.filter(p=>p.days==null || p.days>=14).map(p=>p.label);
      if (missed.length && missed.length<patterns.length) highlights.push('No matched work in the past 14 days for '+missed.join(', ')+'.');
    }
  }
  const next = nextKind === 'AERO' ? 'Try a conditioning session next.' :
    profile.equipment === 'bodyweight' ? 'Your next circuit needs no equipment.' :
    workouts ? 'Next up · '+patterns.slice(0,2).map(p=>p.label).join(' and ')+'.' :
    'Choose a duration and log your first workout to start your baseline.';
  return {workouts,sets,activeWeeks,totalWeeks,highlights,next};
}

// Compare only against earlier work at the same reps, mode and movement variation.
export function celebration(db, entries) {
  const sets = entries.filter(t => t.reps > 0 && t.mode !== 'aero');
  const best = db.prepare('SELECT MAX(weight) AS top FROM sets WHERE key=? AND reps=? AND mode IS ? AND variant IS ?');
  const records = new Map();
  let volume = 0;
  for (const t of sets) {
    if (!(t.weight>0)) continue;
    volume += t.weight * t.reps;
    const old = best.get(t.key,t.reps,t.mode ?? null,t.variant ?? null).top;
    const id = JSON.stringify([t.key,t.reps,t.mode,t.variant]);
    if (old>0 && t.weight > old && (records.get(id)?.weight ?? 0) < t.weight) records.set(id,t);
  }
  return {sets:sets.length,volume:Math.round(volume),
    records:[...records.values()].slice(0,3).map(t=>t.name+' · '+t.weight+' lb × '+t.reps+' is a new best at this rep count.')};
}
