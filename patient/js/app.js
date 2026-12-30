// ============================================================
// Telemonitoring — แอปคนไข้ (LIFF)
// ============================================================
// ต้นแบบ Google Sheets: ข้อมูลผ่าน Apps Script (ย้ายไป Firebase ได้โดยเปลี่ยนเฉพาะบรรทัด import นี้)
import {
  initializeApp, getAuth, signInWithCustomToken,
  getFirestore, doc, getDoc, setDoc, addDoc, collection, query, where, orderBy, limit, getDocs,
  serverTimestamp, Timestamp, getFunctions, httpsCallable,
  getStorage, ref as sRef, uploadBytes, getDownloadURL, restoreLineAuth, cachedDocs, peekCached, editCached,
} from './gas-firebase.js?v=20261230a';

import { firebaseConfig, REGION, LIFF_ID, OA_BASIC_ID, HOSPITAL_PHONE, HOSPITAL_NAME, SEND_TO_CHAT } from './config.js?v=20261230a';
import {
  evaluateVital, calcBmi, mergeThresholds, metricsOf, insulinName, suggestGlucoseSlot, suggestInsulinSlot,
  GLUCOSE_SLOTS, INSULIN_SLOTS, MEALS, VITAL_TYPES, SYMPTOM_TYPES, SYMPTOM_OPTS,
} from './evaluate.js?v=20261230a';
import { initI18n, getLang, setLang, adoptLang, LOCALE, LANGS, T } from './i18n.js?v=20261230a';
// คำว่า HN: คนไข้อาจไม่เข้าใจ จึงแสดงคำเต็มตามภาษาที่เลือก (สลับภาษาแล้วเปลี่ยนตามทันทีด้วย CSS)
function hnLabel(short = false) {
  const th = short ? 'HN' : 'เลขประจำตัวผู้ป่วย (HN)';
  return `<span data-notr><span data-only="th">${th}</span><span data-only="en">Hospital Number</span><span data-only="ja">${short ? 'Hospital Number' : '病院の患者番号 (Hospital Number) を登録して'}</span></span>`;
}
initI18n();

const APP_NAME = 'Telemonitoring';
const fbApp = initializeApp(firebaseConfig);
const auth = getAuth(fbApp);
const db = getFirestore(fbApp);
const fns = getFunctions(fbApp, REGION);
const storage = getStorage(fbApp);
const callFn = (name, data) => httpsCallable(fns, name)(data).then((r) => r.data);

const $app = document.getElementById('app');
const state = { uid: null, patientId: null, patient: null, name: '', view: 'home', tab: null, range: 14, ocr: false, prefill: null, sel: null };

// ---------- utils ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (sel) => $app.querySelector(sel);
const $$ = (sel) => [...$app.querySelectorAll(sel)];
const toDate = (ts) => (ts?.toDate ? ts.toDate() : ts instanceof Date ? ts : null);
const fmtTime = (d) => (d ? d.toLocaleTimeString(LOCALE(), { hour: '2-digit', minute: '2-digit', hour12: false }) : '');
const fmtDay = (d) => d.toLocaleDateString(LOCALE(), { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' });
const fmtShort = (d) => d.toLocaleDateString(LOCALE(), { day: 'numeric', month: 'short' });
const fmtMon = (d) => d.toLocaleDateString(LOCALE(), { month: 'short' });
const fmtWeekday = (d) => d.toLocaleDateString(LOCALE(), { weekday: 'long' });
const fmtDT = (d) => (d ? `${fmtShort(d)} ${fmtTime(d)}` : '');
const startOfToday = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const localInputValue = (d = new Date()) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const LEVEL_TEXT = { normal: 'อยู่ในเกณฑ์', warning: 'ผิดปกติ · เฝ้าระวัง', critical: 'ต้องติดตามด่วน' };
const LEVEL_SHORT = { normal: 'ปกติ', warning: 'เฝ้าระวัง', critical: 'วิกฤต' };
const SOURCE_TEXT = { manual: 'พิมพ์เอง', photo: 'ถ่ายรูปอุปกรณ์', staff: 'เจ้าหน้าที่บันทึกให้', import: 'ข้อมูลจากระบบเดิม' };
// ป้ายบอกที่มา แสดงเฉพาะค่าที่คนไข้ไม่ได้บันทึกเอง (กันสับสนว่าค่ามาจากไหน)
// ลบรายการที่บันทึกผิดเอง: เฉพาะที่คนไข้บันทึกเอง ภายใน 7 วันหลังบันทึก (เซิร์ฟเวอร์ตรวจซ้ำ)
const DEL_DAYS = 7;
const DEL = new Map();
const canDelete = (v) => !!v && !!state.uid && v.enteredBy === state.uid && v.source !== 'staff' && v.source !== 'import'
  && Date.now() - toDate(v.createdAt || v.takenAt).getTime() < DEL_DAYS * 86400000;
function delBtn(col, id, v) {
  if (!id || !canDelete(v)) return '';
  const when = toDate(col === 'meals' ? v.eatenAt : v.takenAt);
  DEL.set(id, { col, text: col === 'meals' ? `อาหารมื้อ${mealLabel(v.meal)}` : vitalPlain(v), when });
  return `<button type="button" class="del-btn" data-del="${esc(id)}" aria-label="ลบรายการนี้">${ICON.trash()}</button>`;
}
const srcBadge = (v) => (v.source === 'staff' || v.source === 'import' ? ` <span class="src-badge">${SOURCE_TEXT[v.source]}</span>` : '');
const U = (type) => VITAL_TYPES[type]?.unit || '';
const slotLabel = (id) => GLUCOSE_SLOTS.find((s) => s.id === id)?.label || INSULIN_SLOTS.find((s) => s.id === id)?.label || 'ไม่ระบุ';
const mealLabel = (id) => MEALS.find((m) => m.id === id)?.label || '';
const hasProgram = (p) => (state.patient?.programs || []).includes(p);
const myMetrics = () => metricsOf(state.patient || {});
const rxList = () => state.patient?.insulin || [];
const rxById = (id) => rxList().find((r) => r.id === id);

function toast(msg, ms = 2800) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, ms);
}

// เปลี่ยนภาษา: บันทึกในเครื่อง + แจ้งเซิร์ฟเวอร์ (ใช้กับข้อความ LINE) แล้ววาดหน้าปัจจุบันใหม่
function chooseLang(l) {
  setLang(l);
  if (state.uid) callFn('setLang', { lang: l }).catch(() => {});
  document.querySelectorAll('[data-lang]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === l)));
  // ข้อความบนจอแปลให้ทันที วาดใหม่เฉพาะหน้าที่มีวันที่/เวลา
  if (state.patientId && state.view && state.view !== 'register') go(state.view);
}
const langSwitchHtml = () => `<div class="lang-switch" role="group" aria-label="Language">${LANGS.map((l) =>
  `<button type="button" data-lang="${l.id}" aria-pressed="${getLang() === l.id}" data-notr>${l.label}</button>`).join('')}</div>`;
function bindLang() {
  document.querySelectorAll('[data-lang]').forEach((b) => b.addEventListener('click', () => chooseLang(b.dataset.lang)));
}
function langSheet() {
  const ov = document.createElement('div');
  ov.className = 'overlay';
  ov.innerHTML = `<div class="overlay-card"><b data-notr>ภาษา · Language · 言語</b>${langSwitchHtml()}<button class="btn btn-outline btn-block" id="langClose">ปิด</button></div>`;
  document.body.appendChild(ov);
  const close = () => ov.remove();
  ov.addEventListener('click', (e) => { if (e.target === ov) close(); });
  ov.querySelector('#langClose').addEventListener('click', close);
  ov.querySelectorAll('[data-lang]').forEach((b) => b.addEventListener('click', () => { close(); chooseLang(b.dataset.lang); }));
}

function askDelete(id) {
  const it = DEL.get(id);
  if (!it) return;
  const ov = document.createElement('div');
  ov.className = 'overlay';
  ov.innerHTML = `<div class="overlay-card"><b>ลบรายการนี้?</b>
    <div class="del-what"><span data-notr>${esc(it.text)}</span><span class="muted">${esc(fmtDay(it.when))} · ${esc(fmtTime(it.when))} น.</span></div>
    <p class="hint">ลบแล้วกู้คืนไม่ได้ หากต้องการบันทึกค่าที่ถูกต้อง ให้บันทึกใหม่ได้เลยค่ะ</p>
    <div class="actions row2"><button class="btn btn-outline" id="delNo">ยกเลิก</button><button class="btn btn-danger" id="delYes">ลบ</button></div></div>`;
  document.body.appendChild(ov);
  const close = () => ov.remove();
  ov.addEventListener('click', (e) => { if (e.target === ov) close(); });
  ov.querySelector('#delNo').addEventListener('click', close);
  ov.querySelector('#delYes').addEventListener('click', async (e) => {
    const b = e.currentTarget; b.disabled = true; b.textContent = 'กำลังลบ…';
    try {
      await callFn('deleteMyEntry', { col: it.col, id });
      DEL.delete(id); close(); toast('ลบเรียบร้อย');
      dropCached(it.col === 'vitals' ? 'v90' : 'meals', id);
      if (it.col === 'vitals') {
        try { const ps = await getDoc(doc(db, 'patients', state.patientId)); if (ps.exists()) state.patient = { ...state.patient, ...ps.data() }; } catch { /* ใช้ค่าเดิม */ }
      }
      go(state.view);
    } catch (err) { b.disabled = false; b.textContent = 'ลบ'; toast(err.message || 'ลบไม่สำเร็จ'); }
  });
}
document.addEventListener('click', (e) => {
  const b = e.target.closest?.('[data-del]');
  if (!b) return;
  e.preventDefault(); e.stopPropagation();
  askDelete(b.dataset.del);
}, true);

// นับรอบการเปลี่ยนหน้า: ข้อมูลที่โหลดเสร็จช้าจะไม่วาดทับหน้าอื่น
let SEQ = 0;
const viewAlive = () => { const my = SEQ; return () => my === SEQ; };
function render(html) {
  SEQ++;
  $app.innerHTML = html;
  window.scrollTo(0, 0);
  hideSplash();
}

// หน้าเปิดแอป: แสดงอย่างน้อย 0.5 วินาทีนับจากเปิดหน้า แล้วค่อยจางหายเมื่อหน้าแรกพร้อม
function hideSplash() {
  const el = document.getElementById('splash');
  if (!el || el.dataset.out) return;
  el.dataset.out = '1';
  const wait = Math.max(0, 500 - performance.now());
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 380); }, wait);
}

function screenMessage(title, text, extra = '') {
  render(`<div class="center-screen">
    <div class="brand"><span class="logo">${ICON.pulse('#FFFFFF', 22)}</span>${APP_NAME}</div>
    ${HOSPITAL_NAME ? `<p class="hosp">${esc(HOSPITAL_NAME)}</p>` : ''}
    <h1>${esc(title)}</h1><p>${text}</p>${extra}</div>`);
}

/** ค่าพร้อมหน่วย — ใช้ทุกที่ที่แสดงค่า (HTML) */
function vitalText(v) {
  const x = v.values || {};
  switch (v.type) {
    case 'bp': return `ความดัน <b>${x.sys}/${x.dia}</b> mmHg${x.pulse ? ` · ชีพจร <b>${x.pulse}</b> ครั้ง/นาที` : ''}`;
    case 'glucose': return `น้ำตาล${esc(slotLabel(v.context))} <b>${x.mgdl}</b> mg/dL`;
    case 'weight': return `น้ำหนัก <b>${x.kg}</b> kg${v.bmi ? ` · BMI ${v.bmi}` : ''}`;
    case 'waist': return `รอบเอว <b>${x.cm}</b> cm`;
    case 'temp': return `อุณหภูมิ <b>${x.c}</b> °C`;
    case 'spo2': return `ออกซิเจน <b>${x.pct}</b> %${x.pulse ? ` · ชีพจร <b>${x.pulse}</b> ครั้ง/นาที` : ''}`;
    case 'insulin': return x.missed ? `อินซูลิน${esc(slotLabel(v.context))} <b>ไม่ได้ฉีด</b>` : `อินซูลิน <b>${x.units}</b> ยูนิต · ${esc(slotLabel(v.context))}`;
    case 'stool': return `ขับถ่าย <b>${x.count}</b> ครั้ง/วัน · ${esc(SYMPTOM_OPTS.form[x.form] || '')}${x.blood ? ' · <b>มีเลือดปน</b>' : ''}`;
    case 'rash': return `ผื่น <b>${esc(SYMPTOM_OPTS.status[x.status] || '')}</b>${x.itch ? ` · ${esc(SYMPTOM_OPTS.itch[x.itch])}` : ''}`;
    case 'wound': return `แผล <b>${esc(SYMPTOM_OPTS.status[x.status] || '')}</b>${x.discharge ? ` · ${esc(SYMPTOM_OPTS.discharge[x.discharge])}` : ''}${typeof x.pain === 'number' ? ` · ปวด ${x.pain}/10` : ''}`;
    default: return '';
  }
}
/** ค่าพร้อมหน่วย (ข้อความล้วน สำหรับข้อความ LINE / CSV) */
function vitalPlain(v) { return vitalText(v).replace(/<[^>]+>/g, ''); }

