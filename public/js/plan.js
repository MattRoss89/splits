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
const CHECKS = ['easy', 'long', 'reps', 'tempo', 'tt', 'race', 'prog'];
const KIND_ALIASES = { r: 'run', s: 'strength', x: 'hybrid', gym: 'hybrid', cross: 'hybrid', off: 'rest', running: 'run', easy: 'run', long: 'run', intervals: 'run', tempo: 'run', weights: 'strength', lifting: 'strength', kettlebell: 'strength', 'strength training': 'strength', hyrox: 'hybrid', crossfit: 'hybrid', 'rest day': 'rest', 'race day': 'race' };

// "Rest", "Day off", "Rest day (stretch)", "Recovery day" — but not "Rest or easy 30 min"
export const isRestTitle = t => /^\s*(rest|off|day off|complete rest|full rest|rest day|recovery day|no training)\b/i.test(String(t || '')) && !/\d+\s*(min|km|m\b|x|×)|\b(jog|run)\b/i.test(String(t || ''));

function normDay(d) {
  if (d == null || d === '') return null;
  const s = String(d).trim().slice(0, 3).toLowerCase();
  const i = DAYS.findIndex(x => x.toLowerCase() === s);
  return i < 0 ? null : DAYS[i];
}

export function normLeg(v) {
  const m = String(v ?? '').trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(m|min|mins|minutes|km)?$/);
  if (!m || !+m[1]) return null;
  return (m[2] || 'min').startsWith('k') ? `${+m[1]}km` : `${Math.round(+m[1])}m`;
}

function normCheck(c, errs, where) {
  if (!c) return null;
  if (typeof c === 'string') c = { type: c };
  const type = String(c.type || '').toLowerCase();
  if (!type || type === 'none') return null;
  if (!CHECKS.includes(type)) { errs.push(`${where}: unknown check type "${c.type}"`); return null; }
  const out = { type };
  if (type === 'reps') {
    out.n = +c.n || +c.reps; out.dist = +c.dist || +c.distance || +c.distance_m || null; out.pace = parsePace(c.pace); out.rest = c.rest || '90 s jog';
    // a rep can be a distance (dist, metres) or a time (sec, seconds)
    out.sec = !out.dist ? (+c.sec || +c.seconds || (+c.min_rep ? +c.min_rep * 60 : 0) || null) : null;
    if (!out.dist) delete out.dist; if (!out.sec) delete out.sec;
    // timed reps may be run by effort (hill reps): no pace needed
    if (!out.pace) { delete out.pace; if (!out.sec) { errs.push(`${where}: reps by distance need a pace`); return null; } }
    if (!out.n || !(out.dist || out.sec)) { errs.push(`${where}: reps need n and a distance (metres) or time (seconds)`); return null; }
  } else if (type === 'tempo') {
    out.min = +c.min || +c.minutes; out.pace = parsePace(c.pace); out.blocks = +c.blocks || 1;
    if (!out.min || !out.pace) { errs.push(`${where}: tempo needs min and pace`); return null; }
  } else if (type === 'tt' || type === 'race') {
    out.dist = +c.dist || +c.distance || +c.distance_m || null;
  } else if (type === 'prog') {
    // a long run with faster section(s): km in total, `fast` km per block at pace, `blocks` blocks with `gap` km easy between, `after` km easy at the end
    out.km = +c.km; out.fast = +c.fast; out.pace = parsePace(c.pace); out.blocks = +c.blocks || 1; out.gap = c.gap != null ? +c.gap : 1; out.after = +c.after || 0;
    if (!out.km || !out.fast || !out.pace) { errs.push(`${where}: a long run with a fast section needs km, fast (km) and pace`); return null; }
  }
  // optional warm-up / cool-down for the watch: "15m", "20 min", "4km", "4.5 km"
  for (const k of ['wu', 'cd']) { const v = normLeg(c[k]); if (v) out[k] = v; }
  out.cat = type === 'reps' ? (c.cat || 'int') : type === 'tempo' ? 'tempo' : undefined;
  if (out.cat === undefined) delete out.cat;
  return out;
}

