// Fake Tonal + Home Assistant, shaped like the real responses, for tests and local demos.
import http from 'node:http';

const jwt = (expSec) => `x.${Buffer.from(JSON.stringify({ exp: expSec })).toString('base64url')}.y`;
const NAMES = ['Bench Press', 'Barbell Front Squat', 'Incline Chest Press', 'Standing Lateral Raise', 'Overhead Triceps Extension', 'Incline Chest Fly',
  'Barbell RDL', 'Neutral Lat Pulldown', 'Barbell Bent Over Row', 'Chest Supported Row', 'Standing Face Pull', 'Incline Biceps Curl', 'Hammer Curl', 'Bulgarian Split Squat',
  'Standing Overhead Press', 'Seated Overhead Press', 'Neutral Grip Deadlift', 'Pallof Press', 'Reverse Crunch', 'Aero Pull', 'Aero Mini Pull', 'Aero Chop', 'Aero Twist', 'Aero Lunge', 'Goblet Squat', 'Barbell Glute Bridge', 'Straight Arm Pulldown', 'Triceps Kickback', 'Reverse Fly', 'Front Raise', 'Barbell Back Squat', 'Lying Hamstring Curl', 'Standing Hamstring Curl', 'Seated Leg Extension', 'Bench Chest Fly', 'Chest Supported Reverse Fly', 'Seated Lateral Raise', 'Standing Chest Press'];
const MUSCLES = { 'Goblet Squat': ['Quads'] };
export const MOVEMENTS = NAMES.map((name, i) => ({ id: `mv-${i}`, name, countReps: !name.startsWith('Aero'), isAlternating: false, muscleGroups: MUSCLES[name] || [], onMachineInfo: { accessory: 'Handles' } }));
const id = (n) => MOVEMENTS.find((m) => m.name === n).id;

export function startMock({ activityTime = new Date().toISOString() } = {}) {
  const state = { custom: [], additionalSets: [], created: [], logins: 0, expireNext: false };
  const set = (name, w, reps, extra = {}) => ({ movementId: id(name), avgWeight: w, baseWeight: w, repCount: reps, warmUp: false, ...extra });
  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : null;
    const url = new URL(req.url, 'http://x');
    const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    const p = url.pathname;
    if (p === '/oauth/token') {
      state.logins++;
      if (body.grant_type === 'password' && body.password !== 'pw') return json(403, { error: 'invalid_grant', error_description: 'Wrong email or password.' });
      return json(200, { id_token: jwt(Math.floor(Date.now() / 1000) + 36000), refresh_token: 'r1', expires_in: 36000 });
    }
    if (p.startsWith('/v6/')) {
      if (!req.headers.authorization?.startsWith('Bearer x.')) return json(401, {});
      if (state.expireNext) { state.expireNext = false; return json(401, {}); }
      if (p === '/v6/users/userinfo') return json(200, { id: 'u1' });
      if (p === '/v6/movements') return json(200, [...MOVEMENTS, ...state.custom]);
      if (p === '/v6/fixtures/u1/custom') return json(200, state.extra || []);
      if (state.history && p === '/v6/users/u1/activity-summaries') {
        res.setHeader('pg-total', String(state.history.length));
        return json(200, state.history);
      }
      if (state.history && p === '/v6/users/u1/activities') return json(200, []);
      if (state.history && p === '/v6/users/u1/workout-activities/first') {
        return json(200, {id:'first', userId:'u1', completed:true, beginTime:activityTime,
          workoutSetActivity:[set('Incline Chest Press', 20, 8, {warmUp:true}), set('Incline Chest Press', 50, 6)]});
      }
      if (p === '/v6/users/u1/activities') return json(200, [
        { activityId: 'act-1', activityTime, activityType: 'workout', workoutPreview: { workoutTitle: state.workoutTitle ?? 'Lock In 1130 45', targetArea: 'FULL BODY', totalDuration: 2500, totalVolume: 9000 } },
        { activityId: 'act-2', activityTime, activityType: 'workout', workoutPreview: { workoutTitle: 'Coach Joe Upper Burn', targetArea: 'UPPER BODY', totalDuration: 1800, totalVolume: 5000 } },
      ]);
      if (p === '/v6/users/u1/workout-activities/act-1') return json(200, { workoutSetActivity: state.workoutSets ?? [...state.additionalSets,
        set('Incline Chest Press', 60, 5, { warmUp: true }), set('Incline Chest Press', 95, 10, { chains: true }), set('Incline Chest Press', 95, 10, { chains: true }), set('Incline Chest Press', 95, 10, { chains: true }),
        set('Barbell Front Squat', 80, 8), set('Barbell Front Squat', 80, 7), set('Barbell Front Squat', 80, 6)] });
      if (p === '/v6/users/u1/workout-activities/act-2') return json(200, { workoutSetActivity: [set('Goblet Squat', 40, 12, { eccentric: true })] });
      if (p === '/v6/users/u1/strength-scores/current') return json(200, [{ strengthBodyRegion: 'Upper', score: 525 }, { strengthBodyRegion: 'Core', score: 489 }, { strengthBodyRegion: 'Lower', score: 490 }, { strengthBodyRegion: '', score: 501 }]);
      if (p === '/v6/user-workouts' && req.method === 'POST') {
        // Tonal rejects nulls and unknown movements.
        const bad = !body.title || !Array.isArray(body.sets) || body.sets.some((s) => Object.values(s).some((v) => v === null) || ![...MOVEMENTS, ...state.custom, ...(state.extra || [])].some((m) => m.id === s.movementId));
        if (bad) return json(400, { error: 'bad workout' });
        state.created.push(body);
        return json(200, { id: `w-${state.created.length}` });
      }
    }
    if (p.startsWith('/api/')) {
      if (req.headers.authorization !== 'Bearer hatoken') return json(401, {});
      const now = Date.now();
      const states = { 'sensor.withings': ['56', 'points'], 'sensor.weight': ['212.4', 'lb'], 'sensor.fat': ['27.5', '%'], 'sensor.readiness': [state.readiness ?? '82', ''], 'sensor.sleep': ['unavailable', ''] };
      const m = p.match(/^\/api\/states\/(.+)$/);
      if (m) { const s = states[decodeURIComponent(m[1])]; return s ? json(200, { state: s[0], attributes: { unit_of_measurement: s[1] }, last_changed: new Date(now).toISOString() }) : json(404, {}); }
      if (p.startsWith('/api/history/period/')) return json(200, [[
        { state: '218.0', last_changed: new Date(now - 29 * 864e5).toISOString() }, { state: '214.4', last_changed: new Date(now - 6.5 * 864e5).toISOString() }, { state: '212.4', last_changed: new Date(now).toISOString() }]]);
    }
    json(404, { error: 'not found' });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve({ port: server.address().port, state, close: () => server.close() });
    });
  });
}