// ---------- icons (เส้นบาง ชุดเดียวกัน) ----------
const svg = (paths, color = 'currentColor', size = 22, w = 1.9) =>
  `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
const ICON = {
  trash: (c = '#8A94A6') => svg('<path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/><path d="M10 11v6M14 11v6"/>', c, 18),
  pulse: (c, s) => svg('<path d="M3 12h4l2-5 4 10 2-5h6"/>', c, s, 2.2),
  back: (c = '#303133') => svg('<path d="M15 5l-7 7 7 7"/>', c),
  home: (c) => svg('<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/>', c),
  trend: (c) => svg('<path d="M3 17l5-6 4 3 5-7 4 4"/><path d="M3 21h18"/>', c),
  rash: (c) => svg('<circle cx="8" cy="8" r="1.6"/><circle cx="15" cy="7" r="1.2"/><circle cx="11" cy="13" r="1.8"/><circle cx="17" cy="14" r="1.3"/><circle cx="7" cy="17" r="1.2"/><circle cx="14" cy="19" r="1"/>', c, 22, 2),
  wound: (c) => svg('<rect x="3" y="8.5" width="18" height="7" rx="3.5" transform="rotate(-35 12 12)"/><path d="M10.5 10.5h.01M13.5 13.5h.01M10.5 13.5h.01M13.5 10.5h.01"/>', c, 22, 2),
  stool: (c) => svg('<path d="M12 3c3.5 4.5 6 7.7 6 10.7a6 6 0 0 1-12 0C6 10.7 8.5 7.5 12 3z"/><path d="M9.5 14.5c.6 1.2 1.5 1.8 2.5 1.8"/>', c, 22, 2),
  report: (c) => svg('<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 13h6M10 17h6"/>', c),
  globe: (c) => svg('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/>', c, 18),
  chat: (c) => svg('<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>', c),
  heart: (c) => svg('<path d="M20.8 8.6a5 5 0 0 0-8.8-3.2 5 5 0 0 0-8.8 3.2c0 5.4 8.8 10.4 8.8 10.4s8.8-5 8.8-10.4z"/>', c, 20),
  drop: (c) => svg('<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/>', c, 20),
  scale: (c) => svg('<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M9 9a4 4 0 0 1 6 0l-2 2"/>', c, 20),
  bowl: (c) => svg('<path d="M4 11h16M5 11a7 7 0 0 0 14 0"/><path d="M9 4c0 2 2 2 2 4M13 4c0 2 2 2 2 4"/>', c, 20),
  thermo: (c) => svg('<path d="M14 14.8V5a2 2 0 0 0-4 0v9.8a4 4 0 1 0 4 0z"/><path d="M12 11v6"/>', c, 20),
  o2: (c) => svg('<rect x="3" y="7" width="18" height="10" rx="5"/><circle cx="9" cy="12" r="2.2"/><path d="M15 10.5h2l-2 3h2"/>', c, 20),
  syringe: (c) => svg('<path d="M18 2l4 4M16 4l4 4M19 5l-9 9M7 11l6 6M4 20l3.5-3.5M8.5 9.5l6 6-3 3-6-6z"/>', c, 20),
  scan: (c, s = 22) => svg('<path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/><rect x="8" y="9" width="8" height="6" rx="1"/>', c, s),
  image: (c, s = 20) => svg('<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="9" cy="10" r="1.8"/><path d="M20.5 16l-5-5-8 8.5"/>', c, s, 2),
  camera: (c, s = 36) => svg('<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>', c, s, s < 30 ? 2 : 1.6),
  download: (c) => svg('<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>', c, 18),
  user: (c) => `<svg aria-hidden="true" width="52" height="52" viewBox="0 0 24 24" fill="${c}"><circle cx="12" cy="8.5" r="4"/><path d="M4 20c1.4-4 4.4-6 8-6s6.6 2 8 6z"/></svg>`,
  cal: (c) => svg('<rect x="3" y="5" width="18" height="16" rx="2.5"/><path d="M8 3v4M16 3v4M3 10h18"/>', c, 26),
};

const METRIC_UI = {
  bp: { label: 'ความดัน', icon: ICON.heart, color: '#D9534F', cls: 't-red', view: 'bp' },
  glucose: { label: 'น้ำตาล', icon: ICON.drop, color: '#1B5E8F', cls: 't-aqua', view: 'glucose' },
  weight: { label: 'น้ำหนัก', icon: ICON.scale, color: '#3E6BC9', cls: 't-blue', view: 'weight' },
  temp: { label: 'อุณหภูมิ', icon: ICON.thermo, color: '#C9701A', cls: 't-orange', view: 'temp' },
  spo2: { label: 'ออกซิเจน', icon: ICON.o2, color: '#3E6BC9', cls: 't-blue', view: 'spo2' },
  insulin: { label: 'อินซูลิน', icon: ICON.syringe, color: '#6A55C2', cls: 't-purple', view: 'insulin' },
  rash: { label: 'ผื่น', icon: ICON.rash, color: '#C2417A', cls: 't-pink', view: 'rash' },
  wound: { label: 'แผล', icon: ICON.wound, color: '#B4572E', cls: 't-orange', view: 'wound' },
  stool: { label: 'ขับถ่าย', icon: ICON.stool, color: '#7A6A3A', cls: 't-sand', view: 'stool' },
};

function navHtml(active) {
  const item = (id, label, icon) => `<button data-nav="${id}" ${active === id ? 'aria-current="page"' : ''}>${icon(active === id ? '#1B5E8F' : '#55687A')}<span>${label}</span></button>`;
  return `<nav class="nav" aria-label="เมนูหลัก"><div class="inner">
    ${item('trend', 'แนวโน้ม', ICON.trend)}
    ${item('export', 'รายงานผล', ICON.report)}
    <button data-nav="home" class="nav-home" ${active === 'home' ? 'aria-current="page"' : ''} aria-label="หน้าแรก"><span class="nav-home-ic">${ICON.home('#FFFFFF')}</span><span>หน้าแรก</span></button>
    ${item('appts', 'นัดหมาย', ICON.cal)}
    ${item('chat', 'ข้อความ', ICON.chat)}
  </div></nav>`;
}

function bindNav() {
  $$('[data-nav]').forEach((b) => b.addEventListener('click', () => {
    const v = b.dataset.nav;
    if (v === 'chat') return openNurseChat();
    go(v);
  }));
  $$('[data-back]').forEach((b) => b.addEventListener('click', () => go(b.dataset.back || 'home')));
}

const chatTag = () => `[${APP_NAME}${HOSPITAL_NAME ? ' ' + HOSPITAL_NAME : ''}]`;
function openNurseChat(text = `${chatTag()} `) {
  const url = `https://line.me/R/oaMessage/${encodeURIComponent(OA_BASIC_ID)}/?${encodeURIComponent(text)}`;
  if (window.liff?.isInClient?.()) liff.openWindow({ url, external: false });
  else window.location.href = url;
}

function topbar(title, sub = '', back = 'home') {
  return `<header class="topbar"><button class="icon-btn" data-back="${back}" aria-label="กลับ">${ICON.back()}</button>
    <h1>${esc(title)}</h1>${sub ? `<span class="sub">${esc(sub)}</span>` : ''}</header>`;
}

// ============================================================
// เริ่มต้น: LIFF → เซิร์ฟเวอร์
// ============================================================
async function boot() {
  try {
    await liff.init({ liffId: LIFF_ID });
  } catch (err) {
    console.error(err);
    const detail = `${err?.code || ''} ${err?.message || err || ''}`.trim().slice(0, 200);
    return screenMessage('เปิดแอปไม่สำเร็จ', 'กรุณาเปิดจากเมนูใน LINE อีกครั้ง',
      `<p style="font-size:12px;color:#8a94a6;word-break:break-all;margin-top:12px">รหัสสำหรับเจ้าหน้าที่: ${esc(detail)}<br>LIFF ${esc(LIFF_ID)}<br>${esc(location.origin + location.pathname)}</p>`);
  }
  if (!liff.isLoggedIn()) {
    liff.login({ redirectUri: location.href });
    return;
  }
  const params = new URLSearchParams(location.search);
  if (params.get('staff')) return staffLink(params.get('staff'));

  // เปิดแอปเร็ว: ถ้าเคยเข้าใช้ในเครื่องนี้ไม่เกิน 5 ชม. แสดงหน้าแรกทันที แล้วค่อยตรวจกับเซิร์ฟเวอร์เบื้องหลัง
  let sub = '';
  try { sub = liff.getDecodedIDToken()?.sub || ''; } catch { sub = ''; }
  const cached = readBoot(sub);
  if (cached) {
    try {
      await applyAuth(cached, params, true);
      authFresh(params, sub).catch(() => {});
      return;
    } catch (err) { console.warn('fast boot skipped', err); }
  }
  try {
    await authFresh(params, sub, true);
  } catch (err) {
    console.error(err);
    screenMessage('เชื่อมต่อไม่สำเร็จ', 'กรุณาปิดแล้วเปิดใหม่อีกครั้ง หากยังไม่ได้ ติดต่อพยาบาล Tele ค่ะ');
  }
}

const BOOT_KEY = 'tm-boot-v1';
const BOOT_TTL = 5 * 3600 * 1000;
function readBoot(sub) {
  try {
    const c = JSON.parse(localStorage.getItem(BOOT_KEY) || 'null');
    if (c && sub && c.sub === sub && c.data?.state === 'active' && Date.now() - c.at < BOOT_TTL) return c.data;
  } catch { /* ignore */ }
  return null;
}
function saveBoot(sub, data) {
  try {
    if (sub && data?.state === 'active') localStorage.setItem(BOOT_KEY, JSON.stringify({ sub, at: Date.now(), data }));
    else localStorage.removeItem(BOOT_KEY);
  } catch { /* ignore */ }
}

/** ขอ session ใหม่จากเซิร์ฟเวอร์ (first = ยังไม่มีหน้าใดแสดง) */
async function authFresh(params, sub, first = false) {
  const res = await httpsCallable(fns, 'lineAuth')({ idToken: liff.getIDToken() });
  const data = res.data;
  saveBoot(sub, data);
  const wasActive = !!state.patientId;
  if (!first && wasActive && data.state === 'active' && data.patientId === state.patientId) {
    // อัปเดต session/ข้อมูลเบื้องหลัง ไม่เปลี่ยนหน้าที่คนไข้กำลังใช้อยู่
    await signInWithCustomToken(auth, data.token);
    state.avatar = data.avatar || state.avatar;
    if (data.patient) state.patient = data.patient;
    state.ocr = !!data.ocr;
    if (state.view === 'home' && !document.querySelector('.save-state.saving')) viewHome();
    return;
  }
  await applyAuth(data, params, false);
}

async function applyAuth(data, params, fromCache) {
  const { token, state: regState, displayName, patientId, ocr, patient, avatar } = data;
  restoreLineAuth(data);
  state.avatar = avatar || '';
  const cred = await signInWithCustomToken(auth, token);
  state.uid = cred.user.uid;
  state.name = displayName || '';
  state.ocr = !!ocr;
  if (regState === 'active') {
    state.patientId = patientId;
    if (patient) state.patient = patient; else await loadPatient();
    adoptLang(state.patient?.lang);
    go(params.get('view') === 'export' ? 'export' : 'home');
  } else if (fromCache) {
    throw new Error('cache not active');
  } else {
    state.patientId = null;
    if (regState === 'pending') {
      viewPending();
    } else if (regState === 'rejected') {
      screenMessage('ยังลงทะเบียนไม่สำเร็จ', 'กรุณาติดต่อพยาบาล Tele เพื่อตรวจสอบข้อมูลอีกครั้งค่ะ',
        '<button class="btn btn-outline" id="chat">ส่งข้อความถึงพยาบาล</button>');
      $('#chat').addEventListener('click', () => openNurseChat());
    } else {
      viewRegister();
    }
  }
}

async function loadPatient() {
  const snap = await getDoc(doc(db, 'patients', state.patientId));
  state.patient = snap.exists() ? snap.data() : null;
}

function go(view) {
  state.view = view;
  const views = {
    home: viewHome, bp: () => viewMeasure('bp'), weight: () => viewMeasure('weight'), temp: () => viewMeasure('temp'),
    spo2: () => viewMeasure('spo2'), glucose: viewGlucose, insulin: viewInsulin, food: viewFood, trend: viewTrend, export: viewExport,
    appts: viewAppts, meals: viewMealHistory, rash: () => viewSymptom('rash'), wound: () => viewSymptom('wound'), stool: () => viewSymptom('stool'),
  };
  (views[view] || viewHome)();
}

// ============================================================
// ผูก LINE ของเจ้าหน้าที่ (เปิดจาก QR ในหลังบ้าน)
// ============================================================
async function staffLink(code) {
  screenMessage('กำลังผูก LINE กับบัญชีเจ้าหน้าที่', '<span class="spinner" style="display:inline-block"></span>');
  try {
    const res = await httpsCallable(fns, 'linkStaffLine')({ idToken: liff.getIDToken(), code });
    screenMessage('ผูก LINE สำเร็จ', `บัญชี LINE "${esc(res.data.name)}" จะได้รับแจ้งเตือนจากระบบแล้วค่ะ`,
      '<button class="btn btn-primary" id="close">ปิดหน้านี้</button>');
  } catch (err) {
    screenMessage('ผูก LINE ไม่สำเร็จ', esc(err.message || 'กรุณาขอรหัสใหม่ในหลังบ้าน'),
      '<button class="btn btn-outline" id="close">ปิดหน้านี้</button>');
  }
  $('#close')?.addEventListener('click', () => liff.closeWindow());
}

// ============================================================
// ลงทะเบียน
// ============================================================
function viewRegister() {
  let avatar = '';
  let gender = '';
  state.view = 'register';
  render(`
  ${langSwitchHtml()}
  <header class="reg-head"><h1>ลงทะเบียนใช้งาน</h1><p>${APP_NAME}${HOSPITAL_NAME ? ' · ' + esc(HOSPITAL_NAME) : ''}</p></header>
  <main class="content no-nav">
    <label class="avatar-pick">
      <span class="avatar big" id="avPrev">${ICON.user('#8CC6E6')}</span>
      <span class="badge">${ICON.camera('#FFFFFF', 18)}</span>
      <input type="file" id="avFile" accept="image/*" class="vh" aria-label="เพิ่มรูปโปรไฟล์">
      <span class="link">เพิ่มรูปโปรไฟล์ (ไม่บังคับ)</span>
    </label>
    <form class="panel" id="reg" novalidate>
      <div class="two">
        <label class="field">ชื่อ<input name="firstName" required maxlength="80" autocomplete="given-name"></label>
        <label class="field">นามสกุล<input name="lastName" required maxlength="80" autocomplete="family-name"></label>
      </div>
      <p class="hint only-foreign" style="margin:-4px 0 4px">กรุณากรอกชื่อ-นามสกุลเป็นตัวอักษรภาษาอังกฤษ เพื่อให้เจ้าหน้าที่อ่านได้</p>
      <label class="field">เบอร์โทรศัพท์<input name="phone" type="tel" inputmode="tel" required maxlength="20" autocomplete="tel" placeholder="08X-XXX-XXXX"></label>
      <div class="field" role="radiogroup" aria-label="เพศ">เพศ
        <div class="choice-row">
          <button type="button" class="choice" data-g="male" aria-checked="false" role="radio">ชาย</button>
          <button type="button" class="choice" data-g="female" aria-checked="false" role="radio">หญิง</button>
        </div>
      </div>
      <div class="two">
        <label class="field">ส่วนสูง (cm)<input name="heightCm" inputmode="numeric" maxlength="3" placeholder="เช่น 158"></label>
        <label class="field">วันเกิด<input name="birthDate" type="date" required></label>
      </div>
      <label class="check"><input type="checkbox" name="consent" required>
        <span>ยินยอมให้โรงพยาบาลเก็บและใช้ข้อมูลสุขภาพที่บันทึก เพื่อการดูแลรักษาโดยทีมแพทย์และพยาบาล</span></label>
    </form>
    <p class="hint center">ส่วนสูงใช้คำนวณ BMI · พยาบาลจะตรวจสอบข้อมูลและใส่ ${hnLabel()} ให้ก่อนเปิดให้บันทึกค่า</p>
    <div class="notice red">ระบบนี้ไม่ใช่ช่องทางฉุกเฉิน หากมีอาการรุนแรง โทรห้องฉุกเฉิน 038-324111</div>
  </main>
  <div class="footer-bar"><button class="btn btn-primary btn-block" id="submit">ส่งข้อมูลลงทะเบียน</button></div>`);
  bindLang();

  $$('[data-g]').forEach((b) => b.addEventListener('click', () => {
    gender = b.dataset.g;
    $$('[data-g]').forEach((x) => x.setAttribute('aria-checked', String(x.dataset.g === gender)));
  }));
  $('#avFile').addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const blob = await compressImage(f, 240, [0.75, 0.6, 0.45, 0.35], 26 * 1024);
      avatar = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = rej; fr.readAsDataURL(blob); });
      $('#avPrev').innerHTML = `<img src="${esc(avatar)}" alt="รูปโปรไฟล์">`;
    } catch (err) { toast(err.message || 'เปิดรูปไม่ได้'); }
  });

  $('#submit').addEventListener('click', async () => {
    const f = $('#reg');
    const data = Object.fromEntries(new FormData(f).entries());
    if (!data.firstName || !data.lastName || !data.birthDate || !data.phone) return toast('กรุณากรอกข้อมูลให้ครบ');
    // ชื่อภาษาญี่ปุ่น/จีน เจ้าหน้าที่อ่านไม่ได้ → ให้กรอกเป็นตัวอักษรภาษาอังกฤษ
    if (/[\u3040-\u30ff\u3400-\u9fff\uff00-\uffef\uac00-\ud7af]/.test(data.firstName + data.lastName)) return toast('กรุณากรอกชื่อเป็นตัวอักษรภาษาอังกฤษ');
    if (!gender) return toast('กรุณาเลือกเพศ');
    const h = data.heightCm ? Number(data.heightCm) : null;
    if (h !== null && !(h >= 50 && h <= 250)) return toast('กรุณาตรวจสอบส่วนสูง (50–250 cm)');
    if (!f.consent.checked) return toast('กรุณากดยินยอมก่อนส่งข้อมูล');
    const btn = $('#submit');
    btn.disabled = true;
    try {
      await setDoc(doc(db, 'registrations', state.uid), {
        lineUserId: state.uid.replace(/^line:/, ''),
        displayName: state.name,
        firstName: data.firstName.trim(), lastName: data.lastName.trim(),
        birthDate: data.birthDate, phone: data.phone.trim(), gender, heightCm: h,
        consent: true, consentAt: serverTimestamp(), lang: getLang(),
        status: 'pending', createdAt: serverTimestamp(),
      });
      if (avatar) { try { await callFn('setAvatar', { avatar }); state.avatar = avatar; } catch (err) { console.error(err); } }
      viewPending();
    } catch (err) {
      console.error(err);
      toast('ส่งข้อมูลไม่สำเร็จ กรุณาลองใหม่');
      btn.disabled = false;
    }
  });
}

