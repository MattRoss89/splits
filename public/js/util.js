// Small shared helpers: dates, paces, escaping.
export const DAY = 864e5;
export const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const parseYmd = s => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d); };
export const addDays = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
export const dayIndex = s => (parseYmd(s).getDay() + 6) % 7; // 0 = Mon
export const mondayOf = s => addDays(s, -dayIndex(s));
export const daysBetween = (a, b) => Math.round((parseYmd(b) - parseYmd(a)) / DAY);
export const todayYmd = () => ymd(new Date());

export const fmtDay = (s, opts = { weekday: 'short', day: 'numeric', month: 'short' }) =>
  parseYmd(s).toLocaleDateString('en-GB', opts);

// 233 -> "3:53"
export const pace = s => s == null || !isFinite(s) ? '–' : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`.replace(/:60$/, ':59');

// "3:53" -> 233 ; "233" -> 233
export const parsePace = v => {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return v;
  const m = String(v).trim().match(/^(\d{1,2}):(\d{2})$/);
  if (m) return +m[1] * 60 + +m[2];
  const n = Number(v);
  return isFinite(n) && n > 0 ? n : null;
};

// "38:55" -> 2335 ; "1:25:00" -> 5100
export const parseTime = v => {
  const m = String(v || '').trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/);
  return m ? (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) : null;
};
export const fmtTime = s => {
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
};

// Riegel race-time conversion
export const riegel = (t, d1, d2) => t * Math.pow(d2 / d1, 1.06);

export const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

export const median = a => { const v = a.filter(x => x != null).sort((x, y) => x - y); return v.length ? v[Math.floor(v.length / 2)] : null; };

export const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

// Easy-run heart rate cap: 70% of heart-rate reserve (top of zone 2)
export const easyCapFrom = (rest, max) => rest && max ? Math.round(rest + 0.7 * (max - rest)) : 150;
// Tanaka (208 − 0.7 × age); for women Gulati (206 − 0.88 × age), which fits women's max HR better
export const maxFromAge = (age, sex) => age ? Math.round(sex === 'female' ? 206 - 0.88 * age : 208 - 0.7 * age) : null;
