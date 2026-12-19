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

test('every run gets a check from its description when the plan has none', async () => {
  const { inferCheck } = await import('../public/js/plan.js');
  const t = s => inferCheck(s);
  assert.deepEqual(t('6 × 800 m at 3:50, 75 s jog'), { type: 'reps', n: 6, dist: 800, pace: 230, rest: '75 s jog', cat: 'int' });
  assert.equal(t('Hill reps: 5 × 3 min uphill hard, jog back down').sec, 180);
  assert.equal(t('Hill reps: 5 × 3 min uphill hard, jog back down').pace, undefined);
  assert.deepEqual(t('Long run 20 km on hills, last 5 km at 4:20–4:25 (Bay to Bay pace)'), { type: 'prog', km: 20, fast: 5, pace: 263, blocks: 1, gap: 1, after: 0 });
  assert.deepEqual(t('Long run 22 km on hills, km 11–16 at 4:20–4:25'), { type: 'prog', km: 22, fast: 6, pace: 263, blocks: 1, gap: 1, after: 6 });
  assert.equal(t('Tempo 25 min at 4:05').min, 25);
  assert.equal(t('5 km steady at 4:30, then easy').type, 'tempo');
  assert.equal(t('Long run 18 km easy, hilly route').type, 'long');
  assert.equal(t('Easy run 45 min + roll').type, 'easy');
  assert.equal(t('Parkrun at tempo effort').type, 'tt');
  const n = normalisePlan({ name: 'x', start: '2027-01-04', weeks: [{ n: 1, sessions: [{ day: 'Tue', title: 'Hill reps: 6 × 3 min uphill hard, jog back down' }, { day: 'Thu', title: 'Something odd' }] }] });
  assert.equal(allSessions(n.plan)[0].check.type, 'reps');
  assert.ok(n.warnings.some(w => /worked/.test(w)) && n.warnings.some(w => /Something odd/.test(w)));
});

test('hill reps by effort pick the hardest laps; long runs with a fast finish are checked on the fast km', () => {
  const plan = normalisePlan({ name: 't', start: '2027-01-04', weeks: [{ n: 1, sessions: [
    { day: 'Tue', title: 'Hills', check: { type: 'reps', n: 3, sec: 180, rest: 'jog back down' } },
    { day: 'Sat', title: 'Long', check: { type: 'prog', km: 20, fast: 5, pace: '4:22' } }] }] }).plan;
  const ss = allSessions(plan);
  const acts = [{ id: 'h', date: '2027-01-05', type: 'Run', distanceKm: 8 }, { id: 'l', date: '2027-01-09', type: 'Run', distanceKm: 20.1 }];
  const hillLaps = Array.from({ length: 3 }, () => [{ distanceM: 600, durationSec: 180, paceSecPerKm: 300, avgHR: 172 }, { distanceM: 600, durationSec: 175, paceSecPerKm: 292, avgHR: 140 }]).flat();
  const longLaps = [...Array.from({ length: 15 }, () => ({ distanceM: 1000, durationSec: 320, paceSecPerKm: 320 })), ...Array.from({ length: 5 }, () => ({ distanceM: 1000, durationSec: 261, paceSecPerKm: 261 }))];
  const r = runChecks(ss, { acts, laps: { h: hillLaps, l: longLaps }, cap: 150 }, '2027-01-10');
  assert.equal(r.results[ss[0].id].status, 'hit');
  assert.match(r.results[ss[0].id].line, /avg HR 172/);
  assert.equal(r.results[ss[1].id].status, 'hit');
  assert.match(workoutFor(ss[1], r.targets, { cap: 150, maxHR: 199 }).description, /^- 15km .*\n\n- 5km 4:19\/km-4:25\/km Pace/);
  assert.match(workoutFor(ss[0], r.targets, { cap: 150, maxHR: 199 }).description, /Rep 3m 8\d-9\d% HR/);
});

