// ============================================================
// Telemonitoring — แอปคนไข้ (LIFF)
// ============================================================
// ต้นแบบ Google Sheets: ข้อมูลผ่าน Apps Script (ย้ายไป Firebase ได้โดยเปลี่ยนเฉพาะบรรทัด import นี้)
import {
  initializeApp, getAuth, signInWithCustomToken,
  getFirestore, doc, getDoc, setDoc, addDoc, collection, query, where, orderBy, limit, getDocs,
  serverTimestamp, Timestamp, getFunctions, httpsCallable,
  getStorage, ref as sRef, uploadBytes, getDownloadURL,
} from './gas-firebase.js?v=20261214c';

import { firebaseConfig, REGION, LIFF_ID, OA_BASIC_ID, HOSPITAL_PHONE, HOSPITAL_NAME, SEND_TO_CHAT } from './config.js?v=20261214c';
import {
  evaluateVital, calcBmi, mergeThresholds, metricsOf, insulinName, suggestGlucoseSlot, suggestInsulinSlot,
  GLUCOSE_SLOTS, INSULIN_SLOTS, MEALS, VITAL_TYPES,
} from './evaluate.js?v=20261214c';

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
const fmtTime = (d) => (d ? d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : '');
const fmtDay = (d) => d.toLocaleDateString('th-TH', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' });
const fmtShort = (d) => d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short' });
const fmtDT = (d) => (d ? `${fmtShort(d)} ${fmtTime(d)}` : '');
const startOfToday = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const localInputValue = (d = new Date()) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const LEVEL_TEXT = { normal: 'อยู่ในเกณฑ์', warning: 'ผิดปกติ · เฝ้าระวัง', critical: 'ต้องติดตามด่วน' };
const LEVEL_SHORT = { normal: 'ปกติ', warning: 'เฝ้าระวัง', critical: 'วิกฤต' };
const SOURCE_TEXT = { manual: 'พิมพ์เอง', photo: 'ถ่ายรูปเครื่องวัด', staff: 'พยาบาลบันทึกให้' };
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

function render(html) {
  $app.innerHTML = html;
  window.scrollTo(0, 0);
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
    default: return '';
  }
}
/** ค่าพร้อมหน่วย (ข้อความล้วน สำหรับข้อความ LINE / CSV) */
function vitalPlain(v) { return vitalText(v).replace(/<[^>]+>/g, ''); }

