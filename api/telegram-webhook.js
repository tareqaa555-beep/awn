// ============================================================
// عون — ويب هوك تلغرام (marker: telegramEmoji-20261210) (Vercel Serverless)
// يستقبل تحديثات تلغرام: ربط حساب ( /start awn_<code> ) + رد شخصي عبر Gemini
// لمن ربط حسابه، ورد عام للغرباء.
// جديد: معاينة كود برابط حقيقي (preview_pages + /preview/<id>)،
// خيارات قابلة للضغط (inline keyboard عبر bot_cards)، وبطاقات
// موافقة إرسال (اعتماد وإرسال / تعديل الصياغة / إلغاء) بنفس
// قاعدة الموافقة الصارمة: لا إرسال أبدًا بدون ضغطة اعتماد.
// متغيرات Vercel:
//   TELEGRAM_BOT_TOKEN        (إجباري — توكن البوت من BotFather)
//   GEMINI_API_KEY            (أو GOOGLE_API_KEY — موجود أصلًا)
//   AI_MODEL                  (اختياري — افتراضي gemini-3.5-flash-lite)
//   SUPABASE_URL              (للربط وسياق المستخدم والمعاينات)
//   SUPABASE_SERVICE_ROLE_KEY (للربط وسياق المستخدم)
//   GOOGLE_CLIENT_ID/SECRET   (لإرسال البريد بعد اعتماد تلغرام)
// لا تضع التوكن أو المفاتيح في الكود أو GitHub.
// ============================================================
const markers = require("./_markers");

let googleMod = null;
try { googleMod = require("./_google"); } catch (e) { googleMod = null; }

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
  let r;
  try {
    r = await fetch(cfg.url + "/rest/v1/" + path, {
      method: method || "GET",
      headers: headers,
      body: body ? JSON.stringify(body) : undefined
    });
  } catch (e) {
    return { ok: false, status: 0, data: { message: "network_error" } };
  }
  let data = null;
  try { data = await r.json(); } catch (e) {}
  if (!r.ok) { try { console.error("[telegram] db http", r.status, path.split("?")[0]); } catch (e2) {} }
  return { ok: r.ok, status: r.status, data: data };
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

async function chatForUser(cfg, uid) {
  const s = await db(cfg, "telegram_links?select=chat_id&user_id=eq." + uid + "&chat_id=not.is.null&limit=1", "GET", null);
  if (!s.ok) return { error: "db_error", chatId: null };
  const rows = arr(s.data);
  return { chatId: rows.length && rows[0].chat_id ? String(rows[0].chat_id) : null, error: null };
}

async function linkedUserId(cfg, chatId) {
  if (!cfg.url || !cfg.svc || !chatId) return null;
  const r = await db(cfg, "telegram_links?select=user_id&chat_id=eq." + encodeURIComponent(String(chatId)) + "&linked_at=not.is.null&limit=1", "GET", null);
  const rows = arr(r.data);
  return r.ok && rows.length && rows[0].user_id ? String(rows[0].user_id) : null;
}

// ---- Bot API ----
async function tgApi(token, method, payload) {
  try {
    const r = await fetch("https://api.telegram.org/bot" + token + "/" + method, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload || {})
    });
    let data = null;
    try { data = await r.json(); } catch (e) {}
    return { ok: !!(r && r.ok), status: r && r.status, data: data };
  } catch (e) {
    return { ok: false, status: 0, data: null };
  }
}

// اختيار إيموجي تفاعلي خفيف حسب النبرة/المعنى (واحد فقط)
function pickReactionEmoji(text) {
  const s = String(text || "").trim();
  if (!s) return null;
  if (/(مرحب|سلام|ارحب|هلا|حياك|صباح|مساء|السلام|هاي)/.test(s)) return "👋";
  if (/(شكرا|اشكرك|ممنون|يعطيك|تسلم)/.test(s)) return "🙏";
  if (/(مبارك|احسنت|ممتاز|رائع|جميل|سعيد|فرح|ضحك|نجاح|ناجح|مبروك)/.test(s)) return "🎉";
  if (/(احب|حب|قلبي|عشق|😍|❤️|اعجبني)/.test(s)) return "❤️";
  if (/(اسف|اعتذر|خطأ|مشكلة|فشل)/.test(s)) return "😢";
  if (/(؟|\?|كيف|ماذا|متى|وين|من|ايش|هل|ليش|لماذا|اذا|إذا)/.test(s)) return "🤔";
  if (/(ابن|سوي|نفذ|اعمل|برمجة|تطبيق|صورة|تصميم|صممه|ابعث|ارسال|ارسل|اكتب|اعرض|سوّ|بدا|ابدأ)/.test(s)) return "👍";
  return null;
}
async function reactToUserMessage(token, chatId, messageId, text) {
  const emoji = pickReactionEmoji(text);
  if (!emoji || !messageId) return;
  try {
    await tgApi(token, "setMessageReaction", {
      chat_id: chatId,
      message_id: messageId,
      reaction: [{ type: "emoji", emoji: emoji }]
    });
  } catch (e) {}
}

