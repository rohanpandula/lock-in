import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { healthSummaries } from '../src/health.js';
import { trainingInsights } from '../src/coach.js';
import { recovery } from '../src/recovery.js';
import { ouraBaseline, ouraQuery } from '../src/oura.js';

const sunday = '2026-12-13';
const now = new Date(sunday + 'T12:00:00');

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lockin-coach-'));
  const { db, kv } = openDb(dir);
  t.after(() => { db.close(); rmSync(dir, {recursive:true}); });
  const add = (date, key, weight, { n = 1, reps = 10, mode = null, variant = null, effort = 'normal', kind = 'LIFT' } = {}) => {
    const { lastInsertRowid } = db.prepare("INSERT INTO sessions(date, kind, effort, minutes, created_at, notes) VALUES(?,?,?,20,?, 'not for coaching')").run(date,kind,effort,date);
    for (let i=0; i<n; i++) db.prepare("INSERT INTO sets(session_id, idx, key, name, weight, reps, mode, variant, movement_id) VALUES(?,?,?,'private name',?,?,?,?,?)")
      .run(lastInsertRowid, i, key, weight, reps, mode, variant, variant);
  };
  const insights = (args = {}) => trainingInsights({ db, kv, date: sunday, ...args });
  return {add, db, kv, insights};
}

test('weekly review keeps planned minutes separate from trainer time', t => {
  const { add, db, insights } = fixture(t);
  add(sunday,'deadlift',40);
  const single = insights().coach;
  assert.deepEqual([single.plannedMinutes, single.recordedSeconds, single.minutes], [20, 0, 20]);
  const timed = db.prepare("INSERT INTO sessions(date, kind, minutes, duration_s, source, created_at, effort) VALUES(?, 'LIFT', ?, ?, 'tonal', ?, 'normal')");
  timed.run(sunday,20,2500,sunday);
  timed.run(sunday,30,1800,sunday);
  const { coach, load } = insights();
  for (const part of [coach, load]) {
    assert.deepEqual([part.plannedMinutes, part.recordedSeconds, part.minutes], [20, 4300, 92]);
  }
});

test('zone totals validate the whole request before writing, replace days and expire on day 29', () => {
  const kv = new Map();
  let today = '2026-03-12';
  const store = healthSummaries(kv, () => today, message => new Error(message));
  const row = { date: '2026-02-13', zoneMinutes: [0,5,2,20,10] };
  store.upload({days:[row]});
  const before = store.version;
  store.upload({days:[row]});
  assert.equal(store.version,before);
  const one = { ...row, date:today };
  for (const bad of [{...row, date:'2026-02-29'}, {...row, date:'2026-02-12'}, {...row, date:'2026-03-13'},
    { ...row, samples:[70] }, {...row, zoneMinutes:'1,2,3,4,5'}, {...row, zoneMinutes:[1,2,3,4]},
    {...row, zoneMinutes:[0,0,1.1,0,0]}, {...row, zoneMinutes:[0,1441,0,0,0]}, {...row, zoneMinutes:[0,1440,1,0,0]},
    {...row, zoneMinutes:[-1,0,0,0,0]}, one, null]) {
    assert.throws(() => store.upload({days:[one,bad]}));
    assert.deepEqual(store.days,{ [row.date]: row.zoneMinutes });
    assert.equal(store.version,before);
  }
  assert.throws(() => store.upload({days:[]}));
  assert.throws(() => store.upload({days:[one], hrSamples:[]}));
  store.upload({days:[{...row,zoneMinutes:[0,0,0,0,0]},one]});
  assert.deepEqual(store.days[row.date],[0,0,0,0,0]);
  today = '2026-03-13';
  store.prune();
  assert.deepEqual(store.days,{ [one.date]: one.zoneMinutes });
  assert.throws(() => store.clear({date:'2026-03-12'}));
  store.clear({});
  assert.deepEqual(store.days,{});
});

