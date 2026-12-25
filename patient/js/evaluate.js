// ============================================================
// Telemonitoring — ประเมินระดับค่าที่บันทึก (ใช้ร่วมกันทั้งเซิร์ฟเวอร์และหน้าเว็บ)
// ไฟล์นี้ต้องเหมือนกันทั้ง web/patient/js/evaluate.js และ web/admin/js/evaluate.js
// gas/Evaluate.gs คือไฟล์เดียวกันที่ตัดคำว่า export ออก
//
// ค่าเริ่มต้นชั่วคราว — ต้องให้แพทย์ลงนามรับรองก่อนใช้กับคนไข้จริง
// ปรับรายคนได้ด้วย patients.thresholds (ใส่เฉพาะค่าที่ต่างจากค่าเริ่มต้น)
// ============================================================

export const DEFAULT_THRESHOLDS = {
  bp: {
    sysHigh: 140, diaHigh: 90,          // เฝ้าระวัง
    sysCrit: 161, diaCrit: 101,         // วิกฤต (สูง) = ตัวบนเกิน 160 หรือ ตัวล่างเกิน 100 → แจ้งเข้า LINE
    sysLow: 90,                         // เฝ้าระวัง (ต่ำ)
    sysCritLow: 80,                     // วิกฤต (ต่ำ)
  },
  pulse: { low: 50, high: 110, critLow: 40, critHigh: 130 },
  glucose: {
    preLow: 80, preHigh: 100,           // ก่อนอาหาร (เกิน 100 = เกินเกณฑ์)
    postHigh: 140,                      // หลังอาหาร 2 ชม. (เกิน 140 = เกินเกณฑ์ ปรับรายคนได้)
    bedLow: 90, bedHigh: 100,           // ก่อนนอน
    otherHigh: 100,                     // กลางดึก / มีอาการ / อื่นๆ
    critLow: 70, critHigh: 250,         // วิกฤต ทุกช่วงเวลา
  },
  temp: { feverWarn: 37.5, feverCrit: 39.0, lowWarn: 35.5, lowCrit: 35.0 },
  spo2: { warn: 95, crit: 92 },          // ต่ำกว่าค่านี้ (ปรับรายคน เช่น คนไข้ COPD)
};

// ประเภทค่าที่ติดตาม พร้อมหน่วย (แสดงหน่วยทุกครั้งที่แสดงค่า)
export const VITAL_TYPES = {
  bp:      { label: 'ความดัน',            unit: 'mmHg' },
  pulse:   { label: 'ชีพจร',              unit: 'ครั้ง/นาที' },
  glucose: { label: 'น้ำตาล',             unit: 'mg/dL' },
  weight:  { label: 'น้ำหนัก',            unit: 'kg' },
  waist:   { label: 'รอบเอว',             unit: 'cm' },
  temp:    { label: 'อุณหภูมิ',           unit: '°C' },
  spo2:    { label: 'ออกซิเจนปลายนิ้ว',   unit: '%' },
  insulin: { label: 'อินซูลิน',           unit: 'ยูนิต' },
  rash:    { label: 'ผื่น',                unit: '' },
  wound:   { label: 'แผล',                 unit: '' },
  stool:   { label: 'การขับถ่าย',           unit: 'ครั้ง/วัน' },
};

// ติดตามอาการพร้อมรูปถ่าย (ผื่น แผล ถ่ายเหลว)
export const SYMPTOM_TYPES = ['rash', 'wound', 'stool'];
export const SYMPTOM_OPTS = {
  status: { better: 'ดีขึ้น', same: 'เท่าเดิม', worse: 'แย่ลง' },
  itch: { none: 'ไม่คัน', mild: 'คันเล็กน้อย', severe: 'คันมาก' },
  discharge: { none: 'ไม่มีสิ่งคัดหลั่ง', clear: 'มีน้ำใส', pus: 'มีหนอง', blood: 'มีเลือดซึม' },
  form: { formed: 'เป็นก้อน', loose: 'เละ', watery: 'เหลวเป็นน้ำ' },
};

