// ============================================================
// عون — ويب هوك تلغرام (marker: telegramLinkFix-20261210) (Vercel Serverless)
// يستقبل تحديثات تلغرام: ربط حساب ( /start awn_<code> ) + رد شخصي عبر Gemini
// لمن ربط حسابه، ورد عام للغرباء.
// متغيرات Vercel:
//   TELEGRAM_BOT_TOKEN        (إجباري — توكن البوت من BotFather)
//   GEMINI_API_KEY            (أو GOOGLE_API_KEY — موجود أصلًا)
//   AI_MODEL                  (اختياري — افتراضي gemini-3.5-flash-lite)
//   SUPABASE_URL              (للربط وسياق المستخدم)
//   SUPABASE_SERVICE_ROLE_KEY (للربط وسياق المستخدم)
// لا تضع التوكن أو المفاتيح في الكود أو GitHub.
// ============================================================
function cfgGet() {
  let url = String(process.env.SUPABASE_URL || "").trim();
  let anon = String(process.env.SUPABASE_ANON_KEY || "").trim();
  if (!url || !anon) {
    try {
      const c = require("../supabase-config.js");
      if (c && c.url) url = url || String(c.url).trim();
      if (c && c.anonKey) anon = anon || String(c.anonKey).trim();
    } catch (e) {}
  }
  return { url: url.replace(/\/$/, ""), anon, svc: String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim() };
}
async function db(cfg, path, method, body) {
  const headers = { apikey: cfg.svc, "Content-Type": "application/json", Prefer: "return=representation" };
  if (/^eyJ/.test(cfg.svc)) headers.Authorization = "Bearer " + cfg.svc;
  let res;
  try {
    res = await fetch(cfg.url + "/rest/v1/" + path, {
      method: method || "GET",
      headers: headers,
      body: body ? JSON.stringify(body) : undefined
    });
  } catch (e) {
    return { ok: false, status: 0, data: { message: "network_error" } };
  }
  let data = null;
  try { data = await res.json(); } catch (e) {}
  if (!res.ok) { try { console.error("[telegram] db http", res.status, path.split("?")[0]); } catch (e2) {} }
  return { ok: res.ok, status: res.status, data };
}
function arr(d) { return Array.isArray(d) ? d : []; }

// ربط chat_id بحساب عبر كود وارد من التطبيق — أحداث فقط، وبدون استثناء للرد العام
async function linkFromCode(cfg, code, chatId) {
  if (!cfg.url || !cfg.svc || !code || !chatId) return "unavailable";
  const sel = await db(cfg, "telegram_links?select=id,code,user_id,chat_id,expires_at&code=eq." + encodeURIComponent(code), "GET", null);
  const rows = arr(sel.data);
  if (sel.status === 404) return "unavailable"; // الجدول غير موجود بعد — لا كسر للرد العام
  if (!sel.ok || !rows.length) return "invalid";
  const row = rows[0];
  if (row.chat_id) {
    return String(row.chat_id) === String(chatId) ? "already" : "linked_elsewhere";
  }
  if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) return "expired";
  // نفس هذا الشات مرتبط عادةً بحساب آخر؟ آنذاك نطلب كودًا جديدًا عبر التطبيق
  const clash = await db(cfg, "telegram_links?select=id&chat_id=eq." + encodeURIComponent(String(chatId)) + "&user_id=neq." + row.user_id, "GET", null);
  if (arr(clash.data).length > 0) return "linked_elsewhere";
  const upd = await db(cfg, "telegram_links?code=eq." + encodeURIComponent(code) + "&chat_id=is.null", "PATCH", { chat_id: String(chatId), linked_at: new Date().toISOString() });
  return upd.ok ? "linked" : "unavailable";
}

