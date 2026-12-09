# عون (AWN) — خدامك
تطبيق ويب عربي (RTL) خفيف يفتح على الجوال والمتصفح — خدامك، أنت بس تدلل وأمر وأنا أنفذ.

## التشغيل الحالي
افتح https://awn-ten.vercel.app — التطبيق حي: تسجيل بـ Supabase، دردشة Gemini حية بـ `/api/ai-chat`، وخدمات (تلخيص/ترجمة/شرح/بحث) تعمل بالذكاء الحي. المهام والتذكيرات والمسودات تُحفظ في جوالك.

## الملفات
- `index.html` — التطبيق كاملاً
- `api/ai-chat.js` — دالة Vercel: Gemini عبر `GEMINI_API_KEY`، حد يومي (مجاني 20 / Pro 200 / Team 1000)، تسجيل في `ai_usage`
- `api/telegram-webhook.js` — ويب هوك تلغرام: يرد بـ Gemini عبر `TELEGRAM_BOT_TOKEN`
- `api/google-auth.js`, `api/google-callback.js`, `api/google-mail.js`, `api/google-cal.js` (+ `api/_google.js` داخلي) — ربط Google: Gmail (قراءة/مسودات/إرسال بموافقة) والتقويم (مواعيد قادمة/إضافة)
- `google-setup.sql` — جدول `google_tokens` + RLS (تشغيل مرة في Supabase SQL Editor)
- `supabase-config.js` — مفاتيح المشروع (anon key فقط — لا تضع service_role أبداً)
- `schema.sql` — جداول Supabase + RLS + دالة الدعوات (الدالة المصححة: `raw_user_meta_data`)
- `awn-logo.webp` / `manifest.webmanifest` / `awn-sw.js` — الشعار وPWA

## متغيرات البيئة (Vercel > awn-ten > Settings > Environment Variables)
- `GEMINI_API_KEY` — مفتاح Google Gemini (إجباري للذكاء الحي)
- `AI_MODEL` — اختياري، الافتراضي `gemini-3.5-flash-lite`
- `TELEGRAM_BOT_TOKEN` — تولكين بوت تلغرام (من BotFather)
- `WHATSAPP_VERIFY_TOKEN` — توكن تحقق ويب هوك واتساب (تختاره أنت، يُدخل في لوحة Meta)
- `WHATSAPP_APP_SECRET` — سرّ التطبيق من لوحة Meta (يتحقق من توقيع كل رسالة — إجباري). التحقق من HMAC يتم على بايتات الطلب الأصلية من تدفق الطلب (مع أشكال قياسية كاحتياط) — يُختبر بقبول/رفض التوقيعات محليًا، والتأكيد النهائي بأول رسالة حقيقية من Meta في اختبار التفعيل.
- `WHATSAPP_ACCESS_TOKEN` — توكن وصول WhatsApp Cloud API (من لوحة Meta — دائم أفضل)
- `WHATSAPP_PHONE_NUMBER_ID` — معرّف رقم الهاتف في WhatsApp Business Platform
- `SUPABASE_URL` + `SUPABASE_ANON_KEY` — اختياريان (تُقرأ من `supabase-config.js` إن غابا)
- `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` — من Google Cloud (ضرورية لربط Gmail/التقويم)
- `SUPABASE_SERVICE_ROLE_KEY` — مفتاح الخادم فقط (لحفظ توكنات Google) — لا يُكتب في الواجهة أبدًا

## خطوات ربط Google (Gmail + التقويم — خطوة واحدة من صاحب المشروع)
1. https://console.cloud.google.com — أنشئ مشروعًا جديدًا (وهذه الخطوة تحدد النطاقات المطلوبة).
2. فعّل الـ APIs: **APIs & Services > Library** وابحث عن `Gmail API` ثم `Google Calendar API` واضغط Enable لكل منهما.
3. **APIs & Services > OAuth consent screen**: اختر **External** — اسم التطبيق: عون. النطاقات (Scopes) أضفها يدويًا: `https://www.googleapis.com/auth/gmail.readonly`, `https://www.googleapis.com/auth/gmail.compose`, `https://www.googleapis.com/auth/gmail.send`, `https://www.googleapis.com/auth/calendar.readonly`, `https://www.googleapis.com/auth/calendar.events` — ثم **Test users** وأضف بريدك.
4. **APIs & Services > Credentials > Create Credentials > OAuth client ID**: النوع **Web application**، وبـ **Authorized redirect URIs** أضف: `https://awn-ten.vercel.app/api/google-callback` — واحتفظ بـ Client ID و Client Secret.
5. في Vercel (awn-ten > Environment Variables) أضف `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` + `SUPABASE_SERVICE_ROLE_KEY` (من Supabase > Project Settings > API > service_role) لكل البيئات ثم **Redeploy**.
6. في Supabase > SQL Editor: شغّل `google-setup.sql` (ينشئ جدول `google_tokens`).
7. افتح التطبيق وسجّل دخولك ثم اضغط **ربط Google** من «الربط والمنصات» — ستظهر موافقة Google، وبعدها تعمل البريد والمواعيد. ملاحظة: وضع Testing يبقي الـ refresh token صالحًا 7 أيام؛ توثيق النشر العام (Verification) خطوة لاحقة.

## خطوات ربط تلغرام
1. BotFather: `/newbot` — احتفظ بالتوكن.
2. أضف `TELEGRAM_BOT_TOKEN` في Vercel (Production + Preview + Development) ثم Redeploy.
3. سجّل الويب هوك مرة واحدة: `https://api.telegram.org/bot<التوكن>/setWebhook?url=https://awn-ten.vercel.app/api/telegram-webhook`
4. ابحث عن البوت داخل تلغرام وأرسل `/start` ثم رسالة.

## ملاحظات مهمة
- المفتاح لا يوضع في GitHub أبدًا — فقط في متغيرات بيئة Vercel.
- كل مستخدم يقرأ/يكتب بياناته فقط (RLS)، و`service_role` لا يظهر في الواجهة إطلاقاً.
- الدعوات تُحتسب عبر دالة `accept_referral` في الخادم فقط (تمنع الإحالة الذاتية والتكرار)، والمكافأة +1 يوم Pro للداعي.
- واتساب يحتاج رقمًا رسميًا وموافقة Meta وتوكن — ليس مفعّلًا بعد. الإشعارات داخل التطبيق والمتصفح فقط.
- النشر على Vercel تلقائي من GitHub (المستودع: https://github.com/tareqaa555-beep/awn).

## الميزات (ديسمبر 2026)
- مزامنة سحابية للمهام والتذكيرات مع Supabase (شغّل `sync-setup.sql` للمزيد)
- قراءة صوتية لردود الذكاء 🔊، ملخص يومي 🌅، تصدير PDF للمحادثة 🖨️
- باقات Pro/Team بطلب واتساب وتفعيل يدوي بعد السداد
- إشعارات تذكيرات (داخل التطبيق + إشعارات نظام عند منح الإذن)
- تثبيت PWA على الجوال، صفحة تعريفية، ومشاركة رابط
- نسخة أندرويد (TWA): عمّل `.well-known/assetlinks.json` ببصمة شهادة التوقيع ثم ابنِ بـ Bubblewrap
