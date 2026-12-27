// A single browser log, independent of every server profile. No cookies, user
// data or API calls are sent to the server when working in this log.
import { currentDraft, hasDraft, needsProfileSave } from './draft.js?v=20261227-2';

const logKey = 'lk:browser:v1';
const selectedKey = 'lk:browser:active';
export function hasBrowserLog() {
  try { return Boolean(localStorage.getItem(logKey)); } catch { return false; }
}
export function browserMode() {
  try { return localStorage.getItem(selectedKey) === 'yes' && hasBrowserLog(); } catch { return false; }
}
export function leaveBrowserLog() {
  try { localStorage.removeItem(selectedKey); } catch {}
}
function store(key, value) {
  try { localStorage.setItem(key, value); }
  catch { throw new Error('Could not save in this browser. Allow site storage and check available space before retrying.'); }
}
function save(log) {
  store(logKey, JSON.stringify(log));
}
function read() {
  try {
    const data = JSON.parse(localStorage.getItem(logKey));
    if (data?.profile && Array.isArray(data.sessions)) return data;
  } catch {}
  throw new Error('Unable to open this browser log. Check your browser’s site data settings.');
}
const calendarDay = (d=new Date()) => [d.getFullYear(),d.getMonth()+1,d.getDate()].map(n=>String(n).padStart(2,'0')).join('-');
function weekOf(day) {
  const d = new Date(day+'T12:00:00');
  d.setDate(d.getDate() - (d.getDay()+6)%7);
  return calendarDay(d);
}
function nextPlan({profile:p,sessions}) {
  const cardio = p.equipment !== 'bodyweight' && p.goal==='conditioning' && sessions[0]?.kind!=='AERO';
  return {kind:cardio?'AERO':'LIFT',minutes:p.minutes,effort:p.experience==='new'||p.goal==='consistency'?'easy':'normal'};
}
const itemsOf = session => session.blocks.flatMap(b=>b.items);
function workout(log,templates,params) {
  const auto = nextPlan(log);
  const kind = params.get('kind') || auto.kind;
  const minutes = Number(params.get('minutes')) || auto.minutes;
  const effort = params.get('effort') || auto.effort;
  const session = structuredClone(templates.find(w=>w.equipment===log.profile.equipment &&
    w.kind===kind && w.effort===effort && w.minutes===minutes));
  if (!session) throw new Error('This plan is unavailable. Change your workout length or equipment.');
  session.auto = auto.kind;
  session.autoEffort = auto.effort;
  session.effortWhy = effort!==auto.effort ? 'You chose this effort.' :
    log.profile.experience==='new' ? 'Start with fewer sets while you learn the moves.' :
    log.profile.goal==='consistency' ? 'Fewer sets keep your routine manageable.' :
    log.profile.goal==='conditioning' && log.profile.equipment!=='bodyweight' ? 'Your plan alternates lifting and Aero days.' :
    log.sessions.length ? 'Use your last session as a starting point.' : 'Your first workout sets a baseline.';
  if (log.profile.equipment==='bodyweight') session.effortHow='Track reps without added weight.';
  if (kind==='AERO') {
    session.effortLabel=effort==='easy'?'Easy Aero':'Aero intervals';
    session.effortHow='Finish each timed exercise, then mark it done.';
  }
  for (const item of itemsOf(session)) {
    item.alts = [];
    if (item.aero) continue;
    const previous = log.sessions.find(s=>s.moves.some(m=>m.key===item.key && m.sets[0]?.reps!=null));
    if (!previous) continue;
    const sets = previous.moves.find(m=>m.key===item.key).sets;
    item.last = {date:previous.date,sets};
    const last = sets.at(-1);
    if (last.weight!=null) item.suggest = {weight:last.weight,move:'hold'};
  }
  return session;
}

function record(log,session,body) {
  const moves=[];
  let volume=0;
  const records=[];
  const items = itemsOf(session);
  const sets = body.sets.length ? body.sets : items.map(i=>({key:i.key,weight:null,reps:null}));
  for (const {key,weight,reps} of sets) {
    const item = items.find(i=>i.key===key);
    if (!item) throw new Error('Your plan changed. Reload to review it.');
    if (moves.at(-1)?.key!==key) moves.push({key,name:item.name,mode:item.aero?'aero':item.mode,sets:[]});
    moves.at(-1).sets.push({weight,reps});
    volume += weight*reps;
  }
  for (const move of moves) {
    if (items.find(i=>i.key===move.key)?.aero) continue;
    const previous = log.sessions.flatMap(s=>s.moves).filter(m=>m.key===move.key).flatMap(m=>m.sets);
    const field = log.profile.equipment==='bodyweight'?'reps':'weight';
    const best = rows => rows.reduce((v,r)=>Math.max(v,r[field]||0),0);
    const oldBest=best(previous), current=best(move.sets);
    if (oldBest>0 && current>oldBest) records.push(move.name+' · '+current+(field==='reps'?' reps':' lb'));
  }
  const {kind,minutes,effort,title} = session;
  log.sessions.unshift({id:log.revision+1, date:body.day, kind, minutes, effort, title, volume, moves, notes:body.notes ?? log.notes ?? ''});
  log.draft={}; log.plan=null; log.notes='';
  const next = nextPlan(log);
  return {celebration:{sets:body.sets.filter(t=>t.mode!=='aero').length, volume,records,
    next:(next.kind==='AERO'?'Aero intervals':log.profile.equipment==='bodyweight'?'Bodyweight circuit':'Strength training')+' · '+next.minutes+' min'}};
}