// ค่าที่เปิดให้คนไข้บันทึกได้ (patients.metrics) — อาหารใช้โปรแกรม food แยก
export const METRICS = ['bp', 'glucose', 'weight', 'temp', 'spo2', 'insulin', 'rash', 'wound', 'stool'];

export const GLUCOSE_SLOTS = [
  { id: 'wakeup',         label: 'ตื่นนอน',          meal: null,        phase: 'pre' },
  { id: 'pre_breakfast',  label: 'ก่อนอาหารเช้า',    meal: 'breakfast', phase: 'pre' },
  { id: 'post_breakfast', label: 'หลังอาหารเช้า',    meal: 'breakfast', phase: 'post' },
  { id: 'pre_lunch',      label: 'ก่อนอาหารกลางวัน', meal: 'lunch',     phase: 'pre' },
  { id: 'post_lunch',     label: 'หลังอาหารกลางวัน', meal: 'lunch',     phase: 'post' },
  { id: 'pre_dinner',     label: 'ก่อนอาหารเย็น',    meal: 'dinner',    phase: 'pre' },
  { id: 'post_dinner',    label: 'หลังอาหารเย็น',    meal: 'dinner',    phase: 'post' },
  { id: 'bedtime',        label: 'ก่อนนอน',          meal: null,        phase: 'bed' },
  { id: 'overnight',      label: 'กลางดึก',          meal: null,        phase: 'other' },
  { id: 'symptom',        label: 'มีอาการ',          meal: null,        phase: 'other' },
  { id: 'other',          label: 'อื่นๆ',            meal: null,        phase: 'other' },
];

export const INSULIN_SLOTS = [
  { id: 'pre_breakfast', label: 'ก่อนอาหารเช้า' },
  { id: 'pre_lunch',     label: 'ก่อนอาหารกลางวัน' },
  { id: 'pre_dinner',    label: 'ก่อนอาหารเย็น' },
  { id: 'bedtime',       label: 'ก่อนนอน' },
  { id: 'other',         label: 'เวลาอื่น' },
];

export const INSULIN_KINDS = [
  { id: 'rapid', label: 'ออกฤทธิ์เร็ว' },
  { id: 'short', label: 'ออกฤทธิ์สั้น' },
  { id: 'inter', label: 'ออกฤทธิ์ปานกลาง' },
  { id: 'long',  label: 'ออกฤทธิ์ยาว' },
  { id: 'mixed', label: 'ชนิดผสม' },
];

export const MEALS = [
  { id: 'breakfast', label: 'เช้า' },
  { id: 'lunch',     label: 'กลางวัน' },
  { id: 'dinner',    label: 'เย็น' },
  { id: 'snack',     label: 'ของว่าง' },
];

/** ค่าที่คนไข้บันทึกได้ ถ้าพยาบาลยังไม่ได้ตั้ง ใช้ตามโปรแกรม */
export function metricsOf(p) {
  if (p && Array.isArray(p.metrics) && p.metrics.length) return p.metrics.filter((m) => METRICS.indexOf(m) >= 0);
  const out = [];
  const progs = (p && p.programs) || [];
  if (progs.indexOf('bp') >= 0) out.push('bp');
  if (progs.indexOf('dm') >= 0 || progs.indexOf('cgm') >= 0) out.push('glucose');
  out.push('weight');
  return out;
}

/** ชื่อยาอินซูลินที่แสดง */
export function insulinName(rx) {
  if (!rx) return 'อินซูลิน (ไม่อยู่ในรายการที่สั่ง)';
  const k = INSULIN_KINDS.find((x) => x.id === rx.kind);
  return `${rx.name ? rx.name + ' · ' : ''}${k ? k.label : 'อินซูลิน'}`;
}

/** รวมค่าเริ่มต้นกับเกณฑ์เฉพาะคน */
export function mergeThresholds(custom) {
  const out = JSON.parse(JSON.stringify(DEFAULT_THRESHOLDS));
  if (custom && typeof custom === 'object') {
    for (const group of Object.keys(out)) {
      if (custom[group] && typeof custom[group] === 'object') {
        for (const [k, v] of Object.entries(custom[group])) {
          if (typeof v === 'number' && Number.isFinite(v)) out[group][k] = v;
        }
      }
    }
  }
  return out;
}

