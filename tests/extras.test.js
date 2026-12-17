import test from 'node:test';
import assert from 'node:assert/strict';
import { racePacing, courseProfile, gradeFactor, weekSummary, strengthTemplate, lastLift, liftProgress, setsText, raceWorkout, fuelLessons } from '../public/js/extras.js';

test('flat pacing adds up to the goal', () => {
  const p = racePacing({ km: 21.1, goalSec: 5400 });
  assert.ok(Math.abs(p.rows[p.rows.length - 1].time - 5400) < 2);
  assert.equal(p.rows.length, 22);
  assert.ok(p.fuel.during.length >= 2);
});

test('course pacing: slower up, quicker down, same finish', () => {
  // 10 km: flat, then a 100 m climb over km 4-5, then down km 6-7
  const pts = []; const step = 0.0001; // about 11 m of latitude
  for (let i = 0; i <= 900; i++) {
    const d = i * 11.1 / 1000; // km
    const e = d < 3 ? 10 : d < 5 ? 10 + (d - 3) * 50 : d < 7 ? 110 - (d - 5) * 50 : 10;
    pts.push({ lat: -34 + i * step, lon: 18.4, ele: e });
  }
  const c = courseProfile(pts, 10);
  assert.equal(c.perKm.length, 10);
  assert.ok(c.up > 80 && c.up < 120, 'climb ' + c.up);
  const p = racePacing({ km: 10, goalSec: 2700, course: c });
  assert.ok(Math.abs(p.rows[9].time - 2700) < 1);
  assert.ok(p.rows[3].pace > p.rows[2].pace + 5, 'uphill slower');
  assert.ok(p.rows[5].pace < p.rows[2].pace, 'downhill quicker');
  assert.match(raceWorkout(p), /km .*Pace/);
});

test('grade factor', () => {
  assert.equal(gradeFactor(0, 0), 1);
  assert.ok(gradeFactor(50, 0) > 1.15);
  assert.ok(gradeFactor(0, 50) < 1);
});

test('week summary counts sessions and km', () => {
  const ss = [{ id: 'a', date: '2026-12-14', kind: 'run', check: { type: 'easy' } }, { id: 'b', date: '2026-12-16', kind: 'run', check: { type: 'reps', pace: 240 } }, { id: 'c', date: '2026-12-17', kind: 'strength' }];
  const results = { a: { status: 'hit' }, b: { status: 'miss' }, c: { status: 'none' } };
  const w = weekSummary({ ss, results, acts: [{ type: 'Run', date: '2026-12-14', distanceKm: 8 }, { type: 'Run', date: '2026-12-16', distanceKm: 10.5 }], ticks: { c: true }, weekStart: '2026-12-14' });
  assert.equal(w.planned, 3); assert.equal(w.done, 3); assert.equal(w.km, 18.5); assert.equal(w.keyN, 1); assert.equal(w.keyHit, 0); assert.equal(w.easyOk, 1);
});

test('strength log helpers', () => {
  const t = strengthTemplate('Strength A: kettlebell');
  assert.ok(t.exercises.length > 2);
  const lifts = { x: { date: '2026-12-01', key: t.key, items: [{ ex: 'Goblet squat', sets: [{ reps: 10, kg: 16 }, { reps: 10, kg: 16 }] }] }, y: { date: '2026-12-08', key: t.key, items: [{ ex: 'Goblet squat', sets: [{ reps: 10, kg: 20 }] }] } };
  assert.equal(lastLift(lifts, t.key, '2026-12-10').date, '2026-12-08');
  const lp = liftProgress(lifts).find(e => e.ex === 'Goblet squat');
  assert.ok(lp.change > 0);
  assert.equal(setsText([{ reps: 10, kg: 16 }, { reps: 10, kg: 16 }]), '2 × 10 @ 16 kg');
});

test('fuel lessons', () => {
  const l = fuelLessons({ a: { date: '2026-12-01', gut: 'good', during: 'gel' }, b: { date: '2026-12-02', gut: 'bad', during: 'bar' } });
  assert.equal(l.good.length, 1); assert.equal(l.bad.length, 1);
});

test('strength titles with notes use the library', () => {
  assert.equal(strengthTemplate('Strength A · 2 moderate sets, no heavy legs').key, 'A');
  assert.equal(strengthTemplate('Strength A + B · 2 moderate sets each').key, 'A+B');
  assert.deepEqual(strengthTemplate('Strength · goblet squat, push-up · 3 sets').exercises, ['Goblet squat', 'Push-up']);
});

import { whyFor } from '../public/js/extras.js';
test('why this session covers every kind', () => {
  const race = { name: 'Bay to Bay', date: '2027-01-17', hilly: true };
  const base = { race, daysToRace: 30, cap: 150, longCap: 155, targetPace: 240 };
  for (const s of [
    { kind: 'run', title: 'Easy 40 min', check: { type: 'easy' } },
    { kind: 'run', title: 'Long run 18 km hilly', check: { type: 'long' } },
    { kind: 'run', title: 'Prog', check: { type: 'prog', km: 22, fast: 5 } },
    { kind: 'run', title: '8 × 90 s hill reps', check: { type: 'reps', n: 8, sec: 90 } },
    { kind: 'run', title: '6 × 800 m', check: { type: 'reps', n: 6, dist: 800, pace: 230 } },
    { kind: 'run', title: 'Tempo', check: { type: 'tempo', min: 20, pace: 270 } },
    { kind: 'run', title: 'Parkrun', check: { type: 'tt', dist: 5000 } },
    { kind: 'strength', title: 'Strength A' },
    { kind: 'rest', title: 'Rest' },
  ]) { const w = whyFor(s, base); assert.ok(w && w.what.length > 40, s.title); assert.match(w.now, /Race-specific/); }
  assert.match(whyFor({ kind: 'run', title: '8 × 90 s hill reps', check: { type: 'reps', n: 8, sec: 90 } }, base).what, /Hill reps/);
  assert.match(whyFor({ kind: 'run', title: 'x', check: { type: 'easy' } }, { ...base, daysToRace: 10 }).now, /Taper/);
});