function profileInfo(log) {
  const sessions = log.sessions;
  const weeks = new Set(sessions.map(s=>weekOf(s.date)));
  const sets = sessions.reduce((n,s)=>n+s.moves.filter(move=>move.mode!=='aero').reduce((m,move)=>m+move.sets.filter(set=>set.reps!=null).length,0),0);
  const volume = sessions.reduce((n,s)=>n+s.volume,0);
  const highlights = volume ? [Math.round(volume).toLocaleString()+' lb of recorded volume.'] : [];
  return {name:'Browser log',owner:false,profile:log.profile,
    recap:{workouts:sessions.length,sets,activeWeeks:weeks.size,highlights,next:'Open Today to see your next '+log.profile.minutes+' minute plan.'}};
}

export async function browserLog(profile, current = () => true) {
  const res = await fetch('/Starters.json',{credentials:'omit'});
  if (!res.ok) throw new Error('Unable to load starter plans. Check your connection and retry.');
  const templates = await res.json();
  // Back and practice are available while downloading. Only the original
  // screen can commit this choice once the plans are ready.
  if (!current()) return null;
  if (profile && hasBrowserLog()) throw new Error('Another tab already set up your browser log. Reload to open it.');
  if (!profile) read();
  store(selectedKey, 'yes');
  if (profile) {
    try { save({profile:{...profile,completed:true},revision:0,sessions:[],draft:{},plan:null}); }
    catch (err) { leaveBrowserLog(); throw err; }
  }
  return function localRequest(path,body) {
    const log=read(), today=calendarDay();
    const [endpoint,query]=path.split('?');
    if (!currentDraft(log,today)) { log.day=today; log.draft={}; log.plan=null; log.notes=''; }
    const live = () => ({day:log.day,update:today,revision:log.revision,draft:log.draft,plan:log.plan,notes:log.notes || ''});
    if (body===undefined) {
      switch(endpoint) {
        case '/api/profile': return profileInfo(log);
        case '/api/live': return live();
        case '/api/history': return {sessions:log.sessions};
        case '/api/session': return workout(log,templates,new URLSearchParams(query));
        case '/api/state': {
          const start=weekOf(today);
          const sessions=log.sessions.filter(s=>s.date>=start&&s.date<=today);
          return {scope:'browser',live:live(),today,week:{start,sessions,done:sessions.length},
            doneToday:sessions.some(s=>s.date===today),next:nextPlan(log),minutes:[20,45,60],
            tonal:{configured:false},ha:{configured:false},nudges:[],patterns:[]};
        }
      }
    } else {
      if (['/api/live','/api/log'].includes(endpoint) && (body.day!==log.day||body.revision!==log.revision))
        throw Object.assign(new Error('Workout changed. Reload this tab before editing.'),{status:409});
      let result;
      switch(endpoint) {
        case '/api/live':
          log.draft=body.draft; log.plan=body.plan; log.notes=body.notes || '';
          if (hasDraft(log)) log.editedAt=Date.now();
          break;
        case '/api/profile': {
          if (hasDraft(log)) throw new Error('Finish your current workout before changing preferences.');
          const {previous,...settings}=body;
          settings.completed=true;
          if (!needsProfileSave(log.profile, previous, settings, 'in another tab')) return profileInfo(log);
          log.profile=settings; log.draft={}; log.plan=null; log.notes='';
          result=profileInfo(log);
          break;
        }
        case '/api/log':
          result=record(log, workout(log,templates,new URLSearchParams(body)),body);
          break;
        case '/api/sessions/delete':
          log.sessions=log.sessions.filter(s=>s.id!==body.id);
          result={ok:true};
          break;
        default: throw new Error('Unavailable in the browser log.');
      }
      if (!hasDraft(log)) { log.day=today; delete log.editedAt; }
      log.revision++;
      save(log);
      return result || live();
    }
    throw new Error('Unavailable in the browser log.');
  };
}
