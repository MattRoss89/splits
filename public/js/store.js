// The user's data: profile, plan and progress (ticks and moved sessions).
// Signed in: one Firestore document, synced across devices. Device-only mode: localStorage.
// intervals.icu keys are NOT part of this: see intervals.js.
import { userDoc } from './firebase.js';
import { debounce } from './util.js';

const LOCAL = 'splits.local.data';
const empty = () => ({ profile: null, plan: null, prog: { moves: {}, ticks: {}, swaps: {}, checkins: {}, eases: {}, timeoff: [] } });

export function createStore(uid, { local = false, onRemoteChange } = {}) {
  let data = empty();
  let doc = local ? null : userDoc(uid);
  let unlisten = null;

  const clean = d => { const p = d.prog || {}; return { profile: d.profile || null, plan: d.plan || null, prog: { moves: { ...(p.moves || {}) }, ticks: { ...(p.ticks || {}) }, swaps: { ...(p.swaps || {}) }, checkins: { ...(p.checkins || {}) }, eases: { ...(p.eases || {}) }, timeoff: [...(p.timeoff || [])], fuel: { ...(p.fuel || {}) }, lifts: { ...(p.lifts || {}) }, fitness: p.fitness || null } }; };
  const cacheKey = 'splits.cache.' + uid;

  const writeRemote = debounce(() => {
    if (!doc) return;
    doc.set(JSON.parse(JSON.stringify(data))).catch(e => console.warn('save failed', e));
  }, 500);

  return {
    get data() { return data; },
    async load() {
      if (local) {
        try { data = clean(JSON.parse(localStorage.getItem(LOCAL) || '{}')); } catch (e) { data = empty(); }
        return data;
      }
      // show the last copy straight away, then the server's
      try { const c = localStorage.getItem(cacheKey); if (c) data = clean(JSON.parse(c)); } catch (e) {}
      try { const d = await doc.get(); if (d) data = clean(d); } catch (e) { console.warn('load failed, using cached copy', e); }
      unlisten = doc.listen(d => {
        if (!d) return;
        const next = clean(d);
        if (JSON.stringify(next) === JSON.stringify(data)) return;
        data = next; this.cache();
        onRemoteChange && onRemoteChange(data);
      });
      return data;
    },
    cache() { try { localStorage.setItem(local ? LOCAL : cacheKey, JSON.stringify(data)); } catch (e) {} },
    save(patch) {
      if (patch) data = { ...data, ...patch };
      this.cache();
      if (!local) writeRemote();
    },
    async wipe() {
      unlisten && unlisten();
      if (doc) await doc.remove();
      localStorage.removeItem(local ? LOCAL : cacheKey);
      data = empty();
    },
    stop() { unlisten && unlisten(); },
  };
}
