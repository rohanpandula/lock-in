import {DEFAULT_PREFS, EFFORTS, MINUTES, prescribeAero, prescribeLift} from './program.js';

export const bodyMoves = {
  bwSquat: 'Bodyweight Squat', bwPush: 'Wall Push-up', bwBridge: 'Glute Bridge',
  bwDog: 'Bird Dog', bwRaise: 'Calf Raise', bwAngels: 'Wall Angels',
  bwLunge: 'Reverse Lunge', bwBug: 'Dead Bug', bwStep: 'Side Step',
};

export function bodyweightPlan(minutes, effort = 'normal') {
  const n = {20:4,45:7,60:9}[minutes];
  const sets = (minutes === 20 ? 3 : 4) - (effort === 'easy' ? 1 : 0);
  const items = Object.entries(bodyMoves).slice(0,n).map(([key,name]) => ({
    id:key+'-main', key, name, sets, reps:[6,10], rest:60, alts:[], perSide:['bwDog','bwLunge','bwBug'].includes(key),
    target:'Log the reps you completed. No added weight needed.',
  }));
  // Each pair (or final solo move) has a one-minute rest between rounds.
  // After the last round the workout opens review immediately.
  const restMinutes = sets * Math.ceil(n/2) - 1;
  return {title:'Bodyweight circuit', kind:'LIFT', effort, minutes, equipment:'bodyweight',
    est: Math.round(3 + sets*0.9*n + restMinutes), benchSetups:0,
    why:'Your equipment setting uses bodyweight moves without a bench or trainer.',
    blocks:Array.from({length:Math.ceil(n/2)},(_,i)=>({superset:i*2+1<n, items:items.slice(i*2,i*2+2)}))};
}

export function starterPlans() {
  const plans = [];
  for (const equipment of ['full','noBench','bodyweight']) for (const minutes of MINUTES) {
    for (const effort of ['normal','easy']) {
      const common = {minutes,effort,autoEffort:effort,equipment};
      const plan = equipment === 'bodyweight' ? bodyweightPlan(minutes,effort) :
        prescribeLift({ minutes,effort,today:'2026-01-01',prefs:DEFAULT_PREFS,noBench:equipment==='noBench' });
      plans.push({...plan,...common,effortLabel:EFFORTS[effort].label,effortHow:EFFORTS[effort].how,
        why:equipment==='bodyweight'?plan.why:'Start with these exercises to establish your first working sets.'});
      if (equipment !== 'bodyweight') plans.push({...prescribeAero(common), ...common,why:'A timed conditioning plan with a core finish.'});
    }
  }
  return plans;
}
