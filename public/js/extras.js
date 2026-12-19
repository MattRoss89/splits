// Race pacing, fuelling, weekly summaries and the strength log: the logic, kept apart from the screens.
import { pace, fmtTime, addDays, dayIndex } from './util.js';

// ---------- race pacing ----------
// With a course profile: every kilometre gets its own target from its climb and descent, plus the same
// controlled start and late push, scaled so the total still matches the goal time.
function coursePacing({ km, goalSec, course }) {
  const n = Math.ceil(km - 1e-9);
  const startKm = Math.min(km * 0.15, km >= 21 ? 3 : 2), endKm = km * 0.2;
  const raw = [];
  for (let k = 1; k <= n; k++) {
    const len = Math.min(1, km - (k - 1)), c = course.perKm[k - 1] || { up: 0, down: 0, ele: null };
    const at = k - 0.5, phase = at <= startKm ? 'start' : at > km - endKm ? 'push' : 'settle';
    raw.push({ k, len, up: c.up, down: c.down, ele: c.ele, phase, w: gradeFactor(c.up, c.down, len) * (phase === 'start' ? 1.02 : phase === 'push' ? 0.99 : 1) });
  }
  const unit = goalSec / raw.reduce((x, r) => x + r.w * r.len, 0);
  let t = 0;
  const rows = raw.map(r => { const p = r.w * unit; t += p * r.len; return { km: r.k > km ? +km.toFixed(2) : Math.min(r.k, +km.toFixed(2)), pace: p, time: t, phase: r.phase, up: r.up, down: r.down, ele: r.ele }; });
  // watch steps: join neighbouring kilometres within 4 s/km of each other, so the workout stays short
  const segments = [];
  for (const r of rows) {
    const len = r.km - (segments.length ? segments.reduce((x, g) => x + g.km, 0) : 0);
    const last = segments[segments.length - 1];
    if (last && Math.abs(last.pace - r.pace) <= 4 && last.km < 5) { last.pace = (last.pace * last.km + r.pace * len) / (last.km + len); last.km = +(last.km + len).toFixed(2); }
    else segments.push({ km: +len.toFixed(2), pace: r.pace, label: r.up > 15 ? 'Climb: hold the effort' : r.down > 15 ? 'Downhill: relax and let it come' : '' });
  }
  return { km, goalSec, avg: goalSec / km, rows, segments, spread: 6, hilly: true, course, fuel: fuelPlan(goalSec, km, rows) };
}

// A slightly conservative start, goal pace through the middle, and a push over the last fifth.
// Hilly courses get wider pace ranges and an "effort, not pace" rule on the climbs.
export function racePacing({ km, goalSec, hilly = false, course = null }) {
  if (!km || !goalSec) return null;
  if (course && course.perKm && course.perKm.length) return coursePacing({ km, goalSec, course });
  const avg = goalSec / km;
  const startKm = Math.min(km * 0.15, km >= 21 ? 3 : 2), endKm = km * 0.2, midKm = km - startKm - endKm;
  const p1 = avg + (hilly ? 8 : 5), p3 = avg - 3;
  const p2 = (goalSec - startKm * p1 - endKm * p3) / midKm;
  const rows = [];
  let t = 0;
  for (let k = 1; k <= Math.ceil(km - 1e-9); k++) {
    const d = Math.min(1, km - (k - 1));
    const at = k - 0.5;
    const p = at <= startKm ? p1 : at > km - endKm ? p3 : p2;
    t += p * d;
    rows.push({ km: k > km ? +km.toFixed(2) : Math.min(k, +km.toFixed(2)), pace: p, time: t, phase: at <= startKm ? 'start' : at > km - endKm ? 'push' : 'settle' });
  }
  const spread = hilly ? 10 : 4;
  const segments = [
    { km: +startKm.toFixed(1), pace: p1, label: 'Start controlled' },
    { km: +midKm.toFixed(1), pace: p2, label: 'Settle at goal pace' },
    { km: +endKm.toFixed(1), pace: p3, label: 'Push to the finish' },
  ];
  return { km, goalSec, avg, rows, segments, spread, hilly, fuel: fuelPlan(goalSec, km, rows) };
}