test('Sunday recap uses server calendar weeks, matched sets, known muscles and dated Oura averages', t => {
  const {add,kv,insights} = fixture(t);
  add('2026-12-06','bench',90);
  add('2026-12-07','bench',100,{n:2});
  add('2026-12-09','incline',80);
  add('2026-12-11','aeropull',null,{kind:'AERO'});
  add('2026-12-13',null,50,{variant:'quad'});
  add('2026-12-14','row',300);
  kv.set('tonal_movements',{list:[{id:'quad',muscles:['Quads']}]});
  const entities = {readiness:'sensor.ready',ourahours:'sensor.hours',hrv:'sensor.hrv'};
  const history = {};
  for (const [field,id] of Object.entries(entities)) {
    const nights = {};
    for (let day=1; day<=14; day++) nights['2026-12-' + String(day).padStart(2,'0')] = {
      value: day === 14 ? 1 : field === 'readiness' ? day < 7 ? 70 : 80 : field === 'hrv' ? 49 : 7.5 };
    history[field] = {id,nights};
  }
  kv.set('oura_history', history);
  const zones = { '2026-12-06':[0,1,2,3,4], '2026-12-07':[0,1,2,3,4], '2026-12-13':[0,0,0,7,8], '2026-12-14':[5,0,0,0,0] };
  const { coach } = insights({entities,zones});
  assert.deepEqual([coach.sunday,coach.start,coach.end],[true,'2026-12-07',sunday]);
  assert.deepEqual([coach.sessions,coach.lifts,coach.aero,coach.minutes,coach.volumeLb,coach.previousVolumeLb], [4,3,1,80,3300,900]);
  assert.deepEqual(coach.muscles,['Chest','Quads']);
  assert.ok(coach.missed.includes('Upper back'));
  assert.deepEqual(coach.zoneMinutes,[0,1,2,10,12]);
  assert.equal(coach.daysWithZones,2);
  assert.equal(coach.gains.length,1);
  assert.match(coach.gains[0], /Bench Press.*100 lb.*up 10 lb/);
  assert.deepEqual([coach.readiness,coach.sleepHours,coach.hrv], [80,7.5,49]);
  assert.deepEqual(coach.trend,['readiness +10 points','sleep unchanged','HRV unchanged']);
  assert.doesNotMatch(JSON.stringify(coach),/private name|not for coaching|sensor\.|sample/i);
  const monday = insights({ date:'2026-12-14',entities,zones });
  assert.deepEqual(monday.coach,{...coach,sunday:false});
  assert.ok(monday.load.muscles.includes('Upper back'));
  assert.equal(insights({entities:{...entities,hrv:'sensor.new'}}).coach.hrv,null);
});

test('no false progress between exercise variants, rep counts, modes and easy sessions', t => {
  const {add,insights} = fixture(t);
  add('2026-12-06','bench',70);
  add('2026-12-07','bench',80,{variant:'custom'});
  add('2026-12-07','bench',80,{reps:7});
  add('2026-12-07','bench',80,{mode:'chains'});
  add('2026-12-07','bench',80,{effort:'easy'});
  assert.deepEqual(insights().coach.gains,[]);
  assert.deepEqual(insights().load.reasons,[]);
  const recap = () => insights().coach.highlights.join(' ');
  assert.match(recap(),/No matching sets/);
  assert.doesNotMatch(recap(),/No heavier sets/);
  add('2026-12-07','bench',70);
  assert.match(recap(),/No heavier sets/);
  assert.doesNotMatch(recap(),/No matching sets/);
});