function viewPending() {
  screenMessage('ส่งข้อมูลแล้ว รอพยาบาลยืนยัน',
    'เมื่อยืนยันเรียบร้อย จะมีข้อความแจ้งใน LINE แล้วเปิดแอปนี้อีกครั้งเพื่อเริ่มบันทึกค่ะ',
    '<button class="btn btn-outline" id="close">ปิดหน้านี้</button>');
  $('#close').addEventListener('click', () => liff.closeWindow());
}

// ============================================================
// ถ่ายรูปหน้าจอเครื่องวัด → อ่านตัวเลข (OCR)
// ============================================================
const scanInput = (kind, cam = true) => `<input type="file" accept="image/*" ${cam ? 'capture="environment" ' : ''}class="vh" data-scan="${kind}" aria-label="${cam ? 'ถ่ายรูปหน้าจอเครื่องวัด' : 'เลือกรูปจากคลังรูป'}">`;
// เลือกรูปได้ 2 ทาง: ถ่ายรูปใหม่ (เปิดกล้อง) หรือเลือกจากคลังรูปในมือถือ
const scanAlt = (kind) => `<label class="scan-alt">${ICON.image('#1B5E8F', 18)} <span>เลือกรูปจากคลัง</span>${scanInput(kind, false)}</label>`;
function photoPicker(label) {
  return `<div class="photo-drop" id="drop">
      <span id="dropText" style="display:flex;flex-direction:column;align-items:center;gap:6px">${ICON.camera('#1B5E8F')}<b>${esc(label)}</b></span>
      <div class="pick-row">
        <label class="btn btn-primary pick-btn">${ICON.camera('#FFFFFF', 20)}<span>ถ่ายรูป</span><input type="file" id="fileCam" accept="image/*" capture="environment" class="vh" aria-label="ถ่ายรูป"></label>
        <label class="btn btn-outline pick-btn">${ICON.image('#1B5E8F', 20)}<span>เลือกจากคลังรูป</span><input type="file" id="file" accept="image/*" class="vh" aria-label="เลือกจากคลังรูป"></label>
      </div>
    </div>`;
}

function bindScan() {
  $$('[data-scan]').forEach((inp) => inp.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) await runOcr(f, inp.dataset.scan);
  }));
}

async function runOcr(file, kind) {
  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  overlay.innerHTML = '<div class="overlay-card"><span class="spinner"></span><b>กำลังอ่านตัวเลขจากรูป…</b><span class="muted">ใช้เวลาประมาณ 3–10 วินาที</span></div>';
  document.body.appendChild(overlay);
  try {
    // รูปสำหรับอ่านตัวเลข: 800px พอสำหรับตัวเลขบนหน้าจอเครื่องวัด ไฟล์เล็กลงหลายเท่า ส่งเร็วขึ้น
    const blob = await compressImage(file, 800, [0.72, 0.6, 0.5], 300 * 1024);
    const dataUrl = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(blob); });
    const r = await callFn('ocrReading', { kind: kind === 'auto' ? '' : kind, b64: String(dataUrl).split(',')[1] });
    const target = kind === 'auto' ? r.kind : kind;
    if (r.kind === 'unknown' || !METRIC_UI[target]) {
      toast('อ่านตัวเลขไม่ได้ กรุณาถ่ายใหม่ให้เห็นหน้าจอชัด หรือพิมพ์ตัวเลขเอง', 4500);
      if (kind !== 'auto') go(kind);
      return;
    }
    if (!myMetrics().includes(target)) { toast('ค่านี้ยังไม่ได้เปิดให้บันทึก กรุณาติดต่อพยาบาล', 4000); return; }
    state.prefill = { kind: target, values: r.values, confidence: r.confidence, photo: URL.createObjectURL(blob) };
    go(target);
  } catch (err) {
    console.error(err);
    toast(err.message || 'อ่านรูปไม่สำเร็จ กรุณาพิมพ์ตัวเลขเอง', 4500);
  } finally {
    overlay.remove();
  }
}

function takePrefill(kind) {
  const p = state.prefill && state.prefill.kind === kind ? state.prefill : null;
  state.prefill = null;
  return p;
}

function prefillBanner(p) {
  if (!p) return '';
  return `<section class="ocr-banner ${p.confidence === 'high' ? '' : 'low'}">
    <img src="${esc(p.photo)}" alt="รูปหน้าจอเครื่องวัดที่ถ่าย">
    <div><b>${p.confidence === 'high' ? 'อ่านตัวเลขจากรูปแล้ว' : 'อ่านได้ไม่ชัด'}</b>
    <span>กรุณาตรวจว่าตัวเลขตรงกับหน้าจอเครื่อง ถ้าไม่ตรงแก้ได้เลยก่อนกดบันทึก</span></div></section>`;
}

const noteField = () => '<label class="field">หมายเหตุ / อาการที่อยากแจ้ง (ถ้ามี)<textarea id="note" maxlength="300" rows="2" placeholder="เช่น เวียนหัว ปวดศีรษะ ลืมทานยา"></textarea></label>';
const SCAN_SUB = { bp: 'ระบบอ่านค่าตัวบน ตัวล่าง และชีพจรให้', glucose: 'ระบบอ่านค่าน้ำตาลให้', weight: 'ระบบอ่านน้ำหนักให้', temp: 'ระบบอ่านอุณหภูมิให้', spo2: 'ระบบอ่านค่าออกซิเจนและชีพจรให้' };
const scanButton = (kind) => (state.ocr
  ? `<label class="scan-card"><span class="ic">${ICON.camera('#FFFFFF', 28)}</span><span><b>ถ่ายรูปหน้าจออุปกรณ์</b><small>${esc(SCAN_SUB[kind] || 'ระบบอ่านตัวเลขให้')}</small></span>${scanInput(kind)}</label>${scanAlt(kind)}` : '');

// ============================================================
// วันนี้
// ============================================================
async function viewHome() {
  const p = state.patient || {};
  const L = p.latest || {};
  const metrics = myMetrics();
  // ค่าผิดปกติแสดงทั้งกล่องเป็นสีของระดับ (เฝ้าระวัง = ส้ม · วิกฤต = แดง)
  const tile = (cls, label, num, unit, lv) => `<div class="tile ${lv === 'critical' ? 't-crit' : lv === 'warning' ? 't-warn' : cls}"><span class="label">${label}${lv && lv !== 'normal' ? ` · <b>${LEVEL_SHORT[lv]}</b>` : ''}</span><span class="num">${num} <small>${unit}</small></span></div>`;
  const tiles = [];
  if (L.bp) tiles.push(tile('t-blue', 'ความดัน', `${L.bp.values.sys}/${L.bp.values.dia}`, 'mmHg', L.bp.level));
  if (L.bp?.values?.pulse) tiles.push(tile('t-blue', 'ชีพจร', L.bp.values.pulse, 'ครั้ง/นาที'));
  if (L.glucose) tiles.push(tile('t-aqua', `น้ำตาล${esc(slotLabel(L.glucose.context))}`, L.glucose.values.mgdl, 'mg/dL', L.glucose.level));
  if (L.spo2) tiles.push(tile('t-blue', 'ออกซิเจนปลายนิ้ว', L.spo2.values.pct, '%', L.spo2.level));
  if (L.temp) tiles.push(tile('t-orange', 'อุณหภูมิ', L.temp.values.c, '°C', L.temp.level));
  if (L.weight) {
    const bmi = calcBmi(L.weight.values.kg, p.heightCm);
    tiles.push(tile('t-slate', `น้ำหนัก${bmi ? ` · BMI ${bmi}` : ''}`, L.weight.values.kg, 'kg'));
  }

  const actions = metrics.map((m) => [METRIC_UI[m].view, METRIC_UI[m].label, METRIC_UI[m].icon(METRIC_UI[m].color), METRIC_UI[m].cls]);
  if (hasProgram('food')) actions.push(['food', 'อาหาร', ICON.bowl('#C9701A'), 't-orange']);
  const initials = esc(((p.firstName || state.name || '').trim().slice(0, 2)) || '•');
  const canScan = state.ocr && metrics.some((m) => ['bp', 'glucose', 'weight', 'temp', 'spo2'].includes(m));

  render(`
  <header class="hello"><div><span class="date">${esc(fmtDay(new Date()))}${HOSPITAL_NAME ? ' · ' + esc(HOSPITAL_NAME) : ''}</span>
    <h1>สวัสดีค่ะ ${esc(p.firstName ? `คุณ${p.firstName}` : state.name)}</h1></div>
    <span class="hello-side"><button class="lang-btn" id="langBtn" aria-label="ภาษา · Language" data-notr>${ICON.globe('#1B5E8F')}${LANGS.find((l) => l.id === getLang()).short}</button>
    <span class="avatar" data-notr>${state.avatar ? `<img src="${esc(state.avatar)}" alt="">` : initials}</span></span></header>
  <main class="content">
    ${canScan ? `<label class="scan-hero"><span class="ic">${ICON.scan('#FFFFFF', 26)}</span><span><b>ถ่ายรูปอุปกรณ์</b></span>${scanInput('auto')}</label>${scanAlt('auto')}` : ''}
    <section class="panel">
      <div class="panel-title"><h2>บันทึกค่า</h2></div>
      <div class="action-grid">${actions.map(([id, label, ic, cls]) =>
        `<button class="action-tile" data-go="${id}"><span class="ic ${cls}">${ic}</span>${label}</button>`).join('')}</div>
    </section>
    ${tiles.length ? `<section style="display:flex;flex-direction:column;gap:10px">
      <div class="panel-title"><h2>ค่าล่าสุด</h2><a href="#" data-nav="trend">ดูแนวโน้ม</a></div><div class="tiles">${tiles.join('')}</div></section>` : ''}
    <section class="appt-card" id="apptCard" hidden></section>
    <section class="panel"><div class="panel-title"><h2>บันทึกวันนี้</h2></div><div class="list" id="today"><div class="empty">กำลังโหลด…</div></div></section>
    ${hasProgram('food') ? '<section class="panel"><div class="panel-title"><h2>อาหารวันนี้</h2><a href="#" data-go="meals">ดูย้อนหลัง</a></div><div class="list" id="meals"><div class="empty">กำลังโหลด…</div></div></section>' : ''}
  </main>
  ${navHtml('home')}`);
  bindNav();
  $('#langBtn')?.addEventListener('click', langSheet);
  bindScan();
  $$('a[data-nav]').forEach((a) => a.addEventListener('click', (e) => e.preventDefault()));
  $$('[data-go]').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));

  $$('a[data-go]').forEach((a) => a.addEventListener('click', (e) => e.preventDefault()));

  // ทุกส่วนเริ่มพร้อมกัน ระบบรวมเป็นการเรียกเซิร์ฟเวอร์ครั้งเดียว และแสดงจากแคชก่อนถ้ามี
  useData('v90', drawToday, { onFail: failBox('#today') });
  useData('appts', drawNextAppt);
  if (hasProgram('food')) useData('meals', (list) => drawMealRows('#meals', list.filter(isToday('eatenAt')), 'ยังไม่ได้บันทึกอาหารวันนี้'), { onFail: failBox('#meals') });
}

const isToday = (f) => (x) => toDate(x[f]).getTime() >= startOfToday().getTime();
function drawToday(list) {
  const box = $('#today');
  if (!box) return;
  const today = list.filter(isToday('takenAt'));
  const pend = PENDING.filter((x) => !today.some((v) => v.type === x.type && toDate(v.takenAt).getTime() === toDate(x.takenAt).getTime()));
  const all = pend.map((v) => ({ ...v, _pending: true })).concat(today).sort((a, b) => toDate(b.takenAt) - toDate(a.takenAt));
  box.innerHTML = all.map((v) => `<div class="list-row${v._pending ? ' is-pending' : ''}"><span class="dot ${v._pending ? 'pending' : (v.level || 'pending')}"></span><span class="grow">${vitalText(v)}${srcBadge(v)}${v._pending ? ' <span class="src-badge">กำลังส่ง…</span>' : ''}</span><span class="time">${fmtTime(toDate(v.takenAt))}</span>${v._pending ? '' : delBtn('vitals', v.id, v)}</div>`).join('')
    || '<div class="empty">ยังไม่มีการบันทึกวันนี้</div>';
}
function drawNextAppt(all) {
  const box = $('#apptCard');
  if (!box) return;
  const now = startOfToday().getTime();
  const list = all.filter((a) => a.status === 'scheduled' && toDate(a.startAt).getTime() >= now).sort((a, b) => toDate(a.startAt) - toDate(b.startAt));
  if (!list.length) { box.hidden = true; return; }
  const a = list[0]; const d = toDate(a.startAt);
  const daysLeft = Math.round((new Date(d).setHours(0, 0, 0, 0) - now) / 86400000);
  const left = daysLeft === 0 ? 'วันนี้' : daysLeft === 1 ? 'พรุ่งนี้' : `อีก ${daysLeft} วัน`;
  box.innerHTML = `<span class="date-block"><b>${d.getDate()}</b>${esc(fmtMon(d))}</span>
    <div><span class="muted">นัดครั้งถัดไป · ${esc(fmtTime(d))} น.</span><b>${esc(APPT_TYPES[a.type] || 'นัดหมาย')}</b>
    ${a.doctorName ? `<span class="muted">${esc(a.doctorName)}</span>` : ''}${a.note ? `<span class="muted">${esc(a.note)}</span>` : ''}</div>
    <span class="pill">${left}</span>${reschedBtn(a, 0)}`;
  box.hidden = false;
  bindResched([a]);
}
function drawMealRows(sel, meals, emptyText) {
  const box = $(sel);
  if (!box) return;
  const pend = PENDING_MEALS.filter((p) => toDate(p.eatenAt).getTime() >= startOfToday().getTime() && !meals.some((m) => m.id === p.id));
  box.innerHTML = pend.map((m) => `<div class="list-row is-pending"><img class="meal-thumb" src="${esc(m.localUrl)}" alt="">
      <span class="grow"><b>${esc(mealLabel(m.meal))}</b> <span class="src-badge">กำลังส่ง…</span><br><span class="muted" data-notr>${esc(m.caption || '')}</span></span>
      <span class="time">${fmtTime(toDate(m.eatenAt))}</span></div>`).join('') + meals.map((m) => `<div class="list-row">${m.photoPath ? `<img class="meal-thumb" data-ph="${esc(m.photoPath)}" alt="รูปอาหารมื้อ${esc(mealLabel(m.meal))}">` : '<span class="meal-thumb"></span>'}
      <span class="grow"><b>${esc(mealLabel(m.meal))}</b><br><span class="muted" data-notr>${esc(m.caption || '')}</span></span>
      <span class="time">${fmtTime(toDate(m.eatenAt))}</span>${delBtn('meals', m.id, m)}</div>`).join('')
    || `<div class="empty">${emptyText}</div>`;
  loadPhotos(box);
}

