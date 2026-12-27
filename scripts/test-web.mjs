// Optional DOM integration test, run from the repo root. jsdom is only a test dependency.
// deps=$(mktemp -d)
// npm install --ignore-scripts --prefix "$deps" --no-package-lock --no-save jsdom@26.1.0
// NODE_PATH="$deps/node_modules" node scripts/test-web.mjs
// Also run with --tonal and --recovery for the trainer and interrupted workflow cases.
// No existing database, account, trainer, or private environment settings are used.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { startMock, MOVEMENTS } from '../test/mock.js';

const { JSDOM } = createRequire(import.meta.url)('jsdom');
const host = '127.0.0.1';
const probe = createServer().listen(0,host);
await once(probe,'listening');
const port = probe.address().port;
await new Promise(resolve=>probe.close(resolve));
const dir = mkdtempSync(tmpdir()+'/lock-in-web-');
const env = {PATH:process.env.PATH, PORT:port, DATA_DIR:dir, LOCKIN_PAIRING:'1', LOCKIN_PUBLIC_ORIGIN:'https://gym.example.org',
  LOCKIN_HOST:host, TONAL_SYNC_HOURS:0, TZ:'America/Los_Angeles'};
const trainer = process.argv.includes('--tonal') ? await startMock() : null;
if (trainer) {
  const base = 'http://127.0.0.1:' + trainer.port;
  Object.assign(env, {HA_URL:base, HA_TOKEN:'test-fixture', TONAL_API_BASE:base, TONAL_AUTH_BASE:base, TONAL_DELAY_MS:0,
    TONAL_EMAIL:'test@example.invalid', TONAL_PASSWORD:'pw'});
}
const server = spawn(process.execPath,['server.js'],{env,stdio:['ignore','pipe','inherit']});
const ready = Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>null)]);
const request = fetch;
let loseReply=false, loseManualSave=false;
let cookie='', pairingCode='', page=0, simulateImport=false, importChecks=0;
const requests=[];
const intervals=[];
const schedule=setInterval;
globalThis.setInterval=(fn,ms)=>{
  const id=schedule(fn,ms);
  intervals.push(id);
  return id;
};
const sleep = ms=>new Promise(resolve=>setTimeout(resolve,ms));
const text = (selector='body')=>document.querySelector(selector)?.textContent || '';
async function until(check) {
  const deadline=Date.now()+5000;
  while (!check()) {
    if (Date.now()>deadline) throw new Error('Timed out waiting for '+check);
    await sleep(10);
  }
}
async function openPage(hash='', storage=[]) {
  intervals.splice(0).forEach(clearInterval);
  globalThis.window?.close();
  const dom = new JSDOM(readFileSync('public/index.html','utf8'),{
    url:'https://lockin.test/'+hash, pretendToBeVisual:true
  });
  for (const key of ['document','window','FormData','history','localStorage','location','navigator','Event'])
    Object.defineProperty(globalThis,key,{value:dom.window[key],configurable:true});
  for (const [key,value] of storage) localStorage.setItem(key,value);
  dom.window.HTMLElement.prototype.scrollIntoView=()=>{};
  dom.window.scrollTo=()=>{};
  globalThis.confirm=()=>true;
  globalThis.fetch=async(path,args={})=>{
    requests.push(path);
    if (path==='/api/tonal/connect') {
      // Never forward the form. Simulate the unofficial service at the browser boundary.
      assert.ok(args.headers['X-LockIn-Scope']);
      assert.equal(JSON.parse(args.body).email,'test@example.invalid');
      simulateImport=true;
      return Response.json({count:24});
    }
    const res=await request('http://'+host+':'+port+path,{...args,headers:{...args.headers,cookie}});
    if (loseManualSave && path==='/api/log' && res.ok) {
      loseManualSave=false;
      throw new TypeError('Simulated loss of the manual receipt');
    }
    if (loseReply && path==='/api/tonal/push' && res.ok) {
      loseReply=false;
      throw new Error('Simulated loss of the server response');
    }
    if (res.headers.get('set-cookie')) cookie=res.headers.get('set-cookie').split(';')[0];
    if (path==='/api/profiles') pairingCode=(await res.clone().json()).code;
    if (simulateImport && path==='/api/profile') {
      const profile=await res.json();
      profile.progress=++importChecks===1 ? {phase:'syncing',done:1,total:2} : {phase:'ready',done:2,total:2};
      return Response.json(profile);
    }
    return res;
  };
  await import('../public/app.js?page='+page++);
  await until(()=>!document.querySelector('.skeleton'));
}
function button(name) {
  // jsdom can synthesize clicks through a modal. Mirror the browser's
  // interaction boundary while setup or a workout update is in progress.
  return [...document.querySelectorAll('button')].find(x=>
    !x.closest('[hidden]') && !x.closest('#view,#tabs')?.inert &&
    (x.textContent.trim()===name || x.getAttribute('aria-label')===name));
}
async function click(name) {
  await until(()=>button(name) && !button(name).disabled);
  button(name).click();
  // A changed plan fetches its new prescription before writing the draft.
  await until(()=>!document.querySelector('#view[aria-busy=true]') && !window.lockInHasUnsavedChanges());
}
// Another pointer click at the same place can hit a different element
// once the form clears or the sheet opens. Use a new event on the new node.
// Supply the interval between user gestures explicitly. A slow mock response
// or a busy test host can take longer than the double-tap window.
function pointerClick(element, timeStamp) {
  const event=new window.MouseEvent('click', {bubbles:true,detail:1,clientX:160,clientY:380});
  if (timeStamp !== undefined) Object.defineProperty(event, 'timeStamp', {value:timeStamp});
  element.dispatchEvent(event);
  return event.timeStamp;
}
function input(selector,value) {
  const el=document.querySelector(selector);
  assert.ok(el,selector);
  el.value=value;
  el.dispatchEvent(new Event('input',{bubbles:true}));
}