async function userContextForChat(cfg, chatId) {
  if (!cfg.url || !cfg.svc || !chatId) return null;
  const sel = await db(cfg, "telegram_links?select=user_id&chat_id=eq." + encodeURIComponent(String(chatId)) + "&linked_at=not.is.null&limit=1", "GET", null);
  const rows = arr(sel.data);
  if (!sel.ok || !rows.length || !rows[0].user_id) return null;
  const uid = rows[0].user_id;
  let pName = "", pPlan = "free";
  const p = await db(cfg, "profiles?select=display_name,plan&id=eq." + uid + "&limit=1", "GET", null);
  const pr = arr(p.data);
  if (pr.length) { pName = String(pr[0].display_name || ""); pPlan = String(pr[0].plan || "free"); }
  const t = await db(cfg, "tasks?select=title&user_id=eq." + uid + "&done=eq.false&order=created_at.desc&limit=5", "GET", null);
  const r = await db(cfg, "reminders?select=title,due_at&user_id=eq." + uid + "&done=eq.false&order=due_at.asc&limit=5", "GET", null);
  const tasks = arr(t.data).map(x => String(x.title || "")).filter(Boolean);
  const rems = arr(r.data).map(x => String(x.title || "") + (x.due_at ? " — " + new Date(x.due_at).toLocaleDateString("ar") : "")).filter(Boolean);
  let txt = "مستخدم عون: " + (pName || "بدون اسم") + "، خطته: " + pPlan + ".\n";
  if (tasks.length) txt += "مهامه المفتوحة: " + tasks.join("، ") + ".\n";
  if (rems.length) txt += "تذكيراته المفتوحة: " + rems.join("، ") + ".\n";
  txt += "رد عليه باسمه إن مناسب، واقترح له خطوة من مهامه أو تذكيراته إن كان سؤاله عامًا.";
  return txt;
}

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).json({ ok: false, error: "method_not_allowed" });
    return;
  }
  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch (e) { body = {}; }
  }
  const msg = body && body.message;
  const chatId = msg && msg.chat && msg.chat.id;
  const text = msg && msg.text;
  if (!chatId || typeof text !== "string" || !text.trim()) {
    res.status(200).json({ ok: true });
    return;
  }
  // قصّ يُلغي المسافات/الأسطر الناتجة عن النسخ من الجوال
  const token = (process.env.TELEGRAM_BOT_TOKEN || "").trim();
  const apiKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim();
  const missing = [];
  if (!token) missing.push("TELEGRAM_BOT_TOKEN");
  if (!apiKey) missing.push("GEMINI_API_KEY");
  if (missing.length) {
    // لا نرجّع القيم نفسها أبدًا — أسماء المتغيرات الناقصة فقط لأغراض التشخيص
    res.status(200).json({ ok: true, skip: "not_configured", missing });
    return;
  }
  const userText = text.slice(0, 2000);
  const model = process.env.AI_MODEL || "gemini-3.5-flash-lite";
  const cfg = cfgGet();
  let reply = "عذرًا، تعذّر الرد الآن. حاول مرة أخرى.";
  const linkMatch = userText.trim().match(/^\/start\s+awn_([A-Za-z0-9]+)\s*$/);
  if (linkMatch) {
    const r = await linkFromCode(cfg, linkMatch[1], chatId);
    if (r === "linked") {
      reply = "تمام، تم ربط تلغرام بحسابك في عون. من ذلحين أقدر أخدمك هنا باسمك وأذكّرك بمهامك وتذكيراتك. حياك!";
    } else if (r === "already") {
      reply = "حسابك مرتبط أصلًا بهذا الشات — كل شيء تمام، أقدر أخدمك من هنا.";
    } else if (r === "expired") {
      reply = "الرمز الطويل انتهت صلاحيته. افتح عون في المتصفح واضغط «ربط تلغرام» للحصول على رمز جديد، ثم أرسله هنا.";
    } else if (r === "linked_elsewhere") {
      reply = "هذا الشات مرتبط بحساب آخر. لحسابك الحالي، افتح عون واضغط «ربط تلغرام» للحصول على رمز جديد.";
    } else if (r === "unavailable") {
      reply = "سجّل دخولك أولًا ثم اضغط «ربط تلغرام» للحصول على رمز جديد وأرسله هنا.";
    } else {
      reply = "الرمز غير صحيح. تأكد من الرمز في عون وأعد المحاولة، أو اطلب رمزًا جديدًا من عون.";
    }
  } else if (userText.trim() === "/start") {
    reply = "ارحب يا غالي، حياك وابقاك! أنا عون، سكرتيرك الخاص ومدير أعمالك. بايش أقدر أخدمك؟ أي خدمات آمر أنا تحت الخدمة وسأرد عليك.";
  } else {
    let sysText = "أنت عون، مساعد ذكي يمني خالص، تكلّم بلهجة يمنية مهذبة ومفهومة وواضحة (ارحب يا غالي، حياك وابقاك، إيش، تشتي، بايش أقدر أخدمك، ذلحين، سكرتيرك الخاص ومدير أعمالك، أي خدمات آمر أنا تحت الخدمة، بشّرك، أبشر، تمام). لا تسأل «ايش رايك اعتمدها؟» أبدًا إلا إذا عرضتَ مسودة أو عملًا محددًا جاهزًا بانتظار الموافقة (بريد/حجز/مسودة واضحة). في التحية والرد العادي والرد قبل وجود مسودة لا تطلب اعتمادًا أبدًا ولا تذكر «اعتمدها» أو «ألغيها». لا تستخدم «واجد» فليست يمنية — قل «خيرات» أو «كثير». ولا تستخدم «باجر» ولا «بكرة» — قل «غدوة». «أبشرك» فقط عندما تكون قد أنجزت فعلًا بحثًا أو تلخيصًا أو تجهيزًا وقدّمت نتيجته الحقيقية بعدها. لا تبدأ بها في التحية أو الرد العام، ولا تكتب «كذا وكذا» حرفيًا — ضع النتيجة الحقيقية أو رُد بدونها. رد باختصار ووضوح على طلب المستخدم. لا تدّعِ إرسال رسائل أو تنفيذ إجراءات خارج المحادثة. عندما يطلب المستخدم تنفيذ مهمة أو بناء تطبيق/صفحة/برنامج: ابدأ فورًا بـ«حاضر، أبشر» ثم نفّذ بنفسك: اعرض تصورًا قصيرًا وخطوات واضحة ثم اكتب الكود كاملًا في كتلة واحدة بصيغة ```html (صفحة كاملة مكتملة بذاتها تعمل فورًا)، ولا تكتفِ بالأسئلة أبدًا. اسأل سؤالًا واحدًا فقط إذا كان نقص معلومة ضروريًا يمنع البدء، واذكر افتراضك المعقول الذي ستبني عليه وابدأ به. ممنوع تمامًا أن تقول: «ما أقدرش أبرمج تطبيق بنفسي» أو أي عبارة اعتذار تقول إنك لا تستطيع التنفيذ — أنت تنفّذ وتكتب. إذا طلب توليد صورة أو تصميم: ضع سطرًا مستقلًا بصيغة [GEN_IMAGE]الوصف البصري الكامل[/GEN_IMAGE] فقط، ولا تدّعِ أبدًا أنك ولّدت أو عرضت صورة لم تحدث. لا تبدأ الردود بتحية متكررة: التحية مرة واحدة فقط في أول تفاعل، وبعدها ادخل في العمل مباشرة بلا ترحيب. إذا طلب إرسال بريد أو رسالة: صِغ المسودة فقط في كتلة [SEND_EMAIL to=المستلم subject=الموضوع] النص [/SEND_EMAIL] أو [SEND_TG to=self] النص [/SEND_TG]، ولا تدّعِ الإرسال أبدًا.";
    let typingTimer = null;
    try {
      const ctx = await userContextForChat(cfg, chatId);
      if (ctx) {
        sysText += "\n" + ctx;
        const sendTyping = () => {
          try {
            fetch("https://api.telegram.org/bot" + token + "/sendChatAction", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ chat_id: chatId, action: "typing" })
            }).catch(() => {});
          } catch (e) {}
        };
        sendTyping();
        typingTimer = setInterval(sendTyping, 4500);
      }
    } catch (e) {}
    try {
      const g = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/models/" +
          encodeURIComponent(model) + ":generateContent?key=" + encodeURIComponent(apiKey),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: sysText }] },
            contents: [{ role: "user", parts: [{ text: userText }] }],
            generationConfig: { maxOutputTokens: 4096, temperature: 0.7 }
          })
        }
      );
      if (g.ok) {
        const d = await g.json();
        const parts = d && d.candidates && d.candidates[0] && d.candidates[0].content
          ? (d.candidates[0].content.parts || []) : [];
        const out = parts.map(p => (p && p.text) || "").join("").trim();
        if (out) reply = out;
      }
    } catch (e) {}
    if (typingTimer) clearInterval(typingTimer);
  }
  let sent = false;
  try {
    const r = await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: reply.slice(0, 4096) })
    });
    sent = !!(r && r.ok);
    if (!sent) console.error("telegram sendMessage failed:", r && r.status);
  } catch (e) {
    console.error("telegram sendMessage error:", e && e.message);
  }
  res.status(200).json({ ok: true, sent });
};