test('a volume increase combines with zone 4–5 work or recent repeated muscle groups', t => {
  const {add,insights} = fixture(t);
  add('2026-12-02','deadlift',100);
  add('2026-12-05','bench',100);
  add('2026-12-09','deadlift',100);
  add('2026-12-12','bench',75,{n:3});
  const { load } = insights();
  assert.equal(load.reasons.length,1);
  assert.equal(recovery(null,now,load).suggestedMinutes,45);
  assert.equal(insights({zones:{'2026-12-10':[0,0,0,50,0]}}).load.reasons.length,1);
  const zones = insights({zones:{'2026-12-12':[0,0,0,15,10]}}).load;
  assert.equal(zones.reasons.length,2);
  assert.deepEqual([recovery(null,now,zones).suggestedMinutes, recovery(null,now,zones).level], [20,'tired']);
  add(sunday,'incline',65,{n:3});
  const repeated = insights().load;
  assert.match(repeated.reasons[1], /chest/);
  assert.equal(recovery(null,now,repeated).suggestedMinutes,20);
});

test('HRV is a corroborating trend only, in ms, with fresh dated nights and a personal baseline', () => {
  const {sensors,path} = ouraQuery({hrv:'sensor.oura_hrv'},now);
  assert.match(path,/sensor\.oura_hrv/);
  const history = Array.from({length:10}, (_,i) => {
    const date = '2026-12-' + String(i+3).padStart(2,'0');
    return {entity_id:'sensor.oura_hrv', state:i===9 ? '70' : '110',
      last_updated:date+'T09:00:00', attributes:{data_date:date, unit_of_measurement:'ms'}};
  });
  const ouraHistory = ouraBaseline(new Map(),sensors,history,{},now);
  const body = { hrv:{value:70,unit:'ms',date:sunday,at:now.toISOString()},ouraHistory,
    withings:{value:90,at:now.toISOString()} };
  const load = { reasons:['25 min in zones 4–5'] };
  const alone = recovery(body,now);
  assert.deepEqual([alone.source,alone.hrvDip,alone.suggestedMinutes,alone.baseline.hrv.median],['withings',true,45,110]);
  const together = recovery(body,now,load);
  assert.equal(together.highLoad,true);
  assert.equal(together.suggestedMinutes,20);
  for (const item of [{unit:'score'}, {date:'2026-12-12'}, {date:undefined}, {value:110}]) {
    const result = recovery({...body,hrv:{...body.hrv,...item}},now,load);
    assert.equal(result.hrvDip,false);
    assert.equal(result.suggestedMinutes,45);
  }
  assert.equal(recovery({...body, readiness:{value:88,at:now.toISOString()}},now).source,'oura');
});

test('bodyweight recaps use known groups and suggest training without extra equipment', t => {
  const { add, kv, insights } = fixture(t);
  kv.set('training_profile', { equipment: 'bodyweight' });
  add(sunday, 'bwSquat', null);
  const first = insights();
  assert.deepEqual(first.load.muscles, ['Quads']);
  assert.equal(first.load.weightedDays, 0);
  assert.equal(first.coach.volumeLb, 0);
  assert.doesNotMatch(first.coach.next, /resistance|Aero|weight(s)? on/i);
  add(sunday, 'bwBridge', null);
  add(sunday, 'bwPush', null);
  const { coach } = insights();
  assert.deepEqual(coach.muscles, ['Chest', 'Hamstrings and glutes', 'Quads']);
  assert.doesNotMatch(coach.next, /Aero|resistance/i);
  assert.doesNotMatch(coach.highlights.join(' '), /heavier sets|No muscle groups/i);
});

test('midweek review keeps the completed dates and moves the recommendation to this week', t => {
  const { add, kv, insights } = fixture(t);
  const onWednesday = () => insights({ date:'2026-12-16' }).coach;
  assert.match(onWednesday().highlights[0], /last week/);
  add(sunday, 'deadlift', 45);
  assert.match(insights().coach.highlights[0], /from last week/);
  assert.match(onWednesday().highlights[0], /week before/);
  kv.set('training_profile', { equipment: 'bodyweight' });
  const current = insights().coach, prior = onWednesday();
  assert.equal(prior.end, current.end);
  assert.equal(prior.sessions, 1);
  assert.match(current.next, /next week/);
  assert.match(prior.next, /this week/);
});