async function recoveryFlow() {
  // Only this temporary log and its own HTTP server are used.
  const code=execFileSync(process.execPath,['src/pairing.js'],{env,encoding:'utf8'}).match(/[0-9]{8}/)[0];
  await openPage('#pair='+code);
  await click('Confirm pairing');
  await until(()=>document.querySelector('[name=minutes]'));
  input('[name=minutes]',20);
  await click('Build my plan');
  await click('Continue with manual logging');

  const original=globalThis.fetch;
  const posts=[];
  let blockDraft=true, dropDraft=false, dropShot=false, historyFails=true;
  globalThis.fetch=async(path,args={})=>{
    if (path==='/api/history' && historyFails) return Response.json({error:'History offline'},{status:503});
    if (args.method==='POST') {
      posts.push(path);
      if (path==='/api/live' && blockDraft) throw new TypeError('Simulated outage');
    }
    const response=await original(path,args);
    if (path==='/api/live' && dropDraft && args.method==='POST' && response.ok) {
      dropDraft=false;
      throw new TypeError('Simulated lost draft response');
    }
    if (path==='/api/shots' && dropShot && response.ok) {
      dropShot=false;
      throw new TypeError('Simulated lost entry response');
    }
    return response;
  };
  const protectsChanges=()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true}));
  const key='Neutral Grip Deadlift set 1';
  const edit=value=>input('[aria-label="'+key+' weight"]',value);
  edit(40);
  await until(()=>text('#sync-status').includes('Unsaved'));
  assert.equal(protectsChanges(),true);
  const notice=document.querySelector('#toast');
  await until(()=>!notice.hidden);
  blockDraft=false;
  window.dispatchEvent(new Event('online'));
  await until(()=>text('#sync-status').includes('Draft synced'));
  assert.ok(notice.hidden,'A reconnected draft must clear the offline warning');
  blockDraft=true;
  edit(41);
  await until(()=>text('#sync-status').includes('Unsaved') && !notice.hidden);
  // Leave the workout while it is unsynced. Give each form one visible
  // warning, without an earlier toast hanging over the next action.
  async function checkNotice(scope) {
    const alerts=()=>[...document.querySelectorAll(scope+' [role=alert]')].filter(el=>el.textContent);
    await until(()=>alerts().some(el=>/retry on today/i.test(el.textContent)));
    assert.equal(alerts().length,1);
    assert.ok(document.querySelector('#toast').hidden);
  }
  button('Body').click();
  await until(()=>button('Add shot'));
  input('#view input[type=text]','First attempt');
  button('Add shot').click();
  await checkNotice('#view');
  assert.equal(document.querySelector('#view input[type=text]').value,'First attempt');
  button('Setup').click();
  await until(()=>button('Paired devices'));
  button('Paired devices').click();
  await until(()=>button('Disconnect'));
  button('Disconnect').click();
  await checkNotice('#modal');
  assert.equal(posts.includes('/api/devices/revoke'),false);
  button('Close').click();
  document.querySelector('.profile-edit').closest('button').click();
  button('Save preferences').click();
  await checkNotice('#modal');
  button('Close').click();
  button('Today').click();
  assert.equal(protectsChanges(),true);
  blockDraft=false;
  dropDraft=true;
  window.dispatchEvent(new Event('online'));
  await until(()=>!dropDraft);
  await sleep(50);
  window.dispatchEvent(new Event('online'));
  await until(()=>!window.lockInHasUnsavedChanges());
  assert.equal(protectsChanges(),false);
  const live=await (await original('/api/live')).json();
  assert.equal(live.draft['deadlift-main'][0].w,'41');
  edit(43);
  await click(key+' done');
  await click('Swap this exercise');
  assert.match(text('#toast'),/Uncheck/);
  await click(key+' done');
  assert.ok(notice.hidden,'The completed-set warning no longer applies');
  assert.equal(document.querySelector('[aria-label="'+key+' weight"]').value,'43');
  await click(key+' done');
  const logTap=pointerClick(button('Log session'));
  assert.match(text('#modal'),/43 lb/);
  pointerClick(button('Save workout'),logTap+195);
  await sleep(30);
  assert.equal(posts.includes('/api/log'),false);
  await click('Keep training');
  assert.equal(document.activeElement,button('Log session'));
  await click('History');
  await until(()=>text('#view').includes('Retry'));
  assert.doesNotMatch(text('#view'),/first workout goes here/);
  historyFails=false;
  await click('Retry');
  await until(()=>text('#view').includes('first workout goes here'));

  await click('Body');
  input('#view input[type=text]','Example');
  const add=button('Add shot');
  dropShot=true;
  const shotTap=pointerClick(add);
  add.click();
  await until(()=>!dropShot && document.querySelector('#view input[type=text]').value==='');
  pointerClick(button('Add shot'),shotTap+195);
  await sleep(30);
  const { shots }=await (await original('/api/state')).json();
  assert.equal(shots.length,1);
  assert.equal(posts.filter(path=>path==='/api/shots').length,1);
  assert.equal(shots[0].dose,'Example');
  assert.match(text('#view'),/Example/);
  const remove=document.querySelector('[aria-label^="Remove GLP-1 shot"]');
  globalThis.confirm=()=>false;
  remove.click();
  await sleep(30);
  assert.equal(posts.includes('/api/shots/delete'),false);
  globalThis.confirm=()=>true;
  remove.click();
  await until(()=>!text('#view').includes('Example'));
  assert.equal((await (await original('/api/state')).json()).shots.length,0);
  // A revision belongs to the rows on screen. An interrupted refresh must
  // neither acknowledge a missing set nor let a stale editor overwrite it.
  await click('Today');
  const field = document.querySelector('[aria-label="'+key+' weight"]');
  assert.equal(field.value,'43');
  async function interruptRead(part, weight) {
    const other = await (await original('/api/live')).json();
    other.draft['deadlift-main'][0].w = weight;
    const write = await original('/api/live', {method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify(other)});
    assert.ok(write.ok);
    let drop = true;
    globalThis.fetch = async (path,args) => {
      if (drop && path.startsWith(part)) {
        drop = false;
        throw new TypeError('Interrupted dashboard refresh');
      }
      return original(path,args);
    };
    window.dispatchEvent(new Event('online'));
    await until(()=>!drop && text('#sync-status').includes('Offline'));
    globalThis.fetch=original;
  }
  await interruptRead('/api/profile','63');
  document.querySelector('#sync-status').click();
  await until(()=>text('#sync-status').includes('synced'));
  assert.equal(document.querySelector('[aria-label="'+key+' weight"]').value,'63');
  await interruptRead('/api/session?','64');
  input('[aria-label="Incline Chest Press set 1 weight"]','25');
  await until(()=>/Conflict|synced/.test(text('#sync-status')));
  const current=await (await original('/api/live')).json();
  assert.equal(current.draft['deadlift-main'][0].w,'64');
  assert.equal(current.draft['deadlift-main'][0].done,true);
  assert.match(text('#sync-status'),/Conflict/);
  // Short drafts omit unused rows. Weights are optional. Conversely, review
  // must still include an extra stored set from a longer prescription.
  for (const count of [1,4]) {
    const shared=await (await original('/api/live')).json();
    shared.draft={'deadlift-main':Array.from({length:count},()=>({r:'9',done:true}))};
    const write=await original('/api/live',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(shared)});
    assert.ok(write.ok);
    await openPage();
    await until(()=>button('Log session'));
    assert.equal(document.querySelectorAll('#move-deadlift-main .check').length, Math.max(3,count));
    await click('Log session');
    assert.equal(document.querySelectorAll('.review-row').length,count);
    await click('Keep training');
  }
  // The UI still shows the reviewed 43 lb while the Body save is reading
  // state. A second device replaces it with 94 lb during that review.
  const reviewed = await (await original('/api/live')).json();
  reviewed.draft = {'deadlift-main':[{r:'8', w:'43', done:true}]};
  const writeOther = async payload => {
    const res = await original('/api/live', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
    assert.ok(res.ok);
  };
  await writeOther(reviewed);
  await openPage();
  const direct = globalThis.fetch;
  const hold = Promise.withResolvers();
  let delayed = false, visibleOnServer = false;
  globalThis.fetch = async (path, args) => {
    if (!delayed && path === '/api/state') {
      delayed = true;
      await hold.promise;
      const reply = await direct(path,args);
      const state = await reply.json();
      visibleOnServer = reply.ok && state.shots?.some(shot=>shot.dose==='Second entry');
      return Response.json(state,{status:reply.status});
    }
    return direct(path,args);
  };
  await click('Body');
  input('#view input[type=text]','Second entry');
  await click('Add shot');
  await until(()=>delayed);
  await click('Today');
  await click('Log session');
  assert.match(text('#modal'),/43 lb/);
  const other = await (await direct('/api/live')).json();
  other.draft['deadlift-main'][0].w = '94';
  other.notes = 'Updated on second screen';
  await writeOther(other);
  hold.resolve();
  await until(()=>visibleOnServer);
  assert.ok(document.querySelector('#toast').hidden,'A Body response must leave the open review unobscured');
  assert.match(text('#modal'),/43 lb/);
  await click('Save workout');
  assert.equal((await (await direct('/api/history')).json()).sessions.length,0);
  await until(()=>document.querySelector('[aria-label="'+key+' weight"]')?.value==='94');
  globalThis.fetch = direct;
  const older = Promise.withResolvers();
  let empty;
  globalThis.fetch = async (path,args) => {
    const response = await direct(path,args);
    if (path === '/api/history' && !empty) {
      empty = response.clone();
      await older.promise;
    }
    return response;
  };
  await click('History');
  await until(()=>empty);
  await click('Today');
  await click('Log session');
  assert.match(text('#modal'),/94 lb/);
  await click('Save workout');
  await click('See next plan');
  older.resolve();
  await empty.text();
  await click('History');
  await until(()=>text('#view').includes('Updated on second screen'));
  const saved = (await (await direct('/api/history')).json()).sessions;
  assert.equal(saved.length,1);
  assert.equal(saved[0].moves[0].sets[0].weight,94);
  globalThis.fetch = direct;
  // A committed change must survive a failed dashboard read. Retry should
  // read the list once online, never send the mutation a second time.
  async function failAfterCommit(path, action, message, check) {
    let writes = 0, blocked = false, outage = '/api/state';
    globalThis.fetch = async (url, args) => {
      if (url === path && args?.method === 'POST') writes++;
      if (writes && url === outage) {
        blocked = true;
        return Response.json({error:'List unavailable'}, {status:503});
      }
      return direct(url,args);
    };
    try {
      await click(action);
      await until(()=>blocked && !window.lockInHasUnsavedChanges());
      await sleep(40);
      assert.match(text('#view'),message);
      assert.ok(button('Refresh list'));
      check();
      if (path === '/api/sessions/delete') {
        outage = '/api/history';
        blocked = false;
        await click('Refresh list');
        await until(()=>blocked && !button('Refresh list')?.disabled);
        assert.match(text('#view'),message);
        check();
      }
      outage = null;
      await click('Refresh list');
      await until(()=>!button('Refresh list') && document.querySelector('#view').dataset.tab!=='loading');
      check();
      assert.equal(writes,1);
    } finally { globalThis.fetch = direct; }
  }
  await failAfterCommit('/api/sessions/delete','Delete',/Workout deleted/,()=>{
    assert.doesNotMatch(text('#view'),/Updated on second screen/);
    assert.ok(!button('Delete'));
  });
  assert.equal((await (await direct('/api/history')).json()).sessions.length,0);
  await click('Body');
  assert.match(text('#view'),/Second entry/);
  await failAfterCommit('/api/shots/delete','Remove',/Shot removed/,()=>{
    assert.doesNotMatch(text('#view'),/Second entry/);
    assert.ok(!button('Remove'));
  });
  input('#view input[type=text]','Saved once');
  await failAfterCommit('/api/shots','Add shot',/Shot saved/,()=>{
    assert.equal(document.querySelector('#view input[type=text]').value,'');
  });
  assert.match(text('#view'),/Saved once/);
  assert.equal((await (await direct('/api/state')).json()).shots.length,1);
  console.log('Passed disconnected draft, lost replies, focus return, History retry, confirmed changes, interrupted refresh and restored rows.');
}