// Work out how to check a run from its description, e.g. "6 × 800 m at 3:50", "5 × 3 min uphill hard",
// "Tempo 25 min at 4:05", "Long run 22 km, last 5 km at 4:20–4:25", "Easy run 40 min". Returns null if it can't tell.
export function inferCheck(title) {
  const t = String(title || '').replace(/[–—]/g, '-');
  const paceIn = s => { const m = s.match(/(\d:\d\d)(?:\s*-\s*(\d:\d\d))?\s*(?:\/km|min\/km)?/); if (!m) return null; const a = parsePace(m[1]), b = m[2] ? parsePace(m[2]) : a; return Math.round((a + b) / 2); };
  let m;
  if ((m = t.match(/(\d+)\s*[×x]\s*(\d+(?:\.\d+)?)\s*(km|m)\b/i))) {
    const p = paceIn(t.slice(m.index)); const dist = m[3].toLowerCase() === 'km' ? Math.round(+m[2] * 1000) : +m[2];
    if (p) return { type: 'reps', n: +m[1], dist, pace: p, rest: (t.match(/(\d+\s*(?:s|min)\s*jog)/i) || [])[1] || '90 s jog', cat: 'int' };
  }
  if ((m = t.match(/(\d+)\s*[×x]\s*(\d+(?:\.\d+)?)\s*(min|s)\b/i)) && !/tempo/i.test(t)) {
    const sec = m[3].toLowerCase() === 'min' ? Math.round(+m[2] * 60) : +m[2], p = paceIn(t.slice(m.index));
    return { type: 'reps', n: +m[1], sec, ...(p ? { pace: p } : {}), rest: (t.match(/(\d+\s*(?:s|min)\s*jog|jog back down)/i) || [])[1] || 'jog', cat: 'int' };
  }
  const km = (t.match(/(\d+(?:\.\d+)?)\s*km/i) || [])[1];
  if (/long/i.test(t) && km && (m = t.match(/(?:last|final)\s+(\d+(?:\.\d+)?)\s*km\s+(?:at|@)\s*/i))) {
    const p = paceIn(t.slice(m.index)); if (p) return { type: 'prog', km: +km, fast: +m[1], pace: p, blocks: 1, gap: 1, after: 0 };
  }
  if (/long/i.test(t) && km && (m = t.match(/km\s+(\d+)\s*-\s*(\d+)\s+at\s*/i))) {
    const p = paceIn(t.slice(m.index + 3)); if (p) return { type: 'prog', km: +km, fast: +m[2] - +m[1] + 1, pace: p, blocks: 1, gap: 1, after: Math.max(0, +km - +m[2]) };
  }
  if ((m = t.match(/tempo\s+(?:(\d+)\s*[×x]\s*)?(\d+(?:\.\d+)?)\s*(min|km)/i))) {
    const p = paceIn(t.slice(m.index)); const blocks = +m[1] || 1;
    if (p) { const per = m[3].toLowerCase() === 'km' ? +m[2] * p / 60 : +m[2]; return { type: 'tempo', min: Math.round(per * blocks), pace: p, blocks, cat: 'tempo' }; }
  }
  if ((m = t.match(/(\d+(?:\.\d+)?)\s*km\s+(?:steady|continuous|at|@)\s*(?:at\s*)?/i)) && !/long/i.test(t)) {
    const p = paceIn(t.slice(m.index)); if (p) return { type: 'tempo', min: Math.round(+m[1] * p / 60), pace: p, blocks: 1, cat: 'tempo' };
  }
  if (/long/i.test(t) && km) { const p = paceIn(t); return p ? { type: 'prog', km: +km, fast: Math.max(1, +km - 3), pace: p, blocks: 1, gap: 0, after: 0 } : { type: 'long' }; }
  if (/time trial|parkrun/i.test(t)) return { type: 'tt', dist: /parkrun/i.test(t) ? 5000 : (km ? Math.round(+km * 1000) : null) };
  if (/easy|shake-?out|recovery|jog/i.test(t) && !/\d:\d\d/.test(t)) return { type: 'easy' };
  return null;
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
  let inferred = 0; const unchecked = [];
  const seen = {}, used = new Set();
  const pending = new Set(weeks.flatMap(w => w.sessions || []).map(s => s.id).filter(x => typeof x === 'string'));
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
      if (kind !== 'rest' && kind !== 'race' && !s.check && isRestTitle(title)) kind = 'rest';
      let check = normCheck(s.check, errors, where);
      if (!check && kind === 'race') check = { type: 'race', dist: null };
      // every run gets a check: work it out from the description when the plan doesn't give one
      if (!check && kind === 'run' && s.check !== 'none') { check = inferCheck(title); if (check) inferred++; else unchecked.push(`${where}: "${title}"`); }
      const day = DAYS[dayIndex(date)];
      // sessions that already have an id (edited or kept on a rebuild) keep it, so their ticks and moves stay attached
      let id = typeof s.id === 'string' && /^[\w-]{1,60}$/.test(s.id) && !used.has(s.id) ? s.id : null;
      if (!id) {
        const base = `w${n}-${day}-${kind}`;
        do { seen[base] = (seen[base] || 0) + 1; id = seen[base] > 1 ? `${base}-${seen[base]}` : base; } while (used.has(id) || pending.has(id));
      }
      used.add(id);
      if (!outWeeks.has(n)) outWeeks.set(n, { n, phase: '', focus: '', sessions: [] });
      outWeeks.get(n).sessions.push({ id, date, kind, title, details: s.details ? String(s.details) : '', check });
    });
    const ow = outWeeks.get(n0);
    if (ow) { ow.phase = String(w.phase || ow.phase || ''); ow.focus = String(w.focus || ow.focus || ''); }
  });
  const list = [...outWeeks.values()].sort((a, b) => a.n - b.n);
  list.forEach(w => w.sessions.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  if (!list.length) errors.push('No usable sessions found.');
  if (inferred) warnings.push(`${inferred} run${inferred > 1 ? 's' : ''} had no check, so Splits worked ${inferred > 1 ? 'them' : 'it'} out from the description. Check them with ⋯ in the plan.`);
  unchecked.forEach(u => warnings.push(`${u}: no check could be worked out, so it only ticks when done. Add one with ⋯.`));
  const races = (raw.races || []).map(r => ({ name: String(r.name || 'Race'), date: String(r.date || '').slice(0, 10), distanceKm: +r.distanceKm || +r.distance || null, goal: r.goal ? String(r.goal) : '', ...(r.priority === 'B' ? { priority: 'B' } : {}), ...(typeof r.sid === 'string' ? { sid: r.sid } : {}), ...(r.hilly ? { hilly: true } : {}), ...(r.course && Array.isArray(r.course.perKm) ? { course: r.course } : {}) })).filter(r => /^\d{4}-\d{2}-\d{2}$/.test(r.date));
  // race sessions with no races list still count down
  if (!races.length) list.forEach(w => w.sessions.filter(s => s.kind === 'race').forEach(s => races.push({ name: s.title, date: s.date, distanceKm: s.check && s.check.dist ? s.check.dist / 1000 : null, goal: '' })));
  const plan = {
    name: String(raw.name || 'My plan'), source, start,
    easyCap: +raw.easyCap || null, longCap: +raw.longCap || null,
    races: races.sort((a, b) => a.date < b.date ? -1 : 1),
    weeks: list,
    createdAt: new Date().toISOString(),
  };
  return { plan, errors, warnings };
}

