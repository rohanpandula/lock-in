import crypto from 'node:crypto';
import { openDb } from './db.js';
import { fileURLToPath } from 'node:url';
import qrcode from './vendor/qrcode.mjs';

const hash = s => crypto.createHash('sha256').update(s).digest('hex');
const lifetime = 180 * 86400;
export function inviteURL(code, origin) {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Use an HTTPS pairing origin.');
  return url.origin + '/#pair=' + code;
}
export function invite(code, origin) {
  // A self-hosted server must never direct a pairing code to a different installation.
  if (!origin) return {code, qr:null};
  const qr = qrcode(0, 'M');
  qr.addData(inviteURL(code, origin));
  qr.make();
  return {code,qr:qr.createSvgTag(6,24)};
}

export function pairing({db,kv}) {
  const devices = () => kv.get('devices', []).filter(d => d.until > Date.now());
  const digest = req => hash(/(?:^|;\s*)lk=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1] || '');
  const scope = device => device.profile ?? 'owner'; // Pre-profile device tokens belong to the original log.
  const profiles = () => kv.get('profiles', []);
  const pending = () => kv.get('invites', []).filter(p => p.expires > Date.now() && p.tries > 0);
  function create(issuer = 'owner', newName = null) {
    if (newName && issuer !== 'owner') throw new Error('Only the owner can create profiles.');
    db.exec('BEGIN IMMEDIATE');
    try {
      const invites = pending().filter(p => p.issuer !== issuer);
      let code;
      do { code = String(crypto.randomInt(100000000)).padStart(8,'0'); }
      while (invites.some(p => p.hash === hash(code)));
      invites.push({issuer,newName,hash:hash(code),expires:Date.now()+300000,tries:5});
      kv.set('invites',invites);
      db.exec('COMMIT');
      return code;
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  function redeem(code, label, secure) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const invites = pending();
      const p = typeof code === 'string' && /^\d{8}$/.test(code) && invites.find(i => i.hash === hash(code));
      if (!p) {
        if (invites.length) kv.set('invites',invites.map(i => ({...i,tries:i.tries-1})));
        db.exec('COMMIT');
        return null;
      }
      kv.set('invites',invites.filter(i => i !== p));
      const profile = p.newName ? crypto.randomUUID() : p.issuer;
      if (p.newName) kv.set('profiles', [...profiles(), {id:profile,name:p.newName}]);
      const token = crypto.randomBytes(32).toString('hex');
      const device = { id:crypto.randomUUID(), profile, name:String(label || 'Browser').slice(0,50), hash:hash(token),
        created:Date.now(), until:Date.now()+lifetime*1000 };
      kv.set('devices', [...devices(), device]);
      db.exec('COMMIT');
      return 'lk='+token+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+lifetime+(secure ? '; Secure' : '');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  function profile(req) {
    const device = devices().find(d => d.hash === digest(req));
    return device ? scope(device) : null;
  }
  return {
    create, redeem, profile, profiles,
    valid:req => profile(req) !== null,
    list:req => {
      const id = profile(req);
      return devices().filter(d => scope(d) === id).map(({id,name,created,hash}) => ({id,name,created,current:hash === digest(req)}));
    },
    revoke:(id, profileId='owner') => kv.set('devices',devices().filter(d=>scope(d)!==profileId || d.id !== id)),
    reset:() => { kv.set('devices',[]); kv.set('invites',[]); kv.set('pairing',null); },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.umask(0o077);
  const store = openDb(process.env.DATA_DIR || fileURLToPath(new URL('../data/',import.meta.url)));
  const auth = pairing(store);
  if (process.argv[2] === '--reset') auth.reset();
  const profile = process.argv[2] === '--profile' ? process.argv[3] : 'owner';
  if (process.argv[2] === '--list') console.table(auth.profiles());
  else if (profile === 'owner' || auth.profiles().some(p => p.id === profile)) {
    const code = auth.create(profile);
    if (process.env.LOCKIN_PUBLIC_ORIGIN && (process.stdout.isTTY || process.argv.includes('--qr'))) {
      const qr = qrcode(0,'M');
      qr.addData(inviteURL(code,process.env.LOCKIN_PUBLIC_ORIGIN));
      qr.make();
      console.log(qr.createASCII(1,4));
    }
    console.log('Pair one device in the next five minutes using',code);
  } else { console.error('Unknown profile. Run with --list to see existing logs.'); process.exitCode = 1; }
  store.db.close();
}
