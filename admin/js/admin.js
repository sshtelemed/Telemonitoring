// ============================================================
// Telemonitoring — เว็บหลังบ้าน (พยาบาล / แพทย์ / Admin)
// ============================================================
// ต้นแบบ Google Sheets: ข้อมูลผ่าน Apps Script (ย้ายไป Firebase ได้โดยเปลี่ยนเฉพาะบรรทัด import นี้)
import {
  initializeApp, getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, sendPasswordResetEmail,
  getFirestore, doc, getDoc, updateDoc, addDoc, collection, query, where, orderBy, limit, getDocs,
  onSnapshot, getCountFromServer, serverTimestamp, Timestamp,
  getFunctions, httpsCallable, getStorage, ref as sRef, getDownloadURL, writeEpoch, setRememberLogin,
} from './gas-firebase.js?v=20261230b';

import { firebaseConfig, REGION, HOSPITAL_NAME, APPT_REMINDERS } from './config.js?v=20261230b';
import {
  GLUCOSE_SLOTS, INSULIN_SLOTS, INSULIN_KINDS, MEALS, METRICS, VITAL_TYPES, mergeThresholds, metricsOf, insulinName, SYMPTOM_OPTS,
} from './evaluate.js?v=20261230b';

const APP_NAME = 'Telemonitoring';

const fbApp = initializeApp(firebaseConfig);
const auth = getAuth(fbApp);
const db = getFirestore(fbApp);
const fns = getFunctions(fbApp, REGION);
const storage = getStorage(fbApp);
const call = (name, data) => httpsCallable(fns, name)(data).then((r) => r.data);

const $app = document.getElementById('app');
const S = { user: null, role: null, staff: null, unsubs: [], seenCritical: null, doctors: [] };
// เสียงเตือนค่าผิดปกติ (ดูส่วน "เสียงเตือน" ด้านล่าง)
const ALERT = { unsub: null, seen: null, ctx: null, names: new Map(), last: null, flash: null,
  on: (() => { try { return localStorage.getItem('tm-alert-sound') !== 'off'; } catch { return true; } })() };

// ---------- utils ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const HOSP = HOSPITAL_NAME ? esc(HOSPITAL_NAME) : '';
document.title = `${APP_NAME} · ${HOSPITAL_NAME || 'หลังบ้าน'}`;
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const toDate = (ts) => (ts?.toDate ? ts.toDate() : ts instanceof Date ? ts : null);
const fmtTime = (d) => (d ? d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : '–');
const fmtDate = (d) => (d ? d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' }) : '–');
// ---------- วันเกิดแบบไทย: วัน / เดือน / ปี พ.ศ. (เก็บในระบบเป็น ค.ศ. YYYY-MM-DD เหมือนเดิม) ----------
const TH_MONTHS = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
const TH_MON_S = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
function thaiDateHtml(name, iso = '') {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  const [y, mo, d] = m ? [Number(m[1]) + 543, Number(m[2]), Number(m[3])] : ['', 0, 0];
  return `<span class="thdate"><input type="hidden" name="${name}" value="${m ? esc(iso) : ''}">
    <select data-p="d" aria-label="วัน"><option value="">วัน</option>${Array.from({ length: 31 }, (_, i) => `<option ${d === i + 1 ? 'selected' : ''}>${i + 1}</option>`).join('')}</select>
    <select data-p="m" aria-label="เดือน"><option value="">เดือน</option>${TH_MON_S.map((t, i) => `<option value="${i + 1}" ${mo === i + 1 ? 'selected' : ''}>${t}</option>`).join('')}</select>
    <input data-p="y" inputmode="numeric" maxlength="4" placeholder="ปี พ.ศ." aria-label="ปี พ.ศ." value="${y}"></span><span class="thdate-msg small"></span>`;
}
document.addEventListener('input', (e) => syncThaiDate(e.target), true);
document.addEventListener('change', (e) => syncThaiDate(e.target), true);
function syncThaiDate(el) {
  const box = el.closest?.('.thdate');
  if (!box) return;
  const out = box.querySelector('input[type=hidden]'); const msg = box.nextElementSibling;
  const d = Number(box.querySelector('[data-p=d]').value); const mo = Number(box.querySelector('[data-p=m]').value);
  let y = Number(String(box.querySelector('[data-p=y]').value).replace(/\D/g, ''));
  let err = '';
  if (y >= 2400) y -= 543; // พ.ศ. → ค.ศ. (ถ้าพิมพ์เป็น ค.ศ. มาก็ใช้ได้)
  if (!d && !mo && !y) out.value = '';
  else if (!d || !mo || String(box.querySelector('[data-p=y]').value).length < 4) { out.value = ''; err = 'กรอกให้ครบ วัน เดือน ปี'; } else {
    const dt = new Date(y, mo - 1, d);
    if (dt.getMonth() !== mo - 1) { out.value = ''; err = `เดือน${TH_MONTHS[mo - 1]}ไม่มีวันที่ ${d}`; } else if (dt > new Date() || y < 1900) { out.value = ''; err = 'ปีไม่ถูกต้อง'; } else {
      out.value = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const now = new Date(); let age = now.getFullYear() - y; if (now < new Date(now.getFullYear(), mo - 1, d)) age--;
      err = `อายุ ${age} ปี`;
    }
  }
  if (msg) { msg.textContent = err; msg.classList.toggle('bad', !out.value && !!err); }
}
/** แสดงวันเกิดจาก YYYY-MM-DD เป็น "12 มี.ค. 2510 (59 ปี)" */
function fmtBirth(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return iso || '';
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const now = new Date(); let age = now.getFullYear() - y; if (now < new Date(now.getFullYear(), mo - 1, d)) age--;
  return `${d} ${TH_MON_S[mo - 1]} ${y + 543} (${age} ปี)`;
}
const fmtDT = (d) => (d ? `${fmtDate(d)} ${fmtTime(d)}` : '–');
const startOfDay = (d = new Date()) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const dayKey = (d) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
const fullName = (p) => `${p.firstName || ''} ${p.lastName || ''}`.trim() || '(ไม่มีชื่อ)';
const isNurse = () => S.role === 'nurse' || S.role === 'admin';
const ROLE_TEXT = { admin: 'ผู้ดูแลระบบ', nurse: 'พยาบาล', doctor: 'แพทย์' };
const LEVEL_TEXT = { normal: 'ปกติ', warning: 'เฝ้าระวัง', critical: 'วิกฤต' };
const PROGRAM_TEXT = { bp: 'ความดัน', dm: 'เบาหวาน', cgm: 'CGM', food: 'บันทึกอาหาร' };
const slotLabel = (id) => GLUCOSE_SLOTS.find((s) => s.id === id)?.label || INSULIN_SLOTS.find((s) => s.id === id)?.label || 'ไม่ระบุ';
const LANG_TEXT = { th: 'ไทย', en: 'อังกฤษ', ja: 'ญี่ปุ่น' };
const langTag = (l) => (l && l !== 'th' ? ` <span class="tag blue">ภาษา${LANG_TEXT[l] || l}</span>` : '');
const SOURCE_TEXT = { manual: 'คนไข้พิมพ์เอง', photo: 'คนไข้ถ่ายรูป', staff: 'เจ้าหน้าที่บันทึกแทน', import: 'นำเข้าจากระบบเดิม' };
const METRIC_TEXT = { bp: 'ความดัน', glucose: 'น้ำตาล', weight: 'น้ำหนัก', temp: 'อุณหภูมิ', spo2: 'ออกซิเจน', insulin: 'อินซูลิน', rash: 'ผื่น (รูป)', wound: 'แผล (รูป)', stool: 'ถ่ายเหลว' };
const mealLabel = (id) => MEALS.find((m) => m.id === id)?.label || '';
const PROGRAM_PICK = { bp: 'ความดัน', dm: 'เบาหวาน', cgm: 'CGM (โปรแกรมแยก)' };

// ---------- ค่าที่ให้คนไข้บันทึก (รวมบันทึกอาหาร) + โปรแกรม ----------
function metricChecksHtml(selected = [], food = false) {
  return `<div class="checks">${METRICS.map((k) => `<label><input type="checkbox" name="metric" value="${k}" ${selected.includes(k) ? 'checked' : ''}>${METRIC_TEXT[k]}</label>`).join('')}
    <label><input type="checkbox" name="metric" value="food" ${food ? 'checked' : ''}>บันทึกอาหาร</label></div>`;
}
function readMetricChecks(form) {
  const all = $$('input[name="metric"]:checked', form).map((x) => x.value);
  return { metrics: all.filter((x) => x !== 'food'), food: all.includes('food') };
}
function programChecksHtml(selected = []) {
  return `<div class="checks">${Object.entries(PROGRAM_PICK).map(([k, l]) => `<label><input type="checkbox" name="prog" value="${k}" ${selected.includes(k) ? 'checked' : ''}>${l}</label>`).join('')}</div>`;
}
// ช่องข้อมูล CGM (ลิงก์ LinX, วันที่ลงทะเบียน, สถานะ) แสดงเฉพาะเมื่อติ๊กโปรแกรม CGM
function bindCgmFields(form) {
  const box = $('[data-cgm]', form);
  const cb = $('input[name="prog"][value="cgm"]', form);
  if (!box || !cb) return;
  const sync = () => { box.style.display = cb.checked ? '' : 'none'; };
  cb.addEventListener('change', sync); sync();
}
function readPrograms(form, food) {
  const p = $$('input[name="prog"]:checked', form).map((x) => x.value).filter((x) => x !== 'food');
  if (food) p.push('food');
  return p;
}

// ---------- เลือกแพทย์: พิมพ์ชื่อเพื่อค้นหาแล้วเลือก (เลือกได้หลายคน) ----------
function docChip(uid, locked) {
  const d = S.doctors.find((x) => x.uid === uid);
  const name = d ? d.name : uid;
  return `<span class="dp-chip">${esc(name)}<input type="hidden" name="doc" value="${esc(uid)}">${locked ? '' : `<button type="button" data-dprm aria-label="เอา ${esc(name)} ออก">×</button>`}</span>`;
}
function doctorPickerHtml(selected = [], locked = []) {
  return `<div class="doc-picker"><div class="dp-chips">${selected.map((u) => docChip(u, locked.includes(u))).join('')}</div>
    <div class="dp-wrap"><input class="dp-input" type="text" placeholder="พิมพ์ชื่อแพทย์เพื่อค้นหา แล้วกดเลือก" autocomplete="off" aria-label="ค้นหาแพทย์" role="combobox" aria-expanded="false">
    <ul class="dp-list" role="listbox" hidden></ul></div></div>`;
}
function bindDoctorPicker(root) {
  const box = root.querySelector('.doc-picker');
  if (!box) return;
  const inp = box.querySelector('.dp-input'); const list = box.querySelector('.dp-list'); const chips = box.querySelector('.dp-chips');
  const chosen = () => new Set([...box.querySelectorAll('input[name="doc"]')].map((i) => i.value));
  const show = () => {
    const q = inp.value.trim().toLowerCase(); const c = chosen();
    const m = S.doctors.filter((d) => !c.has(d.uid) && (!q || String(d.name || '').toLowerCase().includes(q))).slice(0, 8);
    list.innerHTML = m.map((d) => `<li role="option" data-uid="${esc(d.uid)}">${esc(d.name)}</li>`).join('')
      || `<li class="dp-none">${S.doctors.length ? (c.size === S.doctors.length ? 'เลือกแพทย์ครบทุกคนแล้ว' : 'ไม่พบแพทย์ชื่อนี้') : 'ยังไม่มีบัญชีแพทย์ในระบบ'}</li>`;
    list.hidden = false; inp.setAttribute('aria-expanded', 'true');
  };
  const hide = () => { list.hidden = true; inp.setAttribute('aria-expanded', 'false'); };
  const add = (uid) => { chips.insertAdjacentHTML('beforeend', docChip(uid, false)); inp.value = ''; show(); inp.focus(); };
  inp.addEventListener('focus', show);
  inp.addEventListener('input', show);
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); const f = list.querySelector('[data-uid]'); if (f) add(f.dataset.uid); }
  });
  list.addEventListener('mousedown', (e) => { const li = e.target.closest('[data-uid]'); if (li) { e.preventDefault(); add(li.dataset.uid); } });
  inp.addEventListener('blur', () => setTimeout(hide, 150));
  chips.addEventListener('click', (e) => { const b = e.target.closest('[data-dprm]'); if (b) b.closest('.dp-chip').remove(); });
}
const readDoctors = (form) => $$('input[name="doc"]', form).map((x) => x.value);

function toast(msg, ms = 2800) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, ms);
}
function errMsg(err) { return err?.message?.replace(/^.*?:\s*/, '') || 'เกิดข้อผิดพลาด'; }
function clearSubs() { S.unsubs.forEach((u) => u()); S.unsubs = []; }

let RX = []; // ยาอินซูลินของคนไข้ที่เปิดดูอยู่ (ใช้แสดงชื่อยา)
function vitalText(v) {
  const x = v.values || {};
  const u = (t) => `<span class="muted small">${t}</span>`;
  switch (v.type) {
    case 'bp': return `<span class="val">${x.sys}/${x.dia}</span> ${u('mmHg')}${x.pulse ? ` · <span class="val">${x.pulse}</span> ${u('ครั้ง/นาที')}` : ''}`;
    case 'glucose': return `<span class="val">${x.mgdl}</span> ${u(`mg/dL · ${esc(slotLabel(v.context))}`)}`;
    case 'weight': return `<span class="val">${x.kg}</span> ${u(`kg${v.bmi ? ` · BMI ${v.bmi}` : ''}`)}`;
    case 'waist': return `<span class="val">${x.cm}</span> ${u('cm · รอบเอว')}`;
    case 'temp': return `<span class="val">${x.c}</span> ${u('°C')}`;
    case 'spo2': return `<span class="val">${x.pct}</span> ${u('%')}${x.pulse ? ` · <span class="val">${x.pulse}</span> ${u('ครั้ง/นาที')}` : ''}`;
    case 'insulin': {
      const rx = RX.find((r) => r.id === x.drugId);
      return x.missed ? `<span class="val">ไม่ได้ฉีด</span> ${u(`อินซูลิน · ${esc(slotLabel(v.context))}`)}`
        : `<span class="val">${x.units}</span> ${u(`ยูนิต · ${esc(slotLabel(v.context))}${rx || x.drugId === 'other' ? ` · ${esc(insulinName(rx))}` : ''}`)}`;
    }
    case 'stool': return `<span class="val">${x.count}</span> ${u('ครั้ง/วัน · ถ่าย')} ${esc(SYMPTOM_OPTS.form[x.form] || '')}${x.blood ? ' · <b>มีเลือดปน</b>' : ''}${photoBtn(v)}`;
    case 'rash': return `ผื่น <span class="val">${esc(SYMPTOM_OPTS.status[x.status] || '')}</span>${x.itch ? ` · ${esc(SYMPTOM_OPTS.itch[x.itch])}` : ''}${photoBtn(v)}`;
    case 'wound': return `แผล <span class="val">${esc(SYMPTOM_OPTS.status[x.status] || '')}</span>${x.discharge ? ` · ${esc(SYMPTOM_OPTS.discharge[x.discharge])}` : ''}${typeof x.pain === 'number' ? ` · ปวด ${x.pain}/10` : ''}${photoBtn(v)}`;
    default: return '';
  }
}

const photoBtn = (v) => (v.photoPath ? ` <button type="button" class="btn btn-sm" data-sphoto="${esc(v.photoPath)}">ดูรูป</button>` : '');
// เปิดรูปอาการ (ผื่น/แผล) ได้จากทุกตาราง
document.addEventListener('click', async (e) => {
  const b = e.target.closest?.('[data-sphoto]');
  if (!b) return;
  e.preventDefault(); e.stopPropagation();
  try {
    const url = await getDownloadURL(sRef(storage, b.dataset.sphoto));
    modal('รูปที่คนไข้ส่ง', `<img src="${esc(url)}" alt="รูปอาการ" style="width:100%;max-height:70vh;object-fit:contain;border-radius:10px;background:#F4F5F7">`);
  } catch (err) { toast('เปิดรูปไม่ได้'); }
}, true);

// ---------- ตารางบนมือถือ: แสดงแต่ละแถวเป็นการ์ด (ใส่ชื่อคอลัมน์ให้ทุกช่องอัตโนมัติ) ----------
let tableObs = null;
function labelTables(root) {
  if (!root) return;
  root.querySelectorAll('table').forEach((t) => {
    const heads = [...t.querySelectorAll('thead th')].map((th) => th.textContent.trim());
    if (!heads.length) return;
    if (!t.classList.contains('stackable')) t.classList.add('stackable');
    t.querySelectorAll('tbody tr').forEach((tr) => {
      [...tr.children].forEach((td, i) => {
        if (td.tagName !== 'TD' || td.hasAttribute('colspan')) return;
        const h = heads[i] || '';
        if (td.dataset.label !== h) td.dataset.label = h;
      });
    });
  });
}
function watchTables() {
  tableObs?.disconnect();
  const run = () => { labelTables(document.getElementById('app')); labelTables(document.getElementById('modalForm')); };
  run();
  let pending = false;
  tableObs = new MutationObserver(() => { if (pending) return; pending = true; requestAnimationFrame(() => { pending = false; run(); }); });
  tableObs.observe(document.getElementById('app'), { childList: true, subtree: true });
  tableObs.observe(document.getElementById('modalForm'), { childList: true, subtree: true });
}

// ---------- modal ----------
function modal(title, body, buttons = [['ปิด', 'cancel']], opts = {}) {
  const dlg = $('#modal');
  dlg.classList.toggle('wide', !!opts.wide);
  const form = $('#modalForm');
  form.innerHTML = `<div class="m-head">${esc(title)}</div><div class="m-body">${body}</div>
    <div class="m-foot">${buttons.map(([label, value, cls = '']) => `<button class="btn ${cls}" value="${value}"${value === 'cancel' ? ' formnovalidate' : ''}>${esc(label)}</button>`).join('')}</div>`;
  dlg.showModal();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve({ action: dlg.returnValue, form }), { once: true });
  });
}

// ---------- icons ----------
const ic = (paths, c = 'currentColor') => `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="${c}" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
const ICON = {
  // โลโก้เดียวกับหน้าเปิดแอปคนไข้ (หัวใจ + เส้นชีพจร)
  logo: '<svg aria-hidden="true" width="24" height="24" viewBox="0 0 48 48" fill="none" stroke="#2577B3" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="M24 40S6 29.5 6 17.5A9.5 9.5 0 0 1 24 12a9.5 9.5 0 0 1 18 5.5C42 29.5 24 40 24 40z" fill="#E2F1F9"/><path d="M11 24h7l3-6 5 12 3-6h8"/></svg>',
  dash: ic('<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>'),
  reg: ic('<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>'),
  people: ic('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5a6.5 6.5 0 0 1 3.5 5.5"/>'),
  staff: ic('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>'),
  cal: ic('<rect x="3" y="5" width="18" height="16" rx="2.5"/><path d="M8 3v4M16 3v4M3 10h18"/><path d="M8 14h2M14 14h2M8 17h2"/>'),
};

// ============================================================
// Auth
// ============================================================
onAuthStateChanged(auth, async (user) => {
  clearSubs();
  stopAlertWatch();
  S.user = user;
  if (!user) return viewLogin();
  const tok = await user.getIdTokenResult(true);
  S.role = tok.claims.role || null;
  if (!['admin', 'nurse', 'doctor'].includes(S.role)) return viewNoRole();
  // แสดงหน้าได้ทันทีด้วยข้อมูลเจ้าหน้าที่ที่จำไว้ แล้วโหลดของจริงพร้อมกับข้อมูลหน้าแรก (ส่งเป็นคำขอเดียวกัน)
  const SK = `tm-staff-${user.uid}`;
  try { S.staff = JSON.parse(sessionStorage.getItem(SK) || 'null'); } catch { S.staff = null; }
  const first = !S.staff;
  S.staff = S.staff || { name: user.email };
  const staffP = getDoc(doc(db, 'staff', user.uid)).then((sd) => {
    const fresh = sd.exists() ? sd.data() : { name: user.email };
    const changed = JSON.stringify(fresh) !== JSON.stringify(S.staff);
    S.staff = fresh;
    try { sessionStorage.setItem(SK, JSON.stringify(fresh)); } catch { /* ignore */ }
    if (changed && !first) { const me = $('.side .me .name'); if (me) me.textContent = fresh.name || ''; }
  }).catch(() => {});
  loadDoctors();
  if (first) await staffP; // ครั้งแรกของแท็บนี้: รอชื่อเจ้าหน้าที่ (ไปพร้อมกับแพทย์ในคำขอเดียว)
  route();
  startAlertWatch();
  startRegWatch();
});

// function (ไม่ใช่ const) เพื่อให้เรียกได้ตั้งแต่ตอนโหลดหน้า
function lastLoginId() { try { return localStorage.getItem('tm-last-login') || ''; } catch { return ''; } }
function rememberPref() { try { return localStorage.getItem('tm-remember') !== '0'; } catch { return true; } }

function viewLogin() {
  $app.innerHTML = `<div class="center"><form class="login" id="login">
    <div class="brand"><span class="logo">${ICON.logo}</span><span>${APP_NAME}<small>${HOSP || 'หลังบ้าน · Telemedicine'}</small></span></div>
    <label class="field">รหัสพนักงาน หรืออีเมล<input name="email" type="text" autocomplete="username" autocapitalize="characters" spellcheck="false" required value="${esc(lastLoginId())}"></label>
    <label class="field">รหัสผ่าน<input name="password" type="password" autocomplete="current-password" required></label>
    <label class="check"><input type="checkbox" name="remember" ${rememberPref() ? 'checked' : ''}><span>จำการเข้าสู่ระบบในเครื่องนี้ (ไม่ต้องเข้าใหม่ทุกครั้งที่ปิดหน้า)</span></label>
    <p class="err" id="err" hidden></p>
    <button class="btn btn-primary" type="submit">เข้าสู่ระบบ</button>
    <button class="btn" type="button" id="forgot">ลืมรหัสผ่าน</button></form></div>`;
  $('#login').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const btn = f.querySelector('button[type="submit"]');
    btn.disabled = true; btn.textContent = 'กำลังเข้าสู่ระบบ…';
    const id = f.email.value.trim();
    try {
      setRememberLogin(f.remember.checked);
      try { localStorage.setItem('tm-last-login', id); localStorage.setItem('tm-remember', f.remember.checked ? '1' : '0'); } catch { /* ignore */ }
      await signInWithEmailAndPassword(auth, id, f.password.value);
    }
    catch (err) { $('#err').textContent = errMsg(err); $('#err').hidden = false; btn.disabled = false; btn.textContent = 'เข้าสู่ระบบ'; }
  });
  $('#forgot').addEventListener('click', () => {
    void sendPasswordResetEmail;
    toast('ติดต่อผู้ดูแลระบบเพื่อตั้งรหัสผ่านใหม่', 4000);
  });
}

function viewNoRole() {
  $app.innerHTML = `<div class="center"><div class="login">
    <div class="brand"><span class="logo">${ICON.logo}</span><span>${APP_NAME}<small>${HOSP}</small></span></div>
    <p>บัญชี <b>${esc(S.user.email)}</b> ยังไม่ได้รับสิทธิ์ใช้งาน กรุณาติดต่อผู้ดูแลระบบ</p>
    <p class="muted small">ถ้าเป็นการติดตั้งระบบครั้งแรกและยังไม่มีผู้ดูแลระบบ กดปุ่มด้านล่างเพื่อตั้งบัญชีนี้เป็นผู้ดูแลระบบคนแรก</p>
    <label class="field">ชื่อที่แสดง<input id="bname" value="${esc(S.user.email)}"></label>
    <button class="btn btn-primary" id="boot">ตั้งเป็นผู้ดูแลระบบคนแรก</button>
    <button class="btn" id="out">ออกจากระบบ</button></div></div>`;
  $('#out').addEventListener('click', () => signOut(auth));
  $('#boot').addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    try {
      await call('bootstrapAdmin', { name: $('#bname').value });
      await S.user.getIdToken(true);
      location.reload();
    } catch (err) { toast(errMsg(err)); e.currentTarget.disabled = false; }
  });
}

// ============================================================
// Shell + router
// ============================================================
function setRegBadge(n) {
  $$('.reg-badge').forEach((b) => { b.textContent = n; b.hidden = !n; });
}

// มือถือ: แถบบนแบบย่อ + เมนูล่าง (ซ่อนบนจอคอม)
const MOBILE_TABS = { dashboard: 'ภาพรวม', registrations: 'อนุมัติ', patients: 'คนไข้', appointments: 'นัด', staff: 'ผู้ใช้' };

function shell(active, inner) {
  const items = isNurse()
    ? [['dashboard', 'ภาพรวม', ICON.dash], ['registrations', 'คำขอลงทะเบียน', ICON.reg], ['patients', 'คนไข้', ICON.people], ['appointments', 'นัดหมาย', ICON.cal],
      ['cgm', 'CGM', ic('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M12 4v2M12 18v2M4 12h2M18 12h2"/>')],
      ['sales', 'ยอดขาย', ic('<path d="M4 19h16"/><rect x="5" y="11" width="3" height="6" rx="1"/><rect x="10.5" y="7" width="3" height="10" rx="1"/><rect x="16" y="4" width="3" height="13" rx="1"/>')]]
    : [['patients', 'คนไข้ของฉัน', ICON.people], ['appointments', 'นัดหมาย', ICON.cal]];
  if (S.role === 'admin') items.push(['staff', 'ผู้ใช้งานระบบ', ICON.staff]);
  const tabs = items.filter(([id]) => !['staff', 'cgm', 'sales'].includes(id));
  $app.innerHTML = `<div class="shell">
    <header class="mtop">
      <div class="brand"><span class="logo">${ICON.logo}</span><span>${APP_NAME}<small>${HOSP || 'Telemedicine'}</small></span></div>
      <button class="btn btn-sm" id="mMenu" aria-expanded="false" aria-controls="sideNav">${ic('<path d="M4 7h16M4 12h16M4 17h16"/>')}เมนู</button>
    </header>
    <nav class="mnav" aria-label="เมนูหลัก (มือถือ)">${tabs.map(([id, , icon]) =>
      `<a href="#/${id}" ${active === id ? 'aria-current="page"' : ''}>${icon}<span>${MOBILE_TABS[id] || id}</span>${id === 'registrations' ? '<span class="badge reg-badge" hidden></span>' : ''}</a>`).join('')}</nav>
    <div class="mscrim" id="mScrim" hidden></div>
    <aside class="side" id="sideNav">
      <div class="brand"><span class="logo">${ICON.logo}</span><span>${APP_NAME}<small>${HOSP || 'Telemedicine'}</small></span></div>
      <nav aria-label="เมนูหลังบ้าน">${items.map(([id, label, icon]) =>
        `<a href="#/${id}" ${active === id ? 'aria-current="page"' : ''}>${icon}${label}${id === 'registrations' ? '<span class="badge reg-badge" hidden></span>' : ''}</a>`).join('')}</nav>
      <div class="me"><span class="name">${esc(S.staff?.name)}</span><span class="role">${ROLE_TEXT[S.role]}${S.staff?.lineUserId ? ' · ผูก LINE แล้ว' : ''}</span>
        <button class="btn btn-sm" id="linkLine">${S.staff?.lineUserId ? 'ผูก LINE ใหม่' : 'ผูก LINE รับแจ้งเตือน'}</button>
        <button class="btn btn-sm" id="soundToggle" aria-pressed="${ALERT.on}">เสียงเตือน: ${ALERT.on ? 'เปิด' : 'ปิด'}</button>
        <button class="btn btn-sm" id="logout">ออกจากระบบ</button></div>
    </aside>
    <main class="main"><div id="alertBar" class="alert-bar" role="status" aria-live="assertive" hidden></div><div id="main">${inner}</div></main></div>`;
  watchTables();
  $('#logout').addEventListener('click', () => signOut(auth));
  const setMenu = (open) => {
    $('.shell').classList.toggle('menu-open', open);
    $('#mMenu').setAttribute('aria-expanded', String(open));
    $('#mScrim').hidden = !open;
  };
  $('#mMenu').addEventListener('click', () => setMenu(!$('.shell').classList.contains('menu-open')));
  $('#mScrim').addEventListener('click', () => setMenu(false));
  $$('.side nav a').forEach((a) => a.addEventListener('click', () => setMenu(false)));
  $('#soundToggle').addEventListener('click', () => {
    ALERT.on = !ALERT.on;
    try { localStorage.setItem('tm-alert-sound', ALERT.on ? 'on' : 'off'); } catch { /* ignore */ }
    const c = audioCtx();
    (c && c.state === 'suspended' ? c.resume() : Promise.resolve()).then(() => { if (ALERT.on) playAlert('warning'); drawAlertBar(); });
  });
  drawAlertBar();
  $('#linkLine').addEventListener('click', linkMyLine);
  if (isNurse()) {
    getCountFromServer(query(collection(db, 'registrations'), where('status', '==', 'pending')))
      .then((c) => setRegBadge(c.data().count))
      .catch(() => {});
  }
}

// ข้อความเมื่อโหลดไม่สำเร็จ: บอกสาเหตุจริง + ปุ่มลองใหม่ (เดิมขึ้นแค่ "โหลดไม่สำเร็จ")
function loadFail(err) {
  const m = errMsg(err) || 'ไม่ทราบสาเหตุ';
  const hint = /เข้าสู่ระบบใหม่/.test(m) ? 'กด "ออกจากระบบ" แล้วเข้าสู่ระบบใหม่'
    : /เชื่อมต่อ/.test(m) ? 'ตรวจสอบอินเทอร์เน็ต แล้วกดลองใหม่' : 'ถ้าลองใหม่แล้วยังไม่ได้ ส่งภาพหน้าจอนี้ให้ผู้ดูแลระบบ';
  return `<div class="empty">โหลดไม่สำเร็จ: ${esc(m)}<br><span class="muted small">${hint}</span><br><button class="btn btn-sm" style="margin-top:8px" onclick="location.reload()">ลองใหม่</button></div>`;
}
// หมดเวลาการใช้งาน: คำขอที่ค้างอยู่จะล้มพร้อมกัน ไม่ต้องแจ้งเป็นข้อผิดพลาด แค่บอกครั้งเดียวที่หน้าเข้าสู่ระบบ
let expiredShown = 0;
window.addEventListener('unhandledrejection', (e) => {
  if (!/เข้าสู่ระบบใหม่/.test(e.reason?.message || '')) return;
  e.preventDefault();
  if (Date.now() - expiredShown > 5000) { expiredShown = Date.now(); setTimeout(() => toast('หมดเวลาการใช้งาน กรุณาเข้าสู่ระบบใหม่', 5000), 300); }
});
// ตรวจว่าเซิร์ฟเวอร์ (Apps Script) เป็นเวอร์ชันที่หน้าเว็บนี้ต้องใช้หรือยัง ถ้าเก่า: ขึ้นแถบเตือนให้ Deploy ใหม่
const NEED_SERVER = 'srv2026.12.29'; // เลขรุ่นเซิร์ฟเวอร์ แยกจากเลขแคชของหน้าเว็บ
let SERVER_CHECKED = null;
function checkServer() {
  if (!SERVER_CHECKED) SERVER_CHECKED = call('version', {}).then((r) => r.version || '', () => '');
  SERVER_CHECKED.then((v) => {
    if (v >= NEED_SERVER || !$('#main') || $('#srvWarn')) return;
    $('#main').insertAdjacentHTML('beforebegin', `<div id="srvWarn" class="srv-warn" role="alert"><b>เซิร์ฟเวอร์ (Apps Script) ยังเป็นเวอร์ชันเก่า</b> ${v ? `(${esc(v)})` : ''} — บางเมนูจะใช้ไม่ได้ เช่น ดาว โน้ต ยอดขาย การอ่านรูป
      <span>วิธีแก้: วาง Code.gs และ Evaluate.gs ใหม่ใน Apps Script → Deploy → Manage deployments → ✏️ → Version: <b>New version</b> → Deploy</span></div>`);
  });
}
function route() {
  clearSubs();
  if (!S.user || !S.role) return;
  setTimeout(checkServer, 0);
  const [, page, id] = (location.hash || '').split('/');
  const def = isNurse() ? 'dashboard' : 'patients';
  switch (page) {
    case 'dashboard': return isNurse() ? viewDashboard() : viewPatients();
    case 'registrations': return isNurse() ? viewRegistrations() : viewPatients();
    case 'patients': return viewPatients();
    case 'today': return isNurse() ? viewToday(id) : viewPatients();
    case 'patient': return viewPatient(id);
    case 'appointments': return viewAppointments();
    case 'staff': return S.role === 'admin' ? viewStaff() : viewPatients();
    case 'sales': return isNurse() ? viewSales() : viewPatients();
    case 'cgm': return isNurse() ? viewCgm() : viewPatients();
    default: location.hash = `#/${def}`;
  }
}
window.addEventListener('hashchange', route);

