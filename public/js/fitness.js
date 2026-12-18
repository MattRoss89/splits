// Current fitness from recent runs: a VDOT-style score (Jack Daniels' running formula),
// predicted race times, and how much to move training paces when fitness changes.

// Fitness score from a distance (m) run in a time (s)
export function vdotFrom(m, sec) {
  if (!m || !sec) return null;
  const t = sec / 60, v = m / t;
  const vo2 = -4.60 + 0.182258 * v + 0.000104 * v * v;
  const pct = 0.8 + 0.1894393 * Math.exp(-0.012778 * t) + 0.2989558 * Math.exp(-0.1932605 * t);
  return vo2 / pct;
}

// Predicted time (s) over a distance (m) for a fitness score, by bisection
export function predict(vdot, m) {
  if (!vdot || !m) return null;
  let lo = m * 0.12, hi = m * 0.9; // between 2:00/km and 15:00/km
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (vdotFrom(m, mid) > vdot) lo = mid; else hi = mid; }
  return Math.round((lo + hi) / 2);
}

// Fastest stretch of a given distance inside a run, from its distance (m) and time (s) streams
export function bestSegment(dist, time, target) {
  if (!dist || dist.length < 2 || dist[dist.length - 1] - dist[0] < target) return null;
  let best = Infinity, j = 0;
  for (let i = 0; i < dist.length; i++) {
    while (j < dist.length && dist[j] - dist[i] < target) j++;
    if (j >= dist.length) break;
    // scale the stretch to exactly the target distance
    const d = dist[j] - dist[i], t = time[j] - time[i];
    if (d > 0 && t > 0) best = Math.min(best, t * target / d);
  }
  return best < Infinity ? Math.round(best) : null;
}

export const EFFORT_DISTANCES = [3000, 5000, 10000, 21097];

// The best recent effort, with older ones counting for less (fitness fades after about six weeks).
// efforts: [{ date, m, sec, label, actId }]
export function fitnessEstimate(efforts, today, weeks = 16) {
  const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
  let best = null;
  const all = [];
  for (const e of efforts) {
    const age = days(e.date, today);
    if (age < 0 || age > weeks * 7 || e.m < 3000) continue;
    const v = vdotFrom(e.m, e.sec);
    if (!v || v < 20 || v > 85) continue;
    const eff = v - Math.max(0, age / 7 - 6) * 0.25;
    const row = { ...e, vdot: +v.toFixed(1), eff: +eff.toFixed(2), age };
    all.push(row);
    if (!best || eff > best.eff) best = row;
  }
  if (!best) return null;
  return { vdot: best.eff, effort: best, all: all.sort((a, b) => b.eff - a.eff).slice(0, 5) };
}

// How much training paces should move: ratio of predicted 10 km times (new / old). Below 1 means faster.
export function paceFactor(fromVdot, toVdot) {
  if (!fromVdot || !toVdot) return 1;
  return predict(toVdot, 10000) / predict(fromVdot, 10000);
}

// Which planned sessions follow fitness: reps and tempo with a pace, not race-pace practice
export const followsFitness = s => !!(s.check && s.check.pace && ['reps', 'tempo'].includes(s.check.type) && !/race pace|goal pace|marathon pace|\bMP\b/i.test(s.title || ''));

// Is a run worth looking inside for a best effort? Races, time trials, parkruns and quick runs.
export function isCandidate(a, quickest) {
  if (!/Run/i.test(a.type) || a.distanceKm < 3) return false;
  if (/race|parkrun|time ?trial|\btt\b|test|\bpb\b|\bpr\b|half|marathon|\d+ ?k\b/i.test(a.name || '')) return true;
  return a.paceSecPerKm && quickest && a.paceSecPerKm <= quickest * 1.12;
}