// ============================================================
// ชุดข้อมูลหลัก (โหลดครั้งเดียว ใช้ทุกหน้า) — แสดงจากแคชในเครื่องทันที แล้วอัปเดตเบื้องหลัง
//   v90   ค่าที่บันทึก 90 วันล่าสุด (หน้าแรก, แนวโน้ม)
//   meals อาหาร 60 วันล่าสุด (หน้าแรก, บันทึกอาหาร, อาหารย้อนหลัง)
//   appts นัดหมายทั้งหมด (หน้าแรก, นัดหมาย)
// ============================================================
const DAY_MS = 86400000;
const MEAL_DAYS = 60;
const DATASETS = {
  v90: () => query(collection(db, 'vitals'), where('patientId', '==', state.patientId),
    where('takenAt', '>=', Timestamp.fromMillis(startOfToday().getTime() - 89 * DAY_MS)), orderBy('takenAt', 'desc'), limit(1500)),
  meals: () => query(collection(db, 'meals'), where('patientId', '==', state.patientId),
    where('eatenAt', '>=', Timestamp.fromMillis(startOfToday().getTime() - (MEAL_DAYS - 1) * DAY_MS)), orderBy('eatenAt', 'desc'), limit(500)),
  appts: () => query(collection(db, 'appointments'), where('patientId', '==', state.patientId)),
};
const withIds = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));
/** draw(list, fromCache) อาจถูกเรียก 2 ครั้ง (แคช แล้วข้อมูลใหม่) — วาดเฉพาะถ้ายังอยู่หน้าเดิม */
function useData(name, draw, { maxAge = 30000, onFail } = {}) {
  const alive = viewAlive();
  return cachedDocs(`${state.patientId}:${name}`, DATASETS[name](), (snap, fromCache) => { if (alive()) draw(withIds(snap), fromCache); }, { maxAge })
    .catch((err) => { console.error(err); if (alive()) onFail?.(err); });
}
const dropCached = (name, id) => editCached(`${state.patientId}:${name}`, (rows) => rows.filter((r) => r.id !== id));
const addCached = (name, id, data, sortField) => editCached(`${state.patientId}:${name}`, (rows) => rows.filter((r) => r.id !== id).concat([{ id, data }]).sort((a, b) => toDate(b.data[sortField]) - toDate(a.data[sortField])));
const cachedList = (name) => { const s = peekCached(`${state.patientId}:${name}`); return s ? withIds(s) : null; };
/** โหลดข้อมูลหน้าอื่นไว้ล่วงหน้าตอนเครื่องว่าง กดเปลี่ยนหน้าจะขึ้นทันที */
function prefetch(names) {
  const run = () => names.forEach((n) => cachedDocs(`${state.patientId}:${n}`, DATASETS[n](), () => {}, { maxAge: 60000 }).catch(() => {}));
  (window.requestIdleCallback || ((f) => setTimeout(f, 300)))(run);
}
const failBox = (sel) => () => { const el = $(sel); if (el && /กำลังโหลด/.test(el.textContent)) el.innerHTML = '<div class="empty">โหลดไม่สำเร็จ ลองเปิดใหม่อีกครั้ง</div>'; };

// ค่าที่เพิ่งกดบันทึกแต่ยังส่งไม่เสร็จ: แสดงในหน้าแรกทันที
const PENDING = [];
const PENDING_MEALS = [];

// รูปภาพ: แสดงกรอบก่อน แล้วโหลดรูปตามมา (รูปที่เคยเปิดแล้วเก็บในเครื่อง)
function loadPhotos(root = document) {
  root.querySelectorAll('img[data-ph]:not([data-loaded])').forEach((img) => {
    img.dataset.loaded = '1';
    const full = img.dataset.ph;
    getDownloadURL(sRef(storage, thumbPath(full)))
      .catch(() => getDownloadURL(sRef(storage, full)))
      .then((u) => { img.src = u; img.classList.add('ready'); }).catch(() => {});
  });
}

// ปุ่มขอเลื่อนนัด: เปิดแชท OA พร้อมข้อความที่กรอกไว้ให้ คนไข้พิมพ์วันที่สะดวกต่อแล้วกดส่งเอง
function reschedText(a) {
  const d = toDate(a.startAt); const p = state.patient || {};
  const th = [chatTag(), '📅 ขอเลื่อนนัด',
    `ชื่อ : ${`${p.firstName || ''} ${p.lastName || ''}`.trim() || state.name}`, ...(p.hn ? [`HN : ${p.hn}`] : []),
    `นัดเดิม : ${APPT_TYPES[a.type] || 'นัดหมาย'}`,
    `วันที่ : ${d.toLocaleDateString('th-TH', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' })} เวลา ${d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })} น.`,
    ...(a.doctorName ? [`แพทย์ : ${a.doctorName}`] : [])];
  if (getLang() === 'th') return [...th, 'วัน/เวลาที่สะดวก : '].join('\n');
  const local = [`📅 ${T('ขอเลื่อนนัด')}`, `${T('นัดเดิม')} : ${T(APPT_TYPES[a.type] || 'นัดหมาย')} · ${d.toLocaleDateString(LOCALE(), { day: 'numeric', month: 'short', year: 'numeric' })} ${fmtTime(d)}`,
    `${T('วัน/เวลาที่สะดวก')} : `];
  return [...th, '', '— ' + getLang().toUpperCase() + ' —', ...local].join('\n');
}
const reschedBtn = (a, i) => `<button type="button" class="resched-btn" data-resched="${i}">ขอเลื่อนนัด</button>`;
function bindResched(list) {
  $$('[data-resched]').forEach((b) => b.addEventListener('click', () => openNurseChat(reschedText(list[Number(b.dataset.resched)]))));
}

const APPT_TYPES = { doctor: 'พบแพทย์ที่โรงพยาบาล', tele: 'พบแพทย์ออนไลน์', cgm: 'ติดตามผล CGM', lab: 'ตรวจแล็บ / เจาะเลือด', nurse: 'พยาบาลโทรติดตาม', other: 'นัดหมาย' };

function loadTodayMeals(target) {
  useData('meals', (list) => drawMealRows(target, list.filter(isToday('eatenAt')), 'ยังไม่ได้บันทึกอาหารวันนี้'), { onFail: failBox(target) });
}

// ============================================================
// บันทึกค่า (ใช้ร่วมกัน)
// ============================================================
function readTakenAt() {
  const v = $('#takenAt')?.value;
  const d = v ? new Date(v) : new Date();
  const now = Date.now();
  if (Number.isNaN(d.getTime()) || d.getTime() > now + 5 * 60 * 1000) throw new Error('เวลาที่วัดต้องไม่เกินเวลาปัจจุบัน');
  if (d.getTime() < now - 7 * 24 * 3600 * 1000) throw new Error('บันทึกย้อนหลังได้ไม่เกิน 7 วัน');
  return d;
}

const timeField = (label = 'เวลาที่วัด') => `<label class="field">${label}<input id="takenAt" type="datetime-local" value="${localInputValue()}" max="${localInputValue()}"></label>`;

function num(id, min, max, label, optional = false) {
  const raw = $(`#${id}`)?.value?.trim().replace(',', '.');
  if (!raw && optional) return undefined;
  const n = Number(raw);
  if (!raw || !Number.isFinite(n) || n < min || n > max) throw new Error(`กรุณาตรวจสอบ${label} (${min}–${max})`);
  return Math.round(n * 10) / 10;
}

/**
 * บันทึกแบบเร็ว: แสดงผลประเมินทันที (คำนวณในเครื่อง) แล้วส่งข้อมูลไปเซิร์ฟเวอร์เบื้องหลัง
 * ระหว่างส่งจะมีป้าย "กำลังบันทึก…" ถ้าส่งไม่สำเร็จ ให้กดลองใหม่ได้โดยไม่ต้องกรอกซ้ำ
 */
async function saveVitals(entries, btn, source = 'manual', extra = {}) {
  let takenAt;
  try { takenAt = readTakenAt(); } catch (err) { toast(err.message); return; }
  btn.disabled = true;
  const note = ($('#note')?.value || '').trim().slice(0, 300);
  const docs = entries.map((e) => ({
    patientId: state.patientId, type: e.type, values: e.values,
    ...(e.context ? { context: e.context } : {}),
    ...(note ? { note } : {}),
    ...(extra.photoPath ? { photoPath: extra.photoPath } : {}),
    takenAt: Timestamp.fromDate(takenAt), source, createdAt: serverTimestamp(), enteredBy: state.uid,
  }));
  const pend = docs.map((d) => ({ ...d, level: null }));
  const send = () => {
    PENDING.push(...pend);
    const done = () => { pend.forEach((x) => { const i = PENDING.indexOf(x); if (i >= 0) PENDING.splice(i, 1); }); };
    return (extra.before ? extra.before() : Promise.resolve())
      .then(() => Promise.all(docs.map((d) => addDoc(collection(db, 'vitals'), d))))
      .then((r) => {
        done();
        loadPatient().catch(() => {});
        if (state.view === 'home') useData('v90', drawToday, { maxAge: 0 });
        else prefetch(['v90']);
        return r;
      }, (e) => { done(); throw e; });
  };
  showResult(entries.map((e) => ({ ...e, takenAt, note })), source, send);
}

// ส่งค่าที่ผิดปกติเข้าแชท LINE OA (ส่งในนามคนไข้ พยาบาลเห็นใน LINE OA Manager — ไม่เสียโควตาข้อความ)
/** แยกค่าเป็นบรรทัด "หัวข้อ : ค่า" สำหรับข้อความแชท */
function vitalLines(v) {
  const x = v.values || {};
  const slot = v.context ? ` (${slotLabel(v.context)})` : '';
  switch (v.type) {
    case 'bp': return [['ความดัน', `${x.sys}/${x.dia} mmHg`], ...(x.pulse ? [['ชีพจร', `${x.pulse} ครั้ง/นาที`]] : [])];
    case 'glucose': return [[`น้ำตาล${slot}`, `${x.mgdl} mg/dL`]];
    case 'weight': return [['น้ำหนัก', `${x.kg} kg${v.bmi ? ` (BMI ${v.bmi})` : ''}`]];
    case 'waist': return [['รอบเอว', `${x.cm} cm`]];
    case 'temp': return [['อุณหภูมิ', `${x.c} °C`]];
    case 'spo2': return [['ออกซิเจน', `${x.pct} %`], ...(x.pulse ? [['ชีพจร', `${x.pulse} ครั้ง/นาที`]] : [])];
    case 'insulin': return [[`อินซูลิน${slot}`, x.missed ? 'ไม่ได้ฉีด' : `${x.units} ยูนิต`]];
    case 'stool': case 'rash': case 'wound': return [[VITAL_TYPES[v.type].label, vitalPlain(v).replace(/^(ขับถ่าย|ผื่น|แผล) /, '')]];
    default: return [];
  }
}
// เกณฑ์ส่งข้อความความดันเข้าแชทพยาบาล (หน้าจอยังแสดงสีเฝ้าระวังตามเกณฑ์ปกติ 140/90)
const CHAT_BP_SYS = 160;
const CHAT_BP_DIA = 90;
function chatTextFor(results, local = false) {
  const worst = results.reduce((a, b) => ((b.level === 'critical' || (b.level === 'warning' && a.level === 'normal')) ? b : a), results[0]);
  const d = results[0].takenAt || new Date();
  const when = local ? `${d.toLocaleDateString(LOCALE(), { day: 'numeric', month: 'short', year: 'numeric' })} ${fmtTime(d)}`
    : `${d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' })} เวลา ${d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })} น.`;
  const p = state.patient || {};
  const line = '────────────';
  const head = worst.level === 'critical' ? '🚨 ค่าผิดปกติ (ต้องติดตามด่วน)' : '⚠️ ค่าผิดปกติ (เฝ้าระวัง)';
  const blocks = results.map((r) => [
    ...vitalLines(r).map(([k, v]) => `${k} : ${v}`),
    ...(r.level !== 'normal' && r.reasons?.length ? [`ผลประเมิน : ${r.reasons.join(', ')}`] : []),
  ].join('\n'));
  const note = results.find((r) => r.note)?.note;
  return [
    chatTag(), head,
    `ชื่อ : ${`${p.firstName || ''} ${p.lastName || ''}`.trim() || state.name}`,
    ...(p.hn ? [`HN : ${p.hn}`] : []),
    line, blocks.join('\n\n'), ...(note ? [`หมายเหตุ : ${note}`] : []), line,
    `วัดเมื่อ : ${when}`,
  ].join('\n');
}

async function sendToChat(text) {
  if (!SEND_TO_CHAT) return 'off';
  try {
    const ctx = window.liff?.getContext?.();
    if (window.liff?.isInClient?.() && ctx && ctx.type === 'utou') {
      await liff.sendMessages([{ type: 'text', text: text.slice(0, 4900) }]);
      return 'sent';
    }
  } catch (err) { console.warn('sendMessages', err); }
  return 'manual';
}

async function showResult(entries, source, send) {
  const thresholds = state.patient?.thresholds;
  const ctx = { insulin: rxList() };
  const results = entries.map((e) => ({ ...e, ...evaluateVital(e, thresholds, ctx) }));
  const order = { normal: 0, warning: 1, critical: 2 };
  const top = results.reduce((a, b) => (order[b.level] > order[a.level] ? b : a), results[0]);
  const x = top.values;
  const sym = SYMPTOM_TYPES.includes(top.type);
  const [main, unit] = sym ? [VITAL_TYPES[top.type].label, vitalPlain(top).replace(/^(ขับถ่าย|ผื่น|แผล) /, '')] : {
    bp: [`${x.sys}/${x.dia}`, `mmHg · ชีพจร ${x.pulse} ครั้ง/นาที`], glucose: [x.mgdl, 'mg/dL'], weight: [x.kg, 'kg'], waist: [x.cm, 'cm'],
    temp: [x.c, '°C'], spo2: [x.pct, `%${x.pulse ? ` · ชีพจร ${x.pulse} ครั้ง/นาที` : ''}`], insulin: [x.missed ? 'ไม่ได้ฉีด' : x.units, x.missed ? '' : 'ยูนิต'],
  }[top.type];
  const tel = HOSPITAL_PHONE ? `<a class="btn btn-outline btn-block" href="tel:${esc(HOSPITAL_PHONE)}">โทรหาโรงพยาบาล</a>` : '';
  const abnormal = top.level !== 'normal';
  // คนไข้ต่างชาติ: ส่วนแรกเป็นภาษาของคนไข้ ตามด้วยภาษาไทยให้พยาบาลอ่าน
  // ส่งข้อความเข้าแชทพยาบาล (@sshtele): ความดันส่งเมื่อ ตัวบน ≥ 160 หรือ ตัวล่าง ≥ 90 · ค่าอื่นส่งเมื่อผิดปกติ
  const toChat = results.some((r) => r.level !== 'normal' && (r.type !== 'bp' || Number(r.values?.sys) >= CHAT_BP_SYS || Number(r.values?.dia) >= CHAT_BP_DIA));
  const chatText = !toChat ? '' : getLang() === 'th' ? chatTextFor(results)
    : `${chatTextFor(results, true).split('\n').map((l) => T(l)).join('\n')}\n\n— ภาษาไทย (สำหรับพยาบาล) —\n${chatTextFor(results)}`;
  const isInsulin = top.type === 'insulin';

  render(`
  ${topbar('ผลการบันทึก')}
  <main class="content no-nav">
    <div class="save-state saving" id="saveState" role="status"><span class="spinner sm"></span>กำลังบันทึก…</div>
    <section class="result ${top.level}">
      <span class="lv">${esc(LEVEL_TEXT[top.level])}</span>
      <span class="big">${esc(main)}</span><span>${esc(unit)}</span>
      ${top.reasons.length && !(sym && top.type !== 'stool') ? `<span>${esc(top.reasons.join(' · '))}</span>` : ''}
    </section>
    ${results.length > 1 ? `<section class="panel"><div class="list">${results.map((r) => `<div class="list-row"><span class="dot ${r.level}"></span><span class="grow">${vitalText(r)}</span></div>`).join('')}</div></section>` : ''}
    <div id="chatState"></div>
    ${top.level === 'critical' ? `
      <div class="notice blue">พยาบาล Tele ได้รับแจ้งแล้ว จะติดต่อกลับในเวลาทำการ ระหว่างนี้นั่งพัก 5 นาทีแล้ววัดซ้ำ และทำตามคำแนะนำที่แพทย์ให้ไว้</div>
      <div class="notice red"><b>ระบบนี้ไม่ใช่ช่องทางฉุกเฉิน</b> หากเจ็บหน้าอก ปวดศีรษะรุนแรง แขนขาอ่อนแรง พูดไม่ชัด หายใจลำบาก ใจสั่น เหงื่อแตก หรือหมดสติ ให้โทรห้องฉุกเฉินทันที 038-324111</div>
      <a class="btn btn-danger btn-block" href="tel:038324111">โทรห้องฉุกเฉิน 038-324111</a>${tel}` : ''}
    ${top.level === 'warning' && isInsulin ? '<div class="notice blue">ระบบแจ้งพยาบาลแล้ว พยาบาลจะติดต่อกลับเพื่อตรวจสอบการใช้ยาค่ะ</div>' : ''}
    ${top.level === 'warning' && !isInsulin && !sym ? '<div class="notice blue">ค่านี้อยู่นอกเกณฑ์ พยาบาลจะเห็นในระบบ นั่งพัก 15–30 นาทีแล้ววัดซ้ำ หากมีอาการผิดปกติ ส่งข้อความถึงพยาบาลได้ค่ะ</div>' : ''}
    ${top.level === 'warning' && sym ? '<div class="notice blue">พยาบาลจะเห็นข้อมูลและรูปที่ส่ง และติดต่อกลับค่ะ</div>' : ''}
  </main>
  <div class="footer-bar"><div class="actions" style="max-width:448px;margin:0 auto">
    <button class="btn btn-outline" data-again>บันทึกเพิ่ม</button>
    <button class="btn btn-primary" data-back>กลับหน้าแรก</button></div></div>`);
  bindNav();
  $('[data-again]').addEventListener('click', () => go(top.type === 'waist' ? 'weight' : top.type));

  const setSave = (cls, html) => { const el = $('#saveState'); if (el) { el.className = `save-state ${cls}`; el.innerHTML = html; } };
  const run = () => {
    setSave('saving', '<span class="spinner sm"></span>กำลังบันทึก…');
    return send().then(() => { setSave('done', '✓ บันทึกเรียบร้อย'); return true; }).catch((err) => {
      console.error(err);
      const msg = /^(กรุณา|เวลา|บันทึก|ค่าที่|รูป)/.test(err.message || '') ? err.message : 'บันทึกไม่สำเร็จ กรุณาตรวจอินเทอร์เน็ต';
      setSave('fail', `${esc(msg)} <button class="btn btn-sm btn-primary" id="retry">ลองใหม่</button>`);
      $('#retry')?.addEventListener('click', run);
      return false;
    });
  };
  const saved = run();
  if (abnormal && !toChat) {
    // ความดันเฝ้าระวังแต่ยังไม่ถึงเกณฑ์ส่งแชท: ไม่ส่งเอง แต่ให้คนไข้กดส่งเองได้ถ้าต้องการ
    setTimeout(() => {
      const box = $('#chatState'); if (!box) return;
      const txt = getLang() === 'th' ? chatTextFor(results) : `${chatTextFor(results, true).split('\n').map((l) => T(l)).join('\n')}\n\n— ภาษาไทย (สำหรับพยาบาล) —\n${chatTextFor(results)}`;
      box.innerHTML = '<button class="btn btn-outline btn-block" id="toChat">ส่งค่านี้ให้พยาบาลในแชท LINE</button>';
      $('#toChat')?.addEventListener('click', () => openNurseChat(txt));
    }, 0);
  }
  if (toChat) {
    // ส่งเข้าแชทพร้อมกับการบันทึก ไม่ต้องรอกัน
    sendToChat(chatText).then((sent) => {
      const box = $('#chatState');
      if (!box) return;
      box.innerHTML = sent === 'sent' ? '<div class="notice blue">ส่งค่านี้เข้าแชท LINE ของโรงพยาบาลแล้ว พยาบาลจะเห็นและตอบในแชทค่ะ</div>'
        : '<button class="btn btn-outline btn-block" id="toChat">ส่งค่านี้ให้พยาบาลในแชท LINE</button>';
      $('#toChat')?.addEventListener('click', () => openNurseChat(chatText));
    });
  }
  return saved;
}