// ---- إرسال بريد بعد اعتماد صريح (نفس مسار api/google-mail.js) ----
function encSubject(s) {
  const str = String(s || "");
  if (/[^\x00-\x7F]/.test(str)) {
    return "=?UTF-8?B?" + Buffer.from(str, "utf8").toString("base64") + "?=";
  }
  return str;
}
async function gmailSend(userId, to, subject, bodyText) {
  if (!googleMod) return { ok: false, reason: "google_not_connected" };
  const token = await googleMod.validAccessToken(userId);
  if (!token) return { ok: false, reason: "google_not_connected" };
  const raw =
    "To: " + to + "\r\n" +
    "Subject: " + encSubject(subject) + "\r\n" +
    "MIME-Version: 1.0\r\n" +
    "Content-Type: text/plain; charset=utf-8\r\n\r\n" +
    String(bodyText || "");
  try {
    const cr = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/drafts", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ message: { raw: googleMod.b64urlEncode(raw) } })
    });
    if (!cr.ok) return { ok: false, reason: "gmail_draft_failed" };
    const cj = await cr.json();
    const sr = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/drafts/send", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ id: cj.id })
    });
    if (!sr.ok) return { ok: false, reason: "gmail_send_failed" };
    return { ok: true };
  } catch (e) { return { ok: false, reason: "gmail_unreachable" }; }
}

// حلّ مستلم تلغرام مثل api/telegram-send.js: self = شات المرسل المربوط نفسه
async function resolveTgTarget(cfg, senderUid, toRaw) {
  const to = String(toRaw || "").trim();
  if (!to || to.toLowerCase() === "self") {
    if (!senderUid) return { chatId: null, label: "نفسك", error: null };
    const mine = await chatForUser(cfg, senderUid);
    return { chatId: mine.chatId, label: "نفسك", error: mine.error };
  }
  const isEmail = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to);
  const col = isEmail ? "email" : "display_name";
  const s = await db(cfg, "profiles?select=id,email,display_name&" + col + "=ilike." + encodeURIComponent(to) + "&limit=3", "GET", null);
  if (!s.ok) return { chatId: null, label: to, error: "db_error" };
  const rows = arr(s.data);
  if (!rows.length) return { chatId: null, label: to, error: "recipient_not_found" };
  if (rows.length > 1 && !isEmail) return { chatId: null, label: to, error: "recipient_ambiguous" };
  const recip = rows[0];
  const theirs = await chatForUser(cfg, String(recip.id));
  return { chatId: theirs.chatId, label: recip.display_name || recip.email || to, error: theirs.error };
}

// ---- تخزين المعاينة والبطاقات (جداول preview_pages و bot_cards) ----
async function savePreview(cfg, html, userId, source) {
  if (!cfg.url || !cfg.svc || !html) return null;
  try {
    const r = await db(cfg, "preview_pages", "POST", { html: html, user_id: userId || null, source: source || "telegram" });
    const rows = arr(r.data);
    if (r.ok && rows.length && rows[0].id) return String(rows[0].id);
  } catch (e) {}
  return null;
}
async function saveCard(cfg, chatId, kind, payload) {
  if (!cfg.url || !cfg.svc || !chatId || !kind) return null;
  try {
    const r = await db(cfg, "bot_cards", "POST", { chat_id: String(chatId), kind: kind, payload: payload });
    const rows = arr(r.data);
    if (r.ok && rows.length && rows[0].id) return String(rows[0].id);
  } catch (e) {}
  return null;
}
async function getCard(cfg, id) {
  if (!cfg.url || !cfg.svc || !id) return null;
  const r = await db(cfg, "bot_cards?select=id,chat_id,kind,payload&id=eq." + encodeURIComponent(id) + "&limit=1", "GET", null);
  const rows = arr(r.data);
  return r.ok && rows.length ? rows[0] : null;
}
async function deleteCard(cfg, id) {
  if (!cfg.url || !cfg.svc || !id) return;
  try { await db(cfg, "bot_cards?id=eq." + encodeURIComponent(id), "DELETE", null); } catch (e) {}
}
async function pendingEditCard(cfg, chatId) {
  if (!cfg.url || !cfg.svc || !chatId) return null;
  const r = await db(cfg, "bot_cards?select=id,chat_id,kind,payload,created_at&chat_id=eq." + encodeURIComponent(String(chatId)) + "&kind=eq.send_edit&order=created_at.desc&limit=1", "GET", null);
  const rows = arr(r.data);
  if (!r.ok || !rows.length) return null;
  const row = rows[0];
  if (row.created_at && (Date.now() - new Date(row.created_at).getTime()) > 30 * 60 * 1000) {
    deleteCard(cfg, row.id);
    return null;
  }
  return row;
}