test('a session can set its own warm-up and cool-down for the watch', async () => {
  const { normLeg } = await import('../public/js/plan.js');
  assert.equal(normLeg('20 min'), '20m'); assert.equal(normLeg('4.5 km'), '4.5km'); assert.equal(normLeg('15'), '15m'); assert.equal(normLeg('soon'), null);
  const plan = normalisePlan({ name: 't', start: '2027-01-04', weeks: [{ n: 1, sessions: [
    { day: 'Sat', title: 'Tempo 25 min at {p}', check: { type: 'tempo', min: 25, pace: '4:05', wu: '4 km', cd: '5km' } },
    { day: 'Tue', title: '6 × 800 m at {p}', check: { type: 'reps', n: 6, dist: 800, pace: '3:50' } }] }] }).plan;
  const ss = allSessions(plan);
  const t = workoutFor(ss.find(s => s.check.type === 'tempo'), { [ss[1].id]: { pace: 245 }, [ss[0].id]: { pace: 230 } }, { cap: 150, maxHR: 199 }).description;
  assert.match(t, /^Warmup\n- 4km /); assert.match(t, /Cooldown\n- 5km /);
  const r = workoutFor(ss.find(s => s.check.type === 'reps'), { [ss[0].id]: { pace: 230 } }, { cap: 150, maxHR: 199 }).description;
  assert.match(r, /^Warmup\n- 15m /); assert.match(r, /Cooldown\n- 10m /);
});

import { rolesFromDays } from '../public/js/plan.js';
test('roles from picked days keep hard days apart', () => {
  const r = rolesFromDays(['Tue', 'Thu', 'Sat', 'Sun'], 'Sun');
  assert.equal(r.long, 'Sun'); assert.equal(r.int, 'Tue'); assert.equal(r.tempo, 'Thu'); assert.deepEqual(r.easy, ['Sat']);
  const w = rolesFromDays(['Mon', 'Wed', 'Fri', 'Sat'], 'Sat');
  assert.equal(w.long, 'Sat'); assert.ok(w.int !== 'Fri' && w.tempo !== 'Fri', JSON.stringify(w));
  const three = rolesFromDays(['Mon', 'Wed', 'Sat'], 'Sat');
  assert.deepEqual([three.int, three.tempo, three.long], ['Mon', 'Wed', 'Sat']);
});
test('generated plan uses the picked run and gym days', () => {
  const profile = { restHR: 50, maxHR: 195, best: { km: 10, time: 2400 }, runDays: ['Mon', 'Wed', 'Fri', 'Sat'], gymDays: ['Tue', 'Thu', 'Sun'], longDay: 'Sat', longRunKm: 12 };
  const { plan } = generatePlan(profile, { races: [{ name: 'Half', km: 21.1, date: '2027-04-04', time: '1:30:00' }] }, '2026-12-19');
  const wk = plan.weeks[2].sessions, dayOf = s => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(s.date + 'T12:00').getDay()];
  assert.deepEqual([...new Set(wk.filter(s => s.kind === 'run').map(dayOf))].sort(), ['Fri', 'Mon', 'Sat', 'Wed']);
  assert.deepEqual([...new Set(wk.filter(s => s.kind === 'strength').map(dayOf))].sort(), ['Sun', 'Thu', 'Tue']);
  assert.equal(dayOf(wk.find(s => s.check && s.check.type === 'long')), 'Sat');
});