// Gels about every 35 minutes from 35 minutes in for anything over about 70 minutes; real food too for ultras.
export function fuelPlan(goalSec, km, rows = []) {
  const plan = [];
  if (goalSec > 70 * 60) {
    for (let m = 35; m * 60 < goalSec - 10 * 60; m += 35) {
      const r = rows.find(x => x.time >= m * 60);
      plan.push({ min: m, km: r ? r.km : null, what: km > 42.2 && m % 105 === 0 ? 'Gel or real food (banana, potato) with water' : 'Gel with water' });
    }
  }
  return {
    before: goalSec > 70 * 60 ? 'Breakfast you’ve tried before, 2–3 hours before the start: about 1–2 g of carbs per kg (toast, banana, oats if they sit well). Coffee if you normally have it.' : 'A light breakfast you know, 2 hours before. Nothing new on race day.',
    during: plan,
    drink: goalSec > 50 * 60 ? 'Sip at every water table; in Cape Town summer heat, a little more than feels necessary.' : 'Water at the table if it’s hot.',
  };
}

// The race as a watch workout: three steps with pace ranges.
export function raceWorkout(p) {
  const r = (x) => `${pace(x - p.spread)}/km-${pace(x + p.spread)}/km Pace`;
  return p.segments.map(g => `- ${g.km}km ${r(g.pace)} intensity=active`).join('\n') + (p.hilly ? '\n\nOn climbs hold the effort, not the pace.' : '');
}

// ---------- fuelling log ----------
// fuel: { [sessionId]: { date, title, before, during, gels, gut: 'good'|'ok'|'bad', note } }
export const needsFuel = s => s && s.check && (s.check.type === 'long' || s.check.type === 'prog' || s.check.type === 'race' || (s.check.type === 'tempo' && s.check.min >= 40));
export function fuelLessons(fuel) {
  const list = Object.values(fuel || {}).filter(f => f && f.gut).sort((a, b) => a.date < b.date ? 1 : -1);
  return { good: list.filter(f => f.gut === 'good').slice(0, 3), bad: list.filter(f => f.gut === 'bad').slice(0, 3), all: list };
}

// ---------- weekly summary ----------
export function weekSummary({ ss, results, acts, ticks, weekStart, capFor }) {
  const end = addDays(weekStart, 6);
  const inWeek = ss.filter(s => s.date >= weekStart && s.date <= end && s.kind !== 'rest' && !(s.off && results[s.id].status === 'none'));
  const done = inWeek.filter(s => results[s.id].status !== 'none' || ticks[s.id]);
  const key = inWeek.filter(s => s.check && (s.check.pace || s.check.type === 'reps') && ['hit', 'close', 'miss'].includes(results[s.id].status));
  const easy = inWeek.filter(s => s.check && (s.check.type === 'easy' || s.check.type === 'long') && ['hit', 'close', 'miss'].includes(results[s.id].status));
  const runs = (acts || []).filter(a => /Run/i.test(a.type) && a.date >= weekStart && a.date <= end);
  const km = runs.reduce((x, a) => x + (a.distanceKm || 0), 0);
  const longest = runs.reduce((x, a) => Math.max(x, a.distanceKm || 0), 0);
  const off = ss.filter(s => s.date >= weekStart && s.date <= end && s.off).length;
  return {
    weekStart, end, planned: inWeek.length, done: done.length, km: Math.round(km * 10) / 10, longest: Math.round(longest * 10) / 10,
    keyHit: key.filter(s => results[s.id].status === 'hit').length, keyN: key.length,
    easyOk: easy.filter(s => results[s.id].status === 'hit').length, easyN: easy.length,
    missed: inWeek.filter(s => s.date < addDays(end, 1) && results[s.id].status === 'none' && !ticks[s.id] && s.kind !== 'race'),
    off,
  };
}

