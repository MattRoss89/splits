import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { generatePlan, normalisePlan, planFromCSV, allSessions } from '../public/js/plan.js';
import { runChecks, workoutFor } from '../public/js/checks.js';

const profile = { restHR: 50, maxHR: 199, best: { km: 10, time: 2375 }, runsPerWeek: 5, strengthDays: 2, longDay: 'Sun', longRunKm: 14, easyCap: 155 };

test('generated plans end with the race on race day, with unique ids', () => {
  for (const [km, date] of [[5, '2027-01-24'], [10, '2027-03-07'], [21.1, '2027-02-28'], [42.2, '2027-05-30'], [56, '2027-04-04']]) {
    const r = generatePlan(profile, { name: 'Race', km, date, time: '' }, '2026-12-15');
    assert.ok(r.plan, JSON.stringify(r.errors));
    const ss = allSessions(r.plan);
    assert.equal(new Set(ss.map(s => s.id)).size, ss.length);
    const race = ss.filter(s => s.kind === 'race');
    assert.equal(race.length, 1);
    assert.equal(race[0].date, date);
    assert.equal(r.plan.start, '2026-12-21'); // next Monday
    assert.ok(ss.every(s => s.date >= r.plan.start && s.date <= date));
  }
});

test('long runs never jump more than 2 km and stay under the cap', () => {
  const r = generatePlan({ ...profile, longRunKm: 8 }, { km: 42.2, date: '2027-05-30' }, '2026-12-15');
  const longs = r.plan.weeks.map(w => w.sessions.find(s => /^Long/.test(s.title))).filter(Boolean).map(s => +s.title.match(/(\d+) km/)[1]);
  // compared with the longest run so far, so coming back from a lighter week doesn't count as a jump
  for (let i = 1; i < longs.length; i++) assert.ok(longs[i] - Math.max(...longs.slice(0, i)) <= 2.5, `${longs.slice(0, i)} → ${longs[i]}`);
  assert.ok(Math.max(...longs) <= 32);
});

test('a race under four weeks away is refused', () => {
  assert.ok(generatePlan(profile, { km: 10, date: '2027-01-02' }, '2026-12-15').errors.length);
});

test('CSV template and JSON example upload cleanly', () => {
  const c = planFromCSV(fs.readFileSync('public/plans/template.csv', 'utf8'), 'template');
  const n = normalisePlan(c.raw, { start: '2027-01-04' });
  assert.deepEqual(n.errors, []);
  assert.equal(allSessions(n.plan).length, 11);
  const j = normalisePlan(JSON.parse(fs.readFileSync('public/plans/example-10k.json', 'utf8')), { start: '2030-01-07' });
  assert.deepEqual(j.errors, []);
  assert.equal(j.plan.start, '2027-01-04'); // the file's own start wins
});

test('bad rows are reported, good rows kept', () => {
  const n = normalisePlan({ name: 'x', weeks: [{ n: 1, sessions: [{ day: 'Funday', title: 'a' }, { day: 'Tue', title: 'b', check: { type: 'reps' } }, { day: 'Wed', title: 'ok', check: 'easy' }] }] }, { start: '2027-01-04' });
  assert.equal(n.errors.length, 2);
  assert.equal(allSessions(n.plan).length, 2);
});

test('rep sessions are checked lap by lap and a miss holds the next pace', () => {
  const plan = normalisePlan({ name: 't', start: '2027-01-04', weeks: [
    { n: 1, sessions: [{ day: 'Tue', title: '6 × 800 m at {p}', check: { type: 'reps', n: 6, dist: 800, pace: '4:05' } }, { day: 'Thu', title: 'Easy', check: 'easy' }] },
    { n: 2, sessions: [{ day: 'Tue', title: '5 × 1 km at {p}', check: { type: 'reps', n: 5, dist: 1000, pace: '4:00' } }] }] }).plan;
  const ss = allSessions(plan);
  const acts = [{ id: 'a', date: '2027-01-05', type: 'Run', distanceKm: 9 }, { id: 'b', date: '2027-01-07', type: 'Run', distanceKm: 8, avgHR: 158 }];
  const laps = { a: Array.from({ length: 6 }, () => [{ distanceM: 800, durationSec: 210, paceSecPerKm: 263 }, { distanceM: 200, durationSec: 75, paceSecPerKm: 375 }]).flat() };
  const r = runChecks(ss, { acts, laps, cap: 155 }, '2027-01-10');
  assert.equal(r.results['w1-Tue-run'].status, 'miss');
  assert.equal(r.results['w1-Thu-run'].status, 'close');
  assert.equal(r.targets['w2-Tue-run'].pace, 245); // held at the missed session's pace
  const w = workoutFor(ss[0], r.targets, { cap: 155, maxHR: 199 });
  assert.match(w.description, /Main Set 6x/);
  assert.match(w.description, /60-78% HR/);
});
