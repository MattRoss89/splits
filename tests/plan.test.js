import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { generatePlan, normalisePlan, planFromCSV, allSessions } from '../public/js/plan.js';
import { runChecks, workoutFor } from '../public/js/checks.js';
import { addDays } from '../public/js/util.js';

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

test('several races: each lands on its day with an easy day before and recovery after', () => {
  const r = generatePlan(profile, { races: [
    { name: 'Bay to Bay', km: 30, date: '2027-01-17', time: '2:10:00', priority: 'B' },
    { name: 'Half', km: 21.1, date: '2027-02-28', time: '1:25:00', priority: 'A' },
    { name: 'Hyrox', km: 0, date: '2027-03-27', priority: 'A' },
    { name: 'Two Oceans', km: 56, date: '2027-04-04', time: '5:00:00', priority: 'A' },
  ] }, '2026-12-15');
  assert.deepEqual(r.errors, []);
  const ss = allSessions(r.plan);
  assert.equal(r.plan.races.length, 4);
  assert.equal(ss.at(-1).date, '2027-04-04');
  for (const race of r.plan.races) {
    const day = ss.filter(s => s.date === race.date);
    assert.equal(day.length, 1);
    assert.equal(day[0].kind, 'race');
    const dayBefore = ss.filter(s => s.date === addDays(race.date, -1));
    assert.ok(dayBefore.every(s => !s.check || s.check.type === 'easy'), race.name + ' day before');
    if (race.date < '2027-04-04') assert.ok(ss.some(s => s.date === addDays(race.date, 1) && /^Recovery/.test(s.title)), race.name + ' recovery');
  }
  // no hard sessions in the two days after the half
  for (const d of [1, 2]) assert.ok(ss.filter(s => s.date === addDays('2027-02-28', d)).every(s => !s.check || s.check.type === 'easy'));
  assert.equal(new Set(ss.map(s => s.id)).size, ss.length);
});

test('race input mistakes are reported', () => {
  assert.ok(generatePlan(profile, { races: [{ name: 'A', km: 10, date: '' }] }, '2026-12-15').errors.length);
  assert.ok(generatePlan(profile, { races: [{ name: 'A', km: 10, date: '2027-03-01', time: 'fast' }] }, '2026-12-15').errors.length);
  assert.ok(generatePlan(profile, { races: [{ name: 'Hyrox', km: 0, date: '2027-03-01' }] }, '2026-12-15').errors.length);
});

test('an eased session is 5 s/km slower and does not hold back the next one', () => {
  const plan = normalisePlan({ name: 't', start: '2027-01-04', weeks: [
    { n: 1, sessions: [{ day: 'Tue', title: '4 × 1 km at {p}', check: { type: 'reps', n: 4, dist: 1000, pace: '4:00' } }] },
    { n: 2, sessions: [{ day: 'Tue', title: '5 × 1 km at {p}', check: { type: 'reps', n: 5, dist: 1000, pace: '3:55' } }] }] }).plan;
  const ss = allSessions(plan).map((s, i) => i === 0 ? { ...s, eased: true, check: { ...s.check, n: 3 } } : s);
  const acts = [{ id: 'a', date: '2027-01-05', type: 'Run', distanceKm: 8 }];
  const laps = { a: Array.from({ length: 3 }, () => [{ distanceM: 1000, durationSec: 260, paceSecPerKm: 260 }, { distanceM: 300, durationSec: 120, paceSecPerKm: 400 }]).flat() };
  const r = runChecks(ss, { acts, laps, cap: 155 }, '2027-01-10');
  assert.equal(r.targets['w1-Tue-run'].pace, 245);
  assert.equal(r.results['w1-Tue-run'].status, 'miss');
  assert.equal(r.targets['w2-Tue-run'].pace, 235); // not held, because the miss was on an eased day
});

test('edited and added sessions keep their ids through a re-normalise', () => {
  const n = normalisePlan({ name: 'x', start: '2027-01-04', weeks: [{ n: 1, sessions: [
    { id: 'custom-abc', date: '2027-01-05', kind: 'run', title: 'Parkrun', check: 'easy' },
    { date: '2027-01-05', kind: 'run', title: 'Easy', check: 'easy' },
    { id: 'w1-Tue-run', date: '2027-01-05', kind: 'run', title: 'Reps' }] }] });
  const ids = allSessions(n.plan).map(s => s.id);
  assert.ok(ids.includes('custom-abc'));
  assert.ok(ids.includes('w1-Tue-run'));
  assert.equal(new Set(ids).size, 3);
});

test('timed reps (5 × 3 min) are checked by lap time', () => {
  const plan = normalisePlan({ name: 't', start: '2027-01-04', weeks: [{ n: 1, sessions: [
    { day: 'Tue', title: '5 × 3 min at {p}, 2 min jog', check: { type: 'reps', n: 5, sec: 180, pace: '3:55' } }] }] }).plan;
  const ss = allSessions(plan);
  assert.equal(ss[0].check.sec, 180);
  const acts = [{ id: 'a', date: '2027-01-05', type: 'Run', distanceKm: 10 }];
  const laps = { a: [{ distanceM: 3000, durationSec: 900, paceSecPerKm: 300 }, ...Array.from({ length: 5 }, () => [{ distanceM: 770, durationSec: 181, paceSecPerKm: 235 }, { distanceM: 330, durationSec: 120, paceSecPerKm: 364 }]).flat()] };
  const r = runChecks(ss, { acts, laps, cap: 155 }, '2027-01-10');
  assert.equal(r.results[ss[0].id].status, 'hit');
  assert.match(workoutFor(ss[0], r.targets, { cap: 155, maxHR: 199 }).description, /Rep 3m /);
});
