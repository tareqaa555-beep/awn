// ============================================================
// عون — ويب هوك واتساب (Vercel Serverless) — WhatsApp Cloud API
// GET  : تحقق Meta من الويب هوك (hub.challenge)
// POST : رسالة واردة → رد Gemini → إرسال عبر Cloud API
// متغيرات Vercel:
//   WHATSAPP_VERIFY_TOKEN     (توكن تحقق تختاره أنت — يُدخل في لوحة Meta)
//   WHATSAPP_APP_SECRET       (سرّ التطبيق من لوحة Meta — للتحقق من توقيع كل POST)
//   WHATSAPP_ACCESS_TOKEN     (توكن وصول دائم من لوحة Meta — لا تضع التوكن في الكود)
//   WHATSAPP_PHONE_NUMBER_ID  (معرّف رقم الهاتف من لوحة Meta)
//   GEMINI_API_KEY / GOOGLE_API_KEY (موجود أصلًا)
//   AI_MODEL                  (اختياري — افتراضي gemini-3.5-flash-lite)
// لا تضع أي توكن في الكود أو GitHub.
// ============================================================
const crypto = require("crypto");

function hmacHex(secret, data) {
  return "sha256=" + crypto.createHmac("sha256", secret).update(data).digest("hex");
}

// Vercel يقرأ جسم الطلب بنفسه ويُعيد البايتات الخام إلى تدفق الطلب
// (restoreBody) حتى يقرأها الكود — فنقرأ بايتات Meta الأصلية من التدفق
// ونوقّع HMAC عليها تمامًا كما وقّعتها Meta. إن تعذّرت القراءة (بيئة
// غير Vercel) نرجع لأشكال إعادة التسلسل القياسية كاحتياط.
function readRawBody(req) {
  return new Promise(function (resolve) {
    let chunks = [];
    let done = false;
    const finish = function () {
      if (!done) { done = true; resolve(Buffer.concat(chunks).toString("utf8")); }
    };
    const timer = setTimeout(finish, 2000);
    try {
      req.on("data", function (c) { chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))); });
      req.on("end", function () { clearTimeout(timer); finish(); });
      req.on("error", function () { clearTimeout(timer); finish(); });
    } catch (e) { clearTimeout(timer); finish(); }
  });
}

