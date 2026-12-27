import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTonal, matchMovement } from '../src/tonal.js';
import { resolveMoves, importKeys } from '../src/movements.js';

const credentials = { TONAL_EMAIL:'member@example.invalid', TONAL_PASSWORD:'sample' };
const old = { id_token:'old', refresh_token:'first', exp:Date.now() + 3600e3 };
const success = () => Response.json({ id_token:'new', refresh_token:'second', expires_in:3600 });
const denied = () => Response.json({ error:'invalid_grant' }, { status:403 });

// All identity and API responses are local fixtures, including the delayed 401.
function clientFor(t, { tokens, env = {}, grant = success, movements = () => Response.json([]) } = {}) {
  const kv = new Map();
  if (tokens) kv.set('tonal_tokens',tokens);
  const grants = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/oauth/token')) {
      const body = JSON.parse(options.body);
      grants.push(body.grant_type);
      return grant(body);
    }
    assert.ok(url.endsWith('/v6/movements'));
    return movements(options.headers.Authorization);
  });
  const client = makeTonal({kv,env});
  return { kv, grants, read:() => client.movements(0) };
}

test('parallel sign-ins share one grant and a failed attempt can be retried', async t => {
  let reject = true;
  const { read, grants } = clientFor(t,{env:credentials,grant:() => reject ? denied() : success()});
  const failed = await Promise.allSettled([read(),read(),read()]);
  assert.ok(failed.every(result => result.status === 'rejected' && /Tonal login failed/.test(result.reason.message)));
  assert.deepEqual(grants,['password']);
  reject = false;
  await Promise.all([read(),read()]);
  assert.deepEqual(grants,['password','password']);
});

test('concurrent expired sessions rotate once and keep the new refresh token', async t => {
  const { read, kv, grants } = clientFor(t,{
    tokens:{...old,exp:0},
    grant:body => { assert.equal(body.refresh_token,'first'); return success(); },
  });
  await Promise.all([read(),read(),read()]);
  assert.deepEqual(grants,['refresh_token']);
  assert.equal(kv.get('tonal_tokens').refresh_token,'second');
});

test('a refresh failure shares the configured password fallback', async t => {
  const { read, grants } = clientFor(t,{
    tokens:{...old,exp:0},env:credentials,
    grant:body => body.grant_type === 'refresh_token' ? denied() : success(),
  });
  await Promise.all([read(),read()]);
  assert.deepEqual(grants,['refresh_token','password']);
});

test('simultaneous and late 401s reuse a single renewal', async t => {
  const late = Promise.withResolvers();
  let rejects = 0;
  const { read, grants } = clientFor(t,{
    tokens:old,
    movements:async auth => {
      if (auth === 'Bearer old') {
        if (++rejects === 3) await late.promise;
        return Response.json({}, {status:401});
      }
      assert.equal(auth,'Bearer new');
      return Response.json([]);
    },
  });
  const [first,second,third] = [read(),read(),read()];
  await Promise.all([first,second]);
  late.resolve();
  await third;
  assert.equal(rejects,3);
  assert.deepEqual(grants,['refresh_token']);
});

test('a second 401 fails without a retry loop', async t => {
  const { read, grants } = clientFor(t,{tokens:old,movements:() => Response.json({}, {status:401})});
  await assert.rejects(read(),/401/);
  assert.deepEqual(grants,['refresh_token']);
});

test('automatic aliases require a single unambiguous catalog result in either order', () => {
  const a = {id:'a',name:'Incline Bench Press'};
  const b = {id:'b',name:'Incline Press'};
  const standard = {id:'stock',name:'Incline Chest Press'};
  const resolve = catalog => resolveMoves(catalog,{},['incline']).incline;
  assert.deepEqual(resolve([a]),{...a,exact:true});
  assert.equal(importKeys([a],{}).get(a.id),'incline');
  for (const catalog of [[a,b],[b,a],[a,{...a,id:'other'}],[a,b,{...b,id:'other'}]]) {
    assert.equal(resolve(catalog),null);
    assert.equal(importKeys(catalog,{}).has(a.id),false);
  }
  assert.equal(matchMovement([standard.name,a.name,b.name],[a,b]),null);
  assert.equal(resolve([a,b,standard]).id,'stock');
  assert.equal(resolve([standard,{...standard,id:'other'},a]),null);
  assert.equal(resolve([a,b,{...standard,custom:true}]).id,'stock');
  assert.equal(resolveMoves([a,b],{incline:{id:'b'}},['incline']).incline.id,'b');
  const shared = resolveMoves([{id:'shared',name:'Overhead Press'}],{},['ohp','seatedohp']);
  assert.deepEqual(shared,{ohp:null,seatedohp:null});
});

