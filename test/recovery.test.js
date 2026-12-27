import test from 'node:test';
import assert from 'node:assert/strict';
import { recovery } from '../src/recovery.js';
import { decideEffort } from '../src/program.js';

const now = new Date('2026-12-14T14:30:00');
const fresh = (value, unit = '') => ({ value, unit, at: now.toISOString() });
const bed = { withings: fresh(48), wakeups: fresh(5), deep: fresh(45,'min'), light: fresh(3,'h'), rem: fresh(3600,'s') };

test('current Oura readiness alone wins over a low Withings score and short duration', () => {
  const r = recovery({ ...bed, readiness: fresh(87) }, now);
  assert.equal(r.level, 'steady');
  assert.equal(r.source, 'oura');
  assert.equal(r.bedHours, 4.75);
  assert.equal(r.hours, null);
});

test('a current Oura sleep metric wins even without readiness, including conflicting durations', () => {
  const r = recovery({ ...bed, ourahours: fresh(8,'h') }, now);
  assert.equal(r.level, 'steady');
  assert.equal(r.mismatch, true);
  assert.equal(recovery({ ...bed, sleep:fresh(82) }, now).source, 'oura');
  assert.equal(recovery({ ourahours: fresh(350,'min'), withings:fresh(94) }, now).level, 'tired');
});

test('Oura data_date overrides a recent HA restart, allowing Withings fallback', () => {
  const r = recovery({ ...bed, readiness: { ...fresh(93), date:'2026-12-13' }, sleep:fresh(123) }, now);
  assert.equal(r.source, 'withings');
  assert.equal(r.level, 'tired');
  assert.deepEqual(r.excluded, ['readiness','sleep']);
  assert.equal(r.readiness, null);
});

test('missing, invalid and stale data cannot manufacture a sleep estimate', () => {
  const r = recovery({ sleep:{ value:45, at:'2026-12-10' }, ourahours:fresh(0,'h'), withings:fresh(-1), deep:fresh(1,'h') }, now);
  assert.equal(r.source, null);
  assert.equal(r.level, 'unknown');
  assert.equal(r.bedHours, null);
  assert.equal(recovery(null,now).level, 'unknown');
});

test('poor sleep overrides high readiness and avoids all-out prescriptions', () => {
  const r = recovery({ readiness:fresh(90), sleep:fresh(58), withings:fresh(95) },now);
  assert.equal(r.source, 'oura');
  assert.equal(r.level, 'tired');
  for (const minutes of [20,45,60]) {
    const e = decideEffort({ minutes, readiness:r.readiness, fatigue:r.reason });
    assert.equal(e.effort, minutes === 60 ? 'normal' : 'easy');
    assert.match(e.why,/Oura sleep 58/);
  }
});

import { ouraBaseline, ouraQuery } from '../src/oura.js';
import { makeHA } from '../src/ha.js';

const sensors = { readiness:'sensor.ready', sleep:'sensor.sleep', ourahours:'sensor.hours' };
function night(field, date, value, hour = 12) {
  return { entity_id:sensors[field], state:String(value), last_updated:date + 'T' + hour + ':00:00',
    attributes:{ data_date:date, unit_of_measurement:field === 'ourahours' ? 'min' : '' } };
}
const prior = Array.from({length:8}, (_,i) => '2026-12-' + String(i+6).padStart(2,'0'));
const series = prior.flatMap(d => [night('readiness',d,57), night('sleep',d,68), night('ourahours',d,390)]);

test('historical median counts each night once, ignores undated, future and current data and survives HA purges', () => {
  const kv = { data:{}, get(){ return this.data; }, set(k,v){this.data=v;} };
  const extra = [night('readiness',prior[0],89,10), night('readiness',prior[1],'unavailable',13),
    night('readiness','2026-12-14',92), night('readiness','2026-12-15',80), night('readiness','2026-11-15',90)];
  const history = ouraBaseline(kv,sensors,[...series,...extra],{},now);
  assert.deepEqual(history.readiness, { n:8, median:57, latest:prior.at(-1), usable:true, series:prior.map(date => ({date,value:57})) });
  assert.equal(history.ourahours.median,6.5);
  assert.deepEqual(ouraBaseline(kv,sensors,[],{},now),history);
  const next = ouraBaseline(kv,sensors,[],{},new Date('2026-12-15T12:00:00'));
  assert.equal(next.readiness.n,9);
  assert.equal(ouraBaseline(kv,sensors,[],{},new Date('2026-12-20T12:00:00')).readiness.usable,false);
  assert.equal(ouraBaseline(kv,{readiness:'sensor.other'},[],{},now).readiness,undefined);
});

