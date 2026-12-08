// ============================================================
// عون — إعدادات Supabase (الواجهة الأمامية فقط)
// ============================================================
// 1) اذهب إلى https://supabase.com وأنشئ مشروعاً جديداً مجاناً
// 2) انسخ Project URL و anon public key من:
//    Project Settings > API
// 3) الصق القيمتين مكان PUT_YOUR... أدناه ثم حفظ ورفع (push)
//    Vercel سيعيد النشر تلقائياً.
// 4) نفّذ schema.sql في SQL Editor قبل التسجيل (خطوة واحدة).
// ⚠️ لا تضع service_role key هنا أبداً — مفتاح service_role سري ويبقى في السيرفر فقط.
// بدون القيم أدناه يبقى التطبيق في وضع المحاكاة المحلية كما هو الآن.
//
window.__CM_SUPABASE__ = {
  url: "https://znungokofyziilkjzwos.supabase.co",
  anonKey: "sb_publishable_54BHWTVwbk0JkhrEZPGP_A_SjE2mnCO"
};
if (typeof module !== 'undefined' && module.exports) { module.exports = window.__CM_SUPABASE__; }
