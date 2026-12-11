// ============================================================
// Telemonitoring (ต้นแบบ Google Sheets) — ตัวเชื่อมหน้าเว็บกับ Apps Script
// มีฟังก์ชันชื่อเดียวกับ Firebase SDK ที่แอปใช้ หน้าเว็บจึงใช้โค้ดชุดเดียวกับระบบ Firebase ได้
// เมื่อย้ายไป Firebase จริง แค่เปลี่ยนบรรทัด import กลับเป็น Firebase SDK
// ============================================================
import { GAS_URL } from './config.js';

const SESSION_KEY = 'telemonitoring-staff-session';

// ---------- Timestamp ----------
export class Timestamp {
  constructor(ms) { this._ms = ms; }
  toDate() { return new Date(this._ms); }
  toMillis() { return this._ms; }
  toJSON() { return { __ts: this._ms }; }
  static fromDate(d) { return new Timestamp(d.getTime()); }
  static fromMillis(ms) { return new Timestamp(ms); }
  static now() { return new Timestamp(Date.now()); }
}
export const serverTimestamp = () => ({ __serverTs: true });
const reviver = (k, v) => (v && typeof v === 'object' && v.__ts !== undefined && Object.keys(v).length === 1 ? new Timestamp(v.__ts) : v);

// ---------- API ----------
let session = null; // { token, uid, role, email, patientId }
let lastLineAuth = null;
try { session = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null'); } catch { session = null; }

async function api(action, payload = {}) {
  if (!GAS_URL || GAS_URL.startsWith('PASTE')) throw new Error('ยังไม่ได้ใส่ GAS_URL ในไฟล์ config.js');
  let res;
  try {
    res = await fetch(GAS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // ไม่ทำให้เกิด CORS preflight
      body: JSON.stringify({ action, token: session?.token, ...payload }),
      redirect: 'follow',
    });
  } catch {
    throw new Error('เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ กรุณาตรวจสอบอินเทอร์เน็ต');
  }
  const body = JSON.parse(await res.text(), reviver);
  if (!body.ok) {
    if (/เข้าสู่ระบบใหม่/.test(body.error || '')) clearSession();
    throw new Error(body.error || 'เกิดข้อผิดพลาด');
  }
  return body.result;
}

function saveSession(s) {
  session = s;
  try { s ? sessionStorage.setItem(SESSION_KEY, JSON.stringify(s)) : sessionStorage.removeItem(SESSION_KEY); } catch { /* ignore */ }
}
function clearSession() { saveSession(null); }

// ---------- Firestore-like ----------
export const initializeApp = () => ({});
export const getFirestore = () => ({});
const rid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
export const collection = (_db, name) => ({ type: 'col', col: name });
export function doc(a, name, id) {
  if (a?.type === 'col') return { type: 'doc', col: a.col, id: name || rid() };
  return { type: 'doc', col: name, id: id || rid() };
}
export const where = (f, op, v) => ({ k: 'where', f, op, v });
export const orderBy = (f, dir = 'asc') => ({ k: 'order', f, dir });
export const limit = (n) => ({ k: 'limit', n });
export const query = (ref, ...cs) => ({ type: 'query', col: ref.col, cs });
const qArgs = (q) => ({ col: q.col, cs: q.type === 'query' ? q.cs : [] });

const snapDoc = (r) => ({ id: r.id, exists: () => true, data: () => r.data });
const snapQuery = (rows) => ({ docs: rows.map(snapDoc), size: rows.length, empty: rows.length === 0 });

export async function getDoc(ref) {
  const d = await api('get', { col: ref.col, id: ref.id });
  return { id: ref.id, exists: () => d !== null && d !== undefined, data: () => d ?? undefined };
}
export async function getDocs(q) { return snapQuery(await api('query', qArgs(q))); }
export async function getCountFromServer(q) { const n = await api('count', qArgs(q)); return { data: () => ({ count: n }) }; }
export async function setDoc(ref, data) { await api('set', { col: ref.col, id: ref.id, data }); }
export async function addDoc(ref, data) { return api('add', { col: ref.col, data }); }
export async function updateDoc(ref, data) { await api('update', { col: ref.col, id: ref.id, data }); }

// Google Sheets ไม่มีระบบอัปเดตทันที จึงดึงข้อมูลใหม่ทุก 20 วินาที
export function onSnapshot(q, next, onErr) {
  let stopped = false;
  const tick = async () => {
    if (stopped || document.hidden) return;
    try { next(snapQuery(await api('query', qArgs(q)))); } catch (e) { onErr?.(e); }
  };
  tick();
  const timer = setInterval(tick, 20000);
  const onVis = () => { if (!document.hidden) tick(); };
  document.addEventListener('visibilitychange', onVis);
  return () => { stopped = true; clearInterval(timer); document.removeEventListener('visibilitychange', onVis); };
}

// ---------- Auth ----------
const authCbs = new Set();
let currentUser = null;
function toUser(s) {
  if (!s) return null;
  return {
    uid: s.uid, email: s.email || '',
    getIdTokenResult: async () => ({ claims: { role: s.role } }),
    getIdToken: async () => s.token,
  };
}
function emit(u) { currentUser = u; authCbs.forEach((cb) => cb(u)); }

export const getAuth = () => ({ get currentUser() { return currentUser; } });
export function onAuthStateChanged(_a, cb) {
  authCbs.add(cb);
  (async () => {
    if (session?.role && ['admin', 'nurse', 'doctor'].includes(session.role)) {
      try { await api('me'); currentUser = toUser(session); } catch { clearSession(); currentUser = null; }
    }
    cb(currentUser);
  })();
  return () => authCbs.delete(cb);
}
export async function signInWithEmailAndPassword(_a, email, password) {
  const r = await api('login', { email, password });
  saveSession({ token: r.token, uid: r.uid, role: r.role, email: r.email });
  emit(toUser(session));
  return { user: currentUser };
}
export async function signOut() { clearSession(); emit(null); }
export async function sendPasswordResetEmail() { /* ต้นแบบนี้ให้ผู้ดูแลระบบตั้งรหัสใหม่ */ }
export async function signInWithCustomToken(_a, token) {
  session = { token, uid: lastLineAuth?.uid, role: lastLineAuth?.state === 'active' ? 'patient' : 'line', patientId: lastLineAuth?.patientId };
  return { user: { uid: session.uid } };
}

// ---------- Functions ----------
export const getFunctions = () => ({});
export const httpsCallable = (_f, name) => async (data) => {
  const r = await api('call', { name, data });
  if (name === 'lineAuth') lastLineAuth = r;
  return { data: r };
};

// ---------- Storage (รูปเก็บใน Google Drive ผ่าน Apps Script) ----------
export const getStorage = () => ({});
export const ref = (_s, path) => ({ path });
const urlCache = new Map();
export async function uploadBytes(r, blob) {
  const dataUrl = await new Promise((res, rej) => {
    const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(blob);
  });
  await api('upload', { path: r.path, b64: String(dataUrl).split(',')[1] });
  urlCache.set(r.path, dataUrl);
}
export async function getDownloadURL(r) {
  if (urlCache.has(r.path)) return urlCache.get(r.path);
  const url = await api('file', { path: r.path });
  urlCache.set(r.path, url);
  return url;
}