async function sensorSettingsFlow() {
  await click('Setup');
  const field = () => [...document.querySelectorAll('label')]
    .find(node => node.textContent.includes('Oura readiness entity ID')).querySelector('input');
  const set = value => {
    const el = field();
    el.value = value;
    el.dispatchEvent(new Event('input', {bubbles:true}));
  };
  const original = globalThis.fetch;
  const hold = Promise.withResolvers();
  let writes = 0, dropRead = false;
  globalThis.fetch = async (path, args) => {
    if (path === '/api/settings/ha') {
      writes++;
      if (writes === 1) return hold.promise;
      dropRead = true;
    } else if (path === '/api/state' && dropRead) {
      dropRead = false;
      return Response.json({error:'Read interrupted'}, {status:503});
    }
    return original(path, args);
  };
  try {
    set('sensor.readiness');
    const save = button('Save entity IDs');
    save.click();
    save.click();
    assert.equal(writes, 1);
    assert.ok(save.disabled && field().disabled);
    button('Today').click();
    button('Setup').click();
    assert.equal(field().value, 'sensor.readiness');
    assert.ok(field().disabled);
    hold.resolve(Response.json({error:'Not saved. Try again.'}, {status:503}));
    await until(() => text('#sensor-fields').includes('Not saved'));
    await click('Today');
    await click('Setup');
    assert.equal(field().value, 'sensor.readiness');
    assert.ok(!field().disabled);
    await click('Save entity IDs');
    await until(() => button('Retry refresh'));
    assert.match(text('#sensor-fields'), /Sensor IDs saved/);
    await click('Retry refresh');
    await until(() => button('Save entity IDs') && !field().disabled);
    assert.equal(writes, 2);
    assert.equal(field().value, 'sensor.readiness');
    assert.equal((await (await original('/api/state')).json()).ha.entities.readiness, 'sensor.readiness');
  } finally { globalThis.fetch = original; }
}