const summary = (id, day = 1, overrides = {}) => ({
  id, userId:'user', completed:true, activityType:'Internal', name:`Lift ${id}`,
  timestamp:`2026-01-0${day}T18:00:00Z`, targetArea:'', duration:1800, totalVolume:420, ...overrides,
});
const detail = row => ({
  id:row.id, userId:row.userId, completed:true, beginTime:row.timestamp,
  workoutSetActivity:[{movementId:'press', repCount:10}],
});
function historyClient(t, reply) {
  const kv = new Map([['tonal_user_id','user'],['tonal_tokens',old]]);
  const writes = t.mock.method(kv,'set');
  const requests = [];
  t.mock.method(globalThis,'fetch', async (url, options) => {
    const {pathname,search} = new URL(url);
    assert.equal(options.method,'GET');
    assert.ok(pathname.startsWith('/v6/users/user/'));
    const path = pathname.slice('/v6/users/user/'.length) + search;
    requests.push(path);
    return reply(path,new Headers(options.headers));
  });
  const client = makeTonal({kv,env:{TONAL_DELAY_MS:'0'}});
  return { client, requests, writes };
}

// Simulate a server returning fewer rows per page than the requested limit.
function page(rows, headers, cap = rows.length) {
  assert.match(headers.get('pg-offset'),/^\d+$/);
  assert.match(headers.get('pg-limit'),/^[1-9]\d*$/);
  const offset = Number(headers.get('pg-offset'));
  const size = Math.min(cap,Number(headers.get('pg-limit')));
  assert.ok(!rows.length || offset < rows.length);
  return Response.json(rows.slice(offset,offset + size),{headers:{'pg-total':String(rows.length)}});
}

test('summary pages import only new completed workouts for this profile, newest first', async t => {
  const rows = [
    summary('known'), summary('older',2), summary('external',3,{activityType:'External'}),
    summary('pending',4,{completed:false}), summary('deleted',5,{deletedAt:'2026-01-06T00:00:00Z'}),
    summary('other',6,{userId:'another'}), summary('older',2), summary('newer',7),
  ];
  const {client,requests} = historyClient(t,(path,headers) => {
    if (path === 'activity-summaries') return page(rows,headers,4);
    const row = rows.find(r => path === `workout-activities/${r.id}`);
    assert.ok(row, path);
    return Response.json(detail(row));
  });
  const known = new Set(['known']);
  const found = await client.fetchNew(known);
  assert.deepEqual(found.map(({activity,detail}) => [
    activity.activityId, activity.activityTime, activity.workoutPreview.workoutTitle, detail.id,
  ]), [['newer',rows[7].timestamp,'Lift newer','newer'],['older',rows[1].timestamp,'Lift older','older']]);
  assert.equal(found[0].activity.workoutPreview.totalDuration,1800);
  assert.equal(found[0].activity.workoutPreview.totalVolume,420);
  assert.deepEqual(requests.filter(p => p.startsWith('workout-')).sort(),['workout-activities/newer','workout-activities/older']);
  assert.deepEqual([...known],['known']);
  requests.length = 0;
  assert.deepEqual(await client.fetchNew(new Set(['known','older','newer'])),[]);
  assert.deepEqual(requests,['activity-summaries','activity-summaries']);
});

test('six new workouts use paginated bulk details joined by ID, not page position', async t => {
  const rows = Array.from({length:6},(_,i) => summary(String(i+1),i+1));
  const details = [rows[2],rows[5],rows[1],rows[3],rows[4],rows[0]].map(detail);
  const {client,requests} = historyClient(t,(path,headers) => {
    if (path === 'activity-summaries') return page(rows,headers);
    assert.equal(path,'workout-activities');
    return page(details,headers,3);
  });
  const found = await client.fetchNew(new Set());
  assert.deepEqual(requests,['activity-summaries','workout-activities','workout-activities']);
  assert.deepEqual(found.map(r => r.activity.activityId),['6','5','4','3','2','1']);
  for (const {activity,detail} of found) assert.equal(detail.id,activity.activityId);
});

test('missing sets or mismatched workout and profile IDs leave the import retryable', async t => {
  const row = summary('lift');
  let result;
  const {client,requests,writes} = historyClient(t,(path,headers) => {
    if (path === 'activity-summaries') return page([row],headers);
    return Response.json(result);
  });
  const known = new Set();
  for (const change of [{workoutSetActivity:null},{id:'unrelated'},{userId:'another'}]) {
    result = {...detail(row),...change};
    await assert.rejects(client.fetchNew(known),/incomplete workout/);
    assert.deepEqual(requests.splice(0),['activity-summaries','workout-activities/lift']);
    assert.equal(known.size,0);
    assert.equal(writes.mock.callCount(),0);
  }
  result = detail(row);
  assert.equal((await client.fetchNew(known)).length,1);
});

