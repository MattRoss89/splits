// intervals.icu client. The API key lives only in this device's storage: it is never sent to our servers.
// intervals.icu syncs runs, laps, resting HR and sleep from Garmin, and pushes planned workouts back to the watch.
import { ymd } from './util.js';

const BASE = 'https://intervals.icu/api/v1';
const KEY_PREFIX = 'splits.intervals.';
const LAPS_PREFIX = 'splits.laps.';

export function loadKeys(uid) {
  try { return JSON.parse(localStorage.getItem(KEY_PREFIX + uid) || 'null'); } catch (e) { return null; }
}
export function saveKeys(uid, keys) {
  if (keys && keys.apiKey) localStorage.setItem(KEY_PREFIX + uid, JSON.stringify({ apiKey: keys.apiKey.trim(), athleteId: (keys.athleteId || '0').trim() || '0' }));
  else localStorage.removeItem(KEY_PREFIX + uid);
}

export class IntervalsError extends Error {
  constructor(msg, status) { super(msg); this.status = status; }
}

export function client(keys) {
  if (!keys || !keys.apiKey) return null;
  const auth = 'Basic ' + btoa('API_KEY:' + keys.apiKey);
  const ath = encodeURIComponent(keys.athleteId || '0');
  async function call(path, opts = {}) {
    let res;
    try {
      res = await fetch(BASE + path, { ...opts, headers: { Authorization: auth, Accept: 'application/json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) } });
    } catch (e) {
      throw new IntervalsError(navigator.onLine === false ? 'You are offline.' : 'Could not reach intervals.icu.', 0);
    }
    if (res.status === 401 || res.status === 403) throw new IntervalsError('intervals.icu did not accept the API key or athlete ID.', res.status);
    if (res.status === 429) throw new IntervalsError('intervals.icu is rate-limiting requests. Try again in a minute.', 429);
    if (!res.ok) throw new IntervalsError(`intervals.icu answered ${res.status}.`, res.status);
    const t = await res.text();
    return t ? JSON.parse(t) : null;
  }

  return {
    async profile() {
      const p = await call(`/athlete/${ath}`);
      return { id: p.id, name: p.name || [p.firstname, p.lastname].filter(Boolean).join(' '), icuResting: p.icu_resting_hr };
    },

    // Activities between two dates, in the app's shape
    async activities(oldest, newest) {
      const list = await call(`/athlete/${ath}/activities?oldest=${oldest}&newest=${newest}`) || [];
      return list.filter(a => a && a.id && a.start_date_local).map(a => {
        const dist = a.distance || a.icu_distance || 0, time = a.moving_time || a.elapsed_time || 0;
        return {
          id: String(a.id), date: a.start_date_local.slice(0, 10), start: a.start_date_local, type: a.type || '',
          name: a.name || '', distanceKm: dist ? Math.round(dist / 10) / 100 : 0, durationSec: time,
          paceSecPerKm: dist > 200 && time ? Math.round(time / dist * 1000) : null,
          avgHR: a.average_heartrate ? Math.round(a.average_heartrate) : null, maxHR: a.max_heartrate || null,
        };
      });
    },

    // Laps / intervals of one activity. They don't change once recorded, so they are kept on this device.
    async laps(id) {
      try { const c = localStorage.getItem(LAPS_PREFIX + id); if (c) return JSON.parse(c); } catch (e) {}
      const r = await call(`/activity/${encodeURIComponent(id)}/intervals`);
      const L = ((r && r.icu_intervals) || []).map(l => {
        const d = l.distance || 0, t = l.moving_time || l.elapsed_time || 0;
        return { distanceM: Math.round(d), durationSec: t, paceSecPerKm: d > 20 && t ? Math.round(t / d * 1000) : null, avgHR: l.average_heartrate ? Math.round(l.average_heartrate) : null, kind: l.type || '' };
      });
      try { localStorage.setItem(LAPS_PREFIX + id, JSON.stringify(L)); } catch (e) {}
      return L;
    },

    // Fastest stretches inside one run (3, 5, 10 km, half), for the fitness estimate. They never change, so they're kept on this device.
    async efforts(id, distances, bestSegment) {
      const key = 'splits.eff.' + id;
      try { const c = localStorage.getItem(key); if (c) return JSON.parse(c); } catch (e) {}
      const r = await call(`/activity/${encodeURIComponent(id)}/streams.json?types=distance,time`) || [];
      const list = Array.isArray(r) ? r : Object.entries(r).map(([type, data]) => ({ type, data }));
      const d = (list.find(x => x.type === 'distance') || {}).data, t0 = (list.find(x => x.type === 'time') || {}).data;
      const out = {};
      if (d && d.length > 1) {
        const t = t0 && t0.length === d.length ? t0 : d.map((_, i) => i);
        for (const m of distances) { const sec = bestSegment(d, t, m); if (sec) out[m] = sec; }
      }
      try { localStorage.setItem(key, JSON.stringify(out)); } catch (e) {}
      return out;
    },

    // The GPS route and heights of one activity, for race-course pacing
    async track(id) {
      const r = await call(`/activity/${encodeURIComponent(id)}/streams.json?types=latlng,altitude`) || [];
      const list = Array.isArray(r) ? r : Object.entries(r).map(([type, data]) => ({ type, data }));
      const ll = list.find(x => x.type === 'latlng'), alt = list.find(x => x.type === 'altitude' || x.type === 'fixed_altitude');
      if (!ll || !ll.data || !ll.data.length) return [];
      const pair = Array.isArray(ll.data[0]);
      const pts = [];
      for (let i = 0; i < ll.data.length; i++) {
        const lat = pair ? ll.data[i][0] : ll.data[i], lon = pair ? ll.data[i][1] : (ll.data2 || [])[i];
        if (lat == null || lon == null || (lat === 0 && lon === 0)) continue;
        const e = alt && alt.data ? alt.data[i] : null;
        pts.push({ lat: +lat, lon: +lon, ele: e == null ? null : +e });
      }
      return pts;
    },

    async wellness(oldest, newest) {
      const list = await call(`/athlete/${ath}/wellness?oldest=${oldest}&newest=${newest}`) || [];
      return list.map(w => ({
        date: w.id, restingHR: w.restingHR || null, sleepHours: w.sleepSecs ? Math.round(w.sleepSecs / 360) / 10 : null,
        sleepScore: w.sleepScore || null, hrv: w.hrv || w.hrvSDNN || null, readiness: w.readiness || null,
        // Body Battery: a native field if intervals.icu sends one, or a custom wellness field whose code mentions "battery"
        bodyBattery: bodyBatteryOf(w),
        // cycle phase, if the athlete logs it in intervals.icu (PERIOD, FOLLICULAR, OVULATING, LUTEAL)
        phase: String(w.menstrualPhase || w.menstrualPhasePredicted || '').toLowerCase() || null,
      }));
    },

    // Planned workouts that Splits put on the calendar (external_id "splits-…") between two dates
    async splitsWorkouts(oldest, newest) {
      const list = await call(`/athlete/${ath}/events?oldest=${oldest}&newest=${newest}&category=WORKOUT`) || [];
      return list.filter(e => e && String(e.external_id || '').startsWith('splits-'))
        .map(e => ({ eventId: e.id, id: String(e.external_id).slice(7), date: String(e.start_date_local || '').slice(0, 10) }));
    },
    async deleteEvent(eventId) { return call(`/athlete/${ath}/events/${encodeURIComponent(eventId)}`, { method: 'DELETE' }); },

    // Create or update planned workouts. external_id makes a resend update the same workout, even after a move.
    async upsertWorkouts(workouts) {
      const events = workouts.map(w => ({
        category: 'WORKOUT', start_date_local: w.date + 'T00:00:00', type: w.type, name: w.name,
        description: w.description, external_id: 'splits-' + w.id,
      }));
      return call(`/athlete/${ath}/events/bulk?upsert=true`, { method: 'POST', body: JSON.stringify(events) });
    },
  };
}

function bodyBatteryOf(w) {
  for (const [k, v] of Object.entries(w || {})) if (/battery/i.test(k) && typeof v === 'number' && v >= 0 && v <= 100) return Math.round(v);
  return null;
}

export const clearLapCache = () => Object.keys(localStorage).filter(k => k.startsWith(LAPS_PREFIX)).forEach(k => localStorage.removeItem(k));
export const daysAgo = n => { const d = new Date(); d.setDate(d.getDate() - n); return ymd(d); };