async function delayedSetupFlow() {
  const original = globalThis.fetch;
  const devices = Promise.withResolvers(), sync = Promise.withResolvers();
  let syncing = 0, offline = false;
  globalThis.fetch = async (path,args) => {
    if (path === '/api/devices') return devices.promise;
    if (path === '/api/tonal/sync') {
      syncing++;
      return sync.promise;
    }
    if (offline && path === '/api/state') throw new TypeError('No connection');
    return original(path,args);
  };
  try {
    await click('Paired devices');
    assert.match(text('#modal'),/Loading devices/);
    await click('Close');
    await click('Invite someone');
    devices.resolve(Response.json([]));
    await sleep(0);
    assert.ok(button('Create private invite'));
    await click('Close');

    button('Sync Tonal now').click();
    await until(()=>syncing === 1);
    button('Today').click();
    button('Setup').click();
    assert.ok(button('Syncing…')?.disabled);
    offline = true;
    sync.resolve(Response.json({imported:2}));
    await until(()=>button('Refresh status') && !button('Refresh status').disabled);
    assert.match(text('#manual-sync'),/Imported 2 workouts/);
    offline = false;
    await click('Refresh status');
    await until(()=>button('Sync Tonal now') && !button('Sync Tonal now').disabled);
    assert.equal(syncing,1,'Refreshing an import must not repeat it');
  } finally { globalThis.fetch = original; }
}

