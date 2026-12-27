import test from 'node:test';
import assert from 'node:assert/strict';
import { matchManual, matchManualImports } from '../src/reconcile.js';
import { allItems, prescribeAero, prescribeLift } from '../src/program.js';

const date = '2026-12-14';
function fixture(session = prescribeLift({ today: date, minutes: 20 })) {
  const { kind, minutes, effort } = session;
  const sets = allItems(session).map(({ key }) => ({ key, reps: null, weight: null, variant: null }));
  const manual = { id: 1, source: 'manual', tonal_id: null, date, kind, minutes, effort, sets };
  const prefix = kind === 'AERO' ? 'Aero ' : effort === 'easy' ? 'Easy ' : '';
  const incoming = {
    date, kind, tonal_id: 'act-1', title: `Lock In ${prefix}1214 ${minutes}`, duration_s: 2500,
    sets: allItems(session).filter(it => !it.aero).flatMap(it =>
      Array.from({ length: it.sets }, () => ({ key: it.key, reps: 8, weight: 65, variant: null }))),
  };
  return { manual, incoming };
}

test('matches the planned time in the title even if elapsed time differs or is missing', () => {
  const { manual, incoming } = fixture();
  const longer = { ...manual, id: 2, minutes: 45 };
  const reversed = [...incoming.sets].reverse();
  assert.equal(matchManual({ ...incoming, sets: reversed }, [longer, manual]), manual);
  assert.equal(matchManual({ ...incoming, duration_s: null }, [manual]), manual);
  assert.equal(matchManual({ ...incoming, title: 'Lock In 1214 45', duration_s: 1200 }, [manual]), null);
  assert.equal(matchManual({ ...incoming, title: 'Lock In workout', duration_s: 1200 }, [manual]), null);
});

test('never replaces logged numbers, including partial and zero-weight entries', () => {
  const { manual, incoming } = fixture();
  for (const edit of [{ reps: 8 }, { weight: 65 }, { weight: 0 }]) {
    const sets = manual.sets.map((set, i) => i === 1 ? { ...set, ...edit } : set);
    assert.equal(matchManual(incoming, [{ ...manual, sets }]), null);
  }
});

test('requires a unique manual session on the workout date with matching kind and effort', () => {
  const { manual, incoming } = fixture();
  assert.equal(matchManual(incoming, [manual, { ...manual, id: 2 }]), null);
  assert.equal(matchManual(incoming, []), null);
  for (const edit of [{ date: '2025-12-14' }, { kind: 'AERO' }, { effort: 'easy' }, { source: 'tonal' }, { tonal_id: 'old' }])
    assert.equal(matchManual(incoming, [{ ...manual, ...edit }]), null);
  for (const title of ['Lock In 1213 20', 'Lock In Easy 1214 20', 'Lock In Aero 1214 20', 'Coach 1214 20'])
    assert.equal(matchManual({ ...incoming, title }, [manual]), null);
  const easy = fixture(prescribeLift({ today: date, minutes: 45, effort: 'easy' }));
  assert.equal(matchManual(easy.incoming, [easy.manual]), easy.manual);
});

test('partial, different, unmapped and empty movement lists cannot replace a plan', () => {
  const { manual, incoming } = fixture();
  const first = incoming.sets[0];
  for (const sets of [[], [first, first, first], [...incoming.sets, { key: 'gobletsquat' }],
    [...incoming.sets, { key: null }], incoming.sets.map(s => s.key === first.key ? { ...s, key: 'bench' } : s)])
    assert.equal(matchManual({ ...incoming, sets }, [manual]), null);
  assert.equal(matchManual(incoming, [{ ...manual, sets: [] }]), null);
});

test('custom variants remain distinct from stock and other custom movements', () => {
  const { manual, incoming } = fixture();
  const key = manual.sets[0].key;
  const withVariant = (session, variant) => ({ ...session,
    sets: session.sets.map(s => s.key === key ? { ...s, variant } : s) });
  const custom = withVariant(manual, '345');
  assert.equal(matchManual(incoming, [custom]), null);
  assert.equal(matchManual(withVariant(incoming, '456'), [custom]), null);
  assert.equal(matchManual(withVariant(incoming, 345), [custom]), custom);
});

test('Aero import may omit timed rounds but must contain the prescribed rep exercises', () => {
  const { manual, incoming } = fixture(prescribeAero({ minutes: 45 }));
  assert.equal(matchManual(incoming, [manual]), manual);
  const sets = incoming.sets.filter(s => s.key !== 'pallof');
  assert.equal(matchManual({ ...incoming, sets }, [manual]), null);
});

test('easy Aero only replaces a matching easy placeholder', () => {
  const { manual, incoming } = fixture(prescribeAero({minutes: 20, effort:'easy'}));
  assert.equal(matchManual(incoming, [manual]), null);
  assert.equal(matchManual({...incoming,title:'Lock In Aero Easy 1214 20'}, [manual]), manual);
});

test('one manual note cannot be assigned to two matching trainer activities', () => {
  const { incoming, manual } = fixture();
  const second = { ...incoming, tonal_id:'act-2' };
  const partial = { ...second, sets:second.sets.slice(0, 1) };
  const saved = { ...incoming, id:2, source:'tonal' };
  for (const order of [[incoming, second], [second, incoming]]) {
    assert.equal(matchManualImports(order, [manual]).size, 0);
  }
  assert.equal(matchManualImports([second], [manual, saved]).size, 0);
  const unique = matchManualImports([partial, incoming], [manual]);
  assert.equal(unique.size, 1);
  assert.equal(unique.get(incoming), manual);
});
