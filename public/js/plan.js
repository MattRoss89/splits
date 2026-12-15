// Training plans: the shared format, uploads (JSON or CSV) and the plan generator.
//
// A plan is { name, start, easyCap?, races: [...], weeks: [{ n, phase, focus, sessions: [...] }] }.
// A session is { day: 'Mon'..'Sun' | date, kind, title, details?, check? }.
//   kind:  run | strength | hybrid | rest | race
//   check: { type: 'easy' } | { type: 'long' }
//          { type: 'reps', n, dist (m), pace (s/km or "m:ss"), rest }
//          { type: 'tempo', min, pace, blocks }
//          { type: 'tt', dist } | { type: 'race', dist }
//   "{p}" in a title is replaced with the session's target pace.
// See docs/plan-format.md for the full description.

import { DAYS, ymd, parseYmd, addDays, dayIndex, mondayOf, daysBetween, todayYmd, parsePace, parseTime, riegel, pace, clamp } from './util.js';

const KINDS = ['run', 'strength', 'hybrid', 'rest', 'race'];
const CHECKS = ['easy', 'long', 'reps', 'tempo', 'tt', 'race'];
const KIND_ALIASES = { r: 'run', s: 'strength', x: 'hybrid', gym: 'hybrid', cross: 'hybrid', off: 'rest' };

function normDay(d) {
  if (d == null || d === '') return null;
  const s = String(d).trim().slice(0, 3).toLowerCase();
  const i = DAYS.findIndex(x => x.toLowerCase() === s);
  return i < 0 ? null : DAYS[i];
}

function normCheck(c, errs, where) {
  if (!c) return null;
  if (typeof c === 'string') c = { type: c };
  const type = String(c.type || '').toLowerCase();
  if (!type || type === 'none') return null;
  if (!CHECKS.includes(type)) { errs.push(`${where}: unknown check type "${c.type}"`); return null; }
  const out = { type };
  if (type === 'reps') {
    out.n = +c.n || +c.reps; out.dist = +c.dist || +c.distance || +c.distance_m; out.pace = parsePace(c.pace); out.rest = c.rest || '90 s jog';
    if (!out.n || !out.dist || !out.pace) { errs.push(`${where}: reps need n, dist (metres) and pace`); return null; }
  } else if (type === 'tempo') {
    out.min = +c.min || +c.minutes; out.pace = parsePace(c.pace); out.blocks = +c.blocks || 1;
    if (!out.min || !out.pace) { errs.push(`${where}: tempo needs min and pace`); return null; }
  } else if (type === 'tt' || type === 'race') {
    out.dist = +c.dist || +c.distance || +c.distance_m || null;
  }
  out.cat = type === 'reps' ? (c.cat || 'int') : type === 'tempo' ? 'tempo' : undefined;
  if (out.cat === undefined) delete out.cat;
  return out;
}