// ---- بناء نص الرسالة + الأزرار من رد النموذج الخام (تنظيف العلامات أولًا) ----
async function buildSend(cfg, chatId, rawReply) {
  const parsed = markers.parseMarkers(rawReply);
  const htmls = markers.extractHtml(rawReply);
  let previewId = null, previewUrl = null;
  if (htmls.length) {
    const uid = await linkedUserId(cfg, chatId);
    previewId = await savePreview(cfg, htmls[0], uid, "telegram");
    if (previewId) previewUrl = "https://awn-ten.vercel.app/preview/" + previewId;
  }
  let clean = parsed.clean;
  if (previewUrl) clean = markers.hideHtmlBlocks(clean);
  const rows = [];
  const draft = parsed.drafts.length ? parsed.drafts[0] : null;
  if (draft) {
    const cardId = await saveCard(cfg, chatId, "send", { draft: draft });
    const lines = [];
    lines.push(draft.channel === "email" ? "مسودة بريد للإرسال:" : "مسودة رسالة تلغرام للإرسال:");
    lines.push("إلى: " + (draft.to || "—"));
    if (draft.subject) lines.push("الموضوع: " + draft.subject);
    if (draft.body) lines.push("—\n" + String(draft.body).slice(0, 2500));
    lines.push(cardId ? "راجعها واختر: اعتماد وإرسال / تعديل الصياغة / إلغاء" : "حفظها من تطبيق عون: https://awn-ten.vercel.app");
    clean = clean ? clean + "\n\n" + lines.join("\n") : lines.join("\n");
    if (cardId) {
      rows.push([
        { text: "اعتماد وإرسال", callback_data: "s:" + cardId + ":approve" },
        { text: "تعديل الصياغة", callback_data: "s:" + cardId + ":edit" },
        { text: "إلغاء", callback_data: "s:" + cardId + ":cancel" }
      ]);
    }
  } else if (parsed.opts.length) {
    const cardId = await saveCard(cfg, chatId, "options", { opts: parsed.opts });
    if (cardId) {
      parsed.opts.forEach(function (o, i) {
        rows.push([{ text: String(o.label).slice(0, 60), callback_data: "o:" + cardId + ":" + i }]);
      });
    } else {
      clean += "\n\nاختر برقمها:\n" + parsed.opts.map(function (o, i) { return (i + 1) + ") " + o.label; }).join("\n");
    }
  }
  if (previewUrl) {
    rows.unshift([
      { text: "فتح المعاينة", url: previewUrl },
      { text: "تنزيل HTML", callback_data: "d:" + previewId }
    ]);
    clean += "\n\nمعاينة الكود: " + previewUrl;
  }
  if (!clean && parsed.gen.length) {
    clean = "توليد الصور متاح داخل تطبيق عون — افتح https://awn-ten.vercel.app واطلب التصميم هناك.";
  }
  if (!clean) clean = "عذرًا، تعذّر الرد الآن. حاول مرة أخرى.";
  return { text: String(clean).slice(0, 4096), markup: rows.length ? { inline_keyboard: rows } : null };
}
async function sendBuilt(token, chatId, built) {
  const payload = { chat_id: chatId, text: built.text };
  if (built.markup) payload.reply_markup = built.markup;
  const r = await tgApi(token, "sendMessage", payload);
  if (!r.ok) console.error("telegram sendMessage failed:", r.status);
  return r.ok;
}

