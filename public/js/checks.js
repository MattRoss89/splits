// Checks each session against what was recorded, and turns sessions into watch workouts.
import { pace, fmtTime, median, todayYmd } from './util.js';

export function kindMatch(kind, type) {
  type = type || '';
  if (kind === 'run') return /Run/i.test(type);
  if (kind === 'race') return !/Walk|Yoga|Hike|Mobility/i.test(type);
  if (kind === 'strength') return /Weight|Strength|Workout|Crossfit|HIIT/i.test(type);
  if (kind === 'hybrid') return !/Walk|Yoga|Mobility/i.test(type);
  return false;
}

const isKey = s => s.check && (s.check.pace || ['tt', 'race', 'reps', 'prog'].includes(s.check.type));

export function workLaps(laps, c, tp) {
  const L = (laps || []).filter(l => l.distanceM > 50 && l.paceSecPerKm);
  if (c.type === 'reps' && c.sec) {
    const near = L.filter(l => Math.abs(l.durationSec - c.sec) <= Math.max(8, c.sec * 0.15));
    if (tp) return near.filter(l => l.paceSecPerKm < tp + 25);
    // by effort (e.g. hill reps): the jog back can take as long as the rep, so keep the hardest laps by heart rate, else by pace
    return [...near].sort((a, b) => (b.avgHR || 0) - (a.avgHR || 0) || a.paceSecPerKm - b.paceSecPerKm).slice(0, c.n).sort((a, b) => near.indexOf(a) - near.indexOf(b));
  }
  if (c.type === 'prog') return L.filter(l => l.paceSecPerKm < tp + 15);
  if (c.type === 'reps') {
    let w = L.filter(l => Math.abs(l.distanceM - c.dist) <= c.dist * 0.12 && l.paceSecPerKm < tp + 25);
    if (w.length < 2 && c.dist > 1000) { // auto-laps can split long reps: join back-to-back fast laps
      const g = []; let cur = null;
      for (const l of L) {
        if (l.paceSecPerKm < tp + 75 && l.distanceM >= 150) { cur = cur || { d: 0, t: 0, h: 0 }; cur.d += l.distanceM; cur.t += l.durationSec; cur.h += (l.avgHR || 0) * l.durationSec; }
        else if (cur) { g.push(cur); cur = null; }
      }
      if (cur) g.push(cur);
      w = g.filter(x => Math.abs(x.d - c.dist) <= c.dist * 0.25).map(x => ({ distanceM: x.d, durationSec: x.t, paceSecPerKm: Math.round(x.t / x.d * 1000), avgHR: Math.round(x.h / x.t) }));
    }
    return w;
  }
  return L.filter(l => l.paceSecPerKm < tp + 15);
}

export const actLabel = a => {
  const t = /Run/i.test(a.type) ? 'Run' : /Weight/i.test(a.type) ? 'Strength' : /Ride/i.test(a.type) ? 'Ride' : /Walk/i.test(a.type) ? 'Walk' : (a.type || 'Activity');
  const bits = a.distanceKm ? `${a.distanceKm} km${a.paceSecPerKm && /Run/i.test(a.type) ? ' at ' + pace(a.paceSecPerKm) + ' /km' : ''}` : a.durationSec ? Math.round(a.durationSec / 60) + ' min' : '';
  return t + (bits ? ' ' + bits : '');
};

