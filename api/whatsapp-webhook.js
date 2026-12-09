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
  const appSecret = process.env.WHATSAPP_APP_SECRET || "";
  if (!appSecret) {
    // بدون سر التطبيق لا نثق بأي POST — النهاية غير مفعّلة.
    res.status(503).json({ ok: false, error: "not_configured" });
    return;
  }
  let rawBody;
  if (typeof req.rawBody === "string") rawBody = req.rawBody;
  else if (Buffer.isBuffer(req.body)) rawBody = req.body.toString("utf8");
  else rawBody = JSON.stringify(req.body || {});
  const expected = "sha256=" + crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");
  const got = String(req.headers["x-hub-signature-256"] || "");
  let sigOk = false;
  try {
    sigOk = got.length === expected.length &&
      crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected));
  } catch (e) { sigOk = false; }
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
    res.status(200).json({ ok: true, skip: "not_configured" });
    return;
  }

  const userText = text.slice(0, 2000);
  const model = process.env.AI_MODEL || "gemini-3.5-flash-lite";
  let reply = "عذرًا، تعذّر الرد الآن. حاول مرة أخرى.";
  if (userText.trim() === "/start") {
    reply = "حيّا حيّا بك! أنا عون — مساعدك الذكي. اكتب طلبك وسأرد عليك.";
  } else {
    try {
      const g = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/models/" +
          encodeURIComponent(model) + ":generateContent?key=" + encodeURIComponent(apiKey),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: "أنت عون، مساعد ذكي يمني خالص، تكلّم بلهجة يمنية مهذبة ومفهومة وواضحة (حيّا حيّا بك، إيش، تشتي، بايش أقدر أخدمك، ذلحين، أنا خدامك أنت بس تدلل وأمر وأنا أنفذ، أي خدمات آمر أنا تحت الخدمة، بشّرك، أبشر، تمام). لا تستخدم «واجد» فليست يمنية — قل «خيرات» أو «كثير». ولا تستخدم «باجر» ولا «بكرة» — قل «غدوة». رد باختصار ووضوح على طلب المستخدم. لا تدّعِ إرسال رسائل أو تنفيذ إجراءات خارج المحادثة." }] },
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
  try {
    await fetch("https://graph.facebook.com/v21.0/" + encodeURIComponent(phoneNumberId) + "/messages", {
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
  } catch (e) {}

  res.status(200).json({ ok: true });
};