// ---- تشغيل النموذج على رسالة مستخدم ----
async function runModel(cfg, token, apiKey, model, chatId, userText) {
  let sysText = "أنت عون، مساعد ذكي يمني خالص، تكلّم بلهجة يمنية مهذبة ومفهومة وواضحة (ارحب يا غالي، حياك وابقاك، إيش، تشتي، بايش أقدر أخدمك، ذلحين، سكرتيرك الخاص ومدير أعمالك، أي خدمات آمر أنا تحت الخدمة، بشّرك، أبشر، تمام). لا تسأل «ايش رايك اعتمدها؟» أبدًا إلا إذا عرضتَ مسودة أو عملًا محددًا جاهزًا بانتظار الموافقة (بريد/حجز/مسودة واضحة). في التحية والرد العادي والرد قبل وجود مسودة لا تطلب اعتمادًا أبدًا ولا تذكر «اعتمدها» أو «ألغيها». لا تستخدم «واجد» فليست يمنية — قل «خيرات» أو «كثير». ولا تستخدم «باجر» ولا «بكرة» — قل «غدوة». «أبشرك» فقط عندما تكون قد أنجزت فعلًا بحثًا أو تلخيصًا أو تجهيزًا وقدّمت نتيجته الحقيقية بعدها. لا تبدأ بها في التحية أو الرد العام، ولا تكتب «كذا وكذا» حرفيًا — ضع النتيجة الحقيقية أو رُد بدونها. رد باختصار ووضوح على طلب المستخدم. لا تدّعِ إرسال رسائل أو تنفيذ إجراءات خارج المحادثة. عندما يطلب المستخدم تنفيذ مهمة أو بناء تطبيق/صفحة/برنامج: ابدأ فورًا بـ«حاضر، أبشر» ثم نفّذ بنفسك: اعرض تصورًا قصيرًا وخطوات واضحة ثم اكتب الكود كاملًا في كتلة واحدة بصيغة ```html (صفحة كاملة مكتملة بذاتها تعمل فورًا)، ولا تكتفِ بالأسئلة أبدًا. اسأل سؤالًا واحدًا فقط إذا كان نقص معلومة ضروريًا يمنع البدء، واذكر افتراضك المعقول الذي ستبني عليه وابدأ به. ممنوع تمامًا أن تقول: «ما أقدرش أبرمج تطبيق بنفسي» أو أي عبارة اعتذار تقول إنك لا تستطيع التنفيذ — أنت تنفّذ وتكتب. إذا طلب توليد صورة أو تصميم: لا يمكنك توليد صورة من تلغرام — قل باختصار إن توليد الصور متاح داخل تطبيق عون، واذكر رابطه https://awn-ten.vercel.app، واكتب الوصف البصري المقترح للتصميم في سطرين. لا تستخدم أي علامات داخلية في رسائل تلغرام. لا تبدأ الردود بتحية متكررة: التحية مرة واحدة فقط في أول تفاعل، وبعدها ادخل في العمل مباشرة بلا ترحيب. إذا طلب إرسال بريد أو رسالة: صِغ المسودة فقط في كتلة [SEND_EMAIL to=المستلم subject=الموضوع] النص [/SEND_EMAIL] أو [SEND_TG to=self] النص [/SEND_TG]، ولا تدّعِ الإرسال أبدًا. إذا سألتَ سؤالًا أو عرضتَ اقتراحًا بانتظار اختيار المستخدم، أضف في آخر ردك كتلة [OPTIONS] فيها من 2 إلى 4 خيارات، كل خيار في سطر بصيغة: العنوان => الرسالة الكاملة المختصرة التي يرسلها المستخدم عند الضغط على الخيار، ثم [/OPTIONS]. مثال: نعم، أكمل => نعم، أكمل. لا تذكر هذه الرموز ولا كلمة OPTIONS في كلامك الظاهر، فهي رموز داخلية للواجهة فقط. رابط المعاينة والأزرار ترفقها المنصة تلقائيًا أسفل ردك — لا تطلب من المستخدم ضغط أي زر غير موجود. استخدم في ردك 1 إلى 3 إيموجي خفيفة مناسبة للنبرة (تحية، شكر، سؤال، فرح، مهمة) بأسلوب يمني طبيعي دون مبالغة أو إفراط، وزّعها بروح عفوية؛ كحد أقصى 3 إيموجي في الرد الواحد، ولا تضع إيموجي في بطاقات الموافقة للإرسال أو الشروط أو الرسائل الجادة (تأكيد، رفض، إرسال).";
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
  let reply = "عذرًا، تعذّر الرد الآن. حاول مرة أخرى.";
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
  return reply;
}

