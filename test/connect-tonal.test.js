import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectTonal } from '../src/connect-tonal.js';
import { makeTonal } from '../src/tonal.js';
import { openDb } from '../src/db.js';
import { startMock, MOVEMENTS } from './mock.js';

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lockin-connect-'));
  const store = openDb(dir);
  const mock = await startMock();
  t.after(() => { mock.close(); store.db.close(); rmSync(dir, { recursive:true }); });
  const base = 'http://127.0.0.1:' + mock.port;
  const env = { TONAL_AUTH_BASE:base, TONAL_API_BASE:base };
  return { ...store, state:mock.state, client:makeTonal({ kv:store.kv, env }),
    connect:pw => connectTonal(store, 'sample@example.com', pw, env) };
}

test('local connect verifies a profile and library, then the running client can refresh with tokens alone', async t => {
  const { kv, db, state, connect, client } = await fixture(t);
  assert.equal(client.configured(), false);
  assert.equal(await connect('pw'), MOVEMENTS.length);
  assert.equal(state.logins, 1);
  assert.equal(client.configured(), true);
  assert.equal(await client.userId(), 'u1');
  assert.equal((await client.movements()).length, MOVEMENTS.length);
  const saved = db.prepare("SELECT * FROM kv").all();
  assert.doesNotMatch(JSON.stringify(saved), /sample@example|password|"pw"/);
  kv.set('tonal_tokens', { ...kv.get('tonal_tokens'), exp:0 });
  assert.equal((await client.strength()).overall, 501);
  assert.equal(state.logins, 2);
  assert.equal(state.created.length, 0);
});

test('failed sign-in, refused API request and account mismatch leave existing tokens intact', async t => {
  const { kv, state, connect } = await fixture(t);
  kv.set('tonal_tokens', { refresh_token:'existing' });
  await assert.rejects(connect('incorrect'), /Wrong email or password/);
  state.expireNext = true;
  await assert.rejects(connect('pw'), /Could not verify/);
  assert.equal(state.logins, 2);
  kv.set('tonal_user_id', 'other');
  await assert.rejects(connect('pw'), /different Tonal profile/);
  assert.equal(kv.get('tonal_user_id'), 'other');
  assert.equal(kv.get('tonal_tokens').refresh_token, 'existing');
  assert.equal(kv.get('tonal_movements'), null);
});