const RANK = { normal: 0, warning: 1, critical: 2 };
const worst = (a, b) => (RANK[b] > RANK[a] ? b : a);

/**
 * ประเมินค่า 1 รายการ
 * @param {{type:string, values:object, context?:string}} vital
 * @param {object} [customThresholds] patients.thresholds
 * @param {{insulin?:Array}} [ctx] ข้อมูลประกอบ เช่น ยาอินซูลินที่แพทย์สั่ง (patients.insulin)
 * @returns {{level:'normal'|'warning'|'critical', reasons:string[]}}
 */
export function evaluateVital(vital, customThresholds, ctx) {
  const t = mergeThresholds(customThresholds);
  const v = vital.values || {};
  const reasons = [];
  let level = 'normal';
  const flag = (lv, why) => { level = worst(level, lv); reasons.push(why); };
  const checkPulse = (pulse) => {
    if (typeof pulse !== 'number') return;
    if (pulse < t.pulse.critLow || pulse > t.pulse.critHigh) flag('critical', 'ชีพจรผิดปกติมาก');
    else if (pulse < t.pulse.low) flag('warning', 'ชีพจรช้ากว่าเกณฑ์');
    else if (pulse > t.pulse.high) flag('warning', 'ชีพจรเร็วกว่าเกณฑ์');
  };

  if (vital.type === 'bp') {
    const { sys, dia, pulse } = v;
    if (sys >= t.bp.sysCrit || dia >= t.bp.diaCrit) flag('critical', 'ความดันสูงมาก');
    else if (sys >= t.bp.sysHigh || dia >= t.bp.diaHigh) flag('warning', 'ความดันสูงกว่าเป้า');
    if (sys < t.bp.sysCritLow) flag('critical', 'ความดันต่ำมาก');
    else if (sys < t.bp.sysLow) flag('warning', 'ความดันต่ำกว่าเกณฑ์');
    checkPulse(pulse);
  }

  if (vital.type === 'glucose') {
    const g = v.mgdl;
    const slot = GLUCOSE_SLOTS.find((s) => s.id === vital.context);
    const phase = slot ? slot.phase : 'other';
    if (g < t.glucose.critLow) flag('critical', 'น้ำตาลต่ำมาก');
    else if (g > t.glucose.critHigh) flag('critical', 'น้ำตาลสูงมาก');
    else if (phase === 'pre') {
      if (g < t.glucose.preLow) flag('warning', 'น้ำตาลต่ำกว่าเป้า');
      else if (g > t.glucose.preHigh) flag('warning', 'น้ำตาลเกินเกณฑ์');
    } else if (phase === 'post') {
      if (g > t.glucose.postHigh) flag('warning', 'น้ำตาลหลังอาหารเกินเกณฑ์');
    } else if (phase === 'bed') {
      if (g < t.glucose.bedLow) flag('warning', 'น้ำตาลก่อนนอนต่ำกว่าเป้า');
      else if (g > t.glucose.bedHigh) flag('warning', 'น้ำตาลก่อนนอนเกินเกณฑ์');
    } else if (g > t.glucose.otherHigh) {
      flag('warning', 'น้ำตาลเกินเกณฑ์');
    }
  }

  if (vital.type === 'temp') {
    const c = v.c;
    if (c >= t.temp.feverCrit) flag('critical', 'ไข้สูง');
    else if (c >= t.temp.feverWarn) flag('warning', 'มีไข้');
    else if (c < t.temp.lowCrit) flag('critical', 'อุณหภูมิต่ำมาก');
    else if (c < t.temp.lowWarn) flag('warning', 'อุณหภูมิต่ำกว่าเกณฑ์');
  }

  if (vital.type === 'spo2') {
    if (v.pct < t.spo2.crit) flag('critical', 'ออกซิเจนต่ำมาก');
    else if (v.pct < t.spo2.warn) flag('warning', 'ออกซิเจนต่ำกว่าเกณฑ์');
    checkPulse(v.pulse);
  }

  if (vital.type === 'insulin') {
    // แจ้งพยาบาลทุกครั้งที่ไม่ตรงกับที่แพทย์สั่ง
    const list = (ctx && Array.isArray(ctx.insulin)) ? ctx.insulin : [];
    const rx = list.find((x) => x.id === v.drugId);
    if (v.missed) flag('warning', 'ไม่ได้ฉีดอินซูลิน');
    else if (!rx) flag('warning', 'ยาไม่อยู่ในรายการที่แพทย์สั่ง');
    else {
      if (v.units !== rx.units) flag('warning', `ยูนิตไม่ตรงที่แพทย์สั่ง (สั่ง ${rx.units} ยูนิต)`);
      if (Array.isArray(rx.slots) && rx.slots.length && vital.context && rx.slots.indexOf(vital.context) < 0) {
        flag('warning', 'ฉีดคนละเวลากับที่แพทย์สั่ง');
      }
    }
  }

  if (vital.type === 'stool') {
    if (v.blood) flag('critical', 'ถ่ายมีเลือดปน');
    else if (v.count >= 6) flag('critical', 'ถ่ายเหลว 6 ครั้งขึ้นไปต่อวัน');
    else if (v.form === 'watery' && v.count >= 3) flag('warning', 'ถ่ายเหลวบ่อย');
  }
  if (vital.type === 'rash' || vital.type === 'wound') {
    if (v.status === 'worse') flag('warning', vital.type === 'rash' ? 'ผื่นแย่ลง' : 'แผลแย่ลง');
    if (v.itch === 'severe') flag('warning', 'คันมาก');
    if (v.discharge === 'pus') flag('warning', 'แผลมีหนอง');
    if (v.discharge === 'blood') flag('warning', 'แผลมีเลือดซึม');
    if (typeof v.pain === 'number' && v.pain >= 7) flag('warning', `ปวดมาก (${v.pain}/10)`);
  }

  return { level, reasons };
}