async function linkMyLine() {
  try {
    const { code, url } = await call('createStaffLinkCode', {});
    let qrSvg = '';
    if (window.qrcode) {
      const qr = window.qrcode(0, 'M'); qr.addData(url); qr.make();
      qrSvg = qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
    }
    await modal('ผูก LINE เพื่อรับแจ้งเตือนค่าวิกฤต', `
      <p>สแกน QR ด้วยกล้องหรือแอป LINE บนมือถือของคุณ (ใช้ได้ 10 นาที)</p>
      ${qrSvg ? `<div class="qr">${qrSvg}</div>` : ''}
      <p class="small muted">หรือเปิดลิงก์นี้ใน LINE: <a href="${esc(url)}" target="_blank" rel="noopener">${esc(url)}</a></p>
      <p class="small muted">รหัส ${esc(code)} · หลังผูกสำเร็จ กดรีเฟรชหน้านี้</p>`);
  } catch (err) { toast(errMsg(err)); }
}

// ---------- shared data ----------
// แคชรายชื่อแพทย์/คนไข้ระหว่างเปลี่ยนหน้า (โหลดใหม่เมื่อมีการบันทึกข้อมูล หรือเกิน 60 วินาที)
const MEMO = {};
function memo(key, ttl, fn) {
  const m = MEMO[key];
  if (m && m.epoch === writeEpoch && Date.now() - m.at < ttl) return m.p;
  const p = fn().catch((err) => { delete MEMO[key]; throw err; });
  MEMO[key] = { p, at: Date.now(), epoch: writeEpoch };
  return p;
}
// ============================================================
// ยอดขาย: Direct (ขายสินค้า: เซนเซอร์ CGM เครื่องวัด เข็ม Strip) · Indirect (ค่าบริการตามนัด)
// เห็นได้เฉพาะผู้ดูแลระบบและพยาบาล
// ============================================================
const SALE_CATS = {
  cgm_sensor: ['เซนเซอร์ CGM', 'direct'], bp_device: ['เครื่องวัดความดัน', 'direct'], glucometer: ['เครื่องเจาะน้ำตาล', 'direct'],
  needle: ['เข็มเจาะ', 'direct'], strip: ['แผ่นตรวจน้ำตาล (Strip)', 'direct'], other_direct: ['สินค้าอื่น', 'direct'],
  service: ['ค่าบริการตามนัด', 'indirect'], other_indirect: ['บริการอื่น', 'indirect'],
};
const KIND_TEXT = { direct: 'Direct', indirect: 'Indirect', mixed: 'Direct+Indirect' };
const baht = (n) => `${Number(n || 0).toLocaleString('th-TH', { maximumFractionDigits: 2 })}`;
const TH_MONTH_FULL = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
const monthLabel = (y, m) => `${TH_MONTH_FULL[m]} ${y + 543}`;

async function loadProducts(force = false) {
  return memo('products', force ? 0 : 300000, async () => {
    let snap = await getDocs(collection(db, 'products'));
    if (!snap.docs.length) { await call('products', { op: 'seed' }); snap = await getDocs(collection(db, 'products')); }
    return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
  });
}
const productOptions = (list, kind, sel) => Object.entries(SALE_CATS).filter(([, [, k]]) => !kind || k === kind).map(([cat, [label]]) => {
  const ps = list.filter((p) => p.category === cat && p.active !== false);
  return ps.length ? `<optgroup label="${esc(label)}">${ps.map((p) => `<option value="${esc(p.id)}" data-price="${p.price}" ${sel === p.id ? 'selected' : ''}>${esc(p.name)}${p.price ? ` · ${baht(p.price)} บาท` : ''}</option>`).join('')}</optgroup>` : '';
}).join('');

/** มาตามนัด: บันทึกสถานะ + (ถ้ามี) ค่าบริการเป็นยอด Indirect — พิมพ์ยอดที่ดูจากระบบโรงพยาบาลได้เลย ไม่ต้องตั้งราคาไว้ก่อน */
async function markAttended(a) {
  const dlg = modal(`มาตามนัด · ${fmtDT(toDate(a.startAt))}`, `
    <p class="small" style="margin:0">ใส่ค่าบริการของนัดนี้ (ดูยอดจากระบบโรงพยาบาล) เก็บเป็นยอด <b>Indirect</b> · ถ้าไม่มีค่าบริการ กด "ไม่มีค่าบริการ"</p>
    <div class="grid2"><label class="field">ค่าบริการ (บาท)<input name="amount" inputmode="decimal" placeholder="เช่น 1250" autocomplete="off"></label>
      <label class="field">หมายเหตุ (ไม่บังคับ)<input name="note" maxlength="200" placeholder="เช่น ค่าแพทย์ + ค่ายา"></label></div>
    <p class="muted small" style="margin:0">ยังไม่ทราบยอด? กด "ไม่มีค่าบริการ" ก่อนได้ แล้วเพิ่มทีหลังที่เมนู ยอดขาย → + บันทึกการขาย</p>`,
  [['ยกเลิก', 'cancel'], ['ไม่มีค่าบริการ', 'skip'], ['บันทึก', 'ok', 'btn-primary']]);
  setTimeout(() => $('#modalForm input[name=amount]')?.focus(), 50);
  const { action, form } = await dlg;
  if (action !== 'ok' && action !== 'skip') return false;
  let amount = 0;
  if (action === 'ok') {
    amount = Number(String(form.amount.value).replace(/[,\s]/g, ''));
    if (!(amount > 0)) { toast('ใส่ค่าบริการมากกว่า 0 หรือกด "ไม่มีค่าบริการ"'); return false; }
  }
  try {
    await updateDoc(doc(db, 'appointments', a.id), { status: 'attended' });
  } catch (err) { toast(errMsg(err)); return false; }
  if (action !== 'ok') { toast('บันทึก "มา" แล้ว'); return true; }
  try {
    await call('sale', { op: 'add', at: toDate(a.startAt).getTime(), patientId: a.patientId, apptId: a.id,
      items: [{ category: 'service', name: `ค่าบริการตามนัด · ${APPT_TYPES[a.type] || ''}`.replace(/ · $/, ''), qty: 1, price: amount }], note: form.note.value });
    toast(`บันทึก "มา" และค่าบริการ ${baht(amount)} บาทแล้ว`);
  } catch (err) { toast(`บันทึก "มา" แล้ว แต่บันทึกค่าบริการไม่สำเร็จ: ${errMsg(err)}`, 6000); }
  return true;
}

/** บันทึกการขาย (Direct หรือ Indirect) ผู้ซื้อเลือกคนไข้ในระบบหรือพิมพ์เองก็ได้ */
async function saleDialog({ patient = null, sensorId = '', presetCat = '' } = {}) {
  const [products, plist] = await Promise.all([loadProducts().catch((err) => { toast(errMsg(err)); return []; }), patient ? Promise.resolve([patient]) : loadPatients()]);
  const pre = presetCat ? products.find((p) => p.category === presetCat && p.active !== false) : null;
  const typed = `<optgroup label="พิมพ์ยอดเอง (ไม่มีในรายการ)">${Object.entries(SALE_CATS).map(([k, [l, kind]]) => `<option value="cat:${k}">${esc(l)} · ${KIND_TEXT[kind]}</option>`).join('')}</optgroup>`;
  const row = (sel) => `<div class="sale-row"><select name="pid">${productOptions(products, '', sel)}${typed}</select>
    <input name="qty" inputmode="numeric" value="1" aria-label="จำนวน"><input name="price" inputmode="decimal" aria-label="ราคาต่อหน่วย" placeholder="ราคา"><span class="sale-amt">0</span>
    <button type="button" class="icon-btn" data-rm aria-label="ลบรายการ">✕</button></div>`;
  const dlg = modal(patient ? `บันทึกการขาย · ${fullName(patient)}` : 'บันทึกการขาย', `
    <div class="grid2"><label class="field">วันที่${thaiDateHtml('saleDate', ymd(new Date()))}</label>
      ${patient ? '<span></span>' : `<label class="field">คนไข้ในระบบ (ไม่บังคับ)<input name="pick" list="sList" autocomplete="off" placeholder="พิมพ์ชื่อหรือ HN">
        <datalist id="sList">${plist.map((p) => `<option value="${esc(`${p.hn} · ${fullName(p)}`)}"></option>`).join('')}</datalist></label>`}</div>
    ${patient ? '' : `<div class="grid2" id="walkIn"><label class="field">หรือ ชื่อผู้ซื้อ<input name="buyerName" maxlength="80" placeholder="ผู้ซื้อทั่วไป"></label>
      <label class="field">HN (ถ้ามี)<input name="buyerHn" maxlength="20"></label></div>`}
    <div class="field">รายการ<div class="sale-head"><span>สินค้า / บริการ</span><span>จำนวน</span><span>ราคา/หน่วย</span><span>รวม</span><span></span></div>
      <div id="saleRows">${row(pre?.id)}</div>
      <button type="button" class="btn btn-sm" id="addRow" style="align-self:flex-start;margin-top:6px">+ เพิ่มรายการ</button></div>
    <div class="sale-total">ยอดรวม <b id="saleTotal">0</b> บาท</div>
    <label class="field">หมายเหตุ (ไม่บังคับ)<input name="note" maxlength="300"></label>`,
  [['ยกเลิก', 'cancel'], ['บันทึก', 'ok', 'btn-primary']], { wide: true });
  const f0 = $('#modalForm');
  syncThaiDate($('.thdate select', f0));
  const calc = () => {
    let t = 0;
    $$('.sale-row', f0).forEach((r) => { const v = (Number(r.querySelector('[name=qty]').value) || 0) * (Number(String(r.querySelector('[name=price]').value).replace(/,/g, '')) || 0); r.querySelector('.sale-amt').textContent = baht(v); t += v; });
    $('#saleTotal').textContent = baht(t);
  };
  const bindRow = (r) => {
    const sel = r.querySelector('[name=pid]'); const pr = r.querySelector('[name=price]');
    const setPrice = () => { pr.value = sel.selectedOptions[0]?.dataset.price || ''; calc(); };
    sel.addEventListener('change', setPrice); r.addEventListener('input', calc);
    r.querySelector('[data-rm]').addEventListener('click', () => { if ($$('.sale-row', f0).length > 1) { r.remove(); calc(); } });
    setPrice();
  };
  $$('.sale-row', f0).forEach(bindRow);
  $('#addRow').addEventListener('click', () => { $('#saleRows').insertAdjacentHTML('beforeend', row()); bindRow($('#saleRows').lastElementChild); });
  const { action, form } = await dlg;
  if (action !== 'ok') return false;
  const items = $$('.sale-row', form).map((r) => {
    const v = r.querySelector('[name=pid]').value;
    const base = v.startsWith('cat:') ? { category: v.slice(4) } : { productId: v };
    return { ...base, qty: Number(r.querySelector('[name=qty]').value), price: Number(String(r.querySelector('[name=price]').value).replace(/,/g, '')) };
  });
  if (items.some((i) => !(i.qty >= 1) || !(i.price >= 0) || Number.isNaN(i.price))) { toast('ตรวจจำนวนและราคาให้ถูกต้อง'); return false; }
  const dIso = form.saleDate.value;
  if (!dIso) { toast('กรุณาใส่วันที่'); return false; }
  const at = new Date(`${dIso}T12:00:00`).getTime();
  let patientId = patient?.id || '';
  if (!patientId && form.pick?.value.trim()) {
    const hn = String(form.pick.value).split(' · ')[0].trim();
    const found = plist.find((p) => String(p.hn) === hn);
    if (!found) { toast('เลือกคนไข้จากรายการ หรือเว้นว่างแล้วพิมพ์ชื่อผู้ซื้อ'); return false; }
    patientId = found.id;
  }
  try {
    const r = await call('sale', { op: 'add', at, items, patientId, sensorId, buyerName: form.buyerName?.value || '', buyerHn: form.buyerHn?.value || '', note: form.note.value });
    toast(`บันทึกการขาย ${baht(r.total)} บาทแล้ว`);
    return true;
  } catch (err) { toast(errMsg(err)); return false; }
}

async function productsDialog() {
  const list = await loadProducts(true);
  const row = (p = {}) => `<div class="prod-row" data-id="${esc(p.id || '')}"><input name="name" maxlength="80" value="${esc(p.name || '')}" placeholder="ชื่อสินค้า/บริการ">
    <select name="category">${Object.entries(SALE_CATS).map(([k, [l, kind]]) => `<option value="${k}" ${p.category === k ? 'selected' : ''}>${esc(l)} (${KIND_TEXT[kind]})</option>`).join('')}</select>
    <input name="price" inputmode="decimal" value="${p.price ?? ''}" placeholder="ราคา"><input name="unit" maxlength="20" value="${esc(p.unit || '')}" placeholder="หน่วย">
    <label class="checks" style="white-space:nowrap"><label><input type="checkbox" name="active" ${p.active === false ? '' : 'checked'}>ใช้งาน</label></label></div>`;
  const dlg = modal('ตั้งค่าสินค้าและบริการ', `
    <p class="muted small" style="margin:0">ราคาที่ตั้งไว้จะขึ้นให้อัตโนมัติตอนบันทึกการขาย แก้ได้ทุกครั้ง · หมวดเป็นตัวกำหนดว่าเป็นยอด Direct หรือ Indirect · ไม่ใช้แล้วให้เอาเครื่องหมาย "ใช้งาน" ออก (ยอดเดิมยังอยู่)</p>
    <div class="prod-head"><span>ชื่อ</span><span>หมวด</span><span>ราคา (บาท)</span><span>หน่วย</span><span></span></div>
    <div id="prodRows">${list.map(row).join('')}</div>
    <button type="button" class="btn btn-sm" id="addProd" style="align-self:flex-start">+ เพิ่มสินค้า/บริการ</button>`,
  [['ยกเลิก', 'cancel'], ['บันทึก', 'ok', 'btn-primary']], { wide: true });
  $('#addProd').addEventListener('click', () => $('#prodRows').insertAdjacentHTML('beforeend', row()));
  const { action, form } = await dlg;
  if (action !== 'ok') return false;
  const rows = $$('.prod-row', form);
  try {
    for (const r of rows) {
      const v = { id: r.dataset.id || '', name: r.querySelector('[name=name]').value.trim(), category: r.querySelector('[name=category]').value,
        price: Number(String(r.querySelector('[name=price]').value || '0').replace(/,/g, '')), unit: r.querySelector('[name=unit]').value.trim(), active: r.querySelector('[name=active]').checked };
      if (!v.id && !v.name) continue;
      const old = list.find((p) => p.id === v.id);
      if (old && old.name === v.name && old.category === v.category && Number(old.price) === v.price && (old.unit || '') === v.unit && (old.active !== false) === v.active) continue;
      await call('products', { op: 'upsert', ...v });
    }
    delete MEMO.products; toast('บันทึกสินค้าแล้ว'); return true;
  } catch (err) { toast(errMsg(err)); return false; }
}