// sessions: plan sessions with their current date; data: { acts, laps, cap }
// Returns { results: id -> { status, line, act, pending }, targets: id -> { pace, why } }
export function runChecks(sessions, data, today = todayYmd()) {
  const { acts = [], laps = {}, cap = 150, capFor, paceAdj, timeTarget } = data;
  const results = {}, targets = {};
  const actsFor = s => acts.filter(a => a.date === s.date && kindMatch(s.kind, a.type));
  const last = {};
  const sorted = [...sessions].sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  for (const s of sorted) {
    const c = s.check;
    if (c && c.pace) {
      const prev = last[c.cat];
      let p = c.pace, why = '';
      // fitness update: reps and tempo from that day on move with the new estimate
      if (paceAdj && paceAdj.factor && paceAdj.factor !== 1 && s.date >= paceAdj.from && paceAdj.follows(s)) { p = Math.round(c.pace * paceAdj.factor); why = `${pace(c.pace)} in the plan, ${p < c.pace ? 'faster' : 'slower'} with your current fitness.`; }
      if (prev && prev.missed && p < prev.pace && !/race pace/i.test(s.title)) { p = prev.pace; why = `Held at ${pace(p)}: the last ${c.cat === 'int' ? 'interval' : 'tempo'} session missed its target.`; }
      // an eased session (low readiness) runs 5 s/km slower than whatever it would have been
      if (s.eased && p) { p += 5; why = (why ? why + ' ' : '') + 'Eased for today: fewer reps and 5 s/km slower.'; }
      targets[s.id] = { pace: p, why };
    }
    // time trials and races: a target pace from current fitness or the race goal
    if (c && (c.type === 'tt' || c.type === 'race') && !targets[s.id] && timeTarget) {
      const tt = timeTarget(s);
      if (tt && tt.sec && tt.m) { const tp = Math.round(tt.sec / (tt.m / 1000)); targets[s.id] = { pace: tp, why: `Target ${pace(tp)} /km, ${fmtTime(tt.sec)} for ${tt.m / 1000} km. ${tt.from || ''}`.trim(), time: tt.sec, m: tt.m }; }
    }
    results[s.id] = check(s);
    // an eased session doesn't move the pacing on: the next one carries on from the last full session
    if (c && c.pace && c.cat && !s.eased && results[s.id].status !== 'none' && !results[s.id].pending) last[c.cat] = { pace: targets[s.id].pace, missed: results[s.id].status === 'miss' };
  }
  return { results, targets, actsFor };

  function check(s) {
    if (s.kind === 'rest' || s.date > today) return { status: 'none' };
    const parts = actsFor(s).sort((x, y) => (x.start || '').localeCompare(y.start || ''));
    if (!parts.length) return { status: 'none' };
    const a = [...parts].sort((x, y) => (y.distanceKm || y.durationSec || 0) - (x.distanceKm || x.durationSec || 0))[0];
    const base = { act: a.id };
    const c = s.check;
    if (!c || (s.kind !== 'run' && s.kind !== 'race')) return { ...base, status: 'done', line: actLabel(a) };
    if (c.type === 'easy' || c.type === 'long') {
      if (a.avgHR == null) return { ...base, status: 'done', line: actLabel(a) };
      const c = capFor ? capFor(s.date, s.check.type) : cap;
      const over = a.avgHR - c;
      return over <= 0 ? { ...base, status: 'hit', line: `${actLabel(a)} · avg ${a.avgHR} bpm, easy ✓${c !== cap ? ` (cap ${c} this phase)` : ''}` }
        : { ...base, status: over <= 5 ? 'close' : 'miss', line: `${actLabel(a)} · avg ${a.avgHR} bpm, ${over} over the ${c} cap` };
    }
    if (c.type === 'tt' || c.type === 'race') {
      const tg = targets[s.id];
      if (tg && tg.m) {
        // the effort itself: the whole run if it's about the right distance, else the fastest laps that cover it
        let e = null;
        if (a.distanceKm && Math.abs(a.distanceKm * 1000 - tg.m) / tg.m <= 0.1 && a.durationSec) e = { m: a.distanceKm * 1000, sec: a.durationSec };
        else if (laps[a.id]) {
          const L = laps[a.id].filter(l => l.distanceM && l.durationSec);
          for (let i = 0; i < L.length; i++) { let m = 0, sec = 0; for (let j = i; j < L.length && m < tg.m * 0.95; j++) { m += L[j].distanceM; sec += L[j].durationSec; } if (m >= tg.m * 0.95 && m <= tg.m * 1.2 && (!e || sec / m < e.sec / e.m)) e = { m, sec }; }
        } else return { ...base, status: 'done', line: `${actLabel(a)} · loading laps…`, pending: true };
        if (e) {
          const p = Math.round(e.sec / (e.m / 1000)), diff = p - tg.pace;
          const status = diff <= 2 ? 'hit' : diff <= 8 ? 'close' : 'miss';
          let line = `${(e.m / 1000).toFixed(2)} km in ${fmtTime(e.sec)} (${pace(p)} /km) · target ${pace(tg.pace)} /km (${fmtTime(tg.time)}) · ${diff <= 0 ? `${-diff} s/km faster` : `${diff} s/km slower`}`;
          const S = (laps[a.id] || []).filter(l => l.distanceM >= 900 && l.paceSecPerKm);
          if (S.length >= 3 && e.m >= 3000) { const ps = S.map(l => l.paceSecPerKm).filter(x => x < tg.pace * 1.15); const fade = ps.length >= 3 ? ps[ps.length - 1] - ps[0] : 0; if (fade > 10) line += ` · faded ${fade} s/km: start slower next time`; }
          return { ...base, status, line };
        }
      }
      const t = a.paceSecPerKm && a.distanceKm ? a.paceSecPerKm * a.distanceKm : a.durationSec;
      let line = `${a.distanceKm} km in ${t ? fmtTime(t) : '–'} (${pace(a.paceSecPerKm)} /km)`;
      const L = (laps[a.id] || []).filter(l => l.distanceM >= 900 && l.paceSecPerKm);
      if (L.length >= 3) {
        const ps = L.map(l => l.paceSecPerKm), fade = ps[ps.length - 1] - ps[0];
        line += ` · km splits ${ps.map(pace).join(', ')}` + (fade > 10 ? ` · faded ${fade} s/km: start slower next time` : '');
      }
      return { ...base, status: 'done', line };
    }
    const tp = (targets[s.id] || {}).pace || c.pace;
    const lbl = parts.length > 1 ? `Run in ${parts.length} parts, ${parts.map(p => p.distanceKm + ' km').join(' + ')}` : actLabel(a);
    if (parts.some(p => !laps[p.id])) return { ...base, status: 'done', line: `${lbl} · loading laps…`, pending: true };
    const w = workLaps(parts.flatMap(p => laps[p.id]), c, tp);
    if (c.type === 'reps' && !tp) { // by effort
      const hr = w.filter(l => l.avgHR).map(l => l.avgHR);
      const status = w.length >= c.n ? 'hit' : w.length >= c.n - 1 ? 'close' : 'miss';
      return { ...base, status, line: `${w.length} of ${c.n} reps of about ${c.sec >= 60 && !(c.sec % 60) ? c.sec / 60 + ' min' : c.sec + ' s'}${hr.length ? ` · avg HR ${Math.round(hr.reduce((x, y) => x + y, 0) / hr.length)}` : ''}${w.length < c.n ? '. Run the workout from your watch (it laps each rep for you) or press lap at each rep.' : ''}` };
    }
    if (!w.length) return { ...base, status: 'done', line: `${lbl} · no laps near ${pace(tp)} /km found. Run the workout from your watch (it laps each rep for you) or press lap at each rep.` };
    const avg = w.reduce((x, l) => x + l.paceSecPerKm * l.distanceM, 0) / w.reduce((x, l) => x + l.distanceM, 0);
    const hrT = w.reduce((x, l) => x + l.durationSec, 0);
    const avgHR = hrT ? Math.round(w.reduce((x, l) => x + (l.avgHR || 0) * l.durationSec, 0) / hrT) : null;
    if (c.type === 'reps') {
      const on = w.filter(l => l.paceSecPerKm <= tp + 3).length;
      const status = w.length >= c.n && on >= c.n - 1 ? 'hit' : (w.length >= c.n - 1 && avg <= tp + 5 ? 'close' : 'miss');
      return { ...base, status, line: `${w.length} of ${c.n} reps, ${on} on target · avg ${pace(avg)} /km (target ${pace(tp)}) · ${w.map(l => pace(l.paceSecPerKm)).join(', ')}` };
    }
    if (c.type === 'prog') {
      const need = c.fast * (c.blocks || 1), fastKm = w.reduce((x, l) => x + l.distanceM, 0) / 1000, totKm = parts.reduce((x, p) => x + (p.distanceKm || 0), 0);
      const status = fastKm >= need * 0.9 && avg <= tp + 3 && totKm >= c.km * 0.9 ? 'hit' : (fastKm >= need * 0.7 && avg <= tp + 8 ? 'close' : 'miss');
      return { ...base, status, line: `${totKm.toFixed(1)} of ${c.km} km · ${fastKm.toFixed(1)} of ${need} km at ${pace(avg)} /km (target ${pace(tp)})` };
    }
    const mins = hrT / 60;
    const status = mins >= c.min * 0.9 && avg <= tp + 3 ? 'hit' : (mins >= c.min * 0.75 && avg <= tp + 8 ? 'close' : 'miss');
    return { ...base, status, line: `${Math.round(mins)} of ${c.min} min at ${pace(avg)} /km (target ${pace(tp)})${avgHR ? ', avg ' + avgHR + ' bpm' : ''}` };
  }
}