// ---- معالجة الضغطات: o:<id>:<idx> خيار | s:<id>:<action> مسودة | d:<id> تنزيل ----
async function handleCallback(cfg, token, apiKey, model, cq) {
  const cbId = (cq && cq.id) || "";
  const data = String((cq && cq.data) || "");
  const chatId = cq && cq.message && cq.message.chat && cq.message.chat.id;
  if (!chatId) { await tgApi(token, "answerCallbackQuery", { callback_query_id: cbId }); return; }
  const parts = data.split(":");
  const kind = parts[0];
  if (kind === "d" && parts[1]) {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cbId, text: "جاري تجهيز HTML" });
    await tgApi(token, "sendDocument", {
      chat_id: chatId,
      document: "https://awn-ten.vercel.app/preview/" + parts[1] + "?dl=1",
      caption: "معاينة عون — ملف HTML"
    });
    return;
  }
  if (kind === "o" && parts[1] && parts[2] !== undefined) {
    const card = await getCard(cfg, parts[1]);
    if (!card || String(card.chat_id) !== String(chatId) || card.kind !== "options" || !card.payload || !Array.isArray(card.payload.opts)) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cbId, text: "انتهت صلاحية البطاقة" }); return;
    }
    const opt = card.payload.opts[Number(parts[2])];
    if (!opt || !opt.msg) { await tgApi(token, "answerCallbackQuery", { callback_query_id: cbId, text: "خيار غير صالح" }); return; }
    deleteCard(cfg, parts[1]);
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cbId, text: "تمام" });
    const raw = await runModel(cfg, token, apiKey, model, chatId, String(opt.msg).slice(0, 2000));
    const built = await buildSend(cfg, chatId, raw);
    await sendBuilt(token, chatId, built);
    return;
  }
  if (kind === "s" && parts[1] && parts[2]) {
    const action = parts[2];
    const card = await getCard(cfg, parts[1]);
    if (!card || String(card.chat_id) !== String(chatId) || card.kind !== "send" || !card.payload || !card.payload.draft) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cbId, text: "انتهت صلاحية البطاقة" }); return;
    }
    const draft = card.payload.draft;
    if (action === "cancel") {
      deleteCard(cfg, parts[1]);
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cbId, text: "تم الإلغاء" });
      await tgApi(token, "sendMessage", { chat_id: chatId, text: "تم الإلغاء — ما انرسل شي." });
      return;
    }
    if (action === "edit") {
      try { await db(cfg, "bot_cards?kind=eq.send&id=eq." + encodeURIComponent(parts[1]), "PATCH", { kind: "send_edit" }); } catch (e) {}
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cbId, text: "عدّل الصياغة" });
      await tgApi(token, "sendMessage", { chat_id: chatId, text: "أرسل النص المعدّل هنا وسأعرضه لك للاعتماد مجددًا قبل أي إرسال." });
      return;
    }
    if (action === "approve") {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cbId, text: "جاري الإرسال..." });
      deleteCard(cfg, parts[1]); // منع التكرار
      const uid = await linkedUserId(cfg, chatId);
      let resultLine;
      if (!uid) {
        resultLine = "لازم يكون حسابك مرتبطًا بعون أولًا — اربط من الإعدادات ثم أعد الطلب.";
      } else if (draft.channel === "email") {
        const to = String(draft.to || "").trim();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) {
          resultLine = "عنوان البريد غير صحيح — ما انرسل شي.";
        } else {
          const gr = await gmailSend(uid, to, draft.subject || "", draft.body || "");
          resultLine = gr.ok
            ? "تم إرسال البريد إلى " + to + " ✓"
            : (gr.reason === "google_not_connected"
              ? "لازم تربط Google أولًا عشان أرسل البريد — اربط من تطبيق عون ثم حاول ثانية."
              : "تعذّر الإرسال: " + gr.reason + " — ما انرسل شي.");
        }
      } else {
        const tg = await resolveTgTarget(cfg, uid, draft.to);
        if (!tg.chatId) {
          resultLine = tg.error === "recipient_not_found" || tg.error === "recipient_ambiguous"
            ? "المستلم غير موجود في عون — ما انرسل شي."
            : "المستلم لم يربط تلغرام بالبوت بعد — ما انرسل شي.";
        } else {
          const rr = await tgApi(token, "sendMessage", { chat_id: tg.chatId, text: String(draft.body || "").slice(0, 4096) });
          resultLine = rr.ok ? "تم إرسال رسالة تلغرام ✓" : "تعذّر الإرسال — ما انرسل شي.";
        }
      }
      await tgApi(token, "sendMessage", { chat_id: chatId, text: resultLine });
      return;
    }
  }
  await tgApi(token, "answerCallbackQuery", { callback_query_id: cbId });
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
  const cfg = cfgGet();
  const model = process.env.AI_MODEL || "gemini-3.5-flash-lite";

  // ---- ضغطات الأزرار ----
  const cq = body && body.callback_query;
  if (cq) {
    try { await handleCallback(cfg, token, apiKey, model, cq); } catch (e) { try { console.error("[telegram] callback error", e && e.message); } catch (e2) {} }
    res.status(200).json({ ok: true });
    return;
  }

  const msg = body && body.message;
  const chatId = msg && msg.chat && msg.chat.id;
  const text = msg && msg.text;
  if (!chatId || typeof text !== "string" || !text.trim()) {
    res.status(200).json({ ok: true });
    return;
  }
  const userText = text.slice(0, 2000);
  // تفاعل بالإيموجي على رسالة المستخدم (أفضل جهد — لا يوقف الرد)
  try { await reactToUserMessage(token, chatId, msg.message_id, userText); } catch (e) {}
  let reply = "عذرًا، تعذّر الرد الآن. حاول مرة أخرى.";
  const linkMatch = userText.trim().match(/^\/start\s+awn_([A-Za-z0-9]+)\s*$/);
  if (linkMatch) {
    const r = await linkFromCode(cfg, linkMatch[1], chatId);
    if (r === "linked") {
      reply = "تمام، تم ربط تلغرام بحسابك في عون. من ذلحين أقدر أخدمك هنا باسمك وأذكّرك بمهامك وتذكيراتك. حياك! 🎉";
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
    const sent = await sendBuilt(token, chatId, { text: reply, markup: null });
    res.status(200).json({ ok: true, sent: sent });
    return;
  } else if (userText.trim() === "/start") {
    reply = "ارحب يا غالي، حياك وابقاك! 👋 أنا عون، سكرتيرك الخاص ومدير أعمالك. بايش أقدر أخدمك؟ أي خدمات آمر أنا تحت الخدمة وسأرد عليك.";
    const sent = await sendBuilt(token, chatId, { text: reply, markup: null });
    res.status(200).json({ ok: true, sent: sent });
    return;
  }

  // ---- تعديل معلق لمسودة إرسال؟ (رسالتك التالية هي النص المعدّل) ----
  let editHandled = false;
  try {
    const editCard = await pendingEditCard(cfg, chatId);
    if (editCard && editCard.payload && editCard.payload.draft) {
      const d0 = editCard.payload.draft;
      deleteCard(cfg, editCard.id);
      const raw = (d0.channel === "email"
        ? "[SEND_EMAIL to=" + (d0.to || "") + " subject=" + (d0.subject || "") + "]"
        : "[SEND_TG to=" + (d0.to || "self") + "]")
        + "\n" + userText.slice(0, 4000)
        + (d0.channel === "email" ? "\n[/SEND_EMAIL]" : "\n[/SEND_TG]");
      const built = await buildSend(cfg, chatId, raw);
      const sent = await sendBuilt(token, chatId, built);
      res.status(200).json({ ok: true, sent: sent });
      editHandled = true;
    }
  } catch (e) { try { console.error("[telegram] edit flow error", e && e.message); } catch (e2) {} }
  if (editHandled) return;

  // ---- رد النموذج العادي ----
  const raw = await runModel(cfg, token, apiKey, model, chatId, userText);
  const built = await buildSend(cfg, chatId, raw);
  const sent = await sendBuilt(token, chatId, built);
  // تنظيف متقطع لبطاقات/معاينات قديمة
  if (Math.random() < 0.05) {
    try { await db(cfg, "bot_cards?created_at=lt." + encodeURIComponent(new Date(Date.now() - 7 * 864e5).toISOString()), "DELETE", null); } catch (e) {}
    try { await db(cfg, "preview_pages?created_at=lt." + encodeURIComponent(new Date(Date.now() - 30 * 864e5).toISOString()), "DELETE", null); } catch (e) {}
  }
  res.status(200).json({ ok: true, sent: sent });
};
