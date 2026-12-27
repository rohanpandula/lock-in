import http from 'node:http';
import https from 'node:https';
import { connectTonal } from './src/connect-tonal.js';
import { defaults, preferences, recap, celebration } from './src/profile.js';
import { bodyweightPlan, bodyMoves } from './src/starters.js';
import { pairing, invite } from './src/pairing.js';
import { workoutGoal, completedResult, sentMatch, receipt } from './src/handoff.js';
import { matchManualImports } from './src/reconcile.js';
import { liveWorkout } from './src/live.js';
import { needsProfileSave } from './public/draft.js';
import { limitText } from './public/text.js';
import { atomic, saveReceipts, validRequestId } from './src/receipts.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb } from './src/db.js';
import { BODY_AREAS, INTERVAL_KEYS, prescribeLift, prescribeAero, decideKind, decideEffort, EFFORTS, MAX_LOG_WEIGHT, progress, progressionSets, patternStatus, allItems, groupOf, MINUTES, MOVES, TONAL_MUSCLES, PATTERNS, ACCESSORIES, DEFAULT_PREFS } from './src/program.js';
import { resolveMoves, importKeys, sameId, eligible, canCustomize } from './src/movements.js';
import { makeTonal, buildTonalSets } from './src/tonal.js';
import { recovery } from './src/recovery.js';
import { trainingInsights, trainingTime } from './src/coach.js';
import { healthSummaries } from './src/health.js';
import { makeHA, HA_FIELDS } from './src/ha.js';

const env = process.env;
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const dir = env.DATA_DIR || path.join(ROOT, 'data');
const main = openDb(dir);
// ---------- dates (server local time; set TZ) ----------
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => ymd(new Date());
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const addDays = (s, n) => { const d = new Date(`${s}T12:00:00`); d.setDate(d.getDate() + n); return ymd(d); };
const dow = (s) => (new Date(`${s}T12:00:00`).getDay() + 6) % 7; // Monday = 0
const weekStart = (s) => addDays(s, -dow(s));
const validDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const bad = (msg) => new HttpError(400, msg);
// ---------- auth (optional single password) ----------
const paired = env.LOCKIN_PAIRING === '1';
const auth = pairing(main);
const PASSWORD = env.APP_PASSWORD || '';
const cookieValue = PASSWORD ? crypto.createHmac('sha256', PASSWORD).update('lockin-session').digest('hex') : '';
const safeEq = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
// API_TOKEN opens the read-only data API (GET /api/v1/...) and nothing else.
const API_TOKEN = env.API_TOKEN || '';
function tokenOk(req, pathname) {
  if (!API_TOKEN || req.method !== 'GET' || !(pathname === '/api/v1' || pathname.startsWith('/api/v1/'))) return false;
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  return !!m && safeEq(crypto.createHash('sha256').update(m[1]).digest('hex'), crypto.createHash('sha256').update(API_TOKEN).digest('hex'));
}
function authed(req) {
  if (paired) return auth.valid(req);
  if (!PASSWORD) return true;
  const m = /(?:^|;\s*)lk=([a-f0-9]+)/.exec(req.headers.cookie || '');
  return !!m && safeEq(m[1], cookieValue);
}


