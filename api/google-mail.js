// ============================================================
// عون — إدارة Gmail عبر Google API (للمستخدم المربوط فقط)
// POST /api/google-mail  { action: "list"|"get"|"draft"|"send"|"send-draft", ... }
// action "send"/"send-draft" تشترط confirm:true من الواجهة بعد موافقة المستخدم — لا إرسال صامت أبدًا.
// يتطلب: Authorization: Bearer <توكن Supabase للمستخدم>
// الإرسال يتم فقط بعد موافقة المستخدم داخل التطبيق — لا إرسال تلقائي.
// ============================================================
const g = require("./_google");

async function gmailFetch(path, token, options) {
  const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/" + path, Object.assign({}, options || {}, {
    headers: Object.assign({ Authorization: "Bearer " + token }, (options && options.headers) || {})
  }));
  return res;
}

function headerVal(headers, name) {
  const h = (headers || []).find(x => (x.name || "").toLowerCase() === name.toLowerCase());
  return h ? h.value : "";
}

function findTextPlain(payload, out) {
  out = out || [];
  if (!payload) return out;
  if ((payload.mimeType || "").toLowerCase() === "text/plain" && payload.body && payload.body.data) {
    out.push(g.b64urlDecode(payload.body.data));
  }
  const parts = payload.parts || [];
  for (const p of parts) findTextPlain(p, out);
  return out;
}

function encSubject(s) {
  const str = String(s || "");
  if (/[^\x00-\x7F]/.test(str)) {
    return "=?UTF-8?B?" + Buffer.from(str, "utf8").toString("base64") + "?=";
  }
  return str;
}

module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (req.method !== "POST") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  const v = await g.verifyUser(req);
  if (v.error) {
    res.status(v.status).json({ error: v.error });
    return;
  }

  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch (e) { body = {}; }
  }
  const action = body && body.action;

  const token = await g.validAccessToken(v.user.id);
  if (!token) {
    res.status(400).json({ error: "google_not_connected" });
    return;
  }

  try {
    if (action === "list") {
      const q = body.q ? "&q=" + encodeURIComponent(String(body.q)) : "";
      const r = await gmailFetch("messages?maxResults=20" + q, token);
      if (!r.ok) { res.status(502).json({ error: "gmail_list_failed", status: r.status }); return; }
      const d = await r.json();
      const ids = (d.messages || []).map(m => m.id);
      const out = [];
      for (const id of ids) {
        const m = await gmailFetch(
          "messages/" + encodeURIComponent(id) +
          "?format=METADATA&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date",
          token
        );
        if (!m.ok) continue;
        const j = await m.json();
        out.push({
          id,
          from: headerVal(j.payload && j.payload.headers, "From"),
          subject: headerVal(j.payload && j.payload.headers, "Subject"),
          date: headerVal(j.payload && j.payload.headers, "Date"),
          snippet: j.snippet || ""
        });
      }
      res.status(200).json({ emails: out });
      return;
    }

    if (action === "get") {
      const id = String(body.id || "");
      if (!id) { res.status(400).json({ error: "missing_id" }); return; }
      const r = await gmailFetch("messages/" + encodeURIComponent(id) + "?format=FULL", token);
      if (!r.ok) { res.status(502).json({ error: "gmail_get_failed", status: r.status }); return; }
      const j = await r.json();
      const headers = j.payload && j.payload.headers;
      const texts = findTextPlain(j.payload);
      res.status(200).json({
        id,
        from: headerVal(headers, "From"),
        subject: headerVal(headers, "Subject"),
        date: headerVal(headers, "Date"),
        body: texts.join("\n").slice(0, 12000)
      });
      return;
    }

    if (action === "draft") {
      const to = String(body.to || "").trim();
      const subject = String(body.subject || "");
      const text = String(body.body || "");
      if (!to) { res.status(400).json({ error: "missing_to" }); return; }
      const raw =
        "To: " + to + "\r\n" +
        "Subject: " + encSubject(subject) + "\r\n" +
        "MIME-Version: 1.0\r\n" +
        "Content-Type: text/plain; charset=utf-8\r\n\r\n" +
        text;
      const r = await gmailFetch("drafts", token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: { raw: g.b64urlEncode(raw) } })
      });
      if (!r.ok) { res.status(502).json({ error: "gmail_draft_failed", status: r.status }); return; }
      const j = await r.json();
      res.status(200).json({ draft_id: j.id });
      return;
    }

    if (action === "send") {
      // إنشاء مسودة ثم إرسالها — يُستدعى فقط بعد موافقة صريحة داخل التطبيق
      if (body.confirm !== true) { res.status(400).json({ error: "approval_required" }); return; }
      const to = String(body.to || "").trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) { res.status(400).json({ error: "invalid_to" }); return; }
      const subject = String(body.subject || "");
      const text = String(body.body || "");
      if (!to) { res.status(400).json({ error: "missing_to" }); return; }
      const raw =
        "To: " + to + "\r\n" +
        "Subject: " + encSubject(subject) + "\r\n" +
        "MIME-Version: 1.0\r\n" +
        "Content-Type: text/plain; charset=utf-8\r\n\r\n" +
        text;
      const cr = await gmailFetch("drafts", token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: { raw: g.b64urlEncode(raw) } })
      });
      if (!cr.ok) { res.status(502).json({ error: "gmail_draft_failed", status: cr.status }); return; }
      const cj = await cr.json();
      const sr = await gmailFetch("drafts/send", token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: cj.id })
      });
      if (!sr.ok) { res.status(502).json({ error: "gmail_send_failed", status: sr.status }); return; }
      res.status(200).json({ sent: true });
      return;
    }

    if (action === "send-draft") {
      // إرسال مسودة Gmail موجودة — فقط بعد موافقة صريحة داخل التطبيق
      if (body.confirm !== true) { res.status(400).json({ error: "approval_required" }); return; }
      const did = String(body.draft_id || "").trim();
      if (!did) { res.status(400).json({ error: "missing_draft_id" }); return; }
      const sr = await gmailFetch("drafts/send", token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: did })
      });
      if (!sr.ok) { res.status(502).json({ error: "gmail_send_failed", status: sr.status }); return; }
      res.status(200).json({ sent: true });
      return;
    }

    res.status(400).json({ error: "unknown_action" });
  } catch (e) {
    res.status(502).json({ error: "gmail_unreachable" });
  }
};
