// Oura's data_date identifies the night even when HA replays it after a restart.
const fields = ['readiness', 'sleep', 'ourahours', 'hrv'];
// Only the nightly average in milliseconds is comparable. Reject Oura's
// similarly named HRV balance score and unitless HA entities.
export const hrvMs = (value, unit) => /^(ms|milliseconds?)$/i.test(unit || '') && value > 0 && value <= 1000 ? Number(value) : NaN;
export const day = d => [d.getFullYear(), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-');
export const toHours = (value, unit) => value * ({ h:1, hr:1, hours:1, min:1/60, s:1/3600 })[unit];

export function ouraQuery(entities, now) {
  const sensors = Object.fromEntries(fields.filter(f => /^sensor\.[a-z0-9_]+$/.test(entities[f])).map(f => [f,entities[f]]));
  const start = new Date(now - 30 * 864e5).toISOString();
  const ids = Object.values(sensors).join(',');
  const path = ids && '/api/history/period/' + start + '?filter_entity_id=' + ids + '&end_time=' + now.toISOString() + '&skip_initial_state';
  return { sensors, path };
}

// Keep one observation per metric per night, since HA can purge its history
// before a full four-week window has accumulated. Never substitute for today.
export function ouraBaseline(kv, sensors, history, current, now) {
  const today = day(now);
  const since = n => new Date(Date.parse(today) - n * 864e5).toISOString().slice(0,10);
  const first = since(28);
  const previous = kv.get('oura_history', {}) || {};
  const cache = {}, summary = {};
  for (const [field, id] of Object.entries(sensors)) {
    const nights = {};
    function add(date, at, value) {
      if (!/^\d{4}-\d\d-\d\d$/.test(date) || date < first || date > today ||
          !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date) return;
      if (!Number.isFinite(at) || at > now.getTime() + 300000 || !Number.isFinite(value) ||
          value <= 0 || value > (field === 'ourahours' ? 24 : field === 'hrv' ? 1000 : 100)) return;
      if (!nights[date] || at >= nights[date].at) nights[date] = { at, value };
    }
    if (previous[field]?.id === id) {
      for (const [date, item] of Object.entries(previous[field].nights)) add(date, item.at, item.value);
    }
    const normalize = (v, unit) => field === 'ourahours' ? toHours(v, unit) : field === 'hrv' ? hrvMs(v, unit) : Number(v);
    for (const s of history) {
      if (s.entity_id !== id) continue;
      const a = s.attributes || {};
      add(a.data_date, Date.parse(s.last_updated || s.last_changed), normalize(s.state, a.unit_of_measurement));
    }
    const m = current[field];
    if (m) add(m.date, Date.parse(m.at), normalize(m.value, m.unit));
    cache[field] = { id, nights };
    const dates = Object.keys(nights).filter(d => d < today).sort();
    const n = dates.length;
    if (!n) continue;
    const values = dates.map(d => nights[d].value).sort((a,b) => a-b);
    const median = (values[Math.floor((n-1)/2)] + values[Math.floor(n/2)]) / 2;
    summary[field] = { n, median, latest:dates.at(-1), usable:n >= 7 && dates.at(-1) >= since(3) };
    if (field === 'readiness' || field === 'hrv') summary[field].series = dates.map(date => ({date, value:nights[date].value}));
  }
  kv.set('oura_history', cache);
  return summary;
}
