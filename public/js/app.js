import { DAYS, ymd, addDays, dayIndex, mondayOf, daysBetween, todayYmd, fmtDay, pace, parsePace, parseTime, fmtTime, esc, easyCapFrom, maxFromAge, debounce } from './util.js';
import { normalisePlan, readPlanFile, generatePlan, exportPlan, allSessions, DISTANCES, inferCheck, normLeg, WEEK, learnFromPlan, unplannedRaces, planEnd, isRestTitle } from './plan.js';
import { runChecks, needsLaps, readiness, sessionText, workoutFor, actLabel } from './checks.js';
import { client, loadKeys, saveKeys, daysAgo } from './intervals.js';
import { initFirebase, signIn, signOut, onUser } from './firebase.js';
import { createStore } from './store.js';
import { loadCycle, saveCycle, phaseOn, capAllowance, phaseNote, nextPeriodIn, PHASE_LABEL } from './cycle.js';

import { VERSION, BUILD } from './version.js';
import { CHANGES } from './changelog.js';
import { vdotFrom, predict, bestSegment, fitnessEstimate, paceFactor, followsFitness, isCandidate, EFFORT_DISTANCES } from './fitness.js';
import { gradeFactor, whyFor, racePacing, raceWorkout, needsFuel, fuelLessons, weekSummary, strengthTemplate, lastLift, liftProgress, setsText, parseGPX, fillElevation, courseProfile } from './extras.js';
const $ = s => document.querySelector(s);
const root = $('#app');

const S = {
  fb: null, user: null, local: false, store: null, keys: null, ic: null,
  acts: [], laps: {}, wellness: [], sync: { busy: false, err: null, at: null },
  view: (location.hash.replace('#/', '') || 'today'), ob: null, openWeeks: new Set(), toast: null,
};

// ---------- updates ----------
// A new deploy installs a new service worker; when it takes over, offer a reload so the new code runs.
function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  let had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had) showUpdateBar(); had = true; });
  navigator.serviceWorker.register('./sw.js').then(reg => {
    const check = () => reg.update().catch(() => {});
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
    setInterval(check, 30 * 60e3);
  }).catch(() => {});
}
function showUpdateBar() {
  if (document.querySelector('.updatebar')) return;
  const el = document.createElement('div');
  el.className = 'updatebar'; el.setAttribute('role', 'status');
  el.innerHTML = '<span>A new version of Splits is ready.</span><button class="btn small primary" data-act="reload">Reload</button>';
  document.body.appendChild(el);
}

// ---------- boot ----------
async function boot() {
  registerSW();
  S.fb = await initFirebase();
  if (localStorage.getItem('splits.mode') === 'local') return startUser({ uid: 'local', displayName: '', email: '' }, true);
  if (!S.fb) return renderSignIn();
  onUser(u => { if (u) startUser(u); else { S.user = null; S.store && S.store.stop(); renderSignIn(); } });
}

async function startUser(u, local = false) {
  S.local = local;
  S.user = { uid: u.uid, name: u.displayName || '', email: u.email || '', photo: u.photoURL || '' };
  // a synced copy can arrive from another device (or the server) still on an older plan version: upgrade it too
  S.store = createStore(u.uid, { local, onRemoteChange: () => { migrate(); render(); } });
  renderLoading('Loading your plan…');
  await S.store.load();
  S.keys = loadKeys(u.uid);
  S.cycle = loadCycle(u.uid);
  S.ic = client(S.keys);
  try { const c = JSON.parse(localStorage.getItem('splits.data.' + u.uid) || 'null'); if (c) { S.acts = c.acts || []; S.wellness = c.wellness || []; S.sync.at = c.at || null; } } catch (e) {}
  migrate();
  const d = S.store.data;
  if (!d.profile || !d.plan) startOnboarding(d.profile ? 'plan' : 'about');
  else { render(); refresh(); }
}

// Bring older saved plans up to date when the app opens. Bump PLAN_VERSION with each upgrade below.
const PLAN_VERSION = 3;
function migrate() {
  const plan = D().plan;
  if (!plan || (plan.version || 1) >= PLAN_VERSION) return;
  const p = JSON.parse(JSON.stringify(plan));
  let added = 0;
  // v2: every run has a check; work out any missing ones from the description
  for (const w of p.weeks) for (const x of w.sessions) if (x.kind === 'run' && !x.check) { const c = inferCheck(x.title); if (c) { x.check = c; added++; } }
  // v3: sessions that say rest are rest days (uploaded plans could mark "Rest" as a run)
  let rested = 0;
  for (const w of p.weeks) for (const x of w.sessions) if (x.kind !== 'rest' && x.kind !== 'race' && isRestTitle(x.title)) { x.kind = 'rest'; x.check = null; rested++; }
  p.version = PLAN_VERSION;
  S.store.save({ plan: p });
  if (added) setTimeout(() => toast(`Plan updated: ${added} run${added > 1 ? 's' : ''} now ${added > 1 ? 'have' : 'has'} a check.`), 800);
  if (rested) setTimeout(() => toast(`Plan updated: ${rested} rest day${rested > 1 ? 's are' : ' is'} now marked as rest.`), 900);
}

window.addEventListener('hashchange', () => { S.view = location.hash.replace('#/', '') || 'today'; S.planScrolled = false; window.scrollTo(0, 0); if (!S.ob) render(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.ic && !S.ob) refresh(); });

// ---------- derived data ----------
const D = () => S.store.data;
const cap = () => (D().profile && D().profile.easyCap) || (D().plan && D().plan.easyCap) || 150;
const maxHR = () => { const p = D().profile || {}; return p.maxHR || maxFromAge(p.age, p.sex) || null; };
// cycle details: on this device unless the athlete chose to sync them
const cycle = () => { const p = D().profile || {}; return p.sex !== 'female' ? null : (p.cycleSync && p.cycle) || S.cycle || null; };
function saveCycleData(c) {
  const p = { ...D().profile };
  if (c && c.sync) { p.cycle = c; p.cycleSync = true; saveCycle(S.user.uid, null); }
  else { delete p.cycle; p.cycleSync = false; saveCycle(S.user.uid, c); }
  S.cycle = c && !c.sync ? c : null;
  S.store.save({ profile: p });
}
const wDay = date => S.wellness.find(w => w.date === date) || null;
const phase = date => phaseOn(date, cycle(), wDay(date));
// long runs may have their own, higher cap (they drift up over time); everything else uses the easy cap
const longCap = () => (D().profile && D().profile.longCap) || (D().plan && D().plan.longCap) || null;
const capFor = (date, type) => (type === 'long' && longCap() ? longCap() : cap()) + capAllowance(phase(date));
const checkinFor = date => {
  const c = { ...(D().prog.checkins[date] || {}) }, cy = cycle();
  if (cy && cy.log && cy.log[date]) c.symptoms = cy.log[date];
  return Object.keys(c).length ? c : null;
};
const readinessFor = date => readiness(S.wellness, date, { checkin: checkinFor(date), phase: phase(date) });
const isHard = s => s && s.check && (s.check.pace || s.check.type === 'tt');
function sessions() {
  const { plan, prog } = D();
  const off = offMap(), skipped = new Set((prog.timeoff || []).flatMap(t => t.skips || []));
  return allSessions(plan).map(s => {
    const x = { ...s, date0: s.date, date: prog.moves[s.id] || s.date };
    // time off: sessions on those days are skipped; an easy run replaced by a catch-up session is skipped too
    if (s.kind !== 'rest' && s.kind !== 'race') { if (off[x.date]) x.off = off[x.date]; else if (skipped.has(s.id)) x.off = 'replaced'; }
    // a long run eased after time off is shortened by about 30%
    if ((prog.eases || {})[s.id] && s.check && s.check.type === 'long') {
      const km = +((s.title.match(/(\d+(?:\.\d+)?)\s*km/) || [])[1] || 0);
      if (km) Object.assign(x, { title: `Long run ${Math.round(km * 0.7)} km easy (shortened from ${km} km)`, eased: true });
    }
    // swapped to an easy run on a low-readiness day
    // eased on a low-readiness day: about a third less work, 5 s/km slower (the pace is adjusted in runChecks)
    if ((prog.eases || {})[s.id] && !prog.swaps[s.id] && s.check && (s.check.type === 'reps' || s.check.type === 'tempo' || s.check.type === 'prog')) {
      const c = { ...s.check };
      let title;
      if (c.type === 'prog') {
        c.km = Math.round(c.km * 0.8); c.fast = Math.max(1, Math.round(c.fast * 2 / 3)); c.after = Math.min(c.after || 0, 2);
        title = `Long run ${c.km} km, ${c.fast} km of it at {p}, the rest easy (eased from ${s.check.km} km)`;
      } else if (c.type === 'reps') {
        c.n = Math.max(2, Math.round(c.n * 2 / 3));
        title = `${c.n} × ${(c.sec ? (c.sec % 60 ? c.sec + ' s' : c.sec / 60 + ' min') : c.dist >= 1000 ? c.dist / 1000 + ' km' : c.dist + ' m')}${c.pace ? ' at {p}' : ' by effort'}, ${c.rest || 'jog between'} (eased from ${s.check.n})`;
      } else {
        c.min = Math.max(10, Math.round(c.min * 2 / 3));
        c.blocks = c.min >= 30 ? Math.min(c.blocks || 1, 2) : 1;
        title = c.blocks > 1 ? `${c.blocks} × ${Math.round(c.min / c.blocks)} min at {p}, 3 min jog between (eased from ${s.check.min} min)` : `Tempo ${c.min} min at {p} (eased from ${s.check.min} min)`;
      }
      Object.assign(x, { title, check: c, eased: true });
    }
    if (prog.swaps[s.id]) Object.assign(x, { title: 'Easy run 30 min (swapped from: ' + s.title.replace('{p}', s.check && s.check.pace ? pace(s.check.pace) + ' /km' : '') + ')', check: { type: 'easy' }, details: '', swapped: true });
    return x;
  });
}
// days off: { 'YYYY-MM-DD': 'sick' | 'injured' | 'away' }
function offMap() { const m = {}; for (const t of (D().prog.timeoff || [])) for (const d of t.days) m[d] = t.reason; return m; }
const OFF_LABEL = { sick: 'sick', injured: 'injured', away: 'away', replaced: 'replaced by a catch-up session' };
function computed() {
  const ss = sessions();
  const f = D().prog.fitness;
  const c = runChecks(ss, { acts: S.acts, laps: S.laps, cap: cap(), capFor, timeTarget, paceAdj: f && f.factor && f.factor !== 1 ? { factor: f.factor, from: f.from, follows: followsFitness } : null });
  return { ss, ...c };
}

// ---------- intervals.icu sync ----------
async function refresh() {
  if (!S.ic || S.sync.busy) return;
  S.sync.busy = true; S.sync.err = null; render();
  try {
    const plan = D().plan, today = todayYmd();
    const oldest = [plan && plan.start, daysAgo(112)].filter(Boolean).sort()[0]; // 16 weeks, for the fitness estimate
    const [acts, wellness] = await Promise.all([S.ic.activities(oldest, today), S.ic.wellness(daysAgo(28), today).catch(() => [])]);
    S.acts = acts; S.wellness = wellness; S.sync.at = Date.now();
    try { localStorage.setItem('splits.data.' + S.user.uid, JSON.stringify({ acts, wellness, at: S.sync.at })); } catch (e) {}
    render();
    // laps for key sessions, one at a time
    const { ss, actsFor } = computed();
    const ids = [...new Set(ss.filter(s => s.date <= today && needsLaps(s)).flatMap(s => actsFor(s).map(a => a.id)))].filter(id => !S.laps[id]);
    for (const id of ids) {
      try { S.laps[id] = await S.ic.laps(id); render(); } catch (e) { if (e.status === 429) break; }
    }
    await updateFitness();
  } catch (e) { S.sync.err = e.message; }
  S.sync.busy = false; render();
}
// ---------- current fitness ----------
// Looks inside races, time trials, parkruns and quick runs from the last 16 weeks for the best efforts.
async function updateFitness() {
  const runs = S.acts.filter(a => /Run/i.test(a.type) && a.distanceKm >= 3);
  if (!runs.length) { S.fitness = null; return; }
  const quickest = Math.min(...runs.map(a => a.paceSecPerKm || 999));
  const { ss, actsFor } = computed();
  const raceIds = new Set(ss.filter(s => s.check && ['tt', 'race'].includes(s.check.type)).flatMap(s => actsFor(s).map(a => a.id)));
  const cands = runs.filter(a => raceIds.has(a.id) || isCandidate(a, quickest)).sort((a, b) => (a.paceSecPerKm || 999) - (b.paceSecPerKm || 999)).slice(0, 15);
  const efforts = [];
  for (const a of cands) if (a.durationSec) efforts.push({ date: a.date, m: a.distanceKm * 1000, sec: a.durationSec, label: `${a.name || 'Run'}: ${a.distanceKm} km in ${fmtTime(a.durationSec)}`, actId: a.id });
  for (const a of cands) {
    try {
      const e = await S.ic.efforts(a.id, EFFORT_DISTANCES, bestSegment);
      for (const [m, sec] of Object.entries(e)) if (+m < a.distanceKm * 1000 - 200) efforts.push({ date: a.date, m: +m, sec, label: `best ${+m >= 21000 ? 'half marathon' : +m / 1000 + ' km'} inside ${a.name || 'a run'}: ${fmtTime(sec)}`, actId: a.id });
    } catch (e) { if (e.status === 429) break; }
  }
  const ignore = new Set(((D().prog.fitness || {}).ignore) || []);
  S.fitness = fitnessEstimate(efforts.filter(e => !ignore.has(e.actId)), todayYmd());
  render();
}
// Target time for a time trial (from the fitness your paces are based on) or a race (its goal)
function timeTarget(s) {
  const c = s.check || {};
  if (c.type === 'race') {
    const r = (D().plan.races || []).find(x => x.sid === s.id || x.date === s.date);
    const sec = r && parseTime(r.goal);
    return r && r.distanceKm && sec ? { m: r.distanceKm * 1000, sec, from: `Your goal for ${r.name}.` } : null;
  }
  const v = baseVdot(), m = +c.dist || 5000;
  return v ? { m, sec: predict(v, m), from: `What your fitness score of ${v.toFixed(1)} predicts for ${m >= 1000 ? m / 1000 + ' km' : m + ' m'}.` } : null;
}
// The fitness the current training paces are based on
function baseVdot() {
  const f = D().prog.fitness, b = D().profile && D().profile.best;
  if (f && f.vdot) return f.vdot;
  return b && b.km && b.time ? vdotFrom(b.km * 1000, b.time) : null;
}
const fmtVdot = v => v ? v.toFixed(1) : '–';
function fitnessPrompt() {
  const est = S.fitness, base = baseVdot(), f = D().prog.fitness || {};
  if (!est || !base || !D().plan) return '';
  if (est.effort.actId && (est.effort.actId === f.dismissed || est.effort.actId === f.actId)) return '';
  const ratio = paceFactor(base, est.vdot);
  if (Math.abs(1 - ratio) < 0.01) return '';
  const today = todayYmd(), { ss, targets } = computed();
  const next = ss.filter(s => s.date >= today && followsFitness(s)).sort((a, b) => a.date < b.date ? -1 : 1)[0];
  const tp = next && targets[next.id] ? targets[next.id].pace : null;
  const sPerKm = tp ? Math.round(Math.abs(tp - tp * ratio)) : Math.round(Math.abs(1 - ratio) * 250);
  const better = ratio < 1;
  return `<section class="card fitcard"><h3>${better ? 'You’re fitter' : 'Fitness has dipped'}</h3>
    <p>Your ${esc(est.effort.label)} (${fmtDay(est.effort.date, { day: 'numeric', month: 'short' })}) puts your fitness at <b>${fmtVdot(est.vdot)}</b>, ${better ? 'up' : 'down'} from ${fmtVdot(base)}.</p>
    <p class="muted">Update your training paces? Intervals and tempo runs from today get about ${sPerKm} s/km ${better ? 'faster' : 'slower'}${next && tp ? `, e.g. ${fmtDay(next.date, { weekday: 'short', day: 'numeric', month: 'short' })}: ${pace(tp)} → ${pace(Math.round(tp * ratio))} /km` : ''}. Race-pace sessions and easy runs stay as they are.</p>
    <div class="actions left"><button class="btn small primary" data-act="fit-apply">Update paces</button><button class="btn small" data-act="fit-dismiss">Not now</button></div></section>`;
}
function applyFitness() {
  const est = S.fitness, base = baseVdot(); if (!est || !base) return;
  const f = D().prog.fitness || {};
  const factor = Math.min(1.15, Math.max(0.85, (f.factor || 1) * paceFactor(base, est.vdot)));
  S.store.save({ prog: { ...D().prog, fitness: { vdot: est.vdot, factor: +factor.toFixed(4), from: todayYmd(), actId: est.effort.actId || null, label: est.effort.label, date: est.effort.date, ignore: f.ignore || [] } } });
  render(); syncWatchSoon(); toast('Paces updated. Your watch workouts follow.');
}
function fitnessCard() {
  const est = S.fitness, base = baseVdot(), f = D().prog.fitness;
  if (!est && !base) return '';
  const v = est ? est.vdot : base;
  const races = (D().plan && D().plan.races || []).filter(r => r.date >= todayYmd() && r.distanceKm);
  const dists = [[5, '5 km'], [10, '10 km'], [21.0975, 'Half marathon'], [30, '30 km'], [42.195, 'Marathon']];
  return `<section class="card"><h3>Current fitness</h3>
    <div class="bigstats"><div><b>${fmtVdot(v)}</b><span>fitness score</span></div><div><b>${fmtTime(predict(v, 5000))}</b><span>5 km</span></div><div><b>${fmtTime(predict(v, 10000))}</b><span>10 km</span></div><div><b>${fmtTime(predict(v, 21097))}</b><span>half</span></div></div>
    <p class="muted">${est ? `From your ${esc(est.effort.label)}, ${fmtDay(est.effort.date, { day: 'numeric', month: 'short' })}.` : (f && f.vdot && f.label ? `From your ${esc(f.label)}, the result your paces were last updated from.` : 'From the race time in your profile. Sync to update it from your runs.')} The score is a VDOT-style estimate: results older than six weeks count for a little less.</p>
    ${races.length ? `<div class="preds">${races.map(r => {
      if (r.distanceKm > 42.3) return `<div class="pred"><div class="top"><span>${esc(r.name)}</span><b>–</b></div><small>Ultra: too far to predict reliably from shorter races.</small></div>`;
      let pt = predict(v, r.distanceKm * 1000), how = '';
      // a course file slows the prediction by its hills; the hilly box alone just says so
      if (r.course && r.course.perKm && r.course.perKm.length) { const n = r.course.perKm.length; pt = Math.round(pt * r.course.perKm.reduce((x, k, i) => x + gradeFactor(k.up, k.down, Math.min(1, r.distanceKm - i)) * Math.min(1, r.distanceKm - i), 0) / r.distanceKm); how = '. Allows for the hills'; }
      else if (r.hilly) how = '. Flat-course estimate: hills will add time';
      if (r.distanceKm > 25) how += '. Assumes your long runs match';
      const g = parseTime(r.goal), diff = g ? pt - g : null;
      return `<div class="pred"><div class="top"><span>${esc(r.name)}</span><b>${fmtTime(pt)}</b></div><small>${g ? `Goal ${esc(r.goal)}: ${Math.abs(diff) < 60 ? 'on track' : diff > 0 ? fmtTime(diff) + ' to find' : fmtTime(-diff) + ' ahead'}` : 'Predicted'}${how}.</small></div>`; }).join('')}</div>` : ''}
    ${f && f.factor && f.factor !== 1 ? `<p class="note">Interval and tempo paces are ${Math.abs(Math.round((1 - f.factor) * 1000) / 10)}% ${f.factor < 1 ? 'faster' : 'slower'} than the plan since ${fmtDay(f.from, { day: 'numeric', month: 'short' })}. <button class="btn link small" data-act="fit-reset">Back to the plan’s paces</button></p>` : ''}
    ${est && est.all.length > 1 ? `<details class="help"><summary>Best recent efforts</summary><ul>${est.all.map(e => `<li>${fmtDay(e.date, { day: 'numeric', month: 'short' })}: ${esc(e.label)} → ${e.vdot} <button class="btn link small" data-act="fit-ignore" data-id="${esc(e.actId)}">Leave out</button></li>`).join('')}</ul><p class="note">Leave out a run that doesn’t reflect your fitness, like a race in the heat or while ill.</p></details>` : ''}
    ${(D().prog.fitness || {}).ignore && D().prog.fitness.ignore.length ? `<p class="note">${D().prog.fitness.ignore.length} run${D().prog.fitness.ignore.length > 1 ? 's' : ''} left out. <button class="btn link small" data-act="fit-unignore">Put back</button></p>` : ''}
  </section>`;
}