async function connectedFlow() {
  const code=execFileSync(process.execPath,['src/pairing.js'],{env,encoding:'utf8'}).match(/[0-9]{8}/)[0];
  await openPage('#pair='+code);
  await click('Confirm pairing');
  await until(()=>document.querySelector('[name=minutes]'));
  input('[name=minutes]',20);
  await click('Build my plan');
  await until(()=>button('Review for Tonal'));
  assert.ok(document.querySelector('.goal'));
  assert.ok(!window.lockInWorkoutActive() && !document.querySelector('.check'));

  await click('Track here instead');
  assert.ok(!window.lockInWorkoutActive());
  await click('Start timer');
  assert.ok(window.lockInWorkoutActive());
  await click('Stop timer');
  await click('Back to plan');
  await click('Easy day');
  await until(()=>document.querySelector('.switch')?.getAttribute('aria-pressed')==='true');
  await click('Easy day');
  await until(()=>document.querySelector('.switch')?.getAttribute('aria-pressed')==='false');
  button('45 min').click();
  assert.ok(document.querySelector('#view[aria-busy=true]'));
  assert.match(text('#plan-progress'),/45-minute plan/);
  assert.ok(document.querySelector('#review-tonal').disabled);
  await until(()=>!document.querySelector('#view[aria-busy=true]') && !window.lockInHasUnsavedChanges());
  assert.equal(text('#plan-progress'),'');
  await click('Aero instead');
  const reviewTap=pointerClick(button('Review for Tonal'));
  await until(()=>button('Save to Tonal') && !button('Save to Tonal').disabled);
  assert.equal(document.querySelectorAll('.tonal-move').length,7); // Aero Pull twice
  pointerClick(button('Save to Tonal'),reviewTap+195);
  await sleep(30);
  assert.equal(requests.includes('/api/tonal/push'),false);
  await click('Edit plan');
  await click('Lift instead');
  await click('20 min');
  const nextReview=pointerClick(button('Review for Tonal'));
  await until(()=>button('Save to Tonal') && !button('Save to Tonal').disabled);
  assert.equal(document.querySelectorAll('.tonal-move').length,3);
  loseReply=true;
  const save=button('Save to Tonal');
  pointerClick(save,nextReview+750);
  save.click();
  await until(()=>document.querySelector('#tonal-handoff'));
  assert.equal(trainer.state.created.length,1);
  assert.equal(loseReply,false);
  const {title,sets} = trainer.state.created[0];
  assert.ok(text('#tonal-handoff').includes(title));
  assert.equal(requests.filter(path=>path==='/api/tonal/push').length,1);
  assert.ok(!window.lockInWorkoutActive() && !document.querySelector('.check'));

  await openPage();
  await until(()=>text('#tonal-handoff').includes(title));
  trainer.state.history=[];
  await click('Check for results');
  await until(()=>text('#tonal-feedback').includes('No new results yet.'));
  delete trainer.state.history;
  trainer.state.workoutTitle=title;
  const press=MOVEMENTS.find(m=>m.name==='Incline Chest Press');
  trainer.state.workoutSets=sets.filter(s=>!s.warmUp).map(s=>({
    movementId:s.movementId,avgWeight:40,repCount:s.movementId===press.id?12:8,
  }));
  await click('Check for results');
  await until(()=>text('.coach-next').includes('42 lb'));
  assert.match(text('#tonal-handoff'),/Incline Chest Press/);
  await click('See next plan');
  await until(()=>button('Review for Tonal'));
  await click('History');
  await until(()=>text().includes(title));
  await sensorSettingsFlow();
  await delayedSetupFlow();
  console.log('Passed delayed device responses, import recovery, manual clock, Aero review, save retry protection, re-opening, result sync, dismissal and sensor retry.');
}

