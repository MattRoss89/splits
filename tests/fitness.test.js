import test from 'node:test';
import assert from 'node:assert/strict';
import { vdotFrom, predict, bestSegment, fitnessEstimate, paceFactor, followsFitness, isCandidate } from '../public/js/fitness.js';

test('VDOT matches Daniels tables', () => {
  assert.ok(Math.abs(vdotFrom(5000, 19 * 60 + 57) - 50) < 0.6, String(vdotFrom(5000, 1197)));
  assert.ok(Math.abs(vdotFrom(10000, 39 * 60 + 35) - 52) < 1);
  const v = vdotFrom(10000, 2375);
  assert.ok(Math.abs(predict(v, 10000) - 2375) < 3);
  assert.ok(predict(50, 21097) > 5400 && predict(50, 21097) < 5600); // about 1:31
});

test('best 5 km inside a longer run', () => {
  const dist = [], time = [];
  for (let s = 0; s <= 3600; s++) { time.push(s); dist.push(s < 1200 ? s * 2.8 : s < 2400 ? 3360 + (s - 1200) * 4.2 : 8400 + (s - 2400) * 2.8); }
  const t = bestSegment(dist, time, 5000);
  assert.ok(t > 1180 && t < 1260, String(t));
  assert.equal(bestSegment(dist, time, 50000), null);
});

test('fitness estimate prefers recent and fades old results', () => {
  const e = fitnessEstimate([
    { date: '2026-12-12', m: 5000, sec: 1170, label: 'parkrun' },
    { date: '2026-08-01', m: 5000, sec: 1150, label: 'old' },
    { date: '2026-12-01', m: 2000, sec: 400, label: 'too short' },
  ], '2026-12-18');
  assert.equal(e.effort.label, 'parkrun');
  assert.ok(paceFactor(48, 50) < 1 && paceFactor(50, 48) > 1);
});

test('which sessions follow fitness', () => {
  assert.ok(followsFitness({ title: '6 × 800 m', check: { type: 'reps', pace: 230 } }));
  assert.ok(!followsFitness({ title: 'Prog 26 km, 23 at race pace', check: { type: 'prog', pace: 315 } }));
  assert.ok(!followsFitness({ title: '3 km at race pace', check: { type: 'tempo', pace: 300 } }));
  assert.ok(isCandidate({ type: 'Run', distanceKm: 5, name: 'Durbanville parkrun' }));
  assert.ok(!isCandidate({ type: 'Run', distanceKm: 10, name: 'Easy', paceSecPerKm: 330 }, 260));
});

import { runChecks } from '../public/js/checks.js';
test('updated paces apply to reps and tempo from the update date', () => {
  const ss = [
    { id: 'a', date: '2026-12-10', kind: 'run', title: '6 × 800 m', check: { type: 'reps', n: 6, dist: 800, pace: 240, cat: 'int' } },
    { id: 'b', date: '2027-01-05', kind: 'run', title: '6 × 800 m', check: { type: 'reps', n: 6, dist: 800, pace: 232, cat: 'int' } },
    { id: 'c', date: '2027-01-07', kind: 'run', title: '3 km at race pace', check: { type: 'tempo', min: 12, pace: 300, cat: 'tempo' } },
  ];
  const { targets } = runChecks(ss, { acts: [], paceAdj: { factor: 0.978, from: '2026-12-18', follows: followsFitness } }, '2026-12-18');
  assert.equal(targets.a.pace, 240); assert.equal(targets.b.pace, 227); assert.equal(targets.c.pace, 300);
});
