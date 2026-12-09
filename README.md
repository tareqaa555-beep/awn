# عون (AWN) — مساعدك الذكي
تطبيق ويب عربي (RTL) خفيف يفتح على الجوال والمتصفح — مساعدك الذكي دائماً بجانبك.

## التشغيل الحالي
افتح https://awn-ten.vercel.app — التطبيق حي: تسجيل بـ Supabase، دردشة Gemini حية بـ `/api/ai-chat`، وخدمات (تلخيص/ترجمة/شرح/بحث) تعمل بالذكاء الحي. المهام والتذكيرات والمسودات تُحفظ في جوالك.

## الملفات
- `index.html` — التطبيق كاملاً
- `api/ai-chat.js` — دالة Vercel: Gemini عبر `GEMINI_API_KEY`، حد يومي (مجاني 20 / Pro 200 / Team 1000)، تسجيل في `ai_usage`
- `api/telegram-webhook.js` — ويب هوك تلغرام: يرد بـ Gemini عبر `TELEGRAM_BOT_TOKEN`
- `supabase-config.js` — مفاتيح المشروع (anon key فقط — لا تضع service_role أبداً)
- `schema.sql` — جداول Supabase + RLS + دالة الدعوات (الدالة المصححة: `raw_user_meta_data`)
- `awn-logo.webp` / `manifest.webmanifest` / `awn-sw.js` — الشعار وPWA

## متغيرات البيئة (Vercel > awn-ten > Settings > Environment Variables)
- `GEMINI_API_KEY` — مفتاح Google Gemini (إجباري للذكاء الحي)
- `AI_MODEL` — اختياري، الافتراضي `gemini-3.5-flash-lite`
- `TELEGRAM_BOT_TOKEN` — تولكين بوت تلغرام (من BotFather)
- `SUPABASE_URL` + `SUPABASE_ANON_KEY` — اختياريان (تُقرأ من `supabase-config.js` إن غابا)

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
