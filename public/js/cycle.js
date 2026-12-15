// Optional cycle tracking. Details stay on this device unless the athlete chooses to sync them.
// Phases come from intervals.icu (if logged there) or are estimated from the last period start and cycle length.
// Effects are deliberately modest: responses vary a lot between people, so the athlete's own check-in leads.
import { daysBetween, addDays } from './util.js';

const KEY = 'splits.cycle.';
export const loadCycle = uid => { try { return JSON.parse(localStorage.getItem(KEY + uid) || 'null'); } catch (e) { return null; } };
export const saveCycle = (uid, c) => { if (c) localStorage.setItem(KEY + uid, JSON.stringify(c)); else localStorage.removeItem(KEY + uid); };

export const PHASE_LABEL = { period: 'Period', follicular: 'Follicular', ovulating: 'Around ovulation', luteal: 'Luteal', late_luteal: 'Late luteal' };

// cycle: { track, lastPeriod, length, hormonal, stage }
export function phaseOn(date, cycle, wellnessDay) {
  if (!cycle || !cycle.track) return null;
  if (cycle.stage === 'pregnant' || cycle.stage === 'postpartum' || cycle.stage === 'menopause') return { stage: cycle.stage };
  const logged = wellnessDay && wellnessDay.phase;
  if (cycle.hormonal && !logged) return { hormonal: true };
  let day = null, len = +cycle.length || 28;
  if (cycle.lastPeriod && /^\d{4}-\d{2}-\d{2}$/.test(cycle.lastPeriod)) {
    const d = daysBetween(cycle.lastPeriod, date);
    if (d >= 0) day = (d % len) + 1;
  }
  let phase = logged ? ({ period: 'period', menstrual: 'period', follicular: 'follicular', ovulating: 'ovulating', ovulation: 'ovulating', luteal: 'luteal' }[logged] || null) : null;
  if (!phase && day) {
    const ov = len - 14;
    phase = day <= 5 ? 'period' : day < ov - 1 ? 'follicular' : day <= ov + 1 ? 'ovulating' : 'luteal';
  }
  if (phase === 'luteal' && day && day > len - 5) phase = 'late_luteal';
  if (!phase) return null;
  return { phase, day, predicted: !logged, irregular: cycle.stage === 'irregular' };
}

// Heart rate tends to run a few beats higher after ovulation, so easy runs get a little leeway then.
export const capAllowance = p => p && (p.phase === 'luteal' || p.phase === 'late_luteal') ? 3 : 0;

export function phaseNote(p) {
  if (!p) return '';
  if (p.stage === 'pregnant') return 'Pregnant: train only with your midwife or doctor’s OK. Keep to easy, talk-test efforts and skip anything that hurts or feels wrong.';
  if (p.stage === 'postpartum') return 'Postpartum: build back gradually once your doctor or a women’s health physio has cleared you. Easy running first; intervals come later.';
  if (p.stage === 'menopause') return 'Strength work matters even more now for bones and muscle. Keep both strength sessions if you can.';
  if (p.hormonal) return '';
  const day = p.day ? `Cycle day ${p.day}${p.predicted ? ' (estimated)' : ''}. ` : '';
  return day + ({
    period: 'If cramps or heavy bleeding make today hard, swap to easy or move the session. If you feel fine, train as planned.',
    follicular: 'Often a good window for hard sessions if you feel good.',
    ovulating: 'Train as planned and warm up thoroughly.',
    luteal: 'Heart rate often runs a few beats higher now, so easy runs get 3 bpm of leeway. Drink a little more in the heat.',
    late_luteal: 'Some people feel flat in the days before a period. If that’s you, keep the key session and make the rest easy.',
  }[p.phase] || '');
}

export const nextPeriodIn = (cycle, today) => {
  if (!cycle || !cycle.lastPeriod || cycle.hormonal) return null;
  const len = +cycle.length || 28, d = daysBetween(cycle.lastPeriod, today);
  return d < 0 ? null : len - (d % len);
};
