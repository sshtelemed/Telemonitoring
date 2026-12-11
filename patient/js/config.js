// ============================================================
// ค่าตั้งต้นของแอปคนไข้ (ต้นแบบ Google Sheets)
// GAS_URL: Apps Script → Deploy → Manage deployments → Web app URL (ลงท้ายด้วย /exec)
// ============================================================
export const GAS_URL = 'https://script.google.com/macros/s/AKfycbyuitaTE9ei-58t725FmZhLGOFm5L4seFNjqeEqG3uDhisVnztjCZmYAn3mWGdPrKL1Cg/exec';

// ชื่อโรงพยาบาลที่แสดงบนหน้าจอคนไข้ (แต่ละโรงพยาบาลใช้ระบบคนละชุด)
export const HOSPITAL_NAME = 'สมิติเวช ศรีราชา';

export const LIFF_ID = '2012542510-Q5Uj6vLM';
export const OA_BASIC_ID = '@sshtele';

// เบอร์โทรโรงพยาบาลสำหรับปุ่ม "โทรหาโรงพยาบาล" (เว้นว่าง = ซ่อนปุ่ม)
export const HOSPITAL_PHONE = '';

// ส่งค่าที่ผิดปกติเข้าแชท LINE OA อัตโนมัติ (ต้องเปิดสิทธิ์ chat_message.write ใน LIFF)
export const SEND_TO_CHAT = true;

// ไม่ใช้ในต้นแบบนี้ (เก็บไว้ให้โค้ดเหมือนระบบ Firebase)
export const firebaseConfig = {};
export const REGION = '';
