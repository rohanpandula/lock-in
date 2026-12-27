// Home Assistant reader: Withings body numbers and Oura recovery, via HA's REST API.

import { readFile } from 'node:fs/promises';
import { ouraQuery, ouraBaseline } from './oura.js';
import { readSensors } from './ha-ssh.js';

export const HA_FIELDS = {
  weight: 'Weight',
  bodyfat: 'Body fat',
  muscle: 'Muscle mass',
  readiness: 'Oura readiness',
  sleep: 'Oura sleep score',
  ourahours: 'Oura sleep duration',
  hrv: 'Oura nightly average HRV (ms)',
  withings: 'Withings sleep score',
  wakeups: 'Withings wake-ups',
  deep: 'Withings deep sleep',
  light: 'Withings light sleep',
  rem: 'Withings REM sleep',
};

export function makeHA({ kv, env }) {
  const base = (env.HA_URL || '').replace(/\/+$/, '');
  const snapshot = env.LOCKIN_HA_SNAPSHOT;
  const viaSsh = !!(env.LOCKIN_HA_SSH || snapshot) && !(base && env.HA_TOKEN);
  const viaSnapshot = viaSsh && !!snapshot;
  const configured = () => viaSsh || !!(base && env.HA_TOKEN);
  const allowed = Object.keys(HA_FIELDS).map(f => env['HA_ENTITY_' + f.toUpperCase()]).filter(Boolean);
  let cache = null, pending = null, generation = 0;

  const entities = () => {
    const saved = viaSsh ? {} : kv.get('ha_entities', {});
    const out = {};
    for (const f of Object.keys(HA_FIELDS)) out[f] = saved[f] ?? env[`HA_ENTITY_${f.toUpperCase()}`] ?? '';
    return out;
  };

  async function get(path) {
    const res = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${env.HA_TOKEN}` }, redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`Home Assistant returned ${res.status} for ${path.split('?')[0]}`);
    return res.json();
  }

  const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

  async function read(version) {
    const ents = entities();
    const out = { at: Date.now(), errors: [] };
    const now = new Date(out.at);
    const query = ouraQuery(ents, now);
    let remote = null;
    if (viaSnapshot) {
      let file;
      try { file = JSON.parse(await readFile(snapshot, 'utf8')); } catch {}
      if (!Number.isSafeInteger(file?.at) || file.at > out.at + 60000 ||
          !file.sensors || typeof file.sensors !== 'object' || Array.isArray(file.sensors)) {
        throw new Error('Home Assistant readings unavailable. Check the ha-bridge service on the server.');
      }
      const age = out.at - file.at;
      if (age >= 864e5) throw new Error('Home Assistant readings are over a day old. Check the ha-bridge service on the server.');
      if (age >= 30*60000) out.errors.push('Home Assistant bridge last ran at least 30 minutes ago.');
      // Report the actual collection time, even when the app rereads an older snapshot.
      out.at = file.at;
      remote = file.sensors;
    } else if (viaSsh) remote = await readSensors(env.LOCKIN_HA_SSH, allowed, query.path);
    await Promise.all(Object.entries(ents).map(async ([field, id]) => {
      if (!id) return;
      try {
        const s = remote ? remote[id] : await get(`/api/states/${encodeURIComponent(id)}`);
        if (!s) throw new Error('Sensor unavailable in the preview.');
        const value = num(s.state);
        if (value !== null) out[field] = { value, unit: s.attributes?.unit_of_measurement || '', at: s.last_updated || s.last_changed, date: s.attributes?.data_date || null };
      } catch (e) { out.errors.push(`${HA_FIELDS[field]}: ${e.message}`); }
    }));
    if (query.path) {
      let history = [];
      try {
        const raw = remote ? remote._ouraHistory : await get(query.path);
        if (!Array.isArray(raw)) throw new Error();
        history = raw.flat().filter(s => s?.entity_id);
      } catch { out.errors.push('Oura history unavailable. Using saved nights where possible.'); }
      if (version === generation) out.ouraHistory = ouraBaseline(kv, query.sensors, history, out, now);
    }
    if (!viaSsh && ents.weight && out.weight) {
      try {
        const start = new Date(Date.now() - 30 * 864e5).toISOString();
        const hist = await get(`/api/history/period/${start}?filter_entity_id=${encodeURIComponent(ents.weight)}&end_time=${encodeURIComponent(new Date().toISOString())}&minimal_response&no_attributes`);
        const pts = (hist[0] || []).map((p) => ({ t: Date.parse(p.last_changed), v: num(p.state) })).filter((p) => p.v !== null);
        // Change vs the first reading inside each window. Null when the window has no older reading.
        const since = (days) => {
          const cut = Date.now() - days * 864e5;
          const p = pts.find((x) => x.t >= cut);
          return p && Date.now() - p.t > (days / 2) * 864e5 ? +(out.weight.value - p.v).toFixed(1) : null;
        };
        out.weight.d7 = since(7);
        out.weight.d30 = since(30);
      } catch (e) { out.errors.push(`Weight history: ${e.message}`); }
    }
    return out;
  }

  return {
    configured, entities, viaSsh, viaSnapshot,
    get latestSnapshot() { return cache?.at; },
    setEntities(next) {
      const clean = {};
      for (const [field, label] of Object.entries(HA_FIELDS)) {
        const id = String(next[field] ?? '').trim();
        if (id && !/^[a-z0-9_]+\.[a-z0-9_]+$/.test(id)) {
          throw new TypeError(`Check the ${label} entity ID. Use a name like sensor.readiness or leave it blank.`);
        }
        clean[field] = id;
      }
      kv.set('ha_entities', clean);
      generation++;
      cache = pending = null;
    },
    body: async function body(maxAgeMs = 10 * 60000) {
      if (!configured()) return null;
      if (cache && new Date(cache.at).toDateString() === new Date().toDateString() && Date.now() - cache.at < maxAgeMs) return cache;
      // A slow request using the old sensors must not publish readings, or
      // clear the replacement request when it finishes.
      const version = generation;
      pending ??= read(version)
        .then(result => version === generation ? (cache = result) : body())
        .finally(() => { if (version === generation) pending = null; });
      return pending;
    },
  };
}