test('stronger night restores time only, while a personal dip can flag otherwise normal scores', () => {
  const kv = { get:()=>({}),set(){} };
  const readings = { ...bed, readiness:fresh(64), sleep:fresh(78), ourahours:fresh(7.5,'h') };
  const history = ouraBaseline(kv,sensors,series,{},now);
  const r = recovery({ ...readings, ouraHistory:history },now);
  assert.equal(r.suggestedMinutes,45);
  assert.equal(r.level,'tired');
  assert.equal(r.rebound,true);
  assert.equal(recovery(readings,now).suggestedMinutes,20);
  const few = ouraBaseline(kv,sensors,series.slice(0,18),{},now);
  assert.equal(recovery({ ...readings, ouraHistory:few },now).suggestedMinutes,20);
  assert.equal(recovery({ ...readings, sleep:fresh(59), ouraHistory:history },now).suggestedMinutes,20);
  const dip = recovery({ readiness:fresh(76), ouraHistory:{readiness:{usable:true,median:87}} },now);
  assert.equal(dip.level,'tired');
  assert.equal(dip.suggestedMinutes,20);
  assert.match(dip.reason,/below your median/);
  assert.equal(recovery({ ouraHistory:history, withings:fresh(80) },now).source,'withings');
  assert.equal(recovery({ ouraHistory:history },now).level,'unknown');
});

test('REST reads only selected Oura history and tolerates a failed history endpoint', async t => {
  const kv = { get:(k,d)=>d,set(){} };
  const env = { HA_URL:'http://test', HA_TOKEN:'test', HA_ENTITY_READINESS:'sensor.ready' };
  const ha = makeHA({kv,env});
  const query = ouraQuery({ ...sensors, sleep:'sensor.sleep&bad', weight:'sensor.scale' },now);
  assert.match(query.path,/filter_entity_id=sensor.ready,sensor.hours&/);
  let fail = false;
  t.mock.method(globalThis,'fetch', async url => {
    if (url.includes('/states/')) return Response.json({state:'78',last_updated:new Date().toISOString()});
    assert.match(url,/filter_entity_id=sensor.ready&/);
    const earlier = new Date(Date.now()-2*864e5).toISOString().slice(0,10);
    return fail ? new Response('',{status:503}) : Response.json([[night('readiness',earlier,80)]]);
  });
  assert.equal((await ha.body()).ouraHistory.readiness.median,80);
  fail = true;
  const body = await ha.body(0);
  assert.equal(body.readiness.value,78);
  assert.match(body.errors[0],/Oura history/);
});

test('a unique personal move can fill a missing Tonal entry without a mapping workflow', async () => {
  const { resolveMoves } = await import('../src/movements.js');
  const mine = { id:'custom-id',name:'Incline Chest Press',custom:true };
  assert.equal(resolveMoves([mine],{},['incline']).incline.id,mine.id);
  assert.equal(resolveMoves([mine,{...mine,id:'other'}],{},['incline']).incline,null);
  assert.equal(resolveMoves([{...mine,name:'Chest Press on Incline'}],{},['incline']).incline,null);
  assert.equal(resolveMoves([mine,{...mine,id:'stock',custom:false}],{},['incline']).incline.id,'stock');
});

test('changing an Oura entity invalidates both in-flight and cached readings', async t => {
  const data = new Map();
  const kv = { get: (key, fallback) => data.get(key) ?? fallback, set: (key, value) => data.set(key, value) };
  const ha = makeHA({ kv, env: { HA_URL: 'http://test', HA_TOKEN: 'test', HA_ENTITY_READINESS: 'sensor.old' } });
  const started = Promise.withResolvers();
  const gate = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.includes('/history/')) return Response.json([]);
    const old = url.endsWith('/sensor.old');
    if (old) { started.resolve(); await gate.promise; }
    return Response.json({ state: old ? '40' : '84', last_updated: new Date().toISOString() });
  });
  const pending = ha.body();
  await started.promise;
  ha.setEntities({ readiness: 'sensor.new' });
  const fresh = ha.body();
  gate.resolve();
  await pending.catch(() => {});
  assert.equal((await fresh).readiness.value, 84);
  assert.equal((await ha.body()).readiness.value, 84);
});

test('a longer rebound restores preferred time and keeps the easy prescription', () => {
  const kv = { data:{}, get(){ return this.data; }, set(k,v){this.data=v;} };
  const ouraHistory = ouraBaseline(kv, sensors, series, {}, now);
  const values = { readiness:fresh(64), sleep:fresh(78), ourahours:fresh(7.5,'h'), ouraHistory };
  for (const minutes of [60,20,45]) {
    const r = recovery(values, now, null, minutes);
    assert.equal(r.rebound,true);
    const chosen = decideEffort({minutes, rebound:r.rebound, readiness:r.readiness, fatigue:r.reason});
    assert.equal(chosen.effort, 'easy');
    assert.equal(r.suggestedMinutes, minutes);
    assert.equal(recovery({...values,sleep:fresh(45)}, now, null, minutes).suggestedMinutes,20);
  }
});
