import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeHA } from '../src/ha.js';
import { recovery } from '../src/recovery.js';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lockin-bridge-'));
  t.after(() => rmSync(dir, { recursive:true }));
  const path = join(dir,'sensors.json');
  const ha = makeHA({kv:new Map(),env:{
    LOCKIN_HA_SNAPSHOT:path, HA_ENTITY_READINESS:'sensor.oura',
    HA_ENTITY_WITHINGS:'sensor.bed',
  }});
  const put = (at, score=76) => writeFileSync(path,JSON.stringify({ at, sensors:{
    'sensor.oura':{state:String(score),last_updated:new Date(at).toISOString()},
    'sensor.bed':{state:'55',last_updated:new Date(at).toISOString()},
    _ouraHistory:[],
  }}));
  return {ha,put,path};
}

test('server snapshot preserves actual collection time, prioritizes Oura and refreshes without a browser', async t => {
  const {ha,put} = fixture(t);
  assert.equal(ha.viaSnapshot,true);
  const at = Date.now() - 31*60000;
  put(at);
  const old = await ha.body();
  assert.equal(old.at,at);
  assert.match(old.errors[0], /30 minutes/);
  assert.equal(recovery(old).source,'oura');
  put(Date.now(),81);
  const fresh = await ha.body();
  assert.deepEqual(fresh.errors,[]);
  assert.equal(recovery(fresh).readiness,81);
  put(Date.now(),'unavailable');
  assert.equal(recovery(await ha.body(0)).source,'withings');
});

test('missing, invalid, future or expired files leave training available without a false reading', async t => {
  const {ha,put,path} = fixture(t);
  await assert.rejects(ha.body(), /ha-bridge service/);
  writeFileSync(path,'{');
  await assert.rejects(ha.body(), /ha-bridge service/);
  put(Date.now()+3600000);
  await assert.rejects(ha.body(), /ha-bridge service/);
  put(Date.now()-864e5);
  await assert.rejects(ha.body(), /day old/);
});