let SALES_MONTH = null;
async function viewSales() {
  const now = new Date();
  if (!SALES_MONTH) SALES_MONTH = { y: now.getFullYear(), m: now.getMonth() };
  const { y, m } = SALES_MONTH;
  shell('sales', `
    <div class="page-head"><div><h1>ยอดขาย</h1><span class="sub">Direct = ขายสินค้า (เซนเซอร์ CGM เครื่องวัด เข็ม Strip) · Indirect = ค่าบริการตามนัด</span></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">${S.role === 'admin' ? '<button class="btn" id="prodSet">ตั้งค่าสินค้า</button>' : ''}<button class="btn" id="csv">ส่งออก CSV</button><button class="btn btn-primary" id="newSale">+ บันทึกการขาย</button></div></div>
    <div class="month-nav"><button class="btn btn-sm" id="mPrev" aria-label="เดือนก่อน">‹</button><b>${monthLabel(y, m)}</b><button class="btn btn-sm" id="mNext" aria-label="เดือนถัดไป" ${y === now.getFullYear() && m === now.getMonth() ? 'disabled' : ''}>›</button></div>
    <section class="tiles"><div class="tile t-blue"><span class="label">ยอด Direct</span><span class="num" id="sD">–</span></div>
      <div class="tile t-green"><span class="label">ยอด Indirect</span><span class="num" id="sI">–</span></div>
      <div class="tile t-orange"><span class="label">รวมทั้งเดือน</span><span class="num" id="sT">–</span></div>
      <div class="tile t-blue"><span class="label">จำนวนรายการ</span><span class="num" id="sN">–</span></div></section>
    <div class="sales-grid">
      <section class="panel"><div class="panel-head"><h2>แยกตามหมวด</h2><span class="muted small">${monthLabel(y, m)}</span></div><div class="table-wrap" id="byCat"><div class="empty">กำลังโหลด…</div></div></section>
      <section class="panel"><div class="panel-head"><h2>สรุปรายเดือน</h2><span class="muted small">6 เดือนล่าสุด · คลิกเพื่อดูเดือนนั้น</span></div><div class="table-wrap" id="byMonth"></div></section>
    </div>
    <section class="panel"><div class="panel-head"><h2>รายการขาย</h2><span class="muted small" id="lCount"></span></div><div class="table-wrap" id="saleList"></div></section>`);
  $('#mPrev').addEventListener('click', () => { SALES_MONTH = m === 0 ? { y: y - 1, m: 11 } : { y, m: m - 1 }; viewSales(); });
  $('#mNext').addEventListener('click', () => { SALES_MONTH = m === 11 ? { y: y + 1, m: 0 } : { y, m: m + 1 }; viewSales(); });
  $('#newSale').addEventListener('click', async () => { if (await saleDialog()) viewSales(); });
  $('#prodSet')?.addEventListener('click', async () => { if (await productsDialog()) viewSales(); });
  const from6 = new Date(y, m - 5, 1).getTime(); const monthStart = new Date(y, m, 1).getTime(); const monthEnd = new Date(y, m + 1, 1).getTime();
  let sales = [];
  try {
    const snap = await getDocs(query(collection(db, 'sales'), where('at', '>=', Timestamp.fromMillis(from6)), where('at', '<', Timestamp.fromMillis(monthEnd))));
    sales = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => toDate(b.at) - toDate(a.at));
  } catch (err) { console.error(err); $('#byCat').innerHTML = loadFail(err); return; }
  const live = sales.filter((x) => !x.voided);
  const inMonth = live.filter((x) => { const t = toDate(x.at).getTime(); return t >= monthStart && t < monthEnd; });
  const sumKind = (arr, k) => arr.reduce((t, x) => t + (x.items || []).filter((i) => i.kind === k).reduce((a, i) => a + i.amount, 0), 0);
  const D = sumKind(inMonth, 'direct'), I = sumKind(inMonth, 'indirect');
  $('#sD').innerHTML = `${baht(D)} <small>บาท</small>`; $('#sI').innerHTML = `${baht(I)} <small>บาท</small>`; $('#sT').innerHTML = `${baht(D + I)} <small>บาท</small>`; $('#sN').textContent = inMonth.length;
  // แยกตามหมวด
  const cats = new Map();
  inMonth.forEach((x) => (x.items || []).forEach((i) => { const c = cats.get(i.category) || { qty: 0, amt: 0 }; c.qty += i.qty; c.amt += i.amount; cats.set(i.category, c); }));
  const catRows = Object.entries(SALE_CATS).filter(([k]) => cats.has(k));
  $('#byCat').innerHTML = catRows.length ? `<table><thead><tr><th>หมวด</th><th>ประเภท</th><th style="text-align:right">จำนวน</th><th style="text-align:right">ยอด (บาท)</th></tr></thead><tbody>
    ${catRows.map(([k, [l, kind]]) => `<tr><td>${esc(l)}</td><td><span class="tag ${kind === 'direct' ? 'blue' : 'normal'}">${KIND_TEXT[kind]}</span></td><td style="text-align:right">${cats.get(k).qty}</td><td style="text-align:right;font-weight:600">${baht(cats.get(k).amt)}</td></tr>`).join('')}
    <tr class="sum-row"><td colspan="3">รวม</td><td style="text-align:right">${baht(D + I)}</td></tr></tbody></table>` : '<div class="empty">ยังไม่มียอดในเดือนนี้</div>';
  // 6 เดือน
  const months = Array.from({ length: 6 }, (_, i) => { const d = new Date(y, m - 5 + i, 1); return { y: d.getFullYear(), m: d.getMonth(), s: d.getTime(), e: new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime() }; }).reverse();
  $('#byMonth').innerHTML = `<table><thead><tr><th>เดือน</th><th style="text-align:right">Direct</th><th style="text-align:right">Indirect</th><th style="text-align:right">รวม</th></tr></thead><tbody>
    ${months.map((mm) => { const arr = live.filter((x) => { const t = toDate(x.at).getTime(); return t >= mm.s && t < mm.e; }); const d = sumKind(arr, 'direct'), i = sumKind(arr, 'indirect');
      return `<tr class="click${mm.y === y && mm.m === m ? ' sel' : ''}" data-ym="${mm.y}-${mm.m}"><td>${monthLabel(mm.y, mm.m)}</td><td style="text-align:right">${baht(d)}</td><td style="text-align:right">${baht(i)}</td><td style="text-align:right;font-weight:600">${baht(d + i)}</td></tr>`; }).join('')}</tbody></table>`;
  $$('#byMonth [data-ym]').forEach((tr) => tr.addEventListener('click', () => { const [yy, mm] = tr.dataset.ym.split('-').map(Number); SALES_MONTH = { y: yy, m: mm }; viewSales(); }));
  // รายการ
  const all = sales.filter((x) => { const t = toDate(x.at).getTime(); return t >= monthStart && t < monthEnd; });
  $('#lCount').textContent = `${inMonth.length} รายการ${all.length > inMonth.length ? ` · ยกเลิก ${all.length - inMonth.length}` : ''}`;
  $('#saleList').innerHTML = all.length ? `<table><thead><tr><th>วันที่</th><th>ผู้ซื้อ</th><th>รายการ</th><th>ประเภท</th><th style="text-align:right">ยอด (บาท)</th><th>บันทึกโดย</th><th class="no-print"></th></tr></thead><tbody>
    ${all.map((x) => `<tr class="${x.voided ? 'voided' : ''}"><td style="white-space:nowrap">${esc(fmtDate(toDate(x.at)))}</td>
      <td>${x.patientId ? `<a href="#/patient/${esc(x.patientId)}">${esc(x.buyerName || '')}</a>` : esc(x.buyerName || 'ผู้ซื้อทั่วไป')}${x.buyerHn ? `<div class="muted small">HN ${esc(x.buyerHn)}</div>` : ''}</td>
      <td>${(x.items || []).map((i) => `<div>${esc(i.name)} × ${i.qty}</div>`).join('')}${x.apptId ? '<div class="muted small">ค่าบริการตามนัด</div>' : ''}${x.note ? `<div class="muted small">${esc(x.note)}</div>` : ''}${x.voided ? `<div class="small" style="color:#B3302D">ยกเลิก: ${esc(x.voidReason || '')} (${esc(x.voidedBy || '')})</div>` : ''}</td>
      <td><span class="tag ${x.kind === 'indirect' ? 'normal' : 'blue'}">${KIND_TEXT[x.kind] || ''}</span></td><td style="text-align:right;font-weight:600">${baht(x.total)}</td>
      <td class="muted small">${esc(x.byName || '')}</td><td class="no-print" style="text-align:right">${!x.voided && (x.byUid === S.user.uid || S.role === 'admin') ? `<button class="btn btn-sm btn-link" data-void="${esc(x.id)}">ยกเลิก</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">ยังไม่มีรายการในเดือนนี้</div>';
  $$('[data-void]').forEach((b) => b.addEventListener('click', async () => {
    const { action, form } = await modal('ยกเลิกรายการขาย', '<p class="muted small" style="margin:0">รายการจะยังอยู่ในระบบแต่ไม่นับยอด และบันทึกว่าใครยกเลิก</p><label class="field">เหตุผล<input name="r" required maxlength="200" placeholder="เช่น บันทึกซ้ำ / ใส่ราคาผิด"></label>', [['ไม่ยกเลิก', 'cancel'], ['ยกเลิกรายการ', 'ok', 'btn-danger']]);
    if (action !== 'ok') return;
    try { await call('sale', { op: 'void', id: b.dataset.void, reason: form.r.value }); toast('ยกเลิกรายการแล้ว'); viewSales(); } catch (err) { toast(errMsg(err)); }
  }));
  $('#csv').addEventListener('click', () => {
    const rows = [['วันที่', 'HN', 'ผู้ซื้อ', 'รายการ', 'หมวด', 'ประเภทยอด', 'จำนวน', 'ราคา/หน่วย', 'ยอด', 'บันทึกโดย', 'สถานะ', 'หมายเหตุ']];
    all.slice().reverse().forEach((x) => (x.items || []).forEach((i) => rows.push([toDate(x.at).toLocaleDateString('th-TH'), x.buyerHn || '', x.buyerName || '', i.name, SALE_CATS[i.category]?.[0] || '', KIND_TEXT[i.kind] || '', i.qty, i.price, i.amount, x.byName || '', x.voided ? `ยกเลิก: ${x.voidReason || ''}` : '', x.note || ''])));
    const csv = '\ufeff' + rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `ยอดขาย-${y + 543}-${String(m + 1).padStart(2, '0')}.csv`; a.click(); URL.revokeObjectURL(a.href);
  });
}

// ============================================================
// CGM: ภาพรวมคนไข้ CGM (ข้อมูลค่าอยู่ในระบบ LinX แยก) — ครบรอบเมื่อไร ต้องส่งผลวันไหน ยอดขายเซนเซอร์
// ============================================================
let CGM_FILTER = 'all';
async function viewCgm() {
  shell('cgm', `
    <div class="page-head"><div><h1>CGM</h1><span class="sub">ภาพรวมคนไข้ CGM · ข้อมูลค่าน้ำตาลอยู่ในระบบ LinX</span></div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span class="muted small" id="rdInfo"></span>${S.role === 'admin' ? '<button class="btn btn-sm" id="rdSet">ตั้งวันส่งผล</button>' : ''}<button class="btn btn-primary" id="addCgm">+ เพิ่มคนไข้ CGM</button></div></div>
    <section class="tiles" id="cgmKpi"><div class="tile t-blue"><span class="label">คนไข้ CGM</span><span class="num" id="c1">–</span></div>
      <div class="tile t-green"><span class="label">กำลังติดเซนเซอร์</span><span class="num" id="c2">–</span></div>
      <div class="tile t-orange"><span class="label">ครบรอบภายใน 3 วัน</span><span class="num" id="c3">–</span></div>
      <div class="tile t-red"><span class="label">ต้องส่งผล (ค้าง)</span><span class="num" id="c4">–</span></div>
      <div class="tile t-blue"><span class="label">ติดเซนเซอร์เดือนนี้</span><span class="num" id="c5">–</span></div>
      <div class="tile t-green"><span class="label">ยอดขาย CGM เดือนนี้</span><span class="num" id="c6">–</span></div></section>
    <div class="fchips" id="cgmF"></div>
    <section class="panel"><div class="table-wrap" id="cgmTable"><div class="empty">กำลังโหลด…</div></div></section>`);
  $('#addCgm').addEventListener('click', () => createPatientDialog(['cgm']));
  let reportDays = 3;
  const [pats, sensSnap, salesSnap, cfg] = await Promise.all([
    loadPatients(), getDocs(collection(db, 'cgmSensors')),
    getDocs(query(collection(db, 'sales'), where('at', '>=', Timestamp.fromMillis(new Date(new Date().getFullYear() - 1, 0, 1).getTime())))).catch(() => ({ docs: [] })),
    call('cgmSettings', {}).catch(() => ({ reportDays: 3 })),
  ]);
  reportDays = cfg.reportDays;
  $('#rdInfo').textContent = `ส่งสรุปผลภายใน ${reportDays} วันหลังเซนเซอร์หมด`;
  $('#rdSet')?.addEventListener('click', async () => {
    const { action, form } = await modal('ตั้งวันส่งสรุปผล CGM', `<label class="field">ส่งสรุปผลให้คนไข้ภายในกี่วัน หลังเซนเซอร์หมดอายุ<input name="n" inputmode="numeric" value="${reportDays}"></label>`, [['ยกเลิก', 'cancel'], ['บันทึก', 'ok', 'btn-primary']]);
    if (action !== 'ok') return;
    try { await call('cgmSettings', { op: 'set', reportDays: Number(form.n.value) }); toast('บันทึกแล้ว'); viewCgm(); } catch (err) { toast(errMsg(err)); }
  });
  const sensors = sensSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const sales = salesSnap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((x) => !x.voided);
  const cgmPats = pats.filter((p) => (p.programs || []).includes('cgm'));
  const today = ymd(new Date());
  const daysTo = (iso) => Math.round((new Date(`${iso}T00:00:00`) - new Date(`${today}T00:00:00`)) / 86400000);
  const cgmAmt = (arr) => arr.reduce((t, x) => t + (x.items || []).filter((i) => i.category === 'cgm_sensor').reduce((a, i) => a + i.amount, 0), 0);
  const rows = cgmPats.map((p) => {
    const ss = sensors.filter((x) => x.patientId === p.id).sort((a, b) => (b.roundNo || 0) - (a.roundNo || 0));
    const cur = ss[0];
    const due = cur ? addDays(cur.endedAt || cur.expiresAt, reportDays) : '';
    const pending = ss.filter((x) => !x.reportSentAt && x.expiresAt && x.expiresAt <= today).length;
    return { p, cur, rounds: ss.length, due, pending, active: cur && cur.status === 'active', left: cur ? daysTo(cur.expiresAt) : null, amt: cgmAmt(sales.filter((x) => x.patientId === p.id)) };
  }).sort((a, b) => (a.cur ? (a.active ? a.left : 1000 + (a.due < today ? -500 : 0)) : 9999) - (b.cur ? (b.active ? b.left : 1000 + (b.due < today ? -500 : 0)) : 9999));
  const mStart = ymd(new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const monthSales = sales.filter((x) => toDate(x.at) >= new Date(`${mStart}T00:00:00`));
  $('#c1').textContent = cgmPats.length; $('#c2').textContent = rows.filter((r) => r.active).length;
  $('#c3').textContent = rows.filter((r) => r.active && r.left <= 3).length; $('#c4').textContent = rows.filter((r) => r.pending).length;
  $('#c5').textContent = sensors.filter((x) => (x.appliedAt || '') >= mStart).length; $('#c6').innerHTML = `${baht(cgmAmt(monthSales))} <small>บาท</small>`;
  const F = [['all', 'ทั้งหมด', () => true], ['active', 'กำลังติด', (r) => r.active], ['soon', 'ครบภายใน 3 วัน', (r) => r.active && r.left <= 3], ['report', 'ต้องส่งผล', (r) => r.pending > 0], ['none', 'ยังไม่มีเซนเซอร์', (r) => !r.cur]];
  const draw = () => {
    $('#cgmF').innerHTML = F.map(([k, l, fn]) => `<button type="button" data-f="${k}" aria-pressed="${k === CGM_FILTER}" class="${k === 'report' && rows.some(fn) ? 'warn' : ''}">${l} <b>${rows.filter(fn).length}</b></button>`).join('');
    $$('#cgmF [data-f]').forEach((b) => b.addEventListener('click', () => { CGM_FILTER = b.dataset.f; draw(); }));
    const list = rows.filter(F.find((f) => f[0] === CGM_FILTER)[2]);
    $('#cgmTable').innerHTML = list.length ? `<table><thead><tr><th>คนไข้</th><th>รอบ</th><th>วันที่ติด</th><th>ครบรอบ (หมดอายุ)</th><th>ส่งสรุปผลภายใน</th><th>ส่งผล</th><th style="text-align:right">ยอดขาย CGM</th><th class="no-print"></th></tr></thead><tbody>
      ${list.map((r) => {
        const c = r.cur;
        const leftTxt = !c ? '' : r.active ? (r.left < 0 ? `<span class="tag critical">เลยมา ${-r.left} วัน</span>` : r.left === 0 ? '<span class="tag warning">วันนี้</span>' : `<span class="tag ${r.left <= 3 ? 'warning' : 'info'}">อีก ${r.left} วัน</span>`) : `<span class="tag info">${esc(CGM_STATUS[c.status] || 'สิ้นสุด')}</span>`;
        const dueTxt = !c ? '–' : c.reportSentAt ? '–' : `${esc(thaiDate(r.due))}${r.due < today ? ' <span class="tag critical">เลยกำหนด</span>' : r.due === today ? ' <span class="tag warning">วันนี้</span>' : ''}`;
        return `<tr><td><a href="#/patient/${esc(r.p.id)}" style="font-weight:600">${esc(fullName(r.p))}</a><div class="muted small">HN ${esc(r.p.hn)}</div></td>
          <td>${c ? `รอบที่ ${c.roundNo}` : '–'}${r.rounds > 1 ? `<div class="muted small">ทั้งหมด ${r.rounds} รอบ</div>` : ''}</td>
          <td>${c ? esc(thaiDate(c.appliedAt)) : '<span class="muted">ยังไม่ติด</span>'}</td>
          <td>${c ? `${esc(thaiDate(c.expiresAt))} ${leftTxt}` : '–'}</td><td>${dueTxt}</td>
          <td>${!c ? '–' : c.reportSentAt ? `<span class="tag normal">ส่งแล้ว ${esc(thaiDate(c.reportSentAt))}</span>` : c.expiresAt <= today || c.status !== 'active' ? `<button class="btn btn-sm btn-primary" data-sent="${esc(c.id)}">ส่งผลแล้ว</button>` : '<span class="muted small">รอเซนเซอร์หมด</span>'}${r.pending > 1 ? `<div class="small" style="color:#B3302D">ค้างส่ง ${r.pending} รอบ</div>` : ''}</td>
          <td style="text-align:right">${r.amt ? `${baht(r.amt)}` : '<span class="muted">–</span>'}</td>
          <td class="no-print" style="text-align:right"><button class="btn btn-sm" data-sell="${esc(r.p.id)}">+ ขายเซนเซอร์</button></td></tr>`;
      }).join('')}</tbody></table>` : (rows.length ? '<div class="empty">ไม่มีคนไข้ในกลุ่มนี้</div>'
      : '<div class="empty">ยังไม่มีคนไข้ CGM · กด <b>+ เพิ่มคนไข้ CGM</b> เพื่อลงทะเบียนคนไข้ใหม่ หรือถ้ามีคนไข้อยู่แล้ว เปิดหน้าคนไข้ → <b>แก้ไขข้อมูล</b> → ติ๊ก <b>CGM (โปรแกรมแยก)</b></div>');
    $$('[data-sent]').forEach((b) => b.addEventListener('click', async () => {
      try { await updateDoc(doc(db, 'cgmSensors', b.dataset.sent), { reportSentAt: today }); toast('บันทึกว่าส่งผลแล้ว'); viewCgm(); } catch (err) { toast(errMsg(err)); }
    }));
    $$('[data-sell]').forEach((b) => b.addEventListener('click', async () => {
      const r = rows.find((x) => x.p.id === b.dataset.sell);
      if (await saleDialog({ patient: r.p, sensorId: r.cur?.id || '', presetCat: 'cgm_sensor' })) viewCgm();
    }));
  };
  draw();
}

// ---------- ดาว (รายการโปรด) ของเจ้าหน้าที่แต่ละคน ----------
const favSet = () => new Set(S.staff?.favorites || []);
const starBtn = (pid) => { const on = favSet().has(pid); return `<button type="button" class="star${on ? ' on' : ''}" data-star="${esc(pid)}" aria-pressed="${on}" title="${on ? 'เอาออกจากรายการโปรด' : 'ติดดาว (รายการโปรด)'}" aria-label="ติดดาว">${on ? '★' : '☆'}</button>`; };
async function toggleFav(pid, onChange) {
  const on = !favSet().has(pid);
  const before = S.staff.favorites || [];
  S.staff.favorites = on ? [pid, ...before.filter((x) => x !== pid)] : before.filter((x) => x !== pid);
  const save = () => { try { sessionStorage.setItem(`tm-staff-${S.user.uid}`, JSON.stringify(S.staff)); } catch { /* ignore */ } };
  save(); onChange?.();
  try { const r = await call('toggleFavorite', { patientId: pid, on }); S.staff.favorites = r.favorites; save(); }
  catch (err) { S.staff.favorites = before; save(); onChange?.(); toast(errMsg(err)); }
}
// คลิกดาวที่ใดก็ได้: สลับสถานะ ไม่เปิดหน้าคนไข้
document.addEventListener('click', (e) => {
  const b = e.target.closest?.('[data-star]');
  if (!b) return;
  e.preventDefault(); e.stopPropagation();
  toggleFav(b.dataset.star, () => {
    document.querySelectorAll(`[data-star="${CSS.escape(b.dataset.star)}"]`).forEach((x) => { x.outerHTML = starBtn(b.dataset.star); });
    document.dispatchEvent(new CustomEvent('tm-fav'));
  });
}, true);

async function loadDoctors() {
  if (!isNurse()) return;
  S.doctors = await memo('doctors', 300000, async () => {
    const ds = await getDocs(query(collection(db, 'staff'), where('role', '==', 'doctor'), where('active', '==', true)));
    return ds.docs.map((d) => ({ uid: d.id, ...d.data() }));
  });
}

function loadPatients() {
  return memo(`patients-${S.user.uid}`, 60000, async () => {
    const q = isNurse()
      ? query(collection(db, 'patients'))
      : query(collection(db, 'patients'), where('careTeam', 'array-contains', S.user.uid));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => fullName(a).localeCompare(fullName(b), 'th'));
  });
}

// ============================================================
// เสียงเตือนค่าผิดปกติ (ทำงานทุกหน้าในหลังบ้าน)
// ============================================================

function audioCtx() {
  if (!ALERT.ctx) { try { ALERT.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return null; } }
  return ALERT.ctx;
}
// เบราว์เซอร์เล่นเสียงได้หลังผู้ใช้คลิกหน้าเว็บอย่างน้อย 1 ครั้ง
['pointerdown', 'keydown'].forEach((ev) => window.addEventListener(ev, () => {
  const c = audioCtx(); if (c && c.state === 'suspended') c.resume().then(drawAlertBar).catch(() => {});
}, { capture: true }));

function tone(c, freq, at, dur, vol) {
  const o = c.createOscillator(); const g = c.createGain();
  o.type = 'sine'; o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(vol, at + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  o.connect(g); g.connect(c.destination); o.start(at); o.stop(at + dur + 0.05);
}
// คลื่นเหลี่ยมแบบนุ่ม (ฮาร์มอนิกคี่ 3 ตัว) — เสียงบี๊บแหลมชัด เหมือนตัวอย่างแบบ 3
function beepWave(c) {
  if (!ALERT.wave) ALERT.wave = c.createPeriodicWave(new Float32Array(6), new Float32Array([0, 1, 0, 1 / 3, 0, 1 / 5]));
  return ALERT.wave;
}
function alertOut(c) {
  if (!ALERT.out) { const comp = c.createDynamicsCompressor(); comp.threshold.value = -12; comp.ratio.value = 6; comp.connect(c.destination); ALERT.out = comp; }
  return ALERT.out;
}
function sqBeep(c, freq, at, dur, vol) {
  const o = c.createOscillator(); const g = c.createGain();
  o.setPeriodicWave(beepWave(c)); o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, at); g.gain.linearRampToValueAtTime(vol, at + 0.004);
  g.gain.setValueAtTime(vol, at + dur - 0.02); g.gain.linearRampToValueAtTime(0.0001, at + dur);
  o.connect(g); g.connect(alertOut(c)); o.start(at); o.stop(at + dur + 0.02);
}
// กริ่งติ๊ง-ต่อง (เสียงระฆังหลายชั้น ค่อยๆ จางลง) — แบบ 5
function bell(c, freq, at, vol) {
  [[1, 1], [2, 0.45], [3, 0.25], [4.2, 0.12]].forEach(([m, a]) => {
    const o = c.createOscillator(); const g = c.createGain();
    o.type = 'sine'; o.frequency.value = freq * m;
    g.gain.setValueAtTime(0.0001, at); g.gain.linearRampToValueAtTime(vol * a, at + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 1.1 / (1 + m * 0.6));
    o.connect(g); g.connect(alertOut(c)); o.start(at); o.stop(at + 1.2);
  });
}
/** critical = บี๊บรัวๆ สลับสูงต่ำ ~4 วินาที (แบบ 3) · reg = กริ่งติ๊งต่อง 3 รอบ (แบบ 5) · warning = กริ๊งสั้น 2 จังหวะ */
function playAlert(level = 'warning') {
  if (!ALERT.on) return;
  const c = audioCtx();
  if (!c || c.state !== 'running') return;
  const t = c.currentTime + 0.05;
  if (level === 'critical') {
    for (let i = 0; i < 40; i++) sqBeep(c, i % 2 ? 2400 : 1700, t + i * 0.11, 0.08, 0.5);
  } else if (level === 'reg') {
    for (let r = 0; r < 3; r++) { bell(c, 1318, t + r * 1.5, 0.6); bell(c, 1046, t + r * 1.5 + 0.38, 0.6); }
  } else {
    tone(c, 784, t, 0.35, 0.22); tone(c, 1047, t + 0.28, 0.5, 0.22);
  }
}
function beep() { playAlert('critical'); }

function flashTitle(n) {
  clearInterval(ALERT.flash);
  const base = document.title.replace(/^\(\d+\) [^·]*· /, '');
  let on = false;
  ALERT.flash = setInterval(() => { on = !on; document.title = on ? `(${n}) ค่าผิดปกติใหม่ · ${base}` : base; }, 1000);
  const stop = () => { clearInterval(ALERT.flash); document.title = base; window.removeEventListener('focus', stop); };
  window.addEventListener('focus', stop);
  setTimeout(stop, 60000);
}

function drawAlertBar() {
  const bar = document.getElementById('alertBar');
  if (!bar) return;
  const c = ALERT.ctx;
  const locked = ALERT.on && (!c || c.state !== 'running');
  const a = ALERT.last;
  bar.hidden = !a && !locked;
  bar.className = `alert-bar ${a ? a.level : 'info'}`;
  if (a && a.kind === 'reg') {
    bar.className = 'alert-bar reg';
    bar.innerHTML = `<span class="ab-ic">+</span><span class="grow"><b>คำขอลงทะเบียนใหม่${a.count > 1 ? ` ${a.count} รายการ` : ''}</b> · ${esc(a.name)} · รออนุมัติ</span>
       <a class="btn btn-sm" href="#/registrations">ดูคำขอ</a><button class="btn btn-sm" id="abClose" aria-label="ปิดแถบแจ้งเตือน">ปิด</button>`;
    document.getElementById('abClose')?.addEventListener('click', () => { ALERT.last = null; drawAlertBar(); });
    const t0 = document.getElementById('soundToggle');
    if (t0) { t0.textContent = ALERT.on ? 'เสียงเตือน: เปิด' : 'เสียงเตือน: ปิด'; t0.setAttribute('aria-pressed', String(ALERT.on)); }
    return;
  }
  bar.innerHTML = a
    ? `<span class="ab-ic">!</span><span class="grow"><b>${a.level === 'critical' ? 'ค่าวิกฤตใหม่' : 'ค่าผิดปกติใหม่'}${a.count > 1 ? ` ${a.count} รายการ` : ''}</b> · ${esc(a.name)} · ${a.text}</span>
       <a class="btn btn-sm" href="#/patient/${esc(a.pid)}">ดูคนไข้</a><button class="btn btn-sm" id="abClose" aria-label="ปิดแถบแจ้งเตือน">ปิด</button>`
    : `<span class="grow">คลิกที่ใดก็ได้บนหน้านี้ 1 ครั้ง เพื่อเปิดเสียงเตือนค่าผิดปกติ</span>`;
  document.getElementById('abClose')?.addEventListener('click', () => { ALERT.last = null; drawAlertBar(); });
  const t = document.getElementById('soundToggle');
  if (t) { t.textContent = ALERT.on ? 'เสียงเตือน: เปิด' : 'เสียงเตือน: ปิด'; t.setAttribute('aria-pressed', String(ALERT.on)); }
}

async function patientName(pid) {
  if (ALERT.names.has(pid)) return ALERT.names.get(pid);
  let n = 'คนไข้';
  try { const d = await getDoc(doc(db, 'patients', pid)); if (d.exists()) n = `${fullName(d.data())} (HN ${d.data().hn || '–'})`; } catch { /* ignore */ }
  ALERT.names.set(pid, n);
  return n;
}

function startAlertWatch() {
  stopAlertWatch();
  ALERT.seen = null;
  ALERT.unsub = onSnapshot(
    query(collection(db, 'vitals'), where('takenAt', '>=', Timestamp.fromDate(startOfDay())), orderBy('takenAt', 'desc'), limit(100)),
    async (snap) => {
      const abn = snap.docs.filter((d) => ['warning', 'critical'].includes(d.data().level));
      const first = ALERT.seen === null;
      const fresh = first ? [] : abn.filter((d) => !ALERT.seen.has(d.id));
      ALERT.seen = new Set(abn.map((d) => d.id));
      if (!fresh.length) return;
      const top = fresh.find((d) => d.data().level === 'critical') || fresh[0];
      const v = top.data();
      ALERT.last = { level: v.level, pid: v.patientId, name: await patientName(v.patientId), text: vitalText(v), count: fresh.length };
      playAlert(v.level);
      flashTitle(fresh.length);
      drawAlertBar();
    },
    (err) => console.error(err),
  );
}
function stopAlertWatch() {
  if (ALERT.unsub) ALERT.unsub(); ALERT.unsub = null;
  if (ALERT.unsubReg) ALERT.unsubReg(); ALERT.unsubReg = null;
  ALERT.last = null;
}
// คำขอลงทะเบียนใหม่ (เฉพาะพยาบาล/ผู้ดูแลระบบ)
function startRegWatch() {
  if (!isNurse()) return;
  let seen = null;
  ALERT.unsubReg = onSnapshot(query(collection(db, 'registrations'), where('status', '==', 'pending')), (snap) => {
    setRegBadge(snap.size);
    const ids = snap.docs.map((d) => d.id);
    if (!snap.size && ALERT.last?.kind === 'reg') { ALERT.last = null; drawAlertBar(); }
    const fresh = seen === null ? [] : snap.docs.filter((d) => !seen.has(d.id));
    seen = new Set(ids);
    if (!fresh.length) return;
    const r = fresh[0].data();
    if (!ALERT.last || ALERT.last.kind === 'reg') {
      ALERT.last = { kind: 'reg', name: `${r.firstName || ''} ${r.lastName || ''}`.trim() || r.displayName || 'คนไข้ใหม่', count: fresh.length };
    }
    playAlert('reg');
    flashTitle(fresh.length);
    drawAlertBar();
  }, (err) => console.error(err));
}

// ============================================================
// บันทึกวันนี้: ใครบันทึกอะไร เมื่อไร (เปิดจากช่อง "บันทึกวันนี้" / "เฝ้าระวังวันนี้" ในภาพรวม)
// ============================================================
async function viewToday(level) {
  const today = startOfDay();
  const LV = [['all', 'ทั้งหมด'], ['abn', 'ผิดปกติ'], ['warning', 'เฝ้าระวัง'], ['critical', 'วิกฤต'], ['normal', 'ปกติ']];
  let f = LV.some((x) => x[0] === level) ? level : 'all';
  shell('dashboard', `
    <div class="page-head"><div><h1>บันทึกวันนี้</h1><span class="sub">${esc(today.toLocaleDateString('th-TH', { dateStyle: 'full' }))} · <span id="tdSum">กำลังโหลด…</span></span></div>
      <a class="btn" href="#/dashboard">‹ กลับภาพรวม</a></div>
    <div class="fchips" id="tdF" role="group" aria-label="กรองตามระดับ"></div>
    <section class="panel"><div class="table-wrap"><table><thead><tr><th>เวลา</th><th>คนไข้</th><th>รายการ</th><th>ค่าที่บันทึก</th><th>ระดับ</th><th>บันทึกโดย</th></tr></thead>
      <tbody id="tdBody"><tr><td colspan="6" class="empty">กำลังโหลด…</td></tr></tbody></table></div></section>`);
  let rows; let byId;
  try {
    const [pats, snap] = await Promise.all([loadPatients(), getDocs(query(collection(db, 'vitals'), where('takenAt', '>=', Timestamp.fromDate(today)), orderBy('takenAt', 'desc'), limit(1000)))]);
    byId = new Map(pats.map((p) => [p.id, p]));
    rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (err) { console.error(err); if ($('#tdBody')) $('#tdBody').innerHTML = `<tr><td colspan="6">${loadFail(err)}</td></tr>`; return; }
  if (!$('#tdBody')) return;
  const match = (v, k) => k === 'all' || (k === 'abn' ? v.level === 'warning' || v.level === 'critical' : (v.level || 'normal') === k);
  const draw = () => {
    $('#tdF').innerHTML = LV.map(([k, l]) => `<button class="fchip" data-k="${k}" aria-pressed="${f === k}">${l} <b>${rows.filter((v) => match(v, k)).length}</b></button>`).join('');
    $$('#tdF [data-k]').forEach((b) => b.addEventListener('click', () => { f = b.dataset.k; history.replaceState(null, '', f === 'all' ? '#/today' : `#/today/${f}`); draw(); }));
    const list = rows.filter((v) => match(v, f));
    $('#tdSum').textContent = `${rows.length} ครั้ง จาก ${new Set(rows.map((v) => v.patientId)).size} คน`;
    $('#tdBody').innerHTML = list.map((v) => {
      const p = byId.get(v.patientId);
      return `<tr><td class="muted">${fmtTime(toDate(v.takenAt))}</td>
        <td>${p ? `<a href="#/patient/${p.id}" style="text-decoration:none;color:inherit"><div style="font-weight:600">${esc(fullName(p))}</div><div class="muted small">HN ${esc(p.hn || '')}</div></a>` : '<span class="muted">–</span>'}</td>
        <td>${esc(METRIC_TEXT[v.type] || v.type)}</td><td>${vitalText(v)}${v.level !== 'normal' && v.reasons?.length ? `<div class="small muted">${esc(v.reasons.join(' · '))}</div>` : ''}</td>
        <td><span class="tag ${v.level || 'normal'}">${LEVEL_TEXT[v.level || 'normal']}</span></td><td class="muted small">${esc(SOURCE_TEXT[v.source] || '')}</td></tr>`;
    }).join('') || '<tr><td colspan="6" class="empty">ไม่มีรายการ</td></tr>';
  };
  draw();
}

