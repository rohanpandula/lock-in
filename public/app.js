import {brand, icon, vector, h, seg} from './ui.js';
import {onboarding, profileForm, profileSummary, takeInvite} from './welcome.js';
import {browserLog, browserMode, leaveBrowserLog, hasBrowserLog} from './browser-log.js';
import { anatomy } from './anatomy.js';

// Lock In front end. No build step, no dependencies.

const view = document.getElementById('view');
const tabsEl = document.getElementById('tabs');
const modal = document.getElementById('modal');
const toastEl = document.getElementById('toast');

const S = { tab: 'today', st: null, effort: null, kind: null, minutes: null, session: null, history: null, strength: null };
let localRequest = null;
let invite = takeInvite();
const localMode = () => Boolean(localRequest);
const bodyweight = () => S.session?.equipment === 'bodyweight' || S.profile?.profile?.equipment === 'bodyweight';
const savedLabel = () => localMode() ? 'Saved in this browser' : hasEntries(activeDraft) ? 'Draft synced' : 'Plan synced';
const TABS = [['today', 'Today'], ['history', 'History'], ['body', 'Body'], ['setup', 'Setup']];

// ---------- helpers ----------
class AuthError extends Error {}
let writes = 0, sessionVersion = 0;
async function api(path, body) {
  const writing = body !== undefined;
  if (writing) writes++;
  try { return await request(path, body); }
  finally { if (writing) writes--; }
}
async function request(path, body) {
  const version = sessionVersion;
  if (body !== undefined && path !== '/api/live' && path !== '/api/login' && pendingDraft) await flush();
  if (version!==sessionVersion) throw new AuthError();
  if (localRequest && path!=='/api/login') return localRequest(path,body);
  const headers = {};
  if (S.st?.scope && path!=='/api/login') headers['X-LockIn-Scope']=S.st.scope;
  const res = await fetch(path, body === undefined ? {headers} :
    {method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const data = await res.json().catch(() => ({}));
  if (version!==sessionVersion) throw new AuthError();
  if (res.status === 401 && path !== '/api/login') { renderLogin(data.paired); throw new AuthError('Login required.'); }
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`),{status:res.status});
  return data;
}

let toastTimer;
function toast(msg) {
  toastEl.textContent = msg; toastEl.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (toastEl.hidden = true), 3500);
}
const fail = (e) => { if (!(e instanceof AuthError)) toast(e.message); };

const fmtDate = (s, opts = { weekday: 'short', month: 'short', day: 'numeric' }) => new Date(`${s}T12:00:00`).toLocaleDateString(undefined, opts);
// Alternate time budgets are temporary. The active plan lives on the server.
const alternatives = new Map();
const draftKey = () => `lk:draft:${S.st.today}:${S.session.equipment}:${S.session.kind}:${S.minutes}:${S.session.effort}:${S.st.week.done}`;
let activeDraft = {}, pendingDraft = null, saving = null, polling = false, conflict = false;
const getDraft = () => activeDraft;
const hasEntries = draft => Object.values(draft).flat().some(row => row.done || row.w || row.r);
const canSend = () => S.st.tonal.configured && !bodyweight();
// Manual tracking is a device choice. Synced entries always take priority over a preview.
let manualPlan = null, startedAt = null, timerInterval;
const previewing = () => canSend() && manualPlan !== draftKey() && !hasEntries(activeDraft);
const editing = () => !modal.hidden || view.inert || document.activeElement?.matches('input,select,textarea,[contenteditable]');
// WKWebView asks before changing between the private and public origins.
window.lockInHasUnsavedChanges = () => Boolean(pendingDraft || saving || conflict || writes);
window.lockInCanNavigate = () => !window.lockInHasUnsavedChanges() && !editing();
window.lockInWorkoutActive = () => Boolean(startedAt || hasEntries(activeDraft));
function syncLabel(text, warn = false) {
  const el = document.querySelector('#sync-status');
  if (el) { el.textContent = text; el.classList.toggle('warn',warn); }
}
function setDraft(draft) {
  activeDraft = draft;
  const startLabel = view.querySelector('.start-label');
  if (startLabel) startLabel.textContent=hasEntries(draft)?'Resume workout':'Start workout';
  const back = view.querySelector('#back-to-plan');
  if (back) back.hidden = hasEntries(draft);
  pendingDraft = {day:S.st.today, plan:{kind:S.session.kind, minutes:S.minutes, effort:S.session.effort},draft:structuredClone(draft)};
  syncLabel('Saving…');
  flush().catch(fail);
}
async function flush() {
  if (saving) return saving;
  if (conflict) throw new Error('Another device edited this workout. Reload to use its version.');
  saving = (async () => {
    while (pendingDraft) {
      const body = pendingDraft;
      try {
        const {revision,update} = S.st.live;
        const saved = await api('/api/live',{...body,revision});
        // Keep the last *rendered* background update until the next poll.
        S.st.live = {...saved,update};
        if (pendingDraft === body) pendingDraft = null;
      } catch(e) {
        conflict = e.status === 409;
        syncLabel(conflict ? 'Conflict · Reload' : 'Unsaved · Retry',true);
        throw e;
      }
    }
    syncLabel(savedLabel());
  })().finally(() => { saving = null; });
  return saving;
}
async function pollLive() {
  if (polling || !S.st || !S.session || editing() || document.hidden || conflict ||
      writes || !tabsEl.childElementCount) return;
  polling = true;
  try {
    if (pendingDraft) await flush();
    const before = S.st.live;
    const live = await api('/api/live');
    if (!window.lockInCanNavigate() || S.st?.live !== before) return;
    if (live.revision !== before.revision || live.day !== before.day || live.update !== before.update) {
      const expanded = [...view.querySelectorAll('details.exercise')].map(d => d.open);
      view.inert = true;
      try { await refresh(); await show(S.tab,false); } finally { view.inert = false; }
      view.querySelectorAll('details.exercise').forEach((d,i) => { d.open = !!expanded[i]; });
    }
    syncLabel(savedLabel());
  } catch { if (!pendingDraft) syncLabel('Offline · Retry',true); }
  finally { polling = false; }
}
setInterval(pollLive,4000);
document.addEventListener('visibilitychange',pollLive);
window.addEventListener('online',pollLive);

// ---------- data ----------
async function loadState() {
  const nextState = await api('/api/state');
  if (nextState.scope !== S.st?.scope && S.st) {
    // A sign-in in another tab may have changed the cookie.
    clearSession();
    location.reload();
    throw new AuthError();
  }
  if (pendingDraft || saving) return;
  if (S.st?.tonal.status?.at !== nextState.tonal.status?.at) S.strength = null;
  S.st = nextState;
  if (nextState.paired || localMode()) S.profile=await api('/api/profile');
  const live = S.st.live;
  if (live.plan) Object.assign(S,live.plan);
  else {
    S.minutes = S.st.next.minutes;
    S.kind = S.effort = null;
  }
  activeDraft = live.draft;
  conflict = false;
  if (S.profile?.progress?.phase==='syncing') watchImport();
}
async function loadSession() {
  S.session = await api(`/api/session?minutes=${S.minutes}${S.kind ? `&kind=${S.kind}` : ''}${S.effort ? `&effort=${S.effort}` : ''}`);
  S.session.minutes = S.minutes;
}
// After anything that changes history: drop the override and ask the server again.
async function refresh() { S.kind = null; S.effort = null; S.history = null; await loadState(); await loadSession(); }

// ---------- Today ----------
const focusAreas = {
  Core:['abs'], Calves:['calves'], 'Hamstrings and glutes':['hamstring','gluteal'],
  Quads:['quadriceps'], Chest:['chest'], Lats:['upper-back'],
  'Upper back':['trapezius','upper-back'], Shoulders:['deltoids'],
};
function musclePlate(items) {
  const bodyAreas = {bwSquat:'Quads', bwPush:'Chest', bwBridge:'Hamstrings and glutes',bwDog:'Core',
    bwRaise:'Calves',bwAngels:'Shoulders',bwLunge:'Quads',bwBug:'Core',bwStep:'Hamstrings and glutes'};
  const patterns = [...new Set(items.map(i => i.pattern || bodyAreas[i.key]).filter(p => focusAreas[p]))];
  const active = new Set(patterns.flatMap(p => focusAreas[p]));
  const shapes = Object.entries(anatomy).map(([key, paths]) =>
    vector('path', { d: paths.join(' '), class: active.has(key) ? 'target' : 'base' }));
  const diagram = vector('svg', { viewBox: '0 0 1448 1448', role: 'img',
    'aria-label': 'Main lifts target ' + patterns.join(', ') }, shapes);
  return h('div', { class:'figures' }, diagram);
}

function weekStrip() {
  const w = S.st.week;
  const days = Array.from({length:7}, (_,i) => {
    const date = new Date(w.start + 'T12:00:00Z');
    date.setUTCDate(date.getUTCDate() + i);
    const day = date.toISOString().slice(0,10);
    const count = w.sessions.filter(s => s.date === day).length;
    return h('div', { class:'day' + (day === S.st.today ? ' current' : '') + (count ? ' trained' : ''),
      'aria-current': day === S.st.today ? 'date' : null, title: fmtDate(day) + ' · ' + count + ' logged' },
      h('span', {}, 'MTWTFSS'[i]), h('b', {}, String(date.getUTCDate())), count ? icon('check') : null);
  });
  return h('div', { class: 'week', 'aria-label': w.done + ' sessions this week' }, days);
}

function connection() {
  const { configured, status } = S.st.tonal;
  const state = localMode() ? 'Browser log' : !configured ? 'Manual mode' : !status ? 'Tonal set up' : status.ok ? 'Tonal connected' : 'Sync failed';
  return h('button', { class: 'status eyebrow' + (status?.ok ? ' connected' : ''), onclick: () => show('setup') }, state);
}

function leaveManual() {
  manualPlan = startedAt = null;
  clearInterval(timerInterval);
  stopCue();
}

// Only the explicit timer button starts a clock. Reviewing, saving and opening
// an existing draft on another device never infer a start time from the plan.
function manualTimer() {
  const clock = h('span', {id:'manual-clock', 'aria-label':'Elapsed time'});
  const toggle = h('button', {class:'link small', onclick:() => {
    if (startedAt) {
      startedAt = null;
      stopCue();
    } else {
      manualPlan = draftKey();
      startedAt = Date.now();
    }
    update();
  }});
  function tick() {
    const elapsed = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
    clock.textContent = Math.floor(elapsed/60) + ':' + String(elapsed%60).padStart(2,'0');
  }
  function update() {
    clearInterval(timerInterval);
    toggle.textContent = startedAt ? 'Stop timer' : 'Start timer';
    clock.textContent = '0:00';
    clock.removeAttribute('role');
    if (startedAt) {
      clock.setAttribute('role','timer');
      tick();
      timerInterval = setInterval(tick, 1000);
    }
  }
  update();
  return h('div',{class:'manual-timer row between'},h('div',{class:'row'},icon('clock'),clock),toggle);
}

function workoutGoal(items) {
  if (S.session.goal) return S.session.goal;
  const first = items[0];
  const name = first.customName || first.name;
  if (first.aero) return name + ' · ' + first.rounds + ' rounds of ' + first.work + ' seconds.';
  const weight = first.suggest?.weight;
  return name + ' · ' + first.sets + ' × ' + first.reps.join('–') + ' reps' + (weight ? ' at ' + weight + ' lb' : '') + '.';
}

const formatHours = v => v == null ? '—' : Math.floor(Math.round(v * 60) / 60) + 'h ' + String(Math.round(v * 60) % 60).padStart(2, '0') + 'm';
function planReason(s) {
  if (s.effort !== s.autoEffort) return s.effort === 'easy' ? 'You chose an easy day.' : 'You chose a working day.';
  const r = S.st.recovery;
  const why = s.effortWhy || s.why;
  if (r?.source === 'oura' && r.level === 'steady' && r.baseline?.ourahours?.usable &&
      r.hours > 0 && s.effort === 'normal' && !S.st.weightTrend?.fast) {
    return 'Oura recorded ' + formatHours(r.hours) + ' of sleep. Your median is ' + formatHours(r.baseline.ourahours.median) + '. ' + why;
  }
  return why;
}

function planCard(items, preview) {
  const s = S.session;
  const pick = async patch => {
    if (view.inert || (patch.minutes && patch.minutes === S.minutes)) return;
    if (hasEntries(activeDraft) && !confirm('Change this workout? The current sets will only be available on this page until it closes or you log a workout.')) return;
    view.inert = tabsEl.inert = true;
    const previous = { kind:S.kind, effort:S.effort, minutes:S.minutes, session:S.session };
    try {
      await flush();
      const oldKey = draftKey();
      Object.assign(S, patch);
      await loadSession();
      alternatives.set(oldKey,activeDraft);
      setDraft(alternatives.get(draftKey()) || {});
      await flush();
      if (manualPlan && oldKey !== draftKey()) {
        leaveManual();
        manualPlan = draftKey();
      }
      render();
    } catch (e) {
      if (!pendingDraft) Object.assign(S, previous);
      else if (S.st) render();
      fail(e);
    } finally { view.inert = tabsEl.inert = false; }
  };
  const aero = s.kind === 'AERO';
  const duration = seg(S.st.minutes.map(m => [m, m + ' min']), S.minutes, minutes => pick({minutes}));
  const effort = s.effort === 'easy';
  duration.setAttribute('aria-label', 'Workout length');
  const start = () => {
    manualPlan = draftKey();
    focusNext();
  };
  const trackHere = () => {
    manualPlan = draftKey();
    render();
    view.querySelector('.start-label')?.closest('button').focus({preventScroll:true});
  };
  const back = () => {
    leaveManual();
    render();
    view.querySelector('#review-tonal')?.focus({preventScroll:true});
  };
  const setup = s.benchSetups ? s.benchSetups + ' bench setup' + (s.benchSetups === 1 ? '' : 's') : 'No bench';
  const date = fmtDate(S.st.today, { weekday:'long', month:'short', day:'numeric' });
  const why = planReason(s);
  const sets = items.reduce((n,it) => n + (it.sets || 0), 0);
  return h('section', { class:'brief' },
    h('div', { class:'row between date' }, date, connection()),
    S.st.doneToday && h('p', { class:'eyebrow next-up' }, 'Today logged · Up next'),
    h('h1', {}, s.title),
    h('div', { class:'stats eyebrow' }, h('span',{},icon('clock'), '~' + s.est + ' min'),
      h('span',{},icon('training'), aero ? items.length + ' moves' : sets + ' sets'), !aero && !bodyweight() && h('span', {},icon('bench'),setup)),
    h('div', { class:'goal' },
      !aero && musclePlate(items),
      h('div', {}, h('div', {class:'eyebrow'}, effort ? 'Easy day goal' : 'Today’s goal'), h('p',{},workoutGoal(items)))),
    why && h('p',{class:'plan-reason'},why),
    h('div', { class:'controls' },
      h('div', { class:'settings-row' },
        h('div', { class:'duration' }, h('span', { class:'eyebrow' }, 'Duration'), duration),
        h('div', { class:'toggle-row' },
          h('button', { class:'switch', 'aria-pressed': String(effort),
            onclick:() => pick({effort:s.effort !== s.autoEffort ? null : effort ? 'normal' : 'easy'}) },
            h('span', {}, effort ? icon('check') : null), 'Easy day'),
          !bodyweight() && h('button', { class:'alternate', onclick:() => pick({kind:s.kind !== s.auto ? null : aero ? 'LIFT' : 'AERO', effort:null}) },
            aero ? 'Lift instead' : 'Aero instead'))),
      (S.st.recovery?.source || S.st.recovery?.highLoad) && S.st.next.minutes !== S.minutes &&
        h('button', { class:'link small', onclick:() => pick({minutes:S.st.next.minutes, effort:null}) },
          'Use suggested duration · ' + S.st.next.minutes + ' min'),
      preview ? [
        h('button', {id:'review-tonal', class:'btn primary launch', onclick:openTonalPush}, 'Review for Tonal', icon('arrow')),
        h('button', {id:'manual-track', class:'quiet-action', onclick:trackHere}, 'Track here instead')
      ] : [
        h('button', {class:'btn primary launch', onclick:start}, h('span',{class:'start-label'},hasEntries(getDraft()) ? 'Resume workout' : 'Start workout'), icon('arrow')),
        manualTimer(),
        canSend() && h('button',{id:'back-to-plan',class:'quiet-action',hidden:hasEntries(activeDraft),onclick:back},'Back to plan')
      ]),
    h('div',{class:'row between wrap week-note'},
      h('span', { class:'small dim' }, S.st.week.done + (S.st.week.done === 1 ? ' session' : ' sessions') + ' this week'),
      h('button', {class:'sync-state',id:'sync-status',onclick:() => {
        if (!conflict) return pollLive();
        if (confirm('Discard unsaved changes on this device and load the workout saved on the other device?')) location.reload();
      }}, conflict ? 'Conflict · Reload' : pendingDraft ? 'Unsaved · Retry' : savedLabel())),
    weekStrip(),
    S.profile && !S.profile.profile.completed && h('button',{class:'link profile-prompt',onclick:editProfile},'Personalize my plan ',icon('arrow')));
}

function exerciseBlock(block, index, draft, preview) {
  const { items, superset } = block;
  const it = items[0];
  const info = it.aero ? it.rounds + ' × ' + it.work + 's' : it.sets + ' × ' + it.reps.join('–');
  const number = String(index + 1).padStart(2,'0');
  const label = items.map(i => i.customName || i.name).join(' + ');
  const done = h('span', { class:'block-no' }, number);
  const box = h('details', { class:'exercise', style:'--i:' + index },
    h('summary', {}, done,
      h('span', { class:'move-label' }, h('strong', {}, label),
        h('span', { class:'move-meta' },
          superset && h('span', { class:'tag mode' }, 'Superset'),
          items.some(i => i.customName) && h('span', { class:'tag mode' }, 'Custom move'),
          !superset && it.modeLabel && h('span', {}, it.modeLabel),
          !superset && it.bench && h('span', {}, it.bench),
          it.suggest && h('span', { class:'suggested' }, it.suggest.weight + ' lb'))),
      h('span', { class:'rep-count' }, superset ? items.length + ' moves' : info), icon('down')),
    h('div', { class:'expand' },
      superset && h('p', { class:'small dim' }, 'Alternate these exercises. Rest after each pair.'),
      items.map(i => itemCard(i, draft, superset, preview))));
  if (preview) return box;
  const update = () => {
    const total = box.querySelectorAll('.check').length;
    const checked = box.querySelectorAll('.check[aria-pressed="true"]').length;
    done.textContent = checked === total ? '✓' : checked ? checked + '/' + total : number;
    done.classList.toggle('progress', !!checked);
  };
  box.addEventListener('click', update);
  update();
  return box;
}

function readinessChart(r) {
  const b = r.baseline?.readiness;
  if (!b?.usable || r.readiness == null) return null;
  const points = [...b.series, { date:S.st.today, value:r.readiness }];
  const first = Date.parse(points[0].date);
  const span = Date.parse(S.st.today) - first;
  const x = d => 6 + (Date.parse(d) - first) / span * 348;
  const y = v => 96 - v * .9;
  const marks = [vector('line', { x1:6, x2:354, y1:y(b.median), y2:y(b.median), stroke:'var(--dim)', 'stroke-dasharray':'3 5' })];
  points.forEach(({date,value}, i) => {
    const prev = points[i-1];
    if (prev && Date.parse(date) - Date.parse(prev.date) === 864e5) {
      marks.push(vector('line', { x1:x(prev.date), y1:y(prev.value), x2:x(date), y2:y(value), stroke:'var(--text)', 'stroke-width':1.6 }));
    }
    const today = i === points.length - 1;
    marks.push(vector('circle', { cx:x(date), cy:y(value), r:today ? 5 : 2.6, fill:today ? 'var(--accent)' : 'var(--text)' },
      [vector('title', {}, [date + ' · ' + value])]));
  });
  return h('div', {class:'readiness-chart'},
    h('div', {class:'row between small dim'}, 'Oura readiness', 'Median ' + b.median),
    vector('svg', {viewBox:'0 0 360 104', role:'img', 'aria-label':points.map(p => p.date + ' · ' + p.value).join(', ')}, marks),
    h('div', {class:'row between small dim'}, fmtDate(points[0].date, {month:'short',day:'numeric'}), 'Today'));
}

function recoveryPanel(full = false) {
  const r = S.st.recovery;
  if (!r || (!S.st.ha.configured && !r.highLoad)) return null;
  const row = (name, value) => h('div', {}, h('dt', {}, name), h('dd', {}, value ?? '—'));
  const baseline = r.baseline || {};
  const comparison = (name, value, key) => {
    const b = baseline[key];
    if (!b?.usable || value == null || value === 0) return row(name, key === 'ourahours' ? formatHours(value) : value);
    const diff = value - b.median;
    const format = key === 'ourahours' ? formatHours : v => String(+v.toFixed(1));
    const change = (diff < 0 ? '−' : diff > 0 ? '+' : '') + format(Math.abs(diff));
    return h('div', {}, h('dt', {}, name), h('dd', {}, format(value),
      h('small', {}, change), full && h('small', {}, format(b.median) + ' median'),
      full && h('small', {}, b.n + ' nights')));
  };
  const measured = Object.values(baseline).some(b => b.usable);
  const label = { unknown: 'No current data', tired: 'Higher fatigue', steady: 'No fatigue flag' }[r.level];
  const reload = h('button', { class:'link', onclick:async () => {
    reload.disabled = true;
    reload.textContent = 'Reading…';
    try {
      await api('/api/ha/refresh', {});
      await loadState(); await loadSession(); render();
    } catch (e) { fail(e); reload.disabled = false; reload.textContent = 'Refresh readings'; }
  } }, 'Refresh readings');
  const primary = r.source === 'oura', fallback = r.source === 'withings';
  return h('section', { class:'recovery' },
    h('div', { class:'row between wrap' }, h('span', { class:'eyebrow' }, (primary ? 'Oura' : fallback ? 'Withings' : r.highLoad ? 'Training' : 'Sleep') + ' · Estimate'),
      h('strong', {}, label)),
    primary && full && readinessChart(r),
    (primary || (full && r.hrv != null)) && h('dl', {class:'oura-values'},
      comparison('Readiness', r.readiness, 'readiness'), comparison('Sleep score', r.oura, 'sleep'),
      comparison('Asleep', r.hours, 'ourahours'), r.hrv != null && comparison('Oura HRV · ms', r.hrv, 'hrv')),
    primary && measured && h('p', { class:'small dim' }, (() => {
      const counts = new Set(Object.values(baseline).filter(b => b.usable).map(b => b.n));
      return 'Changes compare today with your median over ' + (counts.size === 1 ? [...counts][0] : 'up to 28') + ' prior nights.';
    })()),
    primary && !measured && full && h('p', { class:'small dim' }, 'Personal comparisons need at least 7 dated nights, including a reading in the last 3 nights.'),
    (primary || fallback || r.highLoad) && h('p', { class:'small' }, r.rebound ?
      'Readiness is up and sleep met your usual duration. Try 45 minutes at an easy effort while readiness is below 70.' :
      'Suggested time · ' + r.suggestedMinutes + ' min'),
    (fallback || (full && [r.withings,r.wakeups,r.bedHours].some(x => x != null))) &&
      h('dl', {}, row('Withings score', r.withings), row('Wake-ups', r.wakeups), row('Stage total', formatHours(r.bedHours))),
    full ? [
      !r.rebound && h('p', { class:'small' }, r.reason),
      h('p', { class:'small dim' }, primary ? 'Oura supplies today’s sleep estimate. Withings is for comparison.' :
        fallback ? 'Using Withings until Oura sleep or readiness updates.' : 'Sleep data is unavailable. Training history still applies.'),
      r.mismatch && h('p', { class:'small dim' }, 'The trackers differ by over an hour. Durations are never added or averaged.'),
      r.excluded.length > 0 && h('p', { class:'small warn' }, 'Stale or invalid readings excluded · ' + r.excluded.map(k => S.st.ha.fields[k]).join(', ')),
      h('p', { class:'small dim' }, 'A score below 70 or less than 6 hours of sleep flags higher fatigue. So does a drop of 10 points or an hour of sleep from your Oura median. This is a planning estimate. Adjust the effort based on how you feel.'),
      S.st.ha.viaSnapshot && S.st.body?.at && h('p', { class:'small dim' },
        'Home Assistant · Collected ' + new Date(S.st.body.at).toLocaleString(undefined, { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' })),
      S.st.ha.configured && reload,
    ] : h('button', { class:'link', onclick:() => show('body') }, 'View recovery details ', icon('arrow')));
}

function weeklyCoach(compact = false) {
  const c = S.st.coach;
  if (!c || (compact && !c.sunday)) return null;
  const day = d => fmtDate(d, {month:'short',day:'numeric'});
  const metric = (label,value) => h('div',{},h('dt',{},label),h('dd',{},value.toLocaleString()));
  return h('section', {class:'recovery coach', 'aria-label':'Sunday recap'},
    h('div', {class:'row between wrap'}, h('h3',{}, 'Sunday recap'),
      h('span',{class:'small dim'},day(c.start) + ' – ' + day(c.end))),
    h('dl',{}, metric('Sessions',c.sessions), metric('Logged min',c.minutes), metric('Volume · lb',c.volumeLb)),
    compact ? h('p',{},c.gains?.[0] || c.next) : [
      h('p',{class:'small dim'},c.lifts + (c.lifts === 1 ? ' lift' : ' lifts') + ' · ' + c.aero + ' Aero'),
      h('ul',{},c.highlights.map(text => h('li',{},text))),
      h('div',{class:'coach-next'},h('span',{class:'eyebrow'},'Next week'),h('p',{},c.next)),
    ],
    compact && h('button',{class:'link',onclick:() => show('history')},'See the week ',icon('arrow')));
}

function loadPanel() {
  const load = S.st.recovery?.load;
  if (!load || (!load.daysWithZones && !load.sessions && !load.previousVolumeLb)) return null;
  const peak = Math.max(1,...load.zoneMinutes);
  return h('section',{class:'recovery coach','aria-label':'Recent training load'},
    h('div',{class:'row between wrap'},h('h3',{},'Training load'),h('span',{class:'small dim'},'Last 7 days')),
    h('dl',{},h('div',{},h('dt',{},'Sets · lb'),h('dd',{},load.volumeLb.toLocaleString())),
      h('div',{},h('dt',{},'Prior 7 days'),h('dd',{},load.previousVolumeLb.toLocaleString())),
      h('div',{},h('dt',{},'Workouts'),h('dd',{},load.sessions))),
    h('p',{class:'small dim'},'Volume counts recorded weights × reps.'),
    load.muscles.length > 0 && h('p',{class:'small'},load.muscles.join(' · ')),
    load.daysWithZones > 0 && [
      h('p',{class:'eyebrow'},'Apple Health · Zone minutes'),
      h('div',{class:'zone-chart'},load.zoneMinutes.map((value,index) =>
        h('div',{class:'zone-row'},h('span',{},'Z' + (index+1)),h('span',{class:'zone-track'},
          h('span',{style:'width:' + (value / peak * 100) + '%'})),h('span',{},value.toLocaleString())))),
      h('p',{class:'small dim'},load.daysWithZones + (load.daysWithZones === 1 ? ' day' : ' days') + ' shared from iPhone. Missing days are excluded.'),
    ],
    !S.st.recovery.highLoad && load.reasons.length > 0 && h('p',{class:'small'},load.reasons.join(' · ')),
    S.st.recovery.hrvDip && !S.st.recovery.highLoad && h('p',{class:'small'},'Two low HRV nights alone leave your plan unchanged.'),
    h('details',{class:'reason'},h('summary',{},'How load affects the plan', icon('down')),
      h('p',{class:'small dim'},'Two signals suggest a shorter, easier lift. Lock In checks for a 30% rise in recorded weekly volume with at least two weighted days each week, 25 minutes in zones 4–5 over two days, or three weighted sets for the same group on consecutive days.'),
      h('p',{class:'small dim'},'Two nights of Oura HRV at least 20% below your median can support one training signal. These are planning rules. Adjust based on how you feel.')));
}

function renderToday() {
  const s = S.session, draft = getDraft(), items = s.blocks.flatMap(b => b.items);
  const handoff = S.st.tonal.handoff;
  if (handoff && !hasEntries(draft)) return tonalHandoff(handoff);
  const preview = previewing();
  const first = S.st.patterns.every(p => p.days === null);
  const description = first && s.kind === 'LIFT' && s.why.startsWith('Nothing logged') ?
    'Your first session sets a baseline. Future workouts use your log to rotate muscle groups.' : s.why;
  return h('div', { class:'dashboard' },
    planCard(items, preview),
    h('section', { class:'workout' },
      S.st.weightTrend?.fast && h('p', { class:'card warn' }, 'Weight is down ' + S.st.weightTrend.pctPerWeek + '% in a week. All-out sets are off.'),
      nudgeCards(),
      h('div', { class:'program' },
        h('div', { class:'row between eyebrow program-head' }, preview ? 'Plan' : 'Manual log', h('span', {}, s.blocks.length + ' blocks · ' + items.length + ' moves')),
        s.blocks.map((b,i) => exerciseBlock(b,i,draft,preview))),
      !preview && h('button', { class:'btn log', onclick:logSession }, icon('check'), 'Log session'),
      h('details', { class:'reason notes' }, h('summary', {}, 'Why this workout?', icon('down')),
        h('p', {}, description), s.effortHow && h('p', {}, s.effortHow), recoveryPanel()),
      weeklyCoach(true)));
}

// Prescribed order interleaves the two moves in each paired block.
function sequence() {
  return S.session.blocks.flatMap(block => {
    const rounds = Math.max(...block.items.map(it=>it.aero?1:it.sets));
    return Array.from({length:rounds},(_,i)=>block.items
      .filter(it=>i<(it.aero?1:it.sets))
      .map(it=>({it,i,block,row:it.aero?activeDraft[it.id]:activeDraft[it.id]?.[i]}))).flat();
  });
}
let restTimer;
function stopCue() {
  clearInterval(restTimer);
  document.getElementById('workout-cue')?.remove();
}
function focusNext(target = sequence().find(x=>!x.row?.done)) {
  stopCue();
  if (!target) return logSession();
  const card=document.getElementById('move-'+target.it.id);
  if (!card) return;
  card.closest('details').open=true;
  const row=card.querySelectorAll('.check')[target.i];
  view.querySelector('.next-row')?.classList.remove('next-row');
  row?.closest('.set')?.classList.add('next-row');
  row?.focus({preventScroll:true});
  (target.i===0?card:row)?.scrollIntoView({block:'center'});
}
function afterSet(it,i,done) {
  stopCue();
  if (!done) return;
  const order=sequence();
  const thisSet=order.find(s=>s.it===it && s.i===i);
  if (!thisSet) return;
  const partner=order.find(s=>s.block===thisSet.block && s.i===i && !s.row?.done);
  const next=partner || order.find(s=>!s.row?.done);
  const paired=thisSet.block.superset;
  const seconds=it.aero || (paired && partner) ? 0 : it.rest;
  const caption=h('span',{class:'eyebrow'},partner?'Next · No rest':next?'Next set':'All sets complete');
  const clock=h('span',{role:'timer','aria-live':'off'});
  const action=h('button',{class:'cue-target',onclick:()=>focusNext(next)},caption,
    h('strong',{},next ? (next.it.customName || next.it.name)+(next.it.aero?'':' · Set '+(next.i+1)):'Review session'));
  const cue=h('aside',{id:'workout-cue',class:'row',role:'status'},action,clock,
    h('button',{class:'square','aria-label':'Dismiss workout cue',onclick:stopCue},icon('close')));
  view.append(cue);
  if (!seconds) return;
  const until=Date.now()+seconds*1000;
  function tick() {
    const left=Math.max(0,Math.ceil((until-Date.now())/1000));
    clock.textContent=left?Math.floor(left/60)+':'+String(left%60).padStart(2,'0'):'';
    const label=(left?(paired?'Pair complete · Rest':'Rest'):'Rest complete')+(next?' · Next':'');
    if (caption.textContent!==label) caption.textContent=label;
    if (!left) clearInterval(restTimer);
  }
  tick();
  restTimer=setInterval(tick,500);
}

function setRows(it, draft) {
  const rows = (draft[it.id] ||= Array.from({ length: it.sets }, () => ({ w: '', r: '', done: false })));
  const sync = () => setDraft(draft);
  const onlyReps=bodyweight();
  const header=h('div',{class:'set column-labels','aria-hidden':true},h('span',{},'Set'),
    !onlyReps && h('span',{},'Weight · lb'),!onlyReps && h('span'),h('span',{},'Reps'),h('span',{},'Done'));
  return h('div', { class: 'sets'+(onlyReps?' reps-only':'') }, header, rows.map((row, i) => {
    const w = h('input', { type: 'number', inputmode: 'decimal', min: '0', max:'1000', step: 'any', placeholder: it.suggest ? String(it.suggest.weight) : 'lb', value: row.w, 'aria-label': `${it.name} set ${i + 1} weight`, oninput: (e) => { row.w = e.target.value; sync(); } });
    const r = h('input', { type: 'number', inputmode: 'numeric', min: '1', max:'500', step: '1', placeholder: `${it.reps[0]}-${it.reps[1]}`, value: row.r, 'aria-label': `${it.name} set ${i + 1} reps`, oninput: (e) => { row.r = e.target.value; sync(); } });
    const check = h('button', { type: 'button', class: 'check', 'aria-pressed': String(row.done), 'aria-label': `${it.name} set ${i + 1} done`, onclick: () => {
      if (!row.done && (!r.checkValidity() || !w.checkValidity())) {
        const badField=!r.checkValidity()?r:w;
        badField.reportValidity();
        return;
      }
      check.closest('.set')?.classList.remove('next-row');
      row.done = !row.done;
      if (row.done) {
        // Empty fields take the suggestion so one tap is enough when the set went to plan.
        if (!onlyReps && !row.w && it.suggest) row.w = w.value = String(it.suggest.weight);
        if (!row.r) row.r = r.value = String(it.reps[1]);
      }
      check.setAttribute('aria-pressed', String(row.done)); sync(); afterSet(it,i,row.done);
    } }, '✓');
    return h('div', { class: 'set' }, h('span', { class: 'n' }, String(i + 1)), !onlyReps && w, !onlyReps && h('span', { class: 'dim' }, '×'), r, check);
  }));
}

function itemCard(it, draft, superset, preview) {
  const mmss = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  const tags = [it.modeLabel && h('span', { class: 'tag mode' }, it.modeLabel), it.bench && h('span', { class: 'tag' }, `Bench: ${it.bench}`), !it.aero && h('span', { class: 'tag' }, `${superset?'After pair':'Rest'} ${mmss(it.rest)}`), it.straps && h('span', { class: 'tag' }, 'Pilates straps'), it.perSide && h('span', { class: 'tag' }, 'Each side')];
  if (it.aero) {
    const done = !!draft[it.id]?.done;
    const btn = !preview && h('button', { type: 'button', class: 'check wide', 'aria-pressed': String(done), onclick: () => {
      const next = btn.getAttribute('aria-pressed') !== 'true';
      draft[it.id] = { done: next }; setDraft(draft); btn.setAttribute('aria-pressed', String(next)); btn.textContent = next ? '✓ Done' : 'Mark done'; afterSet(it,0,next);
    } }, done ? '✓ Done' : 'Mark done');
    return h('div', { class: 'card',id:'move-'+it.id },
      h('div', { class: 'row between' }, h('h3', {}, it.name), h('span', { class: 'tag mode' }, 'Aero')),
      h('p', { class: 'dim', style: 'margin-top:4px' }, `${it.rounds} rounds · ${it.work}s on, ${it.rest}s off · level ${it.lvl[0]}-${it.lvl[1]}`), btn);
  }
  return h('div', { class: 'card',id:'move-'+it.id },
    h('div', { class: 'row between' }, h('h3', {}, it.customName || it.name), h('span', { class: 'dim' }, `${it.sets} × ${it.reps[0]}-${it.reps[1]}`)),
    it.customName && h('p', {class:'small dim'}, 'Variation of ' + it.name),
    it.swappedFrom && h('p', { class: 'small dim' }, `In for ${it.swappedFrom} today.`),
    it.setup && h('p', { class: 'small dim' }, `${it.setup}.`),
    h('div', { class: 'row wrap', style: 'margin-top:6px;gap:6px' }, tags),
    it.warmup && h('p', { class: 'small dim', style: 'margin-top:8px' }, `Warm up first: ${it.warmup.map((w) => `${w.weight ? `${w.weight} lb` : `${w.pct}%`} × ${w.reps}`).join(', then ')}.`),
    it.target && h('p', { class: `small${it.suggest?.move === 'down' ? ' warn' : ''}`, style: 'margin-top:8px' }, it.suggest ? { up: '↑ ', down: '↓ ', hold: '→ ' }[it.suggest.move] : '', it.target),
    it.last && h('p', { class: 'small dim', style: 'margin-top:2px' }, `Last time (${fmtDate(it.last.date, { month: 'short', day: 'numeric' })}): ${it.last.sets.map((s) => s.weight==null ? s.reps+' reps' : `${s.weight}×${s.reps}`).join(', ')}`),
    !preview && setRows(it, draft),
    it.alts?.length ? h('button', { type: 'button', class: 'link', style: 'margin-top:12px', onclick: () => openSwap(it) }, 'Swap this exercise') : null);
}

// ---------- Swap ----------
const REASONS = [['today', 'Just today'], ['dislike', "Don't like it"], ['pain', 'Pain or injury']];
const REASON_NOTE = {
  today: 'One-off. Nothing changes after today.',
  dislike: 'Noted. If this keeps happening, the app will offer to take it out of your rotation.',
  pain: 'It rests for two weeks and comes back on its own. Do it twice and the app offers to drop it for good.',
};
function openSwap(it) {
  const rows = [getDraft()[it.id] || []].flat();
  if (rows.some(row => row.done)) return toast('Uncheck the completed sets before swapping this exercise.');
  if (rows.some(row => row.w || row.r) && !confirm('Swap this exercise and leave its unchecked numbers out of your log?')) return;
  let reason = 'today';
  const close = closeSheet;
  const draw = () => modal.replaceChildren(h('div', { role: 'dialog', 'aria-modal': 'true', 'aria-label': `Swap ${it.name}` },
    h('h3', {}, `Swap ${it.name}`),
    h('p', { class: 'small dim', style: 'margin:6px 0 10px' }, 'Why?'),
    seg(REASONS, reason, (r) => { reason = r; draw(); }),
    h('p', { class: 'small dim', style: 'margin:8px 0 14px' }, REASON_NOTE[reason]),
    h('p', { class: 'small dim', style: 'margin-bottom:6px' }, 'Do this instead. Same muscle group.'),
    h('div', { class: 'stack' }, it.alts.map((a) => h('button', { type: 'button', class: 'btn', style: 'width:100%;justify-content:space-between', onclick: async () => {
      try { await api('/api/swap', { from: it.key, to: a.key, reason }); close(); await loadState(); await loadSession(); render(); toast(reason === 'pain' ? `${it.name} is resting for two weeks.` : `Swapped to ${a.name}.`); } catch (e) { fail(e); }
    } }, a.name, a.bench ? h('span', { class: 'small dim' }, `Bench: ${a.bench}`) : null))),
    h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn grow', onclick: close }, 'Cancel'))));
  draw(); modal.hidden = false; view.inert = tabsEl.inert = true; modal.querySelector('button')?.focus();
}

function nudgeCards() {
  return S.st.nudges.map((n) => {
    const answer = async (accept) => { try { await api('/api/nudge', { from: n.from, reason: n.reason, accept }); await loadState(); await loadSession(); render(); toast(accept ? 'Done. Rotation updated.' : 'Okay, keeping it.'); } catch (e) { fail(e); } };
    return h('div', { class: 'card stack', style: 'margin-top:10px;border-color:var(--accent)' }, h('p', {}, n.text),
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn small primary grow', onclick: () => answer(true) }, 'Yes, do it'), h('button', { type: 'button', class: 'btn small grow', onclick: () => answer(false) }, 'No, keep it')));
  });
}

function collectSets(draft) {
  const sets = [];
  for (const it of S.session.blocks.flatMap((b) => b.items)) {
    const d = draft[it.id];
    if (!d) continue;
    if (it.aero) { if (d.done) sets.push({ key: it.key, weight: null, reps: it.rounds, mode: 'aero' }); continue; }
    for (const row of d) if (row.done) {
      const weight = bodyweight() || !row.w ? null : Number(row.w), reps = Number(row.r);
      if (!Number.isInteger(reps) || reps < 1 || reps > 500) throw new Error('Enter 1–500 whole reps for ' + it.name + '.');
      if (weight !== null && !(weight >= 0 && weight <= 1000)) throw new Error('Check the weight for ' + it.name + '.');
      sets.push({ key: it.key, weight, reps, mode: it.mode });
    }
  }
  return sets;
}

function logSession() {
  if (view.inert) return;
  stopCue();
  const order = sequence();
  const pending = order.filter(({row})=>row && !row.done && (row.r || row.w));
  const checked = order.filter(({row})=>row?.done);
  const title = pending.length ? 'Review '+pending.length+' unchecked set'+(pending.length===1?'':'s') : 'Review session';
  const value = ({it,i,row}) => h('button',{class:'catalog-row review-row',onclick:()=>{closeSheet();focusNext({it,i});}},
    h('span',{},it.customName || it.name,h('small',{},it.aero?it.rounds+' rounds':
      'Set '+(i+1)+' · '+(row.w?row.w+' lb × ':'')+(row.r?row.r+' reps':'Reps missing'))),icon('edit'));
  const valid = ({row})=>row.r && Number.isInteger(+row.r) && +row.r>0 && +row.r<=500 && +row.w>=0 && +row.w<=1000;
  const canInclude = pending.every(valid);
  const invalid = checked.find(item=>!item.it.aero && !valid(item));
  if (invalid) {
    focusNext(invalid);
    return toast('Check the weight and reps for '+invalid.it.name+' · Set '+(invalid.i+1)+'.');
  }
  const addPending = () => {
    closeSheet();
    if (!canInclude) return focusNext(pending.find(item=>!valid(item)));
    pending.forEach(({row})=>{row.done=true;});
    setDraft(activeDraft);
    render();
    logSession();
  };
  const count = checked.length + ' checked set' + (checked.length===1?'':'s');
  showSheet(title,
    h('p',{class:'small dim'},pending.length ? count+'. These entries contain numbers. Include them, or tap a row to edit it.' :
      checked.length ? count+' will be saved to '+(localMode()?'this browser.':'your log.')+' Tap a set to edit it.' :
      'No sets checked. You can record the whole workout without individual weights or reps.'),
    (pending.length || checked.length) ? h('div',{class:'catalog'},(pending.length?pending:checked).map(value)) : null,
    pending.length ? h('button',{class:'btn primary wide-action',onclick:addPending},canInclude?'Include unchecked sets':'Review missing or invalid numbers') : null,
    (!pending.length || checked.length) ? h('button',{class:'btn wide-action '+(pending.length?'':'primary'),onclick:saveSession},
      !checked.length?'Log without set details':pending.length?'Save only '+count:'Save workout') : null,
    h('button',{class:'quiet-action',onclick:closeSheet},'Keep training'));
}
async function saveSession() {
  closeSheet();
  let saved = false;
  try {
    const sets = collectSets(getDraft());
    const completed = Object.values(getDraft()).flat().filter(row => row.done).length;
    if (sets.length !== completed) throw new Error('The workout changed. Review your checked sets before logging.');
    view.inert = tabsEl.inert = true;
    await flush();
    const result=await api('/api/log',{day:S.st.today,revision:S.st.live.revision,kind:S.session.kind,minutes:S.minutes,effort:S.session.effort,sets});
    saved = true;
    leaveManual();
    alternatives.clear();
    activeDraft={};
    await refresh();
    render();
    window.scrollTo(0,0);
    const c=result.celebration;
    const records=c?.records || [];
    const summary=[];
    if (c?.sets) summary.push(c.sets+(c.sets===1?' set':' sets'));
    if (c?.volume) summary.push(Math.round(c.volume).toLocaleString()+' lb volume');
    const intervals=sets.filter(x=>x.mode==='aero').reduce((n,x)=>n+x.reps,0);
    if (intervals) summary.push(intervals+' Aero rounds');
    showSheet('Workout complete',
      h('div',{class:'success-mark row'},icon('check'),summary.join(' · ') || 'Session saved'),
      h('p',{},S.st.week.done===1?'Your first workout this week is in the log.':S.st.week.done+' workouts logged this week.'),
      records.length>0 && h('div',{class:'personal-bests stack'},h('span',{class:'eyebrow'},'Personal best'+(records.length===1?'':'s')),
        records.map(r=>h('p',{},r))),
      h('div',{class:'coach-next'},h('span',{class:'eyebrow'},'Up next'),h('p',{},S.session.title+' · '+S.minutes+' min'),
        !localMode() && c?.next && h('p',{class:'small dim'},c.next)),
      h('button',{class:'btn primary wide-action',onclick:closeSheet},'See next plan'),
      h('button',{class:'quiet-action',onclick:()=>{closeSheet(); show('history');}},'View history'));
  } catch (e) {
    if (e instanceof AuthError) return;
    view.inert=tabsEl.inert=false;
    if (!saved) return fail(e);
    view.replaceChildren(h('section',{class:'card stack'},h('h3',{},'Workout saved'),
      h('p',{},'Unable to load the next plan.'),h('button',{class:'btn',onclick:()=>boot()},'Reload plan')));
  }
}
function closeSheet() {
  modal.hidden = true;
  modal.replaceChildren();
  view.inert = tabsEl.inert = false;
}
function showSheet(label, ...children) {
  const close = h('button', { class: 'square', 'aria-label': 'Close', onclick: closeSheet }, icon('close'));
  const sheet = h('div', { role: 'dialog', 'aria-modal': 'true', 'aria-label': label },
    h('div', { class: 'row between' }, h('h3', {}, label), close), ...children);
  view.inert = tabsEl.inert = true;
  modal.replaceChildren(sheet);
  modal.hidden = false;
  close.focus();
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !modal.hidden && !modal.querySelector('[aria-busy=true]')) closeSheet();
});

async function openLibrary() {
  const rows = h('div',{class:'catalog'});
  const info = h('p',{class:'small dim'}, 'Create and edit your moves in the Tonal app under Custom → Moves. Your saved variations keep their own history.');
  showSheet('Custom Moves',info,rows);
  if (!S.st.tonal.configured) return;
  rows.textContent = 'Reading your library…';
  try {
    const p = await api('/api/tonal/library?refresh=1');
    const custom = p.movements.filter(m => m.custom);
    rows.replaceChildren(...custom.map(m => h('div',{class:'catalog-row'},m.name)));
    if (!custom.length) rows.textContent = 'No Custom Moves returned by Tonal yet.';
  } catch(e) { rows.textContent = e.message; }
}

function tonalHandoff(handoff) {
  const result = handoff.status === 'completed' && handoff.result;
  const feedback = h('p',{id:'tonal-feedback',class:'small dim',role:'status'});
  const dismiss = h('button',{id:'dismiss-tonal',class:result?'btn primary launch':'quiet-action',onclick:() => update('dismiss')},
    result ? 'See next plan' : 'Back to planning');

  async function update(action) {
    if (view.inert) return;
    const checking = action === 'sync';
    feedback.classList.remove('warn');
    feedback.textContent = checking ? 'Checking Tonal…' : 'Loading plan…';
    view.inert = tabsEl.inert = true;
    try {
      await api('/api/tonal/' + action, checking ? {} : {key:handoff.key});
      await refresh();
      render();
      const current = S.st.tonal.handoff;
      const status = view.querySelector('#tonal-feedback');
      if (checking && status && current?.key === handoff.key && current.status === 'sent') {
        status.textContent = 'No new results yet. Check again after you finish on Tonal.';
      } else {
        window.scrollTo(0, 0);
      }
    } catch (e) {
      if (e instanceof AuthError) return;
      feedback.classList.add('warn');
      feedback.textContent = (checking ? 'Couldn’t check results. ' : 'Couldn’t load the plan. ') + e.message;
    } finally {
      view.inert = tabsEl.inert = false;
    }
  }

  const header = h('div',{class:'row between date'},result ? 'Imported from Tonal' : 'Saved to Tonal',connection());
  if (result) {
    const metrics = [result.sets + (result.sets === 1 ? ' set' : ' sets')];
    if (result.minutes) metrics.push(result.minutes + ' min');
    metrics.push('Saved to History');
    return h('section',{id:'tonal-handoff',class:'brief'},
      header,
      h('h1',{},result.headline),
      h('p',{class:'dim'},metrics.join(' · ')),
      h('div',{class:'card result-detail'},
        h('div',{class:'eyebrow'},handoff.workout),
        h('p',{},result.detail),
        result.next && h('div',{class:'coach-next'},h('div',{class:'eyebrow'},'Next time'),h('p',{},result.next))),
      feedback, dismiss,
      h('button',{class:'quiet-action',onclick:() => show('history')},'View history'));
  }
  return h('section',{id:'tonal-handoff',class:'brief'},
    header,
    h('h1',{},'Ready on Tonal'),
    h('p',{},'On your trainer, open ',h('strong',{},'Custom'),' and select this workout.'),
    h('div',{class:'card trainer-card'},
      h('img',{src:'trainer.png',alt:''}),
      h('div',{},h('strong',{},handoff.title),h('p',{class:'dim'},handoff.workout + ' · ' + handoff.minutes + ' min'))),
    h('h3',{},'Tonal records your sets.'),
    h('p',{class:'dim'},handoff.autoSync ?
      'You can close Lock In. Your results will appear here after the next sync.' :
      'Come back here when you finish to bring your results into History.'),
    feedback,
    h('button',{id:'check-tonal',class:'btn primary launch',onclick:() => update('sync')},'Check for results'),
    dismiss,
    h('p',{class:'small dim dismiss-note'},'Going back hides this screen on all devices. Your workout stays on Tonal.'));
}

function reviewPrescription(it) {
  if (it.aero) return it.rounds + ' rounds · ' + it.work + 's on, ' + it.rest + 's off';
  const sets = it.sets + ' × ' + it.reps.join('–') + ' reps' + (it.perSide ? ' each side' : '');
  const warmup = it.warmup?.length ? it.warmup.length + (it.warmup.length === 1 ? ' warmup' : ' warmups') : null;
  return [warmup,sets,it.modeLabel,it.bench].filter(Boolean).join(' · ');
}

async function openTonalPush() {
  if (view.inert || !previewing() || S.st.tonal.handoff) return;
  const {kind,effort,blocks} = S.session;
  const minutes = S.minutes;
  const status = h('p',{class:'small dim',role:'status'},'Checking your Tonal library…');
  showSheet('Review for Tonal',status);
  try {
    await flush();
    if (!status.isConnected) return;
    const day = S.st.today, revision = S.st.live.revision;
    const p = await api(`/api/tonal/preview?kind=${kind}&minutes=${minutes}&effort=${effort || 'normal'}`);
    if (!status.isConnected) return;
    const matches = new Map(p.items.map(i => [i.key, i.match]));
    const reviewed = Object.fromEntries(p.items.map(i => [i.key, i.match?.id]));
    const ids = Object.values(reviewed).map(String);
    // A long Aero session can deliberately repeat a timed move in later blocks.
    const keys = new Set(blocks.flatMap(b => b.items.map(i => i.key)));
    const changed = p.items.some(item => !keys.has(item.key));
    let ready = !changed && keys.size > 0;
    const rows = blocks.flatMap((block,b) => block.items.map((it,i) => {
      const match = matches.get(it.key);
      const issue = !match?.exact || match.id == null ? 'Unavailable' :
        ids.indexOf(String(match.id)) !== ids.lastIndexOf(String(match.id)) ? 'Duplicate move' : '';
      if (issue) ready = false;
      const number = String(b + 1) + (block.superset ? String.fromCharCode(65+i) : '');
      return h('li',{class:'catalog-row tonal-move'},
        h('span',{class:'block-no'},number),
        h('div',{},h('strong',{},match?.exact ? match.name : it.customName || it.name),
          h('p',{class:'dim'},reviewPrescription(it)),
          issue && h('span',{class:'warn'},issue)),
        issue && it.alts?.length > 0 && h('button',{class:'link small',onclick:() => openSwap(it)},'Swap'));
    }));
    const edit = h('button',{class:'quiet-action',onclick:closeSheet},'Edit plan');
    const send = h('button',{id:'save-tonal',class:'btn primary wide-action',disabled:!ready,onclick:save},'Save to Tonal');
    status.textContent = changed ? 'Your plan changed. Return to Today and review it again.' :
      ready ? 'Start this workout and set resistance on your trainer under Custom.' :
      'Swap flagged moves or add missing ones under Custom → Moves in the Tonal app. Then review again.';
    if (!ready) status.classList.add('warn');
    showSheet(p.title, h('ol',{class:'catalog tonal-list',tabindex:'0','aria-label':'Exercises in order'},rows), status, send, edit);

    async function save() {
      if (!ready || send.disabled || !send.isConnected) return;
      const dialog = send.closest('[role=dialog]');
      const close = dialog.querySelector('.square');
      send.disabled = edit.disabled = close.disabled = true;
      dialog.setAttribute('aria-busy','true');
      send.textContent = 'Saving…';
      try {
        const saved = await api('/api/tonal/push',{kind,minutes,effort,reviewed,day,revision});
        if (!send.isConnected) return;
        // Keep a confirmed save visible even if the follow-up refresh goes offline.
        S.st.tonal.handoff = saved.handoff;
        leaveManual();
        closeSheet();
        render();
        window.scrollTo(0,0);
        view.inert = tabsEl.inert = true;
        try {
          await refresh();
          render();
        } catch (e) { fail(e); }
        finally { view.inert = tabsEl.inert = false; }
      } catch (e) {
        if (!send.isConnected) return;
        // A lost response may follow a successful save. Read before allowing another review.
        try {
          await refresh();
          if (!send.isConnected) return;
          render();
          if (S.st.tonal.handoff) {
            closeSheet();
            window.scrollTo(0,0);
            return;
          }
        } catch { /* Keep the original error and do not retry the write. */ }
        send.remove();
        edit.disabled = close.disabled = false;
        dialog.removeAttribute('aria-busy');
        status.classList.add('warn');
        status.textContent = e.status ? e.message : 'Save unconfirmed. Check Custom on Tonal before trying again.';
        edit.focus();
      }
    }
  } catch (e) {
    status.classList.add('warn');
    status.textContent=e.message;
  }
}

function editProfile(first=false) {
  const info=S.profile;
  const guided=first===true;
  showSheet('Personalize your plan',
    h('p',{class:'small dim'},'Choose your usual training setup. You can change the time and effort on Today.'),
    profileForm(info.profile,async settings=>{
      S.profile=await api('/api/profile',settings);
      alternatives.clear();
      await refresh();
      closeSheet();
      render();
      if (guided && !S.st.tonal.configured && !bodyweight()) welcomeTonal();
      else toast('Preferences saved. Your plan is ready.');
    },guided?'Build my plan':'Save preferences'),
    guided && h('button',{class:'quiet-action',onclick:closeSheet},'Use defaults for now'));
}

function profileSettings() {
  if (!S.profile) return null;
  const {name,profile}=S.profile;
  return h('button',{class:'card library-entry row between',onclick:()=>editProfile()},
    h('span',{},h('strong',{},name || 'Training profile'),h('span',{class:'small dim'},profileSummary(profile)),
      h('span',{class:'profile-edit'},'Edit training preferences')),icon('arrow'));
}
function recapCard() {
  const r=S.profile?.recap;
  if (!r?.workouts) return null;
  return h('section',{class:'recovery coach'},
    h('div',{class:'row between wrap'},h('h3',{},'Your training so far'),h('span',{class:'eyebrow'},S.profile.name)),
    h('dl',{},[['Workouts',r.workouts],['Sets',r.sets],['Active weeks',r.totalWeeks?r.activeWeeks+' / '+r.totalWeeks:r.activeWeeks]]
      .map(([key,n])=>h('div',{},h('dt',{},key),h('dd',{},n.toLocaleString())))),
    h('ul',{},r.highlights.map(t=>h('li',{},t))),
    h('div',{class:'coach-next'},h('span',{class:'eyebrow'},'Next workout'),h('p',{},r.next)),
    h('button',{class:'link',onclick:()=>{closeSheet();show('today');}},'Open plan ',icon('arrow')));
}

function inviteControls(separate=false) {
  const name = h('input',{required:true,maxlength:40,placeholder:'First name or nickname',autocomplete:'off'});
  const result = h('div',{class:'invite-result','aria-live':'polite'});
  const create = h('button',{class:'btn primary wide-action'},separate?'Create private invite':'Get pairing code');
  return h('form',{class:'stack',onsubmit:async e=>{
    e.preventDefault();
    create.disabled=true;
    try {
      const data = separate ? await api('/api/profiles',{name:name.value.trim()}) : await api('/api/devices/code',{});
      if (!create.isConnected) return;
      name.disabled=true;
      result.replaceChildren(
        data.qr ? h('img',{alt:'Scan with the new device camera',src:'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(data.qr)}) : '',
        h('div',{class:'pair-code'},data.code),
        h('p',{class:'small dim'},data.qr ? 'Scan or enter this code within five minutes. It works once.' : 'Enter these digits within five minutes. They work once.'));
      setTimeout(()=>{result.textContent='Code expired.';create.disabled=false;name.disabled=false;},300000);
    } catch(e) { result.textContent=e.message; create.disabled=false; }
  }},separate && h('label',{class:'field'},h('span',{},'New profile name'),name),create,result);
}
function inviteProfile() {
  showSheet('Invite someone',
    h('p',{},'Create a separate private log on this server. The recipient pairs their own device and can connect their own Tonal account.'),
    h('p',{class:'small dim'},'They won’t have access to your profile or history. Show them this code privately. Generating it replaces your previous unused invite.'),
    inviteControls(true));
}
async function devices() {
  try {
    const list=await api('/api/devices');
    showSheet('Paired devices',
      h('p',{class:'notice'},'For your devices only. Each device can see and edit this log, including personal readings.'),
      h('p',{class:'small dim'},'A new code replaces your previous unused invite.'),inviteControls(),
      h('div',{class:'catalog'},list.map(d => h('div',{class:'row between catalog-row'},h('span',{},d.name,d.current ? ' · This device' : '',h('br'),new Date(d.created).toLocaleDateString()),
        h('button',{class:'link',onclick:async () => {
          if (!confirm('Disconnect ' + d.name + '? A new pairing code will be required.')) return;
          try {
            await api('/api/devices/revoke',{id:d.id});
            if (d.current) { clearSession(); location.reload(); } else await devices();
          } catch(e) { fail(e); }
        }},'Disconnect')))));
  } catch(e) { fail(e); }
}

function welcomeTonal() {
  showSheet('Your plan is ready',
    h('p',{},'Already train on Tonal? Import completed workouts to see your past lifts and personalize your next session.'),
    tonalSetup(),h('button',{class:'quiet-action',onclick:closeSheet},'Continue with manual logging'));
}
function progressText(progress) {
  return progress.total ? 'Importing Tonal workouts · '+progress.done+' of '+progress.total : 'Finding your Tonal workouts…';
}
function tonalSetup() {
  const progress=S.profile?.progress;
  if (progress?.phase==='syncing') return h('p',{class:'import-status',role:'status'},progressText(progress));
  return h('div',{class:'stack'},
    !S.st.tonal.configured && h('p',{class:'small dim'},'Import completed workouts and your movement library. You’ll see a recap in History.'),
    h('button',{class:'btn wide-action '+(S.st.tonal.configured?'':'primary'),onclick:connectTonal},
      S.st.tonal.configured?'Reconnect Tonal':'Connect Tonal'),
    progress?.phase==='ready' && h('button',{class:'link',onclick:()=>show('history')},'See training recap ',icon('arrow')));
}
function connectTonal() {
  if (location.protocol!=='https:') {
    showSheet('Use a secure connection',
      h('p',{},'Open the HTTPS address of your paired server to connect Tonal. Manual logging is available here.'),
      h('button',{class:'btn wide-action',onclick:closeSheet},'Continue manually'));
    return;
  }
  const email=h('input',{type:'email',required:true,maxlength:320,autocapitalize:'off',autocomplete:'username'});
  const password=h('input',{type:'password',required:true,maxlength:1024,autocomplete:'current-password'});
  const status=h('p',{class:'small warn',role:'alert'});
  const submit=h('button',{class:'btn primary wide-action'},'Connect and import');
  showSheet('Connect Tonal',
    h('p',{},'Sign in with your Tonal app account. We’ll check your movement library, then import your workout history.'),
    h('p',{class:'notice small'},'This unofficial connection sends your login through this private server. It saves access tokens and workout data. It does not save your password. Only continue if you trust this server.'),
    h('form',{class:'stack',onsubmit:async e=>{
      e.preventDefault();
      submit.disabled=true; submit.textContent='Checking account…'; status.textContent='';
      try {
        const result=await api('/api/tonal/connect',{email:email.value.trim(),password:password.value});
        if (!S.st) return;
        S.st.tonal.configured=true;
        S.profile.progress={phase:'syncing',done:0,total:0};
        if (submit.isConnected) {
          showSheet('Tonal connected',
            h('p',{},result.count+' movements verified. You can keep using Lock In while your history imports.'),
            tonalSetup(),h('button',{class:'btn wide-action',onclick:closeSheet},'Continue'));
        }
        render();
        watchImport();
      } catch(e) { status.textContent=e.message; submit.disabled=false; submit.textContent='Try again'; }
      finally { password.value=''; }
    }},h('label',{class:'field'},h('span',{},'Tonal email'),email),
      h('label',{class:'field'},h('span',{},'Tonal password'),password),status,submit),
    h('button',{class:'quiet-action',onclick:closeSheet},'Use manual logging'));
}
let importTimer;
function watchImport() {
  clearTimeout(importTimer);
  const scope=S.st.scope;
  importTimer=setTimeout(async()=>{
    if (!S.st || S.st.scope!==scope || localMode()) return;
    try {
      const profile=await api('/api/profile');
      if (!S.st || S.st.scope!==scope) return;
      S.profile=profile;
      if (profile.progress.phase==='syncing') {
        document.querySelectorAll('.import-status').forEach(el=>{el.textContent=progressText(profile.progress);});
        watchImport();
        return;
      }
      S.history=null;
      const complete=profile.progress.phase==='ready';
      const notice=complete?'Your Tonal history is ready.':'Import paused. Check Tonal in Setup.';
      const reviewing=Boolean(modal.querySelector('.import-status'));
      if (!pendingDraft && !saving && !writes && (reviewing || (!editing() && !window.lockInWorkoutActive()))) {
        await refresh();
        await show(S.tab,false);
      }
      if (reviewing && modal.querySelector('.import-status')) {
        showSheet(complete?'Import complete':'Import paused',
          (complete && recapCard()) || h('p',{},complete?'No completed workouts were found yet. You can log your first session on Today.':notice),
          h('button',{class:'btn wide-action',onclick:()=>{closeSheet();show(complete?'history':'setup');}},complete?'View history':'Review connection'));
      } else toast(notice);
    } catch(e) {
      if (!(e instanceof AuthError)) {
        document.querySelectorAll('.import-status').forEach(el=>{el.textContent='Checking connection…';});
        if (S.st?.scope===scope) watchImport();
      }
    }
  },1800);
}

// ---------- History ----------
function renderHistory() {
  const list = S.history || [];
  return [
    h('div', { class: 'top' }, h('h1', {}, 'History')),
    recapCard(),
    weeklyCoach(),
    !list.length && h('div', {class:'card stack'}, h('h3',{},'Your first workout goes here'),
      h('p',{class:'small dim'},localMode()?'Log sets on Today to keep a record in this browser.':'Record your sets on Today or import completed Tonal workouts from Setup.'),
      h('button',{class:'btn',onclick:()=>show('today')},'Open today’s plan')),
    list.map((s) => h('div', { class: 'card' },
      h('div', { class: 'row between' }, h('h3', {}, s.title || 'Workout'), h('span', { class: 'tag' }, s.source === 'tonal' ? 'Tonal' : 'Logged')),
      h('p', { class: 'small dim', style: 'margin-top:2px' }, [fmtDate(s.date), s.duration_s ? `${Math.round(s.duration_s / 60)} min` : s.minutes ? `${s.minutes} min` : null, s.volume ? `${Math.round(s.volume).toLocaleString()} lb volume` : null].filter(Boolean).join(' · ')),
      s.moves.length ? h('div', { class: 'moves' }, s.moves.map((m) => h('div', {}, m.custom && h('span', {class:'tag mode'}, 'Custom'), ` ${m.name} · `, m.sets[0].reps === null ? 'done' : m.sets.map((t) => (t.weight === null ? `${t.reps}` : `${t.weight}×${t.reps}`)).join(', ')))) : null,
      h('button', { type: 'button', class: 'link', style: 'margin-top:8px', onclick: async () => {
        if (!confirm('Delete this session?')) return;
        try { await api('/api/sessions/delete', { id: s.id }); await refresh(); await show('history'); } catch (e) { fail(e); }
      } }, 'Delete'))),
  ];
}

// ---------- Body ----------
function metric(label, m, digits = 1) {
  if (!m) return null;
  const delta = (d, span) => (d === null || d === undefined ? null : `${d > 0 ? '+' : ''}${d} in ${span}`);
  const sub = [delta(m.d7, '7d'), delta(m.d30, '30d')].filter(Boolean).join(' · ');
  return h('div', { class: 'card metric', style: 'margin:0' }, h('p', { class: 'small dim' }, label),
    h('p', {}, h('span', { class: 'v' }, Number(m.value).toFixed(Number.isInteger(m.value) ? 0 : digits)), m.unit && h('span', { class: 'u' }, m.unit)),
    sub && h('p', { class: 'small dim' }, sub));
}

function renderBody() {
  const b = S.st.body, f = S.st.ha.fields;
  const cards = b ? ['weight','bodyfat','muscle'].map((k) => metric(f[k], b[k])).filter(Boolean) : [];
  const st = S.strength;
  const kind = h('select', {}, ['GLP-1', 'TRT'].map((k) => h('option', {}, k)));
  const dose = h('input', { type: 'text', placeholder: 'e.g. 2.5 mg', maxlength: '60' });
  const date = h('input', { type: 'date', value: S.st.today, max: S.st.today });
  return [
    h('div', { class: 'top' }, h('h1', {}, 'Body')),
    recoveryPanel(true),
    !S.st.recovery?.source && h('section',{class:'card stack'},h('h3',{},'How recovery works'),
      h('p',{class:'small dim'},'Fresh Oura or Withings readings can suggest a shorter or easier session. Without a reading, your recent training still counts. Choose Easy day on Today whenever you need it.'),
      h('button',{class:'link',onclick:()=>show('setup')},'Open recovery setup')),
    loadPanel(),

    S.st.bodyError && h('div', { class: 'card bad' }, S.st.bodyError),
    S.st.ha.configured && !cards.length && !S.st.bodyError && !S.st.recovery?.source && h('div', { class: 'card dim' }, 'Connected, but no readings yet. Set the entity IDs in Setup.'),
    cards.length ? h('div', { class: 'metrics' }, cards) : null,
    b?.errors?.length ? h('p', { class: 'small warn', style: 'margin-top:8px' }, b.errors.join(' · ')) : null,
    st && h('h2', {}, 'Tonal strength score'),
    st && h('div', { class: 'metrics' }, [['Overall', st.overall], ['Upper', st.upper], ['Lower', st.lower], ['Core', st.core]].map(([l, v]) => (v === null ? null : metric(l, { value: v, unit: '' })))),
    h('h2', {}, 'Shot log'),
    h('div', { class: 'card stack' },
      h('div', { class: 'row' }, h('label', { class: 'field', style: 'flex:1' }, h('span', {}, 'Type'), kind), h('label', { class: 'field', style: 'flex:1' }, h('span', {}, 'Dose'), dose)),
      h('label', { class: 'field' }, h('span', {}, 'Date'), date),
      h('button', { type: 'button', class: 'btn', style: 'width:100%', onclick: async () => {
        try { await api('/api/shots', { kind: kind.value, dose: dose.value, date: date.value }); await loadState(); render(); toast('Shot logged.'); } catch (e) { fail(e); }
      } }, 'Add shot')),
    S.st.shots.length ? h('div', { class: 'card list', style: 'margin-top:10px' }, S.st.shots.map((x) => h('div', { class: 'row between' },
      h('span', {}, h('b', {}, x.kind), x.dose ? ` · ${x.dose}` : '', h('span', { class: 'dim small' }, ` · ${fmtDate(x.date)}`)),
      h('button', { type: 'button', class: 'link', 'aria-label': `Remove ${x.kind} shot from ${x.date}`, onclick: async () => { try { await api('/api/shots/delete', { id: x.id }); await loadState(); render(); } catch (e) { fail(e); } } }, 'Remove')))) : null,
  ];
}

// ---------- Setup ----------
function renderSetup() {
  if (localMode()) return [
    h('div',{class:'top'},h('h1',{},'Setup')),
    profileSettings(),
    h('h2',{},'This browser only'),
    h('section',{class:'card stack'},h('h3',{},'Your local log'),
      h('p',{class:'small dim'},'Your preferences, active sets and history are saved in this browser. Clearing site data erases them. Anyone with access to this browser can open the log.'),
      h('button',{class:'btn',onclick:()=>show('history')},'View history')),
    h('h2',{},'Sync and recovery'),
    h('section',{class:'card stack'},h('h3',{},'Pair a private log'),
      h('p',{class:'small dim'},'Pair to use Tonal history and recovery readings across your devices. Your browser log stays here and is never uploaded or merged.'),
      h('div',{class:'stack'},
        h('button',{class:'btn wide-action',onclick:()=>offerPairing()},'Pair this device'),
        h('button',{class:'quiet-action',onclick:async()=>{
          try {
            await flush();
            leaveBrowserLog();
            location.reload();
          } catch(e) {fail(e);}
        }},'Return to server log'))),
  ];
  const t = S.st.tonal, ha = S.st.ha;
  const inputs = {};
  const when = (ms) => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const syncBtn = h('button', { type: 'button', class: 'btn', style: 'width:100%', onclick: async () => {
    syncBtn.disabled = true; syncBtn.textContent = 'Syncing...';
    try { const r = await api('/api/tonal/sync', {}); await refresh(); render(); toast(r.imported ? `Imported ${r.imported} workout${r.imported === 1 ? '' : 's'}.` : 'Already up to date.'); }
    catch (e) { fail(e); try { await loadState(); } catch {} if (S.st) render(); }
  } }, 'Sync Tonal now');
  return [
    h('div', { class: 'top' }, h('h1', {}, 'Setup')),
    profileSettings(),
    localShortcut(),
    S.st.paired && h('div',{class:'actions'},h('button',{class:'btn grow',onclick:devices},'Paired devices'),
      S.profile?.owner && h('button',{class:'btn grow',onclick:inviteProfile},'Invite someone')),
    h('h2', {}, 'Tonal · Unofficial API'),
    h('div', { class: 'card stack' },
      S.st.paired && tonalSetup(),
      S.profile?.progress?.phase==='syncing' ? null : !t.configured ? (!S.st.paired && h('p',{class:'dim'},'Open Connect Tonal.command on the host Mac. Once connected, sync here to import workouts.')) : [
        h('p', {}, t.status ? (t.status.ok ? `Last sync ${when(t.status.at)}. Imported ${t.status.imported}.` : h('span', { class: 'bad' }, `Last sync failed ${when(t.status.at)}: ${t.status.error}`)) : 'Tonal is configured. Run a sync to check the connection.'),
        h('button', { class:'btn', onclick:async e => {
          const button = e.currentTarget;
          button.disabled = true; button.textContent = 'Checking…';
          try {
            const r = await api('/api/tonal/check');
            button.textContent = 'Connected · ' + r.count + ' movements · ' + r.custom + ' custom';
          } catch (err) { button.textContent = 'Check connection'; fail(err); }
          button.disabled = false;
        } }, 'Check connection'),
        syncBtn,
        h('p', { class: 'small dim' }, 'This uses Tonal\'s private app API. It is unofficial and can stop working when Tonal changes things. Manual logging always works.')]),
    t.configured && h('h2', {}, 'Exercise library'),
    t.configured && h('button', { class:'card library-entry row between', onclick:openLibrary },
      h('span', {}, h('strong', {}, 'Custom Moves'), h('span', {class:'small dim'}, 'View saved moves from the Tonal app.')), icon('arrow')),
    h('h2', {}, 'Recovery · Home Assistant'),
    h('div', { class: 'card stack' },
      h('p',{class:'small dim'},'Oura readiness and sleep guide suggested effort and time. Withings fills in when Oura is unavailable. You can always change the plan on Today.'),
      ha.viaSsh && h('p', { class:'dim' }, ha.viaSnapshot ? 'The server refreshes Oura and Withings every 10 minutes. Sensor IDs are managed on the server.' : 'Selected sensors are read through HAent. The administrator sets these sensor IDs.'),
      ha.configured && h('button', { class:'btn', onclick:() => show('body') }, 'Oura & Withings readings'),
      !ha.configured && h('p', { class:'dim' }, S.profile?.owner===false ? 'Home Assistant readings stay with the host’s profile. Your training history still informs your plan.' : 'Home Assistant is not connected yet.'),
      !ha.configured && S.profile?.owner!==false && h('details',{class:'reason'},h('summary',{},'Host instructions',icon('down')),h('p',{class:'small dim'},'Set HA_URL and HA_TOKEN in the server .env file, restart, then add sensor IDs here.')),
      ha.configured && Object.entries(ha.fields).filter(([k]) => !ha.viaSsh || ha.entities[k]).map(([k, label]) => h('label', { class: 'field' }, h('span', {}, `${label} entity ID`),
        (inputs[k] = h('input', { type: 'text', value: ha.entities[k] || '', readonly: ha.viaSsh, placeholder: 'sensor.…', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false' })))),
      ha.configured && !ha.viaSsh && h('button', { type: 'button', class: 'btn', style: 'width:100%', onclick: async () => {
        try { await api('/api/settings/ha', Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value]))); await loadState(); render(); toast('Saved.'); } catch (e) { fail(e); }
      } }, 'Save entity IDs')),
    !bodyweight() && h('h2', {}, 'Exercise preferences'),
    !bodyweight() && h('div', { class: 'card stack' },
      h('p', { class: 'small dim' }, 'Go-to = the default pick. Skip = out of rotation. Muscle groups can\'t be dropped: if you skip everything in one, the app still picks something.'),
      S.st.groups.map((g) => h('div', {}, h('p', { class: 'small dim', style: 'margin:6px 0' }, g.label), g.moves.map((m) => h('label', { class: 'row between', style: 'padding:4px 0' }, h('span', {}, m.name),
        h('select', { style: 'min-height:40px;border-radius:10px;border:1px solid var(--line);background:var(--bg);padding:0 8px', 'aria-label': `${m.name} preference`, onchange: async (e) => { try { await api('/api/prefs', { key: m.key, pref: e.target.value }); await refresh(); } catch (err) { fail(err); } } },
          [['favorite', 'Go-to'], ['normal', 'Normal'], ['avoid', 'Skip']].map(([v, l]) => h('option', { value: v, selected: m.pref === v }, l)))))))),
    S.st.benched.length ? h('h2', {}, 'Resting an injury') : null,
    S.st.benched.length ? h('div', { class: 'card list' }, S.st.benched.map((b) => h('div', { class: 'row between' }, h('span', {}, b.name, h('span', { class: 'dim small' }, ` · back ${fmtDate(b.until, { month: 'short', day: 'numeric' })}`)),
      h('button', { type: 'button', class: 'link', onclick: async () => { try { await api('/api/benched/clear', { key: b.key }); await refresh(); render(); } catch (e) { fail(e); } } }, 'It\'s fine now')))) : null,
    S.profile?.owner!==false && h('h2', {}, 'Your data'),
    S.profile?.owner!==false && h('div', { class: 'card dim' }, 'Workout and Home Assistant data are available at ', h('a', { href: '/api/v1', style: 'color:var(--accent)' }, '/api/v1'), '. Apple Health zone totals stay private to paired devices. For scripts and Home Assistant, set API_TOKEN on the server. Details are in API.md.'),
    h('h2', {}, 'On your phone'),
    h('div', { class: 'card dim' }, 'Open this page in Safari, tap Share, then Add to Home Screen. It opens full screen like an app.'),
  ];
}

// ---------- shell ----------
function clearSession() {
  sessionVersion++;
  clearTimeout(importTimer);
  clearTimeout(toastTimer);
  toastEl.hidden=true; toastEl.replaceChildren();
  leaveManual();
  S.st = S.session = S.profile = S.history = S.strength = null;
  S.tab='today';
  conflict=false;
  pendingDraft=null;
  activeDraft={};
  alternatives.clear();
  closeSheet();
  tabsEl.replaceChildren();
}

async function useBrowser(profile) {
  if (pendingDraft || saving) await flush();
  const adapter = await browserLog(profile);
  clearSession();
  localRequest = adapter;
  await boot();
}
function localShortcut() {
  if (!hasBrowserLog() || localMode()) return null;
  return h('button',{class:'link',onclick:()=>useBrowser().catch(fail)},'Open separate browser log');
}
async function login(credentials) {
  if (localMode()) {
    const previous=await fetch('/api/profile',{cache:'no-store'});
    if (previous.ok) throw new Error('This browser is already paired. Return to your server log and disconnect this device before using a different invite.');
    if (previous.status!==401) throw new Error('Unable to check pairing. Try again in a moment.');
  }
  await api('/api/login',credentials);
  leaveBrowserLog();
  clearSession();
  localRequest=null;
  invite=null;
  await boot(true);
}
function offerPairing() {
  if (pendingDraft || saving) return flush().then(offerPairing).catch(fail);
  clearSession();
  const code=invite;
  invite=null;
  onboarding(view,{code,login,existing:true,local:useBrowser,returnToLog:()=>boot()});
}
function renderLogin(paired) {
  clearSession();
  if (paired) {
    const code=invite;
    invite=null;
    onboarding(view,{code,login,local:useBrowser,existing:hasBrowserLog()});
    return;
  }
  view.dataset.tab='login';
  const pw = h('input', { type: 'password', autocomplete: 'current-password', 'aria-label': 'Password' });
  view.replaceChildren(h('form', { class: 'card stack', style: 'margin-top:20vh', onsubmit: async (e) => {
    e.preventDefault();
    try { await login({password:pw.value}); } catch (err) { toast(err.message); }
  } }, h('h1', {}, 'Lock In'), h('label', { class: 'field' }, h('span', {}, 'Password'), pw), h('button', { class: 'btn primary', style: 'width:100%' }, 'Unlock')));
}

function render() {
  stopCue();
  clearInterval(timerInterval);
  if (manualPlan && (manualPlan !== draftKey() || (S.st.tonal.handoff && !hasEntries(activeDraft)))) leaveManual();
  tabsEl.classList.toggle('local',localMode());
  const tabs = TABS.filter(([id]) => !localMode() || id!=='body');
  tabsEl.replaceChildren(brand(), ...tabs.map(([id, label]) => h('button', { type: 'button', 'aria-current': S.tab === id ? 'page' : null, onclick: () => show(id) }, icon(id), label)));
  const body = { today: renderToday, history: renderHistory, body: renderBody, setup: renderSetup }[S.tab]();
  view.dataset.tab = S.tab;
  view.replaceChildren(...[body].flat(3).filter(Boolean));
}

async function show(tab, scroll = true) {
  S.tab = tab;
  try {
    if (tab === 'history' && !S.history) S.history = (await api('/api/history')).sessions;
    if (tab === 'body' && S.st.tonal.configured && !S.strength) api('/api/tonal/strength').then((s) => { S.strength = s; if (S.tab === 'body') render(); }).catch(() => {});
  } catch (e) { fail(e); }
  if (!S.st) return;
  render(); if (scroll) window.scrollTo(0, 0);
}

async function boot(firstPair=false) {
  try {
    if (browserMode() && !localRequest) localRequest=await browserLog();
    if (localMode() && invite!=null) return offerPairing();
    await loadState();
    await loadSession();
    render();
    window.scrollTo(0,0);
    if (invite!=null) { invite=null; toast('Already paired. Your existing log is open.'); }
    if (firstPair && S.profile && !S.profile.profile.completed) editProfile(true);

  } catch (e) {
    if (!(e instanceof AuthError)) view.replaceChildren(
      h('div',{class:'card stack'},h('h3',{},'Unable to open your log'),h('p',{class:'small warn'},e.message),
        h('button',{class:'btn',onclick:()=>boot()},'Try again'),
        browserMode() && h('button',{class:'link',onclick:()=>{leaveBrowserLog();location.reload();}},'Return to server log')));
  }
}
window.addEventListener('hashchange',()=>{
  invite=takeInvite();
  if (invite==null) return;
  if (localMode()) return offerPairing();
  if (S.st) { invite=null; return toast('Already paired. Your existing log is open.'); }
  renderLogin(true);
});
boot();
