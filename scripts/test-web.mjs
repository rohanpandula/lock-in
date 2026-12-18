// Optional DOM integration test, run from the repo root. jsdom is only a test dependency.
// deps=$(mktemp -d)
// npm install --ignore-scripts --prefix "$deps" --no-package-lock --no-save jsdom@26.1.0
// NODE_PATH="$deps/node_modules" node scripts/test-web.mjs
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
  Object.assign(env, {TONAL_API_BASE:base, TONAL_AUTH_BASE:base, TONAL_DELAY_MS:0,
    TONAL_EMAIL:'test@example.invalid', TONAL_PASSWORD:'pw'});
}
const server = spawn(process.execPath,['server.js'],{env,stdio:['ignore','pipe','inherit']});
const ready = Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>null)]);
const request = fetch;
let loseReply=false;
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
  return [...document.querySelectorAll('button')].find(x=>
    x.textContent.trim()===name || x.getAttribute('aria-label')===name);
}
async function click(name) {
  await until(()=>button(name) && !button(name).disabled);
  button(name).click();
  await until(()=>!window.lockInHasUnsavedChanges());
}
function input(selector,value) {
  const el=document.querySelector(selector);
  assert.ok(el,selector);
  el.value=value;
  el.dispatchEvent(new Event('input',{bubbles:true}));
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
  await click('45 min');
  await click('Aero instead');
  await click('Review for Tonal');
  await until(()=>button('Save to Tonal') && !button('Save to Tonal').disabled);
  assert.equal(document.querySelectorAll('.tonal-move').length,7); // Aero Pull twice
  await click('Edit plan');
  await click('Lift instead');
  await click('20 min');
  await click('Review for Tonal');
  await until(()=>button('Save to Tonal') && !button('Save to Tonal').disabled);
  assert.equal(document.querySelectorAll('.tonal-move').length,3);
  loseReply=true;
  const save=button('Save to Tonal');
  save.click();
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
  console.log('Passed manual clock, Aero review, save retry protection, re-opening, result sync and dismissal.');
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
  input('[name=minutes]',20);
  await click('See my plan');
  await click('Start workout');
  input('[aria-label="Neutral Grip Deadlift set 1 weight"]',60);
  await click('Neutral Grip Deadlift set 1 done');
  assert.match(text('#workout-cue'),/Next · No rest/);
  assert.match(text('#workout-cue'),/Incline Chest Press/);
  await click('Incline Chest Press set 1 done');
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
  await click('Pair this device');
  await until(()=>document.querySelector('.pair-code'));
  input('.pair-code','12345678');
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
  await click('Neutral Grip Deadlift set 1 done');
  await click('Log session');
  await click('Save workout');
  await until(()=>text('#modal').includes('Workout complete'));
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
}
try {
  assert.ok(await ready,'Test server failed to start');
  if (trainer) await connectedFlow();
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