test('legacy activities are used only when the first summary request is unsupported', async t => {
  let status = 405;
  const {client,requests} = historyClient(t,(path,headers) => {
    if (path === 'activities?limit=20') return Response.json([]);
    if (status === 200) return page([],headers);
    if (status === 404 && headers.get('pg-offset') === '0') return page([summary('a'),summary('b')],headers,1);
    return Response.json({},{status});
  });
  assert.deepEqual(await client.fetchNew(new Set()),[]);
  assert.deepEqual(requests.splice(0),['activity-summaries','activities?limit=20']);
  status = 200;
  assert.deepEqual(await client.fetchNew(new Set()),[]);
  assert.deepEqual(requests.splice(0),['activity-summaries']);
  for (status of [403,429,500,404]) {
    await assert.rejects(client.fetchNew(new Set()),new RegExp(String(status)));
    assert.deepEqual(requests.splice(0),status === 404 ? ['activity-summaries','activity-summaries'] : ['activity-summaries']);
  }
});

test('legacy activity IDs are deduplicated and incomplete details stay retryable', async t => {
  const kv = new Map([['tonal_user_id','user'],['tonal_tokens',old]]);
  const client = makeTonal({kv, env:{TONAL_DELAY_MS:'0'}});
  let requests = 0;
  t.mock.method(globalThis,'fetch', async url => {
    if (url.endsWith('/activity-summaries')) return Response.json({},{status:404});
    if (url.endsWith('/activities?limit=20')) return Response.json([1,2,'2',null].map(activityId => ({activityId, workoutPreview:{}})));
    assert.ok(url.endsWith('/workout-activities/2'));
    requests++;
    return Response.json(requests === 1 ? {} : {beginTime:'2026-01-01T12:00:00Z', workoutSetActivity:[]});
  });
  const known = new Set(['1']);
  await assert.rejects(client.fetchNew(known), /incomplete workout/);
  assert.equal((await client.fetchNew(known)).length, 1);
  assert.equal(requests, 2);
  assert.deepEqual([...known], ['1']);
});

test('an unusable legacy date is retryable, including a valid begin time fallback', async t => {
  const kv = new Map([['tonal_user_id', 'user'], ['tonal_tokens', old]]);
  const client = makeTonal({ kv, env: { TONAL_DELAY_MS: '0' } });
  let beginTime;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/activity-summaries')) return Response.json({}, { status: 404 });
    if (url.endsWith('/activities?limit=20')) {
      return Response.json([{ activityId: 'lift', activityTime: 'unusable', workoutPreview: {} }]);
    }
    assert.ok(url.endsWith('/workout-activities/lift'));
    return Response.json({ beginTime, workoutSetActivity: [] });
  });
  const known = new Set();
  await assert.rejects(client.fetchNew(known), /workout date/);
  assert.equal(known.size, 0);
  beginTime = '2026-01-01T12:00:00Z';
  const [item] = await client.fetchNew(known);
  assert.equal(item.activity.activityTime, beginTime);
});

test('legacy workout flags and identity are respected without requiring fields older clients omit', async t => {
  const kv = new Map([['tonal_user_id', 'user'], ['tonal_tokens', old]]);
  const client = makeTonal({ kv, env: { TONAL_DELAY_MS: '0' } });
  const record = { activityId:'a', workoutPreview:{ beginTime:'2026-12-24T20:00:00Z' } };
  const detail = { workoutSetActivity:[] };
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/activity-summaries')) return Response.json({}, { status:404 });
    if (url.endsWith('/activities?limit=20')) return Response.json([record]);
    assert.ok(url.endsWith('/workout-activities/a'));
    return Response.json(detail);
  });
  const read = () => client.fetchNew(new Set());
  for (const item of [record, detail]) {
    for (const [key, value] of Object.entries({completed:false, deletedAt:'2026-12-24', userId:'other', activityType:'External'})) {
      item[key] = value;
      assert.deepEqual(await read(), []);
      delete item[key];
    }
  }
  detail.id = 'b';
  await assert.rejects(read, /incomplete workout details/);
  detail.id = 'a';
  assert.equal((await read())[0].activity.activityTime, record.workoutPreview.beginTime);
  record.activityTime = '2026-02-29T14:00:00Z';
  detail.beginTime = '2026-12-25T19:00:00Z';
  assert.equal((await read())[0].activity.activityTime, detail.beginTime);
  record.workoutPreview.beginTime = detail.beginTime = record.activityTime;
  await assert.rejects(read, /invalid workout date/);
  detail.beginTime = '2024-02-29T00:30:00+02:00';
  assert.equal((await read())[0].activity.activityTime, detail.beginTime);
});
