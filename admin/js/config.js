// ============================================================
// ค่าตั้งต้นของเว็บหลังบ้าน (ต้นแบบ Google Sheets) — GAS_URL ตัวเดียวกับแอปคนไข้
// ============================================================
export const GAS_URL = 'https://script.google.com/macros/s/AKfycbyBVWOIWqa00-5AbcrFl259mc2BfCve63BR1g9U_es4qqHDneTdD0djf8_ec46kJc-4sQ/exec';

// ชื่อโรงพยาบาลที่แสดงบนหลังบ้าน (กันพยาบาลเปิดผิดชุด)
export const HOSPITAL_NAME = 'สมิติเวช ศรีราชา';

// ส่ง LINE เตือนคนไข้ 1 วันก่อนนัด: ยังไม่เปิดใช้ (เปลี่ยนเป็น true เมื่อพร้อม และตั้ง Script property APPT_REMINDERS = on)
export const APPT_REMINDERS = false;

// ไม่ใช้ในต้นแบบนี้ (เก็บไว้ให้โค้ดเหมือนระบบ Firebase)
export const firebaseConfig = {};
export const REGION = '';