// ---------- ฟอร์มตัวเลข (ความดัน / น้ำหนัก / อุณหภูมิ / ออกซิเจน) ----------
const MEASURES = {
  bp: {
    title: 'บันทึกความดันและชีพจร',
    fields: [['sys', 'ตัวบน', 'mmHg', 50, 300, 'numeric'], ['dia', 'ตัวล่าง', 'mmHg', 30, 200, 'numeric'], ['pulse', 'ชีพจร', 'ครั้ง/นาที', 20, 250, 'numeric']],
    hint: 'ควรนั่งพัก 5 นาทีก่อนวัด ไม่ดื่มกาแฟหรือสูบบุหรี่ 30 นาทีก่อนวัด · ต้องใส่ชีพจรทุกครั้ง',
    build: (v) => {
      if (v.sys <= v.dia) throw new Error('กรุณาตรวจสอบ ตัวบนต้องมากกว่าตัวล่าง');
      return [{ type: 'bp', values: { sys: v.sys, dia: v.dia, pulse: v.pulse } }];
    },
  },
  weight: {
    title: 'บันทึกน้ำหนัก',
    fields: [['kg', 'น้ำหนัก', 'kg', 20, 300, 'decimal'], ['cm', 'รอบเอว (ไม่บังคับ)', 'cm', 30, 250, 'decimal', true]],
    hint: 'ชั่งตอนเช้าหลังเข้าห้องน้ำ ก่อนทานอาหาร เพื่อให้เทียบกันได้',
    build: (v) => [{ type: 'weight', values: { kg: v.kg } }, ...(v.cm ? [{ type: 'waist', values: { cm: v.cm } }] : [])],
  },
  temp: {
    title: 'บันทึกอุณหภูมิ',
    fields: [['c', 'อุณหภูมิ', '°C', 30, 45, 'decimal']],
    hint: 'วัดใต้ลิ้นหรือรักแร้ตามคู่มือเครื่อง ไม่วัดหลังดื่มน้ำร้อนหรือน้ำเย็นทันที',
    build: (v) => [{ type: 'temp', values: { c: v.c } }],
  },
  spo2: {
    title: 'บันทึกออกซิเจนปลายนิ้ว',
    fields: [['pct', 'ออกซิเจน (SpO2)', '%', 50, 100, 'numeric'], ['pulse', 'ชีพจร (ไม่บังคับ)', 'ครั้ง/นาที', 20, 250, 'numeric', true]],
    hint: 'นั่งพัก มือวางนิ่ง นิ้วอุ่น ไม่ทาเล็บ รอให้ตัวเลขนิ่งก่อนอ่านค่า',
    build: (v) => [{ type: 'spo2', values: { pct: v.pct, ...(v.pulse ? { pulse: v.pulse } : {}) } }],
  },
};

function viewMeasure(kind) {
  if (!myMetrics().includes(kind)) return go('home');
  const m = MEASURES[kind];
  const pre = takePrefill(kind);
  const val = (k) => (pre?.values?.[k] !== undefined ? pre.values[k] : '');
  const cols = m.fields.length === 1 ? 1 : m.fields.length;
  render(`
  ${topbar(m.title)}
  <main class="content no-nav">
    ${prefillBanner(pre)}
    ${pre ? '' : scanButton(kind)}
    <section class="big-inputs" style="grid-template-columns:repeat(${cols},minmax(0,1fr))">
      ${m.fields.map(([id, label, unit, , , mode]) => `<div class="big-input"><label for="${id}">${label}</label>
        <input id="${id}" inputmode="${mode}" maxlength="5" autocomplete="off" value="${esc(val(id))}"><span class="unit">${unit}</span></div>`).join('')}
    </section>
    <section class="panel">${timeField()}${noteField()}<p class="hint">${m.hint}</p></section>
  </main>
  <div class="footer-bar"><button class="btn btn-primary btn-block" id="save">บันทึก</button></div>`);
  bindNav();
  bindScan();
  if (!pre) $(`#${m.fields[0][0]}`).focus();
  $('#save').addEventListener('click', (e) => {
    try {
      const v = {};
      m.fields.forEach(([id, label, unit, lo, hi, , optional]) => { v[id] = num(id, lo, hi, `${label.replace(/ \(.*\)/, '')}`, optional); });
      saveVitals(m.build(v), e.currentTarget, pre ? 'photo' : 'manual');
    } catch (err) { toast(err.message); }
  });
}

// ---------- น้ำตาล ----------
function viewGlucose() {
  if (!myMetrics().includes('glucose')) return go('home');
  const pre = takePrefill('glucose');
  let selected = suggestGlucoseSlot(new Date(), state.patient?.mealTimes);
  const R = 102; const C = 2 * Math.PI * R;
  render(`
  ${topbar('บันทึกน้ำตาล')}
  <main class="content no-nav">
    ${prefillBanner(pre)}
    <div class="chip-row" role="radiogroup" aria-label="ช่วงเวลาที่วัด">
      ${GLUCOSE_SLOTS.map((g) => `<button class="pill-chip" role="radio" data-slot="${g.id}" aria-checked="${g.id === selected}">${esc(g.label)}</button>`).join('')}
    </div>
    <section class="gauge">
      <svg viewBox="0 0 236 236" aria-hidden="true"><circle cx="118" cy="118" r="${R}" class="track"/>
        <circle cx="118" cy="118" r="${R}" class="bar" id="gBar" stroke-dasharray="0 ${C.toFixed(1)}" transform="rotate(-90 118 118)"/></svg>
      <div class="gauge-in">
        <label for="mgdl" id="slotLabel">${esc(slotLabel(selected))}</label>
        <input id="mgdl" inputmode="numeric" maxlength="3" autocomplete="off" placeholder="แตะเพื่อกรอก" value="${esc(pre?.values?.mgdl ?? '')}">
        <span class="muted">mg/dL</span>
        <span class="tag" id="gTag" hidden></span>
      </div>
    </section>
    ${pre ? '' : scanButton('glucose')}
    <section class="panel">${timeField()}${noteField()}</section>
  </main>
  <div class="footer-bar"><button class="btn btn-primary btn-block" id="save">บันทึก</button></div>`);
  bindNav();
  bindScan();
  const inp = $('#mgdl');
  const gauge = $('.gauge');
  const paint = () => {
    const v = Number(inp.value);
    const ok = inp.value !== '' && Number.isFinite(v) && v >= 10 && v <= 800;
    const r = ok ? evaluateVital({ type: 'glucose', values: { mgdl: v }, context: selected }, state.patient?.thresholds) : null;
    const lv = r?.level || '';
    gauge.className = `gauge ${lv}`;
    $('#gBar').setAttribute('stroke-dasharray', `${(ok ? C * Math.min(1, v / 300) : 0).toFixed(1)} ${C.toFixed(1)}`);
    const tag = $('#gTag');
    tag.hidden = !lv;
    if (lv) { tag.className = `tag ${lv}`; tag.textContent = lv === 'normal' ? 'อยู่ในเกณฑ์' : (r.reasons[0] || LEVEL_SHORT[lv]); }
  };
  inp.addEventListener('input', () => { inp.value = inp.value.replace(/\D/g, '').slice(0, 3); paint(); });
  $$('[data-slot]').forEach((b) => b.addEventListener('click', () => {
    selected = b.dataset.slot;
    $$('[data-slot]').forEach((x) => x.setAttribute('aria-checked', String(x.dataset.slot === selected)));
    $('#slotLabel').textContent = slotLabel(selected);
    paint();
  }));
  paint();
  $('[data-slot][aria-checked="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  $('#save').addEventListener('click', (e) => {
    try {
      const mgdl = num('mgdl', 10, 800, 'ค่าน้ำตาล');
      saveVitals([{ type: 'glucose', values: { mgdl }, context: selected }], e.currentTarget, pre ? 'photo' : 'manual');
    } catch (err) { toast(err.message); }
  });
}