// ============================================================
// ภาพรวม (พยาบาล / Admin)
// ============================================================
async function viewDashboard() {
  const today = startOfDay();
  shell('dashboard', `
    <div class="page-head"><div><h1>ภาพรวมวันนี้</h1><span class="sub">${esc(today.toLocaleDateString('th-TH', { dateStyle: 'full' }))}</span></div></div>
    <section class="tiles" id="kpi">
      <a class="tile t-blue tile-link" href="#/patients" data-pf="active" title="ดูรายชื่อคนไข้ที่ใช้งาน"><span class="label">คนไข้ที่ติดตาม</span><span class="num" id="k1">–</span></a>
      <a class="tile t-green tile-link" href="#/today" title="ดูว่าวันนี้ใครบันทึกบ้าง"><span class="label">บันทึกวันนี้</span><span class="num" id="k2">–</span></a>
      <a class="tile t-red tile-link" href="#critPanel" data-scroll="critPanel" title="ดูรายการรอรับทราบ"><span class="label">รอรับทราบ</span><span class="num" id="k3">–</span></a>
      <a class="tile t-orange tile-link" href="#/today/warning" title="ดูค่าเฝ้าระวังวันนี้"><span class="label">เฝ้าระวังวันนี้</span><span class="num" id="k4">–</span></a>
      <a class="tile t-slate tile-link" href="#/patients" data-pf="stale" title="ดูคนไข้ที่ไม่ได้บันทึกเกิน 3 วัน"><span class="label">ขาดบันทึก &gt; 3 วัน</span><span class="num" id="k5">–</span></a>
      <a class="tile t-blue tile-link" href="#/registrations" title="ดูคำขอลงทะเบียน"><span class="label">คำขอลงทะเบียน</span><span class="num" id="k6">–</span></a>
    </section>
    <section class="panel"><div class="panel-head"><h2>นัดวันนี้</h2><span class="muted small" id="apToday"></span><a href="#/appointments" class="small">ดูนัดทั้งหมด</a></div>
      <div class="table-wrap"><table><thead><tr><th>เวลา</th><th>คนไข้</th><th>ประเภท</th><th>แพทย์</th><th>สถานะ</th><th></th></tr></thead><tbody id="apDash"><tr><td colspan="6" class="empty">กำลังโหลด…</td></tr></tbody></table></div></section>
    <section class="panel" id="sensorDue" hidden><div class="panel-head"><h2>เซนเซอร์ CGM ใกล้หมดอายุ / หมดอายุแล้ว</h2><span class="muted small">ภายใน 2 วัน</span></div>
      <div class="table-wrap"><table><thead><tr><th>คนไข้</th><th>รอบที่</th><th>วันที่ติด</th><th>หมดอายุ</th><th>สถานะ</th></tr></thead><tbody id="sensorBody"></tbody></table></div></section>
    <section class="panel" id="critPanel"><div class="panel-head"><h2>รอรับทราบ · ค่าวิกฤต และอินซูลินไม่ตรงที่สั่ง</h2><span class="muted small">อัปเดตอัตโนมัติ</span></div>
      <div class="table-wrap"><table><thead><tr><th>สถานะ</th><th>คนไข้</th><th>ค่าที่บันทึก</th><th>เวลา</th><th></th></tr></thead><tbody id="critBody"><tr><td colspan="5" class="empty">กำลังโหลด…</td></tr></tbody></table></div></section>
    <div class="row">
      <section class="panel grow"><div class="panel-head"><h2>เฝ้าระวังวันนี้</h2></div>
        <div class="table-wrap"><table><thead><tr><th>คนไข้</th><th>ค่าที่บันทึก</th><th>เวลา</th></tr></thead><tbody id="warnBody"><tr><td colspan="3" class="empty">กำลังโหลด…</td></tr></tbody></table></div></section>
      <section class="panel aside"><div class="panel-head"><h2>ขาดบันทึกเกิน 3 วัน</h2></div><div class="panel-body" id="missing"><span class="muted">กำลังโหลด…</span></div></section>
    </div>`);

  // กดช่องสรุปตัวเลข → ไปหน้าที่เกี่ยวข้อง
  $$('#kpi [data-pf]').forEach((a) => a.addEventListener('click', () => sessionStorage.setItem('tm-pfilter', a.dataset.pf)));
  $$('#kpi [data-scroll]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); $('#' + a.dataset.scroll)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }));
  // ยิงคำขอทั้งหมดพร้อมกัน (รวมเป็นคำขอเดียวไปเซิร์ฟเวอร์) แล้วค่อยวาดเมื่อรายชื่อคนไข้มาถึง
  const tsToday = Timestamp.fromDate(today);
  const patientsP = loadPatients();
  const cntToday = getCountFromServer(query(collection(db, 'vitals'), where('takenAt', '>=', tsToday)));
  const cntReg = getCountFromServer(query(collection(db, 'registrations'), where('status', '==', 'pending')));
  const apToday = loadAppointments(today, new Date(today.getTime() + 86400000));
  const apOld = loadAppointments(new Date(today.getTime() - 60 * 86400000), today);
  const sensorsP = getDocs(query(collection(db, 'cgmSensors'), where('status', '==', 'active')));
  const byId = new Map();
  const ready = patientsP.then((list) => { list.forEach((p) => byId.set(p.id, p)); return list; });
  const after = (fn) => (snap) => ready.then(() => { if ($('#kpi')) fn(snap); }, () => {});
  cntToday.then((c) => { $('#k2') && ($('#k2').innerHTML = `${c.data().count} <small>ครั้ง</small>`); }).catch(() => {});
  cntReg.then((c) => { $('#k6') && ($('#k6').innerHTML = `${c.data().count} <small>คำขอ</small>`); }).catch(() => {});
  const nameCell = (pid) => {
    const p = byId.get(pid);
    return p ? `<a href="#/patient/${pid}" style="text-decoration:none;color:inherit"><div style="font-weight:600">${esc(fullName(p))}</div><div class="muted small">HN ${esc(p.hn)}</div></a>` : '<span class="muted">–</span>';
  };
  S.unsubs.push(onSnapshot(
    query(collection(db, 'vitals'), where('needsAck', '==', true), orderBy('takenAt', 'desc'), limit(50)),
    after((snap) => {
      const ids = snap.docs.map((d) => d.id);
      S.seenCritical = new Set(ids);
      $('#k3').innerHTML = `${snap.size} <small>รายการ</small>`;
      $('#critBody').innerHTML = snap.docs.map((d) => {
        const v = d.data();
        return `<tr><td><span class="tag ${v.level}">${v.type === 'insulin' ? 'อินซูลิน' : LEVEL_TEXT[v.level]}</span></td><td>${nameCell(v.patientId)}</td><td>${vitalText(v)}<div class="small" style="color:#C03A3A">${esc((v.reasons || []).join(' · '))}</div></td>
          <td class="muted">${fmtDT(toDate(v.takenAt))}</td><td style="text-align:right"><button class="btn btn-primary btn-sm" data-ack="${d.id}">รับทราบ</button></td></tr>`;
      }).join('') || '<tr><td colspan="5" class="empty">ไม่มีรายการรอรับทราบ</td></tr>';
      $$('[data-ack]').forEach((b) => b.addEventListener('click', () => ackVital(b.dataset.ack)));
    }),
    (err) => { console.error(err); $('#critBody').innerHTML = `<tr><td colspan="5">${loadFail(err)}</td></tr>`; },
  ));

  S.unsubs.push(onSnapshot(
    query(collection(db, 'vitals'), where('level', '==', 'warning'), where('takenAt', '>=', tsToday), orderBy('takenAt', 'desc'), limit(50)),
    after((snap) => {
      $('#k4').innerHTML = `${snap.size} <small>รายการ</small>`;
      $('#warnBody').innerHTML = snap.docs.map((d) => {
        const v = d.data();
        return `<tr><td>${nameCell(v.patientId)}</td><td>${vitalText(v)}</td><td class="muted">${fmtTime(toDate(v.takenAt))}</td></tr>`;
      }).join('') || '<tr><td colspan="3" class="empty">ไม่มี</td></tr>';
    }),
    (err) => console.error(err),
  ));

  let patients;
  try { patients = await ready; } catch (err) { console.error(err); toast('โหลดรายชื่อคนไข้ไม่สำเร็จ'); return; }
  if (!$('#kpi')) return;
  const active = patients.filter((p) => p.status === 'active');
  $('#k1').innerHTML = `${active.length} <small>คน</small>`;
  const cutoff = Date.now() - 3 * 24 * 3600 * 1000;
  const missing = active.filter((p) => (toDate(p.lastVitalAt)?.getTime() || 0) < cutoff);
  $('#k5').innerHTML = `${missing.length} <small>คน</small>`;
  $('#missing').innerHTML = missing.length ? missing.slice(0, 20).map((p) =>
    `<a href="#/patient/${p.id}" style="text-decoration:none;color:inherit;display:flex;justify-content:space-between;gap:8px">
      <span>${esc(fullName(p))} <span class="muted small">HN ${esc(p.hn)}</span></span><span class="muted small">${p.lastVitalAt ? fmtDate(toDate(p.lastVitalAt)) : 'ยังไม่เคยบันทึก'}</span></a>`).join('')
    : '<span class="muted">ไม่มี</span>';

  let firstAp = true;
  const drawTodayAppts = async () => {
    try {
      const useFirst = firstAp; firstAp = false;
      const [list, old] = await Promise.all(useFirst ? [apToday, apOld]
        : [loadAppointments(today, new Date(today.getTime() + 86400000)), loadAppointments(new Date(today.getTime() - 60 * 86400000), today)]);
      const overdue = old.filter(isOverdue).length;
      const done = list.filter((a) => a.status === 'attended').length;
      if (!$('#apDash')) return; // ผู้ใช้เปลี่ยนหน้าไปแล้ว
      $('#apToday').innerHTML = `${list.filter((a) => a.status !== 'cancelled' && a.status !== 'rescheduled').length} นัด · มาแล้ว ${done}${overdue ? ` · <a href="#/appointments" id="goOverdue">นัดก่อนหน้ายังไม่บันทึกผล ${overdue} นัด</a>` : ''}`;
      $('#goOverdue')?.addEventListener('click', () => { AF.range = 'overdue'; AF.status = 'all'; });
      $('#apDash').innerHTML = list.map((a) => `<tr><td><b>${fmtTime(toDate(a.startAt))}</b></td><td>${nameCell(a.patientId)}</td><td>${esc(APPT_TYPES[a.type] || '')}</td><td>${esc(a.doctorName || '–')}</td>
        <td>${apptStatusTag(a)}</td><td style="text-align:right">${apptActions(a)}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">วันนี้ไม่มีนัด</td></tr>';
      bindApptActions(list, drawTodayAppts, $('#apDash'));
    } catch (err) { console.error(err); }
  };


  drawTodayAppts();
  sensorsP.then((snap) => {
    const due = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((x) => daysLeft(x.expiresAt) <= 2).sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
    if (!$('#sensorDue') || !due.length) return;
    $('#sensorDue').hidden = false;
    $('#sensorBody').innerHTML = due.map((x) => { const st = sensorState(x); return `<tr><td>${nameCell(x.patientId)}</td><td>${x.roundNo || ''}</td>
      <td>${thaiDate(x.appliedAt)}</td><td>${thaiDate(x.expiresAt)}</td><td><span class="tag ${st.cls}">${esc(st.text)}</span></td></tr>`; }).join('');
  }).catch((err) => console.error(err));

}

async function ackVital(vid) {
  const { action, form } = await modal('รับทราบและบันทึกการติดตาม', `
    <label class="field">บันทึกการติดตาม (เช่น โทรสอบถามอาการแล้ว)<textarea name="note" maxlength="500"></textarea></label>`,
  [['ยกเลิก', 'cancel'], ['รับทราบ', 'ok', 'btn-primary']]);
  if (action !== 'ok') return;
  try {
    await updateDoc(doc(db, 'vitals', vid), {
      needsAck: false, ackBy: S.user.uid, ackAt: serverTimestamp(), ackNote: form.note.value.trim().slice(0, 500),
    });
    toast('บันทึกการรับทราบแล้ว');
  } catch (err) { console.error(err); toast('บันทึกไม่สำเร็จ'); }
}

// ============================================================
// คำขอลงทะเบียน
// ============================================================
async function viewRegistrations() {
  shell('registrations', `
    <div class="page-head"><div><h1>คำขอลงทะเบียน</h1><span class="sub">ตรวจข้อมูลกับระบบโรงพยาบาลก่อนอนุมัติ</span></div></div>
    <section class="panel"><div class="table-wrap"><table><thead><tr><th>ส่งเมื่อ</th><th>ชื่อ-นามสกุล</th><th>HN</th><th>วันเกิด</th><th>เพศ</th><th>สูง (cm)</th><th>โทร</th><th>ชื่อ LINE</th><th></th></tr></thead>
    <tbody id="regBody"><tr><td colspan="9" class="empty">กำลังโหลด…</td></tr></tbody></table></div></section>`);
  const snap = await getDocs(query(collection(db, 'registrations'), where('status', '==', 'pending')));
  const regs = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => (toDate(a.createdAt)?.getTime() || 0) - (toDate(b.createdAt)?.getTime() || 0));
  $('#regBody').innerHTML = regs.map((r) => `<tr>
    <td class="muted">${fmtDT(toDate(r.createdAt))}</td><td style="font-weight:600">${esc(r.firstName)} ${esc(r.lastName)}</td>
    <td>${r.hn ? esc(r.hn) : '<span class="muted">ใส่ตอนอนุมัติ</span>'}</td><td>${esc(fmtBirth(r.birthDate))}</td><td>${esc(GENDER_TEXT[r.gender] || '–')}${langTag(r.lang)}</td><td>${r.heightCm ? esc(r.heightCm) : '–'}</td><td>${esc(r.phone)}</td><td class="muted">${esc(r.displayName)}</td>
    <td style="text-align:right;white-space:nowrap"><button class="btn btn-sm btn-danger" data-reject="${esc(r.id)}">ปฏิเสธ</button>
      <button class="btn btn-sm btn-primary" data-approve="${esc(r.id)}">อนุมัติ</button></td></tr>`).join('')
    || '<tr><td colspan="9" class="empty">ไม่มีคำขอรออนุมัติ</td></tr>';
  const byId = new Map(regs.map((r) => [r.id, r]));
  $$('[data-approve]').forEach((b) => b.addEventListener('click', () => approveDialog(byId.get(b.dataset.approve))));
  $$('[data-reject]').forEach((b) => b.addEventListener('click', () => rejectDialog(byId.get(b.dataset.reject))));
}

async function approveDialog(r) {
  await loadDoctors();
  let av = '';
  try { const a = await getDoc(doc(db, 'avatars', r.id)); av = a.exists() ? a.data().avatar || '' : ''; } catch { /* ไม่มีรูป */ }
  const dlg = modal(`อนุมัติ ${r.firstName} ${r.lastName}`, `
    <div style="display:flex;gap:12px;align-items:center">${av ? `<img src="${esc(av)}" alt="รูปโปรไฟล์ที่คนไข้ส่งมา" style="width:64px;height:64px;border-radius:50%;object-fit:cover">` : ''}
      <span class="small">${esc(fmtBirth(r.birthDate))} · ${esc(GENDER_TEXT[r.gender] || 'ไม่ระบุเพศ')} · โทร ${esc(r.phone)}${r.lang && r.lang !== 'th' ? ` · ใช้แอปภาษา${esc(LANG_TEXT[r.lang] || r.lang)}` : ''}</span></div>
    <div class="grid2"><label class="field">ชื่อ<input name="firstName" maxlength="80" required value="${esc(r.firstName || '')}"></label>
      <label class="field">นามสกุล<input name="lastName" maxlength="80" required value="${esc(r.lastName || '')}"></label></div>
    <div class="grid2"><label class="field">วันเกิด${thaiDateHtml('birthDate', r.birthDate)}</label>
      <label class="field">เบอร์โทร<input name="phone" maxlength="20" value="${esc(r.phone || '')}"></label></div>
    <p class="muted small">ตรวจชื่อ-สกุล วันเกิด กับระบบโรงพยาบาล ถ้าคนไข้พิมพ์ผิดแก้ได้ที่นี่ก่อนอนุมัติ</p>
    <label class="field">HN (เจ้าหน้าที่ใส่ ตรวจกับระบบโรงพยาบาล)<input name="hn" inputmode="numeric" maxlength="20" required value="${esc(r.hn || '')}"></label>
    <p class="muted small">ถ้า HN นี้มีในระบบแล้วและยังไม่ได้ผูก LINE ระบบจะผูกกับคนไข้เดิมให้</p>
    <div class="field">ค่าที่ให้คนไข้บันทึก${metricChecksHtml(['bp', 'weight'], false)}</div>
    <div class="field">โปรแกรม${programChecksHtml(['bp'])}</div>
    <label class="field">ส่วนสูง (cm) ใช้คำนวณ BMI<input name="height" inputmode="numeric" maxlength="3" value="${r.heightCm ? esc(r.heightCm) : ''}"></label>
    <p class="muted small">ยาอินซูลินที่แพทย์สั่ง ใส่ได้ในหน้าคนไข้ → แก้ไขข้อมูล</p>
    <div class="field">แพทย์ผู้ดูแล${doctorPickerHtml()}</div>
    <p class="muted small">เมื่ออนุมัติ คนไข้จะได้รับข้อความแจ้งใน LINE</p>`,
  [['ยกเลิก', 'cancel'], ['อนุมัติ', 'ok', 'btn-primary']]);
  bindDoctorPicker($('#modalForm'));
  const { action, form } = await dlg;
  if (action !== 'ok') return;
  const hn = form.hn.value.trim();
  const fix = { firstName: form.firstName.value.trim(), lastName: form.lastName.value.trim(), birthDate: form.birthDate.value || r.birthDate, phone: form.phone.value.trim() || r.phone };
  if (!hn) { toast('กรุณาใส่ HN'); return approveDialog({ ...r, ...fix }); }
  if (!fix.firstName || !fix.lastName) { toast('กรุณาใส่ชื่อและนามสกุล'); return approveDialog({ ...r, ...fix, hn }); }
  const { metrics, food } = readMetricChecks(form);
  const programs = readPrograms(form, food);
  const careTeam = readDoctors(form);
  const ex = await getDocs(query(collection(db, 'patients'), where('hn', '==', hn), limit(1)));
  const existing = ex.empty ? null : { id: ex.docs[0].id, ...ex.docs[0].data() };
  if (existing?.lineUserId && existing.status === 'active') { toast(`HN ${hn} ผูกกับ LINE อื่นอยู่แล้ว (${fullName(existing)})`); return; }
  const useExisting = !!existing;
  try {
    await call('approveRegistration', {
      regUid: r.id, programs, metrics, careTeam,
      patientId: useExisting ? existing.id : '',
      patient: useExisting ? null : { hn, firstName: fix.firstName, lastName: fix.lastName, phone: fix.phone, birthDate: fix.birthDate, heightCm: Number(form.height.value) || null, gender: r.gender || '' },
    });
    toast('อนุมัติแล้ว');
    viewRegistrations();
  } catch (err) { toast(errMsg(err)); }
}

async function rejectDialog(r) {
  const { action, form } = await modal(`ปฏิเสธคำขอของ ${r.firstName} ${r.lastName}`,
    '<label class="field">เหตุผล (ไม่แสดงให้คนไข้เห็น)<textarea name="reason" maxlength="300"></textarea></label>',
    [['ยกเลิก', 'cancel'], ['ปฏิเสธ', 'ok', 'btn-danger']]);
  if (action !== 'ok') return;
  try { await call('rejectRegistration', { regUid: r.id, reason: form.reason.value }); toast('ปฏิเสธแล้ว'); viewRegistrations(); }
  catch (err) { toast(errMsg(err)); }
}

// ============================================================
// นัดหมาย — ใครมีนัดวันไหน มาตามนัดหรือไม่
// ============================================================
const GENDER_TEXT = { male: 'ชาย', female: 'หญิง', other: 'ไม่ระบุ' };
const APPT_TYPES = { doctor: 'พบแพทย์ที่โรงพยาบาล', tele: 'พบแพทย์ออนไลน์', cgm: 'ติดตามผล CGM', lab: 'ตรวจแล็บ / เจาะเลือด', nurse: 'พยาบาลโทรติดตาม', other: 'อื่นๆ' };
const APPT_STATUS = { scheduled: 'รอวันนัด', attended: 'มาตามนัด', no_show: 'ไม่มาตามนัด', cancelled: 'ยกเลิก', rescheduled: 'เลื่อนนัด' };
const APPT_TAG = { scheduled: 'blue', attended: 'normal', no_show: 'critical', cancelled: 'info', rescheduled: 'warning' };
const localInput = (d = new Date()) => { const z = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}T${z(d.getHours())}:${z(d.getMinutes())}`; };
const dateInput = (d) => localInput(d).slice(0, 10);
/** นัดที่เลยวันแล้วแต่ยังไม่บันทึกผล */
const isOverdue = (a) => a.status === 'scheduled' && toDate(a.startAt).getTime() < startOfDay().getTime();
function remindText(a) {
  if (!APPT_REMINDERS) return '';
  if (a.remind === false) return '<div class="muted small">ไม่ส่ง LINE เตือน</div>';
  if (a.reminderSentAt) return `<div class="small" style="color:var(--green)">เตือนทาง LINE แล้ว ${esc(fmtDT(toDate(a.reminderSentAt)))}</div>`;
  if (a.reminderError) return `<div class="small" style="color:var(--orange)">${esc(a.reminderError)}</div>`;
  return '';
}
function apptStatusTag(a) {
  if (isOverdue(a)) return '<span class="tag warning">ยังไม่บันทึกผล</span>';
  return `<span class="tag ${APPT_TAG[a.status] || 'info'}">${esc(APPT_STATUS[a.status] || a.status)}</span>`;
}

async function loadAppointments(from, to, patientId) {
  const cs = [where('startAt', '>=', Timestamp.fromDate(from)), where('startAt', '<', Timestamp.fromDate(to))];
  if (patientId) cs.unshift(where('patientId', '==', patientId));
  const snap = await getDocs(query(collection(db, 'appointments'), ...cs, orderBy('startAt', 'asc'), limit(2000)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/** เพิ่มนัด / แก้นัด / เลื่อนนัด */
async function apptDialog({ patient = null, appt = null, reschedule = false, patients = null } = {}) {
  if (isNurse()) await loadDoctors();
  const doctors = isNurse() ? S.doctors : [{ uid: S.user.uid, name: S.staff?.name || 'ฉัน' }];
  // ค่าเริ่มต้นของช่องแพทย์ = แพทย์ผู้ดูแลคนแรกของคนไข้ (ที่ยังเป็นแพทย์ในระบบ)
  const teamDoc = (pt) => (pt?.careTeam || []).find((uid) => doctors.some((d) => d.uid === uid)) || '';
  const base = appt || {};
  const when = base.startAt && !reschedule ? toDate(base.startAt) : (() => { const d = new Date(Date.now() + 7 * 86400000); d.setHours(9, 0, 0, 0); return d; })();
  let plist = patients;
  if (!patient && !appt && !plist) plist = await loadPatients();
  const title = reschedule ? 'เลื่อนนัด' : appt ? 'แก้ไขนัด' : 'เพิ่มนัด';
  const who = patient || (appt && { id: appt.patientId, ...(appt._p || {}) });
  const dlgP = modal(title + (who ? ` · ${fullName(who)}` : ''), `
    ${who ? '' : `<label class="field">คนไข้ (พิมพ์ชื่อหรือ HN แล้วเลือก)<input name="pick" list="pList" autocomplete="off" required>
      <datalist id="pList">${plist.map((p) => `<option value="${esc(`${p.hn} · ${fullName(p)}`)}"></option>`).join('')}</datalist></label>`}
    ${reschedule ? `<p class="small">นัดเดิม: <b>${esc(fmtDT(toDate(appt.startAt)))}</b> · ${esc(APPT_TYPES[appt.type] || '')}</p>` : ''}
    <div class="grid2"><label class="field">วันเวลานัด<input name="when" type="datetime-local" value="${localInput(when)}" required></label>
      <label class="field">ประเภท<select name="type">${Object.entries(APPT_TYPES).map(([k, l]) => `<option value="${k}" ${base.type === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label></div>
    <label class="field">แพทย์<select name="doctor"><option value="">ไม่ระบุ</option>${doctors.map((d) => `<option value="${esc(d.uid)}" ${(base.doctorId || (!isNurse() ? S.user.uid : teamDoc(who))) === d.uid ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select></label>
    <label class="field">หมายเหตุ (ไม่บังคับ)<input name="note" maxlength="300" value="${esc(reschedule ? '' : base.note || '')}" placeholder="${reschedule ? 'เหตุผลที่เลื่อน เช่น คนไข้ติดธุระ' : 'เช่น งดน้ำงดอาหารก่อนเจาะเลือด'}"></label>
    ${APPT_REMINDERS ? `<label class="checks"><label><input type="checkbox" name="remind" ${base.remind === false ? '' : 'checked'}>ส่ง LINE แจ้งเตือนคนไข้ 1 วันก่อนนัด</label></label>` : ''}`,
  [['ยกเลิก', 'cancel'], ['บันทึก', 'ok', 'btn-primary']]);
  const pickEl = $('#modalForm input[name=pick]');
  if (pickEl) {
    let auto = true;
    $('#modalForm select[name=doctor]').addEventListener('change', () => { auto = false; });
    pickEl.addEventListener('input', () => {
      const hn = String(pickEl.value).split(' · ')[0].trim();
      const found = plist.find((x) => String(x.hn) === hn);
      if (found && auto) $('#modalForm select[name=doctor]').value = teamDoc(found);
    });
  }
  const { action, form } = await dlgP;
  if (action !== 'ok') return false;
  let pid = who?.id;
  if (!pid) {
    const hn = String(form.pick.value).split(' · ')[0].trim();
    const found = plist.find((p) => String(p.hn) === hn);
    if (!found) { toast('กรุณาเลือกคนไข้จากรายการ'); return false; }
    pid = found.id;
  }
  const startAt = new Date(form.when.value);
  if (Number.isNaN(startAt.getTime())) { toast('กรุณาใส่วันเวลานัด'); return false; }
  const data = { startAt: Timestamp.fromDate(startAt), type: form.type.value, doctorId: form.doctor.value || '', note: form.note.value.trim(), remind: form.remind ? form.remind.checked : base.remind !== false };
  try {
    if (reschedule) {
      // หมายเหตุในหน้าเลื่อนนัด = เหตุผลที่เลื่อน (เก็บที่นัดเดิม) ส่วนนัดใหม่ใช้หมายเหตุเดิมของนัด
      const reason = data.note;
      const ref = await addDoc(collection(db, 'appointments'), { patientId: pid, ...data, note: appt.note || '', status: 'scheduled', rescheduledFrom: appt.id, createdAt: serverTimestamp() });
      await updateDoc(doc(db, 'appointments', appt.id), { status: 'rescheduled', rescheduledTo: ref.id, statusNote: `เลื่อนเป็น ${fmtDT(startAt)}${reason ? ` · ${reason}` : ''}` });
      toast('เลื่อนนัดแล้ว');
    } else if (appt) {
      await updateDoc(doc(db, 'appointments', appt.id), data);
      toast('แก้ไขนัดแล้ว');
    } else {
      await addDoc(collection(db, 'appointments'), { patientId: pid, ...data, status: 'scheduled', createdAt: serverTimestamp() });
      toast('เพิ่มนัดแล้ว');
    }
    return true;
  } catch (err) { toast(errMsg(err)); return false; }
}

/** บันทึกผล: มา / ไม่มา / ยกเลิก */
async function markAppt(a, status) {
  let statusNote = '';
  if (status === 'attended') return markAttended(a);
  if (status !== 'attended') {
    const { action, form } = await modal(`${APPT_STATUS[status]} · ${fmtDT(toDate(a.startAt))}`,
      `<label class="field">${status === 'no_show' ? 'บันทึกการติดตาม (เช่น โทรแล้ว ไม่รับสาย / นัดใหม่แล้ว)' : 'เหตุผล'}<input name="note" maxlength="300"></label>`,
      [['ยกเลิก', 'cancel'], ['บันทึก', 'ok', status === 'no_show' ? 'btn-danger' : 'btn-primary']]);
    if (action !== 'ok') return false;
    statusNote = form.note.value.trim();
  }
  try {
    await updateDoc(doc(db, 'appointments', a.id), { status, ...(statusNote ? { statusNote } : {}) });
    toast(`บันทึก "${APPT_STATUS[status]}" แล้ว`);
    return true;
  } catch (err) { toast(errMsg(err)); return false; }
}

/** ปุ่มจัดการของนัด 1 รายการ */
function apptActions(a) {
  if (a.status === 'scheduled') {
    const due = toDate(a.startAt).getTime() < Date.now() + 12 * 3600 * 1000; // ถึงวันนัดแล้ว
    return `<div class="appt-actions">
      ${due ? `<button class="btn btn-sm btn-ok" data-mark="attended" data-a="${a.id}">มา</button><button class="btn btn-sm btn-danger" data-mark="no_show" data-a="${a.id}">ไม่มา</button>` : ''}
      <button class="btn btn-sm" data-resched="${a.id}">เลื่อน</button><button class="btn btn-sm" data-edit-a="${a.id}">แก้ไข</button>
      <button class="btn btn-sm btn-link" data-mark="cancelled" data-a="${a.id}">ยกเลิก</button></div>`;
  }
  return `<div class="appt-actions"><button class="btn btn-sm btn-link" data-undo="${a.id}">แก้ผล</button></div>`;
}

function bindApptActions(list, reload, root = document) {
  const byId = new Map(list.map((a) => [a.id, a]));
  $$('[data-mark]', root).forEach((b) => b.addEventListener('click', async (e) => { e.stopPropagation(); if (await markAppt(byId.get(b.dataset.a), b.dataset.mark)) reload(); }));
  $$('[data-resched]', root).forEach((b) => b.addEventListener('click', async (e) => { e.stopPropagation(); if (await apptDialog({ appt: byId.get(b.dataset.resched), reschedule: true })) reload(); }));
  $$('[data-edit-a]', root).forEach((b) => b.addEventListener('click', async (e) => { e.stopPropagation(); if (await apptDialog({ appt: byId.get(b.dataset.editA) })) reload(); }));
  $$('[data-undo]', root).forEach((b) => b.addEventListener('click', async (e) => {
    e.stopPropagation();
    const a = byId.get(b.dataset.undo);
    const { action, form } = await modal(`แก้ผลนัด · ${fmtDT(toDate(a.startAt))}`, `<label class="field">สถานะ<select name="st">${['attended', 'no_show', 'cancelled', 'scheduled'].map((k) => `<option value="${k}" ${a.status === k ? 'selected' : ''}>${APPT_STATUS[k]}</option>`).join('')}</select></label>
      <label class="field">หมายเหตุ<input name="note" maxlength="300" value="${esc(a.statusNote || '')}"></label>`, [['ยกเลิก', 'cancel'], ['บันทึก', 'ok', 'btn-primary']]);
    if (action !== 'ok') return;
    try { await updateDoc(doc(db, 'appointments', a.id), { status: form.st.value, statusNote: form.note.value.trim() }); toast('แก้ผลแล้ว'); reload(); } catch (err) { toast(errMsg(err)); }
  }));
}

// ---------- หน้านัดหมาย ----------
const APPT_RANGES = {
  today: ['วันนี้', () => [startOfDay(), 1]],
  tomorrow: ['พรุ่งนี้', () => [new Date(startOfDay().getTime() + 86400000), 1]],
  week: ['7 วันข้างหน้า', () => [startOfDay(), 7]],
  month: ['เดือนนี้', () => { const d = startOfDay(); d.setDate(1); const e = new Date(d); e.setMonth(e.getMonth() + 1); return [d, Math.round((e - d) / 86400000)]; }],
  lastmonth: ['เดือนที่แล้ว', () => { const e = startOfDay(); e.setDate(1); const d = new Date(e); d.setMonth(d.getMonth() - 1); return [d, Math.round((e - d) / 86400000)]; }],
  overdue: ['ยังไม่บันทึกผล', () => [new Date(startOfDay().getTime() - 60 * 86400000), 60]],
  all: ['ทั้งหมด', () => [new Date(startOfDay().getTime() - 730 * 86400000), 730 + 400]], // ย้อนหลัง 2 ปี ถึงล่วงหน้า 400 วัน
};
const AF = { range: 'today', status: 'all', doctor: 'all', from: null, to: null };

async function viewAppointments() {
  shell('appointments', `
    <div class="page-head"><div><h1>นัดหมาย</h1><span class="sub" id="apSub"></span></div>
      <div class="no-print" style="display:flex;gap:8px;flex-wrap:wrap">${isNurse() && APPT_REMINDERS ? '<button class="btn" id="apRemind">ส่ง LINE เตือนนัดพรุ่งนี้</button>' : ''}<button class="btn" id="apCsv">ส่งออก Excel</button><button class="btn" id="apPrint">พิมพ์</button><button class="btn btn-primary" id="apAdd">+ เพิ่มนัด</button></div></div>
    <div class="seg no-print" role="group" aria-label="ช่วงเวลา">${Object.entries(APPT_RANGES).filter(([k]) => k !== 'all').map(([k, [l]]) => `<button data-range="${k}" aria-pressed="${AF.range === k}">${l}</button>`).join('')}
      <button data-range="custom" aria-pressed="${AF.range === 'custom'}">เลือกวันที่</button><button data-range="all" aria-pressed="${AF.range === 'all'}">นัดหมายทั้งหมด</button></div>
    <div class="filters no-print">
      <label class="field inline" id="customBox" ${AF.range === 'custom' ? '' : 'hidden'}>ตั้งแต่ <input type="date" id="apFrom" value="${dateInput(AF.from || startOfDay())}"> ถึง <input type="date" id="apTo" value="${dateInput(AF.to || startOfDay())}"></label>
      <label class="field inline">สถานะ <select id="apStatus"><option value="all">ทั้งหมด</option>${Object.entries(APPT_STATUS).map(([k, l]) => `<option value="${k}" ${AF.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      ${isNurse() ? `<label class="field inline">แพทย์ <select id="apDoc"><option value="all">ทุกคน</option>${S.doctors.map((d) => `<option value="${esc(d.uid)}" ${AF.doctor === d.uid ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}<option value="none" ${AF.doctor === 'none' ? 'selected' : ''}>ไม่ระบุแพทย์</option></select></label>` : ''}
    </div>
    <section class="tiles" id="apKpi"></section>
    <section class="panel"><div class="table-wrap"><table><thead><tr><th>วันเวลา</th><th>คนไข้</th><th>ประเภท</th><th>แพทย์</th><th>สถานะ</th><th class="no-print"></th></tr></thead>
      <tbody id="apBody"><tr><td colspan="6" class="empty">กำลังโหลด…</td></tr></tbody></table></div></section>`);

  const patients = await loadPatients().catch(() => []);
  const pById = new Map(patients.map((p) => [p.id, p]));
  let shown = [];

  const draw = async () => {
    let from; let days;
    if (AF.range === 'custom') {
      from = startOfDay(new Date($('#apFrom').value || Date.now()));
      const to = startOfDay(new Date($('#apTo').value || Date.now()));
      days = Math.max(1, Math.round((to - from) / 86400000) + 1);
      AF.from = from; AF.to = to;
    } else [from, days] = APPT_RANGES[AF.range][1]();
    const to = new Date(from.getTime() + days * 86400000);
    $('#apBody').innerHTML = '<tr><td colspan="6" class="empty">กำลังโหลด…</td></tr>';
    let list;
    try { list = await loadAppointments(from, to); } catch (err) { console.error(err); $('#apBody').innerHTML = `<tr><td colspan="6">${loadFail(err)}</td></tr>`; return; }
    if (AF.range === 'overdue') list = list.filter(isOverdue);
    if (AF.doctor !== 'all') list = list.filter((a) => (AF.doctor === 'none' ? !a.doctorId : a.doctorId === AF.doctor));
    const all = list;
    if (AF.status !== 'all') list = list.filter((a) => a.status === AF.status);
    shown = list;

    // สถิติของช่วงที่เลือก (ไม่นับนัดที่ยกเลิก/เลื่อน)
    const counted = all.filter((a) => a.status !== 'cancelled' && a.status !== 'rescheduled');
    const att = counted.filter((a) => a.status === 'attended').length;
    const ns = counted.filter((a) => a.status === 'no_show').length;
    const pending = counted.filter(isOverdue).length;
    const upcoming = counted.filter((a) => a.status === 'scheduled' && !isOverdue(a)).length;
    const rate = att + ns ? Math.round((att / (att + ns)) * 100) : null;
    $('#apSub').textContent = AF.range === 'overdue' ? 'นัดที่เลยวันแล้ว แต่ยังไม่ได้บันทึกว่ามาหรือไม่ (60 วันล่าสุด)'
      : `${from.toLocaleDateString('th-TH', { dateStyle: 'medium' })}${days > 1 ? ` – ${new Date(to - 1).toLocaleDateString('th-TH', { dateStyle: 'medium' })}` : ''}`;
    $('#apKpi').innerHTML = `
      <div class="tile t-blue"><span class="label">นัดทั้งหมด</span><span class="num">${counted.length} <small>นัด</small></span></div>
      <div class="tile t-green"><span class="label">มาตามนัด</span><span class="num">${att} <small>คน</small></span></div>
      <div class="tile t-red"><span class="label">ไม่มาตามนัด</span><span class="num">${ns} <small>คน</small></span></div>
      <div class="tile t-orange"><span class="label">ยังไม่บันทึกผล</span><span class="num">${pending} <small>นัด</small></span></div>
      <div class="tile t-slate"><span class="label">รอวันนัด</span><span class="num">${upcoming} <small>นัด</small></span></div>
      <div class="tile t-green"><span class="label">อัตรามาตามนัด</span><span class="num">${rate === null ? '–' : `${rate} <small>%</small>`}</span></div>`;

    let lastDay = '';
    $('#apBody').innerHTML = list.map((a) => {
      const d = toDate(a.startAt); const k = dayKey(d);
      const head = k !== lastDay && days > 1 ? `<tr class="day-row"><td colspan="6">${esc(d.toLocaleDateString('th-TH', { weekday: 'long', day: 'numeric', month: 'long' }))}</td></tr>` : '';
      lastDay = k;
      const p = pById.get(a.patientId);
      return `${head}<tr class="${isOverdue(a) ? 'row-warn' : ''}">
        <td style="white-space:nowrap"><b>${fmtTime(d)}</b>${days > 1 ? '' : ''}</td>
        <td>${p ? `<a href="#/patient/${a.patientId}" style="text-decoration:none;color:inherit"><div style="font-weight:600">${esc(fullName(p))}</div><div class="muted small">HN ${esc(p.hn)} · โทร ${esc(p.phone || '–')}</div></a>` : '<span class="muted">–</span>'}</td>
        <td>${esc(APPT_TYPES[a.type] || a.type)}${a.note ? `<div class="muted small">${esc(a.note)}</div>` : ''}</td>
        <td>${esc(a.doctorName || '–')}</td>
        <td>${apptStatusTag(a)}${a.statusNote ? `<div class="muted small">${esc(a.statusNote)}</div>` : ''}${a.markedByName ? `<div class="muted small">โดย ${esc(a.markedByName)}</div>` : ''}${a.status === 'scheduled' ? remindText(a) : ''}</td>
        <td class="no-print" style="text-align:right">${apptActions(a)}</td></tr>`;
    }).join('') || '<tr><td colspan="6" class="empty">ไม่มีนัดในช่วงนี้</td></tr>';
    bindApptActions(list, draw);
  };

  $$('[data-range]').forEach((b) => b.addEventListener('click', () => {
    AF.range = b.dataset.range;
    $$('[data-range]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    $('#customBox').hidden = AF.range !== 'custom';
    draw();
  }));
  ['#apFrom', '#apTo'].forEach((s) => $(s).addEventListener('change', draw));
  $('#apStatus').addEventListener('change', (e) => { AF.status = e.target.value; draw(); });
  $('#apDoc')?.addEventListener('change', (e) => { AF.doctor = e.target.value; draw(); });
  $('#apAdd').addEventListener('click', async () => { if (await apptDialog({ patients })) draw(); });
  $('#apPrint').addEventListener('click', () => window.print());
  $('#apRemind')?.addEventListener('click', async () => {
    const t0 = new Date(startOfDay().getTime() + 86400000);
    const list = (await loadAppointments(t0, new Date(t0.getTime() + 86400000))).filter((a) => a.status === 'scheduled' && a.remind !== false && !a.reminderSentAt);
    const { action } = await modal('ส่ง LINE แจ้งเตือนนัดพรุ่งนี้', `<p>นัดพรุ่งนี้ที่ยังไม่ได้แจ้งเตือน <b>${list.length} นัด</b></p>
      <p class="muted small">ระบบส่งอัตโนมัติทุกวันตามเวลาที่ตั้งไว้อยู่แล้ว ปุ่มนี้ใช้ส่งทันที เช่น เพิ่งเพิ่มนัดหลังรอบส่ง · 1 ข้อความต่อนัด (นับโควตา LINE OA) · นัดที่ส่งแล้วจะไม่ส่งซ้ำ</p>`,
    [['ยกเลิก', 'cancel'], ['ส่งตอนนี้', 'ok', 'btn-primary']]);
    if (action !== 'ok') return;
    try {
      const r = await call('sendApptReminders', {});
      toast(`ส่งแล้ว ${r.sent} นัด${r.skipped ? ` · ข้าม ${r.skipped} (ไม่ได้ผูก LINE)` : ''}${r.failed ? ` · ไม่สำเร็จ ${r.failed}` : ''}`, 5000);
      draw();
    } catch (err) { toast(errMsg(err)); }
  });
  $('#apCsv').addEventListener('click', () => {
    const rows = [['วันที่', 'เวลา', 'HN', 'ชื่อ-นามสกุล', 'เบอร์โทร', 'ประเภท', 'แพทย์', 'สถานะ', 'หมายเหตุ', 'บันทึกผลโดย']].concat(shown.map((a) => {
      const d = toDate(a.startAt); const p = pById.get(a.patientId) || {};
      return [d.toLocaleDateString('th-TH'), fmtTime(d), p.hn || '', fullName(p), p.phone || '', APPT_TYPES[a.type] || a.type, a.doctorName || '',
        isOverdue(a) ? 'ยังไม่บันทึกผล' : APPT_STATUS[a.status], [a.note, a.statusNote].filter(Boolean).join(' / '), a.markedByName || ''];
    }));
    const csv = '﻿' + rows.map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = `${APP_NAME}-นัดหมาย.csv`; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 20000);
  });
  draw();
}

// ---------- นัดหมายในหน้าคนไข้ ----------
// ============================================================
// CGM: ประวัติการติดเซนเซอร์ (LinX 14 วัน)
// ============================================================
const CGM_PLACE = { hospital: 'ติดที่โรงพยาบาล', self: 'คนไข้ติดเอง' };
const CGM_STATUS = { active: 'กำลังใช้', ended: 'ครบกำหนด', removed: 'ถอดก่อนกำหนด' };
const SENSOR_DAYS = 14;
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (s, n) => { const d = new Date(`${s}T00:00:00`); d.setDate(d.getDate() + n); return ymd(d); };
const thaiDate = (s) => (s ? new Date(`${s}T00:00:00`).toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' }) : '–');
const daysLeft = (s) => Math.round((new Date(`${s}T00:00:00`) - new Date(ymd(new Date()) + 'T00:00:00')) / 86400000);
function sensorState(x) {
  if (x.status !== 'active') return { cls: x.status === 'removed' ? 'warning' : 'info', text: CGM_STATUS[x.status] };
  const left = daysLeft(x.expiresAt);
  if (left < 0) return { cls: 'critical', text: `หมดอายุแล้ว ${-left} วัน` };
  if (left <= 2) return { cls: 'warning', text: left === 0 ? 'หมดอายุวันนี้' : `เหลือ ${left} วัน` };
  return { cls: 'normal', text: `กำลังใช้ · เหลือ ${left} วัน` };
}

async function sensorDialog(p, x = null) {
  const isEnd = !!x;
  const today = ymd(new Date());
  const applied = x?.appliedAt || today;
  const dlg = modal(x ? `เซนเซอร์รอบที่ ${x.roundNo} · ${fullName(p)}` : `ติดเซนเซอร์รอบใหม่ · ${fullName(p)}`, `
    <div class="grid2"><label class="field">วันที่ติด<input name="appliedAt" type="date" required value="${esc(applied)}"></label>
      <label class="field">วันหมดอายุ <span class="muted small">(ตั้งให้ +${SENSOR_DAYS} วัน)</span><input name="expiresAt" type="date" required value="${esc(x?.expiresAt || addDays(applied, SENSOR_DAYS))}"></label></div>
    <div class="field">ที่ติด<div class="checks">${Object.entries(CGM_PLACE).map(([k, l]) => `<label><input type="radio" name="place" value="${k}" ${(x?.place || 'hospital') === k ? 'checked' : ''}>${l}</label>`).join('')}</div></div>
    <div class="grid2"><label class="field">ผู้ติด<input name="appliedBy" maxlength="80" value="${esc(x?.appliedBy ?? (x ? '' : S.staff?.name || ''))}" placeholder="ชื่อพยาบาล หรือ คนไข้"></label>
      <label class="field">Lot / Serial (ไม่บังคับ)<input name="lot" maxlength="40" value="${esc(x?.lot || '')}"></label></div>
    <label class="field">หมายเหตุ<textarea name="note" rows="2" maxlength="300">${esc(x?.note || '')}</textarea></label>
    ${isEnd ? `<div class="grid2"><label class="field">สถานะ<select name="status">${Object.entries(CGM_STATUS).map(([k, l]) => `<option value="${k}" ${x.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="field">วันที่สิ้นสุดจริง<input name="endedAt" type="date" value="${esc(x.endedAt || (x.status === 'active' ? '' : today))}"></label></div>
    <label class="field">สรุปผลรอบนี้ (เช่น Time in Range, คำแนะนำ)<textarea name="summary" rows="3" maxlength="500">${esc(x.summary || '')}</textarea></label>` : `
    <label class="checks"><label><input type="checkbox" name="sell" checked>บันทึกยอดขายเซนเซอร์ (Direct) ต่อจากนี้</label></label>`}`,
  [['ยกเลิก', 'cancel'], [x ? 'บันทึก' : 'บันทึกรอบใหม่', 'ok', 'btn-primary']]);
  const f0 = $('#modalForm');
  f0.appliedAt.addEventListener('change', () => { if (f0.appliedAt.value) f0.expiresAt.value = addDays(f0.appliedAt.value, SENSOR_DAYS); });
  if (isEnd) f0.status.addEventListener('change', () => { if (f0.status.value !== 'active' && !f0.endedAt.value) f0.endedAt.value = today; });
  const { action, form } = await dlg;
  if (action !== 'ok') return false;
  const data = {
    appliedAt: form.appliedAt.value, expiresAt: form.expiresAt.value,
    place: (form.querySelector('input[name="place"]:checked') || {}).value || 'hospital',
    appliedBy: form.appliedBy.value.trim(), lot: form.lot.value.trim(), note: form.note.value.trim(),
  };
  if (!data.appliedAt || !data.expiresAt) { toast('กรุณาใส่วันที่ติดและวันหมดอายุ'); return false; }
  try {
    if (x) {
      Object.assign(data, { status: form.status.value, summary: form.summary.value.trim() });
      if (data.status !== 'active') {
        if (!form.endedAt.value) { toast('กรุณาใส่วันที่สิ้นสุดจริง'); return false; }
        data.endedAt = form.endedAt.value;
      }
      await updateDoc(doc(db, 'cgmSensors', x.id), data);
    } else {
      const ref = await addDoc(collection(db, 'cgmSensors'), { patientId: p.id, ...data, createdAt: serverTimestamp() });
      toast('บันทึกแล้ว');
      if (form.sell?.checked) await saleDialog({ patient: p, sensorId: ref.id, presetCat: 'cgm_sensor' });
      return true;
    }
    toast('บันทึกแล้ว');
    return true;
  } catch (err) { toast(errMsg(err)); return false; }
}

async function loadSensors(p) {
  const box = $('#cgmList');
  if (!box) return;
  try {
    const snap = await getDocs(query(collection(db, 'cgmSensors'), where('patientId', '==', p.id)));
    const list = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (b.roundNo || 0) - (a.roundNo || 0));
    const cur = list.find((x) => x.status === 'active');
    $('#cgmSum').textContent = list.length ? `ทั้งหมด ${list.length} รอบ${cur ? ` · รอบปัจจุบันหมดอายุ ${thaiDate(cur.expiresAt)}` : ''}` : '';
    box.innerHTML = list.length ? `<table><thead><tr><th>รอบ</th><th>วันที่ติด</th><th>หมดอายุ</th><th>ที่ติด / ผู้ติด</th><th>สถานะ</th><th>หมายเหตุ / สรุปผล</th><th class="no-print"></th></tr></thead><tbody>
      ${list.map((x) => { const st = sensorState(x); return `<tr>
        <td><b>${x.roundNo || ''}</b></td><td>${thaiDate(x.appliedAt)}</td><td>${thaiDate(x.expiresAt)}${x.endedAt ? `<div class="muted small">สิ้นสุดจริง ${thaiDate(x.endedAt)}</div>` : ''}</td>
        <td>${esc(CGM_PLACE[x.place] || '')}${x.appliedBy ? `<div class="muted small">${esc(x.appliedBy)}</div>` : ''}${x.lot ? `<div class="muted small">Lot ${esc(x.lot)}</div>` : ''}</td>
        <td><span class="tag ${st.cls}">${esc(st.text)}</span></td>
        <td class="small">${esc(x.note || '')}${x.summary ? `<div><b>สรุป:</b> ${esc(x.summary)}</div>` : ''}</td>
        <td class="no-print">${isNurse() ? `<button class="btn btn-sm" data-sensor="${esc(x.id)}">${x.status === 'active' ? 'จบรอบ / แก้ไข' : 'แก้ไข'}</button>` : ''}</td></tr>`; }).join('')}
      </tbody></table>` : '<div class="empty">ยังไม่มีประวัติการติดเซนเซอร์</div>';
    $$('[data-sensor]', box).forEach((b) => b.addEventListener('click', async () => {
      const x = list.find((y) => y.id === b.dataset.sensor);
      if (await sensorDialog(p, x)) loadSensors(p);
    }));
  } catch (err) { console.error(err); box.innerHTML = loadFail(err); }
}

async function loadPatientAppts(p) {
  const box = $('#apptList');
  if (!box) return;
  const from = startOfDay(new Date(Date.now() - 180 * 86400000)); const to = startOfDay(new Date(Date.now() + 400 * 86400000));
  let list = [];
  try { list = await loadAppointments(from, to, p.id); } catch (err) { console.error(err); box.innerHTML = '<div class="empty">โหลดนัดไม่สำเร็จ</div>'; return; }
  const now = startOfDay().getTime();
  const upcoming = list.filter((a) => toDate(a.startAt).getTime() >= now && a.status === 'scheduled');
  const past = list.filter((a) => !upcoming.includes(a)).reverse().slice(0, 12);
  const counted = list.filter((a) => a.status === 'attended' || a.status === 'no_show');
  const att = counted.filter((a) => a.status === 'attended').length;
  $('#apptSum').textContent = counted.length ? `มาตามนัด ${att}/${counted.length} ครั้ง (${Math.round(att / counted.length * 100)}%)` : '';
  const row = (a) => `<tr class="${isOverdue(a) ? 'row-warn' : ''}"><td style="white-space:nowrap">${esc(fmtDT(toDate(a.startAt)))}</td><td>${esc(APPT_TYPES[a.type] || a.type)}${a.note ? `<div class="muted small">${esc(a.note)}</div>` : ''}</td>
    <td>${esc(a.doctorName || '–')}</td><td>${apptStatusTag(a)}${a.statusNote ? `<div class="muted small">${esc(a.statusNote)}</div>` : ''}${a.status === 'scheduled' ? remindText(a) : ''}</td><td class="no-print" style="text-align:right">${apptActions(a)}</td></tr>`;
  box.innerHTML = list.length ? `<table><thead><tr><th>วันเวลา</th><th>ประเภท</th><th>แพทย์</th><th>สถานะ</th><th class="no-print"></th></tr></thead><tbody>
    ${upcoming.length ? `<tr class="day-row"><td colspan="5">นัดที่จะถึง</td></tr>${upcoming.map(row).join('')}` : ''}
    ${past.length ? `<tr class="day-row"><td colspan="5">นัดที่ผ่านมา</td></tr>${past.map(row).join('')}` : ''}</tbody></table>`
    : '<div class="empty">ยังไม่มีนัด</div>';
  const next = upcoming[0];
  if ($('#nextAppt')) $('#nextAppt').innerHTML = next ? `<b>นัดครั้งถัดไป:</b> ${esc(fmtDT(toDate(next.startAt)))} · ${esc(APPT_TYPES[next.type] || '')}${next.doctorName ? ` · ${esc(next.doctorName)}` : ''}` : '';
  bindApptActions(list, () => loadPatientAppts(p), box);
}

// ============================================================
// รายชื่อคนไข้
// ============================================================
// ลงทะเบียนคนไข้โดยเจ้าหน้าที่ (เช่น คนไข้ CGM ที่ใช้โปรแกรมแยก ไม่ต้องใช้แอปนี้)
async function createPatientDialog(preset = []) {
  if (!Array.isArray(preset)) preset = [];
  await loadDoctors();
  const dlg = modal('ลงทะเบียนคนไข้ (ไม่ใช้แอป)', `
    <p class="muted small">สำหรับคนไข้ที่ไม่ได้ใช้แอปบันทึกค่า เช่น คนไข้ CGM ที่ใช้โปรแกรมแยก ใช้ติดตามเคส นัดหมาย และบันทึกของพยาบาล ถ้าภายหลังคนไข้สมัครใช้แอปด้วย HN เดียวกัน ระบบจะผูกกับข้อมูลนี้ให้</p>
    <div class="grid2"><label class="field">HN<input name="hn" inputmode="numeric" maxlength="20" required></label>
      <label class="field">เบอร์โทร<input name="phone" type="tel" maxlength="20"></label></div>
    <div class="grid2"><label class="field">ชื่อ<input name="firstName" maxlength="80" required></label>
      <label class="field">นามสกุล<input name="lastName" maxlength="80" required></label></div>
    <div class="grid2"><label class="field">วันเกิด${thaiDateHtml('birthDate')}</label>
      <label class="field">เพศ<select name="gender"><option value="">ไม่ระบุ</option><option value="male">ชาย</option><option value="female">หญิง</option></select></label></div>
    <div class="grid2"><label class="field">ส่วนสูง (cm)<input name="height" inputmode="numeric" maxlength="3"></label><span></span></div>
    <div class="field">โปรแกรม${programChecksHtml(preset)}</div>
    <div data-cgm style="display:flex;flex-direction:column;gap:14px">
      <label class="field">ลิงก์หน้าคนไข้ใน LinX (https://…)<input name="linx" type="url"></label>
      <div class="grid2"><label class="field">วันที่ลงทะเบียน CGM<input name="cgmDate" type="date" value="${new Date().toISOString().slice(0, 10)}"></label><span></span></div></div>
    <div class="field">แพทย์ผู้ดูแล${doctorPickerHtml()}</div>`,
  [['ยกเลิก', 'cancel'], ['บันทึก', 'ok', 'btn-primary']]);
  bindDoctorPicker($('#modalForm'));
  bindCgmFields($('#modalForm'));
  const { action, form } = await dlg;
  if (action !== 'ok') return;
  const programs = readPrograms(form, false);
  const isCgm = programs.includes('cgm');
  const linx = isCgm ? form.linx.value.trim() : '';
  if (!form.hn.value.trim() || !form.firstName.value.trim() || !form.lastName.value.trim()) return toast('กรุณาใส่ HN ชื่อ และนามสกุล');
  if (!programs.length) return toast('เลือกโปรแกรมอย่างน้อย 1 อย่าง');
  if (linx && !/^https:\/\/.{1,500}$/.test(linx)) return toast('ลิงก์ LinX ต้องขึ้นต้นด้วย https://');
  try {
    const r = await call('createPatient', {
      patient: { hn: form.hn.value.trim(), firstName: form.firstName.value.trim(), lastName: form.lastName.value.trim(), phone: form.phone.value.trim(),
        birthDate: form.birthDate.value, gender: form.gender.value, heightCm: Number(form.height.value) || null },
      programs, metrics: [], careTeam: readDoctors(form), ...(isCgm ? { cgm: { linxUrl: linx, enrolledAt: form.cgmDate.value } } : {}),
    });
    toast('ลงทะเบียนคนไข้แล้ว');
    location.hash = `#/patient/${r.patientId}`;
  } catch (err) { toast(errMsg(err)); }
}

async function viewPatients() {
  shell('patients', `
    <div class="page-head"><div><h1>${isNurse() ? 'คนไข้' : 'คนไข้ของฉัน'}</h1><span class="sub" id="count"></span></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><input class="search" id="search" placeholder="ค้นหาชื่อ หรือ HN" aria-label="ค้นหาคนไข้">
      ${isNurse() ? '<button class="btn btn-primary" id="addPatient">+ ลงทะเบียนคนไข้ (ไม่ใช้แอป)</button>' : ''}</div></div>
    <div class="fchips" id="pFilter" role="group" aria-label="กรองตามสถานะ"></div>
    <section class="panel"><div class="table-wrap"><table><thead><tr><th>คนไข้</th><th>โปรแกรม</th><th>ความดันล่าสุด</th><th>น้ำตาลล่าสุด</th><th>บันทึกล่าสุด</th><th>นัดครั้งถัดไป</th><th>สถานะ</th></tr></thead>
    <tbody id="pBody"><tr><td colspan="6" class="empty">กำลังโหลด…</td></tr></tbody></table></div></section>`);
  let patients = [];
  try { patients = await loadPatients(); }
  catch (err) { console.error(err); $('#pBody').innerHTML = `<tr><td colspan="6">${loadFail(err)}</td></tr>`; return; }

  // โน้ตต่อคนไข้ (แสดงไอคอน 📝 ในรายชื่อ)
  const noteCount = new Map();
  // นัดครั้งถัดไปของแต่ละคน (นัดที่ยังไม่ถึง สถานะ "นัดแล้ว")
  const nextAppt = new Map(); let apptLoaded = false;
  // ตัวกรองตามสถานะ (จำค่าที่เลือกไว้ระหว่างเปิดหน้า)
  const abn = (x) => x && (x.level === 'warning' || x.level === 'critical');
  const STALE_DAYS = 3;
  const FILTERS = [
    ['all', 'ทั้งหมด', () => true],
    ['fav', '★ รายการโปรด', (p) => favSet().has(p.id)],
    ['abn', 'ค่าล่าสุดผิดปกติ', (p) => abn(p.latest?.bp) || abn(p.latest?.glucose)],
    ['stale', `ไม่ได้บันทึกเกิน ${STALE_DAYS} วัน`, (p) => p.status === 'active' && (!p.lastVitalAt || Date.now() - toDate(p.lastVitalAt).getTime() > STALE_DAYS * 86400000)],
    ['active', 'ใช้งาน (ผูก LINE)', (p) => p.status === 'active'],
    ['staff', 'ติดตามทางหลังบ้าน', (p) => p.status !== 'active' && p.source === 'staff'],
    ['nolink', 'ไม่ได้ผูก LINE', (p) => p.status !== 'active' && p.source !== 'staff'],
    ['noappt', 'ยังไม่มีนัด', (p) => apptLoaded && !nextAppt.has(p.id)],
    ['notes', '📝 มีโน้ต', (p) => noteCount.get(p.id) > 0],
  ];
  let fKey = sessionStorage.getItem('tm-pfilter') || 'all';
  if (!FILTERS.some((f) => f[0] === fKey)) fKey = 'all';
  let query_ = '';
  const apply = () => {
    if (!$('#pFilter') || !$('#pBody')) return; // ออกจากหน้านี้ไปแล้ว
    const f = FILTERS.find((x) => x[0] === fKey)[2];
    const q = query_;
    const base = q ? patients.filter((p) => fullName(p).toLowerCase().includes(q) || String(p.hn || '').includes(q)) : patients;
    $('#pFilter').innerHTML = FILTERS.map(([k, l, fn]) => {
      const n = base.filter(fn).length;
      if (k !== 'all' && k !== fKey && !n) return '';
      return `<button type="button" data-f="${k}" aria-pressed="${k === fKey}" class="${k === 'abn' && n ? 'warn' : ''}">${esc(l)} <b>${n}</b></button>`;
    }).join('');
    $$('#pFilter [data-f]').forEach((b) => b.addEventListener('click', () => { fKey = b.dataset.f; sessionStorage.setItem('tm-pfilter', fKey); apply(); }));
    const fav = favSet();
    draw(base.filter(f).sort((a, b) => (fav.has(b.id) ? 1 : 0) - (fav.has(a.id) ? 1 : 0)));
  };
  const onFav = () => { if ($('#pFilter')) apply(); };
  document.addEventListener('tm-fav', onFav);
  S.unsubs.push(() => document.removeEventListener('tm-fav', onFav));
  const draw = (list) => {
    $('#count').textContent = `${list.length} คน`;
    $('#pBody').innerHTML = list.map((p) => {
      const bp = p.latest?.bp, g = p.latest?.glucose;
      const nc = noteCount.get(p.id) || 0;
      return `<tr class="click" data-id="${p.id}">
        <td><div style="font-weight:600;display:flex;align-items:center;gap:4px">${starBtn(p.id)}${esc(fullName(p))}${nc ? ` <span class="note-ic" title="มีโน้ต ${nc} รายการ">📝 ${nc}</span>` : ''}</div><div class="muted small" style="padding-left:30px">HN ${esc(p.hn)}</div></td>
        <td>${(p.programs || []).map((x) => `<span class="tag blue">${esc(PROGRAM_TEXT[x] || x)}</span>`).join(' ')}</td>
        <td>${bp ? `<span class="tag ${bp.level}">${bp.values.sys}/${bp.values.dia} <small>mmHg</small></span>` : '<span class="muted">–</span>'}</td>
        <td>${g ? `<span class="tag ${g.level}">${g.values.mgdl} <small>mg/dL</small></span>` : '<span class="muted">–</span>'}</td>
        <td class="muted">${fmtDT(toDate(p.lastVitalAt))}</td>
        <td>${nextAppt.has(p.id) ? `<span class="appt-next${toDate(nextAppt.get(p.id).startAt).getTime() - Date.now() < 3 * 86400000 ? ' soon' : ''}">${esc(fmtDT(toDate(nextAppt.get(p.id).startAt)))}</span>` : (apptLoaded ? '<span class="muted small">ยังไม่มีนัด</span>' : '<span class="muted">…</span>')}</td>
        <td>${p.status === 'active' ? '<span class="tag normal">ใช้งาน</span>' : p.source === 'staff' ? '<span class="tag blue">ติดตามทางหลังบ้าน</span>' : '<span class="tag info">ไม่ได้ผูก LINE</span>'}</td></tr>`;
    }).join('') || '<tr><td colspan="7" class="empty">ไม่พบคนไข้</td></tr>';
    $$('tr[data-id]').forEach((tr) => tr.addEventListener('click', () => { location.hash = `#/patient/${tr.dataset.id}`; }));
  };
  apply();
  getDocs(query(collection(db, 'appointments'), where('status', '==', 'scheduled'),
    where('startAt', '>=', Timestamp.fromDate(startOfDay())))).then((snap) => {
    snap.docs.forEach((d) => { const a = d.data(); const cur = nextAppt.get(a.patientId); if (!cur || toDate(a.startAt) < toDate(cur.startAt)) nextAppt.set(a.patientId, a); });
    apptLoaded = true; apply();
  }).catch(() => { apptLoaded = true; apply(); });
  getDocs(query(collection(db, 'staffNotes'))).then((snap) => {
    snap.docs.forEach((d) => { const pid = d.data().patientId; noteCount.set(pid, (noteCount.get(pid) || 0) + 1); });
    if (noteCount.size) apply();
  }).catch(() => {});
  $('#addPatient')?.addEventListener('click', createPatientDialog);
  $('#search').addEventListener('input', (e) => { query_ = e.target.value.trim().toLowerCase(); apply(); });
}

// ============================================================
// คนไข้รายคน
// ============================================================
// สีเส้นความดัน: น้ำเงินเข้ม / ฟ้าอ่อน (ผ่านการตรวจสีสำหรับผู้ที่ตาบอดสี)
const BP_SYS = '#1D5F96', BP_DIA = '#5FB0E6';
// ระดับของแต่ละเส้น: จุดตัวบนเป็นสีส้มเฉพาะเมื่อตัวบนเกิน จุดตัวล่างเฉพาะเมื่อตัวล่างเกิน
const sysLevel = (v, t) => (v >= t.bp.sysCrit || v < t.bp.sysCritLow ? 'critical' : v >= t.bp.sysHigh || v < t.bp.sysLow ? 'warning' : 'normal');
const diaLevel = (v, t) => (v >= t.bp.diaCrit ? 'critical' : v >= t.bp.diaHigh ? 'warning' : 'normal');
const LV_COLOR = { warning: '#E08A2A', critical: '#D64545' };
function niceAxis(lo, hi) {
  if (!(hi > lo)) hi = lo + 1;
  const raw = (hi - lo) / 5;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  const step = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
  return { lo: Math.floor(lo / step + 1e-9) * step, hi: Math.ceil(hi / step - 1e-9) * step, step };
}
// valueLabels: แสดงตัวเลขเฉพาะจุดที่เกินเกณฑ์และค่าล่าสุดของแต่ละเส้น (ใช้กับกราฟความดัน)
// lines[].color / lines[].left: เส้นเกณฑ์สีตามเส้นข้อมูล พร้อมป้ายบอกด้านซ้าย
function lineChart({ title, unit, series, lines = [], yMin, yMax, start, end, W = 860, H = 240, valueLabels = false }) {
  const L = 44, R = valueLabels ? 44 : 14, T = 22, B = 28;
  const ax = niceAxis(yMin, yMax); yMin = ax.lo; yMax = ax.hi;
  const x = (t) => L + ((t - start) / Math.max(1, end - start)) * (W - L - R);
  const y = (v) => T + (1 - (v - yMin) / Math.max(1e-9, yMax - yMin)) * (H - T - B);
  const step = ax.step; const dp = step < 1 ? 1 : 0;
  let out = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="กราฟ${esc(title)} หน่วย ${esc(unit)}">`;
  out += `<text x="${L}" y="13" font-size="12" font-weight="700" fill="#4B5563">${esc(unit)}</text>`;
  for (let v = yMin; v <= yMax + 1e-9; v += step) {
    out += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="#EEF0F4"/><text x="${L - 6}" y="${y(v) + 4}" font-size="11" fill="#6B7280" text-anchor="end">${v.toFixed(dp)}</text>`;
  }
  for (const ln of lines) {
    if (ln.v < yMin || ln.v > yMax) continue;
    if (ln.color) {
      out += `<line x1="${L}" x2="${W - R}" y1="${y(ln.v)}" y2="${y(ln.v)}" stroke="${ln.color}" stroke-dasharray="5 4" stroke-width="1.3" opacity=".85"/><text x="${L + 6}" y="${y(ln.v) - 5}" font-size="11.5" fill="#34526B">${esc(ln.label)}</text>`;
      continue;
    }
    out += `<line x1="${L}" x2="${W - R}" y1="${y(ln.v)}" y2="${y(ln.v)}" stroke="#F0A04B" stroke-dasharray="6 4" stroke-width="1.4"/><text x="${W - R}" y="${y(ln.v) - 4}" font-size="11" fill="#A85A10" text-anchor="end">${esc(ln.label)}</text>`;
  }
  for (const s of series) {
    if (s.points.length > 1) out += `<polyline points="${s.points.map((p) => `${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ')}" fill="none" stroke="${s.color}" stroke-width="2.2" stroke-linejoin="round"/>`;
    for (const p of s.points) {
      const cx = x(p.t).toFixed(1); const cy = y(p.v).toFixed(1);
      const c = LV_COLOR[p.level] || s.color; const abn = !!LV_COLOR[p.level];
      if (abn) out += `<circle class="ring" cx="${cx}" cy="${cy}" r="10" fill="${c}"/>`;
      out += `<circle class="pt" data-v="${p.id}" cx="${cx}" cy="${cy}" r="${abn ? 5 : 3.4}" fill="${abn ? c : '#fff'}" stroke="${abn ? '#fff' : c}" stroke-width="2"><title>${esc(fmtDT(new Date(p.t)))} · ${esc(s.label)} ${p.v} ${esc(unit)}${abn ? ` · ${LEVEL_TEXT[p.level]}` : ''}</title></circle>`;
      if (valueLabels && abn) out += `<text x="${cx}" y="${(Number(cy) - 10).toFixed(1)}" font-size="12" font-weight="700" fill="${p.level === 'critical' ? '#A92F2F' : '#A85A10'}" text-anchor="middle" pointer-events="none">${p.v}</text>`;
    }
    const last = s.points[s.points.length - 1];
    if (valueLabels && last && !LV_COLOR[last.level]) out += `<text x="${(x(last.t) + 9).toFixed(1)}" y="${(y(last.v) + 4).toFixed(1)}" font-size="12.5" font-weight="700" fill="#1F2937" pointer-events="none">${last.v}</text>`;
  }
  for (let i = 0; i <= 4; i++) {
    const t = start + ((end - start) * i) / 4;
    out += `<text x="${x(t)}" y="${H - 8}" font-size="11" fill="#6B7280" text-anchor="${i === 0 ? 'start' : i === 4 ? 'end' : 'middle'}">${fmtDate(new Date(t))}</text>`;
  }
  const legend = `<div class="legend">${series.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.label)}</span>`).join('')}${lines.length && !lines[0].color ? '<span><i style="background:#F0A04B"></i>เกณฑ์</span>' : ''}<span><i class="abn-dot"></i>${valueLabels ? 'นอกเกณฑ์' : 'ผิดปกติ'} (คลิกจุดดูรายละเอียด)</span></div>`;
  return `${out}</svg>${legend}`;
}

// ============================================================
// รายงานสำหรับพิมพ์ / บันทึก PDF (แพทย์เปิดดูในระบบโรงพยาบาล): หัวกระดาษมีโลโก้ + ข้อมูลคนไข้ + สรุปตัวเลขสี
// ============================================================
const RP_LOGO = '<svg width="40" height="40" viewBox="0 0 48 48" fill="none" stroke="#2577B3" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M24 40S6 29.5 6 17.5A9.5 9.5 0 0 1 24 12a9.5 9.5 0 0 1 18 5.5C42 29.5 24 40 24 40z" fill="#E2F1F9"/><path d="M11 24h7l3-6 5 12 3-6h8"/></svg>';
const RP_COLORS = ['blue', 'teal', 'violet', 'orange', 'rose', 'green'];
function fillReportHead(p, docsName) {
  const box = $('#rpHead'); if (!box) return;
  const now = new Date();
  const range = ($('#rangeLabel')?.textContent || '').replace(/^แสดงข้อมูล\s*/, '') || '–';
  const team = (p.careTeam || []).map((u) => docsName.get(u)).filter(Boolean).join(', ');
  const progs = [...new Set([...metricsOf(p).map((x) => METRIC_TEXT[x]), ...(p.programs || []).filter((x) => x === 'food' || x === 'cgm').map((x) => PROGRAM_TEXT[x])])].filter(Boolean);
  const tiles = $$('#main section.panel:not([hidden]):not(.no-print)').map((sec) => {
    const title = sec.querySelector('.panel-head h2')?.childNodes[0]?.textContent?.trim();
    const sum = sec.querySelector('.panel-head [id$="Sum"]')?.textContent?.trim();
    return title && sum ? [title, sum] : null;
  }).filter(Boolean).slice(0, 6);
  const next = $('#nextAppt')?.textContent?.trim();
  box.innerHTML = `
    <div class="rp-top">
      <div class="rp-brand"><span class="rp-logo">${RP_LOGO}</span><div><b>Telemonitoring</b><small>${HOSP || 'สมิติเวช ศรีราชา'} · Telemedicine</small></div></div>
      <div class="rp-title"><b>รายงานผลการติดตามสุขภาพที่บ้าน</b><small>ช่วงข้อมูล ${esc(range)}</small><small>พิมพ์เมื่อ ${esc(fmtDT(now))}${S.staff?.name ? ` · โดย ${esc(S.staff.name)}` : ''}</small></div>
    </div>
    <div class="rp-patient">
      <div class="rp-name"><b>${esc(fullName(p))}</b><span>HN ${esc(p.hn || '–')}</span></div>
      <div class="rp-meta">
        <span><i>วันเกิด</i>${esc(fmtBirth(p.birthDate) || '–')}</span>${p.gender ? `<span><i>เพศ</i>${esc(GENDER_TEXT[p.gender] || '')}</span>` : ''}
        ${p.heightCm ? `<span><i>ส่วนสูง</i>${p.heightCm} cm</span>` : ''}<span><i>แพทย์ผู้ดูแล</i>${esc(team || '–')}</span>
        ${progs.length ? `<span><i>ติดตาม</i>${esc(progs.join(' · '))}</span>` : ''}${next ? `<span class="wide"><i>นัด</i>${esc(next.replace(/^นัดครั้งถัดไป:\s*/, ''))}</span>` : ''}
        ${RX.length ? `<span class="wide"><i>อินซูลินที่สั่ง</i>${RX.map((r) => `${esc(insulinName(r))} ${r.units} ยูนิต`).join(' · ')}</span>` : ''}
      </div>
    </div>
    ${tiles.length ? `<div class="rp-tiles">${tiles.map(([t, v], i) => `<div class="rp-tile ${RP_COLORS[i % RP_COLORS.length]}"><span>${esc(t)}</span><b>${esc(v)}</b></div>`).join('')}</div>` : ''}`;
}
function printReport(p, docsName) {
  fillReportHead(p, docsName);
  // ชื่อไฟล์ PDF เริ่มต้น: Telemonitoring_HN_ชื่อ_วันที่
  const old = document.title; const d = new Date(); const z = (x) => String(x).padStart(2, '0');
  document.title = `Telemonitoring_${p.hn || ''}_${fullName(p).replace(/\s+/g, '_')}_${d.getFullYear() + 543}${z(d.getMonth() + 1)}${z(d.getDate())}`;
  const restore = () => { document.title = old; window.removeEventListener('afterprint', restore); };
  window.addEventListener('afterprint', restore);
  window.print();
  setTimeout(restore, 3000);
}

async function viewPatient(pid) {
  shell('patients', '<div class="empty">กำลังโหลด…</div>');
  const [pSnap] = await Promise.all([getDoc(doc(db, 'patients', pid)).catch(() => null), loadDoctors().catch(() => {})]);
  if (!pSnap?.exists()) { $('#main').innerHTML = '<div class="empty">ไม่พบคนไข้ หรือไม่มีสิทธิ์ดูข้อมูลคนไข้รายนี้</div>'; return; }
  const p = { id: pid, ...pSnap.data() };
  RX = p.insulin || [];
  const t = mergeThresholds(p.thresholds);
  const docsName = new Map(S.doctors.map((d) => [d.uid, d.name]));
  const cgm = p.cgm || {};
  const metrics = metricsOf(p);
  const panel = (id, title) => `<section class="panel" id="${id}Panel" hidden><div class="panel-head"><h2>${title}</h2><span class="muted small" id="${id}Sum"></span></div><div class="panel-body chart" id="${id}Chart"></div></section>`;

  $('#main').innerHTML = `
    <header class="rp print-only" id="rpHead"></header>
    <div class="page-head">
      <div style="display:flex;gap:14px;align-items:flex-start"><img id="pAvatar" alt="" hidden style="width:64px;height:64px;border-radius:50%;object-fit:cover;flex:none"><div><h1 style="display:flex;align-items:center;gap:6px">${starBtn(p.id)}${esc(fullName(p))}</h1>
        <span class="sub">${p.lang && p.lang !== 'th' ? `<b>ใช้แอปภาษา${esc(LANG_TEXT[p.lang] || p.lang)}</b> · ` : ''}HN ${esc(p.hn)} · ${esc(fmtBirth(p.birthDate))}${p.gender ? ` · ${esc(GENDER_TEXT[p.gender] || '')}` : ''} · โทร ${esc(p.phone || '–')} ${p.heightCm ? `· สูง ${p.heightCm} cm` : ''}</span>
        <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap">${p.source === 'staff' && p.status !== 'active' ? '' : metrics.map((x) => `<span class="tag blue">${esc(METRIC_TEXT[x])}</span>`).join('')}
          ${(p.programs || []).filter((x) => x === 'food' || x === 'cgm').map((x) => `<span class="tag blue">${esc(PROGRAM_TEXT[x])}</span>`).join('')}
          ${p.status === 'active' ? '<span class="tag normal">ผูก LINE แล้ว</span>' : p.source === 'staff' ? '<span class="tag blue">ติดตามทางหลังบ้าน (ไม่ใช้แอป)</span>' : '<span class="tag info">ไม่ได้ผูก LINE</span>'}</div>
        <div class="small" id="nextAppt" data-np style="margin-top:6px"></div>
        ${RX.length ? `<div class="small" style="margin-top:6px"><b>อินซูลินที่สั่ง:</b> ${RX.map((r) => `${esc(insulinName(r))} ${r.units} ยูนิต (${esc(r.slots.map(slotLabel).join(', '))})`).join(' · ')}</div>` : ''}</div></div>
      <div class="no-print" style="display:flex;gap:8px;flex-wrap:wrap">
        ${cgm.linxUrl ? `<a class="btn" href="${esc(cgm.linxUrl)}" target="_blank" rel="noopener noreferrer">เปิดกราฟ CGM ใน LinX</a>` : ''}
        <button class="btn" id="addAppt">+ นัดหมาย</button>
        <button class="btn" id="record">บันทึกค่าแทนคนไข้</button>
        ${isNurse() ? '<button class="btn" id="importOld">นำเข้าข้อมูลเดิม</button>' : ''}
        ${isNurse() ? '<button class="btn" id="edit">แก้ไขข้อมูล</button>' : ''}
        ${S.role === 'admin' ? '<button class="btn btn-danger" id="delPatient">ลบคนไข้</button>' : ''}
        <button class="btn btn-primary" id="print">พิมพ์ / บันทึก PDF</button></div>
    </div>
    <section class="panel no-print tnotes" id="tnPanel"><div class="panel-head"><h2>📝 โน้ต</h2>
      <span style="display:flex;gap:10px;align-items:center"><span class="muted small" id="tnCount"></span><button class="btn btn-sm btn-primary" id="tnAdd">+ เพิ่มโน้ต</button></span></div>
      <div class="panel-body"><div class="tn-list" id="tnList"><span class="muted small">กำลังโหลด…</span></div></div></section>
    <div class="range-bar no-print"><div class="seg" role="group" aria-label="ช่วงเวลา">${[7, 14, 30, 90].map((d) => `<button data-days="${d}" aria-pressed="${d === 30}">${d} วัน</button>`).join('')}<button data-days="custom" aria-pressed="false">เลือกช่วงวันที่</button></div>
      <div class="range-pick" id="rangePick" hidden><span class="small">ตั้งแต่</span>${thaiDateHtml('rFrom', dateInput(new Date(Date.now() - 29 * 86400000)))}<span class="small">ถึง</span>${thaiDateHtml('rTo', dateInput(new Date()))}<button class="btn btn-primary btn-sm" id="rangeGo">ดูข้อมูล</button></div>
      <span class="muted small" id="rangeLabel"></span></div>
    <div id="vDetail" class="no-print" aria-live="polite"></div>
    <div class="rp-foot print-only" style="order:999">เอกสารนี้สร้างจากระบบ Telemonitoring · ข้อมูลผู้ป่วยเป็นความลับ ใช้เพื่อการรักษาเท่านั้น</div>
    ${panel('bp', 'ความดันโลหิต <span class="unit">mmHg</span>')}
    ${panel('pulse', 'ชีพจร <span class="unit">ครั้ง/นาที</span>')}
    <section class="panel" id="gPanel"><div class="panel-head"><h2>ตารางน้ำตาลรายวัน <span class="unit">mg/dL</span></h2>
      <span class="muted small">เป้า: ก่อนอาหาร ${t.glucose.preLow}–${t.glucose.preHigh} · หลังอาหาร &lt;${t.glucose.postHigh} · ก่อนนอน ${t.glucose.bedLow}–${t.glucose.bedHigh}</span></div>
      <div class="table-wrap" id="gTable"><div class="empty">กำลังโหลด…</div></div></section>
    <section class="panel" id="insPanel" hidden><div class="panel-head"><h2>อินซูลิน <span class="unit">ยูนิต</span></h2><span class="muted small" id="insSum"></span></div>
      <div class="table-wrap" id="insTable"></div></section>
    ${panel('spo2', 'ออกซิเจนปลายนิ้ว <span class="unit">%</span>')}
    ${panel('temp', 'อุณหภูมิ <span class="unit">°C</span>')}
    ${panel('weight', 'น้ำหนัก <span class="unit">kg</span>')}
    ${(p.programs || []).includes('food') ? `<section class="panel"><div class="panel-head"><h2>อาหารรายวัน</h2><span class="muted small" id="mSum"></span></div>
      <div class="table-wrap" id="mTable"><div class="empty">กำลังโหลด…</div></div>
      <div class="panel-body no-print" style="border-top:1px solid var(--line-2)"><h3 id="mealTitle" class="m-sub">รูปอาหาร</h3><span class="muted small no-print">คลิกแถวในตารางอาหารหรือตารางน้ำตาลเพื่อเปลี่ยนวัน</span><div class="meals" id="meals"></div></div></section>` : ''}
    ${(p.programs || []).includes('cgm') ? `<section class="panel" id="cgmPanel"><div class="panel-head"><h2>ประวัติการติดเซนเซอร์ CGM</h2>
      <span style="display:flex;gap:8px;align-items:center"><span class="muted small" id="cgmSum"></span>${isNurse() ? '<button class="btn btn-sm btn-primary no-print" id="addSensor">+ ติดเซนเซอร์รอบใหม่</button>' : ''}</span></div>
      <div class="table-wrap" id="cgmList"><div class="empty">กำลังโหลด…</div></div></section>` : ''}
    <section class="panel no-print"><div class="panel-head"><h2>นัดหมาย</h2><span class="muted small" id="apptSum"></span></div>
      <div class="table-wrap" id="apptList"><div class="empty">กำลังโหลด…</div></div></section>
    <section class="panel"><div class="panel-head"><h2>รายการที่บันทึก</h2></div>
      <div class="table-wrap"><table><thead><tr><th>เวลา</th><th>ค่า</th><th>ระดับ</th><th>ที่มา</th><th>การติดตาม</th></tr></thead><tbody id="vBody"></tbody></table></div></section>
    <div class="row">
      <section class="panel grow"><div class="panel-head"><h2>บันทึกทางการพยาบาล</h2></div>
        <div class="panel-body"><div id="notes"><span class="muted">กำลังโหลด…</span></div>
          <div class="no-print" style="display:flex;flex-direction:column;gap:8px"><textarea class="search" id="noteText" rows="3" maxlength="2000" placeholder="เพิ่มบันทึก…" aria-label="เพิ่มบันทึก"></textarea>
          <button class="btn btn-primary" id="addNote" style="align-self:flex-end">บันทึก</button></div></div></section>
      <section class="panel aside rp-hide"><div class="panel-head"><h2>ทีมดูแล</h2></div><div class="panel-body">
        <div>${(p.careTeam || []).map((u) => `<div>${esc(docsName.get(u) || (u === S.user.uid ? S.staff.name : 'แพทย์'))}</div>`).join('') || '<span class="muted">ยังไม่ได้ระบุแพทย์</span>'}</div>
        ${(p.programs || []).includes('cgm') ? `<div class="small"><b>CGM</b> · ${cgm.active === false ? 'หยุดติดตาม' : 'กำลังติดตาม'}${cgm.enrolledAt ? ` · ลงทะเบียน ${esc(cgm.enrolledAt)}` : ''}</div>` : ''}
        ${isNurse() && p.status === 'active' ? '<button class="btn btn-danger btn-sm no-print" id="unlink">ยกเลิกการผูก LINE</button>' : ''}
      </div></section>
    </div>`;

  let days = 30;
  $('#print').addEventListener('click', () => printReport(p, docsName));
  const onBeforePrint = () => fillReportHead(p, docsName);
  window.addEventListener('beforeprint', onBeforePrint);
  S.unsubs.push(() => window.removeEventListener('beforeprint', onBeforePrint));
  $('#edit')?.addEventListener('click', () => editPatient(p));
  $('#delPatient')?.addEventListener('click', () => deletePatientDialog(p));
  $('#record').addEventListener('click', () => recordForPatient(p, () => loadPatientData(p, days)));
  $('#importOld')?.addEventListener('click', () => importOldData(p, () => loadPatientData(p, days)));
  $('#addAppt').addEventListener('click', async () => { if (await apptDialog({ patient: p })) loadPatientAppts(p); });
  $('#addSensor')?.addEventListener('click', async () => { if (await sensorDialog(p)) loadSensors(p); });
  if ($('#cgmPanel')) loadSensors(p);
  $('#unlink')?.addEventListener('click', async () => {
    const { action } = await modal('ยกเลิกการผูก LINE', '<p>คนไข้จะกลับไปเห็นเมนูหลักของ OA และต้องลงทะเบียนใหม่หากต้องการใช้งานอีก ข้อมูลที่บันทึกไว้ยังอยู่ครบ</p>',
      [['ยกเลิก', 'cancel'], ['ยืนยัน', 'ok', 'btn-danger']]);
    if (action !== 'ok') return;
    try { await call('unlinkPatientLine', { patientId: pid }); toast('ยกเลิกการผูกแล้ว'); viewPatient(pid); } catch (err) { toast(errMsg(err)); }
  });
  $('#addNote').addEventListener('click', async () => {
    const text = $('#noteText').value.trim();
    if (!text) return;
    try {
      await addDoc(collection(db, 'nurseNotes'), { patientId: pid, text, authorUid: S.user.uid, authorName: S.staff.name || '', createdAt: serverTimestamp() });
      $('#noteText').value = ''; loadNotes(pid);
    } catch (err) { console.error(err); toast('บันทึกไม่สำเร็จ'); }
  });
  $$('[data-days]').forEach((b) => b.addEventListener('click', () => {
    $$('[data-days]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    const custom = b.dataset.days === 'custom';
    $('#rangePick').hidden = !custom;
    if (custom) { $$('#rangePick .thdate').forEach((x) => syncThaiDate(x.querySelector('select'))); return; }
    days = Number(b.dataset.days);
    loadPatientData(p, days);
  }));
  $('#rangeGo').addEventListener('click', () => {
    const f = $('#rangePick input[name=rFrom]').value; const tt = $('#rangePick input[name=rTo]').value;
    if (!f || !tt) return toast('กรอกวันที่ให้ครบทั้ง 2 ช่อง');
    const from = startOfDay(new Date(f + 'T00:00:00')); const to = startOfDay(new Date(tt + 'T00:00:00'));
    if (from > to) return toast('วันเริ่มต้องไม่หลังวันสิ้นสุด');
    if ((to - from) / 86400000 > 366) return toast('เลือกได้ไม่เกิน 1 ปี');
    days = { from: from.getTime(), to: to.getTime() + 86400000 - 1 };
    loadPatientData(p, days);
  });

  loadPatientData(p, days);
  loadNotes(pid);
  loadTeamNotes(pid);
  $('#tnAdd').addEventListener('click', () => teamNoteDialog(pid));
  if (p.lineUserId) getDoc(doc(db, 'avatars', 'line:' + p.lineUserId)).then((a) => {
    const src = a.exists() ? a.data().avatar : '';
    if (src && $('#pAvatar')) { $('#pAvatar').src = src; $('#pAvatar').hidden = false; }
  }).catch(() => {});
  loadPatientAppts(p);
}

function pulseLevel(v, t) {
  if (v < t.pulse.critLow || v > t.pulse.critHigh) return 'critical';
  if (v < t.pulse.low || v > t.pulse.high) return 'warning';
  return 'normal';
}

async function loadPatientData(p, days) {
  // days: จำนวนวันย้อนหลัง หรือ { from, to } (มิลลิวินาที) เมื่อเลือกช่วงวันที่เอง
  const custom = typeof days === 'object';
  const end = custom ? Math.min(days.to, Date.now()) : Date.now();
  const start = custom ? days.from : startOfDay(new Date(end - (days - 1) * 86400000)).getTime();
  const lbl = $('#rangeLabel');
  if (lbl) lbl.textContent = `แสดงข้อมูล ${fmtDate(new Date(start))} – ${fmtDate(new Date(end))}`;
  const t = mergeThresholds(p.thresholds);
  let vitals = [];
  try {
    const snap = await getDocs(query(collection(db, 'vitals'), where('patientId', '==', p.id),
      where('takenAt', '>=', Timestamp.fromMillis(start)), where('takenAt', '<=', Timestamp.fromMillis(dayEnd(end))), orderBy('takenAt', 'desc'), limit(1500)));
    vitals = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (err) { console.error(err); toast('โหลดข้อมูลไม่สำเร็จ'); return; }
  const byId = new Map(vitals.map((v) => [v.id, v]));
  const pt = (v, val, level = v.level) => ({ t: toDate(v.takenAt).getTime(), v: val, level, id: v.id });
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const pctOk = (a) => (a.length ? Math.round(a.filter((v) => v.level === 'normal').length / a.length * 100) : 0);
  const of = (type) => vitals.filter((v) => v.type === type).reverse();
  const show = (id, html, sum) => { $(`#${id}Panel`).hidden = !html; if (html) { $(`#${id}Chart`).innerHTML = html; $(`#${id}Sum`).textContent = sum; } };

  // ---- ความดัน + ชีพจร (กราฟแยก) ----
  const bp = of('bp');
  if (bp.length) {
    const sys = bp.map((v) => v.values.sys); const dia = bp.map((v) => v.values.dia);
    show('bp', lineChart({ title: 'ความดัน', unit: 'mmHg', start, end, yMin: Math.max(0, Math.min(60, ...dia) - 10), yMax: Math.max(180, ...sys) + 10,
      valueLabels: true,
      series: [{ label: 'ตัวบน', color: BP_SYS, points: bp.map((v) => pt(v, v.values.sys, sysLevel(v.values.sys, t))) },
        { label: 'ตัวล่าง', color: BP_DIA, points: bp.map((v) => pt(v, v.values.dia, diaLevel(v.values.dia, t))) }],
      lines: [{ v: t.bp.sysHigh, label: `${t.bp.sysHigh}`, color: BP_SYS }, { v: t.bp.diaHigh, label: `${t.bp.diaHigh}`, color: BP_DIA }] }),
    `เฉลี่ย ${Math.round(avg(sys))}/${Math.round(avg(dia))} mmHg · ${bp.length} ครั้ง · ในเกณฑ์ ${pctOk(bp)}%`);
    const withP = bp.filter((v) => v.values.pulse);
    const pul = withP.map((v) => v.values.pulse);
    show('pulse', withP.length ? lineChart({ title: 'ชีพจร', unit: 'ครั้ง/นาที', start, end, H: 200,
      yMin: Math.max(0, Math.min(t.pulse.low, ...pul) - 10), yMax: Math.max(t.pulse.high, ...pul) + 10,
      series: [{ label: 'ชีพจร', color: '#B4572E', points: withP.map((v) => pt(v, v.values.pulse, pulseLevel(v.values.pulse, t))) }],
      lines: [{ v: t.pulse.high, label: `${t.pulse.high}` }, { v: t.pulse.low, label: `${t.pulse.low}` }] }) : '',
    `เฉลี่ย ${Math.round(avg(pul))} ครั้ง/นาที · ต่ำสุด ${pul.length ? Math.min(...pul) : '–'} · สูงสุด ${pul.length ? Math.max(...pul) : '–'}`);
  } else { show('bp', ''); show('pulse', ''); }

  // ---- ออกซิเจน / อุณหภูมิ / น้ำหนัก ----
  const sp = of('spo2');
  show('spo2', sp.length ? lineChart({ title: 'ออกซิเจน', unit: '%', start, end, H: 200, yMin: Math.min(85, ...sp.map((v) => v.values.pct)) - 2, yMax: 100,
    series: [{ label: 'SpO2', color: '#2D7FE0', points: sp.map((v) => pt(v, v.values.pct)) }], lines: [{ v: t.spo2.warn, label: `${t.spo2.warn}%` }, { v: t.spo2.crit, label: `${t.spo2.crit}%` }] }) : '',
  sp.length ? `ต่ำสุด ${Math.min(...sp.map((v) => v.values.pct))}% · เฉลี่ย ${Math.round(avg(sp.map((v) => v.values.pct)))}% · ${sp.length} ครั้ง` : '');
  const tp = of('temp');
  show('temp', tp.length ? lineChart({ title: 'อุณหภูมิ', unit: '°C', start, end, H: 200, yMin: Math.min(35, ...tp.map((v) => Math.floor(v.values.c))), yMax: Math.max(39.5, ...tp.map((v) => Math.ceil(v.values.c))),
    series: [{ label: 'อุณหภูมิ', color: '#B4572E', points: tp.map((v) => pt(v, v.values.c)) }], lines: [{ v: t.temp.feverWarn, label: `มีไข้ ${t.temp.feverWarn}` }, { v: t.temp.feverCrit, label: `${t.temp.feverCrit}` }] }) : '',
  tp.length ? `สูงสุด ${Math.max(...tp.map((v) => v.values.c))} °C · มีไข้ ${tp.filter((v) => v.level !== 'normal').length} ครั้ง` : '');
  const wt = of('weight');
  if (wt.length) {
    const kg = wt.map((v) => v.values.kg); const diff = Math.round((kg[kg.length - 1] - kg[0]) * 10) / 10;
    show('weight', lineChart({ title: 'น้ำหนัก', unit: 'kg', start, end, H: 200, yMin: Math.floor(Math.min(...kg) - 2), yMax: Math.ceil(Math.max(...kg) + 2),
      series: [{ label: 'น้ำหนัก', color: '#4A5A78', points: wt.map((v) => pt(v, v.values.kg)) }] }),
    `ล่าสุด ${kg[kg.length - 1]} kg · เปลี่ยนแปลง ${diff > 0 ? '+' : ''}${diff} kg`);
  } else show('weight', '');

  // ---- อินซูลิน ----
  const ins = vitals.filter((v) => v.type === 'insulin');
  $('#insPanel').hidden = !ins.length && !metricsOf(p).includes('insulin');
  if (!$('#insPanel').hidden) {
    const icols = INSULIN_SLOTS.map((x) => x.id);
    const idays = new Map();
    for (const v of ins) { const d = toDate(v.takenAt); const k = dayKey(d); if (!idays.has(k)) idays.set(k, { date: startOfDay(d), cells: {} }); (idays.get(k).cells[v.context] ||= []).push(v); }
    const icell = (list) => (list?.length ? `<td>${list.map((v) => `<span class="ins ${v.level}" data-v="${v.id}" title="${esc((v.reasons || []).join(' · '))}">${v.values.missed ? 'ไม่ได้ฉีด' : v.values.units}</span>`).join(' ')}</td>` : '<td class="na">–</td>');
    const mismatch = ins.filter((v) => v.level !== 'normal').length;
    $('#insSum').textContent = `${ins.length} ครั้ง · ไม่ตรงที่สั่ง/ไม่ได้ฉีด ${mismatch} ครั้ง`;
    $('#insTable').innerHTML = ins.length ? `<table class="g7"><thead><tr><th>วันที่</th>${INSULIN_SLOTS.map((x) => `<th>${esc(x.label)}</th>`).join('')}</tr></thead><tbody>
      ${[...idays.values()].sort((a, b) => b.date - a.date).slice(0, 14).map((r) => `<tr><td style="font-weight:600">${esc(r.date.toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short' }))}</td>${icols.map((c) => icell(r.cells[c])).join('')}</tr>`).join('')}
      </tbody></table><p class="muted small" style="padding:8px 4px 0">สีส้ม = ไม่ตรงกับที่แพทย์สั่ง หรือไม่ได้ฉีด (ระบบแจ้งพยาบาลทุกครั้ง) · ชี้ที่ตัวเลขเพื่อดูเหตุผล</p>` : '<div class="empty">ยังไม่มีการบันทึกอินซูลินในช่วงนี้</div>';
  }

  // ---- ตารางน้ำตาล (แสดงสูงสุด 14 วันล่าสุด) ----
  const glu = vitals.filter((v) => v.type === 'glucose');
  $('#gPanel').hidden = !glu.length && !metricsOf(p).includes('glucose');
  const cols = ['wakeup', 'pre_breakfast', 'post_breakfast', 'pre_lunch', 'post_lunch', 'pre_dinner', 'post_dinner', 'bedtime'];
  const byDay = new Map();
  for (const v of glu) {
    const d = toDate(v.takenAt); const k = dayKey(d);
    if (!byDay.has(k)) byDay.set(k, { date: startOfDay(d), slots: {}, other: [] });
    const row = byDay.get(k);
    if (cols.includes(v.context)) { if (!row.slots[v.context]) row.slots[v.context] = v; } else row.other.push(v);
  }
  const cell = (v) => {
    if (!v) return '<td class="na">–</td>';
    return `<td class="${v.level === 'critical' ? 'crit' : v.level === 'warning' ? 'hi' : ''}" data-v="${v.id}">${v.values.mgdl}</td>`;
  };
  const rows = [...byDay.values()].sort((a, b) => b.date - a.date).slice(0, 14);
  // สรุปแยกจากตาราง: สูงสุด / ต่ำสุด / เฉลี่ย / จำนวนครั้ง ต่อช่วงเวลา (คิดจากทุกค่าในช่วงที่เลือก)
  const colVals = (c) => (c === '__other' ? glu.filter((v) => !cols.includes(v.context)) : glu.filter((v) => v.context === c)).map((v) => v.values.mgdl);
  const STATS = [['สูงสุด', (a) => Math.max(...a)], ['ต่ำสุด', (a) => Math.min(...a)], ['เฉลี่ย', (a) => Math.round(a.reduce((x, y) => x + y, 0) / a.length)], ['จำนวนครั้ง', (a) => a.length]];
  const sumRows = STATS.map(([label, fn], i) => `<tr class="gsum${i === 0 ? ' first' : ''}"><td>${label}</td>${[...cols, '__other'].map((c) => { const a = colVals(c); return `<td>${a.length ? fn(a) : '–'}</td>`; }).join('')}</tr>`).join('');
  $('#gTable').innerHTML = rows.length ? `<table class="g7"><thead>
    <tr><th rowspan="2">วันที่</th><th rowspan="2">ตื่นนอน</th><th colspan="2">เช้า</th><th colspan="2">กลางวัน</th><th colspan="2">เย็น</th><th rowspan="2">ก่อนนอน</th><th rowspan="2">อื่นๆ</th></tr>
    <tr><th>ก่อน</th><th>หลัง</th><th>ก่อน</th><th>หลัง</th><th>ก่อน</th><th>หลัง</th></tr></thead><tbody>
    ${rows.map((r) => `<tr class="click" data-day="${r.date.getTime()}"><td style="font-weight:600">${esc(r.date.toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short' }))}</td>
      ${cols.map((c) => cell(r.slots[c])).join('')}
      <td>${r.other.map((v) => `<span class="${v.level !== 'normal' ? 'tag ' + v.level : ''}" title="${esc(slotLabel(v.context))}">${v.values.mgdl}</span>`).join(' ') || '<span class="muted">–</span>'}</td></tr>`).join('')}
    </tbody>
    <tbody class="gsum-body"><tr class="gsum-gap"><td colspan="${cols.length + 2}"></td></tr>
    <tr class="gsum-head"><td colspan="${cols.length + 2}">สรุปช่วงที่เลือก (${glu.length} ครั้ง)</td></tr>${sumRows}</tbody></table>` : '<div class="empty">ไม่มีข้อมูลน้ำตาลในช่วงนี้</div>';

  if ((p.programs || []).includes('food')) {
    loadMealTable(p, start, glu, t, end).then((mealDays) => {
      const latestDay = [mealDays[0], rows[0]?.date].filter(Boolean).sort((a, b) => b - a)[0] || startOfDay();
      loadMeals(p, latestDay, glu);
      $$('tr[data-day]').forEach((tr) => tr.addEventListener('click', () => loadMeals(p, new Date(Number(tr.dataset.day)), glu)));
    });
  }

  // ---- คลิกจุดบนกราฟ / ช่องในตาราง → แสดงรายละเอียด ----
  const staffName = new Map(S.doctors.map((d) => [d.uid, d.name]));
  const showDetail = (id) => {
    const v = byId.get(id); if (!v) return;
    $$('.pt').forEach((c) => c.classList.toggle('sel', c.dataset.v === id));
    $('#vDetail').innerHTML = `<div class="detail lv-${v.level}"><div><b>${fmtDT(toDate(v.takenAt))}</b> · ${esc(VITAL_TYPES[v.type]?.label || '')}</div>
      <div>${vitalText(v)} <span class="tag ${v.level}">${LEVEL_TEXT[v.level] || ''}</span> ${(v.reasons || []).length ? `<span class="small">${esc(v.reasons.join(' · '))}</span>` : ''}</div>
      <div class="muted small">${esc(SOURCE_TEXT[v.source] || '')}${v.note ? ` · ${esc(v.note)}` : ''}${v.ackAt ? ` · รับทราบ ${fmtDT(toDate(v.ackAt))}${v.ackNote ? ` (${esc(v.ackNote)})` : ''}` : v.needsAck ? ' · รอรับทราบ' : ''}</div>
      <button class="btn btn-sm" id="closeDetail">ปิด</button></div>`;
    $('#closeDetail').addEventListener('click', () => { $('#vDetail').innerHTML = ''; $$('.pt').forEach((c) => c.classList.remove('sel')); });
  };
  $$('[data-v]').forEach((el) => el.addEventListener('click', (e) => { e.stopPropagation(); showDetail(el.dataset.v); }));

  // ---- รายการทั้งหมด ----
  $('#vBody').innerHTML = vitals.slice(0, 150).map((v) => `<tr>
    <td class="muted">${fmtDT(toDate(v.takenAt))}</td><td>${vitalText(v)}${v.note ? `<div class="muted small">${esc(v.note)}</div>` : ''}</td>
    <td>${v.level ? `<span class="tag ${v.level}">${LEVEL_TEXT[v.level]}</span>${(v.reasons || []).length ? `<div class="small muted">${esc(v.reasons.join(' · '))}</div>` : ''}` : '<span class="muted small">กำลังประเมิน</span>'}</td>
    <td class="muted small">${esc(SOURCE_TEXT[v.source] || v.source || '')}${v.source === 'staff' && v.enteredBy ? `<div>${esc(v.enteredBy === S.user.uid ? 'คุณ' : staffName.get(v.enteredBy) || '')}</div>` : ''}</td>
    <td class="small">${v.needsAck ? `<span class="tag critical">รอรับทราบ</span>${isNurse() ? ` <button class="btn btn-sm" data-ack2="${v.id}">รับทราบ</button>` : ''}` : v.ackAt ? `รับทราบ ${fmtDT(toDate(v.ackAt))}${v.ackBy === S.user.uid ? ' (คุณ)' : staffName.get(v.ackBy) ? ` (${esc(staffName.get(v.ackBy))})` : ''}${v.ackNote ? `<div class="muted">${esc(v.ackNote)}</div>` : ''}` : ''}</td></tr>`).join('')
    || '<tr><td colspan="5" class="empty">ไม่มีข้อมูลในช่วงนี้</td></tr>';
  $$('[data-ack2]').forEach((b) => b.addEventListener('click', async () => { await ackVital(b.dataset.ack2); loadPatientData(p, days); }));
}

// ---------- เจ้าหน้าที่บันทึกค่าแทนคนไข้ (เช่น คนไข้โทรแจ้ง หรือวัดที่โรงพยาบาล) ----------
const RECORD_FIELDS = {
  bp: [['sys', 'ตัวบน', 'mmHg', 50, 300], ['dia', 'ตัวล่าง', 'mmHg', 30, 200], ['pulse', 'ชีพจร', 'ครั้ง/นาที', 20, 250]],
  glucose: [['mgdl', 'น้ำตาล', 'mg/dL', 10, 800]],
  weight: [['kg', 'น้ำหนัก', 'kg', 20, 300]],
  temp: [['c', 'อุณหภูมิ', '°C', 30, 45]],
  spo2: [['pct', 'ออกซิเจน', '%', 50, 100], ['pulse', 'ชีพจร (ไม่บังคับ)', 'ครั้ง/นาที', 20, 250, true]],
  insulin: [['units', 'จำนวน', 'ยูนิต', 0, 200]],
};

async function recordForPatient(p, done) {
  const local = (d = new Date()) => { const z = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}T${z(d.getHours())}:${z(d.getMinutes())}`; };
  const typeOpts = METRICS.map((k) => `<option value="${k}">${esc(METRIC_TEXT[k])}</option>`).join('');
  const fieldsHtml = (type) => `<div class="grid3">${RECORD_FIELDS[type].map(([id, label, unit]) => `<label class="field">${label} <span class="muted small">(${unit})</span><input name="f_${id}" inputmode="decimal" autocomplete="off"></label>`).join('')}</div>
    ${type === 'glucose' ? `<label class="field">ช่วงเวลา<select name="ctx">${GLUCOSE_SLOTS.map((x) => `<option value="${x.id}">${esc(x.label)}</option>`).join('')}</select></label>` : ''}
    ${type === 'insulin' ? `<div class="grid2"><label class="field">ยา<select name="drug">${(p.insulin || []).map((r) => `<option value="${esc(r.id)}">${esc(insulinName(r))} (${r.units} ยูนิต)</option>`).join('')}<option value="other">ยาอื่น / ไม่อยู่ในรายการ</option></select></label>
      <label class="field">ช่วงเวลา<select name="ctx">${INSULIN_SLOTS.map((x) => `<option value="${x.id}">${esc(x.label)}</option>`).join('')}</select></label></div>
      <label class="checks"><label><input type="checkbox" name="missed">ไม่ได้ฉีด / ลืมฉีด</label></label>` : ''}`;
  const dlgP = modal(`บันทึกค่าแทน ${fullName(p)}`, `
    <label class="field">ประเภทค่า<select name="type" id="recType">${typeOpts}</select></label>
    <div id="recFields">${fieldsHtml('bp')}</div>
    <label class="field">เวลาที่วัด<input name="takenAt" type="datetime-local" value="${local()}" max="${local()}"></label>
    <label class="field">หมายเหตุ (ไม่บังคับ)<input name="note" maxlength="300" placeholder="เช่น คนไข้โทรแจ้ง / วัดที่โรงพยาบาล"></label>
    <p class="muted small">บันทึกในชื่อของคุณ ที่มา "เจ้าหน้าที่บันทึกแทน" · ย้อนหลังได้ไม่เกิน 30 วัน</p>`,
  [['ยกเลิก', 'cancel'], ['บันทึก', 'ok', 'btn-primary']]);
  $('#recType').addEventListener('change', (e) => { $('#recFields').innerHTML = fieldsHtml(e.target.value); });
  const { action, form } = await dlgP;
  if (action !== 'ok') return;
  const type = form.type.value;
  try {
    const values = {};
    for (const [id, label, unit, lo, hi, optional] of RECORD_FIELDS[type]) {
      const raw = form[`f_${id}`].value.trim().replace(',', '.');
      if (!raw && (optional || (type === 'insulin' && form.missed?.checked))) continue;
      const n = Number(raw);
      if (!raw || !Number.isFinite(n) || n < lo || n > hi) throw new Error(`กรุณาตรวจสอบ${label} (${lo}–${hi} ${unit})`);
      values[id] = Math.round(n * 10) / 10;
    }
    if (type === 'bp' && values.sys <= values.dia) throw new Error('ตัวบนต้องมากกว่าตัวล่าง');
    if (type === 'insulin') { values.drugId = form.drug.value; if (form.missed.checked) { values.missed = true; values.units = 0; } }
    const takenAt = new Date(form.takenAt.value || Date.now());
    if (Number.isNaN(takenAt.getTime()) || takenAt.getTime() > Date.now() + 5 * 60000) throw new Error('เวลาที่วัดต้องไม่เกินเวลาปัจจุบัน');
    const note = form.note.value.trim();
    await addDoc(collection(db, 'vitals'), {
      patientId: p.id, type, values, ...(form.ctx ? { context: form.ctx.value } : {}),
      takenAt: Timestamp.fromDate(takenAt), source: 'staff', ...(note ? { note } : {}), createdAt: serverTimestamp(), enteredBy: S.user.uid,
    });
    toast('บันทึกแล้ว');
    done?.();
  } catch (err) { toast(errMsg(err)); }
}

// ---------- นำเข้าข้อมูลเดิม: คัดลอกตารางจากระบบเดิมแล้ววาง ----------
// น้ำตาล: ลำดับคอลัมน์ในตารางเดิม (หลังคอลัมน์วันที่)
const OLD_GLU_COLS = ['wakeup', 'pre_breakfast', 'post_breakfast', 'pre_lunch', 'post_lunch', 'pre_dinner', 'post_dinner', 'bedtime', 'other', '__insulin'];
// เดาช่วงเวลาน้ำตาลจากเวลาที่วัด (ใช้เมื่อวางแล้วไม่มีช่องว่างแยกคอลัมน์)
function guessGluSlot(d) {
  const m = d.getHours() * 60 + d.getMinutes();
  if (m >= 300 && m < 510) return 'pre_breakfast';
  if (m >= 510 && m < 660) return 'post_breakfast';
  if (m >= 660 && m < 780) return 'pre_lunch';
  if (m >= 780 && m < 1020) return 'post_lunch';
  if (m >= 1020 && m < 1170) return 'pre_dinner';
  if (m >= 1170 && m < 1320) return 'post_dinner';
  return 'bedtime';
}
const isNumCell = (c) => /^\s*\d{1,3}(\.\d)?\s*$/.test(c);

/** แปลงข้อความที่วางเป็นรายการค่า: [{takenAt, values, context, note, guessed, error}] */
function parseOldTable(text, type) {
  const src = String(text || '').replace(/\r/g, '').replace(/\u00a0/g, ' ');
  const re = /(\d{1,2})\/(\d{1,2})\/(\d{4})[ \t\n]*(\d{1,2})[:.](\d{2})/g;
  const marks = [];
  let m;
  while ((m = re.exec(src))) marks.push({ m, start: m.index, end: re.lastIndex });
  const stop = /(Items per page|Highest|Lowest|Average|\bSD\b|รายละเอียดการตรวจวัด|วันที่\s|Wakeup|Morning|ตื่นนอน)/;
  return marks.map((k, i) => {
    let seg = src.slice(k.end, i + 1 < marks.length ? marks[i + 1].start : src.length);
    const cut = seg.search(stop);
    if (cut >= 0) seg = seg.slice(0, cut);
    let [, dd, mm, yy, hh, mi] = k.m.map(Number);
    if (yy > 2400) yy -= 543; // พ.ศ. → ค.ศ.
    const at = new Date(yy, mm - 1, dd, hh, mi);
    const row = { takenAt: at, values: null, context: null, note: '', guessed: false, error: '' };
    if (Number.isNaN(at.getTime()) || dd > 31 || mm > 12) { row.error = 'วันที่ไม่ถูกต้อง'; return row; }
    // แยกคอลัมน์ด้วย Tab ถ้ามี (คัดลอกจากตาราง/Excel) ไม่งั้นแยกด้วยช่องว่าง
    const tabbed = seg.includes('\t');
    const cells = tabbed ? seg.replace(/^[ \t]*\t/, '').split('\t') : seg.trim().split(/\s+/);
    const nums = cells.filter(isNumCell).map(Number);
    const texts = cells.map((c) => c.trim()).filter((c) => c && !isNumCell(c));
    row.note = texts.join(' ').replace(/\s+/g, ' ').slice(0, 300);
    if (type === 'bp') {
      let trio = nums.slice(0, 3);
      if (tabbed) { // ใช้ 3 คอลัมน์ติดกันของช่วงเวลานั้น (SYS DIA Pulse) ไม่ปนกับค่าเฉลี่ย
        const i = cells.findIndex(isNumCell);
        trio = i < 0 ? [] : cells.slice(i, i + 3).filter(isNumCell).map(Number);
      }
      if (trio.length < 3) { row.error = trio.length ? 'ไม่มีชีพจร' : 'ไม่พบค่า'; return row; }
      const [sys, dia, pulse] = trio;
      row.values = { sys, dia, pulse };
      if (!(sys >= 50 && sys <= 300 && dia >= 30 && dia <= 200 && sys > dia && pulse >= 20 && pulse <= 250)) row.error = 'ค่าอยู่นอกช่วง';
      return row;
    }
    // น้ำตาล
    let col = -1;
    if (tabbed) {
      const parts = seg.split('\t');
      // ช่องแรกหลังวันที่อาจว่าง (ตัวคั่นระหว่างวันที่กับคอลัมน์ตื่นนอน)
      const first = parts[0].trim() === '' ? parts.slice(1) : parts;
      col = first.findIndex(isNumCell);
      if (col >= 0) {
        if (OLD_GLU_COLS[col] === '__insulin') { row.error = 'เป็นค่าอินซูลิน (ข้าม)'; return row; }
        row.context = OLD_GLU_COLS[col] || null;
      }
    }
    if (!nums.length) { row.error = 'ไม่พบค่า'; return row; }
    const mgdl = nums[0];
    row.values = { mgdl };
    if (!row.context) { row.context = guessGluSlot(at); row.guessed = true; }
    if (!(mgdl >= 10 && mgdl <= 800)) row.error = 'ค่าอยู่นอกช่วง';
    return row;
  });
}

async function importOldData(p, done) {
  const dlg = modal(`นำเข้าข้อมูลเดิม · ${fullName(p)}`, `
    <div class="field">ชนิดข้อมูล<div class="checks">
      <label><input type="radio" name="itype" value="bp" checked>ความดัน</label>
      <label><input type="radio" name="itype" value="glucose">น้ำตาล</label></div></div>
    <label class="field">วางตารางที่คัดลอกจากระบบเดิม
      <textarea name="raw" rows="10" placeholder="ในระบบเดิม ลากคลุมตารางตั้งแต่วันที่แถวแรกถึงแถวสุดท้าย กด Ctrl+C แล้วกด Ctrl+V ที่นี่ (วางต่อกันหลายหน้าได้)"></textarea></label>
    <p class="muted small">ระบบอ่านวันที่ เวลา ค่า และ Remark (เก็บเป็นหมายเหตุ) ให้ดูก่อนยืนยัน · แถวที่เคยนำเข้าแล้วจะถูกข้าม · ไม่ส่งแจ้งเตือนถึงคนไข้หรือพยาบาล</p>`,
  [['ยกเลิก', 'cancel'], ['ดู / ลบข้อมูลที่นำเข้าแล้ว', 'batches'], ['อ่านข้อมูล', 'ok', 'btn-primary']]);
  const { action, form } = await dlg;
  if (action === 'batches') { importBatchesDialog(p, done); return; }
  if (action !== 'ok') return;
  const type = form.itype.value;
  const rows = parseOldTable(form.raw.value, type);
  if (!rows.length) { toast('ไม่พบวันที่ในข้อความที่วาง (รูปแบบ วว/ดด/ปปปป ชม:นาที)'); return; }
  const okRows = rows.filter((r) => !r.error).length;
  const slotSel = (r, i) => `<select data-slot="${i}">${GLUCOSE_SLOTS.map((x) => `<option value="${x.id}" ${x.id === r.context ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select>${r.guessed ? ' <span class="tag warning" title="เดาจากเวลา กรุณาตรวจ">เดา</span>' : ''}`;
  const val = (r) => (!r.values ? '–' : type === 'bp' ? `${r.values.sys}/${r.values.dia} · ชีพจร ${r.values.pulse}` : `${r.values.mgdl} mg/dL`);
  const guessed = rows.filter((r) => r.guessed && !r.error).length;
  const prev = modal(`ตรวจข้อมูลก่อนนำเข้า · ${type === 'bp' ? 'ความดัน' : 'น้ำตาล'}`, `
    <p class="small">พบ <b>${rows.length}</b> แถว · นำเข้าได้ <b>${okRows}</b> แถว${rows.length - okRows ? ` · ข้าม <b>${rows.length - okRows}</b> แถว` : ''}</p>
    ${guessed ? `<p class="small" style="color:#A85A12">มี ${guessed} แถวที่ระบบเดาช่วงเวลาจากเวลาที่วัด (ป้าย "เดา") กรุณาตรวจ/แก้ให้ตรงกับระบบเดิม</p>` : ''}
    <div style="max-height:52vh;overflow:auto;border:1px solid var(--line);border-radius:10px">
    <table><thead><tr><th><input type="checkbox" id="impAll" checked aria-label="เลือกทั้งหมด"></th><th>วันเวลา</th><th>ค่า</th>${type === 'glucose' ? '<th>ช่วงเวลา</th>' : ''}<th>หมายเหตุ</th></tr></thead><tbody>
    ${rows.map((r, i) => `<tr${r.error ? ' style="opacity:.55"' : ''}><td><input type="checkbox" data-pick="${i}" ${r.error ? 'disabled' : 'checked'}></td>
      <td style="white-space:nowrap">${esc(fmtDT(r.takenAt))}</td><td style="white-space:nowrap">${esc(val(r))}${r.error ? `<div class="small" style="color:#B3302D">${esc(r.error)}</div>` : ''}</td>
      ${type === 'glucose' ? `<td>${r.error ? '' : slotSel(r, i)}</td>` : ''}<td class="small">${esc(r.note)}</td></tr>`).join('')}
    </tbody></table></div>`,
  [['ยกเลิก', 'cancel'], ['นำเข้า', 'ok', 'btn-primary']]);
  document.getElementById('impAll')?.addEventListener('change', (e) => $$('[data-pick]:not([disabled])').forEach((c) => { c.checked = e.target.checked; }));
  const res = await prev;
  // หน้าต่างปิดแล้วแต่ฟอร์มยังอยู่ อ่านแถวที่เลือกได้
  const picked = new Map();
  $$('#modalForm [data-pick]').forEach((c) => { if (c.checked && !c.disabled) picked.set(Number(c.dataset.pick), $(`#modalForm [data-slot="${c.dataset.pick}"]`)?.value || null); });
  if (res.action !== 'ok') return;
  const payload = [...picked.entries()].map(([i, slot]) => {
    const r = rows[i];
    return { type, values: r.values, takenAt: r.takenAt.getTime(), ...(type === 'glucose' ? { context: slot || r.context } : {}), ...(r.note ? { note: r.note } : {}) };
  });
  if (!payload.length) { toast('ไม่ได้เลือกแถวใด'); return; }
  try {
    toast(`กำลังนำเข้า ${payload.length} แถว…`);
    let added = 0; let dupes = 0;
    for (let k = 0; k < payload.length; k += 500) {
      const r = await call('importVitals', { patientId: p.id, rows: payload.slice(k, k + 500) });
      added += r.added; dupes += r.duplicates;
    }
    toast(`นำเข้าแล้ว ${added} แถว${dupes ? ` · ข้ามที่ซ้ำ ${dupes} แถว` : ''}`);
    done?.();
  } catch (err) { toast(errMsg(err)); }
}

// รอบที่นำเข้าแล้ว: ลบทั้งรอบได้ (เช่น นำเข้าผิดคน)
async function importBatchesDialog(p, done) {
  let res;
  try { res = await call('importBatches', { patientId: p.id }); } catch (err) { toast(errMsg(err)); return; }
  const TYPE = { bp: 'ความดัน', glucose: 'น้ำตาล' };
  const d = (ms) => (ms && isFinite(ms) ? fmtDate(new Date(ms)) : '–');
  const list = res.batches;
  const { action, form } = await modal(`ข้อมูลที่นำเข้าแล้ว · ${fullName(p)}`, list.length ? `
    <p class="small">เลือกรอบที่ต้องการลบ (เช่น นำเข้าผิดคน) · ลบเฉพาะค่าที่นำเข้าจากระบบเดิม ค่าที่คนไข้หรือเจ้าหน้าที่บันทึกเองไม่ถูกลบ</p>
    <table><thead><tr><th></th><th>นำเข้าเมื่อ</th><th>ชนิด</th><th>จำนวน</th><th>ช่วงวันที่วัด</th><th>โดย</th></tr></thead><tbody>
    ${list.map((b, i) => `<tr><td><input type="radio" name="batch" value="${esc(b.importId)}" ${i === 0 ? 'checked' : ''} aria-label="เลือกรอบนี้"></td>
      <td>${b.importId === 'legacy' ? '<span class="muted">ก่อนมีระบบแยกรอบ</span>' : esc(b.at ? fmtDT(new Date(b.at)) : '–')}</td>
      <td>${esc(b.types.map((t) => TYPE[t] || t).join(', '))}</td><td><b>${b.count}</b> ค่า</td><td>${d(b.first)} – ${d(b.last)}</td><td>${esc(b.byName || '–')}</td></tr>`).join('')}
    </tbody></table>` : '<p class="empty">ยังไม่มีข้อมูลที่นำเข้าจากระบบเดิม</p>',
  list.length ? [['ปิด', 'cancel'], ['ลบรอบที่เลือก', 'ok', 'btn-danger']] : [['ปิด', 'cancel']]);
  if (action !== 'ok') return;
  const id = form.batch?.value || [...form.querySelectorAll('input[name=batch]')].find((x) => x.checked)?.value;
  const b = list.find((x) => x.importId === id);
  if (!b) return;
  const ok = await modal('ยืนยันการลบ', `<p>ลบค่าที่นำเข้า <b>${b.count}</b> ค่า (${esc(b.types.map((t) => TYPE[t] || t).join(', '))}) ของ <b>${esc(fullName(p))}</b> ?</p><p class="small muted">ลบแล้วกู้คืนไม่ได้ ถ้าต้องการ นำเข้าใหม่ให้ถูกคนได้ภายหลัง</p>`,
    [['ยกเลิก', 'cancel'], ['ลบ', 'ok', 'btn-danger']]);
  if (ok.action !== 'ok') return;
  try {
    const r = await call('importBatches', { patientId: p.id, op: 'undo', importId: b.importId });
    toast(`ลบข้อมูลนำเข้าแล้ว ${r.removed} ค่า`);
    done?.();
  } catch (err) { toast(errMsg(err)); }
}

// ตารางอาหารรายวัน (ข้อความ) วันละ 1 แถว: เวลา + คำบรรยาย + น้ำตาลก่อน→หลังมื้อนั้น
// ปัดเวลาสิ้นสุดเป็นสิ้นวัน: เงื่อนไขค้นหาเหมือนเดิมตลอดวัน เซิร์ฟเวอร์จึงใช้ผลที่แคชไว้ได้ (เร็วขึ้น)
function dayEnd(ms) { return startOfDay(new Date(ms)).getTime() + 86400000 - 1; }
async function loadMealTable(p, start, glu, t, end = Date.now()) {
  const box = $('#mTable');
  let meals = [];
  try {
    const snap = await getDocs(query(collection(db, 'meals'), where('patientId', '==', p.id),
      where('eatenAt', '>=', Timestamp.fromMillis(start)), where('eatenAt', '<=', Timestamp.fromMillis(dayEnd(end))), orderBy('eatenAt', 'desc'), limit(500)));
    meals = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (err) { console.error(err); if (box) box.innerHTML = loadFail(err); return []; }
  const days = new Map();
  for (const m of meals) {
    const d = toDate(m.eatenAt); const k = dayKey(d);
    if (!days.has(k)) days.set(k, { date: startOfDay(d), cells: {} });
    (days.get(k).cells[m.meal] ||= []).push(m);
  }
  const list = [...days.values()].sort((a, b) => b.date - a.date);
  const gFor = (date, ctx) => glu.find((v) => v.context === ctx && dayKey(toDate(v.takenAt)) === dayKey(date));
  const cell = (r, meal) => {
    const ms = (r.cells[meal] || []).slice().sort((a, b) => toDate(a.eatenAt) - toDate(b.eatenAt));
    if (!ms.length) return '<td class="na">–</td>';
    const pre = meal !== 'snack' ? gFor(r.date, `pre_${meal}`) : null;
    const post = meal !== 'snack' ? gFor(r.date, `post_${meal}`) : null;
    const hi = post && post.values.mgdl > t.glucose.postHigh;
    return `<td class="mcell">${ms.map((m) => `<div><b>${esc(fmtTime(toDate(m.eatenAt)))}</b> ${m.caption ? esc(m.caption) : '<span class="muted">(มีรูป ไม่มีคำบรรยาย)</span>'}</div>`).join('')}
      ${pre || post ? `<div class="mg ${hi ? 'hi' : ''}">น้ำตาล ${pre ? pre.values.mgdl : '–'} → ${post ? post.values.mgdl : '–'}</div>` : ''}</td>`;
  };
  if (box) {
    box.innerHTML = list.length ? `<table class="mtab"><thead><tr><th>วันที่</th>${MEALS.map((m) => `<th>${esc(m.label)}</th>`).join('')}</tr></thead><tbody>
      ${list.map((r) => `<tr class="click" data-day="${r.date.getTime()}"><td style="font-weight:600;white-space:nowrap">${esc(r.date.toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short' }))}</td>${MEALS.map((m) => cell(r, m.id)).join('')}</tr>`).join('')}
      </tbody></table><p class="muted small" style="padding:8px 4px 0">น้ำตาล ก่อน → หลังมื้อ · สีส้ม = หลังอาหารเกิน ${t.glucose.postHigh} mg/dL</p>` : '<div class="empty">ไม่มีบันทึกอาหารในช่วงนี้</div>';
  }
  const sum = $('#mSum');
  if (sum) sum.textContent = meals.length ? `${meals.length} มื้อ · ${list.length} วัน` : '';
  return list.map((r) => r.date);
}

async function loadMeals(p, day, glu) {
  const from = startOfDay(day); const to = new Date(from.getTime() + 86400000);
  $('#mealTitle').textContent = `รูปอาหาร · ${from.toLocaleDateString('th-TH', { weekday: 'long', day: 'numeric', month: 'short' })}`;
  $$('#mTable tr[data-day]').forEach((tr) => tr.classList.toggle('sel', Number(tr.dataset.day) === from.getTime()));
  try {
    const snap = await getDocs(query(collection(db, 'meals'), where('patientId', '==', p.id),
      where('eatenAt', '>=', Timestamp.fromDate(from)), where('eatenAt', '<', Timestamp.fromDate(to)), orderBy('eatenAt', 'desc')));
    const sameDay = glu.filter((v) => dayKey(toDate(v.takenAt)) === dayKey(from));
    const meals = snap.docs.map((d) => d.data()).reverse();
    const t = mergeThresholds(p.thresholds);
    const cards = meals.map((m) => {
      const pre = sameDay.find((v) => v.context === `pre_${m.meal}`);
      const post = sameDay.find((v) => v.context === `post_${m.meal}`);
      const diff = pre && post ? post.values.mgdl - pre.values.mgdl : null;
      const hi = post && post.values.mgdl > t.glucose.postHigh;
      return `<article class="meal ${hi ? 'hi' : ''}">${m.photoPath ? `<img data-ph="${esc(m.photoPath)}" alt="รูปอาหารมื้อ${esc(mealLabel(m.meal))}" data-full="${esc(mealLabel(m.meal))} · ${esc(fmtTime(toDate(m.eatenAt)))}" title="คลิกเพื่อดูรูปเต็ม">` : '<div class="ph"></div>'}
        <div class="body"><div style="display:flex;justify-content:space-between"><b>${esc(mealLabel(m.meal))}</b><span class="muted">${fmtTime(toDate(m.eatenAt))}</span></div>
        <p class="muted">${esc(m.caption || '')}</p>
        ${m.meal !== 'snack' ? `<div class="pair"><span class="p">ก่อน ${pre ? pre.values.mgdl : '–'}</span><span class="muted">→</span><span class="p ${hi ? 'hi' : ''}">หลัง ${post ? post.values.mgdl : '–'}</span>
          ${diff !== null ? `<span class="d" style="color:${hi ? '#A85A10' : '#4B5563'}">${diff > 0 ? '+' : ''}${diff}</span>` : ''}</div>` : ''}</div></article>`;
    });
    $('#meals').innerHTML = cards.join('') || '<div class="empty">ไม่มีบันทึกอาหารในวันนี้</div>';
    // แสดงรูปย่อก่อน (เร็ว) กดแล้วค่อยเปิดรูปเต็ม
    $$('#meals img[data-ph]').forEach((im) => {
      const full = im.dataset.ph;
      getDownloadURL(sRef(storage, full.replace(/\.jpg$/, '_t.jpg'))).catch(() => getDownloadURL(sRef(storage, full)))
        .then((u) => { im.src = u; }).catch(() => {});
      im.addEventListener('click', async () => {
        const dlg = modal(`รูปอาหาร · ${im.dataset.full}`, `<img class="photo-full" src="${esc(im.src || '')}" alt="${esc(im.alt)}">`);
        try { const u = await getDownloadURL(sRef(storage, full)); document.querySelectorAll('img.photo-full').forEach((x) => { if (x.src === im.src || !x.src) x.src = u; }); } catch { /* ใช้รูปย่อ */ }
        return dlg;
      });
    });
  } catch (err) { console.error(err); $('#meals').innerHTML = loadFail(err); }
}

// ---------- โน้ตทีม: สื่อสาร / ส่งเวรระหว่างเจ้าหน้าที่ (คนไข้มองไม่เห็น ไม่ออกในหน้าพิมพ์) ----------
let TN_ALL = false;
async function loadTeamNotes(pid) {
  const box = $('#tnList');
  if (!box) return;
  try {
    const snap = await getDocs(query(collection(db, 'staffNotes'), where('patientId', '==', pid), orderBy('createdAt', 'desc'), limit(200)));
    const notes = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    $('#tnCount').textContent = notes.length ? `${notes.length} โน้ต` : '';
    const shown = TN_ALL ? notes : notes.slice(0, 6);
    const mine = (n) => n.authorUid === S.user.uid || S.role === 'admin';
    box.innerHTML = shown.map((n) => `<article class="tn">
        <p>${esc(n.text)}</p>
        <div class="tn-meta"><span>${esc(fmtDT(toDate(n.createdAt)))} น. · <b>${esc(n.authorName || 'เจ้าหน้าที่')}</b>${n.updatedAt ? ` · <span title="แก้ไข ${esc(fmtDT(toDate(n.updatedAt)))} ${esc(n.updatedByName || '')}">แก้ไขแล้ว</span>` : ''}</span>
        ${mine(n) ? `<span class="tn-act"><button class="icon-btn" data-tn-edit="${esc(n.id)}" title="แก้ไข" aria-label="แก้ไขโน้ต">✎</button><button class="icon-btn" data-tn-del="${esc(n.id)}" title="ลบ" aria-label="ลบโน้ต">🗑</button></span>` : ''}</div></article>`).join('')
      + (notes.length > 6 ? `<button class="btn btn-sm tn-more" id="tnMore">${TN_ALL ? 'ย่อ' : `ดูทั้งหมด (${notes.length})`}</button>` : '')
      || '<span class="muted small">ยังไม่มีโน้ต · ใช้ฝากงาน ส่งเวร หรือแจ้งทีมเกี่ยวกับคนไข้รายนี้</span>';
    $('#tnMore')?.addEventListener('click', () => { TN_ALL = !TN_ALL; loadTeamNotes(pid); });
    $$('[data-tn-edit]', box).forEach((b) => b.addEventListener('click', () => teamNoteDialog(pid, notes.find((n) => n.id === b.dataset.tnEdit))));
    $$('[data-tn-del]', box).forEach((b) => b.addEventListener('click', async () => {
      const n = notes.find((x) => x.id === b.dataset.tnDel);
      const { action } = await modal('ลบโน้ต', `<p style="white-space:pre-line">${esc(n.text)}</p><p class="muted small">ลบแล้วกู้คืนไม่ได้</p>`, [['ยกเลิก', 'cancel'], ['ลบ', 'ok', 'btn-danger']]);
      if (action !== 'ok') return;
      try { await call('staffNote', { op: 'delete', id: n.id }); toast('ลบโน้ตแล้ว'); loadTeamNotes(pid); } catch (err) { toast(errMsg(err)); }
    }));
  } catch (err) { console.error(err); box.innerHTML = '<span class="muted small">โหลดโน้ตไม่สำเร็จ</span>'; }
}
async function teamNoteDialog(pid, n = null) {
  const dlg = modal(n ? 'แก้ไขโน้ต' : 'เพิ่มโน้ต', `
    <p class="muted small">เห็นเฉพาะเจ้าหน้าที่ในระบบหลังบ้าน คนไข้มองไม่เห็น</p>
    <label class="field">โน้ต<textarea name="tn" rows="5" maxlength="1000" required placeholder="เช่น ฝากโทรติดตามค่าน้ำตาลพรุ่งนี้เช้า / คนไข้แจ้งว่าเปลี่ยนเบอร์โทร">${esc(n?.text || '')}</textarea></label>
    <span class="muted small" id="tnLen" style="align-self:flex-end"></span>`, [['ยกเลิก', 'cancel'], ['บันทึก', 'ok', 'btn-primary']]);
  const ta = $('#modalForm textarea[name=tn]');
  const len = () => { $('#tnLen').textContent = `${ta.value.length}/1000`; };
  ta.addEventListener('input', len); len(); setTimeout(() => ta.focus(), 50);
  const { action, form } = await dlg;
  if (action !== 'ok') return;
  const text = form.tn.value.trim();
  if (!text) return toast('กรุณาพิมพ์โน้ต');
  try {
    await call('staffNote', n ? { op: 'edit', id: n.id, text } : { op: 'add', patientId: pid, text });
    toast(n ? 'แก้ไขโน้ตแล้ว' : 'เพิ่มโน้ตแล้ว'); loadTeamNotes(pid);
  } catch (err) { toast(errMsg(err)); }
}

async function loadNotes(pid) {
  try {
    const snap = await getDocs(query(collection(db, 'nurseNotes'), where('patientId', '==', pid), orderBy('createdAt', 'desc'), limit(50)));
    $('#notes').innerHTML = snap.docs.map((d) => { const n = d.data(); return `<div class="note"><span class="when">${fmtDT(toDate(n.createdAt))}<br>${esc(n.authorName || '')}</span><p style="white-space:pre-line">${esc(n.text)}</p></div>`; }).join('')
      || '<span class="muted">ยังไม่มีบันทึก</span>';
  } catch (err) { console.error(err); }
}

async function editPatient(p) {
  await loadDoctors();
  const team = new Set(p.careTeam || []);
  const cgm = p.cgm || {};
  const canRemove = S.role === 'admin';
  const metrics = metricsOf(p);
  const rxRow = (r = {}, i = 0) => `<div class="rx-row" data-row>
      <label class="field">ชนิด<select name="rxKind">${INSULIN_KINDS.map((k) => `<option value="${k.id}" ${r.kind === k.id ? 'selected' : ''}>${esc(k.label)}</option>`).join('')}</select></label>
      <label class="field">ชื่อยา (ไม่บังคับ)<input name="rxName" maxlength="60" value="${esc(r.name || '')}"></label>
      <label class="field">ยูนิต<input name="rxUnits" inputmode="numeric" maxlength="3" value="${esc(r.units ?? '')}"></label>
      <div class="field">เวลาที่ฉีด<div class="checks">${INSULIN_SLOTS.map((x) => `<label><input type="checkbox" name="rxSlot${i}" value="${x.id}" ${(r.slots || []).includes(x.id) ? 'checked' : ''}>${esc(x.label)}</label>`).join('')}</div></div>
      <input type="hidden" name="rxId" value="${esc(r.id || '')}"><button type="button" class="btn btn-sm" data-delrow>ลบยานี้</button></div>`;
  const dlg = modal(`แก้ไขข้อมูล ${fullName(p)}`, `<div class="edit2">
    <div class="ecol"><div class="esec">ข้อมูลคนไข้</div>
    <div class="grid2"><label class="field">ชื่อ<input name="firstName" maxlength="80" required value="${esc(p.firstName || '')}"></label>
      <label class="field">นามสกุล<input name="lastName" maxlength="80" required value="${esc(p.lastName || '')}"></label></div>
    <div class="grid2"><label class="field">วันเกิด${thaiDateHtml('birthDate', p.birthDate)}</label>
      <label class="field">เพศ<select name="gender"><option value="">–</option>${Object.entries(GENDER_TEXT).filter(([k]) => k !== 'other' || p.gender === 'other').map(([k, l]) => `<option value="${k}" ${p.gender === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label></div>
    <div class="grid2"><label class="field">ส่วนสูง (cm)<input name="height" inputmode="numeric" value="${esc(p.heightCm || '')}"></label>
      <label class="field">เบอร์โทร<input name="phone" value="${esc(p.phone || '')}"></label></div>
    <div class="field">แพทย์ผู้ดูแล${canRemove ? '' : ' <span class="muted small">(เพิ่มได้ เอาออกได้เฉพาะผู้ดูแลระบบ)</span>'}${doctorPickerHtml([...team], canRemove ? [] : [...team])}</div>
    <div data-cgm style="display:flex;flex-direction:column;gap:10px">
    <div class="esec">CGM <span class="muted small" style="font-weight:400">(ข้อมูลอยู่ในระบบ LinX)</span></div>
    <label class="field">ลิงก์หน้าคนไข้ใน LinX (https://…)<input name="linx" type="url" value="${esc(cgm.linxUrl || '')}"></label>
    <div class="grid2"><label class="field">วันที่ลงทะเบียน CGM<input name="cgmDate" type="date" value="${esc(cgm.enrolledAt || '')}"></label>
      <label class="field">สถานะ<select name="cgmActive"><option value="true" ${cgm.active !== false ? 'selected' : ''}>กำลังติดตาม</option><option value="false" ${cgm.active === false ? 'selected' : ''}>หยุดติดตาม</option></select></label></div></div></div>
    <div class="ecol"><div class="esec">การติดตาม</div>
    <div class="field">ค่าที่ให้คนไข้บันทึก<div class="checks3">${metricChecksHtml(metrics, (p.programs || []).includes('food'))}</div></div>
    <div class="field">โปรแกรม${programChecksHtml(p.programs || [])}</div>
    <div class="field">ยาอินซูลินที่แพทย์สั่ง <span class="muted small" style="font-weight:400">(คนไข้เลือกจากรายการนี้ ถ้าฉีดไม่ตรง ระบบแจ้งพยาบาลทุกครั้ง)</span></div>
    <div id="rxRows">${(p.insulin || []).map((r, i) => rxRow(r, i)).join('')}</div>
    <button type="button" class="btn btn-sm" id="addRx" style="align-self:flex-start">+ เพิ่มยาอินซูลิน</button></div></div>`,
  [['ยกเลิก', 'cancel'], ['บันทึก', 'ok', 'btn-primary']], { wide: true });
  bindCgmFields($('#modalForm'));
  let rowN = (p.insulin || []).length;
  const bindDel = () => $$('[data-delrow]').forEach((b) => { b.onclick = () => b.closest('[data-row]').remove(); });
  bindDel();
  $('#addRx').addEventListener('click', () => { $('#rxRows').insertAdjacentHTML('beforeend', rxRow({}, rowN++)); bindDel(); });
  bindDoctorPicker($('#modalForm'));
  const { action, form } = await dlg;
  if (action !== 'ok') return;

  const { metrics: newMetrics, food } = readMetricChecks(form);
  const programs = readPrograms(form, food);
  const picked = readDoctors(form);
  const careTeam = canRemove ? picked : [...new Set([...(p.careTeam || []), ...picked])];
  const insulin = [];
  for (const row of $$('[data-row]', form)) {
    const units = Number(row.querySelector('[name="rxUnits"]').value);
    const slots = [...row.querySelectorAll('input[type="checkbox"]:checked')].map((x) => x.value);
    if (!Number.isInteger(units) || units < 0 || units > 200) return toast('จำนวนยูนิตต้องเป็นจำนวนเต็ม 0–200');
    if (!slots.length) return toast('เลือกเวลาที่ฉีดอย่างน้อย 1 ช่วงในยาแต่ละตัว');
    const name = row.querySelector('[name="rxName"]').value.trim();
    insulin.push({ id: row.querySelector('[name="rxId"]').value || `rx${Date.now().toString(36)}${insulin.length}`, kind: row.querySelector('[name="rxKind"]').value, ...(name ? { name } : {}), slots, units });
  }
  const firstName = form.firstName.value.trim(); const lastName = form.lastName.value.trim();
  if (!firstName || !lastName) return toast('กรุณาใส่ชื่อและนามสกุล');
  const nameChanged = firstName !== (p.firstName || '') || lastName !== (p.lastName || '');
  const linx = form.linx.value.trim();
  if (linx && !/^https:\/\/.{1,500}$/.test(linx)) return toast('ลิงก์ LinX ต้องขึ้นต้นด้วย https://');
  const cgmNew = {};
  if (linx) cgmNew.linxUrl = linx;
  if (form.cgmDate.value) cgmNew.enrolledAt = form.cgmDate.value;
  cgmNew.active = form.cgmActive.value === 'true';
  const update = {
    programs, careTeam, metrics: newMetrics, insulin,
    heightCm: Number(form.height.value) > 0 ? Number(form.height.value) : null,
    phone: form.phone.value.trim().slice(0, 20),
    firstName, lastName, birthDate: form.birthDate.value || p.birthDate || '', gender: form.gender.value || p.gender || '',
    updatedAt: serverTimestamp(),
  };
  if (programs.includes('cgm') || p.cgm) update.cgm = cgmNew;
  const rxChanged = JSON.stringify(p.insulin || []) !== JSON.stringify(insulin);
  try {
    await updateDoc(doc(db, 'patients', p.id), update);
    await addDoc(collection(db, 'nurseNotes'), { patientId: p.id, text: `แก้ไขข้อมูลคนไข้ / ค่าที่ติดตาม${nameChanged ? `\nแก้ชื่อ: ${fullName(p)} → ${firstName} ${lastName}` : ''}${rxChanged ? `\nอินซูลิน: ${insulin.map((r) => `${insulinName(r)} ${r.units} ยูนิต (${r.slots.map(slotLabel).join(', ')})`).join(' · ') || 'ไม่มี'}` : ''}`, authorUid: S.user.uid, authorName: S.staff.name || '', createdAt: serverTimestamp() });
    toast('บันทึกแล้ว'); viewPatient(p.id);
  } catch (err) { console.error(err); toast(errMsg(err)); }
}

// ============================================================
// ผู้ใช้งานระบบ (Admin)
// ============================================================
// ---------- LINE กลุ่มแจ้งเตือน (ผู้ดูแลระบบ) ----------
async function drawStaffGroup(op, extra = {}) {
  const box = $('#grpBody');
  if (!box) return;
  let st;
  try { st = await call('staffGroup', { op: op || 'status', ...extra }); } catch (err) { toast(errMsg(err)); if (op) return drawStaffGroup(); box.innerHTML = `<span class="muted">${esc(errMsg(err))}</span>`; return; }
  if (op === 'test') toast('ส่งข้อความทดสอบเข้ากลุ่มแล้ว');
  if (!st.configured) {
    box.innerHTML = `<p class="small">ยังไม่ได้ตั้งค่า LINE OA สำหรับเจ้าหน้าที่ · ใส่ <code>STAFF_BOT_CHANNEL_ID</code> และ <code>STAFF_BOT_CHANNEL_SECRET</code> ใน Script properties ก่อน</p>`;
    return;
  }
  // สถานะการเชื่อม OA ช่วยหาสาเหตุเวลาพิมพ์ในกลุ่มแล้วไม่มีอะไรตอบ
  const lw = st.lastWebhook;
  const diag = `<div class="small" style="display:grid;gap:4px;margin-bottom:10px">
    <div>${st.tokenOk ? '✅ เชื่อม OA ได้ (Channel ID / Secret ถูกต้อง)' : '❌ เชื่อม OA ไม่ได้ · ตรวจ STAFF_BOT_CHANNEL_ID / STAFF_BOT_CHANNEL_SECRET (ถ้าออก Secret ใหม่ ต้องใส่ค่าใหม่)'}</div>
    <div>${lw ? `✅ ได้รับข้อมูลจาก LINE ล่าสุด ${esc(fmtDT(new Date(lw.at)))} (${esc(lw.type)})` : '❌ ยังไม่เคยได้รับข้อมูลจาก LINE · ตรวจ Webhook URL, เปิด Use webhook และ Deploy เป็น New version'}</div></div>`;
  const chk = (k, label) => `<label><input type="checkbox" data-galert="${k}" ${st.alerts.includes(k) ? 'checked' : ''}>${label}</label>`;
  box.innerHTML = diag + (st.linked ? `
    <p><span class="tag normal">ผูกแล้ว</span> ${st.groupName ? `กลุ่ม <b>${esc(st.groupName)}</b>` : ''}</p>
    <div class="field">ส่งเข้ากลุ่มเมื่อ<div class="checks">${chk('reg', 'มีคนไข้รออนุมัติ')}${chk('critical', 'มีค่าวิกฤต / อินซูลินไม่ตรง')}</div></div>
    <div class="actions" style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn btn-sm" id="gTest">ส่งข้อความทดสอบ</button><button class="btn btn-sm" id="gCode">ผูกกลุ่มใหม่</button><button class="btn btn-sm" id="gUnlink">ยกเลิกการผูก</button></div>`
    : `<p class="small">ยังไม่ได้ผูกกลุ่ม · เชิญ LINE OA ของเจ้าหน้าที่เข้ากลุ่ม แล้วกดปุ่มด้านล่าง</p>
    <button class="btn btn-primary btn-sm" id="gCode">สร้างรหัสผูกกลุ่ม</button> <button class="btn btn-sm" id="gRefresh">ตรวจสถานะอีกครั้ง</button>`);
  $('#gRefresh')?.addEventListener('click', () => drawStaffGroup());
  $('#gCode')?.addEventListener('click', async () => {
    try {
      const { code } = await call('staffGroup', { op: 'code' });
      await modal('รหัสผูกกลุ่ม', `<p>พิมพ์ข้อความนี้ในกลุ่ม LINE ภายใน 10 นาที</p>
        <p style="font-size:26px;font-weight:800;text-align:center;letter-spacing:2px;margin:10px 0">ผูกกลุ่ม ${esc(code)}</p>
        <p class="muted small">OA จะตอบในกลุ่มว่า "ผูกกลุ่มแจ้งเตือนสำเร็จ" แล้วกดรีเฟรชหน้านี้</p>`, [['ปิด', 'ok', 'btn-primary']]);
      drawStaffGroup();
    } catch (err) { toast(errMsg(err)); }
  });
  $('#gTest')?.addEventListener('click', () => drawStaffGroup('test'));
  $('#gUnlink')?.addEventListener('click', () => drawStaffGroup('unlink'));
  $$('[data-galert]').forEach((c) => c.addEventListener('change', () => drawStaffGroup('alerts', { alerts: $$('[data-galert]').filter((x) => x.checked).map((x) => x.dataset.galert) })));
}

// ลบคนไข้ (ใช้ลบคนไข้ทดสอบ) — แสดงจำนวนข้อมูลที่จะถูกลบ และให้พิมพ์ HN ยืนยัน
async function deletePatientDialog(p) {
  let pre;
  try { pre = await call('deletePatient', { patientId: p.id, op: 'preview' }); } catch (err) { toast(errMsg(err)); return; }
  const C = pre.counts;
  const rows = [['ค่าที่บันทึก', C.vitals], ['บันทึกอาหาร', C.meals], ['รูปภาพ', C.files], ['นัดหมาย', C.appointments],
    ['บันทึกทางการพยาบาล', C.nurseNotes], ['โน้ต', C.staffNotes || 0], ['ประวัติเซนเซอร์ CGM', C.cgmSensors], ['คำขอลงทะเบียน / การผูก LINE', C.registrations]];
  const { action, form } = await modal('ลบคนไข้', `
    <div class="alert-bar critical" style="position:static">ลบแล้วกู้คืนไม่ได้ · ใช้สำหรับลบคนไข้ทดสอบเท่านั้น</div>
    <p><b>${esc(pre.name)}</b> · HN ${esc(pre.hn)}</p>
    <table><tbody>${rows.map(([k, n]) => `<tr><td>${k}</td><td style="text-align:right"><b>${n}</b> รายการ</td></tr>`).join('')}</tbody></table>
    <p class="small muted">ถ้าคนไข้คนนี้ผูก LINE ไว้ เปิดแอปครั้งต่อไปจะต้องลงทะเบียนใหม่ · ประวัติการลบยังเก็บไว้ในบันทึกระบบ (auditLogs)</p>
    <label class="field"><span>พิมพ์ HN <b>${esc(pre.hn)}</b> เพื่อยืนยัน</span><input name="confirmHn" autocomplete="off" required></label>`,
  [['ยกเลิก', 'cancel'], ['ลบถาวร', 'ok', 'btn-danger']]);
  if (action !== 'ok') return;
  if (form.confirmHn.value.trim() !== String(pre.hn)) { toast('HN ไม่ตรง ยังไม่ได้ลบ'); return; }
  try {
    await call('deletePatient', { patientId: p.id, op: 'delete', confirmHn: form.confirmHn.value.trim() });
    toast(`ลบ ${pre.name} แล้ว`);
    location.hash = '#/patients';
  } catch (err) { toast(errMsg(err)); }
}

async function viewStaff() {
  shell('staff', `
    <div class="page-head"><div><h1>ผู้ใช้งานระบบ</h1><span class="sub">เจ้าหน้าที่ที่เข้าหลังบ้านได้</span></div><button class="btn btn-primary" id="add">เพิ่มผู้ใช้งาน</button></div>
    <section class="panel" id="grpPanel"><div class="panel-head"><h2>LINE กลุ่มแจ้งเตือนเจ้าหน้าที่</h2></div><div class="m-body" style="max-height:none" id="grpBody"><span class="muted">กำลังโหลด…</span></div></section>
    <div style="margin:0 0 12px"><input class="search" id="sSearch" placeholder="ค้นหาชื่อ รหัสพนักงาน หรืออีเมล" aria-label="ค้นหาผู้ใช้งาน" style="width:min(360px,100%)"></div>
    <div id="sGroups"><section class="panel"><div class="empty">กำลังโหลด…</div></section></div>`);
  drawStaffGroup();
  const snap = await getDocs(collection(db, 'staff'));
  const list = snap.docs.map((d) => ({ uid: d.id, ...d.data() })).sort((a, b) => (a.name || '').localeCompare(b.name || '', 'th'));
  const ROLE_ORDER = [['doctor', 'แพทย์'], ['nurse', 'พยาบาล'], ['admin', 'ผู้ดูแลระบบ']];
  const row = (s) => `<tr data-srow="${esc([s.name, s.title, s.empId, s.email].filter(Boolean).join(' ').toLowerCase())}">
    <td><div style="font-weight:600">${esc(s.name)}</div><div class="muted small">${esc(s.title || '')}</div></td>
    <td>${s.empId ? `<div><b>${esc(s.empId)}</b> <span class="muted small">รหัสพนักงาน</span></div>` : ''}${s.email ? `<div class="muted small">${esc(s.email)}</div>` : ''}</td>
    <td>${s.lineUserId ? `<span class="tag normal">ผูกแล้ว</span> <span class="muted small">${esc(s.lineName || '')}</span>` : '<span class="muted">–</span>'}</td>
    <td>${s.active ? '<span class="tag normal">ใช้งาน</span>' : '<span class="tag info">ปิดใช้งาน</span>'}</td>
    <td style="text-align:right"><button class="btn btn-sm" data-sedit="${s.uid}">แก้ไข</button> <button class="btn btn-sm" data-login="${s.uid}">รหัสเข้าระบบ</button> ${s.uid !== S.user.uid ? `<button class="btn btn-sm" data-toggle="${s.uid}" data-active="${s.active ? 'false' : 'true'}">${s.active ? 'ปิดใช้งาน' : 'เปิดใช้งาน'}</button>` : ''}</td></tr>`;
  // แยกกล่องตามบทบาท: แพทย์ / พยาบาล / ผู้ดูแลระบบ
  $('#sGroups').innerHTML = ROLE_ORDER.map(([r, label]) => {
    const g = list.filter((s) => s.role === r);
    return `<section class="panel" data-sgroup="${r}"><div class="panel-head"><h2>${label} <span class="muted small" style="font-weight:400" data-scount>${g.length} คน</span></h2></div>
      <div class="table-wrap"><table><thead><tr><th>ชื่อ</th><th>เข้าระบบด้วย</th><th>LINE แจ้งเตือน</th><th>สถานะ</th><th></th></tr></thead>
      <tbody>${g.map(row).join('') || '<tr><td colspan="5" class="empty">ยังไม่มี</td></tr>'}</tbody></table></div></section>`;
  }).join('');
  $('#sSearch').addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    $$('#sGroups [data-sgroup]').forEach((sec) => {
      let n = 0;
      $$('tr[data-srow]', sec).forEach((tr) => { const show = !q || tr.dataset.srow.includes(q); tr.hidden = !show; if (show) n++; });
      $('[data-scount]', sec).textContent = q ? `พบ ${n} คน` : `${$$('tr[data-srow]', sec).length} คน`;
      sec.hidden = !!q && !n;
    });
  });
  $$('[data-login]').forEach((b) => b.addEventListener('click', async () => {
    const st = list.find((x) => x.uid === b.dataset.login);
    const { action, form } = await modal(`รหัสเข้าระบบ · ${st.name}`, `
      <div class="grid2"><label class="field">รหัสพนักงาน<input name="empId" maxlength="20" autocapitalize="characters" value="${esc(st.empId || '')}" placeholder="เช่น 12345"></label>
        <label class="field">อีเมล (ไม่บังคับ)<input name="email" type="email" value="${esc(st.email || '')}"></label></div>
      <label class="field">ตั้งรหัสผ่านใหม่ (เว้นว่าง = ใช้รหัสเดิม)<input name="password" type="text" minlength="8" placeholder="อย่างน้อย 8 ตัว"></label>
      <p class="muted small">ใช้รหัสพนักงานหรืออีเมลอย่างใดอย่างหนึ่งเข้าระบบได้ ต้องมีอย่างน้อย 1 อย่าง</p>`,
    [['ยกเลิก', 'cancel'], ['บันทึก', 'ok', 'btn-primary']]);
    if (action !== 'ok') return;
    try {
      await call('updateStaffLogin', { uid: st.uid, empId: form.empId.value, email: form.email.value, password: form.password.value });
      toast(form.password.value ? 'บันทึกแล้ว · แจ้งรหัสผ่านใหม่ให้ผู้ใช้' : 'บันทึกแล้ว'); viewStaff();
    } catch (err) { toast(errMsg(err)); }
  }));
  $$('[data-sedit]').forEach((b) => b.addEventListener('click', async () => {
    const st = list.find((x) => x.uid === b.dataset.sedit);
    if (!st) return;
    const self = st.uid === S.user.uid;
    const { action, form } = await modal(`แก้ไขผู้ใช้งาน · ${st.name}`, `
      <div class="grid2"><label class="field">ชื่อ-นามสกุล<input name="name" required maxlength="80" value="${esc(st.name || '')}"></label>
        <label class="field">ตำแหน่ง<input name="title" maxlength="80" value="${esc(st.title || '')}"></label></div>
      <label class="field">บทบาท<select name="role" ${self ? 'disabled' : ''}>${Object.entries(ROLE_TEXT).map(([k, l]) => `<option value="${k}" ${st.role === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <p class="muted small">${self ? 'เปลี่ยนบทบาทของตัวเองไม่ได้' : 'ถ้าเปลี่ยนบทบาท ผู้ใช้คนนี้ต้องเข้าสู่ระบบใหม่ · บทบาท <b>แพทย์</b> จะขึ้นในช่อง "แพทย์ผู้ดูแล" ของคนไข้'}</p>`,
    [['ยกเลิก', 'cancel'], ['บันทึก', 'ok', 'btn-primary']]);
    if (action !== 'ok') return;
    try {
      await call('updateStaffProfile', { uid: st.uid, name: form.name.value, title: form.title.value, role: self ? st.role : form.role.value });
      delete MEMO.doctors; toast('บันทึกแล้ว'); viewStaff();
    } catch (err) { toast(errMsg(err)); }
  }));
  $$('[data-toggle]').forEach((b) => b.addEventListener('click', async () => {
    try { await call('setStaffActive', { uid: b.dataset.toggle, active: b.dataset.active === 'true' }); viewStaff(); } catch (err) { toast(errMsg(err)); }
  }));
  $('#add').addEventListener('click', async () => {
    const { action, form } = await modal('เพิ่มผู้ใช้งาน', `
      <div class="grid2"><label class="field">ชื่อ-นามสกุล<input name="name" required></label><label class="field">ตำแหน่ง<input name="title" placeholder="เช่น พยาบาล Tele / อายุรแพทย์"></label></div>
      <label class="field">บทบาท<select name="role" required><option value="">— เลือกบทบาท —</option><option value="doctor">แพทย์</option><option value="nurse">พยาบาล</option><option value="admin">ผู้ดูแลระบบ</option></select></label>
      <p class="muted small" style="margin-top:-6px">เลือก <b>แพทย์</b> เพื่อให้ชื่อขึ้นในช่อง "แพทย์ผู้ดูแล" ของคนไข้</p>
      <div class="grid2"><label class="field">รหัสพนักงาน (ใช้ login)<input name="empId" maxlength="20" autocapitalize="characters" placeholder="เช่น 12345"></label>
        <label class="field">อีเมล (ไม่บังคับ)<input name="email" type="email"></label></div>
      <p class="muted small">ใส่รหัสพนักงานหรืออีเมลอย่างน้อย 1 อย่าง ใช้อย่างใดอย่างหนึ่งเข้าระบบได้</p>
      <label class="field">รหัสผ่านชั่วคราว (อย่างน้อย 8 ตัว)<input name="password" type="text" minlength="8" required></label>
      <p class="muted small">ลืมรหัสผ่าน: ผู้ดูแลระบบกด "รหัสเข้าระบบ" ในหน้านี้เพื่อตั้งรหัสใหม่ให้</p>`,
    [['ยกเลิก', 'cancel'], ['สร้างบัญชี', 'ok', 'btn-primary']]);
    if (action !== 'ok') return;
    if (!form.role.value) return toast('กรุณาเลือกบทบาท');
    try {
      await call('createStaff', { name: form.name.value, title: form.title.value, role: form.role.value, empId: form.empId.value, email: form.email.value, password: form.password.value });
      toast('สร้างบัญชีแล้ว'); viewStaff();
    } catch (err) { toast(errMsg(err)); }
  });
}
