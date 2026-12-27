// A conservative training hint, not an assessment of health or a proprietary score.
// Prefer Oura's night date over HA's update time (e.g. after a restart).
import { day, hrvMs, toHours } from './oura.js';

export function recovery(body, now = new Date(), load = null, preferredMinutes = 45) {
  const excluded = [];
  function read(field, max = 100, asHours = false) {
    const m = body?.[field];
    if (!m) return null;
    const age = now - Date.parse(m.at);
    const current = m.date ? m.date === day(now) : age >= -300000 && age <= 24 * 3600000;
    const value = asHours ? toHours(m.value, m.unit) : field === 'hrv' ? hrvMs(m.value, m.unit) : m.value;
    if (!current || !Number.isFinite(value) || value < 0 || value > max) {
      excluded.push(field);
      return null;
    }
    return value;
  }
  const readiness = read('readiness'), oura = read('sleep'), withings = read('withings');
  const hours = read('ourahours', 24, true);
  const hrv = read('hrv', 1000);
  const phases = ['deep','light','rem'].map(k => read(k, 24, true));
  const total = phases.every(v => v !== null) ? phases.reduce((a,b) => a+b,0) : null;
  const bedHours = total > 0 && total <= 24 ? total : null;
  const wakeups = read('wakeups', 200);
  const primary = readiness !== null || oura !== null || hours > 0;
  const source = primary ? 'oura' : withings !== null || bedHours ? 'withings' : null;
  const usedHours = primary ? hours : bedHours;
  const mismatch = !!(hours && bedHours && Math.abs(hours - bedHours) > 1);
  // Readiness already includes sleep. Treat a poor night as a guardrail,
  // never add two trackers' measurements or stack their penalties.
  const reasons = [];
  if (readiness !== null && readiness < 70) reasons.push('Oura readiness is ' + readiness);
  if (oura !== null && oura < 70) reasons.push('Oura sleep ' + oura);
  if (!primary && withings !== null && withings < 70) reasons.push('Withings sleep ' + withings);
  if (usedHours && usedHours < 6) reasons.push('under 6 hours of sleep');
  const hrvHistory = body?.ouraHistory?.hrv;
  const baseline = primary ? body.ouraHistory || {} : hrvHistory ? {hrv: hrvHistory} : {};
  const delta = (field, value) => value > 0 && baseline[field]?.usable ? value - baseline[field].median : null;
  const readinessChange = delta('readiness', readiness);
  const sleepChange = delta('sleep', oura);
  const hoursChange = delta('ourahours', hours);
  if (readinessChange <= -10) reasons.push('readiness is at least 10 points below your median');
  if (sleepChange <= -10) reasons.push('sleep score is at least 10 points below your median');
  if (hoursChange <= -1) reasons.push('at least an hour less sleep than usual');
  // Treat a sustained HRV dip as supporting evidence only. Restoring yesterday's
  // sensor after a restart must never count as a second low night.
  const yesterday = new Date(Date.parse(day(now)) - 86400000).toISOString().slice(0, 10);
  const priorHrv = hrvHistory?.series?.find(x => x.date === yesterday)?.value;
  const hrvDip = !!(hrvHistory?.usable && body?.hrv?.date === day(now) && hrv > 0 && priorHrv > 0 &&
    Math.max(hrv, priorHrv) <= hrvHistory.median * 0.8);
  const loadSignals = load?.reasons || [];
  const highLoad = loadSignals.length >= 2 || (loadSignals.length === 1 && hrvDip);
  if (highLoad) {
    reasons.push(...loadSignals);
    if (hrvDip) reasons.push('Oura HRV was at least 20% below your median on two nights');
  }
  // A stronger night can restore the time budget, never erase a low readiness flag.
  const rebound = readiness >= 60 && readiness < 70 && readinessChange >= 5 && oura >= 70 &&
    hours >= 7 && hoursChange !== null && hoursChange >= 0 && reasons.length === 1;
  const suggestedMinutes = reasons.length && !rebound ? 20 : preferredMinutes;
  const any = !!source;
  const level = reasons.length ? 'tired' : any ? 'steady' : 'unknown';
  return { level, source, baseline, suggestedMinutes, rebound, readiness, oura, withings, hours, bedHours, wakeups, mismatch, excluded,
    hrv, hrvDip, load, highLoad,
    reason: rebound ? 'Oura readiness is ' + readiness + '. Sleep met your usual duration and readiness rose above your median' : reasons.join(' · ') || (any ? 'No low scores or short sleep flagged.' : 'No current sleep or readiness readings.') };
}