// ---------- อินซูลิน ----------
function viewInsulin() {
  if (!myMetrics().includes('insulin')) return go('home');
  const list = rxList();
  const nowSlot = suggestInsulinSlot(new Date());
  let drug = (list.find((r) => (r.slots || []).includes(nowSlot)) || list[0] || { id: 'other' }).id;
  const rxOf = () => rxById(drug);
  let slot = rxOf()?.slots?.includes(nowSlot) ? nowSlot : (rxOf()?.slots?.[0] || nowSlot);
  let units = rxOf()?.units ?? 0;

  const drugCard = (r) => `<button class="rx" data-drug="${esc(r.id)}" aria-pressed="${r.id === drug}"><span class="radio"></span>
    <span class="grow"><b>${esc(insulinName(r))}</b><span class="muted">${esc((r.slots || []).map(slotLabel).join(', '))} · ${r.units} ยูนิต</span></span></button>`;
  render(`
  ${topbar('บันทึกอินซูลิน')}
  <main class="content no-nav">
    <section class="panel">
      <div class="panel-title"><h2>ยาที่ฉีด</h2><span>ตามที่แพทย์สั่ง</span></div>
      <div class="rx-list">${list.map(drugCard).join('')}
        <button class="rx" data-drug="other" aria-pressed="${drug === 'other'}"><span class="radio"></span><span class="grow"><b>ยาอื่น / ไม่อยู่ในรายการ</b></span></button></div>
      ${list.length ? '' : '<p class="hint">พยาบาลยังไม่ได้ใส่รายการยาที่แพทย์สั่ง บันทึกเป็น "ยาอื่น" ได้ พยาบาลจะได้รับแจ้ง</p>'}
    </section>
    <section class="panel">
      <div class="panel-title"><h2>จำนวนที่ฉีด</h2><span>ยูนิต</span></div>
      <div class="stepper">
        <button class="step" id="minus" aria-label="ลด 1 ยูนิต">−</button>
        <input id="units" inputmode="numeric" maxlength="3" aria-label="จำนวนยูนิต" value="${units}">
        <button class="step" id="plus" aria-label="เพิ่ม 1 ยูนิต">+</button>
      </div>
      <div id="rxNote" class="hint" aria-live="polite"></div>
    </section>
    <section class="panel">
      <div class="panel-title"><h2>ฉีดตอนไหน</h2></div>
      <div class="slot-extra" role="radiogroup" aria-label="ช่วงเวลาที่ฉีด">
        ${INSULIN_SLOTS.map((s) => `<button class="chip" role="radio" data-islot="${s.id}" aria-checked="${s.id === slot}">${s.label}</button>`).join('')}
      </div>
      ${timeField('เวลาที่ฉีด')}
    </section>
    <button class="btn btn-block btn-ghost-warn" id="missed">วันนี้ไม่ได้ฉีด / ลืมฉีด</button>
  </main>
  <div class="footer-bar"><button class="btn btn-primary btn-block" id="save">บันทึก · ฉีดแล้ว</button></div>`);
  bindNav();

  const refresh = () => {
    const rx = rxOf();
    const u = Number($('#units').value);
    const note = $('#rxNote');
    if (!rx) { note.innerHTML = '<span class="warn-text">ไม่อยู่ในรายการที่แพทย์สั่ง ระบบจะแจ้งพยาบาล</span>'; return; }
    const msgs = [];
    if (u !== rx.units) msgs.push(`ไม่ตรงกับที่แพทย์สั่ง (${rx.units} ยูนิต)`);
    if ((rx.slots || []).length && !rx.slots.includes(slot)) msgs.push('คนละเวลากับที่แพทย์สั่ง');
    note.innerHTML = msgs.length ? `<span class="warn-text">${esc(msgs.join(' · '))} ระบบจะแจ้งพยาบาลทุกครั้ง</span>` : '<span class="ok-text">ตรงกับที่แพทย์สั่ง</span>';
  };
  $$('[data-drug]').forEach((b) => b.addEventListener('click', () => {
    drug = b.dataset.drug;
    $$('[data-drug]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.drug === drug)));
    const rx = rxOf();
    if (rx) {
      $('#units').value = rx.units;
      if (rx.slots?.length && !rx.slots.includes(slot)) {
        slot = rx.slots.includes(nowSlot) ? nowSlot : rx.slots[0];
        $$('[data-islot]').forEach((x) => x.setAttribute('aria-checked', String(x.dataset.islot === slot)));
      }
    }
    refresh();
  }));
  $$('[data-islot]').forEach((b) => b.addEventListener('click', () => {
    slot = b.dataset.islot;
    $$('[data-islot]').forEach((x) => x.setAttribute('aria-checked', String(x.dataset.islot === slot)));
    refresh();
  }));
  const step = (d) => { $('#units').value = Math.max(0, Math.min(200, (Number($('#units').value) || 0) + d)); refresh(); };
  $('#minus').addEventListener('click', () => step(-1));
  $('#plus').addEventListener('click', () => step(1));
  $('#units').addEventListener('input', refresh);
  refresh();

  $('#save').addEventListener('click', (e) => {
    try {
      const u = num('units', 0, 200, 'จำนวนยูนิต');
      if (u !== Math.round(u)) throw new Error('กรุณาใส่จำนวนยูนิตเป็นจำนวนเต็ม');
      saveVitals([{ type: 'insulin', values: { units: u, drugId: drug }, context: slot }], e.currentTarget);
    } catch (err) { toast(err.message); }
  });
  $('#missed').addEventListener('click', (e) => {
    saveVitals([{ type: 'insulin', values: { units: 0, drugId: drug, missed: true }, context: slot }], e.currentTarget);
  });
}

// ============================================================
// บันทึกอาหาร
// ============================================================
function defaultMeal() {
  const h = new Date().getHours();
  if (h < 10) return 'breakfast';
  if (h < 15) return 'lunch';
  if (h < 21) return 'dinner';
  return 'snack';
}

async function compressImage(file, max = 1280, qualities = [0.72, 0.6, 0.45], maxBytes = 900 * 1024) {
  const img = await createImageBitmap(file).catch(() => null);
  if (!img) throw new Error('เปิดรูปไม่ได้ กรุณาเลือกรูปใหม่');
  const scale = Math.min(1, max / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  for (const q of qualities) {
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', q));
    if (blob && blob.size < maxBytes) return blob;
  }
  throw new Error('รูปใหญ่เกินไป กรุณาถ่ายใหม่');
}

// รูปย่อ (กว้างไม่เกิน 480px ~30KB) ใช้แสดงในรายการ รูปเต็มใช้เฉพาะตอนกดดูรูปใหญ่
const thumbPath = (p) => String(p).replace(/\.jpg$/, '_t.jpg');
const makeThumb = (blob) => compressImage(blob, 480, [0.7, 0.55, 0.4], 90 * 1024).catch(() => null);
/** ส่งรูปเต็ม + รูปย่อพร้อมกัน (รูปย่อส่งไม่สำเร็จไม่เป็นไร ระบบใช้รูปเต็มแทน) */
async function uploadPhoto(path, blob) {
  const th = await makeThumb(blob);
  await Promise.all([
    uploadBytes(sRef(storage, path), blob, { contentType: 'image/jpeg' }),
    th ? uploadBytes(sRef(storage, thumbPath(path)), th, { contentType: 'image/jpeg' }).catch(() => {}) : null,
  ]);
}

function viewFood() {
  if (!hasProgram('food')) return go('home');
  let meal = defaultMeal();
  let photo = null;
  render(`
  ${topbar('บันทึกอาหาร', fmtShort(new Date()))}
  <main class="content no-nav">
    <div class="seg" role="group" aria-label="มื้ออาหาร">
      ${MEALS.map((m) => `<button data-meal="${m.id}" aria-pressed="${m.id === meal}">${m.label}</button>`).join('')}
    </div>
    <section class="panel">
      ${photoPicker('รูปอาหาร')}
      <label class="field">คำบรรยาย (ไม่บังคับ)<textarea id="caption" maxlength="500" placeholder="เช่น ข้าวต้มปลา ไข่ต้ม 1 ฟอง กาแฟไม่ใส่น้ำตาล"></textarea></label>
      <label class="field">เวลาที่ทาน<input id="eatenAt" type="datetime-local" value="${localInputValue()}" max="${localInputValue()}"></label>
    </section>
    <section class="panel"><div class="panel-title"><h2>วันนี้</h2><a href="#" id="toHistory">ดูย้อนหลัง</a></div><div class="list" id="meals"><div class="empty">กำลังโหลด…</div></div></section>
  </main>
  <div class="footer-bar"><button class="btn btn-primary btn-block" id="save">บันทึกมื้อ${esc(mealLabel(meal))}</button></div>`);
  bindNav();
  loadTodayMeals('#meals');
  $('#toHistory').addEventListener('click', (e) => { e.preventDefault(); go('meals'); });

  $$('[data-meal]').forEach((b) => b.addEventListener('click', () => {
    meal = b.dataset.meal;
    $$('[data-meal]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.meal === meal)));
    $('#save').textContent = `บันทึกมื้อ${mealLabel(meal)}`;
  }));

  const onMealFile = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try {
      photo = await compressImage(f);
      const url = URL.createObjectURL(photo);
      $('#dropText').outerHTML = `<img id="dropText" src="${url}" alt="รูปอาหารที่เลือก">`;
    } catch (err) { toast(err.message); }
  };
  $('#file').addEventListener('change', onMealFile); $('#fileCam').addEventListener('change', onMealFile);

  $('#save').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (!photo) return toast('กรุณาถ่ายรูปอาหารก่อน');
    const eatenAt = new Date($('#eatenAt').value || Date.now());
    if (Number.isNaN(eatenAt.getTime()) || eatenAt.getTime() > Date.now() + 5 * 60 * 1000) return toast('เวลาที่ทานต้องไม่เกินเวลาปัจจุบัน');
    if (eatenAt.getTime() < Date.now() - 3 * 24 * 3600 * 1000) return toast('บันทึกย้อนหลังได้ไม่เกิน 3 วัน');
    btn.disabled = true;
    btn.textContent = 'กำลังอัปโหลดรูป…';
    try {
      const mealRef = doc(collection(db, 'meals'));
      const photoPath = `meals/${state.patientId}/${mealRef.id}.jpg`;
      const caption = $('#caption').value.trim();
      const data = {
        patientId: state.patientId, meal, eatenAt: Timestamp.fromDate(eatenAt), photoPath,
        ...(caption ? { caption } : {}), createdAt: serverTimestamp(), enteredBy: state.uid,
      };
      // แสดงในรายการทันที แล้วส่งรูปกับข้อมูลพร้อมกันเบื้องหลัง
      const pend = { id: mealRef.id, meal, eatenAt: data.eatenAt, caption, localUrl: URL.createObjectURL(photo) };
      PENDING_MEALS.push(pend);
      const label = mealLabel(meal);
      uploadPhoto(photoPath, photo).then(() => setDoc(mealRef, data))
        .then(() => {
          addCached('meals', mealRef.id, { ...data, createdAt: Timestamp.fromDate(new Date()) }, 'eatenAt');
          toast(`ส่งรูปมื้อ${label}เรียบร้อย`);
        }, (err) => { console.error(err); toast(`ส่งรูปมื้อ${label}ไม่สำเร็จ กรุณาบันทึกใหม่`); })
        .finally(() => {
          PENDING_MEALS.splice(PENDING_MEALS.indexOf(pend), 1);
          if ($('#meals')) loadTodayMeals('#meals');
        });
      viewFood();
    } catch (err) {
      console.error(err);
      toast('บันทึกไม่สำเร็จ กรุณาลองใหม่');
      btn.disabled = false;
      btn.textContent = `บันทึกมื้อ${mealLabel(meal)}`;
    }
  });
}