async function changedProfile(local) {
  const current = async () => local ? JSON.parse(localStorage.getItem('lk:browser:v1')).profile :
    (await (await fetch('/api/profile')).json()).profile;
  document.querySelector('.profile-edit').closest('button').click();
  input('#modal [name=minutes]',60);
  const previous = await current();
  const fresh = {...previous, minutes:45, experience:'advanced'};
  if (local) {
    const {browserLog} = await import('../public/browser-log.js');
    const secondTab = await browserLog();
    secondTab('/api/profile', {...fresh,previous});
  } else {
    const response = await fetch('/api/profile', {method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({...fresh,previous})});
    assert.ok(response.ok);
  }
  await click('Save preferences');
  await until(()=>button('Review latest'));
  assert.deepEqual(await current(), fresh);
  assert.equal(document.querySelector('#modal [name=minutes]').value,'60');
  assert.match(text('#modal'), local ? /another tab/ : /another device/);
  await click('Review latest');
  await until(()=>button('Save preferences'));
  assert.equal(document.querySelector('#modal [name=minutes]').value,'45');
  assert.equal(document.querySelector('#modal [name=experience]').value,'advanced');
  await click('Close');
  const edit = document.querySelector('.profile-edit').closest('button');
  assert.match(edit.textContent,/Experienced lifter · 45 min/);
  assert.equal(document.activeElement, edit);
  assert.deepEqual(await current(), fresh);
  edit.click();
  assert.equal(document.querySelector('#modal [name=minutes]').value,'45');
  input('#modal [name=minutes]',20);
  await click('Save preferences');
  await until(()=>document.querySelector('#modal').hidden);
  assert.deepEqual(await current(), {...fresh,minutes:20});
}