// احتياط فقط: إن لم تُقرأ البايتات الخام، نعيد تسلسل الجسم المحلَّل
// بالأشكال القياسية (compact / unicode-escaped / pretty).
function signatureCandidates(req) {
  const list = [];
  if (typeof req.body === "object" && req.body !== null) {
    try {
      const compact = JSON.stringify(req.body);
      list.push(compact);
      list.push(compact
        .replace(/[^\x00-\x7F]/g, function (ch) {
          return "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0");
        })
        .replace(/\//g, "\\/"));
      list.push(JSON.stringify(req.body, null, 2));
    } catch (e) {}
  }
  return list;
}

module.exports = async (req, res) => {
  // ---- 1) تحقق Meta من الويب هوك ----
  if (req.method === "GET") {
    const mode = req.query["hub.mode"];
    const token = req.query["hub.verify_token"];
    const challenge = req.query["hub.challenge"];
    if (mode === "subscribe" && token && token === process.env.WHATSAPP_VERIFY_TOKEN) {
      res.status(200).send(String(challenge || ""));
    } else {
      res.status(403).json({ ok: false, error: "forbidden" });
    }
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ ok: false, error: "method_not_allowed" });
    return;
  }

  // ---- 1ب) التحقق من توقيع Meta قبل أي معالجة ----
  // بدون سرّ التطبيق لا نثق بأي POST — النهاية غير مفعّلة.
  const appSecret = process.env.WHATSAPP_APP_SECRET || "";
  if (!appSecret) {
    res.status(503).json({ ok: false, error: "not_configured" });
    return;
  }
  const gotSig = String(req.headers["x-hub-signature-256"] || "");
  const rawBody = await readRawBody(req);
  const candidates = rawBody ? [rawBody].concat(signatureCandidates(req)) : signatureCandidates(req);
  let sigOk = false;
  for (const cand of candidates) {
    const expected = hmacHex(appSecret, cand || "");
    if (gotSig.length === expected.length) {
      try {
        if (crypto.timingSafeEqual(Buffer.from(gotSig), Buffer.from(expected))) { sigOk = true; break; }
      } catch (e) {}
    }
  }
  if (!sigOk) {
    res.status(403).json({ ok: false, error: "bad_signature" });
    return;
  }

  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch (e) { body = {}; }
  }

  // ---- 2) استخراج أول رسالة نصية واردة (تجاهل تحديثات حالة) ----
  let from = null;
  let text = null;
  try {
    const entry = body && body.entry && body.entry[0];
    const change = entry && entry.changes && entry.changes[0];
    const value = change && change.value;
    const msgs = value && value.messages;
    if (Array.isArray(msgs) && msgs.length) {
      const m = msgs[0];
      from = m.from || null;
      text = (m.text && m.text.body) ? m.text.body : null;
    }
  } catch (e) {}
  if (!from || typeof text !== "string" || !text.trim()) {
    res.status(200).json({ ok: true });
    return;
  }

  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN || "";
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID || "";
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
  if (!accessToken || !phoneNumberId || !apiKey) {
    console.error("whatsapp_send_skip_not_configured");
    res.status(200).json({ ok: true, skip: "not_configured" });
    return;
  }

  const userText = text.slice(0, 2000);
  const model = process.env.AI_MODEL || "gemini-3.5-flash-lite";
  let reply = "عذرًا، تعذّر الرد الآن. حاول مرة أخرى.";
  if (userText.trim() === "/start") {
    reply = "ارحب يا غالي، حياك وابقاك! أنا عون، خدامك. بايش أقدر أخدمك؟ أي خدمات آمر أنا تحت الخدمة وسأرد عليك.";
  } else {
    try {
      const g = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/models/" +
          encodeURIComponent(model) + ":generateContent?key=" + encodeURIComponent(apiKey),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: "أنت عون، مساعد ذكي يمني خالص، تكلّم بلهجة يمنية مهذبة ومفهومة وواضحة (ارحب يا غالي، حياك وابقاك، إيش، تشتي، بايش أقدر أخدمك، ذلحين، سكرتيرك الخاص ومدير أعمالك، أي خدمات آمر أنا تحت الخدمة، بشّرك، أبشر، تمام). عندما يطلب المستخدم تنفيذ مهمة أو بناء تطبيق: ابدأ فورًا بـ«حاضر، أبشر» ونفّذ بنفسك بخطة قصيرة ثم الكود كاملًا في كتلة ```html واحدة، ولا تكتفِ بالأسئلة، وممنوع قول «ما أقدرش أبرمج تطبيق بنفسي» أو أي اعتذار عن التنفيذ. طلبات الصور بصيغة [GEN_IMAGE]الوصف[/GEN_IMAGE] فقط دون ادعاء توليد لم يحدث. التحية مرة واحدة في أول تفاعل فقط ثم العمل مباشرة. لا تسأل «ايش رايك اعتمدها؟» أبدًا إلا إذا عرضتَ مسودة أو عملًا محددًا جاهزًا بانتظار الموافقة (بريد/حجز/مسودة واضحة). في التحية والرد العادي والرد قبل وجود مسودة لا تطلب اعتمادًا أبدًا ولا تذكر «اعتمدها» أو «ألغيها». لا تستخدم «واجد» فليست يمنية — قل «خيرات» أو «كثير». ولا تستخدم «باجر» ولا «بكرة» — قل «غدوة». «أبشرك» فقط عندما تكون قد أنجزت فعلًا بحثًا أو تلخيصًا أو تجهيزًا وقدّمت نتيجته الحقيقية بعدها. لا تبدأ بها في التحية أو الرد العام، ولا تكتب «كذا وكذا» حرفيًا — ضع النتيجة الحقيقية أو رُد بدونها. رد باختصار ووضوح على طلب المستخدم. لا تدّعِ إرسال رسائل أو تنفيذ إجراءات خارج المحادثة." }] },
            contents: [{ role: "user", parts: [{ text: userText }] }],
            generationConfig: { maxOutputTokens: 700, temperature: 0.7 }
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
  }

  // ---- 3) الإرسال عبر WhatsApp Cloud API ----
  let sendOk = false;
  try {
    const snd = await fetch("https://graph.facebook.com/v21.0/" + encodeURIComponent(phoneNumberId) + "/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + accessToken
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: from,
        type: "text",
        text: { preview_url: false, body: reply.slice(0, 4096) }
      })
    });
    sendOk = !!snd.ok;
    if (!snd.ok) console.error("whatsapp_send_failed", snd.status);
  } catch (e) {
    console.error("whatsapp_send_error");
  }
  if (!sendOk) {
    res.status(502).json({ ok: false, error: "send_failed" });
    return;
  }

  res.status(200).json({ ok: true });
};