import { learnFromPlan, unplannedRaces, planEnd } from '../public/js/plan.js';
test('learning a runner’s week from an uploaded plan', () => {
  const weeks = [];
  for (let n = 1; n <= 10; n++) {
    const mon = new Date(Date.UTC(2027, 0, 4 + (n - 1) * 7)), d = k => new Date(mon.getTime() + k * 864e5).toISOString().slice(0, 10);
    weeks.push({ n, sessions: [
      { id: `w${n}-mon`, date: d(0), kind: 'strength', title: 'Strength A' },
      { id: `w${n}-tue`, date: d(1), kind: 'run', title: '6 × 800 m', check: { type: 'reps', n: 6, dist: 800, pace: 230 } },
      { id: `w${n}-wed`, date: d(2), kind: 'strength', title: 'Strength B' },
      { id: `w${n}-thu`, date: d(3), kind: 'run', title: 'Tempo', check: { type: 'tempo', min: 20, pace: 270 } },
      { id: `w${n}-sat`, date: d(5), kind: 'run', title: 'Easy 40 min', check: { type: 'easy' } },
      { id: `w${n}-sun`, date: d(6), kind: 'run', title: `Long run ${14 + n} km`, check: { type: 'long' } },
    ] });
  }
  const plan = { start: '2027-01-04', weeks, races: [{ name: 'Later 10K', date: '2027-06-20', distanceKm: 10 }] };
  const end = planEnd(plan, '2027-06-20');
  assert.equal(end, '2027-03-14');
  const l = learnFromPlan(plan, end);
  assert.deepEqual(l.runDays, ['Tue', 'Thu', 'Sat', 'Sun']); assert.deepEqual(l.gymDays, ['Mon', 'Wed']);
  assert.equal(l.longDay, 'Sun'); assert.equal(l.longRunKm, 22);
  assert.equal(unplannedRaces(plan, '2027-03-01').length, 1);
});

import { planFromCSV as fromCSV, normDate, normPaceCell, csvDelimiter } from '../public/js/plan.js';
test('Excel-style CSV: semicolons, local dates, clock-time paces, own column names', () => {
  const csv = '\ufeffDate;Session;Type;Notes;Check;Reps;Distance (m);Pace\r\n17/01/2027;Bay to Bay, 30 km;Race;;;;;\r\n12/01/2027;6 × 800 m;Running;Track, Bellville;reps;6;800;04:05:00\r\n13/01/2027;Strength A;Weights;;;;;\r\n;;;;;;;\r\n';
  assert.equal(csvDelimiter(csv), ';');
  const { raw } = fromCSV(csv, 'Test');
  const ss = raw.weeks.flatMap(w => w.sessions);
  assert.equal(ss.length, 3);
  assert.equal(ss[0].date, '2027-01-17'); assert.equal(ss[0].title, 'Bay to Bay, 30 km'); assert.equal(ss[0].kind, 'race');
  assert.equal(ss[1].check.pace, '4:05'); assert.equal(ss[1].details, 'Track, Bellville');
  const n = normalisePlan(raw);
  assert.ok(n.plan, (n.errors || []).join(' '));
  assert.equal(allSessions(n.plan).find(s => s.title === 'Strength A').kind, 'strength');
});
test('date and pace cells', () => {
  assert.equal(normDate('2027/1/5'), '2027-01-05');
  assert.equal(normDate('05/01/2027'), '2027-01-05');
  assert.equal(normDate('01/17/2027', 'mdy'), '2027-01-17');
  assert.equal(normDate('17-Jan-27'), '2027-01-17');
  assert.equal(normDate('Sunday, 17 January 2027'), '2027-01-17');
  assert.equal(normDate('Jan 17, 2027'), '2027-01-17');
  assert.equal(normDate('46404'), '2027-01-17');
  assert.equal(normDate('2027-01-17 00:00:00'), '2027-01-17');
  assert.equal(normPaceCell('4:05:00 AM'), '4:05'); assert.equal(normPaceCell('0:04:05'), '4:05'); assert.equal(normPaceCell('4:05'), '4:05');
  assert.equal(csvDelimiter('a\tb\tc'), '\t'); assert.equal(csvDelimiter('a,b;c,d'), ',');
});