// ---------- CSV ----------
// The separator a spreadsheet used: comma, semicolon (Excel where the decimal mark is a comma) or tab
export function csvDelimiter(text) {
  const line = text.split(/\r?\n/).find(l => l.trim()) || '';
  let q = false; const n = { ',': 0, ';': 0, '\t': 0 };
  for (const c of line) { if (c === '"') q = !q; else if (!q && c in n) n[c]++; }
  return Object.entries(n).sort((a, b) => b[1] - a[1])[0][1] ? Object.entries(n).sort((a, b) => b[1] - a[1])[0][0] : ',';
}
export function parseCSV(text, delim = csvDelimiter(text)) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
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
// Column names people use in their own sheets
const HEAD_ALIASES = { wk: 'week', week_no: 'week', week_number: 'week', weekday: 'day', day_of_week: 'day', session: 'title', workout: 'title', training: 'title', activity: 'kind', type: 'kind', session_type: 'kind', notes: 'details', note: 'details', description: 'details', comments: 'details', distance: 'distance_m', 'distance_(m)': 'distance_m', 'pace_(min/km)': 'pace', target_pace: 'pace', duration: 'minutes', 'duration_(min)': 'minutes', mins: 'minutes', sets: 'reps' };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = n => String(n).padStart(2, '0');
// Dates as Excel writes them: 2027-01-17, 2027/01/17, 17/01/2027 (or 01/17/2027), 17-Jan-27, 17 January 2027, serial 46404
export function normDate(v, order = 'dmy') {
  let t = String(v || '').trim().replace(/^(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+/i, '').replace(/[ T]\d{1,2}:\d\d(:\d\d)?(\s?[ap]m)?$/i, '');
  if (!t) return '';
  let m;
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(t))) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(t))) {
    const y = m[3].length === 2 ? '20' + m[3] : m[3];
    const [d, mo] = order === 'mdy' ? [m[2], m[1]] : [m[1], m[2]];
    return `${y}-${pad(mo)}-${pad(d)}`;
  }
  if ((m = /^(\d{1,2})[-\s]([a-z]{3})[a-z]*\.?[-\s,]+(\d{2,4})$/i.exec(t)) && MONTHS.includes(m[2].toLowerCase())) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${pad(MONTHS.indexOf(m[2].toLowerCase()) + 1)}-${pad(m[1])}`;
  if ((m = /^([a-z]{3})[a-z]*\.?\s(\d{1,2}),?\s(\d{4})$/i.exec(t)) && MONTHS.includes(m[1].toLowerCase())) return `${m[3]}-${pad(MONTHS.indexOf(m[1].toLowerCase()) + 1)}-${pad(m[2])}`;
  if (/^\d{5}$/.test(t)) { const d = new Date(Date.UTC(1899, 11, 30) + +t * 864e5); return d.toISOString().slice(0, 10); }
  return t;
}
// Paces Excel turned into clock times: 04:05:00, 4:05:00 AM, 0:04:05 → 4:05
export function normPaceCell(v) {
  const t = String(v || '').trim(); let m;
  if ((m = /^0?0:(\d{1,2}):(\d\d)$/.exec(t))) return `${+m[1]}:${m[2]}`;
  if ((m = /^(\d{1,2}):(\d\d):00(\s?[ap]m)?$/i.exec(t)) && +m[1] <= 15) return `${+m[1]}:${m[2]}`;
  return t;
}
const isDayName = h => { const t = String(h || '').trim().toLowerCase(); return t.length >= 3 && DAYS.some(d => t.startsWith(d.toLowerCase()) && /^[a-z]+\.?$/.test(t)); };
const KNOWN = new Set(['title', 'name', 'date', 'day', 'week', 'kind', 'details', 'check']);
const keyOf = h => { const k = String(h || '').trim().toLowerCase().replace(/\s+/g, '_'); return HEAD_ALIASES[k] || k; };

// One cell can hold several activities as bullets (•, -, *, 1.) or AM:/PM: lines.
// Each bullet becomes a session; plain lines under a bullet are its notes.
const BULLET = /^\s*(?:[•·▪◦‣●○■□\-–—*+]|\d{1,2}[.)]|(?:am|pm|morning|evening|afternoon)\s*[:\-–])\s*/i;
export function splitActivities(cell) {
  let text = String(cell || '').replace(/\r/g, '').trim();
  if (!text) return [];
  // bullets run together on one line: "• Easy 40 min • Strength A"
  if (!text.includes('\n') && (text.match(/[•·▪◦●]/g) || []).length >= 2) text = text.replace(/\s*([•·▪◦●])\s*/g, '\n$1 ').trim();
  const lines = text.split('\n').map(x => x.trim()).filter(Boolean);
  const isB = l => BULLET.test(l) && !/^\d{1,2}[.)]\d/.test(l);
  if (lines.filter(isB).length < 2 && !(lines.length > 1 && lines.every(isB))) return [{ title: lines[0].replace(BULLET, '').trim() || lines[0], details: lines.slice(1).join(' ') }];
  const out = [];
  for (const l of lines) {
    if (isB(l)) { const when = /^(am|pm|morning|evening|afternoon)/i.exec(l); out.push({ title: l.replace(BULLET, '').trim(), details: when ? when[1].toUpperCase() : '' }); }
    else if (out.length) out[out.length - 1].details = [out[out.length - 1].details, l].filter(Boolean).join(' ');
    else out.push({ title: l, details: '' });
  }
  return out.filter(x => x.title);
}
export const kindFromText = text => { const t = String(text).toLowerCase(); return /^(rest|off|rest day)\b/.test(t) ? 'rest' : /\brace\b/.test(t) && !/race pace/.test(t) ? 'race' : /hyrox|crossfit|wod\b/.test(t) ? 'hybrid' : /gym|strength|weights|kettlebell|lift|core\b|mobility|yoga|pilates/.test(t) && !/\d+\s?(km|m\b)|\brun/.test(t) ? 'strength' : 'run'; };

// A coach's week grid: one row per week, a column per day (Week | Mon | Tue | … | Sun)
function gridFromRows(rows, hi, name) {
  const head = rows[hi], dayCols = head.map((h, i) => isDayName(h) ? [i, normDay(h)] : null).filter(Boolean);
  const weekCol = head.findIndex(h => /week|^wk|w\/c|starting|^date/i.test(String(h).trim()));
  const body = rows.slice(hi + 1);
  const order = body.some(r => { const m = /(\d{1,2})[-/.](\d{1,2})[-/.]\d{2,4}/.exec(r[weekCol] || ''); return m && +m[2] > 12; }) ? 'mdy' : 'dmy';
  const weeks = [];
  body.forEach((r, ri) => {
    const wcell = weekCol >= 0 ? String(r[weekCol] || '').trim() : '';
    const dm = /(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-\s][a-z]{3}[a-z]*[-\s,]+\d{2,4})/i.exec(wcell);
    const monday = dm ? normDate(dm[1], order) : null;
    const n = monday ? null : (+(/\d+/.exec(wcell) || [])[0] || ri + 1);
    const sessions = [];
    for (const [ci, day] of dayCols) {
      const cell = String(r[ci] || '').trim();
      if (!cell) continue;
      for (const act of splitActivities(cell)) {
        const sess = { kind: kindFromText(act.title + ' ' + act.details), title: act.title, details: act.details };
        if (monday && /^\d{4}-\d{2}-\d{2}$/.test(monday)) { const d = new Date(monday + 'T12:00'); d.setDate(d.getDate() + DAYS.indexOf(day)); sess.date = d.toISOString().slice(0, 10); }
        else sess.day = day;
        sessions.push(sess);
      }
    }
    if (sessions.length) weeks.push({ n: n || undefined, phase: '', focus: '', sessions });
  });
  if (!weeks.length) return { raw: null, errors: ['Found the day columns, but no sessions under them.'] };
  return { raw: { name: name || 'Uploaded plan', weeks }, errors: [] };
}

export function planFromCSV(text, name) {
  const all = parseCSV(text.replace(/^﻿/, ''));
  if (all.length < 2) return { raw: null, errors: ['The CSV needs a header row and at least one session.'] };
  // the header may sit below a title row or two
  let hi = all.slice(0, 12).findIndex(r => r.filter(isDayName).length >= 5);
  if (hi >= 0) return gridFromRows(all, hi, name);
  hi = all.slice(0, 12).findIndex(r => r.map(keyOf).filter(k => KNOWN.has(k)).length >= 2);
  if (hi < 0) hi = 0;
  const rows = all.slice(hi);
  const head = rows[0].map(keyOf);
  // no title column: use the column with the most text in it
  if (!head.includes('title') && !head.includes('name')) {
    let best = -1, bestLen = 0;
    head.forEach((h, i) => { if (KNOWN.has(h) || ['pace', 'reps', 'minutes', 'distance_m', 'seconds', 'blocks', 'rest', 'phase', 'focus'].includes(h)) return; const len = rows.slice(1).reduce((x, r) => x + String(r[i] || '').trim().length, 0); if (len > bestLen) { bestLen = len; best = i; } });
    if (best >= 0) head[best] = 'title';
  }
  const col = k => head.indexOf(k);
  if (col('title') < 0 && col('name') < 0) return { raw: null, errors: ['Couldn’t find the session descriptions. Name that column “title” (or Session or Workout).'] };
  if (col('day') < 0 && col('date') < 0) return { raw: null, errors: ['The CSV needs a "day" (with "week") or "date" column.'] };
  const get = (r, k) => { const i = col(k); return i < 0 ? '' : String(r[i] ?? '').trim(); };
  // day-first (17/01/2027) unless a date only makes sense month-first (01/17/2027)
  const order = rows.slice(1).some(r => { const m = /^(\d{1,2})[-/.](\d{1,2})[-/.]\d{2,4}/.exec(get(r, 'date')); return m && +m[2] > 12; }) ? 'mdy' : 'dmy';
  const weeks = new Map();
  rows.slice(1).forEach(r => {
    if (!(get(r, 'title') || get(r, 'name'))) return;
    const week = +String(get(r, 'week')).replace(/\D/g, '') || 0;
    const kind = get(r, 'kind').toLowerCase();
    const acts = splitActivities(get(r, 'title') || get(r, 'name'));
    if (acts.length > 1) {
      if (!weeks.has(week)) weeks.set(week, { n: week || undefined, phase: '', focus: '', sessions: [] });
      for (const act of acts) weeks.get(week).sessions.push({ day: get(r, 'day'), date: normDate(get(r, 'date'), order) || undefined, kind: kindFromText(act.title), title: act.title, details: [act.details, get(r, 'details')].filter(Boolean).join(' ') });
      return;
    }
    const s = { day: get(r, 'day'), date: normDate(get(r, 'date'), order) || undefined, kind: kind || 'run', title: get(r, 'title') || get(r, 'name'), details: get(r, 'details') };
    const ct = get(r, 'check').toLowerCase();
    if (ct) s.check = { type: ct, n: get(r, 'reps'), dist: get(r, 'distance_m'), sec: get(r, 'seconds'), pace: normPaceCell(get(r, 'pace')), min: get(r, 'minutes'), blocks: get(r, 'blocks'), rest: get(r, 'rest') || undefined };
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
    name: plan.name, start: plan.start, easyCap: plan.easyCap || undefined, longCap: plan.longCap || undefined, races: plan.races,
    weeks: plan.weeks.map(w => ({ n: w.n, phase: w.phase, focus: w.focus, sessions: w.sessions.map(s => ({ date: s.date, kind: s.kind, title: s.title, details: s.details || undefined, check: s.check ? { ...s.check, pace: s.check.pace ? pace(s.check.pace) : undefined } : undefined })) })),
  };
}

// ---------- generator ----------
// profile: { restHR, maxHR, best: { km, time }, runDays, gymDays, longDay, longRunKm } (older profiles: runsPerWeek, strengthDays)
// input:   { races: [{ name, km, date, time?, priority: 'A' | 'B' }] }  (or one race: { name, km, date, time })
//   The plan builds to the last race. Earlier races get a short taper and recovery days:
//   'A' races (main) a fuller one, 'B' races (tune-ups) a lighter one. km 0 = an event with no distance (e.g. Hyrox).
export const DISTANCES = [
  { km: 5, label: '5K' }, { km: 10, label: '10K' }, { km: 15, label: '15K' }, { km: 21.1, label: 'Half marathon' },
  { km: 30, label: '30K' }, { km: 42.2, label: 'Marathon' }, { km: 56, label: 'Ultra (56 km)' }, { km: 0, label: 'Other event (no distance)' },
];
const LONG_CAP = km => km <= 5 ? 14 : km <= 10 ? 18 : km <= 21.1 ? 24 : km <= 30 ? 28 : km <= 42.2 ? 32 : 34;
const RECOVERY = km => !km ? 2 : km <= 5 ? 1 : km <= 10 ? 2 : km <= 21.1 ? 3 : km <= 30 ? 4 : km <= 42.2 ? 6 : 8;
const distLabel = km => (DISTANCES.find(d => d.km === km) || {}).label || `${km} km`;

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

export const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
// Roles from the days the runner picked: long run on their long-run day, then intervals and tempo
// as far from it and from each other as the week allows, and easy runs on the rest.
export function rolesFromDays(runDays, longDay) {
  let days = WEEK.filter(d => runDays.includes(d));
  const long = days.includes(longDay) ? longDay : days.includes('Sun') ? 'Sun' : days[days.length - 1];
  const idx = d => WEEK.indexOf(d), gap = (a, b) => { const x = Math.abs(idx(a) - idx(b)); return Math.min(x, 7 - x); };
  const rest = days.filter(d => d !== long);
  if (rest.length < 2) return { int: rest[0] || null, tempo: null, long, easy: [] };
  let best = null;
  for (const i of rest) for (const t of rest) {
    if (i === t) continue;
    const g = Math.min(gap(i, long), gap(t, long), gap(i, t));
    // prefer: hard days apart, not the day before the long run, intervals early in the week, tempo mid-week
    const dayBefore = d => (idx(long) - idx(d) + 7) % 7 === 1;
    const score = g * 10 - (dayBefore(i) ? 6 : 0) - (dayBefore(t) ? 6 : 0) - Math.abs(idx(i) - 1) - Math.abs(idx(t) - 3) * 0.5;
    if (!best || score > best.score) best = { i, t, score };
  }
  return { int: best.i, tempo: best.t, long, easy: rest.filter(d => d !== best.i && d !== best.t) };
}

const STRENGTH = {
  A: 'Strength A · goblet squat, push-up, split squat, one-arm press, hollow hold',
  B: 'Strength B · swing, pull-up or row, single-leg deadlift, suitcase carry, dead hang',
};

export function normaliseRaces(input) {
  const list = Array.isArray(input) ? input : input && Array.isArray(input.races) ? input.races : input ? [input] : [];
  return list.map(r => ({
    name: String(r.name || '').trim(), km: r.km === '' || r.km == null ? null : +r.km, date: String(r.date || ''),
    time: String(r.time || '').trim(), priority: r.priority === 'B' ? 'B' : 'A',
  })).filter(r => r.name || r.date || r.time);
}

export function generatePlan(profile, input, today = todayYmd()) {
  const errors = [], warnings = [];
  let races = normaliseRaces(input);
  races.forEach((r, i) => {
    const label = r.name || `Race ${i + 1}`;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date)) errors.push(`${label}: choose a date.`);
    if (r.km == null || isNaN(r.km)) errors.push(`${label}: choose a distance.`);
    if (r.time && !parseTime(r.time)) errors.push(`${label}: write the goal time like 39:00 or 1:25:00.`);
  });
  if (!races.length) errors.push('Add at least one race.');
  const best = profile.best && profile.best.km && profile.best.time ? profile.best : null;
  if (!best) errors.push('Add a recent race or time-trial result so the paces fit you.');
  if (errors.length) return { errors };

  races = races.map((r, i) => ({ ...r, name: r.name || (r.km ? distLabel(r.km) : `Race ${i + 1}`), secs: r.time ? parseTime(r.time) : null }))
    .sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  const seen = new Set();
  races = races.filter(r => { if (seen.has(r.date)) { warnings.push(`${r.name} is on the same day as another race and was left out.`); return false; } seen.add(r.date); return true; });

  let start = dayIndex(today) === 0 ? today : addDays(mondayOf(today), 7); // week 1 starts on the next Monday
  const past = races.filter(r => r.date < start);
  past.forEach(r => warnings.push(`${r.name} is before the plan starts, so it isn't in the plan.`));
  races = races.filter(r => r.date >= start);
  if (!races.length) return { errors: ['All the races are before the plan would start.'] };

  const final = races[races.length - 1];
  const withKm = races.filter(r => r.km > 0);
  if (!withKm.length) return { errors: ['Give at least one race a distance, so the paces can be set.'] };
  // paces are aimed at the last main race with a distance (or failing that, the last race with one)
  const target = [...withKm].reverse().find(r => r.priority === 'A') || withKm[withKm.length - 1];
  const goalKm = target.km;
  const finalKm = final.km || goalKm;
  const raceMon = mondayOf(final.date);
  let nWeeks = Math.floor(daysBetween(start, raceMon) / 7) + 1;
  if (nWeeks < 4) return { errors: [`${final.name} is less than four weeks away: too soon for a full plan.`] };
  if (nWeeks > 24) { start = addDays(raceMon, -23 * 7); nWeeks = 24; warnings.push(`The plan is 24 weeks long and starts on ${start}. Until then, keep running easily.`); races = races.filter(r => { if (r.date < start) { warnings.push(`${r.name} is before the plan starts, so it isn't in the plan.`); return false; } return true; }); }

  // paces
  const t5now = riegel(best.time, best.km, 5);
  const goalT = target.secs || ([...withKm].reverse().find(r => r.secs) ? (r => riegel(r.secs, r.km, goalKm))([...withKm].reverse().find(r => r.secs)) : null);
  const t5goal = goalT ? Math.min(t5now, riegel(goalT, goalKm, 5)) : t5now * 0.97;
  const p5now = t5now / 5, p5goal = t5goal / 5;
  const racePaceFor = r => r.km ? (r.secs ? r.secs / r.km : riegel(t5goal, 5, r.km) / r.km) : null;
  // sharpening sessions never go slower than marathon pace (an ultra's race pace is too slow to train at)
  const mPace = riegel(t5goal, 5, 42.2) / 42.2;
  const racePace = Math.min(racePaceFor(final) || racePaceFor(target), mPace);
  const cap = profile.easyCap || null;

  const picked = Array.isArray(profile.runDays) && profile.runDays.length >= 3;
  const roles = picked ? rolesFromDays(profile.runDays, profile.longDay || 'Sun') : rolesFor(profile.runsPerWeek || 4, profile.longDay || 'Sun');
  const strengthDays = Array.isArray(profile.gymDays) ? WEEK.filter(d => profile.gymDays.includes(d))
    : (profile.strengthDays | 0) >= 2 ? ['Mon', 'Wed'] : (profile.strengthDays | 0) === 1 ? ['Wed'] : [];
  const taperWeeks = finalKm >= 21 ? 2 : 1; // includes race week
  const buildWeeks = nWeeks - taperWeeks;
  const baseEnd = Math.max(1, Math.round(buildWeeks * 0.35));
  const peakStart = Math.max(baseEnd + 1, Math.round(buildWeeks * 0.75) + 1);
  const longCap = LONG_CAP(Math.max(...withKm.map(r => r.km)));
  let long = clamp(+profile.longRunKm || 8, 5, longCap);
  // grow the long run evenly so it reaches its cap in the last build week, by at most 2 km a week
  let growWeeks = 0;
  for (let n = 2; n <= buildWeeks; n++) if (!(n % 4 === 0 && nWeeks >= 10)) growWeeks++;
  const inc = clamp((longCap - long) / Math.max(1, growWeeks), 0, 2);

  const weeks = [], all = [];
  const dateOf = (n, day) => addDays(start, (n - 1) * 7 + DAYS.indexOf(day));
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
    const add = (day, kind, title, check, details) => sessions.push({ date: dateOf(n, day), kind, title, check, details, role: '' });

    // quality: intervals
    let int;
    if (raceWeek) int = { n: 3, dist: 1000, pace: Math.round(racePace), rest: '2 min jog' };
    else if (taper) int = { n: 4, dist: 1000, pace: Math.round(Math.min(racePace, p5 + 5)), rest: '2 min jog' };
    else if (n <= baseEnd) int = { n: deload ? 5 : 6 + Math.min(2, n - 1), dist: 400, pace: Math.round(p5 - 3), rest: '90 s jog' };
    else if (n >= peakStart && goalKm >= 10) {
      const spec = goalKm <= 10 ? { n: 4, dist: 2000 } : goalKm <= 21.1 ? { n: 3, dist: 3000 } : { n: 3, dist: 5000 };
      const tp = Math.min(racePaceFor(target), mPace);
      int = { ...spec, n: deload ? spec.n - 1 : spec.n, pace: Math.round(goalKm <= 21.1 ? tp : goalKm <= 42.2 ? tp - 5 : tp), rest: '2 min jog' };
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
      add(d, 'strength', `${i % 2 === 0 ? STRENGTH.A : STRENGTH.B} · ${sets}`, null, 'Stop 2–3 reps short of failure. No heavy legs in the two days before a key run.');
    });

    const fp = racePaceFor(final);
    const focus = raceWeek ? `Race week for ${final.name}. Keep everything short and easy, eat well and sleep.${fp ? ` Race pace is ${pace(fp)} /km.` : ''}`
      : taper ? 'Taper: less running, a little speed kept. You should feel fresher every day.'
      : deload ? 'Lighter week so the last three weeks of work can sink in.'
      : n === 1 ? `Settle in. Easy runs stay under ${cap || 'your'} bpm, even if that feels slow.`
      : n <= baseEnd ? 'Base: build the easy running; short, fast reps keep your legs quick.'
      : n >= peakStart ? 'Peak: race-specific sessions at goal pace. Recover well between them.'
      : 'Build: longer reps and tempos. If a key session misses its pace, the next one holds that pace.';
    weeks.push({ n, phase, focus, sessions: [] });
    all.push(...sessions);
  }

  // ---- fit every race in: the race, an easy day before, a short taper, and recovery after ----
  const isQuality = s => s.check && (s.check.type === 'reps' || s.check.type === 'tempo');
  const isLong = s => s.check && s.check.type === 'long';
  const on = d => all.filter(s => s.date === d);
  const drop = pred => { for (let i = all.length - 1; i >= 0; i--) if (pred(all[i])) all.splice(i, 1); };
  const easyRun = (date, title) => all.push({ date, kind: 'run', title, check: { type: 'easy' } });
  for (const r of races) {
    const main = r.priority === 'A';
    const km = r.km || 0;
    const rec = main ? RECOVERY(km) : Math.ceil(RECOVERY(km) / 2);
    const taperDays = main ? (km >= 21 ? 4 : 3) : 2;
    // the race itself
    drop(s => s.date === r.date);
    const rp = racePaceFor(r);
    const goalTxt = r.time ? `: goal ${r.time}${rp ? ` (${pace(rp)} /km)` : ''}` : '';
    all.push({ date: r.date, kind: 'race', title: `${r.name}${goalTxt}`, check: km ? { type: 'race', dist: Math.round(km * 1000) } : null, details: main ? '' : 'Tune-up race: race it, but the training around it carries on.' });
    // the day before: a shake-out (or rest on a three-run week)
    const before = addDays(r.date, -1);
    drop(s => s.date === before);
    if ((profile.runsPerWeek | 0) >= 4) easyRun(before, 'Shake-out: 15–20 min easy + 4 strides');
    // a short taper: no hard running or heavy legs in the days before
    for (let d = 2; d <= taperDays; d++) {
      const day = addDays(r.date, -d);
      on(day).forEach(s => {
        if (isQuality(s) && !(d >= 3 && main && km < 21 && s.check.type === 'reps')) Object.assign(s, { title: 'Easy run 30 min + 4 × 20 s strides', check: { type: 'easy' }, details: '' });
        if (isLong(s)) Object.assign(s, { title: `Easy run ${km >= 21 ? 40 : 30} min`, check: { type: 'easy' }, details: '' });
        if (s.kind === 'strength') s.title = 'Strength · upper body only, 2 easy sets';
      });
    }
    // long run that week: the race is the long run if it's 15 km or more
    if (km >= 15 && r !== final) drop(s => isLong(s) && mondayOf(s.date) === mondayOf(r.date));
    // recovery after
    const after = addDays(r.date, 1);
    drop(s => s.date === after);
    all.push({ date: after, kind: 'rest', title: `Recovery after ${r.name}: walk, stretch, sleep` });
    for (let d = 2; d <= rec; d++) {
      const day = addDays(r.date, d);
      on(day).forEach(s => {
        if (isQuality(s) || isLong(s)) Object.assign(s, { title: `Easy run ${d <= 2 ? 25 : 35} min`, check: { type: 'easy' }, details: 'Recovery from the race: keep it truly easy.' });
        if (s.kind === 'strength') s.title = s.title.replace(/· [^·]+$/, '· 2 easy sets');
      });
    }
    // name the race in its week
    const w = weeks[Math.floor(daysBetween(start, r.date) / 7)];
    if (w && r !== final) {
      if (main) w.phase = 'Race week';
      w.focus = `${r.name} on ${DAYS[dayIndex(r.date)]}${r.time ? `, goal ${r.time}` : ''}. ${main ? 'Easy days before it and proper recovery after.' : 'A tune-up: lighter days either side, training carries on.'} ` + w.focus;
    }
  }

  // rest days, then into weeks
  for (let d = 0; d < nWeeks * 7; d++) {
    const date = addDays(start, d);
    if (!all.some(s => s.date === date)) all.push({ date, kind: 'rest', title: 'Rest: walk, stretch, sleep' });
  }
  all.forEach(s => { const w = weeks[Math.floor(daysBetween(start, s.date) / 7)]; if (w) w.sessions.push({ date: s.date, kind: s.kind, title: s.title, check: s.check || undefined, details: s.details || undefined }); });

  const raw = {
    name: races.length > 1 ? `${final.name} plan (${races.length} races)` : `${final.name} plan`,
    start,
    races: races.map(r => ({ name: r.name, date: r.date, distanceKm: r.km || null, goal: r.time || '', priority: r.priority })),
    weeks,
  };
  const r = normalisePlan(raw, { source: 'generated' });
  r.warnings = [...warnings, ...(r.warnings || [])];
  r.inputRaces = races.map(({ secs, ...x }) => x);
  return r;
}

