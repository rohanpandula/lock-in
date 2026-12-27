// Unofficial Tonal client. Tonal has no public API; this talks to the same private endpoints
// the mobile app uses, as documented by community projects. It can break without notice,
// so every call fails soft and the rest of the app keeps working.

const normalizedName = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// A canonical name wins. All declared alternatives have equal priority.
export function matchMovement([name, ...aliases], catalog) {
  if (!name) return null;
  const primary = normalizedName(name);
  const alternatives = new Set(aliases.map(normalizedName));
  const direct = [], fallback = [];
  for (const move of catalog) {
    const candidate = normalizedName(move.name);
    if (candidate === primary) direct.push(move);
    else if (alternatives.has(candidate)) fallback.push(move);
  }
  const hits = direct.length ? direct : fallback;
  if (hits.length !== 1) return null;
  return { id: hits[0].id, name: hits[0].name, exact: !!direct.length };
}

// Turn one of our sessions into the set list Tonal's custom-workout endpoint expects.
// map: { [moveKey]: { id } }. Items without a mapping are skipped.
export function buildTonalSets(session, map, catalogById = {}) {
  const out = [];
  let blockNumber = 0;
  for (const block of session.blocks) {
    const items = block.items.filter((it) => map[it.key]?.id != null);
    if (!items.length) continue;
    blockNumber++;
    const total = (it) => (it.aero ? it.rounds : it.sets);
    const maxRounds = Math.max(...items.map(total));
    let first = true;
    // Ramp-up sets before the first lift, at a fraction of the working weight.
    for (const it of items) for (const w of it.warmup || []) {
      out.push({ movementId: map[it.key].id, blockStart: first, blockNumber, setGroup: items.indexOf(it) + 1, round: 1, repetition: 1, repetitionTotal: 1,
        prescribedReps: w.reps, spotter: false, eccentric: false, chains: false, flex: false, warmUp: true, burnout: false, dropSet: false, weightPercentage: w.pct, description: '' });
      first = false;
    }
    for (let r = 1; r <= maxRounds; r++) {
      items.forEach((it, gi) => {
        if (r > total(it)) return;
        const mv = catalogById[map[it.key].id] || {};
        const last = r === total(it);
        const set = {
          movementId: map[it.key].id, blockStart: first, blockNumber, setGroup: gi + 1,
          round: r, repetition: r, repetitionTotal: total(it),
          spotter: it.mode === 'spotter', eccentric: it.mode === 'eccentric', chains: it.mode === 'chains',
          flex: false, warmUp: false, burnout: it.mode === 'burnout' && last, dropSet: it.mode === 'dropset' && last,
          weightPercentage: 100, description: '',
        };
        if (it.aero || mv.countReps === false) {
          set.prescribedDuration = it.work || 30;
          set.prescribedResistanceLevel = it.lvl ? it.lvl[0] : 5;
        } else {
          set.prescribedReps = it.reps[1] * (mv.isAlternating ? 2 : 1);
        }
        out.push(set);
        first = false;
      });
    }
  }
  return out;
}

export function normalizeCatalog(raw, extra = []) {
  const list = Array.isArray(raw) ? raw : raw?.movements;
  if (!Array.isArray(list)) throw new Error('Tonal returned an unfamiliar movement list.');
  const rows = new Map();
  function add(m, custom) {
    if (!m || !['string', 'number'].includes(typeof m.id) || !String(m.id) || typeof m.name !== 'string' || !m.name.trim()) return;
    const id = String(m.id);
    custom ||= m.isCustom === true || m.custom === true || m.isCustomMovement === true;
    const prev = rows.get(id);
    if (prev && (prev.name !== m.name.trim() || prev.custom !== custom))
      throw new Error('Tonal returned conflicting movement IDs. Refresh your library.');
    rows.set(id, {
      id: m.id, name: m.name.trim(), custom, countReps: m.countReps, isAlternating: m.isAlternating,
      muscles: m.muscleGroups || [], accessory: m.onMachineInfo?.accessory || null,
      supported: !custom || (m.onTonal !== false && m.isOnTonal !== false && m.countReps !== false && !m.isOffTonal),
    });
  }
  for (const m of list) add(m, false);
  for (const source of [raw.customMovements, raw.customMoves, extra]) {
    if (source == null) continue;
    const entries = Array.isArray(source) ? source : source.customMovements ?? source.customMoves ?? source.movements;
    if (!Array.isArray(entries)) throw new Error('Tonal returned an unfamiliar Custom Moves list.');
    for (const m of entries) add(m, true);
  }
  return [...rows.values()];
}

// Date.parse accepts impossible dates such as February 29 in a non-leap
// year. Check the calendar part before applying the trainer's UTC offset.
function validWorkoutTime(value) {
  const day = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2})(?:[Tt ]|$)/.exec(value)?.[1];
  return !!day && Number.isFinite(Date.parse(value)) && Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day;
}