// ---------- icons (เส้นบาง ชุดเดียวกัน) ----------
const svg = (paths, color = 'currentColor', size = 22, w = 1.9) =>
  `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
const ICON = {
  pulse: (c, s) => svg('<path d="M3 12h4l2-5 4 10 2-5h6"/>', c, s, 2.2),
  back: (c = '#303133') => svg('<path d="M15 5l-7 7 7 7"/>', c),
  home: (c) => svg('<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/>', c),
  trend: (c) => svg('<path d="M3 17l5-6 4 3 5-7 4 4"/><path d="M3 21h18"/>', c),
  chat: (c) => svg('<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>', c),
  heart: (c) => svg('<path d="M20.8 8.6a5 5 0 0 0-8.8-3.2 5 5 0 0 0-8.8 3.2c0 5.4 8.8 10.4 8.8 10.4s8.8-5 8.8-10.4z"/>', c, 20),
  drop: (c) => svg('<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/>', c, 20),
  scale: (c) => svg('<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M9 9a4 4 0 0 1 6 0l-2 2"/>', c, 20),
  bowl: (c) => svg('<path d="M4 11h16M5 11a7 7 0 0 0 14 0"/><path d="M9 4c0 2 2 2 2 4M13 4c0 2 2 2 2 4"/>', c, 20),
  thermo: (c) => svg('<path d="M14 14.8V5a2 2 0 0 0-4 0v9.8a4 4 0 1 0 4 0z"/><path d="M12 11v6"/>', c, 20),
  o2: (c) => svg('<rect x="3" y="7" width="18" height="10" rx="5"/><circle cx="9" cy="12" r="2.2"/><path d="M15 10.5h2l-2 3h2"/>', c, 20),
  syringe: (c) => svg('<path d="M18 2l4 4M16 4l4 4M19 5l-9 9M7 11l6 6M4 20l3.5-3.5M8.5 9.5l6 6-3 3-6-6z"/>', c, 20),
  scan: (c, s = 22) => svg('<path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/><rect x="8" y="9" width="8" height="6" rx="1"/>', c, s),
  camera: (c, s = 36) => svg('<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>', c, s, s < 30 ? 2 : 1.6),
  download: (c) => svg('<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>', c, 18),
  user: (c) => `<svg aria-hidden="true" width="52" height="52" viewBox="0 0 24 24" fill="${c}"><circle cx="12" cy="8.5" r="4"/><path d="M4 20c1.4-4 4.4-6 8-6s6.6 2 8 6z"/></svg>`,
  cal: (c) => svg('<rect x="3" y="5" width="18" height="16" rx="2.5"/><path d="M8 3v4M16 3v4M3 10h18"/>', c, 26),
};

const METRIC_UI = {
  bp: { label: 'ความดัน', icon: ICON.heart, color: '#D9534F', cls: 't-red', view: 'bp' },
  glucose: { label: 'น้ำตาล', icon: ICON.drop, color: '#00609A', cls: 't-aqua', view: 'glucose' },
  weight: { label: 'น้ำหนัก', icon: ICON.scale, color: '#3E6BC9', cls: 't-blue', view: 'weight' },
  temp: { label: 'อุณหภูมิ', icon: ICON.thermo, color: '#C9701A', cls: 't-orange', view: 'temp' },
  spo2: { label: 'ออกซิเจน', icon: ICON.o2, color: '#3E6BC9', cls: 't-blue', view: 'spo2' },
  insulin: { label: 'อินซูลิน', icon: ICON.syringe, color: '#6A55C2', cls: 't-purple', view: 'insulin' },
};

function navHtml(active) {
  const item = (id, label, icon) => `<button data-nav="${id}" ${active === id ? 'aria-current="page"' : ''}>${icon(active === id ? '#00609A' : '#55687A')}${label}</button>`;
  return `<nav class="nav" aria-label="เมนูหลัก"><div class="inner">
    ${item('home', 'วันนี้', ICON.home)}
    ${item('trend', 'แนวโน้ม', ICON.trend)}
    ${item('chat', 'ข้อความถึงพยาบาล', ICON.chat)}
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

  try {
    const res = await httpsCallable(fns, 'lineAuth')({ idToken: liff.getIDToken() });
    const { token, state: regState, displayName, patientId, ocr, patient, avatar } = res.data;
    state.avatar = avatar || '';
    const cred = await signInWithCustomToken(auth, token);
    state.uid = cred.user.uid;
    state.name = displayName || '';
    state.ocr = !!ocr;
    if (regState === 'active') {
      state.patientId = patientId;
      if (patient) state.patient = patient; else await loadPatient();
      go(params.get('view') === 'export' ? 'export' : 'home');
    } else if (regState === 'pending') {
      viewPending();
    } else if (regState === 'rejected') {
      screenMessage('ยังลงทะเบียนไม่สำเร็จ', 'กรุณาติดต่อพยาบาล Tele เพื่อตรวจสอบข้อมูลอีกครั้งค่ะ',
        '<button class="btn btn-outline" id="chat">ส่งข้อความถึงพยาบาล</button>');
      $('#chat').addEventListener('click', () => openNurseChat());
    } else {
      viewRegister();
    }
  } catch (err) {
    console.error(err);
    screenMessage('เชื่อมต่อไม่สำเร็จ', 'กรุณาปิดแล้วเปิดใหม่อีกครั้ง หากยังไม่ได้ ติดต่อพยาบาล Tele ค่ะ');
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
  render(`
  <header class="reg-head"><h1>ลงทะเบียนใช้งาน</h1><p>${APP_NAME}${HOSPITAL_NAME ? ' · ' + esc(HOSPITAL_NAME) : ''}</p></header>
  <main class="content no-nav">
    <label class="avatar-pick">
      <span class="avatar big" id="avPrev">${ICON.user('#8BCDE3')}</span>
      <span class="badge">${ICON.camera('#FFFFFF', 18)}</span>
      <input type="file" id="avFile" accept="image/*" class="vh" aria-label="เพิ่มรูปโปรไฟล์">
      <span class="link">เพิ่มรูปโปรไฟล์ (ไม่บังคับ)</span>
    </label>
    <form class="panel" id="reg" novalidate>
      <div class="two">
        <label class="field">ชื่อ<input name="firstName" required maxlength="80" autocomplete="given-name"></label>
        <label class="field">นามสกุล<input name="lastName" required maxlength="80" autocomplete="family-name"></label>
      </div>
      <label class="field">เบอร์โทรศัพท์<input name="phone" type="tel" inputmode="tel" required maxlength="20" autocomplete="tel" placeholder="08X-XXX-XXXX"></label>
      <div class="field" role="radiogroup" aria-label="เพศ">เพศ
        <div class="three-choice">
          <button type="button" class="choice" data-g="male" aria-checked="false" role="radio">ชาย</button>
          <button type="button" class="choice" data-g="female" aria-checked="false" role="radio">หญิง</button>
          <button type="button" class="choice" data-g="other" aria-checked="false" role="radio">ไม่ระบุ</button>
        </div>
      </div>
      <div class="two">
        <label class="field">ส่วนสูง (cm)<input name="heightCm" inputmode="numeric" maxlength="3" placeholder="เช่น 158"></label>
        <label class="field">วันเกิด<input name="birthDate" type="date" required></label>
      </div>
      <label class="check"><input type="checkbox" name="consent" required>
        <span>ยินยอมให้โรงพยาบาลเก็บและใช้ข้อมูลสุขภาพที่บันทึก เพื่อการดูแลรักษาโดยทีมแพทย์และพยาบาล</span></label>
    </form>
    <p class="hint center">ส่วนสูงใช้คำนวณ BMI · พยาบาลจะตรวจสอบข้อมูลและใส่ HN ให้ก่อนเปิดให้บันทึกค่า</p>
    <div class="notice red">ระบบนี้ไม่ใช่ช่องทางฉุกเฉิน หากมีอาการรุนแรง โทร 1669</div>
  </main>
  <div class="footer-bar"><button class="btn btn-primary btn-block" id="submit">ส่งข้อมูลลงทะเบียน</button></div>`);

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
        consent: true, consentAt: serverTimestamp(),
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
const scanInput = (kind) => `<input type="file" accept="image/*" capture="environment" class="vh" data-scan="${kind}" aria-label="ถ่ายรูปหน้าจอเครื่องวัด">`;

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
    const blob = await compressImage(file, 1024, [0.8, 0.65, 0.5], 700 * 1024);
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

const SCAN_SUB = { bp: 'ระบบอ่านค่าตัวบน ตัวล่าง และชีพจรให้', glucose: 'ระบบอ่านค่าน้ำตาลให้', weight: 'ระบบอ่านน้ำหนักให้', temp: 'ระบบอ่านอุณหภูมิให้', spo2: 'ระบบอ่านค่าออกซิเจนและชีพจรให้' };
const scanButton = (kind) => (state.ocr
  ? `<label class="scan-card"><span class="ic">${ICON.camera('#FFFFFF', 28)}</span><span><b>ถ่ายรูปหน้าจอเครื่องวัด</b><small>${esc(SCAN_SUB[kind] || 'ระบบอ่านตัวเลขให้')}</small></span>${scanInput(kind)}</label>` : '');

// ============================================================
// วันนี้
// ============================================================
async function viewHome() {
  const p = state.patient || {};
  const L = p.latest || {};
  const metrics = myMetrics();
  const tile = (cls, label, num, unit, lv) => `<div class="tile ${cls}${lv && lv !== 'normal' ? ' lv-' + lv : ''}"><span class="label">${label}${lv && lv !== 'normal' ? ` · <b>${LEVEL_SHORT[lv]}</b>` : ''}</span><span class="num">${num} <small>${unit}</small></span></div>`;
  const tiles = [];
  if (L.bp) tiles.push(tile('t-blue', 'ความดัน', `${L.bp.values.sys}/${L.bp.values.dia}`, 'mmHg', L.bp.level));
  if (L.bp?.values?.pulse) tiles.push(tile('t-orange', 'ชีพจร', L.bp.values.pulse, 'ครั้ง/นาที'));
  if (L.glucose) tiles.push(tile('t-green', `น้ำตาล${esc(slotLabel(L.glucose.context))}`, L.glucose.values.mgdl, 'mg/dL', L.glucose.level));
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
    <span class="avatar">${state.avatar ? `<img src="${esc(state.avatar)}" alt="">` : initials}</span></header>
  <main class="content">
    ${canScan ? `<label class="scan-hero"><span class="ic">${ICON.scan('#FFFFFF', 26)}</span><span><b>ถ่ายรูปเครื่องวัด</b><small>ระบบอ่านตัวเลขให้ · ความดัน น้ำตาล ออกซิเจน อุณหภูมิ น้ำหนัก</small></span>${scanInput('auto')}</label>` : ''}
    <section class="panel">
      <div class="panel-title"><h2>${canScan ? 'หรือพิมพ์ตัวเลขเอง' : 'บันทึกค่าวันนี้'}</h2></div>
      <div class="action-grid">${actions.map(([id, label, ic, cls]) =>
        `<button class="action-tile" data-go="${id}"><span class="ic ${cls}">${ic}</span>${label}</button>`).join('')}</div>
    </section>
    ${tiles.length ? `<section style="display:flex;flex-direction:column;gap:10px">
      <div class="panel-title"><h2>ค่าล่าสุด</h2><a href="#" data-nav="trend">ดูแนวโน้ม</a></div><div class="tiles">${tiles.join('')}</div></section>` : ''}
    <section class="appt-card" id="apptCard" hidden></section>
    <section class="panel"><div class="panel-title"><h2>บันทึกวันนี้</h2></div><div class="list" id="today"><div class="empty">กำลังโหลด…</div></div></section>
    ${hasProgram('food') ? '<section class="panel"><div class="panel-title"><h2>อาหารวันนี้</h2></div><div class="list" id="meals"><div class="empty">กำลังโหลด…</div></div></section>' : ''}
  </main>
  ${navHtml('home')}`);
  bindNav();
  bindScan();
  $$('a[data-nav]').forEach((a) => a.addEventListener('click', (e) => e.preventDefault()));
  $$('[data-go]').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));

  // เริ่มโหลดทุกส่วนพร้อมกัน ระบบจะรวมเป็นการเรียกเซิร์ฟเวอร์ครั้งเดียว
  if (hasProgram('food')) loadTodayMeals('#meals');
  loadNextAppt();
  try {
    const q = query(collection(db, 'vitals'), where('patientId', '==', state.patientId),
      where('takenAt', '>=', Timestamp.fromDate(startOfToday())), orderBy('takenAt', 'desc'), limit(30));
    const snap = await getDocs(q);
    const rows = snap.docs.map((d) => {
      const v = d.data();
      return `<div class="list-row"><span class="dot ${v.level || 'pending'}"></span><span class="grow">${vitalText(v)}</span><span class="time">${fmtTime(toDate(v.takenAt))}</span></div>`;
    });
    if ($('#today')) $('#today').innerHTML = rows.join('') || '<div class="empty">ยังไม่มีการบันทึกวันนี้</div>';
  } catch (err) { console.error(err); }
}

const APPT_TYPES = { doctor: 'พบแพทย์ที่โรงพยาบาล', tele: 'พบแพทย์ออนไลน์', cgm: 'ติดตามผล CGM', lab: 'ตรวจแล็บ / เจาะเลือด', nurse: 'พยาบาลโทรติดตาม', other: 'นัดหมาย' };
async function loadNextAppt() {
  try {
    const q = query(collection(db, 'appointments'), where('patientId', '==', state.patientId),
      where('startAt', '>=', Timestamp.fromDate(startOfToday())), orderBy('startAt', 'asc'), limit(10));
    const list = (await getDocs(q)).docs.map((d) => d.data()).filter((a) => a.status === 'scheduled');
    const box = $('#apptCard');
    if (!box || !list.length) return;
    const a = list[0]; const d = toDate(a.startAt);
    const daysLeft = Math.round((new Date(d).setHours(0, 0, 0, 0) - startOfToday().getTime()) / 86400000);
    const left = daysLeft === 0 ? 'วันนี้' : daysLeft === 1 ? 'พรุ่งนี้' : `อีก ${daysLeft} วัน`;
    box.innerHTML = `<span class="date-block"><b>${d.getDate()}</b>${esc(d.toLocaleDateString('th-TH', { month: 'short' }))}</span>
      <div><span class="muted">นัดครั้งถัดไป · ${esc(fmtTime(d))} น.</span><b>${esc(APPT_TYPES[a.type] || 'นัดหมาย')}</b>
      ${a.doctorName ? `<span class="muted">${esc(a.doctorName)}</span>` : ''}${a.note ? `<span class="muted">${esc(a.note)}</span>` : ''}</div>
      <span class="pill">${left}</span>`;
    box.hidden = false;
  } catch (err) { console.error(err); }
}

async function loadTodayMeals(target) {
  try {
    const q = query(collection(db, 'meals'), where('patientId', '==', state.patientId),
      where('eatenAt', '>=', Timestamp.fromDate(startOfToday())), orderBy('eatenAt', 'desc'), limit(10));
    const snap = await getDocs(q);
    const rows = await Promise.all(snap.docs.map(async (d) => {
      const m = d.data();
      let url = '';
      try { url = await getDownloadURL(sRef(storage, m.photoPath)); } catch { /* ignore */ }
      return `<div class="list-row">${url ? `<img class="meal-thumb" src="${esc(url)}" alt="รูปอาหารมื้อ${esc(mealLabel(m.meal))}">` : '<span class="meal-thumb"></span>'}
        <span class="grow"><b>${esc(mealLabel(m.meal))}</b><br><span class="muted">${esc(m.caption || '')}</span></span>
        <span class="time">${fmtTime(toDate(m.eatenAt))}</span></div>`;
    }));
    if ($(target)) $(target).innerHTML = rows.join('') || '<div class="empty">ยังไม่ได้บันทึกอาหารวันนี้</div>';
  } catch (err) { console.error(err); }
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

async function saveVitals(entries, btn, source = 'manual') {
  btn.disabled = true;
  try {
    const takenAt = readTakenAt();
    for (const e of entries) {
      await addDoc(collection(db, 'vitals'), {
        patientId: state.patientId,
        type: e.type,
        values: e.values,
        ...(e.context ? { context: e.context } : {}),
        takenAt: Timestamp.fromDate(takenAt),
        source,
        createdAt: serverTimestamp(),
        enteredBy: state.uid,
      });
    }
    loadPatient().catch(() => {});
    showResult(entries.map((e) => ({ ...e, takenAt })), source);
  } catch (err) {
    console.error(err);
    toast(/^(กรุณา|เวลา|บันทึก|ค่าที่)/.test(err.message || '') ? err.message : 'บันทึกไม่สำเร็จ กรุณาลองใหม่');
    btn.disabled = false;
  }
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
    default: return [];
  }
}
function chatTextFor(results) {
  const worst = results.reduce((a, b) => ((b.level === 'critical' || (b.level === 'warning' && a.level === 'normal')) ? b : a), results[0]);
  const d = results[0].takenAt || new Date();
  const when = `${d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' })} เวลา ${fmtTime(d)} น.`;
  const p = state.patient || {};
  const line = '────────────';
  const head = worst.level === 'critical' ? '🚨 ค่าผิดปกติ (ต้องติดตามด่วน)' : '⚠️ ค่าผิดปกติ (เฝ้าระวัง)';
  const blocks = results.map((r) => [
    ...vitalLines(r).map(([k, v]) => `${k} : ${v}`),
    ...(r.level !== 'normal' && r.reasons?.length ? [`ผลประเมิน : ${r.reasons.join(', ')}`] : []),
  ].join('\n'));
  return [
    chatTag(), head,
    `ชื่อ : ${`${p.firstName || ''} ${p.lastName || ''}`.trim() || state.name}`,
    ...(p.hn ? [`HN : ${p.hn}`] : []),
    line, blocks.join('\n\n'), line,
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

async function showResult(entries, source) {
  const thresholds = state.patient?.thresholds;
  const ctx = { insulin: rxList() };
  const results = entries.map((e) => ({ ...e, ...evaluateVital(e, thresholds, ctx) }));
  const order = { normal: 0, warning: 1, critical: 2 };
  const top = results.reduce((a, b) => (order[b.level] > order[a.level] ? b : a), results[0]);
  const x = top.values;
  const [main, unit] = {
    bp: [`${x.sys}/${x.dia}`, `mmHg · ชีพจร ${x.pulse} ครั้ง/นาที`], glucose: [x.mgdl, 'mg/dL'], weight: [x.kg, 'kg'], waist: [x.cm, 'cm'],
    temp: [x.c, '°C'], spo2: [x.pct, `%${x.pulse ? ` · ชีพจร ${x.pulse} ครั้ง/นาที` : ''}`], insulin: [x.missed ? 'ไม่ได้ฉีด' : x.units, x.missed ? '' : 'ยูนิต'],
  }[top.type];
  const tel = HOSPITAL_PHONE ? `<a class="btn btn-outline btn-block" href="tel:${esc(HOSPITAL_PHONE)}">โทรหาโรงพยาบาล</a>` : '';
  const abnormal = top.level !== 'normal';
  const chatText = abnormal ? chatTextFor(results) : '';
  const sent = abnormal ? await sendToChat(chatText) : 'off';
  const isInsulin = top.type === 'insulin';

  render(`
  ${topbar('บันทึกแล้ว')}
  <main class="content no-nav">
    <section class="result ${top.level}">
      <span class="lv">${esc(LEVEL_TEXT[top.level])}</span>
      <span class="big">${esc(main)}</span><span>${esc(unit)}</span>
      ${top.reasons.length ? `<span>${esc(top.reasons.join(' · '))}</span>` : ''}
    </section>
    ${results.length > 1 ? `<section class="panel"><div class="list">${results.map((r) => `<div class="list-row"><span class="dot ${r.level}"></span><span class="grow">${vitalText(r)}</span></div>`).join('')}</div></section>` : ''}
    ${sent === 'sent' ? '<div class="notice blue">ส่งค่านี้เข้าแชท LINE ของโรงพยาบาลแล้ว พยาบาล Tele จะเห็นและตอบคำแนะนำในแชทค่ะ</div>' : ''}
    ${abnormal && sent !== 'sent' ? '<button class="btn btn-outline btn-block" id="toChat">ส่งค่านี้ให้พยาบาลในแชท LINE</button>' : ''}
    ${top.level === 'critical' ? `
      <div class="notice blue">พยาบาล Tele ได้รับแจ้งแล้ว จะติดต่อกลับในเวลาทำการ ระหว่างนี้นั่งพัก 5 นาทีแล้ววัดซ้ำ และทำตามคำแนะนำที่แพทย์ให้ไว้</div>
      <div class="notice red"><b>ระบบนี้ไม่ใช่ช่องทางฉุกเฉิน</b> หากเจ็บหน้าอก ปวดศีรษะรุนแรง แขนขาอ่อนแรง พูดไม่ชัด หายใจลำบาก ใจสั่น เหงื่อแตก หรือหมดสติ โทร 1669 ทันที</div>
      <a class="btn btn-danger btn-block" href="tel:1669">โทร 1669 ฉุกเฉิน</a>${tel}` : ''}
    ${top.level === 'warning' && isInsulin ? '<div class="notice blue">ระบบแจ้งพยาบาลแล้ว พยาบาลจะติดต่อกลับเพื่อตรวจสอบการใช้ยาค่ะ</div>' : ''}
    ${top.level === 'warning' && !isInsulin ? '<div class="notice blue">ค่านี้อยู่นอกเกณฑ์ พยาบาลจะเห็นในระบบ นั่งพัก 15–30 นาทีแล้ววัดซ้ำ หากมีอาการผิดปกติ ส่งข้อความถึงพยาบาลได้ค่ะ</div>' : ''}
    ${source === 'photo' ? '<p class="hint" style="text-align:center">บันทึกจากรูปถ่ายหน้าจอเครื่องวัด</p>' : ''}
  </main>
  <div class="footer-bar"><div class="actions" style="max-width:448px;margin:0 auto">
    <button class="btn btn-outline" data-again>บันทึกเพิ่ม</button>
    <button class="btn btn-primary" data-back>กลับหน้าหลัก</button></div></div>`);
  bindNav();
  $('#toChat')?.addEventListener('click', () => openNurseChat(chatText));
  $('[data-again]').addEventListener('click', () => go(top.type === 'waist' ? 'weight' : top.type));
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
    ${!pre && state.ocr ? '<p class="sub-head">หรือพิมพ์ตัวเลขเอง</p>' : ''}
    <section class="big-inputs" style="grid-template-columns:repeat(${cols},minmax(0,1fr))">
      ${m.fields.map(([id, label, unit, , , mode]) => `<div class="big-input"><label for="${id}">${label}</label>
        <input id="${id}" inputmode="${mode}" maxlength="5" autocomplete="off" value="${esc(val(id))}"><span class="unit">${unit}</span></div>`).join('')}
    </section>
    <section class="panel">${timeField()}<p class="hint">${m.hint}</p></section>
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
        <input id="mgdl" inputmode="numeric" maxlength="3" autocomplete="off" placeholder="–" value="${esc(pre?.values?.mgdl ?? '')}">
        <span class="muted">mg/dL</span>
        <span class="tag" id="gTag" hidden></span>
      </div>
    </section>
    <div class="step-row">
      <button class="step-btn" data-d="-10" aria-label="ลด 10">−10</button><button class="step-btn" data-d="-1" aria-label="ลด 1">−1</button>
      <button class="step-btn soft" data-d="1" aria-label="เพิ่ม 1">+1</button><button class="step-btn strong" data-d="10" aria-label="เพิ่ม 10">+10</button>
    </div>
    ${pre ? '' : scanButton('glucose')}
    <section class="panel">${timeField()}</section>
  </main>
  <div class="footer-bar"><button class="btn btn-primary btn-block" id="save">บันทึก</button></div>`);
  bindNav();
  bindScan();
  const inp = $('#mgdl');
  const paint = () => {
    const v = Number(inp.value);
    const ok = Number.isFinite(v) && v >= 10 && v <= 800;
    const lv = ok ? evaluateVital({ type: 'glucose', values: { mgdl: v }, context: selected }, state.patient?.thresholds).level : null;
    const color = { normal: '#007DBD', warning: '#E08A3C', critical: '#D64545' }[lv] || '#007DBD';
    $('#gBar').setAttribute('stroke-dasharray', `${(ok ? C * Math.min(1, v / 300) : 0).toFixed(1)} ${C.toFixed(1)}`);
    $('#gBar').style.stroke = color;
    const tag = $('#gTag');
    tag.hidden = !lv;
    if (lv) { tag.className = `tag ${lv}`; tag.textContent = lv === 'normal' ? 'ปกติ' : lv === 'warning' ? 'ค่อนข้างสูง/ต่ำ · พยาบาลจะติดตาม' : 'ต้องติดตามด่วน · แจ้งพยาบาลทันที'; }
  };
  inp.addEventListener('input', () => { inp.value = inp.value.replace(/\D/g, '').slice(0, 3); paint(); });
  $$('[data-d]').forEach((b) => b.addEventListener('click', () => {
    const cur = Number(inp.value) || 100;
    inp.value = String(Math.max(10, Math.min(800, cur + Number(b.dataset.d))));
    paint();
  }));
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
      <label class="photo-drop" id="drop">
        <span id="dropText" style="display:flex;flex-direction:column;align-items:center;gap:6px">${ICON.camera('#00609A')}<b>ถ่ายรูปอาหาร</b><span class="muted">หรือเลือกจากคลังรูป</span></span>
        <input type="file" id="file" accept="image/*" capture="environment" aria-label="ถ่ายรูปหรือเลือกรูปอาหาร">
      </label>
      <label class="field">คำบรรยาย (ไม่บังคับ)<textarea id="caption" maxlength="500" placeholder="เช่น ข้าวต้มปลา ไข่ต้ม 1 ฟอง กาแฟไม่ใส่น้ำตาล"></textarea></label>
      <label class="field">เวลาที่ทาน<input id="eatenAt" type="datetime-local" value="${localInputValue()}" max="${localInputValue()}"></label>
    </section>
    <section class="panel"><div class="panel-title"><h2>วันนี้</h2></div><div class="list" id="meals"><div class="empty">กำลังโหลด…</div></div></section>
  </main>
  <div class="footer-bar"><button class="btn btn-primary btn-block" id="save">บันทึกมื้อ${esc(mealLabel(meal))}</button></div>`);
  bindNav();
  loadTodayMeals('#meals');

  $$('[data-meal]').forEach((b) => b.addEventListener('click', () => {
    meal = b.dataset.meal;
    $$('[data-meal]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.meal === meal)));
    $('#save').textContent = `บันทึกมื้อ${mealLabel(meal)}`;
  }));

  $('#file').addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      photo = await compressImage(f);
      const url = URL.createObjectURL(photo);
      $('#dropText').outerHTML = `<img id="dropText" src="${url}" alt="รูปอาหารที่เลือก">`;
    } catch (err) { toast(err.message); }
  });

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
      await uploadBytes(sRef(storage, photoPath), photo, { contentType: 'image/jpeg' });
      const caption = $('#caption').value.trim();
      await setDoc(mealRef, {
        patientId: state.patientId, meal, eatenAt: Timestamp.fromDate(eatenAt), photoPath,
        ...(caption ? { caption } : {}), createdAt: serverTimestamp(), enteredBy: state.uid,
      });
      toast(`บันทึกมื้อ${mealLabel(meal)}แล้ว`);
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
      series: [{ label: 'น้ำตาล', color: '#007DBD', points: docs.map((v) => P(v, v.values.mgdl)) }],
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
      series: [{ label: 'SpO2', color: '#007DBD', points: docs.map((v) => P(v, v.values.pct)) }],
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

async function loadRange(types, start) {
  const q = query(collection(db, 'vitals'), where('patientId', '==', state.patientId),
    where('takenAt', '>=', Timestamp.fromMillis(start)), orderBy('takenAt', 'desc'), limit(1500));
  const docs = (await getDocs(q)).docs.map((d) => ({ id: d.id, ...d.data() })).reverse();
  docs.forEach((v, i) => { v._i = i; });
  return types ? docs.filter((v) => types.includes(v.type)) : docs;
}

function detailHtml(v) {
  if (!v) return '<div class="detail empty-detail">จิ้มที่จุดบนกราฟ หรือปุ่มค่าผิดปกติด้านล่าง เพื่อดูรายละเอียด</div>';
  const ack = v.ackAt ? `พยาบาลรับทราบแล้ว ${fmtDT(toDate(v.ackAt))}` : v.needsAck ? 'รอพยาบาลรับทราบ' : '';
  return `<div class="detail lv-${v.level || 'normal'}">
    <div class="d-head"><span>${esc(fmtDay(toDate(v.takenAt)))} · ${esc(fmtTime(toDate(v.takenAt)))}</span><span class="tag ${v.level}">${LEVEL_SHORT[v.level] || ''}</span></div>
    <div class="d-val">${vitalText(v)}</div>
    ${(v.reasons || []).length ? `<div class="d-why">${esc(v.reasons.join(' · '))}</div>` : ''}
    <div class="d-meta">${esc(SOURCE_TEXT[v.source] || '')}${ack ? ` · ${esc(ack)}` : ''}</div></div>`;
}

// ============================================================
// แนวโน้ม
// ============================================================
async function viewTrend() {
  const metrics = myMetrics();
  if (!state.tab || !metrics.includes(state.tab)) state.tab = metrics[0] || 'bp';
  render(`
  <header class="hello" style="border-bottom:none;padding-bottom:4px"><div><h1>แนวโน้ม</h1></div>
    <button class="btn btn-outline btn-sm" id="export">${ICON.download('#00609A')}ส่งออก</button></header>
  <nav class="tabs" aria-label="ประเภทค่า">${metrics.map((id) => `<button data-tab="${id}" aria-pressed="${state.tab === id}">${esc(id === 'bp' ? 'ความดัน/ชีพจร' : VITAL_TYPES[id].label)}</button>`).join('')}</nav>
  <main class="content">
    <div class="seg" role="group" aria-label="ช่วงเวลา">${[7, 14, 30, 90].map((d) => `<button data-range="${d}" aria-pressed="${state.range === d}">${d} วัน</button>`).join('')}</div>
    <div id="trendBody"><div class="empty">กำลังโหลด…</div></div>
  </main>
  ${navHtml('trend')}`);
  bindNav();
  $('#export').addEventListener('click', () => go('export'));
  $$('[data-tab]').forEach((b) => b.addEventListener('click', () => { state.tab = b.dataset.tab; viewTrend(); }));
  $$('[data-range]').forEach((b) => b.addEventListener('click', () => { state.range = Number(b.dataset.range); viewTrend(); }));

  const end = Date.now();
  const start = end - state.range * 24 * 3600 * 1000;
  let docs = [];
  try {
    docs = await loadRange([state.tab], start);
  } catch (err) {
    console.error(err);
    $('#trendBody').innerHTML = '<div class="empty">โหลดข้อมูลไม่สำเร็จ</div>';
    return;
  }
  if (!docs.length) {
    $('#trendBody').innerHTML = '<div class="panel"><div class="empty">ยังไม่มีข้อมูลในช่วงนี้</div></div>';
    return;
  }
  const byI = new Map(docs.map((v) => [String(v._i), v]));
  const abn = docs.filter((v) => v.level === 'warning' || v.level === 'critical').reverse();
  const stats = statsFor(state.tab, docs);
  const lastAbn = abn[0];

  $('#trendBody').outerHTML = `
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
// ส่งออกรายงาน (คนไข้ดู/บันทึกเองได้)
// ============================================================
async function viewExport() {
  const metrics = myMetrics();
  let days = 30;
  render(`
  ${topbar('ส่งออกรายงาน', '', 'trend')}
  <main class="content no-nav">
    <div class="seg no-print" role="group" aria-label="ช่วงเวลา">${[7, 30, 90].map((d) => `<button data-days="${d}" aria-pressed="${d === days}">${d} วัน</button>`).join('')}</div>
    <div id="report" class="report"><div class="empty">กำลังเตรียมรายงาน…</div></div>
  </main>
  <div class="footer-bar no-print"><div class="actions three" style="max-width:448px;margin:0 auto">
    <button class="btn btn-primary" id="img">บันทึกเป็นรูป</button>
    <button class="btn btn-outline" id="csv">ไฟล์ Excel</button>
    <button class="btn btn-outline" id="print">พิมพ์ / PDF</button></div></div>`);
  bindNav();

  let docs = [];
  const draw = async () => {
    $('#report').innerHTML = '<div class="empty">กำลังเตรียมรายงาน…</div>';
    const end = Date.now(); const start = startOfToday().getTime() - (days - 1) * 86400000;
    try { docs = await loadRange(metrics.concat(['waist']), start); }
    catch (err) { console.error(err); $('#report').innerHTML = '<div class="empty">โหลดข้อมูลไม่สำเร็จ</div>'; return; }
    const p = state.patient || {};
    const sections = metrics.map((type) => {
      const list = docs.filter((v) => v.type === type);
      if (!list.length) return '';
      const st = statsFor(type, list);
      return `<section class="r-sec"><h2>${esc(type === 'bp' ? 'ความดันและชีพจร' : VITAL_TYPES[type].label)} <span class="muted">(${list.length} ครั้ง)</span></h2>
        <div class="r-stats">${st.map(([l, n, u]) => `<span>${l} <b>${esc(n)}</b> ${esc(u)}</span>`).join('')}</div>
        ${chartsFor(type, list, start, end, false)}
        <table class="r-table"><thead><tr><th>วันเวลา</th><th>ค่า</th><th>ระดับ</th></tr></thead><tbody>
        ${list.slice().reverse().map((v) => `<tr><td>${esc(fmtDT(toDate(v.takenAt)))}</td><td>${vitalText(v)}</td><td><span class="tag ${v.level}">${LEVEL_SHORT[v.level] || ''}</span></td></tr>`).join('')}
        </tbody></table></section>`;
    }).join('');
    $('#report').innerHTML = `
      <header class="r-head"><div class="brand small"><span class="logo">${ICON.pulse('#FFFFFF', 16)}</span>${APP_NAME}</div>
        <h1>รายงานค่าสุขภาพ</h1>
        <p><b>${esc(`${p.firstName || ''} ${p.lastName || ''}`.trim())}</b> · HN ${esc(p.hn || '')}${HOSPITAL_NAME ? ` · ${esc(HOSPITAL_NAME)}` : ''}</p>
        <p class="muted">${esc(fmtShort(new Date(start)))} – ${esc(fmtShort(new Date(end)))} ${new Date(end).getFullYear() + 543} · สร้างเมื่อ ${esc(fmtDT(new Date()))}</p></header>
      ${sections || '<div class="empty">ไม่มีข้อมูลในช่วงนี้</div>'}
      <p class="hint">ใช้ประกอบการดูแลร่วมกับแพทย์ ไม่ใช้แทนการวินิจฉัย</p>`;
  };
  $$('[data-days]').forEach((b) => b.addEventListener('click', () => {
    days = Number(b.dataset.days);
    $$('[data-days]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    draw();
  }));
  await draw();

  $('#print').addEventListener('click', () => window.print());
  $('#csv').addEventListener('click', () => {
    const rows = [['วันที่', 'เวลา', 'ประเภท', 'ค่า', 'ระดับ', 'เหตุผล', 'ที่มา']].concat(docs.map((v) => {
      const d = toDate(v.takenAt);
      return [d.toLocaleDateString('th-TH'), fmtTime(d), VITAL_TYPES[v.type]?.label || v.type, vitalPlain(v), LEVEL_SHORT[v.level] || '', (v.reasons || []).join(' / '), SOURCE_TEXT[v.source] || ''];
    }));
    const csv = '﻿' + rows.map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `${APP_NAME}-${days}days.csv`);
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