// Turn any accepted plan shape into the app's internal plan, with a date and id on every session.
export function normalisePlan(raw, { start: startOverride, source = 'uploaded' } = {}) {
  const errors = [], warnings = [];
  if (!raw || typeof raw !== 'object') return { errors: ['The file is not a plan.'] };
  let weeks = Array.isArray(raw.weeks) ? raw.weeks : null;
  // A flat list of sessions is also accepted: [{ week, day } or { date }]
  if (!weeks && Array.isArray(raw.sessions)) {
    const by = new Map();
    for (const s of raw.sessions) {
      const w = +s.week || 0;
      if (!by.has(w)) by.set(w, []);
      by.get(w).push(s);
    }
    weeks = [...by.entries()].sort((a, b) => a[0] - b[0]).map(([n, sessions]) => ({ n, sessions }));
  }
  if (!weeks || !weeks.length) return { errors: ['No weeks or sessions found in the plan.'] };

  const dated = weeks.flatMap(w => w.sessions || []).filter(s => s.date).map(s => String(s.date).slice(0, 10)).sort();
  // the file's own dates win; the chosen start date is only for plans written by week number
  let start = raw.start || (dated.length ? mondayOf(dated[0]) : null) || startOverride;
  if (!start) return { errors: ['Choose a start date: this plan uses week numbers, not dates.'] };
  start = mondayOf(String(start).slice(0, 10));

  const outWeeks = new Map();
  const seen = {};
  weeks.forEach((w, wi) => {
    const n0 = +w.n || +w.week || wi + 1;
    (w.sessions || []).forEach((s, si) => {
      const where = `Week ${n0}, session ${si + 1}`;
      let date, n = n0;
      if (s.date) {
        date = String(s.date).slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { errors.push(`${where}: date must be YYYY-MM-DD`); return; }
        n = Math.floor(daysBetween(start, date) / 7) + 1;
      } else {
        const day = normDay(s.day);
        if (!day) { errors.push(`${where}: day must be Mon–Sun`); return; }
        date = addDays(start, (n0 - 1) * 7 + DAYS.indexOf(day));
      }
      let kind = String(s.kind || s.type || 'run').toLowerCase();
      kind = KIND_ALIASES[kind] || kind;
      if (!KINDS.includes(kind)) { warnings.push(`${where}: kind "${s.kind}" treated as run`); kind = 'run'; }
      const title = String(s.title || s.name || s.text || '').trim() || (kind === 'rest' ? 'Rest' : 'Session');
      let check = normCheck(s.check, errors, where);
      if (!check && kind === 'race') check = { type: 'race', dist: null };
      const day = DAYS[dayIndex(date)];
      const base = `w${n}-${day}-${kind}`;
      seen[base] = (seen[base] || 0) + 1;
      const id = seen[base] > 1 ? `${base}-${seen[base]}` : base;
      if (!outWeeks.has(n)) outWeeks.set(n, { n, phase: '', focus: '', sessions: [] });
      outWeeks.get(n).sessions.push({ id, date, kind, title, details: s.details ? String(s.details) : '', check });
    });
    const ow = outWeeks.get(n0);
    if (ow) { ow.phase = String(w.phase || ow.phase || ''); ow.focus = String(w.focus || ow.focus || ''); }
  });
  const list = [...outWeeks.values()].sort((a, b) => a.n - b.n);
  list.forEach(w => w.sessions.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  if (!list.length) errors.push('No usable sessions found.');
  const races = (raw.races || []).map(r => ({ name: String(r.name || 'Race'), date: String(r.date || '').slice(0, 10), distanceKm: +r.distanceKm || +r.distance || null, goal: r.goal ? String(r.goal) : '' })).filter(r => /^\d{4}-\d{2}-\d{2}$/.test(r.date));
  // race sessions with no races list still count down
  if (!races.length) list.forEach(w => w.sessions.filter(s => s.kind === 'race').forEach(s => races.push({ name: s.title, date: s.date, distanceKm: s.check && s.check.dist ? s.check.dist / 1000 : null, goal: '' })));
  const plan = {
    name: String(raw.name || 'My plan'), source, start,
    easyCap: +raw.easyCap || null,
    races: races.sort((a, b) => a.date < b.date ? -1 : 1),
    weeks: list,
    createdAt: new Date().toISOString(),
  };
  return { plan, errors, warnings };
}

// ---------- CSV ----------
export function parseCSV(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',' || c === ';' && !text.slice(0, 200).includes(',')) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some(x => x.trim() !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some(x => x.trim() !== '')) rows.push(row);
  return rows;
}

// CSV columns (header row required, any order):
// week, day, date, kind, title, details, check, reps, distance_m, pace, minutes, blocks, rest, phase, focus
export function planFromCSV(text, name) {
  const rows = parseCSV(text.replace(/^﻿/, ''));
  if (rows.length < 2) return { raw: null, errors: ['The CSV needs a header row and at least one session.'] };
  const head = rows[0].map(h => h.trim().toLowerCase().replace(/\s+/g, '_'));
  const col = k => head.indexOf(k);
  if (col('title') < 0 && col('name') < 0) return { raw: null, errors: ['The CSV needs a "title" column.'] };
  if (col('day') < 0 && col('date') < 0) return { raw: null, errors: ['The CSV needs a "day" (with "week") or "date" column.'] };
  const get = (r, k) => { const i = col(k); return i < 0 ? '' : String(r[i] ?? '').trim(); };
  const weeks = new Map();
  rows.slice(1).forEach(r => {
    const week = +get(r, 'week') || 0;
    const s = { day: get(r, 'day'), date: get(r, 'date') || undefined, kind: get(r, 'kind') || 'run', title: get(r, 'title') || get(r, 'name'), details: get(r, 'details') };
    const ct = get(r, 'check').toLowerCase();
    if (ct) s.check = { type: ct, n: get(r, 'reps'), dist: get(r, 'distance_m'), pace: get(r, 'pace'), min: get(r, 'minutes'), blocks: get(r, 'blocks'), rest: get(r, 'rest') || undefined };
    if (!weeks.has(week)) weeks.set(week, { n: week || undefined, phase: '', focus: '', sessions: [] });
    const w = weeks.get(week);
    if (get(r, 'phase')) w.phase = get(r, 'phase');
    if (get(r, 'focus')) w.focus = get(r, 'focus');
    w.sessions.push(s);
  });
  return { raw: { name: name || 'Uploaded plan', weeks: [...weeks.values()] }, errors: [] };
}