export const needsLaps = s => isKey(s);

// Readiness for one day, from watch data (via intervals.icu) and the athlete's own check-in.
// Each signal adds points: 0 = ready, 1–2 = go easy-ish, 3+ = swap to easy.
// checkin: { feel: 'great'|'ok'|'rough', sore: 'none'|'some'|'lots', symptoms: 'none'|'mild'|'strong' }
export function readiness(wellness, date = todayYmd(), { checkin = null, phase = null } = {}) {
  const w = (wellness || []).find(x => x.date === date) || null;
  if (!w && !checkin) return null;
  const prior = (wellness || []).filter(x => x.date < date).slice(-28);
  const rhrBase = median(prior.slice(-14).map(x => x.restingHR));
  const hrvBase = median(prior.map(x => x.hrv));
  const luteal = phase && (phase.phase === 'luteal' || phase.phase === 'late_luteal');
  const flags = [], good = [];
  let pts = 0;
  const flag = (n, msg) => { pts += n; flags.push(msg); };
  if (w && w.restingHR && rhrBase) {
    const d = w.restingHR - rhrBase - (luteal ? 2 : 0);
    if (d >= 8) flag(2, `resting HR ${w.restingHR}, ${w.restingHR - rhrBase} above your usual ${rhrBase}`);
    else if (d >= 5) flag(1, `resting HR ${w.restingHR}, ${w.restingHR - rhrBase} above your usual ${rhrBase}`);
    else good.push(`resting HR ${w.restingHR} against your usual ${rhrBase}`);
  }
  if (w && w.hrv && hrvBase) {
    const r = w.hrv / hrvBase;
    if (r < 0.75) flag(2, `HRV ${Math.round(w.hrv)}, well below your usual ${Math.round(hrvBase)}`);
    else if (r < 0.85) flag(1, `HRV ${Math.round(w.hrv)}, below your usual ${Math.round(hrvBase)}`);
    else good.push(`HRV ${Math.round(w.hrv)}`);
  }
  if (w && (w.sleepHours != null || w.sleepScore != null)) {
    const h = w.sleepHours, sc = w.sleepScore;
    if ((h != null && h < 5) || (sc != null && sc < 45)) flag(2, `poor sleep${h != null ? ` (${h} h${sc != null ? ', score ' + sc : ''})` : ` (score ${sc})`}`);
    else if ((h != null && h < 6.5) || (sc != null && sc < 60)) flag(1, `short or light sleep${h != null ? ` (${h} h${sc != null ? ', score ' + sc : ''})` : ` (score ${sc})`}`);
    else good.push(`${h != null ? h + ' h sleep' : 'sleep score ' + sc}`);
  }
  // Body Battery: from intervals.icu if it sends it, otherwise the number the athlete typed in the check-in
  const bb = w && w.bodyBattery != null ? w.bodyBattery : checkin && checkin.bb != null ? checkin.bb : null;
  if (bb != null) {
    if (bb < 30) flag(2, `Body Battery only ${bb}`);
    else if (bb < 50) flag(1, `Body Battery ${bb}`);
    else good.push(`Body Battery ${bb}`);
  }
  if (w && w.readiness != null && w.readiness < 40) flag(1, `readiness ${w.readiness} on your device`);
  if (checkin) {
    if (checkin.feel === 'rough') flag(1, 'you said you feel rough');
    if (checkin.sore === 'lots') flag(1, 'very sore legs');
    if (checkin.symptoms === 'strong') flag(1, 'strong period symptoms');
  }
  const level = pts >= 3 ? 2 : pts >= 1 ? 1 : 0;
  return { level, pts, flags, good, bb, rhr: w && w.restingHR, base: rhrBase, sleep: w && w.sleepHours, sleepScore: w && w.sleepScore, hrv: w && w.hrv, hrvBase };
}

