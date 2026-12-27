import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { starterPlans } from '../src/starters.js';
import { allItems, patternStatus, prescribeLift, progress, MOVES } from '../src/program.js';

test('phone and browser share the current starter catalog and respect available equipment', () => {
  const published = JSON.parse(readFileSync(new URL('../public/Starters.json',import.meta.url)));
  assert.deepEqual(published, JSON.parse(JSON.stringify(starterPlans())));
  assert.equal(published.length,30);
  for (const plan of published) {
    assert.ok(allItems(plan).length);
    if (plan.equipment === 'noBench') for (const it of allItems(plan)) {
      assert.ok(!it.bench && !it.alts?.some(a=>MOVES[a.key].bench));
    }
    if (plan.equipment === 'bodyweight') {
      assert.ok(allItems(plan).every(it=>it.key.startsWith('bw')));
      // 54 seconds per move, 3 minutes to warm up, no rest after the last round.
      const estimates = {20:[19,13],45:[43,33],60:[54,41]};
      assert.equal(plan.est, estimates[plan.minutes][plan.effort === 'easy' ? 1 : 0]);
    }
  }
});

test('standing presses affect the next chest day, including after changing equipment', () => {
  const today = '2026-02-03';
  const sample = prescribeLift({today,minutes:20,noBench:true});
  assert.ok(allItems(sample).some(it=>it.key === 'standingpress'));
  const last = {standingpress:today};
  assert.equal(patternStatus(today,last).find(p=>p.id === 'chest').days,0);
  for (const noBench of [true,false]) {
    const next = prescribeLift({today,last,minutes:20,noBench});
    assert.ok(allItems(next).every(it=>it.pattern!=='Chest'));
  }
});

test('the incline press walkthrough matches working-weight progression', () => {
  for (const [reps,expected] of [[[12,12,11],40],[[12,12,12],42]]) {
    const history = [{date:'2026-02-01',sets:reps.map(reps=>({weight:40,reps}))}];
    assert.equal(progress({...MOVES.incline,sets:3},history,'2026-02-03').weight,expected);
  }
});