export async function readPlanFile(file, opts) {
  const text = await file.text();
  const base = file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ');
  let raw;
  if (/\.csv$/i.test(file.name) || /^\s*[^{\[]/.test(text)) {
    const r = planFromCSV(text, base);
    if (!r.raw) return { errors: r.errors };
    raw = r.raw;
  } else {
    try { raw = JSON.parse(text); } catch (e) { return { errors: ['The file is not valid JSON: ' + e.message] }; }
    if (Array.isArray(raw)) raw = { name: base, sessions: raw };
    if (!raw.name) raw.name = base;
  }
  return normalisePlan(raw, opts);
}

// Export in the upload format, so a plan can be edited and uploaded again.
export function exportPlan(plan) {
  return {
    name: plan.name, start: plan.start, easyCap: plan.easyCap || undefined, races: plan.races,
    weeks: plan.weeks.map(w => ({ n: w.n, phase: w.phase, focus: w.focus, sessions: w.sessions.map(s => ({ date: s.date, kind: s.kind, title: s.title, details: s.details || undefined, check: s.check ? { ...s.check, pace: s.check.pace ? pace(s.check.pace) : undefined } : undefined })) })),
  };
}

// ---------- generator ----------
// profile: { restHR, maxHR, best: { km, time }, runsPerWeek, strengthDays, longDay, longRunKm }
// goal:    { name, km, date, time? }
export const DISTANCES = [
  { km: 5, label: '5K' }, { km: 10, label: '10K' }, { km: 21.1, label: 'Half marathon' },
  { km: 42.2, label: 'Marathon' }, { km: 56, label: 'Ultra (56 km)' },
];
const LONG_CAP = km => km <= 5 ? 14 : km <= 10 ? 18 : km <= 21.1 ? 24 : km <= 42.2 ? 32 : 34;

function rolesFor(runs, longDay) {
  const sun = longDay !== 'Sat';
  const r = {
    3: sun ? { int: 'Tue', tempo: 'Thu', long: 'Sun', easy: [] } : { int: 'Tue', tempo: 'Thu', long: 'Sat', easy: [] },
    4: sun ? { int: 'Tue', tempo: 'Sat', long: 'Sun', easy: ['Thu'] } : { int: 'Tue', tempo: 'Thu', long: 'Sat', easy: ['Sun'] },
    5: sun ? { int: 'Tue', tempo: 'Sat', long: 'Sun', easy: ['Mon', 'Thu'] } : { int: 'Tue', tempo: 'Thu', long: 'Sat', easy: ['Mon', 'Sun'] },
    6: sun ? { int: 'Tue', tempo: 'Sat', long: 'Sun', easy: ['Mon', 'Wed', 'Thu'] } : { int: 'Tue', tempo: 'Thu', long: 'Sat', easy: ['Mon', 'Wed', 'Sun'] },
  };
  return r[clamp(runs | 0, 3, 6)];
}

const STRENGTH = {
  A: 'Strength A · goblet squat, push-up, split squat, one-arm press, hollow hold',
  B: 'Strength B · swing, pull-up or row, single-leg deadlift, suitcase carry, dead hang',
};

export function generatePlan(profile, goal, today = todayYmd()) {
  const errors = [];
  const goalKm = +goal.km;
  if (!goalKm) errors.push('Choose a goal race distance.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(goal.date || '')) errors.push('Choose the race date.');
  const best = profile.best && profile.best.km && profile.best.time ? profile.best : null;
  if (!best) errors.push('Add a recent race or time-trial result so the paces fit you.');
  if (errors.length) return { errors };

  const raceMon = mondayOf(goal.date);
  let start = dayIndex(today) === 0 ? today : addDays(mondayOf(today), 7); // week 1 starts on the next Monday
  let nWeeks = Math.floor(daysBetween(start, raceMon) / 7) + 1;
  const warnings = [];
  if (nWeeks < 4) return { errors: ['The race is less than four weeks away: too soon for a full plan.'] };
  if (nWeeks > 24) { start = addDays(raceMon, -23 * 7); nWeeks = 24; warnings.push(`The plan is 24 weeks long and starts on ${start}. Until then, keep running easily.`); }

  // paces
  const t5now = riegel(best.time, best.km, 5);
  const goalTime = goal.time ? parseTime(goal.time) : null;
  const t5goal = goalTime ? Math.min(t5now, riegel(goalTime, goalKm, 5)) : t5now * 0.97;
  const p5now = t5now / 5, p5goal = t5goal / 5;
  const racePace = goalTime ? goalTime / goalKm : riegel(t5goal, 5, goalKm) / goalKm;
  const cap = profile.easyCap || null;

  const roles = rolesFor(profile.runsPerWeek || 4, profile.longDay || 'Sun');
  const strengthDays = (profile.strengthDays | 0) >= 2 ? ['Mon', 'Wed'] : (profile.strengthDays | 0) === 1 ? ['Wed'] : [];
  const taperWeeks = goalKm >= 21 ? 2 : 1; // includes race week
  const buildWeeks = nWeeks - taperWeeks;
  const baseEnd = Math.max(1, Math.round(buildWeeks * 0.35));
  const peakStart = Math.max(baseEnd + 1, Math.round(buildWeeks * 0.75) + 1);
  const longCap = LONG_CAP(goalKm);
  let long = clamp(+profile.longRunKm || 8, 5, longCap);
  // grow the long run evenly so it reaches its cap in the last build week, by at most 2 km a week
  let growWeeks = 0;
  for (let n = 2; n <= buildWeeks; n++) if (!(n % 4 === 0 && nWeeks >= 10)) growWeeks++;
  const inc = clamp((longCap - long) / Math.max(1, growWeeks), 0, 2);
  const raceDay = DAYS[dayIndex(goal.date)];

  const weeks = [];
  for (let n = 1; n <= nWeeks; n++) {
    const raceWeek = n === nWeeks, taper = n > buildWeeks;
    const deload = !taper && n > 1 && n % 4 === 0 && nWeeks >= 10;
    const f = clamp((n - 1) / Math.max(1, peakStart - 1), 0, 1); // fitness progress toward goal paces
    const p5 = p5now + (p5goal - p5now) * f;
    const p10 = riegel(p5 * 5, 5, 10) / 10;
    const pT = p10 + 8; // threshold, about one-hour race pace
    const phase = raceWeek ? 'Race week' : taper ? 'Taper' : deload ? 'Lighter week' : n <= baseEnd ? 'Base' : n >= peakStart ? 'Peak' : 'Build';

    if (!taper && !deload && n > 1) long = Math.min(longCap, long + inc);
    const longKm = Math.round(taper ? long * 0.65 : deload ? long * 0.75 : long);

    const sessions = [];
    const add = (day, kind, title, check, details) => sessions.push({ day, kind, title, check, details });

    // quality: intervals
    let int;
    if (raceWeek) int = { n: 3, dist: 1000, pace: Math.round(racePace), rest: '2 min jog' };
    else if (taper) int = { n: 4, dist: 1000, pace: Math.round(Math.min(racePace, p5 + 5)), rest: '2 min jog' };
    else if (n <= baseEnd) int = { n: deload ? 5 : 6 + Math.min(2, n - 1), dist: 400, pace: Math.round(p5 - 3), rest: '90 s jog' };
    else if (n >= peakStart && goalKm >= 10) {
      const spec = goalKm <= 10 ? { n: 4, dist: 2000 } : goalKm <= 21.1 ? { n: 3, dist: 3000 } : { n: 3, dist: 5000 };
      int = { ...spec, pace: Math.round(goalKm <= 10 ? racePace : goalKm <= 21.1 ? racePace : racePace - 5), rest: '2 min jog' };
    } else {
      const menu = [{ n: 5, dist: 1000, d: 0 }, { n: 6, dist: 800, d: -3 }, { n: 4, dist: 1200, d: 2 }];
      const m = menu[n % 3];
      int = { n: deload ? m.n - 2 : m.n, dist: m.dist, pace: Math.round(p5 + m.d), rest: m.dist >= 1000 ? '90 s jog' : '75 s jog' };
    }
    const distTxt = int.dist >= 1000 ? `${int.dist / 1000} km` : `${int.dist} m`;
    add(roles.int, 'run', `${int.n} × ${distTxt} at {p}, ${int.rest}`, { type: 'reps', ...int, cat: 'int' }, 'Warm up 15 min easy with a few strides; cool down 10 min.');

    // tempo
    if (!raceWeek) {
      const min = taper ? 15 : deload ? 15 : n <= baseEnd ? 15 + (n - 1) * 2 : clamp(20 + (n - baseEnd) * 2, 20, goalKm >= 21 ? 45 : 35);
      const blocks = min >= 30 ? (min >= 40 ? 3 : 2) : 1;
      const each = Math.round(min / blocks);
      const title = blocks > 1 ? `${blocks} × ${each} min at {p}, 3 min jog between` : `Tempo ${min} min at {p}`;
      add(roles.tempo, 'run', title, { type: 'tempo', min, pace: Math.round(pT), blocks, cat: 'tempo' }, 'Comfortably hard: short sentences only. Warm up 15 min, cool down 10 min.');
    }

    // long run
    if (!raceWeek) add(roles.long, 'run', `Long easy run ${longKm} km`, { type: 'long' }, 'Easy effort the whole way: full sentences, heart rate under your cap.');

    // easy runs
    roles.easy.forEach((d, i) => {
      const min = raceWeek ? 25 : taper ? 30 : deload ? 30 : clamp(30 + Math.floor(n / 3) * 5, 30, 50);
      add(d, 'run', `Easy run ${min} min${i === roles.easy.length - 1 ? ' + 6 × 20 s strides' : ''}`, { type: 'easy' });
    });

    // strength
    strengthDays.forEach((d, i) => {
      if (raceWeek && i > 0) return;
      const sets = raceWeek || taper ? '2 easy sets' : deload ? '2 sets' : n <= baseEnd ? '3 sets' : '3–4 sets';
      add(d, 'strength', `${i === 0 ? STRENGTH.A : STRENGTH.B} · ${sets}`, null, 'Stop 2–3 reps short of failure. No heavy legs in the two days before a key run.');
    });

    // race week: the race replaces whatever was on its day, and the day before is easy
    if (raceWeek) {
      for (let i = sessions.length - 1; i >= 0; i--) if (sessions[i].day === raceDay) sessions.splice(i, 1);
      const before = DAYS[(DAYS.indexOf(raceDay) + 6) % 7];
      for (let i = sessions.length - 1; i >= 0; i--) if (sessions[i].day === before && sessions[i].kind !== 'rest') sessions.splice(i, 1);
      if (DAYS.indexOf(before) > DAYS.indexOf(roles.int)) add(before, 'run', 'Shake-out: 15–20 min easy + 4 strides', { type: 'easy' });
      const goalTxt = goalTime ? `: goal ${goal.time} (${pace(racePace)} /km)` : '';
      add(raceDay, 'race', `${goal.name || 'Race'}${goalTxt}`, { type: 'race', dist: Math.round(goalKm * 1000) });
    }

    // rest days
    DAYS.forEach(d => { if (!sessions.some(s => s.day === d)) add(d, 'rest', 'Rest: walk, stretch, sleep', null); });

    const focus = raceWeek ? `Race week. Keep everything short and easy, eat well and sleep. Race pace is ${pace(racePace)} /km.`
      : taper ? 'Taper: less running, a little speed kept. You should feel fresher every day.'
      : deload ? 'Lighter week so the last three weeks of work can sink in.'
      : n === 1 ? `Settle in. Easy runs stay under ${cap || 'your'} bpm, even if that feels slow.`
      : n <= baseEnd ? 'Base: build the easy running; short, fast reps keep your legs quick.'
      : n >= peakStart ? 'Peak: race-specific sessions at goal pace. Recover well between them.'
      : 'Build: longer reps and tempos. If a key session misses its pace, the next one holds that pace.';
    weeks.push({ n, phase, focus, sessions });
  }

  const raw = {
    name: `${goal.name || DISTANCES.find(d => d.km === goalKm)?.label || goalKm + ' km'} plan`,
    start,
    races: [{ name: goal.name || 'Race', date: goal.date, distanceKm: goalKm, goal: goal.time || '' }],
    weeks,
  };
  const r = normalisePlan(raw, { source: 'generated' });
  r.warnings = [...warnings, ...(r.warnings || [])];
  return r;
}

export const allSessions = plan => plan ? plan.weeks.flatMap(w => w.sessions.map(s => ({ ...s, wk: w.n }))) : [];
