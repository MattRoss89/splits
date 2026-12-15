// Firebase: Google sign-in and one Firestore document per user (users/{uid}).
// On Firebase Hosting the config is read from /__/firebase/init.json, so no keys live in the repo.
// For local testing, copy firebase-config.example.js to firebase-config.js and fill it in.
const V = '10.14.1';
const CDN = `https://www.gstatic.com/firebasejs/${V}`;

let api = null;

async function loadConfig() {
  try {
    const r = await fetch('/__/firebase/init.json', { cache: 'no-store' });
    if (r.ok && /json/.test(r.headers.get('content-type') || '')) {
      const c = await r.json();
      // Sign in through this site's own /__/auth handler, so it works in an installed iPhone app too
      if (c && !/^(localhost|127\.)/.test(location.hostname)) c.authDomain = location.host;
      return c;
    }
  } catch (e) {}
  try { return (await import('./firebase-config.js')).default; } catch (e) { return null; }
}

export async function initFirebase() {
  const config = await loadConfig();
  if (!config || !config.apiKey || /YOUR_/.test(config.apiKey)) return null;
  try {
    const [app, auth, fs] = await Promise.all([
      import(`${CDN}/firebase-app.js`), import(`${CDN}/firebase-auth.js`), import(`${CDN}/firebase-firestore.js`),
    ]);
    const a = app.initializeApp(config);
    const au = auth.getAuth(a);
    let db;
    try { db = fs.initializeFirestore(a, { localCache: fs.persistentLocalCache({ tabManager: fs.persistentMultipleTabManager() }) }); }
    catch (e) { db = fs.getFirestore(a); }
    const provider = new auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    auth.getRedirectResult(au).catch(() => {});
    api = { auth, fs, au, db, provider };
    return api;
  } catch (e) {
    console.warn('Firebase failed to load', e);
    return null;
  }
}

const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

export async function signIn() {
  const { auth, au, provider } = api;
  if (standalone()) return auth.signInWithRedirect(au, provider);
  try { await auth.signInWithPopup(au, provider); }
  catch (e) {
    if (/popup-blocked|operation-not-supported|popup-closed-by-user/.test(e.code || '')) {
      if (e.code === 'auth/popup-closed-by-user') return;
      return auth.signInWithRedirect(au, provider);
    }
    throw e;
  }
}
export const signOut = () => api.auth.signOut(api.au);
export const onUser = cb => api.auth.onAuthStateChanged(api.au, cb);

// ---------- per-user document ----------
export function userDoc(uid) {
  const { fs, db } = api;
  const ref = fs.doc(db, 'users', uid);
  return {
    async get() { const s = await fs.getDoc(ref); return s.exists() ? s.data() : null; },
    set: data => fs.setDoc(ref, { ...data, updatedAt: fs.serverTimestamp() }),
    listen: cb => fs.onSnapshot(ref, s => { if (!s.metadata.hasPendingWrites) cb(s.exists() ? s.data() : null); }, () => {}),
    remove: () => fs.deleteDoc(ref),
  };
}
