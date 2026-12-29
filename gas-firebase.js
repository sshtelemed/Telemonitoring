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
// "จำการเข้าสู่ระบบ": เก็บใน localStorage (ปิดหน้าแล้วเปิดใหม่ยังอยู่) ไม่งั้นเก็บแค่ในแท็บนี้
let remember = false;
try { remember = localStorage.getItem(SESSION_KEY + ':remember') === '1'; } catch { remember = false; }
const store = () => (remember ? localStorage : sessionStorage);
export function setRememberLogin(on) {
  remember = !!on;
  try { localStorage.setItem(SESSION_KEY + ':remember', remember ? '1' : '0'); } catch { /* ignore */ }
}
try { session = JSON.parse(sessionStorage.getItem(SESSION_KEY) || localStorage.getItem(SESSION_KEY) || 'null'); } catch { session = null; }

async function post(body) {
  if (!GAS_URL || GAS_URL.startsWith('PASTE')) throw new Error('ยังไม่ได้ใส่ GAS_URL ในไฟล์ config.js');
  let res;
  try {
    res = await fetch(GAS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // ไม่ทำให้เกิด CORS preflight
      body: JSON.stringify(body),
      redirect: 'follow',
    });
  } catch {
    throw new Error('เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ กรุณาตรวจสอบอินเทอร์เน็ต');
  }
  const out = JSON.parse(await res.text(), reviver);
  if (!out.ok) throw new Error(out.error || 'เกิดข้อผิดพลาด');
  return out.result;
}
function unwrap(r) {
  if (r.ok) return r.result;
  if (/เข้าสู่ระบบใหม่/.test(r.error || '')) clearSession();
  throw new Error(r.error || 'เกิดข้อผิดพลาด');
}

// คำสั่งอ่านที่เกิดพร้อมกัน (ภายใน 15 มิลลิวินาที) ส่งรวมเป็นครั้งเดียว และคำขอเดียวกันที่ยังรอผลใช้ผลร่วมกัน
const READS = ['get', 'query', 'count', 'file', 'me'];
const inflight = new Map();
let queue = [];
let timer = null;
function flush() {
  const q = queue; queue = []; timer = null;
  if (q.length === 1) {
    post({ ...q[0].body, token: session?.token })
      .then((result) => q[0].resolve(result), (err) => {
        if (/เข้าสู่ระบบใหม่/.test(err.message || '')) clearSession();
        q[0].reject(err);
      });
    return;
  }
  post({ action: 'batch', token: session?.token, ops: q.map((x) => x.body) })
    .then((results) => q.forEach((x, i) => {
      try { x.resolve(unwrap(results[i] || { ok: false })); } catch (e) { x.reject(e); }
    }), (err) => {
      if (/เข้าสู่ระบบใหม่/.test(err.message || '')) clearSession(); // หมดเวลาการใช้งาน → กลับหน้าเข้าสู่ระบบ
      q.forEach((x) => x.reject(err));
    });
}