// ---------- strength log ----------
export const STRENGTH_LIB = {
  A: ['Goblet squat', 'Push-up', 'Bulgarian split squat', 'One-arm press', 'Hollow hold'],
  B: ['Kettlebell swing', 'Pull-up', 'One-arm row', 'Single-leg RDL', 'Suitcase carry'],
  'Upper A': ['Pull-up', 'Feet-raised push-up', 'One-arm row', 'Halo', 'Kettlebell curl', 'Hanging knee raise'],
  'Upper B': ['Chin-up', 'Pike push-up', 'One-arm press', 'Diamond push-up', 'Kettlebell high pull', 'Kettlebell curl'],
};
// Which exercises a strength session has: listed in its title ("Strength A · goblet squat, push-up · 3 sets"), or from the A/B library.
export function strengthTemplate(title) {
  const t = String(title || '');
  const listed = t.split('·').map(x => x.trim()).find(x => x.includes(',') && !/\b(sets?|reps?|only|heavy|moderate|easy|light|each|min)\b/i.test(x));
  if (listed) return { key: (t.match(/Strength\s+([AB])/i) || [])[1] || 'custom', exercises: listed.split(',').map(x => x.trim()).filter(Boolean).map(x => x[0].toUpperCase() + x.slice(1)) };
  const up = t.match(/Upper\s+([AB])/i); if (up) return { key: 'Upper ' + up[1].toUpperCase(), exercises: STRENGTH_LIB['Upper ' + up[1].toUpperCase()] };
  if (/A\s*\+\s*B/i.test(t)) return { key: 'A+B', exercises: [...STRENGTH_LIB.A, ...STRENGTH_LIB.B] };
  const ab = t.match(/Strength\s+([AB])\b/i); if (ab) return { key: ab[1].toUpperCase(), exercises: STRENGTH_LIB[ab[1].toUpperCase()] };
  return { key: 'custom', exercises: [] };
}
// lifts: { [sessionId]: { date, key, items: [{ ex, sets: [{ reps, kg }] }] } }
export function lastLift(lifts, key, beforeDate) {
  return Object.values(lifts || {}).filter(l => l && l.key === key && l.date < beforeDate).sort((a, b) => a.date < b.date ? 1 : -1)[0] || null;
}
// Per exercise: the latest session and the heaviest set, with an estimated one-rep max (Epley) to compare across rep ranges.
export function liftProgress(lifts) {
  const by = {};
  for (const l of Object.values(lifts || {})) for (const it of (l.items || [])) for (const st of (it.sets || [])) {
    if (!st.reps) continue;
    const e = by[it.ex] = by[it.ex] || { ex: it.ex, sessions: {} };
    const s = e.sessions[l.date] = e.sessions[l.date] || { date: l.date, sets: [] };
    s.sets.push(st);
  }
  return Object.values(by).map(e => {
    const sessions = Object.values(e.sessions).sort((a, b) => a.date < b.date ? -1 : 1);
    const score = s => Math.max(...s.sets.map(x => (+x.kg || 0) * (1 + (+x.reps) / 30) || +x.reps));
    const first = sessions[0], last = sessions[sessions.length - 1];
    const top = last.sets.reduce((a, b) => ((+b.kg || 0) > (+a.kg || 0) || ((+b.kg || 0) === (+a.kg || 0) && +b.reps > +a.reps) ? b : a));
    return { ex: e.ex, count: sessions.length, last: last.date, lastSets: last.sets, top, change: sessions.length > 1 ? Math.round((score(last) / score(first) - 1) * 100) : null };
  }).sort((a, b) => a.last < b.last ? 1 : -1);
}
export const setsText = sets => {
  const g = {};
  for (const s of sets) { const k = `${s.reps}${s.kg ? ' @ ' + s.kg + ' kg' : ''}`; g[k] = (g[k] || 0) + 1; }
  return Object.entries(g).map(([k, n]) => `${n} × ${k}`).join(', ');
};

// ---------- course profiles (GPX) ----------
const R = 6371000, rad = d => d * Math.PI / 180;
const hav = (a, b) => { const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon); const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); };

export function parseGPX(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const pts = [...doc.querySelectorAll('trkpt, rtept')].map(p => ({ lat: +p.getAttribute('lat'), lon: +p.getAttribute('lon'), ele: p.querySelector('ele') ? +p.querySelector('ele').textContent : null })).filter(p => isFinite(p.lat) && isFinite(p.lon));
  return pts;
}