// laps cached on this device load instantly
function warmLaps() {
  for (const a of S.acts) if (!S.laps[a.id]) { try { const c = localStorage.getItem('splits.laps.' + a.id); if (c) S.laps[a.id] = JSON.parse(c); } catch (e) {} }
}

// ---------- rendering helpers ----------
function toast(msg) { S.toast = msg; render(); clearTimeout(toast.t); toast.t = setTimeout(() => { S.toast = null; render(); }, 3200); }
const statusWord = { hit: '✓ On target.', close: '≈ Close.', miss: '✗ Off target.', done: 'Done.' };
const kindWord = s => !s ? 'Rest' : s.kind === 'strength' ? 'Strength' : s.kind === 'rest' ? 'Rest' : s.kind === 'race' ? 'Race day' : s.kind === 'hybrid' ? 'Hybrid'
  : s.check && s.check.type === 'reps' ? (/hill/i.test(s.title) ? 'Hills' : 'Intervals') : s.check && s.check.type === 'prog' ? 'Long run' : s.check && s.check.type === 'tempo' ? 'Tempo' : s.check && s.check.type === 'tt' ? 'Time trial' : s.check && s.check.type === 'long' ? 'Long run' : s.check && s.check.type === 'easy' ? 'Easy' : 'Run';
const weekOf = date => { const p = D().plan; return p ? Math.floor(daysBetween(p.start, date) / 7) + 1 : 0; };