/** BMI ปัดทศนิยม 1 ตำแหน่ง */
export function calcBmi(kg, heightCm) {
  if (!kg || !heightCm) return null;
  const m = heightCm / 100;
  return Math.round((kg / (m * m)) * 10) / 10;
}

/**
 * เลือกช่วงเวลาน้ำตาลอัตโนมัติจากเวลาปัจจุบัน
 * mealTimes ปรับรายคนได้ (patients.mealTimes) รูปแบบ { breakfast:[5,9], lunch:[11,14], dinner:[17,20], bed:[21,24] }
 */
export function suggestGlucoseSlot(date = new Date(), mealTimes) {
  const mt = { breakfast: [5, 9], lunch: [11, 14], dinner: [17, 20], bed: [21, 24], ...(mealTimes || {}) };
  const h = date.getHours() + date.getMinutes() / 60;
  if (h >= mt.breakfast[0] && h < mt.breakfast[0] + 2.5) return 'pre_breakfast';
  if (h >= mt.breakfast[0] + 2.5 && h < mt.lunch[0]) return 'post_breakfast';
  if (h >= mt.lunch[0] && h < mt.lunch[0] + 1.5) return 'pre_lunch';
  if (h >= mt.lunch[0] + 1.5 && h < mt.dinner[0]) return 'post_lunch';
  if (h >= mt.dinner[0] && h < mt.dinner[0] + 1.5) return 'pre_dinner';
  if (h >= mt.dinner[0] + 1.5 && h < mt.bed[0]) return 'post_dinner';
  if (h >= mt.bed[0] && h < mt.bed[1]) return 'bedtime';
  return 'overnight';
}

/** ช่วงเวลาอินซูลินที่ใกล้ที่สุดจากเวลาตอนนี้ */
export function suggestInsulinSlot(date = new Date()) {
  const h = date.getHours();
  if (h >= 4 && h < 10) return 'pre_breakfast';
  if (h >= 10 && h < 15) return 'pre_lunch';
  if (h >= 15 && h < 20) return 'pre_dinner';
  return 'bedtime';
}