// Fill in missing heights from Open-Meteo's free elevation service (100 points per request).
export async function fillElevation(pts) {
  if (pts.every(p => p.ele != null)) return pts;
  const step = Math.max(1, Math.floor(pts.length / 400)); // sample at most ~400 points
  const idx = pts.map((_, i) => i).filter(i => i % step === 0 || i === pts.length - 1);
  for (let i = 0; i < idx.length; i += 100) {
    const batch = idx.slice(i, i + 100);
    const url = `https://api.open-meteo.com/v1/elevation?latitude=${batch.map(j => pts[j].lat.toFixed(5)).join(',')}&longitude=${batch.map(j => pts[j].lon.toFixed(5)).join(',')}`;
    const r = await fetch(url); if (!r.ok) throw new Error('The elevation service didn’t answer.');
    const j = await r.json(); batch.forEach((k, n) => { pts[k].ele = j.elevation[n]; });
  }
  // fill the gaps between sampled points
  let lastK = 0;
  for (let k = 1; k < pts.length; k++) if (pts[k].ele == null) { let n = k; while (n < pts.length && pts[n].ele == null) n++; const a = pts[lastK].ele, b = pts[Math.min(n, pts.length - 1)].ele; for (let m = k; m < n; m++) pts[m].ele = a + (b - a) * (m - lastK) / (n - lastK); k = n; lastK = n; } else lastK = k;
  return pts;
}

// Climb and descent for each kilometre, stretched to the race distance if the file is a bit longer or shorter.
export function courseProfile(pts, raceKm) {
  if (pts.length < 2) return null;
  let d = 0; const prof = [{ d: 0, e: pts[0].ele }];
  for (let i = 1; i < pts.length; i++) { d += hav(pts[i - 1], pts[i]); prof.push({ d, e: pts[i].ele }); }
  const fileKm = d / 1000, km = raceKm || fileKm, scale = km / fileKm;
  // smooth heights over ~100 m so GPS noise doesn't count as climbing
  const sm = prof.map((p, i) => { let s = 0, n = 0; for (let j = i; j >= 0 && p.d - prof[j].d < 50; j--) { s += prof[j].e; n++; } for (let j = i + 1; j < prof.length && prof[j].d - p.d < 50; j++) { s += prof[j].e; n++; } return { d: p.d * scale / 1000, e: s / n }; });
  const out = [];
  for (let k = 0; k < Math.ceil(km - 1e-9); k++) {
    let up = 0, down = 0;
    for (let i = 1; i < sm.length; i++) {
      if (sm[i].d <= k || sm[i - 1].d >= k + 1) continue;
      const diff = sm[i].e - sm[i - 1].e; if (diff > 0) up += diff; else down -= diff;
    }
    const at = sm.find(p => p.d >= k + 1) || sm[sm.length - 1];
    out.push({ km: k + 1, up: Math.round(up), down: Math.round(down), ele: Math.round(at.e) });
  }
  return { km: +km.toFixed(2), fileKm: +fileKm.toFixed(2), up: out.reduce((x, r) => x + r.up, 0), down: out.reduce((x, r) => x + r.down, 0), perKm: out };
}

// How much a kilometre's climbing and descending changes its time, as a factor on flat pace.
// About 3.3% slower per 1% of climb; descents help about half as much, and nothing beyond 8%.
export const gradeFactor = (up, down, lenKm = 1) => 1 + 0.033 * (up / (lenKm * 10)) - 0.018 * Math.min(down / (lenKm * 10), 8);