function shell(body) {
  const tabs = [['today', 'Today'], ['plan', 'Plan'], ['progress', 'Progress'], ['settings', 'Settings']];
  const sync = !S.ic ? '' : S.sync.busy ? 'Syncing…' : S.sync.err ? esc(S.sync.err) : S.sync.at ? 'Synced ' + new Date(S.sync.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '';
  return `<header class="top"><span class="brand"><img src="icons/favicon.svg" alt="" width="26" height="26">Splits</span><button class="sync${S.sync.err ? ' err' : ''}" data-act="refresh" ${S.ic ? '' : 'hidden'}>${sync}</button></header>
  <main class="view">${body}</main>
  <nav class="tabs">${tabs.map(([k, l]) => `<a href="#/${k}" class="${S.view === k ? 'on' : ''}" aria-current="${S.view === k ? 'page' : 'false'}"><span class="ti ti-${k}" aria-hidden="true"></span>${l}</a>`).join('')}</nav>
  ${S.toast ? `<div class="toast" role="status">${esc(S.toast)}</div>` : ''}`;
}

function render() {
  if (!S.store) return;
  if (S.ob) return renderOnboarding();
  warmLaps();
  const v = { today: viewToday, plan: viewPlan, progress: viewProgress, settings: viewSettings }[S.view] || viewToday;
  const keepOpen = [...document.querySelectorAll('details.week[open]')].map(d => +d.dataset.n);
  if (keepOpen.length) S.openWeeks = new Set(keepOpen);
  const y = window.scrollY;
  root.innerHTML = shell(v());
  if (S.view === 'plan' && !S.planScrolled) {
    S.planScrolled = true;
    const now = document.querySelector('details.week.now');
    if (now) window.scrollTo(0, now.getBoundingClientRect().top + window.scrollY - 70); else window.scrollTo(0, 0);
  } else window.scrollTo(0, y);
}
const renderLoading = msg => { root.innerHTML = `<div class="center"><p class="muted">${esc(msg)}</p></div>`; };

// ---------- sign in ----------
function renderSignIn(err) {
  root.innerHTML = `<div class="welcome">
    <img class="logo" src="icons/icon.svg" alt="" width="96" height="96">
    <p class="eyebrow">Training plans that check themselves</p>
    <h1>Splits</h1>
    <p class="lede">Your own running plan, built around your race or uploaded from a coach. Every run is checked against its target from your Garmin, through intervals.icu, and the next workouts go to your watch.</p>
    ${S.fb ? `<button class="btn primary big" data-act="google"><span class="g" aria-hidden="true">G</span> Continue with Google</button>` : `<p class="note">Google sign-in isn't set up on this copy of the app yet.</p>`}
    <button class="btn link" data-act="local">Use on this device only, without an account</button>
    ${err ? `<p class="err">${esc(err)}</p>` : ''}
    ${installEvt && !isStandalone() ? '<button class="btn" data-act="install">Install Splits on this device</button>' : ''}
    <p class="note">Your intervals.icu key is stored only on your device. Your plan and progress sync through your Google account.</p>
  </div>`;
}

// ---------- onboarding ----------
function startOnboarding(step) {
  const p = D().profile || {};
  S.ob = {
    step,
    profile: { name: p.name || S.user.name || '', sex: p.sex || '', ...cycleForm(), age: p.age || '', restHR: p.restHR || '', maxHR: p.maxHR || '', bestKm: (p.best && p.best.km) || 10, bestTime: p.best ? fmtTime(p.best.time) : '', runsPerWeek: p.runsPerWeek || 4, strengthDays: p.strengthDays ?? 2, longDay: p.longDay || 'Sun', longRunKm: p.longRunKm || 10, ...pickedDays(p) },
    keys: { apiKey: (S.keys && S.keys.apiKey) || '', athleteId: (S.keys && S.keys.athleteId) || '' },
    mode: 'build', races: prevRaces(), upload: { start: mondayOf(addDays(todayYmd(), 7)) },
    result: null, msg: null, replacing: !!D().plan,
  };
  renderOnboarding();
}

const blankRace = () => ({ name: '', km: 10, date: '', time: '', priority: 'A' });
function prevRaces() {
  const p = D().plan, today = todayYmd();
  const rs = p && p.source === 'generated' ? (p.races || []).filter(r => r.date >= today) : [];
  return rs.length ? rs.map(r => ({ name: r.name, km: r.distanceKm || 0, date: r.date, time: r.goal || '', priority: r.priority === 'B' ? 'B' : 'A' })) : [blankRace()];
}
function readRaces(scope = document) {
  return [...scope.querySelectorAll('.racerow')].map(row => {
    const v = k => row.querySelector(`[data-k=${k}]`).value;
    return { name: v('name').trim(), km: +v('km'), date: v('date'), time: v('time').trim(), priority: v('priority') };
  });
}
function cycleForm() {
  const c = cycle() || {};
  return { cTrack: c.track ? 'on' : '', cLast: c.lastPeriod || '', cLen: c.length || 28, cHormonal: c.hormonal ? 'yes' : 'no', cStage: c.stage || 'regular', cSync: c.sync ? 'on' : '' };
}
function cycleFields(p) {
  return `<fieldset class="racerow"><legend>Cycle (optional)</legend>
    <label class="check"><input type="checkbox" name="cTrack" ${p.cTrack ? 'checked' : ''}> Use my cycle in readiness and easy-run checks</label>
    <div class="row2">${field('Last period started', `<input type="date" name="cLast" value="${esc(p.cLast)}" max="${todayYmd()}">`)}${field('Cycle length (days)', num('cLen', p.cLen, 'min="20" max="45"'))}</div>
    <div class="row2">${field('Hormonal contraception', sel('cHormonal', p.cHormonal, [['no', 'No'], ['yes', 'Yes']]), 'With it, phases aren’t estimated.')}${field('Right now', sel('cStage', p.cStage, [['regular', 'Regular cycles'], ['irregular', 'Irregular cycles'], ['pregnant', 'Pregnant'], ['postpartum', 'Postpartum'], ['menopause', 'Peri- or post-menopause']]))}</div>
    <label class="check"><input type="checkbox" name="cSync" ${p.cSync ? 'checked' : ''}> Also save these to my account, so they sync between devices</label>
    <p class="note">Unless you tick that box, cycle details and symptoms stay on this device only. If intervals.icu has your cycle phase, Splits uses it instead of an estimate.</p>
  </fieldset>`;
}
const cycleFromForm = f => ({ track: !!f.cTrack, lastPeriod: f.cLast || '', length: +f.cLen || 28, hormonal: f.cHormonal === 'yes', stage: f.cStage || 'regular', sync: !!f.cSync, log: (cycle() || {}).log || {} });
const field = (label, input, hint = '') => `<label class="field"><span>${label}</span>${input}${hint ? `<small>${hint}</small>` : ''}</label>`;
const num = (name, v, attrs = '') => `<input name="${name}" type="number" inputmode="numeric" value="${esc(v)}" ${attrs}>`;
const sel = (name, v, opts) => `<select name="${name}">${opts.map(([val, l]) => `<option value="${esc(val)}" ${String(val) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;

function renderOnboarding() {
  const o = S.ob, steps = ['about', 'intervals', 'plan'];
  const i = Math.max(0, steps.indexOf(o.step === 'review' ? 'plan' : o.step));
  const dots = steps.map((s, j) => `<i class="${j <= i ? 'on' : ''}"></i>`).join('');
  let body = '';
  if (o.step === 'about') {
    const p = o.profile;
    body = `<h2>About you</h2><p class="muted">These set your paces and your easy-run heart rate cap.</p>
    <form class="form" data-form="about">
      ${field('Name', `<input name="name" value="${esc(p.name)}" autocomplete="name">`)}
      ${field('Sex', sel('sex', p.sex, [['', 'Prefer not to say'], ['female', 'Female'], ['male', 'Male']]), 'Used for the max heart rate estimate, and for optional cycle features.')}
      ${p.sex === 'female' ? cycleFields(p) : ''}
      <div class="row2">${field('Age', num('age', p.age, 'min="12" max="90"'))}${field('Resting HR', num('restHR', p.restHR, 'min="30" max="100" placeholder="e.g. 50"'), 'From your watch')}</div>
      ${field('Max HR', num('maxHR', p.maxHR, 'min="120" max="230" placeholder="Leave blank to estimate"'), 'The highest you have seen in a hard race. Blank uses your age.')}
      <div class="row2">${field('Recent race or time trial', sel('bestKm', p.bestKm, DISTANCES.slice(0, 4).map(d => [d.km, d.label])))}${field('Time', `<input name="bestTime" value="${esc(p.bestTime)}" placeholder="e.g. 42:30" inputmode="numeric">`, 'mm:ss or h:mm:ss')}</div>
      <fieldset class="daypick"><legend>Your week</legend>
        <p class="note">Tick the days you can run and the days you go to the gym. 3 to 6 run days; both on one day is fine.</p>
        <div class="weekgrid">${WEEK.map(d => `<div class="wd"><span class="mini">${d}</span>
          <label class="tog run"><input type="checkbox" name="run_${d}" ${p.runDays.includes(d) ? 'checked' : ''}><span>Run</span></label>
          <label class="tog gym"><input type="checkbox" name="gym_${d}" ${p.gymDays.includes(d) ? 'checked' : ''}><span>Gym</span></label></div>`).join('')}</div>
      </fieldset>
      <div class="row2">${field('Long run day', sel('longDay', p.longDay, WEEK.map(d => [d, d])), 'One of your run days')}${field('Longest recent run (km)', num('longRunKm', p.longRunKm, 'min="3" max="40"'))}</div>
      <p class="note">Splits puts intervals and tempo as far from your long run and from each other as your days allow, and easy runs on the rest.</p>
      ${o.msg ? `<p class="err">${esc(o.msg)}</p>` : ''}
      <div class="actions">${o.replacing ? '<button type="button" class="btn" data-act="ob-cancel">Cancel</button>' : ''}<button class="btn primary">Next</button></div>
    </form>`;
  } else if (o.step === 'intervals') {
    body = `<h2>Connect your watch</h2>
    <p class="muted">Splits gets your Garmin data through <b>intervals.icu</b>, a free training site that Garmin syncs with. From it Splits reads your runs, laps, resting heart rate, HRV and sleep, and through it Splits puts planned workouts on your watch. Setting it up takes about five minutes, once.</p>
    <ol class="setup">
      <li><b>Create a free intervals.icu account.</b> Go to <a href="https://intervals.icu" target="_blank" rel="noopener">intervals.icu</a> and sign up. You don't need a paid plan.</li>
      <li><b>Link Garmin, for your runs and health data.</b> In intervals.icu open <a href="https://intervals.icu/settings" target="_blank" rel="noopener">Settings</a>, find <b>Garmin Connect</b> and click <b>Connect</b>. Sign in to Garmin and allow everything it asks for, including sleep and daily health. That is what lets Splits see your resting heart rate, HRV and sleep.</li>
      <li><b>Turn on "Upload planned workouts".</b> On the same Settings page, switch on <b>Upload planned workouts</b> for Garmin, set to <b>All</b> (not only Indoor or Outdoor). Garmin asks you to approve this separately; approve it. This is how workouts reach your watch.</li>
      <li><b>Wait for the first sync.</b> Within a few minutes your recent Garmin runs appear in the intervals.icu calendar. If they don't, open Garmin Connect on your phone and sync your watch.</li>
      <li><b>Copy your API key and athlete ID.</b> At the bottom of <a href="https://intervals.icu/settings" target="_blank" rel="noopener">Settings</a>, under <b>Developer Settings</b>, your <b>Athlete ID</b> is shown; it starts with <b>i</b>, e.g. i123456. Next to <b>API Key</b> click <b>(view)</b>, then <b>Generate</b> if there's no key yet, and copy it.</li>
      <li><b>Paste both below.</b></li>
    </ol>
    <details class="help"><summary>Something not working?</summary>
      <ul>
        <li><b>"Didn't accept the API key"</b>: copy the key again with no spaces, or generate a new one. The athlete ID can be left blank.</li>
        <li><b>No runs showing</b>: check that intervals.icu shows your runs in its calendar first. If not, disconnect and reconnect Garmin in its Settings.</li>
        <li><b>Workouts not reaching the watch</b>: Garmin treats run sync and workout upload as two separate links. Disconnect and reconnect <b>Upload planned workouts</b>, then sync your watch with Garmin Connect. intervals.icu sends about the next week of workouts at a time.</li>
        <li><b>Your key is private</b>: anyone with it can read your training data. Splits keeps it only on this device. If it leaks, generate a new one in intervals.icu.</li>
      </ul>
    </details>
    <form class="form" data-form="intervals">
      ${field('API key', `<input name="apiKey" value="${esc(o.keys.apiKey)}" autocomplete="off" autocapitalize="off" spellcheck="false">`)}
      ${field('Athlete ID', `<input name="athleteId" value="${esc(o.keys.athleteId)}" placeholder="e.g. i123456" autocapitalize="off" spellcheck="false">`, 'Starts with i. Leave blank to use the key\'s own athlete.')}
      <p class="note">Stored only on this device, never on our servers. On a new phone or computer you enter it once more.</p>
      ${o.msg ? `<p class="${o.msgOk ? 'ok' : 'err'}">${esc(o.msg)}</p>` : ''}
      <div class="actions"><button type="button" class="btn" data-act="ob-back">Back</button><button type="button" class="btn link" data-act="ob-skip">Skip for now</button><button class="btn primary">Test and continue</button></div>
    </form>`;
  } else if (o.step === 'plan') {
    const tab = (k, l) => `<button type="button" class="seg ${o.mode === k ? 'on' : ''}" data-act="ob-mode" data-mode="${k}">${l}</button>`;
    body = `<h2>Your plan</h2><div class="segs">${tab('build', 'Build one for me')}${tab('upload', 'Upload a plan')}</div>
    ${o.mode === 'build' ? `<form class="form" data-form="build">
      <p class="muted">Add every race you're aiming at. The plan builds to the latest one; earlier races get a short taper before and recovery after.</p>
      ${o.races.map((r, i) => `<fieldset class="racerow" data-i="${i}">
        <legend>Race ${i + 1}${o.races.length > 1 ? `<button type="button" class="btn link small" data-act="ob-delrace" data-i="${i}">Remove</button>` : ''}</legend>
        ${field('Race name', `<input data-k="name" value="${esc(r.name)}" placeholder="e.g. Two Oceans Half">`)}
        <div class="row2">${field('Distance', `<select data-k="km">${DISTANCES.map(d => `<option value="${d.km}" ${String(d.km) === String(r.km) ? 'selected' : ''}>${esc(d.label)}</option>`).join('')}</select>`)}${field('Date', `<input data-k="date" type="date" value="${esc(r.date)}" min="${todayYmd()}">`)}</div>
        <div class="row2">${field('Goal time', `<input data-k="time" value="${esc(r.time)}" placeholder="Optional, e.g. 39:00" inputmode="numeric">`)}${field('Type', `<select data-k="priority"><option value="A" ${r.priority !== 'B' ? 'selected' : ''}>Main race</option><option value="B" ${r.priority === 'B' ? 'selected' : ''}>Tune-up</option></select>`)}</div>
      </fieldset>`).join('')}
      <button type="button" class="btn" data-act="ob-addrace">+ Add another race</button>
      <p class="note">A blank goal time builds from your current fitness, a little faster by race day. Main races get a fuller taper and more recovery than tune-ups.</p>
      ${o.msg ? `<p class="err">${esc(o.msg)}</p>` : ''}
      <div class="actions"><button type="button" class="btn" data-act="ob-back">Back</button><button class="btn primary">Build my plan</button></div>
    </form>` : `<form class="form" data-form="upload">
      <p class="muted">Upload a plan from a coach or a club as a JSON or CSV file. Dated sessions keep their dates; plans by week number start on the Monday you choose.</p>
      ${field('Plan file', '<input name="file" type="file" accept=".json,.csv,application/json,text/csv">')}
      ${field('Start date for week 1', `<input name="start" type="date" value="${esc(o.upload.start)}">`, 'Ignored if the file has its own dates or start date.')}
      <p class="note">Templates: <a href="plans/template.csv" download>CSV template</a> · <a href="plans/example-10k.json" download>JSON example</a> · <a href="docs/plan-format.html" target="_blank" rel="noopener">format guide</a></p>
      ${o.msg ? `<p class="err">${esc(o.msg)}</p>` : ''}
      <div class="actions"><button type="button" class="btn" data-act="ob-back">Back</button><button class="btn primary">Check the plan</button></div>
    </form>`}`;
  } else if (o.step === 'review') {
    const r = o.result, p = r.plan;
    const ss = allSessions(p);
    const first = p.weeks.slice(0, 2).map(w => `<div class="wkprev"><b>Week ${w.n}${w.phase ? ' · ' + esc(w.phase) : ''}</b><ul>${w.sessions.filter(s => s.kind !== 'rest').map(s => `<li><span class="d">${DAYS[dayIndex(s.date)]}</span> ${esc(sessionText(s, {}))}</li>`).join('')}</ul></div>`).join('');
    body = `<h2>${esc(p.name)}</h2>
    <p class="muted">${p.weeks.length} weeks from ${fmtDay(p.start, { day: 'numeric', month: 'long', year: 'numeric' })} · ${ss.filter(s => s.kind !== 'rest').length} sessions${p.races.length ? ' · ' + p.races.map(x => esc(x.name) + ' on ' + fmtDay(x.date)).join(', ') : ''}</p>
    ${p.easyCap ? `<p class="note">This plan sets the easy-run heart rate cap to ${p.easyCap} bpm.</p>` : ''}
    ${(() => { const free = ss.filter(s => s.kind === 'run' && !s.check).length; return free ? `<p class="warn">${free} run${free > 1 ? 's have' : ' has'} no check, so ${free > 1 ? 'they' : 'it'} will only tick when done. You can add checks later with ⋯ on each session.</p>` : ''; })()}
    ${(r.warnings || []).length ? `<ul class="warn">${r.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
    ${(r.errors || []).length ? `<p class="err">Some sessions were skipped:</p><ul class="warn">${r.errors.slice(0, 8).map(w => `<li>${esc(w)}</li>`).join('')}${r.errors.length > 8 ? `<li>…and ${r.errors.length - 8} more</li>` : ''}</ul>` : ''}
    ${first}
    ${o.replacing ? '<p class="note">Starting this plan replaces your current one. Ticks and moved sessions are cleared.</p>' : ''}
    <div class="actions"><button type="button" class="btn" data-act="ob-back">Back</button><button type="button" class="btn primary" data-act="ob-start">Start this plan</button></div>`;
  }
  root.innerHTML = `<div class="onboard"><div class="dots" aria-hidden="true">${dots}</div>${body}</div>`;
}

// The days from the profile, or a sensible default for profiles from before day picking
function pickedDays(p) {
  if (Array.isArray(p.runDays) && p.runDays.length) return { runDays: p.runDays, gymDays: p.gymDays || [] };
  const n = p.runsPerWeek || 4, long = p.longDay || 'Sun';
  const base = { 3: ['Tue', 'Thu'], 4: ['Tue', 'Thu', 'Sat'], 5: ['Mon', 'Tue', 'Thu', 'Sat'], 6: ['Mon', 'Tue', 'Wed', 'Thu', 'Sat'] }[Math.min(6, Math.max(3, n))];
  const runDays = [...new Set([...base.filter(d => d !== long), long])];
  if (long === 'Sat' && runDays.length < n) runDays.push('Sun');
  const g = p.strengthDays ?? 2;
  return { runDays, gymDays: g >= 2 ? ['Mon', 'Wed'] : g === 1 ? ['Wed'] : [] };
}
function formData(form) { return Object.fromEntries(new FormData(form).entries()); }

async function onForm(form) {
  const o = S.ob, f = formData(form); o.msg = null;
  if (form.dataset.form === 'about') {
    const best = parseTime(f.bestTime);
    const restHR = +f.restHR || null, age = +f.age || null, mx = +f.maxHR || null;
    Object.assign(o.profile, { cTrack: '', cSync: '' }, f);
    if (!best) { o.msg = 'Add your recent race time, like 42:30.'; return renderOnboarding(); }
    if (!restHR) { o.msg = 'Add your resting heart rate. Your watch shows it.'; return renderOnboarding(); }
    if (!mx && !age) { o.msg = 'Add your age or your max heart rate.'; return renderOnboarding(); }
    const runDays = WEEK.filter(d => f['run_' + d]), gymDays = WEEK.filter(d => f['gym_' + d]);
    o.profile.runDays = runDays; o.profile.gymDays = gymDays;
    if (runDays.length < 3) { o.msg = 'Pick at least 3 run days.'; return renderOnboarding(); }
    if (runDays.length > 6) { o.msg = 'Pick at most 6 run days: one day a week without running helps you recover.'; return renderOnboarding(); }
    if (!runDays.includes(f.longDay)) { o.msg = `Your long run day (${f.longDay}) isn’t one of your run days. Tick it, or pick another long run day.`; return renderOnboarding(); }
    const max = mx || maxFromAge(age, f.sex);
    const prev = D().profile || {};
    const profile = { name: f.name.trim(), sex: f.sex || '', age, restHR, maxHR: mx, best: { km: +f.bestKm, time: best }, runDays, gymDays, runsPerWeek: runDays.length, strengthDays: gymDays.length, longDay: f.longDay, longRunKm: +f.longRunKm || 8, easyCap: prev.easyCapSet ? prev.easyCap : easyCapFrom(restHR, max), easyCapSet: !!prev.easyCapSet };
    S.store.save({ profile });
    if (f.sex === 'female') saveCycleData(cycleFromForm(f));
    if (o.only) { S.ob = null; render(); toast('Saved. Your current plan is unchanged; build a new one to use the new numbers.'); return; }
    o.step = o.replacing || S.keys ? 'plan' : 'intervals';
    return renderOnboarding();
  }
  if (form.dataset.form === 'intervals') {
    o.keys = { apiKey: f.apiKey.trim(), athleteId: f.athleteId.trim() };
    if (!o.keys.apiKey) { o.msg = 'Paste your API key, or skip for now.'; return renderOnboarding(); }
    o.msg = 'Checking…'; o.msgOk = true; renderOnboarding();
    try {
      const pr = await client(o.keys).profile();
      saveKeys(S.user.uid, o.keys); S.keys = loadKeys(S.user.uid); S.ic = client(S.keys);
      o.msg = null; o.step = D().plan ? null : 'plan';
      if (!o.step) { S.ob = null; render(); refresh(); toast(`Connected to intervals.icu${pr.name ? ' as ' + pr.name : ''}.`); return; }
      toast(`Connected to intervals.icu${pr.name ? ' as ' + pr.name : ''}.`);
    } catch (e) { o.msg = e.message; o.msgOk = false; }
    return renderOnboarding();
  }
  if (form.dataset.form === 'build') {
    o.races = readRaces(form);
    const r = generatePlan(D().profile, { races: o.races });
    if (!r.plan) { o.msg = (r.errors || []).join(' '); return renderOnboarding(); }
    o.result = r; o.step = 'review'; return renderOnboarding();
  }
  if (form.dataset.form === 'upload') {
    const file = form.querySelector('input[type=file]').files[0];
    o.upload.start = f.start;
    if (!file) { o.msg = 'Choose a plan file.'; return renderOnboarding(); }
    const r = await readPlanFile(file, { start: f.start || undefined });
    if (!r.plan) { o.msg = (r.errors || ['That file could not be read.']).join(' '); return renderOnboarding(); }
    o.result = r; o.step = 'review'; return renderOnboarding();
  }
}

function startPlan() {
  const p = S.ob.result.plan;
  const profile = { ...D().profile };
  if (p.easyCap) { profile.easyCap = p.easyCap; profile.easyCapSet = true; }
  if (p.longCap) profile.longCap = p.longCap;
  // keep ticks and moves for sessions that are still in the new plan on the same day (same id), drop the rest
  const old = D().plan ? new Map(allSessions(D().plan).map(x => [x.id, x.date])) : new Map();
  const same = new Set(allSessions(p).filter(x => old.get(x.id) === x.date).map(x => x.id));
  const prog = {};
  for (const k of ['moves', 'ticks', 'swaps', 'eases']) prog[k] = Object.fromEntries(Object.entries(D().prog[k] || {}).filter(([id]) => same.has(id)));
  p.version = PLAN_VERSION;
  S.store.save({ plan: p, profile, prog: { ...prog, checkins: D().prog.checkins || {} } });
  S.ob = null; S.view = 'today'; location.hash = '#/today';
  syncWatchSoon();
  render(); refresh();
  toast('Plan started.');
}

// ---------- install to home screen ----------
// Browsers hide their own install banner for a while after it's swiped away, so the app keeps its own button.
let installEvt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; if (S.store && !S.ob) render(); else if (!S.store && document.querySelector('.welcome')) renderSignIn(); });
window.addEventListener('appinstalled', () => { installEvt = null; try { localStorage.setItem('splits.installed', '1'); } catch (e) {} if (S.store && !S.ob) { render(); toast('Splits is on your home screen.'); } });
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isMobile = () => isIOS() || /Android/i.test(navigator.userAgent);
function installBody() {
  if (installEvt) return `<button class="btn primary" data-act="install">Install Splits</button>`;
  if (isIOS()) return `<ol class="setup"><li>Tap the <b>Share</b> button (the square with an arrow, at the bottom of Safari or in the address bar).</li><li>Scroll down and tap <b>Add to Home Screen</b>, then <b>Add</b>.</li></ol><p class="note">In Chrome on iPhone, Share is at the top right of the address bar.</p>`;
  return `<ol class="setup"><li>Open your browser's menu (<b>⋮</b> in Chrome, top right).</li><li>Tap <b>Install app</b> or <b>Add to Home screen</b>, then <b>Install</b>.</li></ol>`;
}
function installCard(compact) {
  if (isStandalone()) return '';
  if (compact) {
    let dismissed = 0; try { dismissed = +localStorage.getItem('splits.installHide') || 0; } catch (e) {}
    if (!isMobile() || Date.now() - dismissed < 14 * 864e5) return '';
    return `<section class="card install"><div class="row-between"><h3>Put Splits on your home screen</h3><button class="icon" data-act="install-hide" aria-label="Hide for two weeks">✕</button></div><p class="muted">It opens full screen like an app and works offline.</p>${installBody()}</section>`;
  }
  return `<section class="card"><h3>Install on this device</h3><p class="muted">Add Splits to your home screen so it opens full screen like an app and works offline.</p>${installBody()}</section>`;
}

// ---------- Today ----------
function viewToday() {
  const { ss, results, targets } = computed();
  const today = todayYmd(), plan = D().plan;
  const tdy = ss.filter(s => s.date === today);
  const offToday = offMap()[today];
  const main = offToday ? null : (tdy.find(s => s.kind !== 'rest' && !s.off && s.check) || tdy.find(s => s.kind !== 'rest' && !s.off) || tdy.find(s => !s.off));
  const wk = weekOf(today);
  const rd = readinessFor(today);
  const ph = phase(today);
  const hard = tdy.some(s => s.check && (s.check.pace || s.check.type === 'tt' || s.check.type === 'race'));
  const swappable = tdy.find(s => isHard(s) && !(computed().results[s.id] || {}).act);
  const swappedToday = tdy.find(s => s.swapped);
  const easedToday = tdy.find(s => s.eased && !s.swapped);
  const plain = s => sessionText(s, targets);
  const notes = [];
  const capT = x => x.charAt(0).toUpperCase() + x.slice(1);
  if (rd) {
    notes.push(rd.level === 0 ? `Recovery looks good${rd.good.length ? ': ' + rd.good.join(', ') : ''}. Train as planned.`
      : rd.level === 1 ? `${capT(rd.flags.join('; '))}. ${hard ? 'Do the session, but stop a rep early if the pace slips more than 5 seconds.' : 'Keep it easy, as planned.'}`
      : `${capT(rd.flags.join('; '))}. ${hard ? 'Swap to 30 minutes easy and move the hard session to another day.' : 'Make it a walk and an early night.'}`);
  }
  // several low days in a row: suggest an easier stretch
  const lowDays = [1, 2, 3, 4, 5].map(d => readinessFor(addDays(today, -d))).filter(r => r && r.level >= 1).length;
  if (lowDays >= 3) notes.push(`Recovery has been low on ${lowDays} of the last 5 days. Consider making the rest of this week easy: one key session at most, extra sleep, and food around your runs.`);
  const pn = phaseNote(ph);
  if (pn) notes.push(pn);
  const r0 = main && results[main.id];
  if (r0 && r0.status !== 'none') notes.push(`Logged: ${r0.line}.`);
  const past = ss.filter(s => s.date < today && results[s.id] && results[s.id].status !== 'none').sort((a, b) => a.date < b.date ? -1 : 1);
  const lastKey = [...past].reverse().find(s => s.check && s.check.pace);
  if (lastKey) {
    const r = results[lastKey.id], w = lastKey.check.cat === 'int' ? 'interval' : 'tempo';
    if (r.status === 'hit') notes.push(`The last ${w} session landed on target, so the paces keep moving toward your goal.`);
    else if (r.status === 'miss') notes.push(`The last ${w} session missed its target, so the next one holds that pace.`);
  }
  const lastEasy = [...past].reverse().find(s => s.check && (s.check.type === 'easy' || s.check.type === 'long'));
  if (lastEasy) {
    const r = results[lastEasy.id];
    if (r.status === 'miss' || r.status === 'close') notes.push(`Your last easy run went over the ${cap()} bpm cap. Slow down until it reads under ${cap()}: easy days make the hard days work.`);
    else if (r.status === 'hit') notes.push('Your last easy run stayed under the cap. Keep it that way.');
  }
  const nextKey = ss.filter(s => s.date > today && s.check && (s.check.pace || s.check.type === 'race')).sort((a, b) => a.date < b.date ? -1 : 1)[0];
  if (nextKey) notes.push(`Next key session: ${fmtDay(nextKey.date, { weekday: 'long', day: 'numeric', month: 'short' })}, ${plain(nextKey)}.`);
  if (offToday === 'sick') notes.unshift('Coming back after being sick: if it was only above the neck (a runny nose, a sore throat), easy running is usually fine once you feel better. With a fever, a chest infection or aching muscles, rest until you’ve been clear of them for a day or two, then start easy.');
  const missed = ss.filter(s => !s.off && s.check && s.check.pace && s.date < today && s.date >= addDays(today, -3) && results[s.id].status === 'none' && !D().prog.ticks[s.id]);
  if (missed.length && S.ic && S.sync.at) notes.push(`Missed ${fmtDay(missed[0].date, { weekday: 'long' })}: ${plain(missed[0])}. If today is easy and you feel good, move it here. Never put two hard days back to back.`);
  if (!notes.length) notes.push(S.ic ? 'Sync your watch to see today’s readiness.' : 'Connect intervals.icu to have every run checked automatically.');

  const tp = main && targets[main.id], c = main && main.check;
  const rows = c && c.type === 'reps' && !c.pace ? [['Effort', 'Hard, 8 out of 10: by feel, not pace'], ['Reps', `${c.n} × ${c.sec % 60 ? c.sec + ' s' : c.sec / 60 + ' min'}`], ['Recovery', c.rest || 'jog back'], ['Laps', 'Automatic if you run the workout from your watch; otherwise press lap at each rep']]
    : c && c.type === 'reps' ? [['Rep pace', pace(tp.pace) + ' /km'], c.sec ? ['Distance per rep', `about ${Math.round(c.sec / tp.pace * 1000 / 10) * 10} m`] : ['Per 400 m lap', pace(tp.pace * 0.4)], ['Reps', `${c.n} × ${(c.sec ? (c.sec % 60 ? c.sec + ' s' : c.sec / 60 + ' min') : c.dist >= 1000 ? c.dist / 1000 + ' km' : c.dist + ' m')}`], ['Recovery', c.rest], ...(c.sec ? [['Laps', 'Automatic if you run the workout from your watch; otherwise press lap at each rep']] : [])]
    : c && c.type === 'tempo' ? [['Pace', pace(tp.pace) + ' /km'], ['Time at pace', c.min + ' min' + (c.blocks > 1 ? ` in ${c.blocks} blocks` : '')], ['Feel', 'Short sentences']]
    : c && c.type === 'prog' ? [['Distance', `${c.km} km`], ['Faster part', `${(c.blocks || 1) > 1 ? c.blocks + ' × ' : ''}${c.fast} km at ${pace(tp.pace)} /km`], ['The rest', `easy, under ${capFor(today, 'long')} bpm`]]
    : c && (c.type === 'easy' || c.type === 'long') ? [['Heart rate', `under ${capFor(today, c.type)} bpm`], ['Pace', 'whatever that allows'], ['Feel', 'Full sentences']] : [];
  const sheet = rows.length ? `<div class="sheet">${rows.map(([k, v]) => `<div class="r"><span>${k}</span><b>${esc(v)}</b></div>`).join('')}</div>` : '';
  const others = tdy.filter(s => s !== main && s.kind !== 'rest');

  const race = (plan.races || []).find(r => r.date >= today);
  const raceChip = race ? `<div class="racechip"><b>${daysBetween(today, race.date)}</b><span>days to ${esc(race.name)}${race.goal ? ' · goal ' + esc(race.goal) : ''}</span></div>` : '';
  const stamp = rd ? `<div class="stamp ${['', 'warn', 'stop'][rd.level]}"><b>${['Ready', 'Go easy-ish', 'Swap to easy'][rd.level]}</b><dl>
    ${rd.rhr ? `<div><dt>Resting HR</dt><dd>${rd.rhr} / ${rd.base ?? '–'}</dd></div>` : ''}
    ${rd.hrv ? `<div><dt>HRV</dt><dd>${Math.round(rd.hrv)} / ${rd.hrvBase ? Math.round(rd.hrvBase) : '–'}</dd></div>` : ''}
    ${rd.bb != null ? `<div><dt>Body Battery</dt><dd>${rd.bb}</dd></div>` : ''}
    ${rd.sleep != null || rd.sleepScore != null ? `<div><dt>Sleep</dt><dd>${rd.sleep != null ? rd.sleep + ' h' : ''}${rd.sleepScore != null ? ` · ${rd.sleepScore}` : ''}</dd></div>` : ''}
    ${ph && ph.phase ? `<div><dt>Cycle</dt><dd>${PHASE_LABEL[ph.phase]}${ph.day ? ' · day ' + ph.day : ''}</dd></div>` : ''}
    </dl>${rd.level >= 1 && swappable ? `<div class="actions left">${!swappable.eased && swappable.check && (swappable.check.type === 'reps' || swappable.check.type === 'tempo') ? `<button class="btn small${rd.level === 1 ? ' primary' : ''}" data-act="ease" data-id="${swappable.id}">Ease it</button>` : ''}<button class="btn small${rd.level === 2 ? ' primary' : ''}" data-act="swap" data-id="${swappable.id}">Swap to 30 min easy</button><button class="btn small" data-act="move-tomorrow" data-id="${swappable.id}">Move to tomorrow</button></div>${rd.level === 1 ? '<p class="note">Ease it keeps the session with about a third less work, 5 s/km slower.</p>' : ''}` : ''}</div>` : '';
  const ci = D().prog.checkins[today] || {}, cy = cycle();
  const sym = cy && cy.log ? cy.log[today] : null;
  const opt = (k, v, l, cur) => `<button type="button" class="chip${cur === v ? ' on' : ''}" data-act="checkin" data-k="${k}" data-v="${v}">${l}</button>`;
  const tracking = cy && cy.track && !cy.hormonal && !['pregnant', 'postpartum', 'menopause'].includes(cy.stage);
  const npi = tracking ? nextPeriodIn(cy, today) : null;
  const checkin = `<section class="card checkin"><h3>How do you feel today?</h3>
    <div class="chips">${opt('feel', 'great', 'Great', ci.feel)}${opt('feel', 'ok', 'OK', ci.feel)}${opt('feel', 'rough', 'Rough', ci.feel)}</div>
    <label class="bbrow"><span class="mini">Body Battery this morning</span><input type="number" inputmode="numeric" min="0" max="100" placeholder="0–100" value="${ci.bb ?? ''}" data-act="checkin-bb" aria-label="Body Battery this morning"></label>
    <details class="help"><summary>Where do I find it?</summary><ul>
      <li><b>On your watch:</b> from the watch face, scroll up or down through the glances (widgets) to <b>Body Battery</b>. It's the number from 0 to 100.</li>
      <li><b>In the Garmin Connect app:</b> on <b>My Day</b> (or <b>Today</b>), tap the <b>Body Battery</b> card.</li>
      <li>Use the reading from when you get up, before your run. Optional: skip it on days you don't check.</li>
    </ul></details>
    <p class="mini">Legs</p><div class="chips">${opt('sore', 'none', 'Fresh', ci.sore)}${opt('sore', 'some', 'A bit sore', ci.sore)}${opt('sore', 'lots', 'Very sore', ci.sore)}</div>
    ${tracking ? `<p class="mini">Period symptoms</p><div class="chips">${opt('symptoms', 'none', 'None', sym)}${opt('symptoms', 'mild', 'Mild', sym)}${opt('symptoms', 'strong', 'Strong', sym)}</div>
      <div class="actions left"><button type="button" class="btn small" data-act="period-start">My period started today</button>${npi != null && npi <= 7 ? `<span class="note">Next period expected in about ${npi} day${npi === 1 ? '' : 's'}.</span>` : ''}</div>` : ''}
  </section>`;
  const head = today < plan.start ? `Week 1 starts ${fmtDay(plan.start, { weekday: 'long', day: 'numeric', month: 'short' })}` : wk > plan.weeks.length ? 'Plan finished' : `<b>Week ${wk}</b><span>${fmtDay(today, { weekday: 'long', day: 'numeric', month: 'long' })}</span>`;
  const headline = offToday ? `Day off${offToday === 'sick' ? ', sick' : offToday === 'injured' ? ', injured' : ''}. <em>${offToday === 'sick' ? 'Rest and get well.' : offToday === 'injured' ? 'Let it settle; see a physio if it isn’t improving.' : 'Enjoy the break.'}</em>`
    : !main || main.kind === 'rest' ? 'Rest day. <em>Walk, stretch, sleep.</em>' : `${kindWord(main)}. <em>${esc(plain(main))}</em>`;

  return `${raceChip}
  <section class="entry">
    <p class="dateline">${head}</p>
    <h1 class="headline">${headline}</h1>
    ${tp && tp.why ? `<p class="note">${esc(tp.why)}</p>` : ''}
    ${main && main.details ? `<p class="details">${esc(main.details)}</p>` : ''}
    ${sheet}
    ${whyHtml(main)}
    <p class="also"><button class="btn link small" data-act="timeoff">${offToday ? 'Change time off' : 'Sick or taking time off?'}</button></p>
    ${main && main.kind === 'strength' ? `<div class="actions left"><button class="btn small primary" data-act="lifts" data-id="${main.id}">${(D().prog.lifts || {})[main.id] ? 'Edit logged sets' : 'Log sets'}</button></div>` : ''}
    ${main && needsFuel(main) ? `<div class="actions left"><button class="btn small" data-act="fuel" data-id="${main.id}">${(D().prog.fuel || {})[main.id] ? 'Edit fuelling log' : 'Log fuelling'}</button></div>` : ''}
    ${main && main.kind !== 'rest' ? `<div class="actions left"><button class="btn small" data-act="edit" data-id="${main.id}">Move or change</button>${!(r0 && r0.status !== 'none') ? `<button class="btn small" data-act="tick" data-id="${main.id}">${D().prog.ticks[main.id] ? 'Undo done' : 'Mark as done'}</button>` : ''}</div>` : ''}
    ${others.length ? `<p class="also">Also today: ${others.map(s => `<b>${esc(plain(s))}</b>`).join(', ')}.</p>` : ''}
    ${swappedToday ? `<div class="actions left"><button class="btn small" data-act="unswap" data-id="${swappedToday.id}">Undo swap: back to the planned session</button></div>` : ''}
    ${easedToday ? `<div class="actions left"><button class="btn small" data-act="unease" data-id="${easedToday.id}">Undo: back to the full session</button></div>` : ''}
    ${stamp}
    <div class="coach">${notes.map(p => `<p>${esc(p)}</p>`).join('')}</div>
  </section>
  ${fitnessPrompt()}
  ${raceSoonCard()}
  ${weekCard()}
  ${checkin}
  ${installCard(true)}
  ${S.ic ? `<section class="card"><h3>Your watch</h3><p class="muted">Sends the next 14 days of sessions to intervals.icu, which puts them on your Garmin at its next sync.</p><button class="btn primary" data-act="send">Send the next 14 days to my watch</button></section>`
    : `<section class="card"><h3>Connect your watch</h3><p class="muted">Add your intervals.icu key on this device to check runs automatically and send workouts to your Garmin.</p><button class="btn primary" data-act="connect">Connect intervals.icu</button></section>`}`;
}

// ---------- Plan ----------
function viewPlan() {
  const { ss, results, targets } = computed();
  const plan = D().plan, today = todayYmd(), cw = weekOf(today);
  if (!S.openWeeks.size) S.openWeeks.add(Math.min(Math.max(cw, 1), plan.weeks.length));
  const byWeek = new Map(plan.weeks.map(w => [w.n, []]));
  ss.forEach(s => { const n = weekOf(s.date); if (!byWeek.has(n)) byWeek.set(n, []); byWeek.get(n).push(s); });
  const meta = new Map(plan.weeks.map(w => [w.n, w]));
  const weeks = [...byWeek.entries()].sort((a, b) => a[0] - b[0]).map(([n, list]) => {
    const w = meta.get(n) || { n, phase: '', focus: '' };
    list.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
    const items = list.map(s => {
      const r = results[s.id] || { status: 'none' }, auto = r.status !== 'none', moved = s.date !== s.date0;
      const box = s.kind === 'rest' || (s.off && !auto) ? '<span class="nobox"></span>' : auto ? `<input type="checkbox" checked disabled title="Logged from your watch">` : `<input type="checkbox" data-act="tick" data-id="${s.id}" ${D().prog.ticks[s.id] ? 'checked' : ''} aria-label="Done">`;
      return `<li class="${s.kind}${s.date === today ? ' today' : ''}${s.off && !auto ? ' off' : ''}">${box}<span class="d"${moved ? ` title="Moved from ${fmtDay(s.date0)}"` : ''}>${DAYS[dayIndex(s.date)]}${moved ? ' ⇄' : ''}</span>
        <span class="t">${s.off && !auto ? `<span class="offtag">Off · ${OFF_LABEL[s.off] || s.off}</span>` : ''}${esc(sessionText(s, targets))}${s.check && (s.check.type === 'easy' || s.check.type === 'long') ? ` <span class="cap">under ${capFor(s.date, s.check.type)} bpm</span>` : ''}${auto ? `<span class="res ${r.status}">${statusWord[r.status] || ''} ${esc(r.line)}</span>` : ''}${(D().prog.lifts || {})[s.id] ? `<span class="res">Logged: ${esc((D().prog.lifts[s.id].items || []).map(it => it.ex + ' ' + setsText(it.sets)).slice(0, 2).join('; '))}${(D().prog.lifts[s.id].items || []).length > 2 ? '…' : ''}</span>` : ''}${(D().prog.fuel || {})[s.id] ? `<span class="res">Fuel: ${esc(D().prog.fuel[s.id].during || D().prog.fuel[s.id].before || '')} · gut ${D().prog.fuel[s.id].gut || '–'}</span>` : ''}</span>
        <button class="icon" data-act="edit" data-id="${s.id}" aria-label="Edit or move">⋯</button></li>`;
    }).join('');
    const work = list.filter(s => s.kind !== 'rest' && !(s.off && results[s.id].status === 'none'));
    const done = work.filter(s => (results[s.id] && results[s.id].status !== 'none') || D().prog.ticks[s.id]).length;
    const key = work.filter(s => s.check && s.check.pace && results[s.id] && results[s.id].status !== 'none');
    const start = addDays(plan.start, (n - 1) * 7);
    return `<details class="week${n === cw ? ' now' : ''}" data-n="${n}" ${S.openWeeks.has(n) ? 'open' : ''}><summary><span class="wn">${String(n).padStart(2, '0')}</span><span class="wt"><b>${esc(w.phase || 'Week ' + n)}${n === cw ? ' · this week' : ''}</b><span>${fmtDay(start, { day: 'numeric', month: 'short' })} – ${fmtDay(addDays(start, 6), { day: 'numeric', month: 'short' })}</span></span><span class="ws">${done}/${work.length}</span></summary>
      <div class="body">${key.length ? `<p class="wsum">${key.filter(s => results[s.id].status === 'hit').length} of ${key.length} key sessions on target</p>` : ''}${w.focus ? `<p class="focus">${esc(w.focus)}</p>` : ''}<ul class="sess">${items}</ul><button class="btn link small addsess" data-act="add-session" data-date="${start < today && today <= addDays(start, 6) ? today : start}">+ Add a session to this week</button></div></details>`;
  }).join('');
  const all = ss.filter(s => s.kind !== 'rest' && !(s.off && results[s.id].status === 'none')), doneAll = all.filter(s => (results[s.id] && results[s.id].status !== 'none') || D().prog.ticks[s.id]).length;
  return `<section><p class="eyebrow">${esc(plan.source === 'generated' ? 'Built for you' : 'Uploaded plan')}</p><h1>${esc(plan.name)}</h1>
    <div class="progress"><span>${doneAll} of ${all.length} sessions done</span><div class="bar"><i style="width:${all.length ? doneAll / all.length * 100 : 0}%"></i></div></div></section>
    ${timeOffCard()}
    ${racesCard()}
    <p class="note">Tap ⋯ on any session to change it, move it or delete it.</p>
    <div class="weeks">${weeks}</div>`;
}

// ---------- Progress ----------
function viewProgress() {
  const { ss, results } = computed();
  const today = todayYmd(), plan = D().plan;
  if (!S.ic && !S.acts.length) return `<section><h1>Progress</h1><p class="muted">Connect intervals.icu to see your running, easy-run heart rate and key sessions here.</p><button class="btn primary" data-act="connect">Connect intervals.icu</button></section>`;
  const runs = S.acts.filter(a => /Run/i.test(a.type));
  const fitHtml = fitnessCard();
  const km = (from, to = today) => runs.filter(a => a.date > from && a.date <= to).reduce((x, a) => x + (a.distanceKm || 0), 0);
  const wk7 = km(addDays(today, -7)), avg4 = km(addDays(today, -28)) / 4;
  const easy = ss.filter(s => s.check && (s.check.type === 'easy' || s.check.type === 'long') && ['hit', 'close', 'miss'].includes(results[s.id].status));
  const easyOk = easy.filter(s => results[s.id].status === 'hit').length;
  const key = ss.filter(s => s.check && s.check.pace && ['hit', 'close', 'miss'].includes(results[s.id].status));
  const keyOk = key.filter(s => results[s.id].status === 'hit').length;
  const w = S.wellness, last = n => w.filter(x => x.date > addDays(today, -n));
  const avg = (a, k) => { const v = a.map(x => x[k]).filter(x => x != null); return v.length ? v.reduce((x, y) => x + y, 0) / v.length : null; };
  const typed = Object.entries(D().prog.checkins || {}).filter(([d, c]) => d > addDays(today, -7) && c.bb != null).map(([, c]) => ({ bodyBattery: c.bb }));
  const b7 = avg([...last(7), ...typed], 'bodyBattery');
  const r7 = avg(last(7), 'restingHR'), r28 = avg(last(28), 'restingHR'), s7 = avg(last(7), 'sleepHours');
  const row = (k, v, sub = '', cls = '') => `<div class="row"><dt>${k}</dt><dd class="${cls}">${v}${sub ? `<small>${sub}</small>` : ''}</dd></div>`;
  const recent = [...S.acts].sort((a, b) => (b.start || '').localeCompare(a.start || '')).slice(0, 10);
  return `<section><h1>Progress</h1></section>
  ${fitHtml}
  <section class="card"><h3>Training</h3><dl class="stats">
    ${row('Last 7 days', wk7.toFixed(1) + ' km', `4-week average ${avg4.toFixed(1)} km`)}
    ${row(`Easy runs under ${cap()} bpm`, easy.length ? `${easyOk} of ${easy.length}` : '–', easy.length && easyOk < easy.length ? 'Slow down on easy days' : '', easy.length && easyOk < easy.length ? 'warn' : 'ok')}
    ${row('Key sessions on target', key.length ? `${keyOk} of ${key.length}` : '–', 'Intervals and tempos, checked lap by lap')}
  </dl></section>
  <section class="card"><h3>Recovery</h3><dl class="stats">
    ${row('Resting HR, 7 days', r7 ? Math.round(r7) + ' bpm' : '–', r28 ? `28-day ${Math.round(r28)}` : '', r7 && r28 && r7 - r28 >= 3 ? 'warn' : 'ok')}
    ${row('Sleep, 7 days', s7 ? s7.toFixed(1) + ' h' : '–', 'Aim for 7–9', s7 && s7 < 7 ? 'warn' : 'ok')}
    ${row('Body Battery, 7 days', b7 != null ? Math.round(b7) : '–', b7 == null ? 'Add it in Today’s check-in' : 'Morning level', b7 != null && b7 < 50 ? 'warn' : 'ok')}
  </dl></section>
  ${(plan.races || []).length ? `<section class="card"><h3>Races</h3><dl class="stats">${plan.races.map(r => row(esc(r.name), r.date < today ? 'Done' : daysBetween(today, r.date) + ' days', fmtDay(r.date, { day: 'numeric', month: 'short', year: 'numeric' }) + (r.goal ? ' · goal ' + esc(r.goal) : '') + (r.priority === 'B' ? ' · tune-up' : ''))).join('')}</dl></section>` : ''}
  ${(() => {
    const ws = Array.from({ length: 6 }, (_, k) => addDays(mondayOf(today), -7 * k)).filter(x => x >= plan.start);
    const rows = ws.map(x => ({ x, w: weekSummary({ ss, results, acts: S.acts, ticks: D().prog.ticks, weekStart: x }) })).filter(r => r.w.planned);
    return rows.length ? `<section class="card"><h3>Weeks</h3><div class="tbl"><table><thead><tr><th>Week of</th><th>km</th><th>Done</th><th>Key</th><th>Easy</th></tr></thead><tbody>${rows.map(({ x, w }) => `<tr><td>${fmtDay(x, { day: 'numeric', month: 'short' })}${x === mondayOf(today) ? ' <small>(this week)</small>' : ''}</td><td class="mono">${w.km}</td><td class="mono">${w.done}/${w.planned}</td><td class="mono">${w.keyN ? w.keyHit + '/' + w.keyN : '–'}</td><td class="mono">${w.easyN ? w.easyOk + '/' + w.easyN : '–'}</td></tr>`).join('')}</tbody></table></div></section>` : '';
  })()}
  ${(() => {
    const lp = liftProgress(D().prog.lifts);
    return lp.length ? `<section class="card"><h3>Strength</h3><dl class="stats">${lp.slice(0, 12).map(e => `<div class="row"><dt>${esc(e.ex)}</dt><dd>${esc(setsText(e.lastSets))}<small>${e.count} session${e.count > 1 ? 's' : ''}${e.change != null ? ` · ${e.change >= 0 ? '+' : ''}${e.change}% since the first` : ''}</small></dd></div>`).join('')}</dl></section>` : '';
  })()}
  ${(() => {
    const fl = fuelLessons(D().prog.fuel).all;
    return fl.length ? `<section class="card"><h3>Fuelling</h3><ul class="recent">${fl.slice(0, 8).map(f => `<li><span class="mono">${fmtDay(f.date, { day: 'numeric', month: 'short' })}</span><span>${esc([f.before, f.during].filter(Boolean).join(' · ') || f.title)}</span><span class="gut ${f.gut}">${{ good: 'Good', ok: 'OK', bad: 'Bad' }[f.gut]}</span></li>`).join('')}</ul></section>` : '';
  })()}
  <section class="card"><h3>Recent activities</h3><ul class="recent">${recent.map(a => `<li><span class="mono">${fmtDay(a.date, { day: 'numeric', month: 'short' })}</span><span>${esc(actLabel(a))}</span><span class="mono">${a.avgHR ? a.avgHR + ' bpm' : ''}</span></li>`).join('') || '<li class="muted">No activities yet.</li>'}</ul></section>`;
}

// ---------- Settings ----------
// ---------- appearance ----------
function theme() { try { const t = localStorage.getItem('splits.theme'); return t === 'light' || t === 'dark' ? t : 'auto'; } catch (e) { return 'auto'; } }
function applyTheme() {
  const t = theme(), root = document.documentElement;
  if (t === 'auto') delete root.dataset.theme; else root.dataset.theme = t;
  const dark = t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = dark ? '#121417' : '#F2F3EF';
}
function setTheme(t) { try { if (t === 'auto') localStorage.removeItem('splits.theme'); else localStorage.setItem('splits.theme', t); } catch (e) {} applyTheme(); }
applyTheme();
try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme); } catch (e) {}