export function makeTonal({ kv, env, retry = true }) {
  const AUTH = env.TONAL_AUTH_BASE || 'https://tonal.auth0.com';
  const API = env.TONAL_API_BASE || 'https://api.tonal.com';
  const CLIENT_ID = env.TONAL_CLIENT_ID || 'ERCyexW-xoVG_Yy3RDe-eV4xsOnRHP6L';
  const delayMs = Number(env.TONAL_DELAY_MS ?? 1000);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const configured = () => !!((env.TONAL_EMAIL && env.TONAL_PASSWORD) || env.TONAL_REFRESH_TOKEN || kv.get('tonal_tokens')?.refresh_token);

  async function grant(body) {
    const res = await fetch(`${AUTH}/oauth/token`, {
      method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: CLIENT_ID, ...body }), signal: AbortSignal.timeout(20000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.id_token) {
      const hint = data.error === 'invalid_grant'
        ? (body.grant_type === 'password' ? 'Wrong email or password, or Tonal declined this login. Check the Tonal app.' : 'Sign in again to renew access.')
        : res.status === 429 ? 'Too many attempts. Try again later.' : 'Tonal did not accept this sign-in method.';
      throw new Error(`Tonal login failed (${res.status}). ${hint}`);
    }
    return data;
  }

  function save(data, prev) {
    let exp = Date.now() + (data.expires_in || 36000) * 1000;
    try { exp = JSON.parse(Buffer.from(data.id_token.split('.')[1], 'base64url').toString()).exp * 1000; } catch {}
    const t = { id_token: data.id_token, refresh_token: data.refresh_token || prev?.refresh_token || null, exp };
    kv.set('tonal_tokens', t);
    return t;
  }

  async function renew(refresh) {
    if (refresh) {
      try { return save(await grant({ grant_type: 'refresh_token', refresh_token: refresh }), { refresh_token: refresh }).id_token; } catch (e) {
        if (!(env.TONAL_EMAIL && env.TONAL_PASSWORD)) throw e;
      }
    }
    if (!(env.TONAL_EMAIL && env.TONAL_PASSWORD)) throw new Error('Tonal is not configured. Set TONAL_EMAIL and TONAL_PASSWORD.');
    return save(await grant({ grant_type: 'password', username: env.TONAL_EMAIL, password: env.TONAL_PASSWORD, scope: 'openid profile email offline_access' })).id_token;
  }

  // Multiple devices may need the same rotating refresh token at once.
  let pendingGrant = null;
  async function token(rejected) {
    if (pendingGrant) return pendingGrant;
    const t = kv.get('tonal_tokens');
    // An earlier 401 can arrive after a different request renewed this token.
    if (t?.id_token && t.id_token !== rejected && t.exp - 5 * 60000 > Date.now()) return t.id_token;
    pendingGrant = renew(t?.refresh_token || env.TONAL_REFRESH_TOKEN)
      .finally(() => { pendingGrant = null; });
    return pendingGrant;
  }

  async function api(path, { method = 'GET', body, page } = {}, rejected = null) {
    const idToken = await token(rejected);
    const headers = { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' };
    if (page) {
      headers['pg-offset'] = String(page.offset);
      headers['pg-limit'] = String(page.limit);
    }
    const res = await fetch(`${API}${path}`, {
      method, redirect: 'error', headers,
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(method === 'GET' ? 15000 : 30000),
    });
    if (res.status === 401 && retry && rejected === null) return api(path, { method, body, page }, idToken);
    if (page && !res.ok) {
      throw Object.assign(new Error(`Tonal history returned ${res.status}.`), { httpStatus: res.status });
    }
    if (!res.ok) throw new Error(`Tonal ${method} returned ${res.status}. Check your connection and try again.`);
    if (page) return { rows: await res.json(), total: res.headers.get('pg-total') };
    return res.status === 204 ? null : res.json();
  }

  async function userId() {
    let id = kv.get('tonal_user_id');
    if (!id) {
      id = (await api('/v6/users/userinfo')).id;
      if (!id) throw new Error('Tonal did not return a user id.');
      kv.set('tonal_user_id', id);
    }
    return id;
  }

  async function movements(maxAgeMs = 24 * 3600e3) {
    const cached = kv.get('tonal_movements');
    if (cached?.version === 2 && maxAgeMs > 0 && Date.now() - cached.at < maxAgeMs) return cached.list;
    const raw = await api('/v6/movements');
    // Some installations may expose personal movements on a separate route.
    // Only call a path explicitly supplied by the server operator.
    let extra = [];
    const path = env.TONAL_CUSTOM_MOVES_PATH;
    if (path) {
      if (!/^\/(?!\/)[^\\#]+$/.test(path)) throw new Error('Tonal Custom Moves requires a relative API path.');
      extra = await api(path.includes('{userId}') ? path.replace('{userId}', encodeURIComponent(await userId())) : path);
    }
    const list = normalizeCatalog(raw, extra);
    kv.set('tonal_movements', { version: 2, at: Date.now(), list });
    return list;
  }

  async function* historyPages(path, limit) {
    let offset = 0;
    const starts = new Set();
    for (;;) {
      const { rows, total } = await api(path, { page: { offset, limit } });
      if (!Array.isArray(rows) || (total != null && !/^\d+$/.test(total)))
        throw new Error('Tonal returned an unfamiliar workout history.');
      if (!rows.length) {
        if (offset < Number(total)) throw new Error('Tonal returned incomplete workout history.');
        return;
      }
      // Stop if the endpoint ignores pagination instead of repeating requests forever.
      const first = rows[0]?.id;
      if (starts.has(first)) throw new Error('Tonal repeated a workout history page.');
      starts.add(first);
      yield rows;
      offset += rows.length;
      if (total == null ? rows.length < limit : offset >= Number(total)) return;
      if (delayMs) await sleep(delayMs);
    }
  }

  // Some accounts have an empty social activity feed even with years of workouts.
  // Summaries include titles, while the paginated workout records include sets.
  async function fetchNew(known, limit = 20, report = () => {}) {
    const uid = await userId();
    const base = `/v6/users/${encodeURIComponent(uid)}`;
    const pending = new Map();
    let summariesAvailable = false;
    // Older feeds omit completion and ownership fields. Honor explicit
    // exclusions on either response and leave unfinished IDs eligible for retry.
    const excluded = row => row?.completed === false || row?.deletedAt || row?.activityType === 'External' ||
      (row?.userId != null && String(row.userId) !== String(uid));
    const ownWorkout = row => row?.completed === true && !excluded(row) && String(row.userId) === String(uid);
    try {
      for await (const rows of historyPages(`${base}/activity-summaries`, 250)) {
        summariesAvailable = true;
        for (const row of rows) {
          if (!ownWorkout(row) || row.id == null || known.has(String(row.id))) continue;
          pending.set(String(row.id), {
            activityId: row.id, activityTime: validWorkoutTime(row.timestamp) ? row.timestamp : row.UTCTimestamp,
            workoutPreview: { workoutTitle: row.name, targetArea: row.targetArea,
              totalDuration: row.duration, totalVolume: row.totalVolume },
          });
        }
      }
    } catch (err) {
      if (summariesAvailable || ![404, 405].includes(err.httpStatus)) throw err;
      const feed = await api(`${base}/activities?limit=${limit}`);
      for (const a of feed) {
        if (a?.workoutPreview && !excluded(a) && a.activityId != null && !known.has(String(a.activityId)))
          pending.set(String(a.activityId), a);
      }
    }

    const total = pending.size;
    report(0,total);
    const out = [];
    function collect(id, detail) {
      const activity = pending.get(id);
      if (!activity) return;
      const suppliedId = detail?.id ?? detail?.activityId;
      if ((!summariesAvailable && suppliedId != null && String(suppliedId) !== id) ||
          (summariesAvailable && (!ownWorkout(detail) || String(detail.id) !== id))) {
        throw new Error('Tonal returned incomplete workout details. Try syncing again later.');
      }
      if (!excluded(detail)) {
        if (!Array.isArray(detail?.workoutSetActivity))
          throw new Error('Tonal returned incomplete workout details. Try syncing again later.');
        const start = [detail.beginTime, activity.workoutPreview.beginTime].find(validWorkoutTime);
        if (!validWorkoutTime(activity.activityTime)) activity.activityTime = start;
        if (!activity.activityTime) throw new Error('Tonal returned an invalid workout date.');
        out.push({ activity, detail, startedAt: Date.parse(start || activity.activityTime) });
      }
      pending.delete(id);
      report(total - pending.size,total);
    }
    // Read the full history in batches for first sync. Later checks normally need
    // just the summary page and a single detail request after a new workout.
    if (summariesAvailable && pending.size > 5) {
      for await (const rows of historyPages(`${base}/workout-activities`, 50)) {
        for (const row of rows) collect(String(row?.id), row);
        if (!pending.size) break;
      }
      if (pending.size > 5) throw new Error('Tonal returned incomplete workout history. Try syncing again later.');
    }
    for (const id of pending.keys()) {
      if (out.length && delayMs) await sleep(delayMs);
      collect(id, await api(`${base}/workout-activities/${encodeURIComponent(id)}`));
    }
    return out.sort((a,b) => Date.parse(b.activity.activityTime) - Date.parse(a.activity.activityTime));
  }

  return {
    configured, movements, userId, fetchNew,
    async strength() {
      const scores = await api(`/v6/users/${await userId()}/strength-scores/current`);
      const pick = (r) => scores.find((s) => (s.strengthBodyRegion || '') === r)?.score ?? null;
      return { overall: pick(''), upper: pick('Upper'), lower: pick('Lower'), core: pick('Core') };
    },
    createWorkout: (title, sets) => api('/v6/user-workouts', { method: 'POST', body: { title, sets } }),
  };
}
