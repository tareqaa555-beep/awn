// ============================================================
// عون — ويب هوك تلغرام (marker: telegramEnvFix-20261210) (Vercel Serverless)
// يستقبل تحديثات تلغرام، يرد عبر Gemini ثم يرسل عبر sendMessage.
// متغيرات Vercel:
//   TELEGRAM_BOT_TOKEN  (إجباري — توكن البوت من BotFather)
//   GEMINI_API_KEY      (أو GOOGLE_API_KEY — موجود أصلًا)
//   AI_MODEL            (اختياري — افتراضي gemini-3.5-flash-lite)
// لا تضع التوكن في الكود أو GitHub.
// ============================================================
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
            systemInstruction: { parts: [{ text: "أنت عون، مساعد ذكي يمني خالص، تكلّم بلهجة يمنية مهذبة ومفهومة وواضحة (ارحب يا غالي، حياك وابقاك، إيش، تشتي، بايش أقدر أخدمك، ذلحين، أنا خدامك أنت بس تدلل وأمر وأنا أنفذ، أي خدمات آمر أنا تحت الخدمة، بشّرك، أبشر، تمام). لا تسأل «ايش رايك اعتمدها؟» أبدًا إلا إذا عرضتَ مسودة أو عملًا محددًا جاهزًا بانتظار الموافقة (بريد/حجز/مسودة واضحة). في التحية والرد العادي والرد قبل وجود مسودة لا تطلب اعتمادًا أبدًا ولا تذكر «اعتمدها» أو «ألغيها». لا تستخدم «واجد» فليست يمنية — قل «خيرات» أو «كثير». ولا تستخدم «باجر» ولا «بكرة» — قل «غدوة». «أبشرك» فقط عندما تكون قد أنجزت فعلًا بحثًا أو تلخيصًا أو تجهيزًا وقدّمت نتيجته الحقيقية بعدها. لا تبدأ بها في التحية أو الرد العام، ولا تكتب «كذا وكذا» حرفيًا — ضع النتيجة الحقيقية أو رُد بدونها. رد باختصار ووضوح على طلب المستخدم. لا تدّعِ إرسال رسائل أو تنفيذ إجراءات خارج المحادثة." }] },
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