function viewSettings() {
  const p = D().profile || {}, plan = D().plan, k = S.keys;
  const computedCap = easyCapFrom(p.restHR, p.maxHR || maxFromAge(p.age, p.sex));
  return `<section><h1>Settings</h1></section>
  <section class="card"><h3>Heart rate</h3>
    <form class="form" data-form="hr">
      <div class="row2">${field('Resting HR', num('restHR', p.restHR || ''))}${field('Max HR', num('maxHR', p.maxHR || '', `placeholder="${maxFromAge(p.age, p.sex) || ''}"`))}</div>
      <div class="row2">${field('Easy-run cap (bpm)', num('easyCap', cap()), `70% of your heart rate reserve is ${computedCap} bpm.`)}${field('Long-run cap (bpm)', num('longCap', longCap() || '', 'placeholder="Same as easy"'), 'Long runs drift up; blank uses the easy cap.')}</div>
      <div class="actions left"><button class="btn primary">Save</button></div>
    </form></section>
  ${p.sex === 'female' ? `<section class="card"><h3>Cycle</h3><form class="form" data-form="cycle">${cycleFields(cycleForm()).replace('<fieldset class="racerow"><legend>Cycle (optional)</legend>', '<div class="form">').replace('</fieldset>', '</div>')}<div class="actions left"><button class="btn primary">Save</button></div></form></section>` : ''}
  <section class="card"><h3>intervals.icu on this device</h3>
    ${k ? `<p class="muted">Connected${k.athleteId && k.athleteId !== '0' ? ' as athlete ' + esc(k.athleteId) : ''}. The key is stored only on this device.</p><div class="actions left"><button class="btn" data-act="connect">Change key</button><button class="btn" data-act="disconnect">Remove from this device</button></div>`
      : `<p class="muted">Not connected on this device.</p><button class="btn primary" data-act="connect">Connect intervals.icu</button>`}
  </section>
  <section class="card"><h3>Plan</h3>
    <p class="muted">${esc(plan.name)} · ${plan.weeks.length} weeks from ${fmtDay(plan.start, { day: 'numeric', month: 'short', year: 'numeric' })}</p>
    <div class="actions left"><button class="btn" data-act="rename">Rename</button><button class="btn" data-act="export">Download as JSON</button><button class="btn" data-act="replace">New or uploaded plan</button><button class="btn" data-act="profile">Edit running profile</button></div>
  </section>
  <section class="card"><h3>Appearance</h3>
    <div class="seg">${[['auto', 'Match phone'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => `<button type="button" class="chip${theme() === v ? ' on' : ''}" data-act="theme" data-theme="${v}">${l}</button>`).join('')}</div>
  </section>
  ${installCard(false)}
  <section class="card whatsnew"><h3>What’s new</h3>
    ${CHANGES.map((c, i) => `<details ${i === 0 ? 'open' : ''}><summary><b>Version ${c.version}</b> <span class="mono">${fmtDay(c.date, { day: 'numeric', month: 'short', year: 'numeric' })}</span></summary><ul>${c.items.map(x => `<li>${esc(x)}</li>`).join('')}</ul></details>`).join('')}
  </section>
  <section class="card"><h3>Account</h3>
    <p class="muted">${S.local ? 'Using Splits on this device only, without an account.' : `Signed in as ${esc(S.user.email)}.`}</p>
    <div class="actions left">${S.local ? (S.fb ? '<button class="btn" data-act="leave-local">Sign in with Google instead</button>' : '') : '<button class="btn" data-act="signout">Sign out</button>'}<button class="btn danger" data-act="wipe">Delete my data</button></div>
  </section>
  <p class="note center">Splits ${VERSION} · build ${BUILD === '__BUILD__' ? 'local' : BUILD} <button class="btn link small" data-act="check-update">Check for updates</button><br>Not medical advice: check with a doctor if you have an injury or a heart condition.</p>`;
}