// เพิ่มทุกครั้งที่มีการเขียน ใช้ให้หน้าเว็บรู้ว่าแคชเก่าแล้ว
export let writeEpoch = 0;
async function api(action, payload = {}) {
  if (!READS.includes(action)) {
    writeEpoch++;
    try { return await post({ action, token: session?.token, ...payload }); } catch (err) {
      if (/เข้าสู่ระบบใหม่/.test(err.message || '')) clearSession();
      throw err;
    }
  }
  const body = { action, ...payload };
  const key = JSON.stringify(body) + '|' + (session?.token || '');
  if (inflight.has(key)) return inflight.get(key);
  const p = new Promise((resolve, reject) => {
    queue.push({ body, resolve, reject });
    if (!timer) timer = setTimeout(flush, 15);
  }).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

function saveSession(s) {
  session = s;
  try {
    sessionStorage.removeItem(SESSION_KEY); localStorage.removeItem(SESSION_KEY);
    if (s) store().setItem(SESSION_KEY, JSON.stringify(s));
  } catch { /* ignore */ }
}
function clearSession() {
  const had = !!session;
  saveSession(null);
  // session หมดอายุระหว่างใช้งาน: กลับหน้าเข้าสู่ระบบ
  if (had && currentUser && authCbs.size) setTimeout(() => emit(null), 0);
}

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

// ---------- แคชผลการอ่าน (เปิดหน้าได้ทันที) ----------
// แสดงข้อมูลที่เคยโหลดไว้ในเครื่องก่อน แล้วไปดึงข้อมูลล่าสุดเบื้องหลัง ถ้าต่างจากเดิมค่อยวาดใหม่
// key ต้องคงที่ต่อหน้าจอ (เช่น 'today', 'meals30') เพราะเงื่อนไขเวลาในคำค้นเปลี่ยนทุกครั้ง
// เก็บแยกตามผู้ใช้ และล้างทั้งหมดเมื่อออกจากระบบ
const QC = 'tm-qc:';
const qcMem = new Map();
const qcK = (key) => QC + (session?.uid || '') + ':' + key;
function qcRead(key) {
  const k = qcK(key);
  if (qcMem.has(k)) return qcMem.get(k);
  try { const s = localStorage.getItem(k); if (s) { const v = JSON.parse(s, reviver); qcMem.set(k, v); return v; } } catch { /* ignore */ }
  return null;
}
function qcKeys() { const out = []; try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith(QC)) out.push(k); } } catch { /* ignore */ } return out; }
function qcWrite(key, rows) {
  const k = qcK(key); const v = { at: Date.now(), rows };
  qcMem.set(k, v);
  const s = JSON.stringify(v);
  try { localStorage.setItem(k, s); } catch {
    // พื้นที่เต็ม: ลบแคชเก่าครึ่งหนึ่งแล้วลองใหม่
    const old = qcKeys().map((x) => { try { return [x, JSON.parse(localStorage.getItem(x)).at || 0]; } catch { return [x, 0]; } }).sort((a, b) => a[1] - b[1]);
    old.slice(0, Math.ceil(old.length / 2)).forEach(([x]) => { try { localStorage.removeItem(x); } catch { /* ignore */ } });
    try { localStorage.setItem(k, s); } catch { /* ใช้แค่ในหน่วยความจำ */ }
  }
}
export function clearQueryCache() { qcMem.clear(); qcKeys().forEach((k) => { try { localStorage.removeItem(k); } catch { /* ignore */ } }); }
/** แก้แคชในเครื่องทันทีหลังเขียน/ลบ (ไม่ต้องรอโหลดใหม่) fn รับและคืน rows [{id, data}] */
export function editCached(key, fn) { const c = qcRead(key); if (!c) return; try { qcWrite(key, fn(c.rows.slice())); } catch { /* ignore */ } }
export function peekCached(key) { const c = qcRead(key); return c ? snapQuery(c.rows) : null; }
// onData(snap, fromCache) ถูกเรียกได้ 2 ครั้ง: ครั้งแรกจากแคช (ทันที) และอีกครั้งเมื่อข้อมูลใหม่ต่างจากเดิม
// maxAge (มิลลิวินาที): ถ้าแคชยังใหม่กว่านี้และไม่มีการเขียนข้อมูลตั้งแต่นั้น ไม่ต้องถามเซิร์ฟเวอร์ซ้ำ
const qcEpoch = new Map();
export function cachedDocs(key, q, onData, { maxAge = 0 } = {}) {
  const c = qcRead(key);
  if (c) { try { onData(snapQuery(c.rows), true); } catch (e) { console.error(e); } }
  if (c && maxAge && Date.now() - c.at < maxAge && qcEpoch.get(key) === writeEpoch) return Promise.resolve(snapQuery(c.rows));
  const epoch = writeEpoch;
  return api('query', qArgs(q)).then((rows) => {
    const same = !!c && JSON.stringify(c.rows) === JSON.stringify(rows);
    qcWrite(key, rows); qcEpoch.set(key, epoch);
    if (!same) onData(snapQuery(rows), false);
    return snapQuery(rows);
  }, (err) => { if (c) return snapQuery(c.rows); throw err; });
}

// Google Sheets ไม่มีระบบอัปเดตทันที จึงดึงข้อมูลใหม่ทุก 20 วินาที
// ทุกรายการที่เฝ้าดูอยู่ใช้รอบเวลาเดียวกัน คำขอจึงถูกรวมส่งเป็นครั้งเดียว (ลดภาระเซิร์ฟเวอร์)
const WATCHERS = new Set();
let pollTimer = null;
function pollAll() { WATCHERS.forEach((t) => t()); }
function ensurePoll() {
  if (WATCHERS.size && !pollTimer) pollTimer = setInterval(pollAll, 20000);
  if (!WATCHERS.size && pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (!document.hidden) pollAll(); });
