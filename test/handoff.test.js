import test from 'node:test';
import assert from 'node:assert/strict';
import {workoutGoal, matchesSent, completedResult} from '../src/handoff.js';

test('a one-rep goal only uses matching weights, reps and working sets', () => {
  const item = {name:'Press',sets:3,reps:[8,12],suggest:{move:'hold',weight:40},target:'Stay at 40 lb.',
    last:{sets:[12,12,11].map(reps=>({weight:40,reps}))}};
  const plan = {kind:'LIFT',blocks:[{items:[item]}]};
  assert.match(workoutGoal(plan),/One rep.*40 lb.*12, 12, 11/);
  assert.match(workoutGoal({...plan,effort:'easy'}),/three reps to spare/);
  item.last.sets[0].weight = 25;
  assert.equal(workoutGoal(plan),'Press · Stay at 40 lb.');
  item.last.sets.pop();
  assert.doesNotMatch(workoutGoal(plan),/One rep/);
});

test('only a recent, uniquely identified and still pending template qualifies', () => {
  const sent = {title:'Lock In 1217 20',sentAt:100000,moves:[{id:'a'},{id:'b'},{id:'t',timed:true}]};
  const log = {title:sent.title,at:110000,sets:[{movementId:'a'},{movementId:'b'}]};
  assert.ok(matchesSent(sent,log));
  for (const override of [{title:'Other'},{at:1},{at:NaN},{sets:[]},{sets:log.sets.slice(1)},
    {sets:[...log.sets,{movementId:'z'}]}]) assert.ok(!matchesSent(sent,{...log,...override}));
  assert.ok(!matchesSent({...sent,dismissed:true},log));
  assert.ok(!matchesSent({...sent,result:{}},log));
});

test('easy day and unweighted results never promise a load increase', () => {
  const plan = {moves:[{key:'incline',id:'press',sets:3}]};
  const rows = Array(3).fill({movementId:'press',weight:40,reps:12});
  const result = completedResult({...plan,effort:'easy'},7,rows,360,'2026-12-14',()=>[]);
  assert.equal(result.minutes,6);
  assert.match(result.next,/usual working weights/);
  assert.doesNotMatch(completedResult(plan,7,[{movementId:'press',weight:null,reps:12}],0,'2026-12-14',()=>[]).next,/lb/);
});

test('completion advice explains which part of a top-rep goal is still missing', () => {
  const plan = {moves:[{key:'incline',id:'press',sets:3}]};
  const receipt = (weights,reps = 12,manual = false) => completedResult(plan,7,
    weights.map(weight => ({movementId:'press',name:'Press',weight,reps})),360,'2026-12-14',()=>[],manual).next;
  for (const manual of [false,true]) {
    assert.match(receipt([40],12,manual),/3 (working )?sets/);
    assert.match(receipt([40,30,30],12,manual),/same weight/);
    assert.match(receipt([1000,1000,1000],12,manual),/maximum weight/);
    assert.doesNotMatch(receipt([1000,1000,1000],12,manual),/1004|build toward/i);
    assert.match(receipt([40,40,40],11,manual),/12 reps/);
    assert.match(receipt([40,40,40],12,manual),/42 lb/);
  }
});