// ---------- move dialog ----------
// ---------- editing the plan ----------
// The plan is the athlete's own copy: sessions can be changed, added and deleted, and races added or updated.
function savePlan(mutate) {
  const p = JSON.parse(JSON.stringify(D().plan));
  mutate(p);
  syncWatchSoon();
  p.weeks = p.weeks.filter(w => w.sessions.length).sort((a, b) => a.n - b.n);
  p.races = (p.races || []).sort((a, b) => a.date < b.date ? -1 : 1);
  S.store.save({ plan: p });
}
function findSession(p, id) {
  for (const w of p.weeks) { const i = w.sessions.findIndex(x => x.id === id); if (i >= 0) return { w, i, s: w.sessions[i] }; }
  return null;
}
function weekFor(p, date) {
  const n = Math.floor(daysBetween(p.start, date) / 7) + 1;
  let w = p.weeks.find(x => x.n === n);
  if (!w) { w = { n, phase: '', focus: '', sessions: [] }; p.weeks.push(w); }
  return w;
}
function forgetProgress(ids) {
  const prog = JSON.parse(JSON.stringify(D().prog));
  for (const k of ['moves', 'ticks', 'swaps', 'eases']) for (const id of ids) if (prog[k]) delete prog[k][id];
  S.store.save({ prog });
}
const newId = prefix => `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const KIND_LABELS = [['run', 'Run'], ['strength', 'Strength'], ['hybrid', 'Hybrid / gym'], ['race', 'Race'], ['rest', 'Rest']];
const CHECK_LABELS = [['', 'No check'], ['easy', 'Easy run (heart rate cap)'], ['long', 'Long run (heart rate cap)'], ['prog', 'Long run with a faster section'], ['reps', 'Intervals or hill reps'], ['tempo', 'Tempo (minutes at a pace)'], ['tt', 'Time trial'], ['race', 'Race']];

function openEditor(id, newDate) {
  const plan = D().plan, isNew = !id;
  const cur = isNew ? null : sessions().find(x => x.id === id);
  if (!isNew && !cur) return;
  const raw = isNew ? { kind: 'run', title: '', details: '', check: { type: 'easy' } } : findSession(plan, id).s;
  const c = raw.check || {};
  const date = isNew ? newDate : cur.date;
  const opt = (list, v) => list.map(([k, l]) => `<option value="${k}" ${String(k) === String(v ?? '') ? 'selected' : ''}>${esc(l)}</option>`).join('');
  const dlg = document.createElement('dialog');
  dlg.className = 'sheetdlg';
  dlg.innerHTML = `<form method="dialog" class="form" novalidate>
    <h3>${isNew ? 'Add a session' : 'Edit session'}</h3>
    ${!isNew ? whyHtml(cur) : ''}
    ${!isNew && (raw.kind === 'strength' || needsFuel(cur)) ? `<div class="actions left">${raw.kind === 'strength' ? `<button type="button" class="btn small" data-open="lifts">Log sets</button>` : ''}${needsFuel(cur) ? `<button type="button" class="btn small" data-open="fuel">Fuelling log</button>` : ''}</div>` : ''}
    <div class="row2">${field('Date', `<input type="date" name="date" value="${date}" min="${plan.start}">`, !isNew && cur.date !== cur.date0 ? `Planned for ${fmtDay(cur.date0, { weekday: 'short', day: 'numeric', month: 'short' })}` : '')}${field('Type', `<select name="kind">${opt(KIND_LABELS, raw.kind)}</select>`)}</div>
    ${field('What to do', `<input name="title" value="${esc(raw.title)}" placeholder="e.g. 6 × 800 m at {p}, 75 s jog">`, 'Write {p} where the target pace should show.')}
    ${field('How it’s checked', `<select name="check">${opt(CHECK_LABELS, c.type || '')}</select>`)}
    <div class="row2" data-for="reps">${field('Reps', num('n', c.n || ''))}${field('Rep distance (m)', num('dist', c.type === 'reps' ? c.dist || '' : ''), 'Or leave blank and give a time.')}</div>
    <div data-for="reps">${field('Or rep time (seconds)', num('sec', c.type === 'reps' ? c.sec || '' : '', 'placeholder="e.g. 180 for 3 min"'), 'For reps like 5 × 3 min.')}</div>
    <div class="row2" data-for="prog">${field('Total km', num('km', c.km || ''))}${field('Fast km (per block)', num('fast', c.fast || ''))}</div>
    <div class="row2" data-for="prog">${field('Blocks', num('pblocks', c.blocks || 1, 'min="1" max="6"'), 'With 1 km easy between.')}${field('Easy km at the end', num('after', c.after || 0, 'min="0"'))}</div>
    <div class="row2" data-for="reps tempo prog">${field('Pace per km', `<input name="pace" value="${c.pace ? pace(c.pace) : ''}" placeholder="4:05" inputmode="numeric">`, 'Leave blank for timed reps run by effort, like hill reps.')}<span data-for="reps">${field('Recovery', `<input name="rest" value="${esc(c.rest || '')}" placeholder="90 s jog">`)}</span><span data-for="tempo">${field('Minutes at pace', num('min', c.min || ''))}</span></div>
    <div data-for="tempo">${field('Blocks', num('blocks', c.blocks || 1, 'min="1" max="6"'), 'For example 2 for 2 × 15 min.')}</div>
    <div data-for="tt race">${field('Distance (m)', num('rdist', (c.type === 'tt' || c.type === 'race') ? c.dist || '' : ''))}</div>
    <div class="row2" data-for="reps tempo tt">${field('Warm-up', `<input name="wu" value="${esc(legTxt(c.wu) || '')}" placeholder="15 min">`)}${field('Cool-down', `<input name="cd" value="${esc(legTxt(c.cd) || '')}" placeholder="10 min">`)}</div>
    <p class="note" data-for="reps tempo tt">Minutes or kilometres, like “20 min” or “4 km”. Blank uses 15 min and 10 min.</p>
    ${field('Notes', `<textarea name="details" rows="2">${esc(raw.details || '')}</textarea>`)}
    <p class="err" hidden></p>
    <div class="actions">${!isNew ? '<button value="delete" class="btn danger" formnovalidate>Delete</button>' : ''}${!isNew && cur.date !== cur.date0 ? '<button value="reset" class="btn">Back to planned day</button>' : ''}<button value="cancel" class="btn" formnovalidate>Cancel</button><button value="save" class="btn primary">Save</button></div>
  </form>`;
  document.body.appendChild(dlg);
  const form = dlg.querySelector('form');
  form.addEventListener('click', e => { const o = e.target.closest('[data-open]'); if (!o) return; dlg.close('cancel'); setTimeout(() => o.dataset.open === 'lifts' ? openLifts(id) : openFuel(id), 50); });
  const show = () => { const t = form.check.value; form.querySelectorAll('[data-for]').forEach(el => { el.hidden = !el.dataset.for.split(' ').includes(t); }); };
  form.check.addEventListener('change', show);
  form.kind.addEventListener('change', () => { if (form.kind.value === 'race') form.check.value = 'race'; if (form.kind.value === 'rest' || form.kind.value === 'strength') form.check.value = ''; show(); });
  show();
  // validate before closing on Save
  form.addEventListener('submit', e => {
    if (e.submitter && e.submitter.value === 'save') {
      const msg = validate(form);
      if (msg) { e.preventDefault(); const el = form.querySelector('.err'); el.textContent = msg; el.hidden = false; }
    }
  });
  dlg.addEventListener('close', () => {
    const v = dlg.returnValue, f = Object.fromEntries(new FormData(form).entries());
    dlg.remove();
    if (v === 'reset') { syncWatchSoon(); const m = { ...D().prog.moves }; delete m[id]; S.store.save({ prog: { ...D().prog, moves: m } }); render(); return toast('Moved back to its planned day.'); }
    if (v === 'delete') {
      if (!confirm('Delete this session from your plan?')) return;
      savePlan(p => { const hit = findSession(p, id); if (hit) hit.w.sessions.splice(hit.i, 1); p.races = (p.races || []).filter(r => r.sid !== id); });
      forgetProgress([id]); render(); return toast('Session deleted.');
    }
    if (v !== 'save') return;
    const check = checkFrom(f);
    const body = { kind: f.kind, title: f.title.trim() || (f.kind === 'rest' ? 'Rest' : 'Session'), details: f.details.trim(), check: check || undefined };
    if (isNew) {
      savePlan(p => { weekFor(p, f.date).sessions.push({ id: newId('custom'), date: f.date, ...body }); });
    } else {
      savePlan(p => { const hit = findSession(p, id); if (hit) { Object.assign(hit.s, body); if (!check) delete hit.s.check; } });
      const prog = JSON.parse(JSON.stringify(D().prog));
      if (f.date === cur.date0) delete prog.moves[id]; else prog.moves[id] = f.date;
      if (prog.swaps) delete prog.swaps[id];
      if (prog.eases) delete prog.eases[id];
      S.store.save({ prog });
    }
    render();
    toast(`${isNew ? 'Session added' : 'Saved'}.`);
  });
  dlg.showModal();
}
function validate(form) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date.value)) return 'Choose a date.';
  if (form.date.value < D().plan.start) return 'The date is before your plan starts.';
  const t = form.check.value;
  if (t === 'reps' && !(+form.n.value > 0 && (+form.dist.value > 0 || +form.sec.value > 0))) return 'Intervals need the number of reps and a rep distance or rep time.';
  if (t === 'reps' && +form.dist.value > 0 && !parsePace(form.pace.value)) return 'Reps by distance need a pace like 4:05. Timed reps can be by effort.';
  for (const k of ['wu', 'cd']) if (['reps', 'tempo', 'tt'].includes(t) && form[k].value.trim() && !normLeg(form[k].value)) return 'Write the warm-up and cool-down like “20 min” or “4 km”.';
  if (t === 'prog' && !(+form.km.value > 0 && +form.fast.value > 0 && parsePace(form.pace.value))) return 'Give the total km, the fast km and a pace like 4:20.';
  if (t === 'tempo' && !(+form.min.value > 0 && parsePace(form.pace.value))) return 'A tempo needs the minutes at pace and a pace like 4:20.';
  return '';
}
const legTxt = v => !v ? '' : v.endsWith('km') ? v.replace('km', ' km') : v.replace(/m$/, ' min');
function checkFrom(f) {
  const c = checkBase(f);
  if (c && ['reps', 'tempo', 'tt'].includes(c.type)) for (const k of ['wu', 'cd']) { const v = normLeg(f[k]); if (v) c[k] = v; }
  return c;
}
function checkBase(f) {
  const t = f.check;
  if (!t) return null;
  if (t === 'reps') { const pc = parsePace(f.pace); return { type: 'reps', n: +f.n, ...(+f.dist > 0 ? { dist: +f.dist } : { sec: +f.sec }), ...(pc ? { pace: pc } : {}), rest: f.rest.trim() || '90 s jog', cat: 'int' }; }
  if (t === 'prog') return { type: 'prog', km: +f.km, fast: +f.fast, pace: parsePace(f.pace), blocks: Math.max(1, +f.pblocks || 1), gap: 1, after: +f.after || 0 };
  if (t === 'tempo') return { type: 'tempo', min: +f.min, pace: parsePace(f.pace), blocks: Math.max(1, +f.blocks || 1), cat: 'tempo' };
  if (t === 'tt' || t === 'race') return { type: t, dist: +f.rdist || null };
  return { type: t };
}

// ---------- time off (sick, injured, away) ----------
const isKeySession = s => s && s.check && ['reps', 'tempo', 'prog', 'tt'].includes(s.check.type);
function timeOffCard() {
  const list = (D().prog.timeoff || []).filter(t => t.days.some(d => d >= addDays(todayYmd(), -28)));
  if (!list.length) return `<section class="card"><div class="row-between"><h3>Time off</h3><button class="btn small" data-act="timeoff">+ Add</button></div><p class="muted">Sick, injured or away? Mark the days and choose how the plan carries on.</p></section>`;
  const mode = { keep: 'plan kept as it is', ease: 'easing back in', catchup: 'catching up' };
  return `<section class="card"><div class="row-between"><h3>Time off</h3><button class="btn small" data-act="timeoff">+ Add</button></div>
    <ul class="racelist">${list.map(t => `<li><span class="mono">${fmtDay(t.days[0], { day: 'numeric', month: 'short' })}</span><span><b>${t.days.length} day${t.days.length > 1 ? 's' : ''}, ${t.reason}</b><small>${mode[t.mode]}${t.note ? ' · ' + esc(t.note) : ''}</small></span><button class="icon" data-act="undo-timeoff" data-key="${t.key}" aria-label="Remove this time off">✕</button></li>`).join('')}</ul></section>`;
}

function openTimeOff() {
  const today = todayYmd(), off = offMap();
  const days = Array.from({ length: 20 }, (_, i) => addDays(today, i - 6));
  const sel = new Set(days.filter(d => d >= today && off[d]).length ? [] : [today]);
  const dlg = document.createElement('dialog');
  dlg.className = 'sheetdlg';
  const chip = d => `<button type="button" class="chip daychip${sel.has(d) ? ' on' : ''}${off[d] ? ' taken' : ''}" data-day="${d}" ${off[d] ? 'disabled title="Already marked as time off"' : ''}><small>${DAYS[dayIndex(d)]}</small>${fmtDay(d, { day: 'numeric' })}${d === today ? '<i>today</i>' : ''}</button>`;
  dlg.innerHTML = `<form method="dialog" class="form" novalidate><h3>Time off</h3>
    ${field('Why', `<select name="reason"><option value="sick">Sick</option><option value="injured">Injured</option><option value="away">Away or busy</option></select>`)}
    <div><p class="mini">Days off (tap to select)</p>
      <div class="chips quick"><button type="button" class="btn small" data-q="today">Today</button><button type="button" class="btn small" data-q="3">Next 3 days</button><button type="button" class="btn small" data-q="week">Rest of this week</button><button type="button" class="btn small" data-q="none">Clear</button></div>
      <div class="daygrid">${days.map(chip).join('')}</div><p class="note" data-count></p></div>
    <fieldset class="modes"><legend class="mini">Then</legend>
      <label class="check"><input type="radio" name="mode" value="ease" checked><span><b>Ease back in</b> <small>(recommended)</small><br><small>The first days back are lighter: fewer reps, a slower pace, shorter long runs.</small></span></label>
      <label class="check"><input type="radio" name="mode" value="keep"><span><b>Keep the plan as it is</b><br><small>Skip these days and carry on with the plan.</small></span></label>
      <label class="check"><input type="radio" name="mode" value="catchup"><span><b>Catch up</b><br><small>Fit the key sessions you missed into the next 10 days, in place of easy runs, never two hard days in a row.</small></span></label>
    </fieldset>
    <p class="warn" data-warn hidden>After an illness, catching up raises the risk of relapse or injury: a few days off costs very little fitness. If you had a fever or chest symptoms, choose Ease back in.</p>
    <p class="err" hidden></p>
    <div class="actions"><button value="cancel" class="btn" formnovalidate>Cancel</button><button value="save" class="btn primary">Save</button></div></form>`;
  document.body.appendChild(dlg);
  const form = dlg.querySelector('form');
  const sync = () => {
    form.querySelectorAll('.daychip').forEach(b => b.classList.toggle('on', sel.has(b.dataset.day)));
    form.querySelector('[data-count]').textContent = sel.size ? `${sel.size} day${sel.size > 1 ? 's' : ''} selected` : 'No days selected';
    form.querySelector('[data-warn]').hidden = !(form.mode.value === 'catchup' && form.reason.value !== 'away');
  };
  form.addEventListener('click', e => {
    const d = e.target.closest('.daychip'); if (d && !d.disabled) { sel.has(d.dataset.day) ? sel.delete(d.dataset.day) : sel.add(d.dataset.day); sync(); return; }
    const q = e.target.closest('[data-q]'); if (!q) return;
    sel.clear();
    const add = n => { for (let i = 0; i < n; i++) { const x = addDays(today, i); if (!off[x]) sel.add(x); } };
    if (q.dataset.q === 'today') add(1); else if (q.dataset.q === '3') add(3); else if (q.dataset.q === 'week') add(7 - dayIndex(today));
    sync();
  });
  form.addEventListener('change', e => { if (e.target.name === 'reason') form.mode.value = e.target.value === 'away' ? 'keep' : 'ease'; sync(); });
  form.addEventListener('submit', e => { if (e.submitter && e.submitter.value === 'save' && !sel.size) { e.preventDefault(); const el = form.querySelector('.err'); el.textContent = 'Select at least one day.'; el.hidden = false; } });
  sync();
  dlg.addEventListener('close', () => {
    const v = dlg.returnValue, reason = form.reason.value, mode = form.mode.value;
    dlg.remove();
    if (v === 'save' && sel.size) applyTimeOff([...sel].sort(), reason, mode);
  });
  dlg.showModal();
}

function applyTimeOff(days, reason, mode) {
  const prog = JSON.parse(JSON.stringify(D().prog));
  prog.timeoff = prog.timeoff || []; prog.eases = prog.eases || {};
  const rec = { key: Date.now().toString(36), days, reason, mode, moves: {}, eases: [], skips: [], note: '' };
  const today = todayYmd(), last = days[days.length - 1];
  const back = last >= today ? addDays(last, 1) : today;
  // the plan as it will be with these days off
  const offNow = { ...offMap() }; days.forEach(d => { offNow[d] = reason; });
  const ss = sessions().map(s => ({ ...s, off: s.kind !== 'rest' && s.kind !== 'race' && offNow[s.date] ? reason : s.off }));
  const races = (D().plan.races || []).map(r => r.date);
  const ease = (from, n) => {
    for (const s of ss) if (!s.off && s.date >= from && s.date < addDays(from, n) && s.check && (isKeySession(s) || s.check.type === 'long') && s.check.type !== 'tt' && !prog.eases[s.id]) { prog.eases[s.id] = true; rec.eases.push(s.id); }
  };
  if (mode === 'ease') {
    const n = Math.min(7, Math.max(3, days.length + 1));
    ease(back, n);
    rec.note = rec.eases.length ? `${rec.eases.length} session${rec.eases.length === 1 ? '' : 's'} lighter over the next ${n} days` : `nothing hard in the next ${n} days, so nothing to lighten`;
  } else if (mode === 'catchup') {
    const start = reason === 'away' ? back : addDays(back, 2);
    if (reason !== 'away') ease(back, 2);
    const missed = ss.filter(s => s.off && days.includes(s.date) && isKeySession(s)).sort((a, b) => a.date < b.date ? -1 : 1);
    const dateOf = id => rec.moves[id] || (ss.find(x => x.id === id) || {}).date;
    const hardOn = d => ss.some(x => !x.off && !rec.skips.includes(x.id) && dateOf(x.id) === d && (isKeySession(x) || x.kind === 'race' || (x.check && x.check.type === 'long')));
    let fitted = 0;
    for (const m of missed) {
      for (let i = 0; i < 10; i++) {
        const d = addDays(start, i);
        if (races.some(r => r >= d && r <= addDays(d, 2))) continue;
        const here = ss.filter(x => !x.off && !rec.skips.includes(x.id) && dateOf(x.id) === d && x.kind !== 'rest');
        if (here.some(x => isKeySession(x) || x.kind === 'race' || (x.check && x.check.type === 'long'))) continue;
        if (hardOn(addDays(d, -1)) || hardOn(addDays(d, 1))) continue;
        rec.moves[m.id] = prog.moves[m.id] || null; // remember where it was, for undo
        prog.moves[m.id] = d;
        const easyRun = here.find(x => x.kind === 'run' && x.check && x.check.type === 'easy');
        if (easyRun) rec.skips.push(easyRun.id);
        m.off = null; fitted++;
        rec.moves[m.id] = { prev: rec.moves[m.id], to: d };
        break;
      }
    }
    rec.note = missed.length ? `${fitted} of ${missed.length} key session${missed.length > 1 ? 's' : ''} fitted back in` : 'no key sessions were missed';
  }
  prog.timeoff.push(rec);
  S.store.save({ prog });
  syncWatchSoon(); render();
  toast(`${days.length} day${days.length > 1 ? 's' : ''} off saved${rec.note ? ': ' + rec.note : ''}.`);
}

function undoTimeOff(key) {
  const prog = JSON.parse(JSON.stringify(D().prog));
  const rec = (prog.timeoff || []).find(t => t.key === key); if (!rec) return;
  for (const id of rec.eases || []) delete prog.eases[id];
  for (const [id, mv] of Object.entries(rec.moves || {})) { if (mv && mv.prev) prog.moves[id] = mv.prev; else delete prog.moves[id]; }
  prog.timeoff = prog.timeoff.filter(t => t.key !== key);
  S.store.save({ prog });
  syncWatchSoon(); render(); toast('Time off removed; the plan is back as it was.');
}

// ---------- race-day pacing ----------
function pacingFor(r) { return r && r.distanceKm && r.goal && parseTime(r.goal) ? racePacing({ km: r.distanceKm, goalSec: parseTime(r.goal), hilly: !!r.hilly, course: r.course || null }) : null; }
function profileSvg(rows) {
  const e = rows.map(r => r.ele).filter(x => x != null); if (e.length < 2) return '';
  const lo = Math.min(...e), hi = Math.max(...e), W = 320, H = 70, n = rows.length;
  const pts = rows.map((r, i) => `${(i / (n - 1) * W).toFixed(1)},${(H - 4 - ((r.ele ?? lo) - lo) / Math.max(1, hi - lo) * (H - 12)).toFixed(1)}`).join(' ');
  return `<svg class="profile" viewBox="0 0 ${W} ${H}" role="img" aria-label="Course profile, ${lo} to ${hi} m"><polyline points="0,${H} ${pts} ${W},${H}" class="pf"/><polyline points="${pts}" class="pl"/><text x="2" y="10">${hi} m</text><text x="${W - 2}" y="${H - 8}" text-anchor="end">${lo} m</text></svg>`;
}
function openPacing(i) {
  const r = D().plan.races[i], p = pacingFor(r); if (!p) return;
  const lessons = fuelLessons(D().prog.fuel);
  const dlg = document.createElement('dialog'); dlg.className = 'sheetdlg wide';
  const phase = { start: 'Start controlled', settle: 'Settle', push: 'Push' };
  dlg.innerHTML = `<form method="dialog" class="form"><h3>${esc(r.name)}: pacing</h3>
    <p class="muted">Goal ${esc(r.goal)} · average ${pace(p.avg)} /km${p.course ? ` · course +${p.course.up} m / −${p.course.down} m` : p.hilly ? ' · hilly' : ''}</p>
    ${p.course ? profileSvg(p.rows) : `<p class="note">${p.hilly ? 'Paces are averages. ' : ''}Add the course as a GPX file (⋯ on the race) for a target for every kilometre based on its hills.</p>`}
    <div class="tbl"><table><thead><tr><th>Km</th><th>Pace</th><th>Clock</th><th>${p.course ? 'Hills' : ''}</th></tr></thead><tbody>
      ${p.rows.map(x => `<tr class="${x.phase}"><td class="mono">${x.km}</td><td class="mono">${pace(x.pace)}</td><td class="mono">${fmtTime(x.time)}</td><td>${p.course ? `${x.up ? `<span class="up">+${x.up}</span>` : ''}${x.down ? ` <span class="down">−${x.down}</span>` : ''}` : phase[x.phase]}</td></tr>`).join('')}
    </tbody></table></div>
    ${p.hilly ? '<p class="note">On climbs hold the effort and let the pace drop; take it back on the way down. The clock time is what matters.</p>' : ''}
    <h3>Fuelling</h3>
    <p>${esc(p.fuel.before)}</p>
    ${p.fuel.during.length ? `<ul class="fuelplan">${p.fuel.during.map(x => `<li><b>${x.min} min</b>${x.km ? ` (about km ${x.km})` : ''}: ${esc(x.what)}</li>`).join('')}</ul>` : ''}
    <p class="note">${esc(p.fuel.drink)}</p>
    ${lessons.good.length || lessons.bad.length ? `<div class="lessons">${lessons.good.length ? `<p><b>Worked before:</b> ${lessons.good.map(f => esc([f.before, f.during].filter(Boolean).join('; '))).join(' · ')}</p>` : ''}${lessons.bad.length ? `<p><b>Didn’t sit well:</b> ${lessons.bad.map(f => esc([f.before, f.during].filter(Boolean).join('; '))).join(' · ')}</p>` : ''}</div>` : '<p class="note">Log your fuelling on long runs (Today → Log fuelling) and what worked will show here.</p>'}
    <div class="actions"><button value="close" class="btn primary">Done</button></div></form>`;
  document.body.appendChild(dlg); dlg.addEventListener('close', () => dlg.remove()); dlg.showModal();
}

// ---------- fuelling log ----------
function openFuel(id) {
  const s = sessions().find(x => x.id === id); if (!s) return;
  const f = (D().prog.fuel || {})[id] || {};
  const dlg = document.createElement('dialog'); dlg.className = 'sheetdlg';
  const gut = v => `<label class="chip${f.gut === v ? ' on' : ''}"><input type="radio" name="gut" value="${v}" ${f.gut === v ? 'checked' : ''} hidden>${{ good: 'Good', ok: 'OK', bad: 'Bad' }[v]}</label>`;
  dlg.innerHTML = `<form method="dialog" class="form"><h3>Fuelling</h3><p class="muted">${esc(sessionText(s, computed().targets))} · ${fmtDay(s.date)}</p>
    ${field('Before (and when)', `<input name="before" value="${esc(f.before || '')}" placeholder="e.g. oats and banana at 5:30">`)}
    ${field('During', `<input name="during" value="${esc(f.during || '')}" placeholder="e.g. 2 gels at 40 and 80 min, 500 ml water">`)}
    <div><p class="mini">How did your stomach feel?</p><div class="chips gutchips">${gut('good')}${gut('ok')}${gut('bad')}</div></div>
    ${field('Notes', `<textarea name="note" rows="2">${esc(f.note || '')}</textarea>`)}
    <div class="actions">${f.gut ? '<button value="delete" class="btn danger">Delete</button>' : ''}<button value="cancel" class="btn">Cancel</button><button value="save" class="btn primary">Save</button></div></form>`;
  document.body.appendChild(dlg);
  dlg.querySelector('form').addEventListener('change', e => { if (e.target.name === 'gut') dlg.querySelectorAll('.gutchips .chip').forEach(c => c.classList.toggle('on', c.querySelector('input').checked)); });
  dlg.addEventListener('close', () => {
    const v = dlg.returnValue, d = Object.fromEntries(new FormData(dlg.querySelector('form')).entries()); dlg.remove();
    const fuel = { ...(D().prog.fuel || {}) };
    if (v === 'delete') delete fuel[id];
    else if (v === 'save') fuel[id] = { date: s.date, title: s.title.replace('{p}', '').slice(0, 80), before: d.before.trim(), during: d.during.trim(), gut: d.gut || '', note: d.note.trim() };
    else return;
    S.store.save({ prog: { ...D().prog, fuel } }); render(); toast(v === 'delete' ? 'Deleted.' : 'Fuelling saved.');
  });
  dlg.showModal();
}

// ---------- strength log ----------
function openLifts(id) {
  const s = sessions().find(x => x.id === id); if (!s) return;
  const tpl = strengthTemplate(s.title);
  const saved = (D().prog.lifts || {})[id];
  const prev = lastLift(D().prog.lifts, tpl.key, s.date);
  let items = saved ? JSON.parse(JSON.stringify(saved.items)) : tpl.exercises.map(ex => ({ ex, sets: [{ reps: '', kg: '' }] }));
  const dlg = document.createElement('dialog'); dlg.className = 'sheetdlg wide';
  const draw = () => {
    dlg.innerHTML = `<form method="dialog" class="form" novalidate><h3>Log sets</h3><p class="muted">${esc(s.title)} · ${fmtDay(s.date)}</p>
      ${prev && !saved ? `<button type="button" class="btn small" data-a="same">Same as last time (${fmtDay(prev.date, { day: 'numeric', month: 'short' })})</button>` : ''}
      ${items.map((it, i) => {
        const last = prev && prev.items.find(x => x.ex === it.ex);
        return `<div class="liftex" data-i="${i}"><div class="row-between"><input class="exname" data-k="ex" value="${esc(it.ex)}" placeholder="Exercise"><button type="button" class="icon" data-a="rmex" aria-label="Remove exercise">✕</button></div>
        ${last ? `<p class="note">Last time: ${esc(setsText(last.sets))}</p>` : ''}
        <div class="sets">${it.sets.map((st, j) => `<div class="setrow" data-j="${j}"><span class="mono">${j + 1}</span><input type="number" inputmode="numeric" data-k="reps" value="${esc(st.reps)}" placeholder="reps"><span>×</span><input type="number" inputmode="decimal" step="0.5" data-k="kg" value="${esc(st.kg)}" placeholder="kg"><button type="button" class="icon" data-a="rmset" aria-label="Remove set">−</button></div>`).join('')}</div>
        <button type="button" class="btn link small" data-a="addset">+ Set</button></div>`;
      }).join('')}
      <button type="button" class="btn small" data-a="addex">+ Exercise</button>
      <p class="note">Leave kg blank for bodyweight. Seconds for holds and metres for carries go in reps.</p>
      <div class="actions">${saved ? '<button value="delete" class="btn danger">Delete</button>' : ''}<button value="cancel" class="btn">Cancel</button><button value="save" class="btn primary">Save</button></div></form>`;
  };
  const read = () => dlg.querySelectorAll('.liftex').forEach(el => {
    const it = items[+el.dataset.i]; it.ex = el.querySelector('[data-k=ex]').value.trim();
    el.querySelectorAll('.setrow').forEach(r => { const st = it.sets[+r.dataset.j]; st.reps = r.querySelector('[data-k=reps]').value; st.kg = r.querySelector('[data-k=kg]').value; });
  });
  dlg.addEventListener('click', e => {
    const a = e.target.closest('[data-a]'); if (!a) return; read();
    const ex = a.closest('.liftex'), i = ex ? +ex.dataset.i : -1;
    if (a.dataset.a === 'same') items = JSON.parse(JSON.stringify(prev.items));
    if (a.dataset.a === 'addex') items.push({ ex: '', sets: [{ reps: '', kg: '' }] });
    if (a.dataset.a === 'rmex') items.splice(i, 1);
    if (a.dataset.a === 'addset') { const l = items[i].sets[items[i].sets.length - 1] || { reps: '', kg: '' }; items[i].sets.push({ ...l }); }
    if (a.dataset.a === 'rmset') { items[i].sets.splice(+a.closest('.setrow').dataset.j, 1); if (!items[i].sets.length) items[i].sets.push({ reps: '', kg: '' }); }
    draw();
  });
  draw();
  document.body.appendChild(dlg);
  dlg.addEventListener('close', () => {
    const v = dlg.returnValue;
    if (v === 'save') read();
    dlg.remove();
    const lifts = { ...(D().prog.lifts || {}) }, ticks = { ...D().prog.ticks };
    if (v === 'delete') delete lifts[id];
    else if (v === 'save') {
      const clean = items.filter(it => it.ex).map(it => ({ ex: it.ex, sets: it.sets.filter(st => +st.reps > 0).map(st => ({ reps: +st.reps, ...(+st.kg > 0 ? { kg: +st.kg } : {}) })) })).filter(it => it.sets.length);
      if (!clean.length) return toast('Nothing to save: add reps to at least one set.');
      lifts[id] = { date: s.date, key: tpl.key, items: clean };
      ticks[id] = true;
    } else return;
    S.store.save({ prog: { ...D().prog, lifts, ticks } }); render(); toast(v === 'delete' ? 'Deleted.' : 'Sets saved, and the session is ticked.');
  });
  dlg.showModal();
}

// ---------- weekly summary ----------
// ---------- why this session ----------
function whyHtml(s, open = false) {
  if (!s) return '';
  const { targets } = computed(), today = todayYmd();
  const race = (D().plan.races || []).filter(r => r.date >= s.date && r.priority !== 'B').sort((a, b) => a.date < b.date ? -1 : 1)[0] || (D().plan.races || []).find(r => r.date >= s.date);
  const w = whyFor(s, { race, daysToRace: race ? daysBetween(s.date, race.date) : null, cap: capFor(s.date, 'easy'), longCap: capFor(s.date, 'long'), targetPace: (targets[s.id] || {}).pace });
  if (!w) return '';
  return `<details class="why"${open ? ' open' : ''}><summary>Why this session?</summary><p>${esc(w.what)}</p>${w.now ? `<p class="muted">${esc(w.now)}</p>` : ''}${w.tip ? `<p><b>Get it right:</b> ${esc(w.tip)}</p>` : ''}</details>`;
}
function raceSoonCard() {
  const today = todayYmd(), races = D().plan.races || [];
  const i = races.findIndex(r => r.date >= today && r.date <= addDays(today, 7) && pacingFor(r));
  if (i < 0) return '';
  const r = races[i], p = pacingFor(r), d = daysBetween(today, r.date);
  return `<section class="card racecard"><h3>${esc(r.name)} ${d === 0 ? 'is today' : d === 1 ? 'is tomorrow' : `in ${d} days`}</h3>
    <p class="muted">Goal ${esc(r.goal)} · ${p.segments.length <= 3 ? p.segments.map(g => `${g.km} km at ${pace(g.pace)}`).join(', then ') : `${p.course ? `+${p.course.up} m of climbing; ` : ''}a target for every kilometre`}${p.fuel.during.length ? ` · ${p.fuel.during.length} gel${p.fuel.during.length > 1 ? 's' : ''}` : ''}</p>
    <button class="btn small primary" data-act="pacing" data-i="${i}">Pacing and fuelling plan</button></section>`;
}
function weekCard() {
  const today = todayYmd(), di = dayIndex(today), hour = new Date().getHours();
  let ws = null;
  if (di === 6 && hour >= 16) ws = mondayOf(today); else if (di === 0) ws = addDays(mondayOf(today), -7);
  if (!ws) return '';
  try { if (localStorage.getItem('splits.weekSeen') === ws) return ''; } catch (e) {}
  const c = computed(), w = weekSummary({ ss: c.ss, results: c.results, acts: S.acts, ticks: D().prog.ticks, weekStart: ws });
  if (!w.planned) return '';
  const nextKey = c.ss.filter(s => s.date > today && s.date <= addDays(today, 7) && !s.off && s.check && (s.check.pace || ['reps', 'prog', 'race'].includes(s.check.type))).sort((a, b) => a.date < b.date ? -1 : 1);
  return `<section class="card week-sum"><div class="row-between"><h3>Your week: ${fmtDay(ws, { day: 'numeric', month: 'short' })} – ${fmtDay(w.end, { day: 'numeric', month: 'short' })}</h3><button class="icon" data-act="week-seen" data-week="${ws}" aria-label="Hide">✕</button></div>
    <div class="bigstats"><div><b>${w.km}</b><span>km run</span></div><div><b>${w.done}/${w.planned}</b><span>sessions</span></div><div><b>${w.keyN ? w.keyHit + '/' + w.keyN : '–'}</b><span>key on target</span></div><div><b>${w.easyN ? w.easyOk + '/' + w.easyN : '–'}</b><span>easy under cap</span></div></div>
    <p class="muted">${w.longest ? `Longest run ${w.longest} km. ` : ''}${w.off ? `${w.off} session${w.off > 1 ? 's' : ''} off. ` : ''}${w.missed.length ? `Missed: ${esc(w.missed.slice(0, 2).map(m => sessionText(m, c.targets)).join('; '))}${w.missed.length > 2 ? ` and ${w.missed.length - 2} more` : ''}.` : 'Nothing missed.'}</p>
    ${nextKey.length ? `<p><b>Coming up:</b> ${nextKey.slice(0, 2).map(s => `${fmtDay(s.date, { weekday: 'short' })} ${esc(sessionText(s, c.targets))}`).join(' · ')}</p>` : ''}
  </section>`;
}

// ---------- races ----------
function racesCard() {
  const plan = D().plan, today = todayYmd();
  const rs = (plan.races || []).map((r, i) => ({ ...r, i }));
  const rows = rs.map(r => `<li class="${r.date < today ? 'past' : ''}"><span class="mono">${fmtDay(r.date, { day: 'numeric', month: 'short' })}</span>
    <span><b>${esc(r.name)}</b><small>${[r.distanceKm ? DISTANCES.find(d => d.km === r.distanceKm)?.label || r.distanceKm + ' km' : '', r.goal ? 'goal ' + esc(r.goal) : '', r.priority === 'B' ? 'tune-up' : ''].filter(Boolean).join(' · ')}</small></span>
    <span class="raceacts">${r.distanceKm && r.goal && r.date >= today ? `<button class="btn link small" data-act="pacing" data-i="${r.i}">Pacing</button>` : ''}<button class="icon" data-act="edit-race" data-i="${r.i}" aria-label="Edit race">⋯</button></span></li>`).join('');
  return `<section class="card races"><div class="row-between"><h3>Races</h3><button class="btn small" data-act="add-race">+ Add race</button></div>
    ${rows ? `<ul class="racelist">${rows}</ul>` : '<p class="muted">No races yet.</p>'}
    ${nextBlockCard()}
    ${rs.some(r => r.date >= today) ? `<button class="btn link small" data-act="rebuild">Re-plan from next week around these races</button>` : ''}
  </section>`;
}

// ---------- building on from the plan to a later race ----------
// The plan stays as it is; new weeks start the Monday after it ends, using the same run and gym days,
// long runs that pick up from where the plan left off, and paces from current fitness.
const runKmOf = s => { const m = /(\d+(?:\.\d+)?)\s?km/i.exec(s.title || ''); return m ? +m[1] : 16; };
function nextBlock() {
  const plan = D().plan, today = todayYmd();
  const later = unplannedRaces(plan, today);
  if (!later.length) return null;
  const end = planEnd(plan, later[0].date) || today;
  const learned = learnFromPlan(plan, end);
  const v = S.fitness ? S.fitness.vdot : null;
  const best = v ? { km: 10, time: predict(v, 10000) } : (D().profile || {}).best;
  return { later, end, learned, best, fromFitness: !!v };
}
function extendPlan() {
  const nb = nextBlock(); if (!nb) return;
  const old = D().plan, today = todayYmd(), p = D().profile || {};
  const { later, end, learned, best } = nb;
  const after = addDays(end, 1) > today ? addDays(end, 1) : today;
  // long runs restart a little below the plan's longest, as after a race block
  const profile = { ...p, runDays: learned.runDays.length >= 3 ? learned.runDays : pickedDays(p).runDays, gymDays: learned.gymDays, longDay: learned.longDay, longRunKm: Math.max(8, Math.round((learned.longRunKm || p.longRunKm || 10) * 0.75)), best };
  const races = (old.races || []).filter(r => r.date >= later[0].date).map(r => ({ name: r.name, km: r.distanceKm || 0, date: r.date, time: r.goal || '', priority: r.priority === 'B' ? 'B' : 'A' }));
  const r = generatePlan(profile, { races }, addDays(after, -1));
  if (!r.plan) return toast((r.errors || ['Couldn’t build the next block.']).join(' '));
  const ns = r.plan.start;
  const lastRace = (old.races || []).filter(x => x.date <= end).sort((a, b) => a.date < b.date ? 1 : -1)[0];
  // easy days after a long race: a week after a half or 30 km, two after a marathon or ultra
  const recoverDays = !lastRace ? 0 : lastRace.distanceKm >= 42 ? 14 : lastRace.distanceKm >= 21 ? 7 : 0;
  const recover = recoverDays && daysBetween(lastRace.date, ns) <= 10;
  const recUntil = recover ? addDays(lastRace.date, recoverDays + 1) : ns;
  const offset = Math.floor(daysBetween(old.start, ns) / 7);
  const fresh = r.plan.weeks.map(w => ({ n: w.n + offset, phase: w.phase, focus: recover && addDays(ns, (w.n - 1) * 7) < recUntil ? `Recovery after ${lastRace.name}: easy running only.` : w.focus, sessions: w.sessions.map(({ id, ...x }) => {
    if (recover && x.date < recUntil && x.check && ['reps', 'tempo', 'prog'].includes(x.check.type)) return { ...x, title: 'Recovery run 40 min easy', check: { type: 'easy' }, details: `Easy running after ${lastRace.name}.` };
    if (recover && x.date < recUntil && x.check && x.check.type === 'long') return { ...x, title: x.date < addDays(lastRace.date, 8) ? 'Easy run 60 min' : `Long easy run ${Math.max(10, Math.round(runKmOf(x) * 0.6))} km`, check: { type: x.date < addDays(lastRace.date, 8) ? 'easy' : 'long' }, details: `Building back after ${lastRace.name}.` };
    if (recover && x.date < addDays(lastRace.date, 8) && x.kind === 'strength') return { ...x, title: x.title.replace(/· [^·]*sets$/, '· 2 easy sets') };
    return x;
  }) }));
  const keep = old.weeks.map(w => ({ ...w, sessions: w.sessions.filter(s => s.date < ns) })).filter(w => w.sessions.length);
  const res = normalisePlan({ ...old, weeks: [...keep, ...fresh], races: old.races }, { source: old.source || 'uploaded' });
  if (!res.plan) return toast((res.errors || []).join(' '));
  const keepIds = new Set(allSessions(res.plan).map(s => s.id));
  const gone = allSessions(old).filter(s => !keepIds.has(s.id) || s.date >= ns).map(s => s.id);
  S.store.save({ plan: res.plan });
  syncWatchSoon(); forgetProgress(gone); render();
  toast(`Built ${r.plan.weeks.length} weeks from ${fmtDay(ns, { day: 'numeric', month: 'short' })} to ${later[later.length - 1].name}.${r.warnings && r.warnings.length ? ' ' + r.warnings[0] : ''}`);
}
function nextBlockCard() {
  const nb = nextBlock(); if (!nb) return '';
  const { later, end, learned, best, fromFitness } = nb;
  const names = later.map(r => esc(r.name)).join(', ');
  return `<div class="nextblock"><p><b>${names}</b> ${later.length > 1 ? 'are' : 'is'} after your plan ends (${fmtDay(end, { day: 'numeric', month: 'short' })}).</p>
    <p class="muted">Splits can build the weeks up to ${later.length > 1 ? 'them' : 'it'} from your plan: runs on ${learned.runDays.join(', ') || 'your usual days'}${learned.gymDays.length ? `, gym on ${learned.gymDays.join(', ')}` : ''}, long runs on ${learned.longDay}${learned.longRunKm ? ` picking up from your ${learned.longRunKm} km` : ''}, and paces from ${fromFitness ? 'your current fitness' : `your ${best ? fmtTime(best.time) + ' ' + (best.km || 10) + ' km' : 'profile'}`}. Your current plan stays as it is.</p>
    <button class="btn small primary" data-act="extend-plan">Build the next block</button></div>`;
}

function openRace(i) {
  const plan = D().plan, isNew = i == null, r = isNew ? { name: '', date: '', distanceKm: 10, goal: '', priority: 'A' } : plan.races[i];
  const dlg = document.createElement('dialog');
  dlg.className = 'sheetdlg';
  dlg.innerHTML = `<form method="dialog" class="form" novalidate><h3>${isNew ? 'Add a race' : 'Edit race'}</h3>
    ${field('Race name', `<input name="name" value="${esc(r.name)}" placeholder="e.g. Two Oceans Half">`)}
    <div class="row2">${field('Date', `<input type="date" name="date" value="${esc(r.date)}">`)}${field('Distance', `<select name="km">${DISTANCES.map(d => `<option value="${d.km}" ${+d.km === +(r.distanceKm || 0) ? 'selected' : ''}>${esc(d.label)}</option>`).join('')}</select>`)}</div>
    <div class="row2">${field('Goal time', `<input name="goal" value="${esc(r.goal || '')}" placeholder="Optional, e.g. 1:25:00" inputmode="numeric">`)}${field('Type', `<select name="priority"><option value="A" ${r.priority !== 'B' ? 'selected' : ''}>Main race</option><option value="B" ${r.priority === 'B' ? 'selected' : ''}>Tune-up</option></select>`)}</div>
    <label class="check"><input type="checkbox" name="hilly" ${r.hilly || r.course ? 'checked' : ''}> Hilly course</label>
    <fieldset class="racerow"><legend>Course, for per-kilometre pacing</legend>
      <p class="note coursenote">${r.course ? `Course loaded: ${r.course.km} km, +${r.course.up} m / −${r.course.down} m. Add another to replace it.` : 'Optional. Pick a run you’ve done on the course, or add a GPX file of the route.'}</p>
      ${r.course ? '<button type="button" class="btn link small" data-a="rmcourse">Remove the course</button>' : ''}
      ${S.ic ? '<button type="button" class="btn small" data-a="pickrun">Use one of my runs</button><div class="runpick" hidden></div>' : '<p class="note">Connect intervals.icu to use one of your runs on the course.</p>'}
      ${field('Or a GPX file', '<input type="file" name="gpx" accept=".gpx,application/gpx+xml">', 'From the race website, a Strava or plotaroute.com route, or the Garmin Connect website.')}
    </fieldset>
    <p class="note">Saving puts the race in your plan on that day, clears other sessions that day, and makes the day before an easy shake-out. To re-plan the weeks around it too, use “Re-plan from next week”.</p>
    <p class="err" hidden></p>
    <div class="actions">${!isNew ? '<button value="delete" class="btn danger" formnovalidate>Delete</button>' : ''}<button value="cancel" class="btn" formnovalidate>Cancel</button><button value="save" class="btn primary">Save</button></div></form>`;
  document.body.appendChild(dlg);
  const form = dlg.querySelector('form');
  // a run on the course, from intervals.icu
  let picked = null, candidate = null, removeCourse = false, allRuns = null;
  const note = t => { form.querySelector('.coursenote').textContent = t; };
  const box = () => form.querySelector('.runpick');
  const drawRuns = () => {
    const el = box(), km = +form.km.value || 0, q = (el.querySelector('[name=runq]') || {}).value || '', near = el.querySelector('[name=near]') ? el.querySelector('[name=near]').checked : !!km;
    const words = (q || form.name.value).toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2);
    const score = a => words.filter(w => a.name.toLowerCase().includes(w)).length;
    let list = allRuns.filter(a => !near || !km || (a.distanceKm >= km * 0.85 && a.distanceKm <= km * 1.15));
    if (q.trim()) list = list.filter(a => score(a) > 0);
    list.sort((a, b) => score(b) - score(a) || (a.date < b.date ? 1 : -1));
    el.querySelector('.runlist').innerHTML = list.slice(0, 40).map(a => `<li><button type="button" class="runrow" data-run="${esc(a.id)}"><span class="mono">${fmtDay(a.date, { day: 'numeric', month: 'short', year: '2-digit' })}</span><span>${esc(a.name || 'Run')}</span><span class="mono">${a.distanceKm} km</span></button></li>`).join('')
      || `<li class="muted runempty">${near && km ? `No runs of ${Math.round(km * 0.85)}–${Math.round(km * 1.15)} km${q ? ' with that name' : ''}. Untick “About ${km} km only” to see shorter or longer runs.` : 'No runs found.'}</li>`;
  };
  form.addEventListener('input', e => { if (e.target.name === 'runq' || e.target.name === 'near') drawRuns(); });
  form.addEventListener('click', async e => {
    const a = e.target.closest('[data-a]'), row = e.target.closest('[data-run]');
    if (a && a.dataset.a === 'rmcourse') { removeCourse = true; picked = null; candidate = null; note('Course will be removed when you save. The pacing goes back to averages.'); return; }
    if (a && a.dataset.a === 'useanyway' && candidate) { picked = candidate; candidate = null; removeCourse = false; form.hilly.checked = true; note(`Using it: +${picked.up} m / −${picked.down} m, stretched to ${picked.km} km. Save to keep it.`); return; }
    if (a && a.dataset.a === 'pickrun') {
      const el = box(); el.hidden = false; el.innerHTML = '<p class="muted">Looking through your runs…</p>';
      try {
        allRuns = (await S.ic.activities(addDays(todayYmd(), -1095), todayYmd())).filter(x => /Run/i.test(x.type) && x.distanceKm >= 3);
        const km = +form.km.value || 0;
        el.innerHTML = `<p class="mini">Your runs from the last three years. Tap the one you ran on the race course.</p>
          <div class="runfilter"><input name="runq" type="search" placeholder="Search by name, e.g. bay"> ${km ? `<label class="check"><input type="checkbox" name="near" checked> About ${km} km only</label>` : ''}</div>
          <ul class="runlist"></ul>`;
        drawRuns();
      } catch (err) { el.innerHTML = `<p class="err">${esc(err.message)}</p>`; }
      return;
    }
    if (row) {
      box().querySelectorAll('.runrow').forEach(b => b.classList.toggle('on', b === row));
      const name = row.querySelector('span:nth-child(2)').textContent, km = +form.km.value || 0;
      picked = null; candidate = null; note('Reading the route…');
      try {
        const pts = await S.ic.track(row.dataset.run);
        if (pts.length < 10) throw new Error('That run has no GPS route.');
        if (pts.some(p => p.ele == null)) note('Looking up the heights along the route…');
        const c = courseProfile(await fillElevation(pts), km || null);
        if (km && Math.abs(c.fileKm - km) / km > 0.1) {
          candidate = c;
          note(`${name} was ${c.fileKm} km and the race is ${km} km, so it’s probably a different course. Pick another run, or use it anyway.`);
          form.querySelector('.coursenote').insertAdjacentHTML('beforeend', ' <button type="button" class="btn link small" data-a="useanyway">Use it anyway</button>');
        } else {
          picked = c; removeCourse = false; form.hilly.checked = true;
          note(`Course from ${name}: ${c.fileKm} km, +${c.up} m / −${c.down} m. Save to use it.`);
        }
      } catch (err) { note('Couldn’t use that run: ' + err.message); }
    }
  });
  form.addEventListener('submit', e => {
    if (!e.submitter || e.submitter.value !== 'save') return;
    const msg = !form.name.value.trim() ? 'Give the race a name.' : !/^\d{4}-\d{2}-\d{2}$/.test(form.date.value) ? 'Choose the race date.' : form.date.value < plan.start ? 'The date is before your plan starts.' : form.goal.value.trim() && !parseTime(form.goal.value) ? 'Write the goal time like 39:00 or 1:25:00.' : '';
    if (msg) { e.preventDefault(); const el = form.querySelector('.err'); el.textContent = msg; el.hidden = false; }
  });
  dlg.addEventListener('close', async () => {
    const v = dlg.returnValue, f = Object.fromEntries(new FormData(form).entries());
    const gpxFile = form.gpx && form.gpx.files[0];
    dlg.remove();
    const linked = p => r.sid || (allSessions(p).find(s => s.kind === 'race' && s.date === r.date) || {}).id;
    if (v === 'delete') {
      if (!confirm(`Delete ${r.name} and its race day from your plan?`)) return;
      let sid;
      savePlan(p => { sid = linked(p); const hit = sid && findSession(p, sid); if (hit) hit.w.sessions.splice(hit.i, 1); p.races.splice(i, 1); });
      if (sid) forgetProgress([sid]);
      render(); return toast(`${r.name} deleted.`);
    }
    if (v !== 'save') return;
    const km = +f.km || 0, goal = f.goal.trim(), name = f.name.trim(), date = f.date;
    // a course file gives the climb and descent of every kilometre
    let course = picked || (removeCourse || isNew ? null : r.course || null);
    if (gpxFile) {
      toast('Reading the course…');
      try {
        const pts = parseGPX(await gpxFile.text());
        if (pts.length < 10) throw new Error('No route found in that file.');
        if (pts.some(p => p.ele == null)) toast('Looking up the heights along the course…');
        course = courseProfile(await fillElevation(pts), km || null);
      } catch (e) { toast('Couldn’t read the course: ' + e.message + ' The race is saved without it.'); course = isNew ? null : r.course || null; }
    }
    const now = sessions();
    const cleared = [], eased = [];
    let sid;
    savePlan(p => {
      sid = isNew ? null : linked(p);
      const old = sid && findSession(p, sid);
      if (old) old.w.sessions.splice(old.i, 1);
      sid = sid || newId('race');
      // other sessions on race day go; the day before becomes an easy shake-out
      for (const s of now) {
        if (s.id === sid || s.kind === 'rest') continue;
        if (s.date === date) { const hit = findSession(p, s.id); if (hit) { hit.w.sessions.splice(hit.i, 1); cleared.push(s.id); } }
        else if (s.date === addDays(date, -1) && s.check && (s.check.pace || s.check.type === 'long')) {
          const hit = findSession(p, s.id); if (hit) { Object.assign(hit.s, { title: 'Shake-out: 15–20 min easy + 4 strides', check: { type: 'easy' }, details: `Changed for ${name} tomorrow.` }); eased.push(s.id); }
        }
      }
      const rp = km && goal ? parseTime(goal) / km : null;
      weekFor(p, date).sessions.push({ id: sid, date, kind: 'race', title: `${name}${goal ? `: goal ${goal}${rp ? ` (${pace(rp)} /km)` : ''}` : ''}`, check: km ? { type: 'race', dist: Math.round(km * 1000) } : undefined, details: '' });
      const entry = { name, date, distanceKm: km || null, goal, sid, ...(f.priority === 'B' ? { priority: 'B' } : {}), ...(f.hilly || course ? { hilly: true } : {}), ...(course ? { course } : {}) };
      if (isNew) p.races.push(entry); else p.races[i] = entry;
    });
    forgetProgress([...cleared, ...eased, sid]);
    render();
    toast(`${name} is in your plan${course && (gpxFile || picked) ? ` with its course (+${course.up} m climbing)` : ''}${cleared.length ? `; ${cleared.length} session${cleared.length > 1 ? 's' : ''} that day removed` : ''}${eased.length ? '; the day before is now an easy shake-out' : ''}.`);
  });
  dlg.showModal();
}

// Re-plan every week from next Monday around the upcoming races, keeping everything before it.
function rebuildPlan() {
  const old = D().plan, today = todayYmd();
  const races = (old.races || []).filter(r => r.date >= today).map(r => ({ name: r.name, km: r.distanceKm || 0, date: r.date, time: r.goal || '', priority: r.priority === 'B' ? 'B' : 'A' }));
  const r = generatePlan(D().profile, { races }, today);
  if (!r.plan) return toast((r.errors || ['Couldn’t re-plan.']).join(' '));
  const ns = r.plan.start;
  if (!confirm(`Re-plan from ${fmtDay(ns, { weekday: 'long', day: 'numeric', month: 'short' })} to ${races[races.length - 1].name}? Sessions from then on are replaced; everything before stays as it is.`)) return;
  const start = ns < old.start ? ns : old.start;
  const keep = ns <= old.start ? [] : old.weeks.map(w => ({ n: w.n, phase: w.phase, focus: w.focus, sessions: w.sessions.filter(s => s.date < ns) })).filter(w => w.sessions.length);
  const offset = Math.floor(daysBetween(start, ns) / 7);
  const fresh = r.plan.weeks.map(w => ({ n: w.n + offset, phase: w.phase, focus: w.focus, sessions: w.sessions.map(({ id, ...x }) => x) }));
  const res = normalisePlan({ name: old.name, start, easyCap: old.easyCap, races: old.races, weeks: [...keep, ...fresh] }, { source: 'generated' });
  if (!res.plan) return toast((res.errors || []).join(' '));
  const keepIds = new Set(allSessions(res.plan).map(s => s.id));
  const gone = allSessions(old).filter(s => !keepIds.has(s.id) || s.date >= ns).map(s => s.id);
  S.store.save({ plan: res.plan });
  syncWatchSoon();
  forgetProgress(gone);
  render();
  toast(`Re-planned from ${fmtDay(ns, { day: 'numeric', month: 'short' })}.`);
}

// ---------- actions ----------
// The race as a paced watch workout, when the race has a distance and goal time
function raceDescFor(s) {
  if (s.kind !== 'race') return null;
  const r = (D().plan.races || []).find(x => x.sid === s.id || x.date === s.date);
  const p = pacingFor(r); return p ? raceWorkout(p) : null;
}
// After any change to the plan, quietly re-send the next 14 days so the watch matches (only when intervals.icu is connected)
const syncWatchSoon = debounce(() => { if (S.ic) sendToWatch(true); }, 2500);
async function sendToWatch(quiet = false) {
  const { ss, results, targets } = computed();
  const today = todayYmd(), end = addDays(today, 13);
  const p = D().profile || {};
  const list = ss.filter(s => !s.off && s.date >= today && s.date <= end && results[s.id].status === 'none').map(s => workoutFor(s, targets, { cap: cap(), maxHR: maxHR(), longCap: longCap(), raceDesc: raceDescFor(s) })).filter(Boolean);
  if (!quiet) toast(`Sending ${list.length} sessions…`);
  try {
    if (list.length) await S.ic.upsertWorkouts(list);
    // remove workouts Splits sent earlier that no longer match the plan (deleted, moved, swapped to rest)
    const keep = new Map(ss.filter(s => !s.off && s.date >= today && s.date <= end && s.kind !== 'rest').map(s => [s.id, s.date]));
    let removed = 0;
    for (const e of await S.ic.splitsWorkouts(today, end).catch(() => [])) {
      if (keep.get(e.id) !== e.date) { try { await S.ic.deleteEvent(e.eventId); removed++; } catch (err) {} }
    }
    toast(quiet ? 'Your watch is updated too (at its next Garmin sync).' : `Sent ${list.length} session${list.length === 1 ? '' : 's'}${removed ? ` and removed ${removed} that ${removed === 1 ? 'is' : 'are'} no longer in your plan` : ''}. Your watch gets them at its next Garmin sync.`);
  } catch (e) { toast((quiet ? 'Couldn’t update your watch: ' : 'Couldn’t send: ') + e.message); }
}

function download(name, text, type = 'application/json') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

document.addEventListener('click', async e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const act = b.dataset.act, id = b.dataset.id;
  if (b.tagName === 'INPUT') return; // checkboxes use change
  switch (act) {
    case 'google': try { await signIn(); } catch (err) { renderSignIn(err.message); } break;
    case 'local': localStorage.setItem('splits.mode', 'local'); startUser({ uid: 'local' }, true); break;
    case 'leave-local': localStorage.removeItem('splits.mode'); location.reload(); break;
    case 'refresh': refresh(); break;
    case 'reload': location.reload(); break;
    case 'check-update': { const r = navigator.serviceWorker && await navigator.serviceWorker.getRegistration(); if (r) { await r.update().catch(() => {}); } setTimeout(() => { if (!document.querySelector('.updatebar')) toast(`You're on the latest version (build ${BUILD === '__BUILD__' ? 'local' : BUILD}).`); }, 2500); break; }
    case 'move': case 'edit': openEditor(id); break;
    case 'add-session': openEditor(null, b.dataset.date); break;
    case 'add-race': openRace(null); break;
    case 'timeoff': openTimeOff(); break;
    case 'pacing': openPacing(+b.dataset.i); break;
    case 'fit-apply': applyFitness(); break;
    case 'extend-plan': extendPlan(); break;
    case 'fit-ignore': case 'fit-unignore': {
      const f = D().prog.fitness || {}, ig = new Set(f.ignore || []);
      if (b.dataset.act === 'fit-ignore') ig.add(b.dataset.id); else ig.clear();
      S.store.save({ prog: { ...D().prog, fitness: { ...f, ignore: [...ig] } } }); updateFitness(); break;
    }
    case 'fit-dismiss': S.store.save({ prog: { ...D().prog, fitness: { ...(D().prog.fitness || {}), dismissed: S.fitness && S.fitness.effort.actId } } }); render(); break;
    case 'fit-reset': S.store.save({ prog: { ...D().prog, fitness: { dismissed: S.fitness ? S.fitness.effort.actId : null, ignore: (D().prog.fitness || {}).ignore || [] } } }); render(); syncWatchSoon(); toast('Back to the plan’s paces.'); break;
    case 'fuel': openFuel(id); break;
    case 'lifts': openLifts(id); break;
    case 'week-seen': try { localStorage.setItem('splits.weekSeen', b.dataset.week); } catch (e) {} render(); break;
    case 'undo-timeoff': if (confirm('Remove this time off and put those sessions back?')) undoTimeOff(b.dataset.key); break;
    case 'edit-race': openRace(+b.dataset.i); break;
    case 'rebuild': rebuildPlan(); break;
    case 'theme': setTheme(b.dataset.theme); render(); break;
    case 'rename': { const n = prompt('Plan name', D().plan.name); if (n && n.trim()) { savePlan(p => { p.name = n.trim().slice(0, 80); }); render(); } break; }
    case 'tick': { const t = { ...D().prog.ticks }; t[id] = !t[id]; if (!t[id]) delete t[id]; S.store.save({ prog: { ...D().prog, ticks: t } }); render(); break; }
    case 'send': sendToWatch(); break;
    case 'install': {
      if (!installEvt) { render(); break; }
      installEvt.prompt();
      try { await installEvt.userChoice; } catch (e) {}
      installEvt = null; render(); break;
    }
    case 'install-hide': try { localStorage.setItem('splits.installHide', String(Date.now())); } catch (e) {} render(); break;
    case 'checkin': {
      const today = todayYmd(), k = b.dataset.k, v = b.dataset.v;
      if (k === 'symptoms') {
        const cy = { ...(cycle() || {}) }; cy.log = { ...(cy.log || {}) };
        if (cy.log[today] === v) delete cy.log[today]; else cy.log[today] = v;
        // keep only the last 60 days of symptoms
        for (const d of Object.keys(cy.log)) if (d < addDays(today, -60)) delete cy.log[d];
        saveCycleData(cy);
      } else {
        const all = { ...D().prog.checkins }, c = { ...(all[today] || {}) };
        if (c[k] === v) delete c[k]; else c[k] = v;
        all[today] = c;
        for (const d of Object.keys(all)) if (d < addDays(today, -60)) delete all[d];
        S.store.save({ prog: { ...D().prog, checkins: all } });
      }
      render(); break;
    }
    case 'swap': syncWatchSoon(); S.store.save({ prog: { ...D().prog, swaps: { ...D().prog.swaps, [id]: true } } }); render(); toast('Swapped to an easy run. Move the hard session to another day if you want to keep it.'); break;
    case 'ease': { syncWatchSoon();
      S.store.save({ prog: { ...D().prog, eases: { ...(D().prog.eases || {}), [id]: true } } }); render();
      toast(`Eased: fewer reps and 5 s/km slower.`); break;
    }
    case 'unease': syncWatchSoon(); { const e = { ...(D().prog.eases || {}) }; delete e[id]; S.store.save({ prog: { ...D().prog, eases: e } }); render(); break; }
    case 'unswap': syncWatchSoon(); { const sw = { ...D().prog.swaps }; delete sw[id]; S.store.save({ prog: { ...D().prog, swaps: sw } }); render(); break; }
    case 'move-tomorrow': { syncWatchSoon();
      const s = sessions().find(x => x.id === id), d = addDays(s.date, 1);
      const clash = sessions().find(x => x.date === d && isHard(x));
      S.store.save({ prog: { ...D().prog, moves: { ...D().prog.moves, [id]: d } } }); render();
      toast(`Moved to tomorrow.${clash ? ' Tomorrow already has a hard session: move one of them so they aren’t back to back.' : ''}`);
      break;
    }
    case 'period-start': { const cy = { ...(cycle() || {}), lastPeriod: todayYmd() }; saveCycleData(cy); render(); toast('Noted. Cycle days count from today.'); break; }
    case 'connect': startOnboarding('intervals'); S.ob.replacing = true; renderOnboarding(); break;
    case 'disconnect': saveKeys(S.user.uid, null); S.keys = null; S.ic = null; render(); toast('Removed from this device.'); break;
    case 'export': download((D().plan.name || 'plan').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-') + '.json', JSON.stringify(exportPlan(D().plan), null, 2)); break;
    case 'replace': startOnboarding('plan'); break;
    case 'profile': startOnboarding('about'); S.ob.only = true; renderOnboarding(); break;
    case 'signout': saveKeys(S.user.uid, null); await signOut(); break;
    case 'wipe':
      if (!confirm('Delete your plan, progress and profile? This can’t be undone.')) return;
      await S.store.wipe(); saveKeys(S.user.uid, null); localStorage.removeItem('splits.mode');
      if (S.local || !S.fb) location.reload(); else await signOut();
      break;
    case 'ob-back': { const o = S.ob; o.msg = null; o.step = o.step === 'review' ? 'plan' : o.step === 'plan' ? (o.replacing ? (S.ob = null, null) : 'intervals') : o.step === 'intervals' ? (o.replacing ? (S.ob = null, null) : 'about') : 'about'; if (!S.ob) render(); else renderOnboarding(); break; }
    case 'ob-cancel': S.ob = null; render(); break;
    case 'ob-skip': if (D().plan) { S.ob = null; render(); } else { S.ob.msg = null; S.ob.step = 'plan'; renderOnboarding(); } break;
    case 'ob-mode': if (document.querySelector('.racerow')) S.ob.races = readRaces(); S.ob.mode = b.dataset.mode; S.ob.msg = null; renderOnboarding(); break;
    case 'ob-start': startPlan(); break;
    case 'ob-addrace': S.ob.races = [...readRaces(), blankRace()]; S.ob.msg = null; renderOnboarding(); break;
    case 'ob-delrace': { const rs = readRaces(); rs.splice(+b.dataset.i, 1); S.ob.races = rs.length ? rs : [blankRace()]; renderOnboarding(); break; }
  }
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.matches('input[data-act=checkin-bb]')) {
    const today = todayYmd(), all = { ...D().prog.checkins }, c = { ...(all[today] || {}) };
    const v = Math.round(+t.value);
    if (t.value === '' || !(v >= 0 && v <= 100)) delete c.bb; else c.bb = v;
    all[today] = c; S.store.save({ prog: { ...D().prog, checkins: all } }); render(); return;
  }
  if (S.ob && t.matches('form[data-form=about] select[name=sex]')) { Object.assign(S.ob.profile, { cTrack: '', cSync: '' }, formData(t.form)); renderOnboarding(); return; }
  if (t.matches('input[type=checkbox][data-act=tick]')) {
    const ticks = { ...D().prog.ticks }; if (t.checked) ticks[t.dataset.id] = true; else delete ticks[t.dataset.id];
    S.store.save({ prog: { ...D().prog, ticks } }); render();
  }
});
document.addEventListener('submit', e => {
  const f = e.target.closest('form[data-form]'); if (!f) return;
  e.preventDefault();
  if (f.dataset.form === 'cycle') { saveCycleData(cycleFromForm(formData(f))); render(); toast('Saved.'); return; }
  if (f.dataset.form === 'hr') {
    const d = formData(f), p = { ...D().profile, restHR: +d.restHR || null, maxHR: +d.maxHR || null };
    const c = +d.easyCap;
    if (c >= 100 && c <= 200) { p.easyCap = c; p.easyCapSet = c !== easyCapFrom(p.restHR, p.maxHR || maxFromAge(p.age, p.sex)); }
    const lc = +d.longCap; if (lc >= 100 && lc <= 210) p.longCap = lc; else delete p.longCap;
    S.store.save({ profile: p }); render(); toast('Saved.');
    return;
  }
  onForm(f);
});

boot();
