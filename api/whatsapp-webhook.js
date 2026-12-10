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
const markers = require("./_markers");

// ---- تخزين معاينة الكود (جدول preview_pages عبر service_role) ----
function cfgGetW() {
  let url = String(process.env.SUPABASE_URL || "").trim();
  let anon = String(process.env.SUPABASE_ANON_KEY || "").trim();
  if (!url || !anon) {
    try {
      const c = require("../supabase-config.js");
      if (c && c.url) url = url || String(c.url).trim();
      if (c && c.anonKey) anon = anon || String(c.anonKey).trim();
    } catch (e) {}
  }
  return { url: url.replace(/\/$/, ""), svc: String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim() };
}
async function savePreviewWa(cfg, html) {
  if (!cfg.url || !cfg.svc || !html) return null;
  try {
    const headers = { apikey: cfg.svc, "Content-Type": "application/json", Prefer: "return=representation" };
    if (/^eyJ/.test(cfg.svc)) headers.Authorization = "Bearer " + cfg.svc;
    const r = await fetch(cfg.url + "/rest/v1/preview_pages", { method: "POST", headers: headers, body: JSON.stringify({ html: html, source: "whatsapp" }) });
    if (!r.ok) return null;
    const rows = await r.json();
    return Array.isArray(rows) && rows.length && rows[0].id ? String(rows[0].id) : null;
  } catch (e) { return null; }
}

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
            systemInstruction: { parts: [{ text: "أنت عون، مساعد ذكي يمني خالص، تكلّم بلهجة يمنية مهذبة ومفهومة وواضحة (ارحب يا غالي، حياك وابقاك، إيش، تشتي، بايش أقدر أخدمك، ذلحين، سكرتيرك الخاص ومدير أعمالك، أي خدمات آمر أنا تحت الخدمة، بشّرك، أبشر، تمام). عندما يطلب المستخدم تنفيذ مهمة أو بناء تطبيق: ابدأ فورًا بـ«حاضر، أبشر» ونفّذ بنفسك بخطة قصيرة ثم الكود كاملًا في كتلة ```html واحدة، ولا تكتفِ بالأسئلة، وممنوع قول «ما أقدرش أبرمج تطبيق بنفسي» أو أي اعتذار عن التنفيذ. إذا طلب توليد صورة أو تصميم: لا يمكنك توليد صورة من واتساب — قل باختصار إن توليد الصور متاح داخل تطبيق عون، واذكر رابطه https://awn-ten.vercel.app، واكتب الوصف البصري المقترح للتصميم في سطرين. لا تستخدم أي علامات داخلية في رسائل واتساب. التحية مرة واحدة في أول تفاعل فقط ثم العمل مباشرة. لا تسأل «ايش رايك اعتمدها؟» أبدًا إلا إذا عرضتَ مسودة أو عملًا محددًا جاهزًا بانتظار الموافقة (بريد/حجز/مسودة واضحة). في التحية والرد العادي والرد قبل وجود مسودة لا تطلب اعتمادًا أبدًا ولا تذكر «اعتمدها» أو «ألغيها». لا تستخدم «واجد» فليست يمنية — قل «خيرات» أو «كثير». ولا تستخدم «باجر» ولا «بكرة» — قل «غدوة». «أبشرك» فقط عندما تكون قد أنجزت فعلًا بحثًا أو تلخيصًا أو تجهيزًا وقدّمت نتيجته الحقيقية بعدها. لا تبدأ بها في التحية أو الرد العام، ولا تكتب «كذا وكذا» حرفيًا — ضع النتيجة الحقيقية أو رُد بدونها. رد باختصار ووضوح على طلب المستخدم. لا تدّعِ إرسال رسائل أو تنفيذ إجراءات خارج المحادثة. إذا سألتَ سؤالًا أو عرضتَ اقتراحًا بانتظار اختيار المستخدم، أضف في آخر ردك كتلة [OPTIONS] فيها من 2 إلى 4 خيارات، كل خيار في سطر بصيغة: العنوان => الرسالة الكاملة المختصرة التي يرسلها المستخدم عند الاختيار، ثم [/OPTIONS]. لا تذكر هذه الرموز ولا كلمة OPTIONS في كلامك الظاهر، فهي رموز داخلية للواجهة فقط. رابط المعاينة يرفق تلقائيًا أسفل ردك — لا تطلب من المستخدم ضغط أي زر غير موجود. استخدم في ردك 1 إلى 3 إيموجي خفيفة مناسبة للنبرة (تحية، شكر، سؤال، فرح، مهمة) بأسلوب يمني طبيعي دون مبالغة أو إفراط، وكحد أقصى 3 إيموجي في الرد الواحد، ولا تضع إيموجي في بطاقات الموافقة للإرسال أو الشروط أو الرسائل الجادة." }] },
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
  }

  // ---- 3) تنظيف العلامات + معاينة/خيارات/مسودات ثم الإرسال ----
  const parsed = markers.parseMarkers(reply);
  const htmls = markers.extractHtml(reply);
  let previewUrl = null;
  if (htmls.length) {
    const pid = await savePreviewWa(cfgGetW(), htmls[0]);
    if (pid) previewUrl = "https://awn-ten.vercel.app/preview/" + pid;
  }
  let outText = parsed.clean;
  if (previewUrl) outText = markers.hideHtmlBlocks(outText);
  if (parsed.drafts.length) {
    const d0 = parsed.drafts[0];
    const dLines = [];
    dLines.push(d0.channel === "email" ? "مسودة بريد للإرسال:" : "مسودة رسالة تلغرام للإرسال:");
    dLines.push("إلى: " + (d0.to || "—"));
    if (d0.subject) dLines.push("الموضوع: " + d0.subject);
    if (d0.body) dLines.push("—\n" + String(d0.body).slice(0, 2000));
    dLines.push("اعتمدها من تطبيق عون: https://awn-ten.vercel.app");
    outText = outText ? outText + "\n\n" + dLines.join("\n") : dLines.join("\n");
  } else if (parsed.opts.length) {
    outText += "\n\nاختر برقمها:\n" + parsed.opts.map(function (o, i) { return (i + 1) + ") " + o.label; }).join("\n");
  }
  if (previewUrl) outText += "\n\nمعاينة الكود:\n" + previewUrl;
  if (!outText && parsed.gen.length) outText = "توليد الصور متاح داخل تطبيق عون — افتح https://awn-ten.vercel.app واطلب التصميم هناك.";
  if (!outText) outText = "عذرًا، تعذّر الرد الآن. حاول مرة أخرى.";
  reply = String(outText).slice(0, 4096);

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
        text: { preview_url: false, body: reply }
      })
    });
    sendOk = !!snd.ok;
    if (!snd.ok) console.error("whatsapp_send_failed", snd.status);
  } catch (e) {
    console.error("whatsapp_send_error");
  }
  // ملف المعاينة نفسه كرسالة مستند (أفضل جهد — فشله لا يلغي نجاح النص)
  if (sendOk && previewUrl) {
    try {
      const doc = await fetch("https://graph.facebook.com/v21.0/" + encodeURIComponent(phoneNumberId) + "/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + accessToken },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: from,
          type: "document",
          document: { link: previewUrl, filename: "awn-preview.html", caption: "معاينة عون — ملف HTML" }
        })
      });
      if (!doc.ok) console.error("whatsapp_doc_failed", doc.status);
    } catch (e) { console.error("whatsapp_doc_error"); }
  }
  if (!sendOk) {
    res.status(502).json({ ok: false, error: "send_failed" });
    return;
  }

  res.status(200).json({ ok: true });
};