export const allSessions = plan => plan ? plan.weeks.flatMap(w => w.sessions.map(s => ({ ...s, wk: w.n }))) : [];

// ---------- building on from a plan ----------
const runKm = s => { const c = s.check || {}; if (c.km) return +c.km; const m = /(\d+(?:\.\d+)?)\s?km/i.exec(s.title || ''); return m ? +m[1] : 0; };
const dow = date => WEEK[(new Date(date + 'T12:00').getDay() + 6) % 7];

// Future races the plan doesn't train for: no ordinary sessions in the two weeks before them.
export function unplannedRaces(plan, today) {
  const ss = allSessions(plan);
  return (plan.races || []).filter(r => r.date >= today && !ss.some(s => s.kind !== 'race' && s.date < addDaysYmd(r.date, -1) && s.date >= addDaysYmd(r.date, -14)));
}
// The last day of real training before a date
export function planEnd(plan, before) {
  const ds = allSessions(plan).filter(s => !before || s.date < addDaysYmd(before, -14)).map(s => s.date).sort();
  return ds[ds.length - 1] || null;
}
// What a plan says about the runner's week: run and gym days, long-run day and length.
// Looks at up to 8 weeks before the plan's last two (taper) weeks.
export function learnFromPlan(plan, end) {
  const ss = allSessions(plan).filter(s => s.date <= end);
  const weeks = [...new Set(ss.map(s => s.wk))].sort((a, b) => a - b);
  const use = new Set(weeks.slice(Math.max(0, weeks.length - 10), Math.max(1, weeks.length - 2)));
  const pick = ss.filter(s => use.has(s.wk)), nW = Math.max(1, use.size);
  const share = (test) => WEEK.filter(d => new Set(pick.filter(s => test(s) && dow(s.date) === d).map(s => s.wk)).size / nW >= 0.5);
  const runDays = share(s => s.kind === 'run' || s.kind === 'race');
  const gymDays = share(s => s.kind === 'strength' || s.kind === 'hybrid');
  const longs = pick.filter(s => s.check && ['long', 'prog'].includes(s.check.type));
  const count = {}; for (const s of longs) count[dow(s.date)] = (count[dow(s.date)] || 0) + 1;
  const longDay = Object.entries(count).sort((a, b) => b[1] - a[1])[0]?.[0] || 'Sun';
  const longRunKm = Math.max(0, ...longs.map(runKm));
  return { runDays: runDays.includes(longDay) ? runDays : [...runDays, longDay].sort((a, b) => WEEK.indexOf(a) - WEEK.indexOf(b)), gymDays, longDay, longRunKm };
}
function addDaysYmd(date, n) { const d = new Date(date + 'T12:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); }