// Scope every in-memory cache, credential and database handle to one log.
// Only the original account inherits the server's sensors and Tonal credentials.
function createLog({db,kv}, env, name, owner) {
const scope = kv.get('scope') || crypto.randomUUID();
kv.set('scope',scope);
const profile = () => kv.get('training_profile',defaults);
const receipts = saveReceipts(db, bad);
let progressState = null;

const tonal = makeTonal({ kv, env });
const ha = makeHA({ kv, env });

const health = healthSummaries(kv, today, bad);
health.prune();
setInterval(health.prune, 3600000).unref();

function insights(date, weekly, includeZones = true) {
  return trainingInsights({db, kv, date, weekly, entities: ha.entities(), zones: paired && includeZones ? health.days : {}});
}

// ---------- what to do today ----------
// When each of our moves, and each pattern, was last trained. Tonal workouts that didn't come
// from this app still count: their movements are mapped to patterns by Tonal's muscle labels.
function trainingClock() {
  const last = {}, extra = {};
  for (const r of db.prepare('SELECT t.key, MAX(s.date) AS d FROM sets t JOIN sessions s ON s.id = t.session_id WHERE t.key IS NOT NULL GROUP BY t.key').all()) last[r.key] = r.d;
  const foreign = db.prepare('SELECT t.name, MAX(s.date) AS d FROM sets t JOIN sessions s ON s.id = t.session_id WHERE t.key IS NULL GROUP BY t.name').all();
  if (foreign.length) {
    const byName = Object.fromEntries((kv.get('tonal_movements')?.list || []).map((m) => [m.name, m.muscles || []]));
    for (const r of foreign) for (const muscle of byName[r.name] || []) for (const pat of TONAL_MUSCLES[muscle] || []) if (!extra[pat] || r.d > extra[pat]) extra[pat] = r.d;
  }
  return { last, extra };
}

// ---------- preferences, injuries, swaps ----------
const REST_DAYS = 14;        // how long a move sits out after a pain swap
const DISLIKE_NUDGE = 3;     // dislike swaps of one move before the app offers to drop it
const PAIN_NUDGE = 2;        // pain swaps of one move before the app offers to drop it
const NUDGE_WINDOW = 90;     // days of swap history that count

function getPrefs() {
  const merged = { ...DEFAULT_PREFS, ...kv.get('prefs', {}) };
  return Object.fromEntries(Object.entries(merged).filter(([k, v]) => MOVES[k] && v !== 'normal'));
}
function setPref(key, pref) { kv.set('prefs', { ...kv.get('prefs', {}), [key]: pref }); }
const benchedMap = (day = today()) => Object.fromEntries(Object.entries(kv.get('benched', {})).filter(([, until]) => until >= day));
const swapsFor = date => db.prepare('SELECT from_key, to_key FROM swaps WHERE date = ? ORDER BY id').all(date).map((r) => [r.from_key, r.to_key]);
const engineContext = date => ({ prefs: getPrefs(), benched: Object.keys(benchedMap(date)), swaps: swapsFor(date) });

// Patterns in the swap log worth asking about. One question per move, only until answered.
function nudges() {
  const prefs = getPrefs();
  const answered = kv.get('nudges_answered', {}); // { "key:reason": swap count when answered }
  const rows = db.prepare('SELECT from_key, to_key, reason, COUNT(*) AS n FROM swaps WHERE date >= ? AND reason IN (\'dislike\', \'pain\') GROUP BY from_key, to_key, reason ORDER BY n DESC').all(addDays(today(), -NUDGE_WINDOW));
  const out = [];
  for (const reason of ['pain', 'dislike']) {
    const byFrom = {};
    for (const r of rows.filter((x) => x.reason === reason)) (byFrom[r.from_key] ||= { n: 0, to: r.to_key }).n += r.n;
    for (const [from, v] of Object.entries(byFrom)) {
      if (!MOVES[from] || !MOVES[v.to] || prefs[from] === 'avoid') continue;
      if (v.n < (reason === 'pain' ? PAIN_NUDGE : DISLIKE_NUDGE) || v.n <= (answered[`${from}:${reason}`] || 0)) continue;
      out.push({ from, to: v.to, reason, count: v.n, text: reason === 'pain'
        ? `${MOVES[from].name} has hurt ${v.n} times recently. Take it out of your rotation for good?`
        : `You've swapped out ${MOVES[from].name} ${v.n} times, usually for ${MOVES[v.to].name}. Make ${MOVES[v.to].name} your go-to and drop ${MOVES[from].name}?` });
    }
  }
  return out;
}

function weekInfo(date) {
  const start = weekStart(date);
  const sessions = db.prepare('SELECT id, date, kind, minutes, duration_s, source, title FROM sessions WHERE date BETWEEN ? AND ? ORDER BY date, id').all(start, addDays(start, 6));
  const aero = sessions.filter((s) => s.kind === 'AERO').length;
  return { start, done: sessions.length, lifts: sessions.length - aero, aero, sessions };
}

function decide(date, week = weekInfo(date)) {
  const { last, extra } = trainingClock();
  const settings = profile();
  if (settings.equipment === 'bodyweight') return {kind:'LIFT',why:'Your plan uses bodyweight exercises.'};
  if (settings.goal === 'conditioning' && week.aero <= week.lifts)
    return {kind:'AERO', why:'Your goal is conditioning. Alternate intervals with lifting.'};
  return decideKind({ liftsThisWeek: week.lifts, aeroThisWeek: week.aero, status: patternStatus(date, last, extra) });
}

// Weekly weight change threshold used by the effort suggestion.
const FAST_LOSS = 0.01;
function weightTrend(body) {
  const w = body?.weight;
  if (!w || w.d7 === null || w.d7 === undefined) return null;
  const pct = -w.d7 / (w.value - w.d7);
  return { pctPerWeek: +(pct * 100).toFixed(1), fast: pct > FAST_LOSS };
}

// What the recent log says about fatigue. Oura readiness and the scale are used when Home Assistant has them.
function recoveryPlan(body, load) {
  const settings = profile();
  return recovery(body, new Date(), load, settings.completed ? settings.minutes : 45);
}

async function loadSignals(includeZones) {
  const date = today();
  const week = [addDays(date, -7), addDays(date, -1)];
  const recent7 = db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE date BETWEEN ? AND ?').get(...week).n;
  let lastFails = 0;
  // The next lift can be an easy day. Completing it clears the short-term
  // signal without changing which working sets determine the next weight.
  const lastLift = db.prepare("SELECT id, effort FROM sessions WHERE kind != 'AERO' AND date BETWEEN ? AND ? ORDER BY date DESC, id DESC LIMIT 1").get(...week);
  if (lastLift && lastLift.effort !== 'easy') {
    const worst = db.prepare('SELECT key, MIN(reps) AS r FROM sets WHERE session_id = ? AND key IS NOT NULL AND reps IS NOT NULL AND weight IS NOT NULL GROUP BY key').all(lastLift.id);
    lastFails = worst.filter((w) => MOVES[w.key]?.reps && w.r < MOVES[w.key].reps[0]).length;
  }
  let body = null;
  try { body = await ha.body(); } catch {}
  const rest = recoveryPlan(body, insights(date, false, includeZones).load);
  return { readiness: rest.readiness, rebound: rest.rebound, suggestedMinutes: rest.suggestedMinutes,
    fatigue: rest.level === 'tired' ? rest.reason : null, recent7, lastFails, fastLoss: !!weightTrend(body)?.fast };
}

// The one place a session is built. Same day + same history = same workout, so the log,
// the Tonal push and the screen always agree.
async function prescribe(minutes, kind, effortOverride, includeZones = true) {
  const date = today();
  const auto = decide(date);
  kind ||= auto.kind;
  const signals = await loadSignals(includeZones);
  minutes ??= signals.suggestedMinutes;
  const {equipment,experience,goal} = profile();
  const gentle = experience === 'new' || goal === 'consistency';
  const gentleWhy = experience === 'new' ? 'Start with fewer sets while you learn the movements.' : 'A shorter routine fits your consistency goal.';
  if (equipment === 'bodyweight') {
    const autoEffort = signals.fatigue || gentle ? 'easy' : 'normal';
    return {...bodyweightPlan(minutes,effortOverride || autoEffort), autoEffort, auto:'LIFT', effortWhy:signals.fatigue || (gentle ? gentleWhy : null)};
  }
  if (kind === 'AERO') {
    const autoEffort = signals.fatigue || gentle ? 'easy' : 'normal';
    const session = prescribeAero({minutes, effort: effortOverride || autoEffort});
    const easy = session.effort === 'easy';
    return { ...session, equipment, why: auto.kind === 'AERO' ? auto.why : 'You chose cardio today.', auto: auto.kind, autoEffort,
      effortLabel: easy ? 'Easy Aero' : null,
      effortWhy: session.effort !== autoEffort ? 'Your choice.' : signals.fatigue || (gentle ? gentleWhy : null),
      effortHow: easy ? 'Keep a comfortable pace. Each interval uses two levels less resistance and each core exercise drops one set.' : null };
  }
  const call = decideEffort({ minutes, ...signals });
  if (gentle) { call.effort='easy'; call.why=signals.fatigue || gentleWhy; }
  const effort = effortOverride || call.effort;
  // A background import can change the rotation while someone is mid-set.
  // Keep the starting history and preferences, but still apply explicit swaps.
  const active = activeContext({kind, minutes, effort});
  const day = active?.day || date;
  const s = prescribeLift({ minutes, today: day, effort, noBench:equipment==='noBench', ...engineContext(day), ...(active || trainingClock()) });
  return { ...s, equipment, why: auto.kind === 'LIFT' ? s.why : `Your call: lifting instead of cardio. ${s.why}`, auto: auto.kind,
    autoEffort: call.effort, effortLabel: EFFORTS[effort].label, effortHow: EFFORTS[effort].how, effortWhy: effort === call.effort ? call.why : 'Your call.' };
}

// ---------- progression ----------
// The last two sessions that have real numbers for this lift, newest first.
// A personal variation starts with its own baseline. Legacy manual sets belong
// to the standard exercise, never to a newly linked Custom Move.
function activeVariation(key, links = moveMap()) {
  const link = links[key];
  return link?.custom ? String(link.id) : null;
}
// Recall includes easy sessions and sets logged without a load. Progression
// compares weighted working sets only. Both stay scoped to the same variation.
function movementHistory(key, id = activeVariation(key), exclude = 0) {
  const rows = db.prepare(`SELECT s.id, s.date, s.kind, s.source, s.title, s.minutes, s.effort, t.weight, t.reps FROM sessions s JOIN sets t ON t.session_id = s.id
    WHERE t.key = ? AND t.variant IS ? AND t.reps IS NOT NULL
    AND s.id != ? ORDER BY s.date DESC, s.id DESC, t.idx`).iterate(key, id, exclude);
  const result = [];
  let latest, latestID;
  for (const row of rows) {
    if (!latest) {
      latestID = row.id;
      latest = { date: row.date, easy: row.effort === 'easy', sets: [] };
    }
    if (row.id === latestID) latest.sets.push({ weight: row.weight, reps: row.reps });
    if (row.weight == null || row.effort === 'easy') continue;
    if (result.at(-1)?.id !== row.id) {
      if (result.length === 2) break;
      // Tonal reports elapsed time. Only a known template states its budget.
      const template = row.source === 'tonal' && /^Lock In (?:Aero )?(?:Easy )?\d{4} (20|45|60)$/i.exec(row.title);
      const minutes = row.source === 'tonal' ? (template ? Number(template[1]) : null) : row.minutes;
      result.push({ id: row.id, date: row.date, minutes, kind: row.kind, sets: [] });
    }
    result.at(-1).sets.push({ weight: row.weight, reps: row.reps });
  }
  const working = result.map(({ date, sets, minutes, kind }) => ({ date, sets, minutes, kind }));
  return { latest, working };
}

function historyFor(key, id, exclude) {
  return movementHistory(key, id, exclude).working;
}

function nextWeight(key, history) {
  const last = history[0], move = MOVES[key];
  if (!last || !move.reps) return null;
  const sets = progressionSets(key, last.minutes, last.kind);
  return progress({ reps: move.reps, sets, step: move.step }, history, today());
}

// Easy-day sets are left out of the history above: they stop well short of failure on purpose,
// so they say nothing about whether the weight should move.
function withHints(session) {
  const links = activeContext(session)?.links || moveMap();
  const easy = session.effort === 'easy';
  for (const it of allItems(session)) {
    if (it.aero) continue;
    const { latest, working: history } = movementHistory(it.key, activeVariation(it.key, links));
    if (latest) it.lastPerformed = latest;
    if (session.equipment === 'bodyweight') continue;
    if (links[it.key]?.custom) {
      it.customName = links[it.key].name;
      it.id += '-' + links[it.key].id;
    }
    const plan = nextWeight(it.key, history);
    if (!plan) {
      it.target = it.key === 'revcrunch' ? 'Slow on the way down. Add resistance once 15 is easy.' : `${latest ? "For your first working set, pick" : "First time. Pick"} a weight you could move for ${it.reps[1] + 2} clean reps.`;
    } else {
      it.last = { date: history[0].date, sets: history[0].sets };
      it.suggest = { weight: plan.weight, move: plan.move };
      it.target = easy ? `${plan.weight} lb, your working weight. Stop 3 reps short.` : it.amrap ? `${plan.note} Last set: as many clean reps as you can.` : plan.note;
    }
    if (it.warmup) it.warmup = it.warmup.map((w) => ({ ...w, weight: plan ? Math.min(plan.weight, Math.max(1, Math.round((plan.weight * w.pct) / 100))) : null }));
  }
  session.goal = workoutGoal(session);
  return session;
}

// ---------- sessions ----------
// Reserve IDs inside the same transaction as the entry. SQLite can reuse the
// largest deleted rowid, which would let a delayed delete erase a later entry.
// Start above the old rowid range, including IDs removed before this upgrade.
function nextEntryId() {
  const previous = kv.get('last_entry_id') ?? Math.max(Date.now(),
    db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM sessions').get().id,
    db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM shots').get().id);
  const id = previous + 1;
  if (!Number.isSafeInteger(id)) throw bad('Cannot assign an entry number. No changes saved.');
  kv.set('last_entry_id', id);
  return id;
}

function insertSession(s, sets) {
  return atomic(db, () => {
    const id = nextEntryId();
    db.prepare(`INSERT INTO sessions (id, date, kind, minutes, source, tonal_id, title, duration_s, volume, notes, effort, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, s.date, s.kind, s.minutes ?? null, s.source, s.tonal_id ?? null, s.title ?? null, s.duration_s ?? null, s.volume ?? null, s.notes ?? null, s.effort ?? null, new Date().toISOString());
    replaceSets(id, sets);
    return id;
  });
}

function replaceSets(sessionId, sets) {
  db.prepare('DELETE FROM sets WHERE session_id = ?').run(sessionId);
  const ins = db.prepare('INSERT INTO sets (session_id, idx, key, name, weight, reps, mode, movement_id, variant) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  sets.forEach((t, i) => ins.run(sessionId, i, t.key ?? null, t.name, t.weight ?? null, t.reps ?? null, t.mode ?? null, t.movementId ?? null, t.variant ?? null));
}

// Both lists are ordered by local calendar day, then by the stable entry ID.
// A date/ID boundary still works when another screen removes the boundary row.
function earlierEntries(table, size, before) {
  const values = [];
  if (before != null) {
    const parts = /^(\d{4}-\d{2}-\d{2})\.([1-9]\d*)$/.exec(before);
    if (!parts || !validDate(parts[1]) || !Number.isSafeInteger(Number(parts[2]))) throw bad('Invalid history position.');
    values.push(parts[1], Number(parts[2]));
  }
  const where = values.length ? 'WHERE (date, id) < (?, ?)' : '';
  const rows = db.prepare(`SELECT * FROM ${table} ${where} ORDER BY date DESC, id DESC LIMIT ?`).all(...values, size + 1);
  const more = rows.length > size;
  if (more) rows.pop();
  const last = rows.at(-1);
  return { rows, next:more ? last.date + '.' + last.id : null };
}

function recentShots() {
  const { rows: shots, next: shotsNext } = earlierEntries('shots', 12);
  const latest = shotsNext && db.prepare('SELECT * FROM shots ORDER BY id DESC LIMIT 1').get();
  const lastAddedShot = latest && !shots.some(s => s.id === latest.id) ? latest : null;
  return { shots, shotsNext, lastAddedShot };
}

function history(before) {
  const { rows, next } = earlierEntries('sessions', 40, before);
  const q = db.prepare('SELECT name, weight, reps, mode, movement_id, variant FROM recorded_sets WHERE session_id = ? ORDER BY idx');
  const sessions = rows.map((s) => {
    const byMove = [];
    for (const t of q.all(s.id)) {
      let g = byMove.at(-1);
      if (!g || g.name !== t.name || g.movementId !== t.movement_id) byMove.push((g = {
        name: t.name, mode: t.mode, movementId: t.movement_id, custom: t.variant != null, sets: [],
      }));
      g.sets.push({ weight: t.weight, reps: t.reps });
    }
    // Earlier manual sessions predate stored totals. Trainer totals remain authoritative.
    if (s.source === 'manual' && s.volume == null) {
      s.volume = Math.round(byMove.reduce((sum, move) => move.mode === 'aero' ? sum :
        sum + move.sets.reduce((n, t) => n + t.weight * t.reps, 0), 0));
    }
    return { ...s, moves: byMove };
  });
  return { sessions, next };
}

// ---------- Tonal ----------
function moveMap() {
  const saved = kv.get('move_map', {});
  const catalog = kv.get('tonal_movements')?.list || [];
  if (catalog.length) {
    for (const [key, move] of Object.entries(resolveMoves(catalog, saved))) {
      if (move?.custom && !saved[key]) saved[key] = {id:move.id, name:move.name, custom:true};
    }
    for (const link of Object.values(saved)) {
      const current = catalog.find(m => sameId(m.id, link.id));
      if (current) link.name = current.name;
    }
  }
  return saved;
}

function applyLinks(catalog, changes, allowed) {
  const saved = moveMap();
  for (const [key, value] of Object.entries(changes)) {
    if (!allowed.includes(key)) throw bad('Choose an exercise from the list.');
    if (value === null) { delete saved[key]; continue; }
    // Older clients send names. Never choose the first of two namesakes.
    const found = catalog.filter(m => typeof value === 'string' ? m.name === value : sameId(m.id, value?.id));
    if (found.length !== 1 || !eligible(key, found[0])) throw bad('Choose one supported Tonal movement. Refresh if it is missing.');
    const { id, name, custom } = found[0];
    saved[key] = { id, name, custom: !!custom };
  }
  const seen = new Set();
  for (const link of Object.values(saved)) {
    if (seen.has(String(link.id))) throw bad('Each Tonal movement can be linked to only one exercise.');
    seen.add(String(link.id));
  }
  return saved;
}

function saveLinks(saved) {
  const update = db.prepare('UPDATE sets SET key = ?, variant = ?, name = ? WHERE movement_id = ? AND key IS NULL');
  db.exec('BEGIN');
  try {
    for (const [key, m] of Object.entries(saved)) update.run(key, m.custom ? String(m.id) : null, m.name, String(m.id));
    kv.set('move_map', saved);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function library(catalog, keys, saved = moveMap()) {
  const map = resolveMoves(catalog, saved, keys);
  return {
    items: keys.map(key => ({ key, name: MOVES[key].name, match: map[key], saved: saved[key] || null, customizable: canCustomize(key) })),
    movements: catalog.filter(m => m.supported !== false).map(({ id, name, custom }) => ({ id, name, custom: !!custom }))
      .sort((a,b) => a.name.localeCompare(b.name)),
  };
}

const OURS = /^Lock In\b/i;
const tonalTitle = (s) => `Lock In ${s.kind === 'AERO' ? 'Aero ' : ''}${s.effort === 'easy' ? 'Easy ' : ''}${today().slice(5).replace('-', '')} ${s.minutes}`;

// One receipt per paired log. Keep late-night sessions visible across midnight
// for a few hours, then let the next day open with a fresh recommendation.
function currentHandoff() {
  const record = kv.get('tonal_handoff');
  return record && (record.day === today() || Date.now() - record.sentAt < 4 * 3600e3) ? record : null;
}
function handoff() {
  const last = kv.get('tonal_status');
  return receipt(currentHandoff(), syncHours > 0 && !/login failed/i.test(last?.error || ''));
}
let sending = null;
async function saveTemplate({title, sets, session, map, saved, body}) {
  if (body.requestId != null && !validRequestId(body.requestId)) throw bad('Invalid save identifier.');
  // Coalesce double-taps, cross-device retries and a lost acknowledgement.
  const signature = crypto.createHash('sha256').update(JSON.stringify([title, sets])).digest('hex');
  if (sending) {
    if (sending.signature === signature) return sending.promise;
    throw bad('Another workout is being saved. Check Today before sending a second plan.');
  }
  const old = currentHandoff();
  if (old?.signature === signature && !old.result) {
    if (old.dismissed) kv.set('tonal_handoff',{...old,dismissed:false});
    return { title, id:old.templateId, skipped:[], handoff:handoff() };
  }
  if (old && !old.dismissed && body.revision != null)
    throw bad('There’s already a workout on Today. Review it before saving another.');
  const sentAt = Date.now(), day = today();
  const moves = allItems(session).map(item => ({
    key:item.key, id:String(map[item.key].id), variant:map[item.key].custom ? String(map[item.key].id) : null,
    timed:!!item.aero || sets.some(s => sameId(s.movementId,map[item.key].id) && s.prescribedDuration), sets:item.sets,
  }));
  const promise = (async () => {
    const res = await tonal.createWorkout(title, sets);
    const templateId = res?.id ?? null;
    if (Object.keys(body.picks || {}).length) saveLinks(saved);
    kv.set('tonal_handoff', { key:crypto.randomUUID(), requestId:body.requestId, day, sentAt, title, signature, moves,
      workout:session.title, minutes:session.minutes, kind:session.kind, effort:session.effort, templateId });
    return { title, id:templateId, skipped:[], handoff:handoff() };
  })();
  sending = { signature, promise };
  try { return await promise; } finally { sending = null; }
}

async function tonalSync() {
  const known = new Set(db.prepare('SELECT tonal_id FROM sessions WHERE tonal_id IS NOT NULL').all().map((r) => r.tonal_id));
  const fresh = await tonal.fetchNew(known,20,(done,total)=>{progressState={phase:'syncing',done,total};});
  const catalog = await tonal.movements();
  const byId = Object.fromEntries(catalog.map((m) => [m.id, m]));
  const saved = moveMap();
  const keyById = importKeys(catalog, saved);

  const sent = currentHandoff();
  const matching = [];
  const batch = fresh.reverse().map(({ activity: a, detail, startedAt }) => {
    const p = a.workoutPreview;
    const title = p.workoutTitle || 'Tonal workout';
    const ours = OURS.test(title);
    const kind = /aero/i.test(`${title} ${p.targetArea || ''}`) ? 'AERO' : ours ? 'LIFT' : 'T';
    const date = ymd(new Date(a.activityTime));
    const sets = (detail?.workoutSetActivity || []).filter((t) => !t.warmUp && t.repCount > 0).map((t) => {
      const id = t.customMovementId ?? t.movementId;
      const key = keyById.get(String(id)) || null;
      const m = byId[id];
      const custom = m?.custom || t.customMovementId != null || (key && saved[key]?.custom && sameId(saved[key].id, id));
      return {
        key, movementId: id == null ? null : String(id), variant: custom ? String(id) : null,
        name: m?.name || t.movementName || saved[key]?.name || 'Unknown movement',
        weight: t.avgWeight ?? t.baseWeight ?? null, reps: t.repCount,
        mode: INTERVAL_KEYS.has(key) ? 'aero' : t.eccentric ? 'eccentric' : t.chains ? 'chains' : t.burnout ? 'burnout' : t.dropSet ? 'dropset' : t.spotter ? 'spotter' : null,
      };
    });
    const meta = { tonal_id: a.activityId, title, duration_s: p.totalDuration ?? detail?.totalDuration ?? null, volume: p.totalVolume ?? detail?.totalVolume ?? null };
    return { date, kind, title, ours, sets, meta, startedAt };
  });
  const byDay = new Map(), replacements = new Map();
  for (const entry of batch) {
    if (!entry.ours) continue;
    if (!byDay.has(entry.date)) byDay.set(entry.date, []);
    byDay.get(entry.date).push(entry);
  }
  const sessions = db.prepare("SELECT * FROM sessions WHERE date = ? AND source IN ('manual','tonal')");
  const rows = db.prepare('SELECT key, variant, weight, reps FROM sets WHERE session_id = ?');
  for (const [date, entries] of byDay) {
    const existing = sessions.all(date);
    if (!existing.some(s => s.source === 'manual' && s.tonal_id == null)) continue;
    for (const s of existing) s.sets = rows.all(s.id);
    for (const [entry, manual] of matchManualImports(entries, existing)) replacements.set(entry, manual);
  }

  let imported = 0;
  for (const entry of batch) {
    const { date, kind, title, ours, sets, meta, startedAt } = entry;
    const manual = replacements.get(entry);
    let id = manual?.id;
    if (manual) {
      db.exec('BEGIN');
      try {
        db.prepare("UPDATE sessions SET source = 'tonal', tonal_id = ?, title = ?, duration_s = ?, volume = ? WHERE id = ?").run(meta.tonal_id, meta.title, meta.duration_s, meta.volume, manual.id);
        replaceSets(manual.id, sets);
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    } else {
      id = insertSession({ date, kind, minutes: meta.duration_s ? Math.round(meta.duration_s / 60) : null, source: 'tonal', effort: ours && /\bEasy\b/i.test(title) ? 'easy' : null, ...meta }, sets);
    }
    const match = sentMatch(sent, {title, at:startedAt, sets});
    if (match) matching.push({id, sets, duration:meta.duration_s, date, match});
    imported++;
  }
  // An unrelated import must never complete a pending plan. In an ambiguous
  // batch the actual activities stay in History without an invented match.
  const complete = matching.filter(m => m.match === 'completed');
  if (complete.length === 1) {
    const {id, sets, duration, date} = complete[0];
    const result = completedResult(sent,id,sets,duration,date,historyFor);
    kv.set('tonal_handoff', {...sent, result});
    const {plan, context, day} = live.read();
    if (!context && day === sent.day && plan && ['kind','minutes','effort'].every(k => plan[k] === sent[k]))
      live.touch(true);
  } else if (matching.length === 1 && !sent.reviewId) {
    kv.set('tonal_handoff', {...sent, reviewId: matching[0].id});
  }
  return imported;
}

let syncing = null;
function syncOnce() {
  if (!syncing) progressState = {phase:'syncing',done:0,total:0};
  syncing ??= tonalSync()
    .then((n) => { kv.set('tonal_status', { at: Date.now(), ok: true, imported: n }); return n; })
    .catch((e) => { kv.set('tonal_status', { at: Date.now(), ok: false, error: e.message }); throw e; })
    .finally(() => { syncing = null; progressState = null; });
  return syncing;
}

// ---------- API ----------
const parseSession = (q) => {
  const kind = q.kind ? String(q.kind).toUpperCase() : null;
  const minutes = Number(q.minutes);
  if (kind && kind !== 'LIFT' && kind !== 'AERO') throw bad('Kind must be LIFT or AERO.');
  if (!MINUTES.includes(minutes)) throw bad(`Minutes must be one of ${MINUTES.join(', ')}.`);
  const effort = q.effort ? String(q.effort) : null;
  if (effort && !EFFORTS[effort]) throw bad('Effort must be easy, normal or push.');
  return { kind, minutes, effort };
};

const live = liveWorkout(kv, today, parseSession, bad,
  () => new HttpError(409, 'Workout changed on another device. Reload before editing.'),
  () => ({ ...trainingClock(), prefs: getPrefs(), links: moveMap() }));

// A separate library refresh or link edit must not change movement identity
// or progression for an existing set. New workouts pick up the new links.
function activeContext(session) {
  const { plan, context, day } = live.read();
  if (context && plan && ['kind','minutes','effort'].every(key => plan[key] === session[key]))
    return { ...context, day };
  return null;
}
// Background updates are visible to idle clients without invalidating edits.
function shotsChanged() {
  kv.set('shots_version', kv.get('shots_version', 0) + 1);
}
function clientLive({ day, revision, plan, draft, notes } = live.read()) {
  const card = handoff();
  const update = [today(), tonal.configured(), kv.get('tonal_status')?.at, ha.latestSnapshot, paired ? health.version : null, card?.key, card?.status, kv.get('shots_version', 0)].join('/');
  return {day, revision, plan, draft, update, notes};
}
function checkFinishedSets(current, sets) {
  // Several interval blocks can use the same movement. Consume a submitted
  // entry for each checked row, even if the current rotation has changed.
  const remaining = new Map();
  for (const { key } of sets) remaining.set(key, (remaining.get(key) || 0) + 1);
  for (const [id, rows] of Object.entries(current.draft)) {
    const count = [rows].flat().filter(row => row.done).length;
    if (!count) continue;
    const key = id.split('-')[0];
    const left = (remaining.get(key) || 0) - count;
    if (left < 0) throw bad('A checked set is missing. Review the workout before logging.');
    remaining.set(key, left);
  }
}

function profileInfo() {
  const settings = profile(), date = today(), {last,extra} = trainingClock();
  const summary = recap(db,date,weekStart,addDays,patternStatus(date,last,extra),settings,decide(date).kind);
  const status = kv.get('tonal_status');
  return {name,owner,profile:settings,recap:summary,progress:progressState ||
    {phase:status ? (status.ok?'ready':'failed') : 'idle',done:status?.imported||0,total:status?.imported||0}};
}
let signingIn=false, lastAttempt=0;
const routes = {
  'GET /api/profile': async () => profileInfo(),
  'POST /api/profile': async ({body}) => {
    const settings = preferences(body,bad);
    if (live.read().context) throw new HttpError(409,'Finish your active workout before changing your plan.');
    if (!needsProfileSave(profile(), body.previous, settings)) return profileInfo();
    kv.set('training_profile',settings);
    live.touch(true);
    return profileInfo();
  },
  'POST /api/tonal/connect': async ({body}) => {
    if (syncing || signingIn || Date.now()-lastAttempt < 5000) throw new HttpError(429,'Wait a moment and try again.');
    if (typeof body.email !== 'string' || !body.email.trim() || typeof body.password !== 'string' ||
        !body.password || body.email.length>320 || body.password.length>1024) throw bad('Enter your Tonal email and password.');
    signingIn = true;
    lastAttempt = Date.now();
    try {
      const count = await connectTonal({db,kv},body.email,body.password);
      syncOnce().catch(()=>{});
      return {count};
    } catch(e) {
      throw bad(/^(Tonal |Could not verify|This database)/.test(e.message) ? e.message : 'Could not connect to Tonal. Check your app login.');
    } finally { signingIn=false; }
  },
  'GET /api/live': async () => clientLive(),
  'GET /api/receipt': async ({query}) => receipts.read(query.kind, query.requestId),
  'POST /api/live': async ({body}) => clientLive(live.write(body)),
  'POST /api/health/summary': async ({body}) => health.upload(body),
  'POST /api/health/clear': async ({body}) => health.clear(body),
  'GET /api/state': async () => {
    const date = today();
    let body = null, bodyError = null;
    try { body = await ha.body(); } catch (e) { bodyError = e.message; }
    const week = weekInfo(date);
    const { last, extra } = trainingClock();
    const {load, coach} = insights(date, true);
    const rest = recoveryPlan(body, load);
    const readiness = rest.readiness;
    return {
      paired, scope, live:clientLive(), today: date, timeZone, week, doneToday: week.sessions.some((s) => s.date === date),
      // Time is the one thing the app can't know. It suggests; you confirm.
      next: { kind: decide(date, week).kind, minutes: rest.suggestedMinutes, readiness: readiness ?? null },
      recovery: rest, coach, weightTrend: weightTrend(body),
      patterns: patternStatus(date, last, extra).map((p) => ({ label: p.label, short: p.short, days: p.days, rested: p.rested })),
      minutes: MINUTES,
      nudges: nudges(), benched: Object.entries(benchedMap()).map(([key, until]) => ({ key, name: MOVES[key]?.name || key, until })),
      groups: [...Object.values(PATTERNS).map((g) => ({ ...g, main: true })), ...ACCESSORIES].map((g) => ({ label: g.label, main: !!g.main, moves: g.moves.map((key) => ({ key, name: MOVES[key].name, pref: getPrefs()[key] || 'normal' })) })),
      body, bodyError, ...recentShots(),
      tonal: { configured: tonal.configured(), status: kv.get('tonal_status'), handoff:handoff() },
      ha: { configured: ha.configured(), viaSsh: ha.viaSsh, viaSnapshot: ha.viaSnapshot, entities: ha.entities(), fields: HA_FIELDS },
    };
  },
  'GET /api/session': async ({ query }) => { const { kind, minutes, effort } = parseSession(query); return withHints(await prescribe(minutes, kind, effort)); },
  'POST /api/log': async ({ body }) => {
    const { kind, minutes, effort } = parseSession(body);
    const session = await prescribe(minutes, kind, effort);
    return receipts.save('workout', body, () => {
      const current = paired || body.revision != null ? live.check(body) : null;
      if (!Array.isArray(body.sets)) throw bad('Review the sets before saving.');
      const sets = body.sets.map(t => {
        if (!t || typeof t.key !== 'string' ||
            (t.mode != null && typeof t.mode !== 'string') ||
            (t.weight != null && !['number','string'].includes(typeof t.weight)) ||
            !['number','string'].includes(typeof t.reps)) throw bad('Review the movement, weight, and reps for each set.');
        const name = Object.hasOwn(MOVES, t.key) ? MOVES[t.key].name :
          session.equipment === 'bodyweight' && Object.hasOwn(bodyMoves, t.key) ? bodyMoves[t.key] : null;
        if (!name) throw bad('Unknown movement.');
        const weight = t.weight == null || t.weight === '' ? null : Number(t.weight);
        const reps = Number(t.reps);
        if ((weight !== null && !(weight >= 0 && weight <= MAX_LOG_WEIGHT)) || !(Number.isInteger(reps) && reps > 0 && reps <= 500)) {
          throw bad(`Bad set for ${name}.`);
        }
        return { key:t.key, name, weight, reps, mode:INTERVAL_KEYS.has(t.key) ? 'aero' : t.mode || null };
      });
      if (current) checkFinishedSets(current, sets);
      // A uniquely matching Tonal activity may fill in a manual placeholder.
      if (!sets.length) for (const it of allItems(session)) sets.push({ key: it.key, name: it.name, weight: null, reps: null, mode: it.aero ? 'aero' : it.mode });
      const active = activeContext(session);
      const links = active?.links || moveMap();
      const date = active?.day || today();
      for (const set of sets) {
        const link = links[set.key];
        if (link?.custom) {
          set.name = link.name;
          set.movementId = set.variant = String(link.id);
        }
      }
      const outcome = celebration(db,sets);
      const id = insertSession({ date, kind: session.kind, minutes, source: 'manual', effort: session.effort, title: `${session.title} · ${minutes} min${session.effort === 'easy' ? ' · easy' : ''}`, volume: outcome.volume, notes: limitText(String(body.notes ?? current?.notes ?? ''), 2000) || null }, sets);
      live.touch(true);
      let next = decide(today()).kind === 'AERO' ? 'Your next plan starts with conditioning.' :
        session.equipment === 'bodyweight' ? 'Your next bodyweight circuit is ready in Today.' : 'See your next lift in Today. Your completed sets inform the rotation.';
      if (session.kind === 'LIFT' && session.equipment !== 'bodyweight' && sets.some(s => s.reps && s.weight > 0)) {
        const moves = allItems(session).map(({key, sets}) => ({key, sets, id:key, variant:activeVariation(key, links)}));
        const result = completedResult({moves, effort:session.effort},id,
          sets.map(s => ({...s, movementId:s.key})),null,today(),historyFor,true);
        if (result) next = [result.detail, result.next].join(' ');
      }
      return { recordId:id, result:{ id, celebration:{...outcome,next} } };
    });
  },
  // Swap one of today's exercises for another in the same group, and say why.
  //   today   = no lasting effect
  //   dislike = counted; after a few the app offers to change your rotation
  //   pain    = the move rests for two weeks
  'POST /api/swap': async ({ body }) => {
    const { from, to, reason } = body;
    if (!MOVES[from] || !MOVES[to] || from === to || !groupOf(from) || groupOf(from) !== groupOf(to)) throw bad('Swaps stay within the same muscle group.');
    if (!['today', 'dislike', 'pain'].includes(reason)) throw bad('Unknown reason.');
    if (benchedMap()[to]) throw bad(`${MOVES[to].name} is resting an injury.`);
    return atomic(db, () => {
      const workout = live.replace(from, body);
      db.prepare('INSERT INTO swaps (date, from_key, to_key, reason) VALUES (?, ?, ?, ?)').run(workout.day, from, to, reason);
      // "Through" dates are inclusive, counting the day of the swap as day one.
      const restUntil = reason === 'pain' ? addDays(today(), REST_DAYS - 1) : null;
      if (restUntil) kv.set('benched', { ...benchedMap(), [from]: restUntil });
      return { ok: true, restUntil };
    });
  },
  'POST /api/nudge': async ({ body }) => {
    const n = nudges().find((x) => x.from === body.from && x.reason === body.reason);
    if (!n) throw bad('Nothing to answer.');
    kv.set('nudges_answered', { ...kv.get('nudges_answered', {}), [`${n.from}:${n.reason}`]: n.count });
    if (body.accept) { setPref(n.from, 'avoid'); if (n.reason === 'dislike') setPref(n.to, 'favorite'); }
    return { ok: true };
  },
  'POST /api/prefs': async ({ body }) => {
    if (!groupOf(body.key) || !['favorite', 'normal', 'avoid'].includes(body.pref)) throw bad('Unknown move or preference.');
    setPref(body.key, body.pref);
    return { ok: true };
  },
  'POST /api/benched/clear': async ({ body }) => { const b = benchedMap(); delete b[body.key]; kv.set('benched', b); return { ok: true }; },
  'GET /api/history': async ({query}) => history(query.before),
  'GET /api/shots': async ({query}) => {
    const { rows: shots, next } = earlierEntries('shots', 12, query.before);
    return { shots, next };
  },
  'POST /api/sessions/delete': async ({ body }) => atomic(db, () => {
    const id = Number(body.id);
    db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    receipts.forget('workout', id);
    const card = kv.get('tonal_handoff');
    if (card?.result?.id === id) kv.set('tonal_handoff', null);
    else if (card?.reviewId === id) kv.set('tonal_handoff', {...card, reviewId: null});
    return {ok:true};
  }),
  'POST /api/shots': async ({ body }) => receipts.save('shot', body, () => {
    const date = body.date ?? today();
    const kind = limitText(String(body.kind || '').trim(), 40);
    if (!kind || !validDate(date) || date > today()) throw bad('Choose a type and a valid date on or before today.');
    const id = nextEntryId();
    db.prepare('INSERT INTO shots (id, date, kind, dose, note) VALUES (?, ?, ?, ?, ?)').run(
      id, date, kind, limitText(String(body.dose || ''), 60), limitText(String(body.note || ''), 300));
    shotsChanged();
    return { recordId:id, result:{ok:true} };
  }),
  'POST /api/shots/delete': async ({body}) => atomic(db, () => {
    const id = Number(body.id);
    if (db.prepare('DELETE FROM shots WHERE id = ?').run(id).changes) shotsChanged();
    receipts.forget('shot', id);
    return {ok:true};
  }),
  'POST /api/settings/ha': async ({ body }) => {
    if (ha.viaSsh) throw bad('Configure preview sensor IDs in the launcher.');
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('Check the sensor settings.');
    try { ha.setEntities(body); }
    catch (error) { if (error instanceof TypeError) throw bad(error.message); throw error; }
    return { ok: true };
  },
  'POST /api/ha/refresh': async () => { await ha.body(0); return { ok: true }; },
  'POST /api/tonal/sync': async () => ({ imported: await syncOnce() }),
  'POST /api/tonal/dismiss': async ({body}) => {
    const record = currentHandoff();
    if (!record || record.key !== body.key) throw bad('Today changed. Reload to see the latest workout.');
    kv.set('tonal_handoff', {...record, dismissed:true});
    return {ok:true};
  },
  'GET /api/tonal/check': async () => {
    if (!tonal.configured()) throw bad('Configure Tonal before checking the connection.');
    const list = await tonal.movements(0);
    return { count: list.length, custom: list.filter(m => m.custom && m.supported).length };
  },
  'GET /api/tonal/strength': async () => tonal.strength(),
  'GET /api/tonal/library': async ({ query }) => {
    const catalog = tonal.configured() ? await tonal.movements(query.refresh === '1' ? 0 : undefined) : [];
    return library(catalog, Object.keys(MOVES).filter(canCustomize));
  },
  'POST /api/tonal/library': async ({ body }) => {
    const catalog = tonal.configured() ? await tonal.movements() : [];
    const keys = Object.keys(MOVES).filter(canCustomize);
    const saved = applyLinks(catalog, body.links || {}, keys);
    saveLinks(saved);
    return library(catalog, keys, saved);
  },
  'GET /api/tonal/preview': async ({ query }) => {
    const { kind, minutes, effort } = parseSession(query);
    const session = await prescribe(minutes, kind, effort);
    if (session.equipment === 'bodyweight') throw bad('Bodyweight plans are logged here without a Tonal export.');
    const catalog = await tonal.movements(0);
    const keys = [...new Set(allItems(session).map(i => i.key))];
    return { title: tonalTitle(session), ...library(catalog, keys), catalog: catalog.map(m => m.name).sort() };
  },
  'POST /api/tonal/push': async ({ body }) => {
    const { kind, minutes, effort } = parseSession(body);
    const session = await prescribe(minutes, kind, effort);
    if (session.equipment === 'bodyweight') throw bad('Bodyweight plans are logged here without a Tonal export.');
    const catalog = await tonal.movements(0);
    const keys = [...new Set(allItems(session).map(i => i.key))];
    const saved = applyLinks(catalog, body.picks || {}, keys);
    const map = resolveMoves(catalog, saved, keys);
    for (const key of keys) {
      if (!map[key]?.exact) throw bad(`Add ${MOVES[key].name} in Tonal Custom Moves or swap it on Today.`);
      if (body.reviewed && !sameId(body.reviewed[key], map[key].id)) throw bad('The plan changed. Review the workout again.');
    }
    if (new Set(keys.map(k => String(map[k].id))).size !== keys.length) throw bad('Choose a different movement for each exercise.');
    const sets = buildTonalSets(session, map, Object.fromEntries(catalog.map(m => [m.id, m])));
    if (!sets.length) throw bad('No movements to send.');
    const title = tonalTitle(session);
    const state = live.read();
    const versioned = body.revision != null || body.day != null;
    if (state.context || (versioned && (body.day !== state.day || body.revision !== state.revision)))
      throw bad('Your workout changed. Review Today again before sending.');
    return saveTemplate({title, sets, session, map, saved, body});
  },
};

// ---------- data API (read-only, /api/v1) ----------
// Everything the app knows, as JSON. Auth: "Authorization: Bearer <API_TOKEN>", or the app's
// own login cookie. Nothing here writes, and secrets (Tonal tokens, passwords) are never returned.
const dateRange = (q) => {
  const from = q.from ?? '0000-01-01', to = q.to ?? '9999-12-31';
  if (!validDate(from) || !validDate(to)) throw bad('Use real calendar dates in YYYY-MM-DD format.');
  if (from > to) throw bad('The start date must be on or before the end date.');
  return [from, to];
};
const limitOf = (q, def, max) => { const n = q.limit === undefined ? def : Number(q.limit); if (!Number.isInteger(n) || n < 1) throw bad('limit must be a positive whole number.'); return Math.min(n, max); };
const groupLabel = (key) => Object.hasOwn(BODY_AREAS, key) ? BODY_AREAS[key] : groupOf(key)?.label ?? null;

function apiSessions(q, limit = limitOf(q, 100, 5000)) {
  const [from, to] = dateRange(q);
  const rows = db.prepare('SELECT id, date, kind, effort, minutes, source, title, duration_s, volume, notes, tonal_id, created_at FROM sessions WHERE date BETWEEN ? AND ? ORDER BY date DESC, id DESC LIMIT ?').all(from, to, limit);
  const sets = db.prepare('SELECT idx, key, name, weight, reps, mode FROM recorded_sets WHERE session_id = ? ORDER BY idx');
  return rows.map((r) => ({ ...r, sets: sets.all(r.id).map((t) => ({ set: t.idx + 1, move: t.key, name: t.name, group: t.key ? groupLabel(t.key) : null, weight_lb: t.weight, reps: t.reps, mode: t.mode })) }));
}

function apiSets(q) {
  const [from, to] = dateRange(q);
  if (q.move && !MOVES[q.move] && !bodyMoves[q.move]) throw bad(`Unknown move: ${q.move}`);
  return db.prepare(`SELECT s.date, s.id AS session_id, s.kind, s.effort, s.source, t.idx + 1 AS "set", t.key AS move, t.name, t.weight AS weight_lb, t.reps, t.mode
    FROM recorded_sets t JOIN sessions s ON s.id = t.session_id WHERE s.date BETWEEN ? AND ? AND (? IS NULL OR t.key = ?) ORDER BY s.date DESC, s.id DESC, t.idx LIMIT ?`)
    .all(from, to, q.move ?? null, q.move ?? null, limitOf(q, 1000, 50000));
}

// One row per exercise the app knows: your preference, where it stands, and what it would prescribe next.
function apiLifts() {
  const prefs = getPrefs(), benched = benchedMap(), { last } = trainingClock();
  const best = Object.fromEntries(db.prepare('SELECT key, variant, MAX(weight) AS w, COUNT(DISTINCT session_id) AS n FROM sets WHERE key IS NOT NULL AND weight IS NOT NULL AND reps IS NOT NULL GROUP BY key, variant').all().filter(r => r.variant === activeVariation(r.key)).map(r => [r.key, r]));
  return Object.entries(MOVES).filter(([key]) => groupOf(key) || key === 'revcrunch' || key === 'pallof').map(([key, mv]) => {
    const history = historyFor(key);
    const plan = nextWeight(key, history);
    return {
      move: key, name: mv.name, group: groupLabel(key), main_lift: Object.values(PATTERNS).includes(groupOf(key)),
      bench: mv.bench ?? null, tonal_mode: mv.mode ?? null, rep_range: mv.reps ?? null,
      preference: prefs[key] ?? 'normal', resting_injury_until: benched[key] ?? null,
      last_trained: last[key] ?? null, sessions_logged: best[key]?.n ?? 0, heaviest_lb: best[key]?.w ?? null,
      last_working_sets: history[0]?.sets.map((t) => ({ weight_lb: t.weight, reps: t.reps })) ?? [],
      next: plan ? { weight_lb: plan.weight, direction: plan.move, reason: plan.note } : null,
    };
  });
}

function apiWeek(start) {
  const w = weekInfo(start);
  const vol = db.prepare(`SELECT COALESCE(SUM(t.weight * t.reps), 0) AS v, COUNT(t.id) AS n
    FROM recorded_sets t JOIN sessions s ON s.id = t.session_id
    WHERE s.date BETWEEN ? AND ? AND t.reps > 0 AND t.mode IS NOT 'aero'`).get(start, addDays(start, 6));
  const {minutes, plannedMinutes, recordedSeconds} = trainingTime(w.sessions);
  return { week_start: start, sessions: w.done, lifts: w.lifts, aero: w.aero,
    sets_logged: vol.n, volume_lb: Math.round(vol.v), minutes,
    planned_minutes: plannedMinutes, recorded_seconds: recordedSeconds };
}

function apiWeeks(q) {
  const start = weekStart(today());
  return Array.from({length: limitOf(q, 12, 520)}, (_, i) => apiWeek(addDays(start, -7 * i)));
}

function apiSummary() {
  const date = today(), week = weekInfo(date), { last, extra } = trainingClock();
  const lastSession = db.prepare('SELECT date, title, kind FROM sessions ORDER BY date DESC, id DESC LIMIT 1').get() ?? null;
  return {
    today: date, trained_today: week.sessions.some((x) => x.date === date),
    days_since_last_session: lastSession ? Math.max(0, Math.round((Date.parse(`${date}T12:00:00Z`) - Date.parse(`${lastSession.date}T12:00:00Z`)) / 864e5)) : null,
    last_session: lastSession, sessions_this_week: week.done, lifts_this_week: week.lifts, aero_this_week: week.aero,
    total_sessions: db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n,
    next_kind: decide(date, week).kind,
    muscle_groups: patternStatus(date, last, extra).map((p) => ({ group: p.label, days_since_trained: p.days, recovered: p.rested })),
  };
}

const apiSwaps = (q, limit = limitOf(q, 500, 5000)) => { const [from, to] = dateRange(q); return db.prepare('SELECT date, from_key AS "from", to_key AS "to", reason FROM swaps WHERE date BETWEEN ? AND ? ORDER BY date DESC, id DESC LIMIT ?').all(from, to, limit); };
const apiShots = (q, limit = limitOf(q, 500, 5000)) => { const [from, to] = dateRange(q); return db.prepare('SELECT date, kind, dose, note FROM shots WHERE date BETWEEN ? AND ? ORDER BY date DESC, id DESC LIMIT ?').all(from, to, limit); };
const apiPrefs = () => ({ preferences: getPrefs(), resting_injuries: benchedMap(), tonal_movement_matches: moveMap(), home_assistant_entities: ha.entities() });
async function apiBody() {
  let body = null, error = null, strength = null;
  try { body = await ha.body(); } catch (e) { error = e.message; }
  if (tonal.configured()) try { strength = await tonal.strength(); } catch {}
  const { at, errors, ouraHistory, ...metrics } = body || {};
  // Use shared training history for the recommendation. The detailed load
  // report, including its zone fields, belongs only to the paired dashboard.
  const shared = recoveryPlan(body, insights(today(), false, false).load);
  return { recovery: { ...shared, load: null }, home_assistant: ha.configured() ? { read_at: at ? new Date(at).toISOString() : null, metrics, errors: error ? [error] : errors || [] } : null, tonal_strength_score: strength };
}

const csvCell = (v) => (v === null || v === undefined ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const toCsv = (rows) => (rows.length ? [Object.keys(rows[0]).join(','), ...rows.map((r) => Object.values(r).map(csvCell).join(','))].join('\n') + '\n' : '');

const API_DOCS = {
  'GET /api/v1': 'This index.',
  'GET /api/v1/summary': 'Where things stand today: days since last session, this week, each muscle group\'s clock. Good for Home Assistant sensors.',
  'GET /api/v1/today?minutes=20|45|60': 'Training suggestion with weights. Defaults to the preferred time adjusted for shared recovery data. Excludes Health zones. Optional kind=LIFT|AERO and effort=easy|normal|push.',
  'GET /api/v1/sessions?from=&to=&limit=': 'Workouts, newest first, each with its sets.',
  'GET /api/v1/sets?move=&from=&to=&limit=&format=csv': 'Every logged set as flat rows. format=csv for spreadsheets.',
  'GET /api/v1/lifts': 'One row per exercise: preference, last trained, heaviest, last working sets, next prescribed weight and why.',
  'GET /api/v1/weeks?limit=': 'Weekly sessions, sets and volume. Minutes combine recorded_seconds (rounded once) and planned_minutes for untimed workouts.',
  'GET /api/v1/body': 'Latest Home Assistant readings (weight, body fat, Oura) and Tonal strength score.',
  'GET /api/v1/swaps?from=&to=': 'Every exercise swap and its reason.',
  'GET /api/v1/shots?from=&to=': 'The TRT / GLP-1 dose log.',
  'GET /api/v1/settings': 'Exercise preferences, resting injuries, Tonal movement matches, Home Assistant entity IDs.',
  'GET /api/v1/export': 'All sessions with sets, active weeks, swaps and shots, plus the summary, lifts, settings and current body readings.',
};

Object.assign(routes, {
  'GET /api/v1': async () => ({ name: 'Lock In data API', read_only: true, auth: 'Authorization: Bearer <API_TOKEN>', dates: 'YYYY-MM-DD, server local time', weights: 'pounds', endpoints: API_DOCS }),
  'GET /api/v1/summary': async () => apiSummary(),
  'GET /api/v1/today': async ({ query }) => {
    const { kind, minutes, effort } = parseSession({ minutes: 45, ...query });
    return withHints(await prescribe(query.minutes == null ? null : minutes, kind, effort, false));
  },
  'GET /api/v1/sessions': async ({ query }) => ({ sessions: apiSessions(query) }),
  'GET /api/v1/sets': async ({ query }) => (query.format === 'csv' ? { csv: toCsv(apiSets(query)) } : { sets: apiSets(query) }),
  'GET /api/v1/lifts': async () => ({ lifts: apiLifts() }),
  'GET /api/v1/weeks': async ({ query }) => ({ weeks: apiWeeks(query) }),
  'GET /api/v1/body': async () => apiBody(),
  'GET /api/v1/swaps': async ({ query }) => ({ swaps: apiSwaps(query) }),
  'GET /api/v1/shots': async ({ query }) => ({ shots: apiShots(query) }),
  'GET /api/v1/settings': async () => apiPrefs(),
  'GET /api/v1/export': async () => {
    // SQLite LIMIT -1 means all rows. List routes keep their own validated limits.
    const allRows = -1;
    const sessions = apiSessions({}, allRows);
    const activeWeeks = new Set(sessions.map(s => weekStart(s.date)));
    return {
      exported_at: new Date().toISOString(), summary: apiSummary(), sessions,
      lifts: apiLifts(), weeks: Array.from(activeWeeks, apiWeek),
      swaps: apiSwaps({}, allRows), shots: apiShots({}, allRows), settings: apiPrefs(), body: await apiBody(),
    };
  },
});

// Keep each dated night through recorder purges, even when nobody opens the app.
if (ha.viaSnapshot) {
  const collect = () => ha.body().catch(() => {}); // /api/state reports bridge failures.
  collect();
  setInterval(collect, 60000).unref();
}

// Pull new Tonal workouts in the background. TONAL_SYNC_HOURS=0 turns this off.
// After a failed login it stops retrying on its own, so a wrong password can't hammer Tonal's
// login and lock the account. A manual sync from Setup starts it again.
const syncHours = Math.min(168, Number(env.TONAL_SYNC_HOURS ?? 3));
if (syncHours > 0) {
  // The interactive sign-in runs in a separate process and clears tonal_status.
  const tick = () => {
    if (signingIn || !tonal.configured()) return;
    const last = kv.get('tonal_status');
    const card = handoff();
    const elapsed = card ? Date.now() - card.sentAt : 0;
    // Briefly check more often around the expected finish. Retain the usual
    // schedule for disabled sync, errors, inactive plans and other profiles.
    const expected = card?.status === 'sent' && last?.ok && elapsed >= card.minutes * 30000 &&
      elapsed < (card.minutes + 60) * 60000;
    if (last && Date.now() - last.at < (expected ? 10 * 60000 : Math.max(1, syncHours) * 3600e3)) return;
    if (last && !last.ok && /login failed/i.test(last.error || '')) return;
    syncOnce().catch((e) => console.error('Tonal sync failed:', e.message));
  };
  setTimeout(tick, 5000).unref();
  setInterval(tick, 60000).unref();
}

return {routes,live,scope};
}

const logs = new Map([['owner', createLog(main,env,'My log',true)]]);
function loadLog(info) {
  if (!info || !/^[a-f0-9-]{36}$/.test(info.id)) throw new Error('Invalid profile.');
  if (!logs.has(info.id)) {
    const store = openDb(path.join(dir,'profiles',info.id));
    const config = {TONAL_SYNC_HOURS:env.TONAL_SYNC_HOURS, TONAL_DELAY_MS:env.TONAL_DELAY_MS};
    logs.set(info.id,createLog(store,config,info.name,false));
  }
  return logs.get(info.id);
}
if (paired) for (const info of auth.profiles()) loadLog(info);

const MIME = { '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };

function send(res, status, data, headers = {}) {
  const body = typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}

async function readJson(req, strict = false) {
  // Decode a character only once all of its bytes have arrived.
  req.setEncoding('utf8');
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 200_000) throw new HttpError(413, 'Request too large.'); }
  if (!raw && !strict) return {};
  try { const v = JSON.parse(raw); return strict || (v && typeof v === 'object') ? v : {}; } catch { throw bad('Body must be JSON.'); }
}

const handle = async (req, res) => {
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  try {
    if (req.headers['cf-visitor'] && req.headers['x-forwarded-proto'] !== 'https') {
      return send(res,403,{error:'Open Lock In over HTTPS.'});
    }
    if (env.LOCKIN_HOST === '127.0.0.1' && !['127.0.0.1:' + PORT, 'localhost:' + PORT].includes(req.headers.host))
      return send(res, 403, { error: 'Local preview only.' });
    if (req.method === 'POST' && req.headers.origin && !['http://', 'https://'].some(protocol => req.headers.origin === protocol + req.headers.host))
      return send(res, 403, { error: 'Open Lock In directly before making changes.' });
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/health' && req.method === 'GET') return send(res,200,{app:'lockin'});
    if (url.pathname.startsWith('/api/')) {
      if (paired && url.pathname === '/api/login' && req.method === 'POST') {
        const {code, name} = await readJson(req);
        const cookie = auth.redeem(code, name, !!req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https');
        if (!cookie) return send(res,401,{error:'Invalid or expired code. Get a new one from a paired device.'});
        const draftScope = auth.profile({headers:{cookie:cookie.split(';')[0]}});
        return send(res,200,{ok:true,draftScope},{'Set-Cookie':cookie});
      }
      if (url.pathname === '/api/login' && req.method === 'POST') {
        const { password } = await readJson(req);
        if (!PASSWORD || (typeof password === 'string' && safeEq(crypto.createHmac('sha256', password).update('lockin-session').digest('hex'), cookieValue))) {
          const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
          return send(res, 200, { ok: true }, { 'Set-Cookie': `lk=${cookieValue}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure}` });
        }
        return send(res, 401, { error: 'Wrong password.' });
      }
      if (!authed(req) && !tokenOk(req, url.pathname)) return send(res, 401, { error: 'Login required.', paired }, { 'WWW-Authenticate': 'Bearer' });
      // Never select a log by a client-supplied ID. Bearer exports are for the original server owner only.
      const logID = paired ? auth.profile(req) || (tokenOk(req,url.pathname) ? 'owner' : null) : 'owner';
      if (!logID) return send(res,401,{error:'Pair this device again.'});
      const {routes,live,scope} = logs.get(logID) || loadLog(auth.profiles().find(p=>p.id===logID));
      if (req.headers['x-lockin-scope'] && req.headers['x-lockin-scope'] !== scope)
        return send(res,401,{error:'This browser changed logs. Reopen Lock In to continue.', paired});
      if (paired && url.pathname === '/api/devices' && req.method === 'GET') return send(res,200,auth.list(req));
      if (paired && url.pathname === '/api/devices/code' && req.method === 'POST') return send(res,200,invite(auth.create(logID),env.LOCKIN_PUBLIC_ORIGIN));
      if (paired && url.pathname === '/api/profiles' && req.method === 'POST') {
        if (logID !== 'owner') return send(res,403,{error:'Only the owner can invite a new profile.'});
        const {name} = await readJson(req);
        if (typeof name !== 'string' || !name.trim() || name.length > 40 || /[\u0000-\u001f]/.test(name)) throw bad('Enter a short profile name.');
        return send(res,200,invite(auth.create(logID,name.trim()),env.LOCKIN_PUBLIC_ORIGIN));
      }
      if (paired && url.pathname === '/api/devices/revoke' && req.method === 'POST') {
        auth.revoke((await readJson(req)).id,logID);
        return send(res,200,{ok:true});
      }
      const handler = routes[`${req.method} ${url.pathname}`];
      if (!handler) return send(res, 404, { error: 'Not found.' });
      if (url.pathname === '/api/tonal/connect') {
        if (!paired || !(req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https'))
          return send(res,403,{error:'Connect Tonal on a paired device over HTTPS.'});
        if (!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')) throw bad('Send a JSON object.');
      }
      const healthWrite = url.pathname.startsWith('/api/health/');
      if (healthWrite && !paired) return send(res,403,{error:'Pairing must be enabled to share Apple Health summaries.'});
      if (healthWrite && !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))
        return send(res,415,{error:'Send a JSON object.'});
      const body = req.method === 'POST' ? await readJson(req, healthWrite) : {};
      const result = await handler({ query: Object.fromEntries(url.searchParams), body });
      if (req.method === 'POST' && !healthWrite && !['/api/live','/api/log','/api/swap','/api/shots','/api/shots/delete','/api/tonal/connect','/api/profile','/api/tonal/push','/api/tonal/dismiss','/api/tonal/sync','/api/ha/refresh'].includes(url.pathname)) live.touch();
      if (result && typeof result.csv === 'string' && Object.keys(result).length === 1) return send(res, 200, result.csv, { 'Content-Type': 'text/csv; charset=utf-8' });
      return send(res, 200, result);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed.' });
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const file = path.resolve(PUBLIC, rel);
    if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
    send(res, 200, fs.readFileSync(file), { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  } catch (e) {
    const status = e.status || (/Tonal|Home Assistant/.test(e.message) ? 502 : 500);
    if (status === 500) console.error(e);
    send(res, status, { error: e.message });
  }
};

const PORT = Number(env.PORT || 8787);
const server = http.createServer(handle);
if (env.LOCKIN_TLS_PORT) {
  https.createServer({key:fs.readFileSync(env.LOCKIN_TLS_KEY),cert:fs.readFileSync(env.LOCKIN_TLS_CERT)}, handle)
    .listen(Number(env.LOCKIN_TLS_PORT),env.LOCKIN_HOST || undefined);
}
server.listen(PORT, env.LOCKIN_HOST || undefined, () => console.log(`Lock In listening on :${PORT}`));