// ============================================================
// อาหารย้อนหลัง: เลือกวันจากแถบวันที่ เห็นรูปทุกมื้อพร้อมค่าน้ำตาลของมื้อนั้น
// ============================================================
function viewMealHistory() {
  const today = startOfToday().getTime();
  if (!state.mealDay || state.mealDay > today || state.mealDay < today - (MEAL_DAYS - 1) * DAY_MS) state.mealDay = today;
  render(`
  ${topbar('อาหารย้อนหลัง', `${MEAL_DAYS} วันล่าสุด`)}
  <main class="content no-nav">
    <div class="day-strip" id="dStrip" role="tablist" aria-label="เลือกวัน"></div>
    <div class="day-nav"><button class="icon-btn" id="dPrev" aria-label="วันก่อนหน้า">${ICON.back()}</button>
      <div class="day-nav-mid"><b id="dLabel"></b><span class="muted" id="dCount"></span></div>
      <button class="icon-btn flip" id="dNext" aria-label="วันถัดไป">${ICON.back()}</button></div>
    <div id="dBody" class="stack"><div class="panel"><div class="empty">กำลังโหลด…</div></div></div>
  </main>
  <div class="footer-bar"><button class="btn btn-primary btn-block" id="addMeal">บันทึกอาหาร</button></div>`);
  bindNav();
  $('#addMeal').addEventListener('click', () => go('food'));
  let meals = cachedList('meals') || [];
  let glu = (cachedList('v90') || []).filter((v) => v.type === 'glucose');
  const dayOf = (t) => { const d = toDate(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const setDay = (t) => { state.mealDay = Math.min(today, Math.max(today - (MEAL_DAYS - 1) * DAY_MS, t)); draw(true); };

  function draw(scroll) {
    const counts = new Map();
    meals.forEach((m) => { const k = dayOf(m.eatenAt); counts.set(k, (counts.get(k) || 0) + 1); });
    const sel = state.mealDay;
    let strip = '';
    for (let i = MEAL_DAYS - 1; i >= 0; i--) {
      const t = new Date(today); t.setDate(t.getDate() - i); const k = t.getTime(); const n = counts.get(k) || 0;
      strip += `<button class="day-chip${k === sel ? ' on' : ''}${n ? '' : ' none'}" data-day="${k}" role="tab" aria-selected="${k === sel}">
        <span class="wd">${esc(t.toLocaleDateString(LOCALE(), { weekday: 'short' }))}</span><b>${t.getDate()}</b>
        <span class="dots">${'<i></i>'.repeat(Math.min(n, 4))}</span></button>`;
    }
    $('#dStrip').innerHTML = strip;
    $$('#dStrip [data-day]').forEach((b) => b.addEventListener('click', () => setDay(Number(b.dataset.day))));
    if (scroll !== false) $('#dStrip .on')?.scrollIntoView({ inline: 'center', block: 'nearest' });
    const d = new Date(sel);
    $('#dLabel').textContent = sel === today ? `วันนี้ · ${fmtShort(d)}` : fmtDay(d);
    $('#dPrev').disabled = sel <= today - (MEAL_DAYS - 1) * DAY_MS;
    $('#dNext').disabled = sel >= today;
    const list = meals.filter((m) => dayOf(m.eatenAt) === sel).sort((a, b) => toDate(a.eatenAt) - toDate(b.eatenAt));
    $('#dCount').textContent = list.length ? `${list.length} มื้อ` : '';
    const gluFor = (m) => glu.filter((v) => dayOf(v.takenAt) === sel && GLUCOSE_SLOTS.find((x) => x.id === v.context)?.meal === m.meal)
      .sort((a, b) => toDate(a.takenAt) - toDate(b.takenAt));
    $('#dBody').innerHTML = list.map((m) => {
      const g = gluFor(m);
      return `<section class="meal-card">
        ${m.photoPath ? `<button class="meal-photo-btn" data-full="${esc(m.photoPath)}" aria-label="ดูรูปใหญ่"><img class="meal-photo" data-ph="${esc(m.photoPath)}" alt="รูปอาหารมื้อ${esc(mealLabel(m.meal))}"></button>` : ''}
        <div class="meal-info"><div class="meal-head"><b>มื้อ${esc(mealLabel(m.meal))}</b><span class="time">${esc(fmtTime(toDate(m.eatenAt)))} น.</span>${delBtn('meals', m.id, m)}</div>
          ${m.caption ? `<p class="meal-cap" data-notr>${esc(m.caption)}</p>` : ''}
          ${g.length ? `<div class="glu-row">${g.map((v) => `<span class="glu-chip ${v.level || ''}">${esc(slotLabel(v.context))} <b>${v.values.mgdl}</b></span>`).join('')}</div>` : ''}
        </div></section>`;
    }).join('') || `<div class="panel"><div class="empty">${sel === today ? 'ยังไม่ได้บันทึกอาหารวันนี้' : 'ไม่มีบันทึกอาหารวันนี้'}</div></div>`;
    loadPhotos($('#dBody'));
    $$('#dBody [data-full]').forEach((b) => b.addEventListener('click', () => showPhoto(b.dataset.full)));
  }
  $('#dPrev').addEventListener('click', () => setDay(state.mealDay - DAY_MS));
  $('#dNext').addEventListener('click', () => setDay(state.mealDay + DAY_MS));
  draw();
  useData('meals', (list) => { meals = list; draw(false); }, { onFail: failBox('#dBody') });
  useData('v90', (list) => { glu = list.filter((v) => v.type === 'glucose'); draw(false); });
}

function showPhoto(path) {
  const ov = document.createElement('div');
  ov.className = 'photo-full';
  ov.innerHTML = '<img alt=""><button class="icon-btn" aria-label="ปิด">✕</button>';
  document.body.appendChild(ov);
  getDownloadURL(sRef(storage, path)).then((u) => { ov.querySelector('img').src = u; }).catch(() => {});
  ov.addEventListener('click', () => ov.remove());
}

// ============================================================
// กราฟ (ใช้ทั้งหน้าแนวโน้มและรายงานส่งออก)
// series: [{ key, color, label, points:[{t, v, level, i}] }] · lines: เส้นเกณฑ์ [{v, label}]
// ============================================================
const LV_COLOR = { normal: null, warning: '#E08A2A', critical: '#D64545' };
function niceAxis(lo, hi) {
  if (!(hi > lo)) hi = lo + 1;
  const raw = (hi - lo) / 5;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  const step = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
  return { lo: Math.floor(lo / step + 1e-9) * step, hi: Math.ceil(hi / step - 1e-9) * step, step };
}
function lineChart({ title, unit, series, lines = [], yMin, yMax, start, end, interactive = true, H = 210 }) {
  const W = 356, L = 36, R = 10, T = 22, B = 24;
  const ax = niceAxis(yMin, yMax); yMin = ax.lo; yMax = ax.hi;
  const x = (t) => L + ((t - start) / Math.max(1, end - start)) * (W - L - R);
  const y = (v) => T + (1 - (v - yMin) / Math.max(1e-9, yMax - yMin)) * (H - T - B);
  const step = ax.step;
  const dp = step < 1 ? 1 : 0;
  let out = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="กราฟ${esc(title)} หน่วย ${esc(unit)}">`;
  out += `<text x="${L}" y="12" font-size="11" font-weight="700" fill="#4B5563">${esc(unit)}</text>`;
  for (let v = yMin; v <= yMax + 1e-9; v += step) {
    out += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="#EEF0F4"/>`;
    out += `<text x="${L - 5}" y="${y(v) + 3}" font-size="10" fill="#6B7280" text-anchor="end">${v.toFixed(dp)}</text>`;
  }
  for (const ln of lines) {
    if (ln.v < yMin || ln.v > yMax) continue;
    out += `<line x1="${L}" x2="${W - R}" y1="${y(ln.v)}" y2="${y(ln.v)}" stroke="#F0A04B" stroke-dasharray="5 4" stroke-width="1.3"/>`;
    out += `<text x="${W - R}" y="${y(ln.v) - 3}" font-size="9" fill="#A85A10" text-anchor="end">${esc(ln.label)}</text>`;
  }
  for (const s of series) {
    if (!s.points.length) continue;
    const pts = s.points.map((p) => `${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
    if (s.points.length > 1) out += `<polyline points="${pts}" fill="none" stroke="${s.color}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>`;
    for (const p of s.points) {
      const cx = x(p.t).toFixed(1); const cy = y(p.v).toFixed(1);
      const c = LV_COLOR[p.level] || s.color;
      const abn = p.level === 'warning' || p.level === 'critical';
      if (abn && interactive) out += `<circle class="ring" cx="${cx}" cy="${cy}" r="9" fill="${c}"/>`;
      out += `<circle class="pt" data-pt="${p.i}" cx="${cx}" cy="${cy}" r="${abn ? 4.6 : 3.2}" fill="${abn ? c : '#fff'}" stroke="${abn ? '#fff' : c}" stroke-width="${abn ? 1.5 : 2}"/>`;
      if (interactive) out += `<circle class="hit" data-k="${p.i}" cx="${cx}" cy="${cy}" r="15" fill="transparent"><title>${esc(fmtDT(new Date(p.t)))} · ${p.v} ${esc(unit)}</title></circle>`;
    }
  }
  const mid = start + (end - start) / 2;
  out += `<text x="${L}" y="${H - 6}" font-size="10" fill="#6B7280">${fmtShort(new Date(start))}</text>`;
  out += `<text x="${x(mid)}" y="${H - 6}" font-size="10" fill="#6B7280" text-anchor="middle">${fmtShort(new Date(mid))}</text>`;
  out += `<text x="${W - R}" y="${H - 6}" font-size="10" fill="#6B7280" text-anchor="end">${fmtShort(new Date(end))}</text>`;
  const legend = series.length > 1 || lines.length
    ? `<div class="legend">${series.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.label)}</span>`).join('')}<span><i class="abn-dot"></i>ผิดปกติ</span></div>` : '';
  return `<section class="panel chart"><div class="panel-title"><h2>${esc(title)} <span class="unit-tag">${esc(unit)}</span></h2>${interactive ? '<span>จิ้มจุดเพื่อดูค่า</span>' : ''}</div>${out}</svg>${legend}</section>`;
}

const pad = (lo, hi, padding, floor = -Infinity) => [Math.max(floor, Math.floor(lo - padding)), Math.ceil(hi + padding)];

/** สร้างกราฟของค่าแต่ละประเภท (docs เรียงเก่า→ใหม่, มี _i = ลำดับในรายการ) */
function chartsFor(type, docs, start, end, interactive = true) {
  const t = mergeThresholds(state.patient?.thresholds);
  const P = (v, val) => ({ t: toDate(v.takenAt).getTime(), v: val, level: v.level, i: v._i });
  const Pp = (v, val) => ({ ...P(v, val), level: pulseLevel(val, t) });
  if (type === 'bp') {
    const sys = docs.map((v) => v.values.sys); const dia = docs.map((v) => v.values.dia);
    const [lo, hi] = pad(Math.min(...dia, 60), Math.max(...sys, 150), 10, 0);
    const withPulse = docs.filter((v) => v.values.pulse);
    const pul = withPulse.map((v) => v.values.pulse);
    const [plo, phi] = pad(Math.min(...pul, t.pulse.low), Math.max(...pul, t.pulse.high), 8, 0);
    return lineChart({ title: 'ความดัน', unit: 'mmHg', interactive, start, end, yMin: lo, yMax: hi,
      series: [{ label: 'ตัวบน', color: '#C23B38', points: docs.map((v) => P(v, v.values.sys)) }, { label: 'ตัวล่าง', color: '#3E6BC9', points: docs.map((v) => P(v, v.values.dia)) }],
      lines: [{ v: t.bp.sysHigh, label: `${t.bp.sysHigh}` }, { v: t.bp.diaHigh, label: `${t.bp.diaHigh}` }] })
      + (withPulse.length ? lineChart({ title: 'ชีพจร', unit: 'ครั้ง/นาที', interactive, start, end, yMin: plo, yMax: phi, H: 170,
        series: [{ label: 'ชีพจร', color: '#7A5BD1', points: withPulse.map((v) => Pp(v, v.values.pulse)) }],
        lines: [{ v: t.pulse.high, label: `${t.pulse.high}` }, { v: t.pulse.low, label: `${t.pulse.low}` }] }) : '');
  }
  if (type === 'glucose') {
    const vals = docs.map((v) => v.values.mgdl);
    const [lo, hi] = pad(Math.min(...vals, t.glucose.critLow), Math.max(...vals, t.glucose.postHigh), 15, 0);
    return lineChart({ title: 'น้ำตาล', unit: 'mg/dL', interactive, start, end, yMin: lo, yMax: hi,
      series: [{ label: 'น้ำตาล', color: '#2577B3', points: docs.map((v) => P(v, v.values.mgdl)) }],
      lines: [{ v: t.glucose.postHigh, label: `หลังอาหาร ${t.glucose.postHigh}` }, { v: t.glucose.critLow, label: `${t.glucose.critLow}` }] });
  }
  if (type === 'weight') {
    const vals = docs.map((v) => v.values.kg);
    const [lo, hi] = pad(Math.min(...vals), Math.max(...vals), 2, 0);
    return lineChart({ title: 'น้ำหนัก', unit: 'kg', interactive, start, end, yMin: lo, yMax: hi,
      series: [{ label: 'น้ำหนัก', color: '#3E6BC9', points: docs.map((v) => P(v, v.values.kg)) }] });
  }
  if (type === 'temp') {
    const vals = docs.map((v) => v.values.c);
    return lineChart({ title: 'อุณหภูมิ', unit: '°C', interactive, start, end,
      yMin: Math.min(35, Math.floor(Math.min(...vals))), yMax: Math.max(39.5, Math.ceil(Math.max(...vals) * 2) / 2),
      series: [{ label: 'อุณหภูมิ', color: '#B4572E', points: docs.map((v) => P(v, v.values.c)) }],
      lines: [{ v: t.temp.feverWarn, label: `มีไข้ ${t.temp.feverWarn}` }] });
  }
  if (type === 'spo2') {
    const vals = docs.map((v) => v.values.pct);
    return lineChart({ title: 'ออกซิเจนปลายนิ้ว', unit: '%', interactive, start, end, yMin: Math.min(85, Math.floor(Math.min(...vals) - 2)), yMax: 100,
      series: [{ label: 'SpO2', color: '#2577B3', points: docs.map((v) => P(v, v.values.pct)) }],
      lines: [{ v: t.spo2.warn, label: `${t.spo2.warn}%` }] });
  }
  if (type === 'insulin') {
    const days = new Map();
    for (const v of docs) {
      const d = toDate(v.takenAt); const k = d.toDateString();
      if (!days.has(k)) days.set(k, { d, rows: [] });
      days.get(k).rows.push(v);
    }
    return `<section class="panel"><div class="panel-title"><h2>อินซูลิน <span class="unit-tag">ยูนิต</span></h2></div>
      <div class="list">${[...days.values()].reverse().map(({ d, rows }) => `<div class="ins-day"><b>${esc(fmtShort(d))}</b>
        ${rows.map((v) => `<button class="ins-row ${v.level}" ${interactive ? `data-k="${v._i}"` : ''}><span>${esc(slotLabel(v.context))}</span>
          <span>${v.values.missed ? 'ไม่ได้ฉีด' : `${v.values.units} ยูนิต`}</span><span class="muted">${esc(insulinName(rxById(v.values.drugId)))}</span></button>`).join('')}</div>`).join('')}</div></section>`;
  }
  return '';
}

function pulseLevel(p, t) {
  if (p < t.pulse.critLow || p > t.pulse.critHigh) return 'critical';
  if (p < t.pulse.low || p > t.pulse.high) return 'warning';
  return 'normal';
}

function statsFor(type, docs) {
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const r1 = (n) => (n === null ? '–' : Math.round(n * 10) / 10);
  const r0 = (n) => (n === null ? '–' : Math.round(n));
  const inRange = docs.length ? Math.round(docs.filter((v) => v.level === 'normal').length / docs.length * 100) : 0;
  const days = new Set(docs.map((v) => toDate(v.takenAt).toDateString())).size;
  switch (type) {
    case 'bp': {
      const pul = docs.map((v) => v.values.pulse).filter(Boolean);
      return [['ค่าเฉลี่ย', `${r0(avg(docs.map((v) => v.values.sys)))}/${r0(avg(docs.map((v) => v.values.dia)))}`, 'mmHg'], ['ชีพจรเฉลี่ย', r0(avg(pul)), 'ครั้ง/นาที'], ['ในเกณฑ์', inRange, '%']];
    }
    case 'glucose': {
      const pre = docs.filter((v) => v.context?.startsWith('pre_')).map((v) => v.values.mgdl);
      const post = docs.filter((v) => v.context?.startsWith('post_')).map((v) => v.values.mgdl);
      return [['ก่อนอาหารเฉลี่ย', r0(avg(pre)), 'mg/dL'], ['หลังอาหารเฉลี่ย', r0(avg(post)), 'mg/dL'], ['ในเกณฑ์', inRange, '%']];
    }
    case 'weight': {
      const vals = docs.map((v) => v.values.kg); const diff = vals.length ? r1(vals[vals.length - 1] - vals[0]) : 0;
      return [['ล่าสุด', vals.length ? vals[vals.length - 1] : '–', 'kg'], ['เปลี่ยนแปลง', `${diff > 0 ? '+' : ''}${diff}`, 'kg'], ['วันที่ชั่ง', days, 'วัน']];
    }
    case 'temp': {
      const vals = docs.map((v) => v.values.c);
      return [['สูงสุด', vals.length ? Math.max(...vals) : '–', '°C'], ['ครั้งที่มีไข้', docs.filter((v) => v.level !== 'normal').length, 'ครั้ง'], ['วันที่วัด', days, 'วัน']];
    }
    case 'spo2': {
      const vals = docs.map((v) => v.values.pct);
      return [['ต่ำสุด', vals.length ? Math.min(...vals) : '–', '%'], ['ค่าเฉลี่ย', r0(avg(vals)), '%'], ['ในเกณฑ์', inRange, '%']];
    }
    case 'insulin': {
      const given = docs.filter((v) => !v.values.missed);
      return [['ฉีดแล้ว', given.length, 'ครั้ง'], ['ไม่ได้ฉีด', docs.length - given.length, 'ครั้ง'], ['ไม่ตรงที่สั่ง', docs.filter((v) => v.level !== 'normal').length, 'ครั้ง']];
    }
    default: return [];
  }
}

async function loadRange(types, start, fresh = true) {
  const q = query(collection(db, 'vitals'), where('patientId', '==', state.patientId),
    where('takenAt', '>=', Timestamp.fromMillis(start)), orderBy('takenAt', 'desc'), limit(1500));
  const docs = (await getDocs(q)).docs.map((d) => ({ id: d.id, ...d.data() })).reverse();
  docs.forEach((v, i) => { v._i = i; });
  return types ? docs.filter((v) => types.includes(v.type)) : docs;
}

function detailHtml(v) {
  if (!v) return '<div class="detail empty-detail">จิ้มที่จุดบนกราฟ หรือปุ่มค่าผิดปกติด้านล่าง เพื่อดูรายละเอียด</div>';
  return `<div class="detail lv-${v.level || 'normal'}">
    <div class="d-head"><span>${esc(fmtDay(toDate(v.takenAt)))} · ${esc(fmtTime(toDate(v.takenAt)))}</span><span class="tag ${v.level}">${LEVEL_SHORT[v.level] || ''}</span></div>
    <div class="d-val">${vitalText(v)}${srcBadge(v)}</div>
    ${(v.reasons || []).length ? `<div class="d-why">${esc(v.reasons.join(' · '))}</div>` : ''}
    ${v.note ? `<div class="d-meta">หมายเหตุ: <span data-notr>${esc(v.note)}</span></div>` : ''}
    ${canDelete(v) ? `<div class="d-del">${delBtn('vitals', v.id, v).replace('class="del-btn"', 'class="del-btn wide"').replace('</svg></button>', '</svg><span>ลบรายการนี้ (บันทึกผิด)</span></button>')}</div>` : ''}</div>`;
}

// ============================================================
// แนวโน้ม
// ============================================================
async function viewTrend() {
  const metrics = myMetrics();
  if (!state.tab || !metrics.includes(state.tab)) state.tab = metrics[0] || 'bp';
  render(`
  <header class="hello" style="border-bottom:none;padding-bottom:4px"><div><h1>แนวโน้ม</h1></div></header>
  <nav class="tabs" aria-label="ประเภทค่า">${metrics.map((id) => `<button data-tab="${id}" aria-pressed="${state.tab === id}">${esc(id === 'bp' ? 'ความดัน/ชีพจร' : VITAL_TYPES[id].label)}</button>`).join('')}</nav>
  <main class="content">
    <div class="seg" role="group" aria-label="ช่วงเวลา">${[7, 14, 30, 90].map((d) => `<button data-range="${d}" aria-pressed="${state.range === d}">${d} วัน</button>`).join('')}</div>
    <div id="trendBody" class="stack"><div class="empty">กำลังโหลด…</div></div>
  </main>
  ${navHtml('trend')}`);
  bindNav();
  $$('[data-tab]').forEach((b) => b.addEventListener('click', () => { state.tab = b.dataset.tab; viewTrend(); }));
  $$('[data-range]').forEach((b) => b.addEventListener('click', () => { state.range = Number(b.dataset.range); viewTrend(); }));

  const end = Date.now();
  const start = end - state.range * 24 * 3600 * 1000;
  let docs = [];
  try {
    // ช่วงไม่เกิน 90 วัน ใช้ชุดข้อมูล v90 ที่โหลดไว้แล้ว: เปลี่ยนแท็บ/ช่วงเวลาได้ทันที
    const tab = state.tab, range = state.range;
    await useData('v90', (list) => {
      if (state.tab !== tab || state.range !== range || !$('#trendBody')) return;
      const all = list.filter((v) => toDate(v.takenAt).getTime() >= start).reverse();
      all.forEach((v, i) => { v._i = i; });
      drawTrend(all.filter((v) => v.type === tab), start, end);
    }, { onFail: () => { $('#trendBody').innerHTML = '<div class="empty">โหลดข้อมูลไม่สำเร็จ</div>'; } });
    return;
  } catch (err) {
    console.error(err);
    $('#trendBody').innerHTML = '<div class="empty">โหลดข้อมูลไม่สำเร็จ</div>';
    return;
  }
}

function drawTrend(docs, start, end) {
  if (!docs.length) {
    $('#trendBody').innerHTML = '<div class="panel"><div class="empty">ยังไม่มีข้อมูลในช่วงนี้</div></div>';
    return;
  }
  if (SYMPTOM_TYPES.includes(state.tab)) { $('#trendBody').innerHTML = symptomTimeline(docs); loadSymptomPhotos(); return; }
  const byI = new Map(docs.map((v) => [String(v._i), v]));
  const abn = docs.filter((v) => v.level === 'warning' || v.level === 'critical').reverse();
  const stats = statsFor(state.tab, docs);
  const lastAbn = abn[0];

  $('#trendBody').innerHTML = `
    ${chartsFor(state.tab, docs, start, end)}
    <section id="detail" aria-live="polite">${detailHtml(lastAbn || docs[docs.length - 1])}</section>
    ${abn.length ? `<section class="panel"><div class="panel-title"><h2>ค่าผิดปกติ ${abn.length} ครั้ง</h2><span>กดเพื่อดู</span></div>
      <div class="abn-chips">${abn.slice(0, 20).map((v) => `<button class="abn-chip ${v.level}" data-k="${v._i}">${esc(fmtShort(toDate(v.takenAt)))} · ${esc(vitalPlain(v).replace(/^[^0-9]*/, ''))}</button>`).join('')}</div></section>` : ''}
    <section class="strip">${stats.map(([l, n, u]) => `<div><span class="label">${l}</span><span class="num">${esc(n)} <small>${esc(u)}</small></span></div>`).join('')}</section>`;

  const select = (k) => {
    const v = byI.get(String(k));
    if (!v) return;
    $('#detail').innerHTML = detailHtml(v);
    $$('.pt').forEach((c) => c.classList.toggle('sel', c.dataset.pt === String(k)));
    $$('.abn-chip').forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.k === String(k))));
  };
  $$('[data-k]').forEach((el) => el.addEventListener('click', () => select(el.dataset.k)));
  select((lastAbn || docs[docs.length - 1])._i);
}

// ============================================================
// นัดหมายของฉัน
// ============================================================
const APPT_STATUS_TEXT = { scheduled: 'รอวันนัด', attended: 'มาตามนัด', no_show: 'ไม่มาตามนัด', cancelled: 'ยกเลิก', rescheduled: 'เลื่อนนัด' };
async function viewAppts() {
  render(`
  <header class="hello" style="padding-bottom:4px"><div><h1>นัดหมาย</h1></div></header>
  <main class="content"><div id="apList"><div class="empty">กำลังโหลด…</div></div></main>
  ${navHtml('appts')}`);
  bindNav();
  useData('appts', (list) => drawAppts(list), { onFail: failBox('#apList') });
}
function drawAppts(list) {
  try {
    const all = list.filter((a) => a.status !== 'rescheduled');
    const now = startOfToday().getTime();
    const up = all.filter((a) => a.status === 'scheduled' && toDate(a.startAt).getTime() >= now).sort((a, b) => toDate(a.startAt) - toDate(b.startAt));
    const past = all.filter((a) => !up.includes(a)).sort((a, b) => toDate(b.startAt) - toDate(a.startAt)).slice(0, 20);
    const card = (a, soon, i) => {
      const d = toDate(a.startAt);
      const left = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - now) / 86400000);
      const pill = soon ? (left === 0 ? 'วันนี้' : left === 1 ? 'พรุ่งนี้' : `อีก ${left} วัน`) : (APPT_STATUS_TEXT[a.status] || '');
      return `<section class="appt-card ${soon ? '' : 'past'}"><span class="date-block"><b>${d.getDate()}</b>${esc(fmtMon(d))}</span>
        <div><span class="muted">${esc(fmtWeekday(d))} · ${esc(fmtTime(d))} น.</span><b>${esc(APPT_TYPES[a.type] || 'นัดหมาย')}</b>
        ${a.doctorName ? `<span class="muted">${esc(a.doctorName)}</span>` : ''}${a.note ? `<span class="muted">${esc(a.note)}</span>` : ''}</div>
        <span class="pill ${a.status === 'no_show' ? 'warn' : ''}">${esc(pill)}</span>${soon ? reschedBtn(a, i) : ''}</section>`;
    };
    $('#apList').innerHTML = `
      <div class="panel-title" style="margin:4px 2px 8px"><h2>นัดที่จะถึง</h2></div>
      <div style="display:flex;flex-direction:column;gap:10px">${up.map((a, i) => card(a, true, i)).join('') || '<div class="panel"><div class="empty">ยังไม่มีนัดครั้งถัดไป</div></div>'}</div>
      ${past.length ? `<div class="panel-title" style="margin:18px 2px 8px"><h2>นัดที่ผ่านมา</h2></div><div style="display:flex;flex-direction:column;gap:10px">${past.map((a) => card(a, false)).join('')}</div>` : ''}
      <p class="hint center" style="margin-top:12px">หากไม่สะดวกมาตามนัด กดปุ่ม "ขอเลื่อนนัด" ระบบจะเปิดแชทพร้อมข้อความให้ พิมพ์วันที่สะดวกแล้วกดส่งค่ะ</p>`;
    bindResched(up);
  } catch (err) { console.error(err); $('#apList').innerHTML = '<div class="empty">โหลดไม่สำเร็จ</div>'; }
}

// ============================================================
// ติดตามอาการพร้อมรูป: ผื่น แผล การขับถ่าย
// ============================================================
const SYMPTOM_FORM = {
  rash: { title: 'บันทึกผื่น', photo: true, photoLabel: 'ถ่ายรูปผื่น', hint: 'ถ่ายในที่สว่าง ระยะเดิมทุกวัน เพื่อเทียบกันได้' },
  wound: { title: 'บันทึกแผล', photo: true, photoLabel: 'ถ่ายรูปแผล', hint: 'ถ่ายหลังทำความสะอาดแผล ในที่สว่าง ระยะเดิมทุกวัน' },
  stool: { title: 'บันทึกการขับถ่าย', photo: false, photoLabel: 'แนบรูป (ไม่บังคับ)', hint: 'นับรวมทั้งวัน ถ้าถ่ายเหลวบ่อย ดื่มน้ำเกลือแร่ทดแทน' },
};
const chipsHtml = (name, opts, sel) => `<div class="choice-row" role="radiogroup">${Object.entries(opts).map(([k, l]) => `<button type="button" class="choice" data-${name}="${k}" role="radio" aria-checked="${k === sel}">${esc(l)}</button>`).join('')}</div>`;

function viewSymptom(kind) {
  if (!myMetrics().includes(kind)) return go('home');
  const f = SYMPTOM_FORM[kind];
  const val = { status: '', itch: '', discharge: '', form: '', blood: false, pain: '' };
  let photo = null;
  const fields = kind === 'stool' ? `
      <label class="field">จำนวนครั้งที่ถ่ายวันนี้<input id="count" inputmode="numeric" maxlength="2" placeholder="เช่น 3"></label>
      <div class="field">ลักษณะอุจจาระ${chipsHtml('form', SYMPTOM_OPTS.form, '')}</div>
      <label class="check"><input type="checkbox" id="blood"><span>มีเลือดปน หรือถ่ายเป็นสีดำ</span></label>` : `
      <div class="field">อาการเทียบกับครั้งก่อน${chipsHtml('status', SYMPTOM_OPTS.status, '')}</div>
      ${kind === 'rash' ? `<div class="field">อาการคัน${chipsHtml('itch', SYMPTOM_OPTS.itch, '')}</div>` : `
      <div class="field">สิ่งคัดหลั่งจากแผล${chipsHtml('discharge', SYMPTOM_OPTS.discharge, '')}</div>
      <label class="field">ระดับความปวด 0–10 <span class="muted" id="painVal">ยังไม่เลือก</span><input type="range" id="pain" min="0" max="10" step="1" value="0"></label>`}`;
  render(`
  ${topbar(f.title)}
  <main class="content no-nav">
    ${photoPicker(f.photoLabel)}
    <section class="panel">${fields}</section>
    <section class="panel">${timeField('เวลาที่บันทึก')}${noteField()}<p class="hint">${esc(f.hint)}</p></section>
  </main>
  <div class="footer-bar"><button class="btn btn-primary btn-block" id="save">บันทึก</button></div>`);
  bindNav();
  ['status', 'itch', 'discharge', 'form'].forEach((k) => $$(`[data-${k}]`).forEach((b) => b.addEventListener('click', () => {
    val[k] = b.dataset[k];
    $$(`[data-${k}]`).forEach((x) => x.setAttribute('aria-checked', String(x === b)));
  })));
  $('#pain')?.addEventListener('input', (e) => { val.pain = Number(e.target.value); $('#painVal').textContent = `${val.pain}/10`; });
  const onSymFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      photo = await compressImage(file);
      $('#dropText').outerHTML = `<img id="dropText" src="${URL.createObjectURL(photo)}" alt="รูปที่เลือก">`;
    } catch (err) { toast(err.message); }
  };
  $('#file').addEventListener('change', onSymFile); $('#fileCam').addEventListener('change', onSymFile);
  $('#save').addEventListener('click', (e) => {
    try {
      let values;
      if (kind === 'stool') {
        const count = num('count', 0, 30, 'จำนวนครั้ง');
        if (!val.form) throw new Error('กรุณาเลือกลักษณะอุจจาระ');
        values = { count, form: val.form, ...($('#blood').checked ? { blood: true } : {}) };
      } else {
        if (!val.status) throw new Error('กรุณาเลือกอาการเทียบกับครั้งก่อน');
        values = { status: val.status };
        if (kind === 'rash' && val.itch) values.itch = val.itch;
        if (kind === 'wound') { if (val.discharge) values.discharge = val.discharge; if (val.pain !== '') values.pain = val.pain; }
      }
      if (f.photo && !photo) throw new Error(`กรุณา${f.photoLabel}ก่อน`);
      const extra = {};
      if (photo) {
        const id = doc(collection(db, 'vitals')).id;
        extra.photoPath = `symptoms/${state.patientId}/${id}.jpg`;
        const blob = photo;
        extra.before = () => uploadPhoto(extra.photoPath, blob);
      }
      saveVitals([{ type: kind, values }], e.currentTarget, 'manual', extra);
    } catch (err) { toast(err.message); }
  });
}

function symptomTimeline(docs) {
  const list = docs.slice().reverse();
  return `<section class="panel"><div class="list">${list.map((v) => `
    <div class="sym-row">${v.photoPath ? `<img class="sym-ph" data-ph="${esc(v.photoPath)}" alt="รูปวันที่ ${esc(fmtShort(toDate(v.takenAt)))}">` : '<span class="sym-ph none"></span>'}
      <div class="grow"><div class="time">${esc(fmtDay(toDate(v.takenAt)))} · ${esc(fmtTime(toDate(v.takenAt)))}</div><div>${vitalText(v)}${srcBadge(v)}</div>
      ${(v.reasons || []).length ? `<span class="tag ${v.level}">${esc(v.reasons.join(' · '))}</span>` : ''}
      ${v.note ? `<div class="muted" data-notr>${esc(v.note)}</div>` : ''}</div>${delBtn('vitals', v.id, v)}</div>`).join('')}</div></section>`;
}
function loadSymptomPhotos() { loadPhotos(); }

// ============================================================
// ส่งออกรายงาน (คนไข้ดู/บันทึกเองได้)
// ============================================================
async function viewExport() {
  const metrics = myMetrics();
  let days = 30;
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const today = ymd(new Date());
  render(`
  <header class="hello no-print" style="padding-bottom:4px"><div><h1>รายงานผล</h1></div></header>
  <main class="content">
    <div class="seg no-print" role="group" aria-label="ช่วงเวลา">${[7, 30, 90].map((d) => `<button data-days="${d}" aria-pressed="${d === days}">${d} วัน</button>`).join('')}<button data-days="0" aria-pressed="false">เลือกวันที่</button></div>
    <div class="date-range no-print" id="dr" hidden>
      <label class="field">ตั้งแต่<input type="date" id="dFrom" max="${today}" value="${ymd(new Date(Date.now() - 29 * 86400000))}"></label>
      <label class="field">ถึง<input type="date" id="dTo" max="${today}" value="${today}"></label>
      <button class="btn btn-primary" id="dGo">ดูรายงาน</button>
    </div>
    <div id="report" class="report"><div class="empty">กำลังเตรียมรายงาน…</div></div>
    <div class="actions three no-print">
      <button class="btn btn-primary" id="img">บันทึกเป็นรูป</button>
      <button class="btn btn-outline" id="csv">ไฟล์ Excel</button>
      <button class="btn btn-outline" id="print">พิมพ์ / PDF</button></div>
  </main>
  ${navHtml('export')}`);
  bindNav();

  let docs = [];
  let range = null; // { start, end } เมื่อเลือกวันที่เอง
  const draw = async () => {
    $('#report').innerHTML = '<div class="empty">กำลังเตรียมรายงาน…</div>';
    const end = range ? range.end : Date.now();
    const start = range ? range.start : startOfToday().getTime() - (days - 1) * 86400000;
    try { docs = (await loadRange(metrics.concat(['waist']), start)).filter((v) => toDate(v.takenAt).getTime() <= end); }
    catch (err) { console.error(err); $('#report').innerHTML = '<div class="empty">โหลดข้อมูลไม่สำเร็จ</div>'; return; }
    const p = state.patient || {};
    const sections = metrics.map((type) => {
      const list = docs.filter((v) => v.type === type);
      if (!list.length) return '';
      if (SYMPTOM_TYPES.includes(type)) {
        return `<section class="r-sec"><h2>${esc(VITAL_TYPES[type].label)} <span class="muted">(${list.length} ครั้ง)</span></h2>
          <table class="r-table"><thead><tr><th>วันเวลา</th><th>อาการ</th><th>ระดับ</th></tr></thead><tbody>
          ${list.slice().reverse().map((v) => `<tr><td>${esc(fmtDT(toDate(v.takenAt)))}</td><td>${vitalText(v)}${srcBadge(v)}${v.note ? `<div class="muted" data-notr>${esc(v.note)}</div>` : ''}</td><td><span class="tag ${v.level}">${LEVEL_SHORT[v.level] || ''}</span></td></tr>`).join('')}
          </tbody></table></section>`;
      }
      const st = statsFor(type, list);
      return `<section class="r-sec"><h2>${esc(type === 'bp' ? 'ความดันและชีพจร' : VITAL_TYPES[type].label)} <span class="muted">(${list.length} ครั้ง)</span></h2>
        <div class="r-stats">${st.map(([l, n, u]) => `<span>${l} <b>${esc(n)}</b> ${esc(u)}</span>`).join('')}</div>
        ${chartsFor(type, list, start, end, false)}
        <table class="r-table"><thead><tr><th>วันเวลา</th><th>ค่า</th><th>ระดับ</th></tr></thead><tbody>
        ${list.slice().reverse().map((v) => `<tr><td>${esc(fmtDT(toDate(v.takenAt)))}</td><td>${vitalText(v)}${srcBadge(v)}</td><td><span class="tag ${v.level}">${LEVEL_SHORT[v.level] || ''}</span></td></tr>`).join('')}
        </tbody></table></section>`;
    }).join('');
    $('#report').innerHTML = `
      <header class="r-head"><div class="brand small"><span class="logo">${ICON.pulse('#FFFFFF', 16)}</span>${APP_NAME}</div>
        <h1>รายงานค่าสุขภาพ</h1>
        <p><b>${esc(`${p.firstName || ''} ${p.lastName || ''}`.trim())}</b> · ${hnLabel(true)} ${esc(p.hn || '')}${HOSPITAL_NAME ? ` · ${esc(HOSPITAL_NAME)}` : ''}</p>
        <p class="muted">${esc(fmtShort(new Date(start)))} – ${esc(fmtShort(new Date(end)))} ${new Date(end).getFullYear() + (getLang() === 'th' ? 543 : 0)} · สร้างเมื่อ ${esc(fmtDT(new Date()))}</p></header>
      ${sections || '<div class="empty">ไม่มีข้อมูลในช่วงนี้</div>'}
      <p class="hint">ใช้ประกอบการดูแลร่วมกับแพทย์ ไม่ใช้แทนการวินิจฉัย</p>`;
  };
  $$('[data-days]').forEach((b) => b.addEventListener('click', () => {
    $$('[data-days]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    const d = Number(b.dataset.days);
    $('#dr').hidden = d !== 0;
    if (d === 0) return;
    days = d; range = null;
    draw();
  }));
  $('#dGo').addEventListener('click', () => {
    const f = $('#dFrom').value; const t = $('#dTo').value;
    if (!f || !t || f > t) return toast('กรุณาเลือกช่วงวันที่ให้ถูกต้อง');
    const start = new Date(`${f}T00:00:00`).getTime(); const end = new Date(`${t}T23:59:59`).getTime();
    if (end - start > 366 * 86400000) return toast('เลือกได้ไม่เกิน 1 ปี');
    range = { start, end };
    draw();
  });
  await draw();

  $('#print').addEventListener('click', () => window.print());
  $('#csv').addEventListener('click', () => {
    const rows = [['วันที่', 'เวลา', 'ประเภท', 'ค่า', 'ระดับ', 'เหตุผล', 'ที่มา']].concat(docs.map((v) => {
      const d = toDate(v.takenAt);
      return [d.toLocaleDateString(LOCALE()), fmtTime(d), VITAL_TYPES[v.type]?.label || v.type, vitalPlain(v), LEVEL_SHORT[v.level] || '', (v.reasons || []).join(' / '), SOURCE_TEXT[v.source] || ''];
    }));
    const csv = '﻿' + rows.map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `${APP_NAME}-${range ? 'range' : days + 'days'}.csv`);
  });
  $('#img').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true; btn.textContent = 'กำลังสร้างรูป…';
    try {
      await loadScript('https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js');
      const canvas = await window.html2canvas($('#report'), { backgroundColor: '#ffffff', scale: 2, useCORS: true });
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
      showImage(blob);
    } catch (err) { console.error(err); toast('สร้างรูปไม่สำเร็จ ลองใช้ปุ่มพิมพ์ / PDF แทน'); }
    btn.disabled = false; btn.textContent = 'บันทึกเป็นรูป';
  });
}

function loadScript(src) {
  if (document.querySelector(`script[src="${src}"]`)) return Promise.resolve();
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  if (window.liff?.isInClient?.()) toast('ถ้าไฟล์ไม่ดาวน์โหลดใน LINE ให้ใช้ปุ่ม "บันทึกเป็นรูป" แทน', 4500);
}

function showImage(blob) {
  const url = URL.createObjectURL(blob);
  const file = new File([blob], `${APP_NAME}-report.png`, { type: 'image/png' });
  const canShare = !!(navigator.canShare && navigator.canShare({ files: [file] }));
  const ov = document.createElement('div');
  ov.className = 'overlay img-overlay';
  ov.innerHTML = `<div class="overlay-card wide"><b>กดค้างที่รูปเพื่อบันทึกลงเครื่อง</b>
    <img src="${url}" alt="รูปรายงานค่าสุขภาพ">
    <div class="actions">${canShare ? '<button class="btn btn-primary" id="share">แชร์ / บันทึก</button>' : `<a class="btn btn-primary" href="${url}" download="${APP_NAME}-report.png">ดาวน์โหลด</a>`}
    <button class="btn btn-outline" id="closeImg">ปิด</button></div></div>`;
  document.body.appendChild(ov);
  ov.querySelector('#closeImg').addEventListener('click', () => { ov.remove(); URL.revokeObjectURL(url); });
  ov.querySelector('#share')?.addEventListener('click', () => navigator.share({ files: [file], title: 'รายงานค่าสุขภาพ' }).catch(() => {}));
}

boot();