async function firstRun() {
  await openPage();
  assert.match(text(),/How do you want to start/);
  assert.ok(button('Use my existing log') && button('Start fresh'));
  await click('Try a sample workout');
  assert.match(text(),/How much time/);
  await click('60 min');
  assert.match(text(),/Chest Supported Reverse Fly/);
  await click('Try a sample set');
  const startWeight = Number(document.querySelector('#pounds').value);
  await click('Increase Weight · lb');
  assert.equal(Number(document.querySelector('#pounds').value), startWeight + 0.5);
  await click('Decrease Weight · lb');
  assert.equal(Number(document.querySelector('#pounds').value), startWeight);
  await click('Increase Reps');
  await click('Log sample set');
  assert.equal(document.querySelector('[role=timer]'),null);
  await click('Log sample set');
  assert.match(text(),/11 reps/);
  assert.ok(document.querySelector('[role=timer]'));
  document.querySelector('.practice-move').click();
  input('#pounds',46);
  await click('Save changes');
  await click('Finish sample');
  assert.match(text(),/706 lb/);
  assert.equal(localStorage.length,0);
  assert.deepEqual(requests,['/api/state']);

  await click('Start a local log');
  assert.equal(document.querySelector('[name=minutes]').value,'60');
  const storage = window.Storage.prototype;
  const write = storage.setItem;
  try {
    for (const blocked of ['lk:browser:active', 'lk:browser:v1']) {
      storage.setItem = function (key, value) {
        if (key === blocked) throw new window.DOMException('Full', 'QuotaExceededError');
        return write.call(this, key, value);
      };
      await click('See my plan');
      await until(()=>button('See my plan') && !button('See my plan').disabled && text().includes('storage'));
      assert.match(text(), /available space/);
      assert.equal(localStorage.length, 0);
    }
  } finally { storage.setItem = write; }
  input('[name=minutes]',20);
  await click('See my plan');
  await click('Start workout');
  input('[aria-label="Neutral Grip Deadlift set 1 weight"]',60);
  await click('Neutral Grip Deadlift set 1 done');
  assert.match(text('#workout-cue'),/Next · No rest/);
  assert.match(text('#workout-cue'),/Incline Chest Press/);
  await click('Incline Chest Press set 1 done');
  assert.match(text('#workout-cue'),/Pair complete · Rest/);
  await click('History');
  await click('Today');
  assert.match(text('#workout-cue'),/Pair complete · Rest/);
  input('[aria-label="Neutral Grip Deadlift set 2 reps"]',8);
  await click('Log session');
  assert.match(text('#modal'),/Review 1 unchecked/);
  await click('Include unchecked sets');
  assert.match(text('#modal'),/3 checked sets/);
  await click('Save workout');
  await until(()=>text('#modal').includes('Workout complete'));
  await click('View history');
  await until(()=>text().includes('60×10, 8'));
  await click('Setup');
  document.querySelector('.library-entry').click();
  input('[name=equipment]','bodyweight');
  await click('Save preferences');
  await click('Today');
  assert.match(text(),/Bodyweight Squat/);
  const week = document.querySelector('.week');
  assert.equal(week.getAttribute('role'), 'list');
  assert.equal(week.getAttribute('aria-label'), '1 session this week');
  assert.equal(week.querySelectorAll('.day[role=listitem] .visually-hidden').length, 7);
  assert.match(week.querySelector('[aria-current=date] .visually-hidden').textContent, /today.*1 workout logged/i);
  assert.ok(!document.querySelector('.set input[inputmode=decimal]'));
  await click('Bodyweight Squat set 1 done');
  await click('Wall Push-up set 1 done');
  await click('Log session');
  await click('Save workout');
  await click('View history');
  await until(()=>text().includes('Wall Push-up'));
  await openPage('',Object.entries(localStorage));
  await click('History');
  await until(()=>text().includes('60×10, 8'));
  assert.ok(!requests.slice(1).some(path=>path.startsWith('/api/')));
  console.log('Passed sample, local persistence, paired sets, review and bodyweight.');

  await click('Setup');
  await changedProfile(true);
  assert.ok(!requests.slice(1).some(path=>path.startsWith('/api/')));
  await click('Pair this device');
  await until(()=>document.querySelector('.pair-code'));
  const entry=document.querySelector('.pair-code');
  const deviceNameField='form .field input:not(.pair-code)';
  input('.pair-code','0123-4 567');
  assert.equal(entry.value,'01234567');
  assert.ok(entry.form.checkValidity());
  input('.pair-code','012345678');
  assert.equal(entry.form.checkValidity(),false);
  input('.pair-code','12345678');
  input(deviceNameField,'   ');
  assert.equal(entry.form.checkValidity(),false);
  input(deviceNameField,'Training room');
  assert.ok(entry.form.checkValidity());
  await click('Pair device');
  await until(()=>text().includes('Invalid or expired'));
  const code=execFileSync(process.execPath,['src/pairing.js'],{env,encoding:'utf8'}).match(/[0-9]{8}/)[0];
  await openPage('#pair='+code);
  assert.equal(location.hash,'');
  assert.equal(document.querySelector('.pair-code').value,code);
  assert.equal(cookie,'');
  await click('Confirm pairing');
  assert.ok(cookie);
  await until(()=>text().includes('Personalize your plan'));
  input('[name=minutes]',20);
  await click('Build my plan');
  await click('Connect Tonal');
  assert.match(text(),/Only continue/);
  await click('Use manual logging');
  await click('Setup');
  await click('Paired devices');
  await click('Get pairing code');
  await until(()=>document.querySelector('.invite-result img'));
  assert.match(document.querySelector('.invite-result img').src,/^data:image/);
  await click('Close');
  await click('Invite someone');
  input('[placeholder="First name or nickname"]','Test');
  await click('Create private invite');
  assert.ok(pairingCode);
  await click('Close');
  await click('Today');
  await click('Start workout');
  const firstSet = 'Neutral Grip Deadlift set 1 done';
  await click(firstSet);
  input('[aria-label="Neutral Grip Deadlift set 1 reps"]', 5.5);
  assert.equal(button(firstSet).getAttribute('aria-pressed'), 'false');
  input('[aria-label="Neutral Grip Deadlift set 1 reps"]', 8);
  await click(firstSet);
  await click('Log session');
  loseManualSave = true;
  await click('Save workout');
  await until(()=>text('#modal').includes('Workout complete'));
  assert.equal(loseManualSave, false);
  const check = await (await fetch('/api/history')).json();
  assert.equal(check.sessions.length, 1);
  assert.equal(check.sessions[0].moves[0].sets[0].reps, 8);
  await click('View history');
  await until(()=>text('h1')==='History');
  assert.match(text(),/Neutral Grip Deadlift/);
  await click('Setup');
  await click('Connect Tonal');
  input('input[type=email]','test@example.invalid');
  input('input[type=password]','demo');
  await click('Connect and import');
  assert.match(text('#modal'),/24 movements verified/);
  await until(()=>text('#modal').includes('1 of 2'));
  await until(()=>text('#modal').includes('Import complete'));
  assert.match(text('#modal'),/Your training so far/);
  simulateImport=false;
  console.log('Passed device pairing, profile setup, mock Tonal import, QR invite and synced history.');

  cookie='';
  await openPage('#pair='+pairingCode);
  await click('Confirm pairing');
  await until(()=>document.querySelector('[name=equipment]'));
  input('[name=equipment]','bodyweight');
  await click('Build my plan');
  await until(()=>text().includes('Bodyweight Squat'));
  await click('History');
  await until(()=>text('h1')==='History');
  assert.doesNotMatch(text(),/Neutral Grip Deadlift/);
  await click('Setup');
  assert.doesNotMatch(text(),/Invite someone/);
  console.log('Passed separate log and restricted owner controls.');
  await changedProfile(false);
  console.log('Passed simultaneous profile edits across tabs and paired devices.');
}
try {
  assert.ok(await ready,'Test server failed to start');
  if (process.argv.includes('--recovery')) await recoveryFlow();
  else if (trainer) await connectedFlow();
  else await firstRun();
} catch(error) {
  console.error(error);
  process.exitCode=1;
} finally {
  if (server.exitCode===null) {
    server.kill('SIGTERM');
    await once(server,'exit');
  }
  trainer?.close();
  rmSync(dir,{recursive:true,force:true});
  process.exit(process.exitCode||0);
}
