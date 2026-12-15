import { openDb } from './db.js';
import { makeTonal } from './tonal.js';
import { fileURLToPath } from 'node:url';

// Use isolated storage until the credentials and account have been checked.
// The interactive command never accepts an alternate authentication endpoint.
export async function connectTonal({ db, kv }, email, password, endpoints = {}) {
  if (!email?.trim() || !password) throw new Error('Enter your Tonal email and password.');
  const staged = new Map();
  const client = makeTonal({ kv: staged, retry:false, env:{
    ...endpoints, TONAL_EMAIL:email.trim(), TONAL_PASSWORD:password,
  } });
  let id, catalog;
  try {
    id = await client.userId();
    catalog = await client.movements(0);
  } catch (e) {
    if (e.message.startsWith('Tonal login failed (')) throw e;
    throw new Error('Could not verify your profile and movement library. Check the network and your Tonal app. The unofficial API may have changed.');
  }
  const tokens = staged.get('tonal_tokens');
  if (!tokens?.refresh_token) throw new Error('Tonal did not issue a refresh token. This login cannot stay connected.');
  if (!catalog.length) throw new Error('Tonal returned an empty library. No changes saved.');
  db.exec('BEGIN IMMEDIATE');
  try {
    const previous = kv.get('tonal_user_id');
    if (previous && String(previous) !== String(id)) throw new Error('This database belongs to a different Tonal profile. Use your original account.');
    kv.set('tonal_tokens', tokens);
    kv.set('tonal_user_id', id);
    kv.set('tonal_movements', staged.get('tonal_movements'));
    kv.set('tonal_status', null);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return catalog.length;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.umask(0o077);
  const store = openDb(process.env.DATA_DIR || fileURLToPath(new URL('../data/', import.meta.url)));
  try {
    let input = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) input += chunk;
    const [email, password] = input.split('\n');
    const count = await connectTonal(store, email, password);
    const auto = Number(process.env.TONAL_SYNC_HOURS ?? 3) > 0;
    console.log(`Connected. Verified ${count} movements. ${auto ? 'Automatic sync will start within a minute. Check Setup for the result.' : 'Choose Setup → Sync Tonal now.'}`);
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  } finally { store.db.close(); }
}