export function onSnapshot(q, next, onErr) {
  let stopped = false;
  const tick = async () => {
    if (stopped || document.hidden) return;
    let rows;
    try { rows = await api('query', qArgs(q)); } catch (e) { if (!stopped) onErr?.(e); return; }
    if (!stopped) next(snapQuery(rows)); // หน้าเปลี่ยนไปแล้วระหว่างรอ ไม่ต้องวาดผล
  };
  tick();
  WATCHERS.add(tick); ensurePoll();
  return () => { stopped = true; WATCHERS.delete(tick); ensurePoll(); };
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
// เจ้าหน้าที่: ตรวจว่าการเข้าสู่ระบบที่จำไว้ยังใช้ได้ (ตอนเปิดหน้า และตอนกลับมาที่แท็บหลังไม่ได้ใช้นาน)
// ถ้าหมดเวลาแล้ว กลับหน้าเข้าสู่ระบบ แทนที่จะแสดงข้อมูลว่างเปล่า
let lastVerify = 0;
function verifyStaffSession() {
  if (!session?.token || !['admin', 'nurse', 'doctor'].includes(session.role)) return;
  lastVerify = Date.now();
  api('me').catch(() => { /* หมดเวลา: api จัดการพากลับหน้าเข้าสู่ระบบแล้ว · เน็ตหลุด: ไม่ต้องทำอะไร */ });
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - lastVerify > 5 * 60000) verifyStaffSession();
  });
}
function emit(u) { currentUser = u; authCbs.forEach((cb) => cb(u)); }

export const getAuth = () => ({ get currentUser() { return currentUser; } });
export function onAuthStateChanged(_a, cb) {
  authCbs.add(cb);
  (async () => {
    // ใช้ session ที่จำไว้ได้ทันที ไม่ต้องรอตรวจกับเซิร์ฟเวอร์ (ถ้าหมดอายุ คำขอแรกจะพากลับหน้าเข้าสู่ระบบเอง)
    if (session?.role && ['admin', 'nurse', 'doctor'].includes(session.role)) { currentUser = toUser(session); verifyStaffSession(); }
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
export async function signOut() { clearQueryCache(); clearSession(); emit(null); }
export async function sendPasswordResetEmail() { /* ต้นแบบนี้ให้ผู้ดูแลระบบตั้งรหัสใหม่ */ }
// เปิดแอปเร็ว: ใช้ผล lineAuth ที่จำไว้ในเครื่อง (อายุไม่เกินอายุ session ฝั่งเซิร์ฟเวอร์)
export function restoreLineAuth(r) { lastLineAuth = r; }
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
  urlCache.set(r.path, dataUrl); phPut(r.path, dataUrl);
}
// รูปแต่ละรูปมีชื่อไม่ซ้ำและไม่ถูกแก้ทับ จึงเก็บไว้ในเครื่อง (IndexedDB) เปิดครั้งต่อไปไม่ต้องโหลดใหม่
let phDbP = null;
function phDb() {
  if (!phDbP) phDbP = new Promise((res) => {
    try { const r = indexedDB.open('tm-photos', 1); r.onupgradeneeded = () => r.result.createObjectStore('p'); r.onsuccess = () => res(r.result); r.onerror = () => res(null); } catch { res(null); }
  });
  return phDbP;
}
async function phGet(path) {
  const db = await phDb(); if (!db) return null;
  return new Promise((res) => { try { const t = db.transaction('p').objectStore('p').get(path); t.onsuccess = () => res(t.result || null); t.onerror = () => res(null); } catch { res(null); } });
}
async function phPut(path, url) {
  const db = await phDb(); if (!db || typeof url !== 'string' || url.length > 1500000) return;
  try { db.transaction('p', 'readwrite').objectStore('p').put(url, path); } catch { /* ignore */ }
}
export async function getDownloadURL(r) {
  if (urlCache.has(r.path)) return urlCache.get(r.path);
  const p = (async () => {
    const hit = await phGet(r.path);
    if (hit) return hit;
    const url = await api('file', { path: r.path });
    phPut(r.path, url);
    return url;
  })();
  urlCache.set(r.path, p);
  try { return await p; } catch (e) { urlCache.delete(r.path); throw e; }
}