// ---------- watch workouts (intervals.icu workout text) ----------
const distTxt = m => m >= 1000 ? `${+(m / 1000).toFixed(1)}km` : `${m}mtr`;
const durTxt = n => n % 60 ? `${n}s` : `${n / 60}m`;
const secs = t => { const m = String(t || '').match(/(\d+)\s*(s|min)/); return m ? (m[2] === 's' ? +m[1] : +m[1] * 60) : 90; };
const paceRange = p => `${pace(p - 3)}/km-${pace(p + 3)}/km Pace`;

export function sessionText(s, targets) {
  const tp = targets[s.id];
  return s.title.replace('{p}', tp ? pace(tp.pace) + ' /km' : s.check && s.check.pace ? pace(s.check.pace) + ' /km' : 'target pace');
}

export function workoutFor(s, targets, { cap, maxHR, longCap, raceDesc }) {
  if (s.kind === 'rest') return null;
  const name = sessionText(s, targets);
  // long runs use the long-run cap when there is one
  const capNow = longCap && s.check && (s.check.type === 'long' || s.check.type === 'prog') ? longCap : cap;
  const hi = maxHR ? Math.min(85, Math.round(capNow / maxHR * 100)) : 75;
  const EASY = `60-${hi}% HR`, REC = `55-${hi - 5}% HR intensity=recovery`;
  if (s.kind === 'race' && raceDesc) return { id: s.id, date: s.date, type: 'Run', name, description: raceDesc };
  if (s.kind === 'strength') return { id: s.id, date: s.date, type: 'WeightTraining', name, description: [name, s.details].filter(Boolean).join('\n\n') };
  if (s.kind === 'hybrid') return { id: s.id, date: s.date, type: 'Workout', name, description: [name, s.details].filter(Boolean).join('\n\n') };
  const c = s.check, tp = targets[s.id];
  const strides = (s.title.match(/(\d+) (?:× 20 s )?strides/) || [])[1];
  const tail = strides ? `\n\nStrides ${strides}x\n- Stride 20s 90-100% HR intensity=active\n- Recovery 60s ${REC}` : '';
  let d;
  const HARD = `${Math.min(95, hi + 10)}-${Math.min(100, hi + 18)}% HR`;
  const WU = (c && c.wu) || '15m', CD = (c && c.cd) || '10m';
  if (c && c.type === 'prog') {
    const b = c.blocks || 1, gap = b > 1 ? (c.gap ?? 1) : 0, first = Math.max(0, +(c.km - c.fast * b - gap * (b - 1) - (c.after || 0)).toFixed(1));
    const fast = `${c.fast}km ${paceRange(tp.pace)} intensity=active`;
    d = `${first ? `- ${first}km ${EASY}\n\n` : ''}${b > 1 ? `Main Set ${b}x\n- ${fast}\n- ${gap}km ${REC}` : `- ${fast}`}${c.after ? `\n\n- ${c.after}km ${EASY}` : ''}`;
  } else if (c && c.type === 'reps' && !c.pace) d = `Warmup\n- ${WU} ${EASY}\n\nMain Set ${c.n}x\n- Rep ${durTxt(c.sec)} ${HARD} intensity=active\n- Recovery ${/back down/i.test(c.rest || '') ? durTxt(c.sec) : durTxt(secs(c.rest))} ${REC}\n\nCooldown\n- ${CD} ${EASY}`;
  else if (c && c.type === 'reps') d = `Warmup\n- ${WU} ${EASY}\n\nMain Set ${c.n}x\n- Rep ${c.sec ? durTxt(c.sec) : distTxt(c.dist)} ${paceRange(tp.pace)} intensity=active\n- Recovery ${durTxt(secs(c.rest))} ${REC}\n\nCooldown\n- ${CD} ${EASY}`;
  else if (c && c.type === 'tempo') {
    const b = c.blocks || 1, each = Math.round(c.min / b);
    d = b > 1 ? `Warmup\n- ${WU} ${EASY}\n\nMain Set ${b}x\n- Tempo ${each}m ${paceRange(tp.pace)} intensity=active\n- Recovery 3m ${REC}\n\nCooldown\n- ${CD} ${EASY}`
      : `Warmup\n- ${WU} ${EASY}\n\n- Tempo ${c.min}m ${paceRange(tp.pace)} intensity=active\n\nCooldown\n- ${CD} ${EASY}`;
  } else if (c && (c.type === 'easy' || c.type === 'long')) {
    const km = (s.title.match(/(\d+(?:\.\d+)?) km/) || [])[1], min = (s.title.match(/(\d+) min/) || [])[1];
    d = `- ${km ? km + 'km' : (min || 40) + 'm'} ${EASY}${tail}`;
  } else if (c && c.type === 'tt') { const tp = (targets[s.id] || {}).pace; d = `Warmup\n- ${WU} ${EASY}\n\n- ${distTxt(c.dist || 5000)} ${/tempo|steady|controlled/i.test(s.title) ? `${Math.min(92, hi + 7)}-${Math.min(96, hi + 13)}% HR intensity=active` : tp ? `${pace(tp - 4)}/km-${pace(tp + 4)}/km Pace intensity=active` : 'all out, even pace'}\n\nCooldown\n- ${CD} ${EASY}`; }
  else d = [name, s.details].filter(Boolean).join('\n\n');
  return { id: s.id, date: s.date, type: 'Run', name, description: d };
}