test('a coach’s week grid with a title row above it', () => {
  const csv = 'Bay to Bay plan,,,,,,,\nWeek,Monday,Tuesday,Wednesday,Thursday,Friday,Saturday,Sunday\n"14/12/2026",Gym,"6 x 800m @ 3:50/km\n90s jog",Rest,Tempo 20 min at 4:20/km,,Parkrun,Long run 18 km easy\n"21/12/2026",Strength,8 x 400m at 3:40/km,Easy 40 min,,Rest,,"Bay to Bay race"\n';
  const { raw, errors } = fromCSV(csv, 'Grid');
  assert.deepEqual(errors, []);
  const ss = raw.weeks.flatMap(w => w.sessions);
  assert.equal(ss[0].date, '2026-12-14'); assert.equal(ss[0].kind, 'strength');
  assert.equal(ss[1].date, '2026-12-15'); assert.equal(ss[1].title, '6 x 800m @ 3:50/km'); assert.equal(ss[1].details, '90s jog');
  assert.equal(ss.find(s => s.title === 'Rest').kind, 'rest');
  assert.equal(ss[ss.length - 1].date, '2026-12-27'); assert.equal(ss[ss.length - 1].kind, 'race');
  const n = normalisePlan(raw);
  assert.ok(n.plan, (n.errors || []).join(' '));
});
test('list without a title column uses the text column', () => {
  const { raw } = fromCSV('Date,Plan,Pace\n2027-01-05,6 × 800 m,3:50\n2027-01-07,Easy 40 min,\n', 'X');
  assert.equal(raw.weeks[0].sessions[0].title, '6 × 800 m');
});

import { splitActivities } from '../public/js/plan.js';
test('several activities in one cell', () => {
  assert.deepEqual(splitActivities('• Easy 40 min\n• Strength A\n  3 sets').map(a => [a.title, a.details]), [['Easy 40 min', ''], ['Strength A', '3 sets']]);
  assert.equal(splitActivities('- 6 x 800m @ 3:50\n- Core 15 min').length, 2);
  assert.equal(splitActivities('AM: Easy 8 km\nPM: Gym').length, 2);
  assert.equal(splitActivities('• Easy 40 min • Gym').length, 2);
  assert.deepEqual(splitActivities('6 x 800m @ 3:50/km\n90s jog').map(a => a.title), ['6 x 800m @ 3:50/km']);
  assert.deepEqual(splitActivities('- 5 km easy').map(a => a.title), ['5 km easy']);
  const csv = 'Week,Mon,Tue,Wed,Thu,Fri,Sat,Sun\n1,"• Easy 40 min\n• Gym: Strength A",Rest,,,,,"Long run 16 km"\n';
  const ss = fromCSV(csv, 'B').raw.weeks[0].sessions;
  assert.deepEqual(ss.map(s => [s.day, s.kind, s.title]), [['Mon', 'run', 'Easy 40 min'], ['Mon', 'strength', 'Gym: Strength A'], ['Tue', 'rest', 'Rest'], ['Sun', 'run', 'Long run 16 km']]);
  assert.ok(normalisePlan(fromCSV(csv, 'B').raw, { start: '2027-01-04' }).plan);
});

import { isRestTitle } from '../public/js/plan.js';
test('rest days from uploads are rest, not runs', () => {
  for (const t of ['Rest', 'rest day', 'Day off', 'Rest day (stretch and foam roll)', 'Recovery day', 'OFF']) assert.ok(isRestTitle(t), t);
  for (const t of ['Rest or easy 30 min jog', 'Easy 40 min', '6 × 800 m, 90 s rest', 'Restful long run 16 km']) assert.ok(!isRestTitle(t), t);
  const { raw } = fromCSV('Date,Session\n2027-01-04,Rest\n2027-01-05,Easy 40 min\n2027-01-06,Day off\n', 'R');
  const n = normalisePlan(raw);
  assert.deepEqual(allSessions(n.plan).map(s => s.kind), ['rest', 'run', 'rest']);
});