// ---------- why this session ----------
// Plain-language reasons for a session: what it trains, why now in the plan, and how to get it right.
// ctx: { race: next main race {name, date, distanceKm, hilly}, daysToRace, goalPace (s/km), cap, longCap, targetPace (s/km) }
export function whyFor(s, ctx = {}) {
  if (!s) return null;
  const c = s.check || {}, t = (s.title || '').toLowerCase(), out = { what: '', now: '', tip: '' };
  const race = ctx.race, d = ctx.daysToRace, rn = race ? race.name : 'your race';
  const hilly = /hill/.test(t);
  const repDist = c.dist || (c.sec && ctx.targetPace ? c.sec / ctx.targetPace * 1000 : 0);
  if (s.kind === 'rest') {
    out.what = 'Fitness is built while you recover, not while you train. Rest lets muscles, tendons and your immune system catch up with the work.';
    out.tip = 'Sleep, eat well, and keep any movement gentle: a walk or mobility is fine.';
  } else if (s.kind === 'strength') {
    out.what = 'Strength work makes your legs and trunk more resilient, so you can handle more running without injury, and helps you hold form when tired.' + (/hyrox|sled|wall ball|lunge/.test(t) ? ' It also builds the muscular endurance Hyrox stations need.' : '');
    out.tip = 'Keep two reps in the tank on every set. Sore legs shouldn’t spoil your next key run.';
  } else if (c.type === 'easy') {
    out.what = 'Easy running builds your aerobic engine: more capillaries, more mitochondria, a stronger heart. It’s most of your training, and it’s what lets you absorb the hard days.';
    out.tip = `Keep your heart rate under ${ctx.cap || 'the cap'} bpm, even if that means walking up hills. Too fast turns it into junk miles that tire you without making you fitter.`;
  } else if (c.type === 'long') {
    out.what = 'The long run builds endurance: it teaches your body to burn fat, store more fuel, and keep your legs going when you’re tired.' + (hilly ? ' The hills add strength for a hilly course.' : '');
    out.tip = `Stay under ${ctx.longCap || ctx.cap || 'the cap'} bpm. Practise race-day fuelling if it’s over 90 minutes.`;
  } else if (c.type === 'prog') {
    out.what = 'A long run with a faster section teaches you to run goal pace on tired legs, which is exactly what the second half of a race asks of you.';
    out.tip = 'Keep the easy part truly easy, so you arrive at the fast part ready to hold it. Take a gel before it starts.';
  } else if (c.type === 'reps' && !c.pace) {
    out.what = hilly ? 'Hill reps build power and strength in your calves, glutes and hips with less impact than flat sprints. They’re strength training that looks like running.' : 'Reps by effort build your speed and running economy without chasing a number on the watch.';
    out.tip = 'Run hard but controlled, about 8 out of 10. Drive your arms, stay tall, and jog back down easy.';
  } else if (c.type === 'reps') {
    if (repDist && repDist <= 500) { out.what = 'Short fast reps improve speed and running economy: your legs learn to turn over quickly and waste less energy at every pace.'; }
    else if (repDist && repDist >= 1500) { out.what = 'Long reps sit between threshold and VO2 max. They build the ability to hold a hard pace for a long time, which matters most for 10 km to half marathon.'; }
    else { out.what = 'Reps of 2 to 5 minutes work your VO2 max, the top end of your aerobic engine. Raising it lifts every pace below it, race pace included.'; }
    out.tip = 'Hit the pace from the first rep, not faster. The last rep should feel like you could do one more.';
  } else if (c.type === 'tempo') {
    out.what = 'Tempo running raises your lactate threshold: the fastest pace you can hold before fatigue builds quickly. A higher threshold means a faster half marathon and a more comfortable 30 km.';
    out.tip = 'Comfortably hard: you can speak in short sentences. If you can’t, you’re running too fast.';
  } else if (c.type === 'tt') {
    out.what = 'A time trial is a fitness check. Splits uses your result to update your fitness estimate and predicted race times, and offers to move your interval and tempo paces to match.';
    out.tip = 'The target pace is what your current fitness predicts. Warm up properly, start right on it, and race the last third. Beating it means you’re fitter than Splits thought.';
  } else if (c.type === 'race') {
    out.what = race && race.date === s.date ? `This is ${rn}: everything has been building to today.` : 'A tune-up race gives you race practice (pacing, fuelling, nerves) and a fitness check before your main race.';
    out.tip = 'Start a little slower than goal pace, settle, then race the last fifth. Follow your fuelling plan.';
  } else {
    return null;
  }
  // why now
  if (race && d != null && d >= 0) {
    if (d <= 3) out.now = `${rn} is ${d === 0 ? 'today' : d === 1 ? 'tomorrow' : 'in ' + d + ' days'}. Everything now is about arriving fresh.`;
    else if (d <= 14) out.now = `Taper: ${d} days to ${rn}. Sessions keep some speed in your legs while the volume drops, so you start rested.`;
    else if (d <= 56) out.now = `Race-specific phase, ${Math.round(d / 7)} weeks to ${rn}. Sessions get closer to what the race asks${race.hilly ? ', including hills' : ''}.`;
    else out.now = `Building phase, ${Math.round(d / 7)} weeks to ${rn}. This is where the base for race-specific work is laid.`;
  }
  if (s.eased) out.now = (out.now ? out.now + ' ' : '') + 'Eased today: about a third less work and a little slower, because recovery looked low.';
  if (s.swapped) out.now = (out.now ? out.now + ' ' : '') + 'Swapped to easy today so you recover for the next key session.';
  return out;
}
