// Only calendar-day totals enter the training database. One owner's devices
// replace a day instead of adding it twice. A retry is a no-op.
const shift = (date, n) => new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10);
const record = x => x && typeof x === 'object' && !Array.isArray(x);
const key = 'health_zones';

export function healthSummaries(kv, today, bad) {
  function read() {
    const stored = kv.get(key) ?? { version: 0, days: {} };
    const end = today(), start = shift(end, -27);
    const days = Object.fromEntries(Object.entries(stored.days).filter(([date]) => date >= start && date <= end));
    return { ...stored, days };
  }
  function save(days) {
    const old = kv.get(key) ?? { version: 0, days: {} };
    if (JSON.stringify(days) !== JSON.stringify(old.days)) kv.set(key, { version: old.version + 1, days });
    return { ok: true };
  }
  function upload(body) {
    if (!record(body) || Object.keys(body).length !== 1 || !Array.isArray(body.days) ||
        !body.days.length || body.days.length > 28) throw bad('Send 1–28 daily zone summaries.');
    const end = today(), start = shift(end, -27), seen = new Set();
    const { days } = read();
    for (const item of body.days) {
      if (!record(item) || Object.keys(item).length !== 2) throw bad('Only a date and five zone totals are accepted.');
      const { date, zoneMinutes } = item;
      if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(date) || date < start || date > end ||
          !Number.isFinite(Date.parse(date)) || shift(date, 0) !== date || seen.has(date))
        throw bad('Each summary needs a unique date in the past 28 calendar days, including today.');
      if (!Array.isArray(zoneMinutes) || zoneMinutes.length !== 5 ||
          !zoneMinutes.every(v => Number.isInteger(v) && v >= 0 && v <= 1440) ||
          zoneMinutes.reduce((a,b) => a + b) > 1440) throw bad('Send whole minutes for zones 1–5, up to one day in total.');
      seen.add(date);
      days[date] = zoneMinutes;
    }
    return save(days);
  }
  return {
    upload,
    clear(body) {
      if (!record(body) || Object.keys(body).length) throw bad('Clear takes an empty object.');
      return save({});
    },
    get version() { return kv.get(key)?.version ?? 0; },
    get days() { return read().days; },
    prune() { save(read().days); },
  };
}
