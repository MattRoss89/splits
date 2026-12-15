import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readiness, runChecks } from '../public/js/checks.js';
import { phaseOn, capAllowance } from '../public/js/cycle.js';
import { addDays } from '../public/js/util.js';

const days = (n, f) => Array.from({ length: n }, (_, i) => f(addDays('2027-01-28', -i), i)).reverse();
const base = days(28, d => ({ date: d, restingHR: 50, hrv: 70, sleepHours: 7.5, sleepScore: 82 }));

test('a normal day is ready', () => {
  const r = readiness([...base, { date: '2027-01-29', restingHR: 51, hrv: 68, sleepHours: 7.4, sleepScore: 80 }], '2027-01-29');
  assert.equal(r.level, 0);
});

test('low HRV, poor sleep score and high resting HR add up to swap', () => {
  const r = readiness([...base, { date: '2027-01-29', restingHR: 56, hrv: 50, sleepHours: 7, sleepScore: 55 }], '2027-01-29');
  assert.equal(r.level, 2);
  assert.equal(r.flags.length, 3);
});

test('the check-in counts even without watch data', () => {
  assert.equal(readiness([], '2027-01-29', { checkin: { feel: 'rough' } }).level, 1);
  assert.equal(readiness([], '2027-01-29'), null);
});

test('cycle phase is estimated, and intervals.icu wins when it has one', () => {
  const c = { track: true, lastPeriod: '2027-01-01', length: 28 };
  assert.equal(phaseOn('2027-01-03', c).phase, 'period');
  assert.equal(phaseOn('2027-01-08', c).phase, 'follicular');
  assert.equal(phaseOn('2027-01-14', c).phase, 'ovulating');
  assert.equal(phaseOn('2027-01-20', c).phase, 'luteal');
  assert.equal(phaseOn('2027-01-26', c).phase, 'late_luteal');
  assert.equal(phaseOn('2027-01-29', c).day, 1); // next cycle
  assert.equal(phaseOn('2027-01-08', c, { phase: 'luteal' }).predicted, false);
  assert.equal(phaseOn('2027-01-20', { ...c, hormonal: true }).hormonal, true);
  assert.equal(phaseOn('2027-01-20', { ...c, track: false }), null);
  assert.equal(capAllowance(phaseOn('2027-01-20', c)), 3);
});

test('luteal phase gives easy runs 3 bpm of leeway', () => {
  const ss = [{ id: 'e', date: '2027-01-20', kind: 'run', title: 'Easy', check: { type: 'easy' } }];
  const acts = [{ id: 'a', date: '2027-01-20', type: 'Run', distanceKm: 8, avgHR: 152 }];
  assert.equal(runChecks(ss, { acts, cap: 150 }, '2027-01-21').results.e.status, 'close');
  assert.equal(runChecks(ss, { acts, cap: 150, capFor: () => 153 }, '2027-01-21').results.e.status, 'hit');
});

test('Body Battery counts when intervals.icu sends it', () => {
  const day = (bb) => readiness([...base, { date: '2027-01-29', restingHR: 50, hrv: 70, sleepHours: 7.5, sleepScore: 80, bodyBattery: bb }], '2027-01-29');
  assert.equal(day(80).level, 0);
  assert.equal(day(45).level, 1);
  assert.equal(day(20).pts, 2);
  assert.equal(day(80).bb, 80);
});

test('a typed Body Battery is used when intervals.icu has none', () => {
  assert.equal(readiness([], '2027-01-29', { checkin: { bb: 25 } }).level, 1);
  assert.equal(readiness([], '2027-01-29', { checkin: { bb: 25 } }).pts, 2);
  assert.equal(readiness([], '2027-01-29', { checkin: { bb: 70 } }).level, 0);
});
