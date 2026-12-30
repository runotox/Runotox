// RUNOTOX Worker: /upload, /push, /cm (фото в комментариях), /mp (крупные файлы). Секрет: SA, бакет: MEDIA_BUCKET
const API_KEY = "AIzaSyDkpBKKaQtLm7bbu1jGbR1H7PRHweRBDf0";
const PUBLIC_URL = "https://pub-e7488bef6dae456aa63288e4582bd428.r2.dev/";
const ORIGINS = ["https://runotox.github.io", "http://localhost:3000"];
const CACHE = "public, max-age=31536000, immutable";
const b64 = (x) => btoa(typeof x === "string" ? x : String.fromCharCode(...new Uint8Array(x))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function accessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64(JSON.stringify({ alg: "RS256", typ: "JWT" })) + "." + b64(JSON.stringify({
    iss: sa.client_email, aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
    scope: "https://www.googleapis.com/auth/firebase.messaging https://www.googleapis.com/auth/datastore"
  }));
  const der = Uint8Array.from(atob(sa.private_key.replace(/-----[^-]+-----|\s/g, "")), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(head));
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: head + "." + b64(sig) }) });
  return (await r.json()).access_token;
}

async function uidOf(req) {
  const idToken = (req.headers.get("Authorization") || "").slice(7);
  if (!idToken) return null;
  const who = await (await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + API_KEY, { method: "POST", body: JSON.stringify({ idToken }) })).json();
  return who.users?.[0]?.localId || null;
}

async function push(req, env, uid, h) {
  const done = (t, status = 200) => new Response(t, { status, headers: h });
  const { cid, type } = await req.json();
  if (!/^[\w-]+$/.test(cid || "")) return done("bad cid", 400);
  const sa = JSON.parse(env.SA);
  const auth = { Authorization: "Bearer " + (await accessToken(sa)) };
  const base = `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents/`;
  const get = async (p) => (await (await fetch(base + p, { headers: auth })).json()).fields || {};

  const call = type === "call";
  const d = await get((call ? "calls/" : "chats/") + cid);
  if ((call ? d.callerId : d.lastSenderId)?.stringValue !== uid) return done("forbidden", 403);
  const to = call ? [d.calleeId?.stringValue] : (d.members?.arrayValue?.values || []).map((v) => v.stringValue).filter((u) => u !== uid).slice(0, 20);
  const name = (await get("users/" + uid)).name?.stringValue || "Runotox";

  for (const u of to) {
    const token = (await get("pushTokens/" + u)).token?.stringValue;
    if (!token) continue;
    await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
      method: "POST", headers: auth,
      body: JSON.stringify({ message: {
        token,
        data: { type: call ? "call" : "msg", title: name, body: call ? "Входящий звонок" : (d.lastMessage?.stringValue || "Новое сообщение").slice(0, 120), chatId: call ? "" : cid, tag: (call ? "call-" : "msg-") + cid },
        webpush: { headers: { Urgency: "high", TTL: call ? "30" : "86400" } }
      } })
    });
  }
  return done("sent");
}

// Общая лента: Firestore читается не чаще раза в 5 минут, остальные получают копию из R2
const val = (v) => "mapValue" in v ? obj(v.mapValue.fields) : "arrayValue" in v ? (v.arrayValue.values || []).map(val)
  : "integerValue" in v ? Number(v.integerValue) : "timestampValue" in v ? Date.parse(v.timestampValue) : Object.values(v)[0];
const obj = (f = {}) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, val(v)]));
let building = null;

async function buildFeed(env) {
  const sa = JSON.parse(env.SA);
  const r = await fetch(`https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents:runQuery`, {
    method: "POST", headers: { Authorization: "Bearer " + (await accessToken(sa)) },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: "posts" }], orderBy: [{ field: { fieldPath: "createdAt" }, direction: "DESCENDING" }], limit: 15 } })
  });
  if (!r.ok) throw new Error("firestore " + r.status);
  const posts = (await r.json()).filter((x) => x.document).map((x) => ({ fid: x.document.name.split("/").pop(), data: obj(x.document.fields) }));
  const text = JSON.stringify({ posts });
  await env.MEDIA_BUCKET.put("cache/feed.json", text, { httpMetadata: { contentType: "application/json" } });
  return text;
}

async function feed(env, h) {
  const old = await env.MEDIA_BUCKET.get("cache/feed.json");
  let text;
  if (old && Date.now() - old.uploaded.getTime() < 300000) text = await old.text();
  else {
    try {
      building ||= buildFeed(env).finally(() => { building = null; });
      text = await building;
    } catch (e) {
      console.log(e.message);
      if (!old) return Response.json({ error: "feed" }, { status: 502, headers: h });
      text = await old.text();
    }
  }
  return new Response(text, { headers: { ...h, "Content-Type": "application/json", "Cache-Control": "public, max-age=60" } });
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get("Origin");
    const h = {
      "Access-Control-Allow-Origin": ORIGINS.includes(origin) ? origin : ORIGINS[0],
      "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Vary": "Origin"
    };
    const send = (data, status = 200) => Response.json(data, { status, headers: h });
    const file_url = (key) => send({ url: PUBLIC_URL + key });
    if (req.method === "OPTIONS") return new Response(null, { headers: h });
    if (req.method === "GET" && new URL(req.url).pathname === "/feed" && ORIGINS.includes(origin)) return feed(env, h);
    if (!ORIGINS.includes(origin)) return send({ error: "forbidden" }, 403);

    const u = new URL(req.url), path = u.pathname;
    try {
      const uid = await uidOf(req);
      if (!uid) return send({ error: "auth" }, 401);

      if (path === "/push" && req.method === "POST") return await push(req, env, uid, h);

      if (path === "/upload" && req.method === "POST") {
        const form = await req.formData();
        const file = form.get("file");
        if (!file || typeof file === "string") return send({ error: "no file" }, 400);
        if (!/^(image|video|audio)\/(?!svg)/.test(file.type)) return send({ error: "type" }, 415);
        // только разрешённые папки, остальное кладём в корень
        const wanted = form.get("folder");
        const folder = ["Chats", "Avatars"].includes(wanted) ? wanted + "/" : "";
        const key = folder + crypto.randomUUID() + "-" + file.name.replace(/[^\w.]/g, "_");
        await env.MEDIA_BUCKET.put(key, file, { httpMetadata: { contentType: file.type, cacheControl: CACHE } });
        return file_url(key);
      }

      const cm = path.match(/^\/cm\/([\w-]+)\/(c\d+)$/);
      if (cm && req.method === "PUT") {
        const body = await req.arrayBuffer();
        if (body.byteLength > 100000) return send({ error: "too big" }, 413);
        const key = `Comments/${cm[1]}/${cm[2]}.webp`;
        if (await env.MEDIA_BUCKET.head(key)) return send({ error: "exists" }, 409);
        await env.MEDIA_BUCKET.put(key, body, { httpMetadata: { contentType: req.headers.get("Content-Type") || "image/webp", cacheControl: CACHE } });
        return file_url(key);
      }

      if (path === "/mp/start" && req.method === "POST") {
        const type = u.searchParams.get("type") || "";
        if (!/^(video|audio|image)\/(?!svg)/.test(type)) return send({ error: "type" }, 415);
        const key = `media/${uid}/${crypto.randomUUID()}.${type.split("/")[1].replace(/\W/g, "")}`;
        const m = await env.MEDIA_BUCKET.createMultipartUpload(key, { httpMetadata: { contentType: type, cacheControl: CACHE } });
        return send({ key, id: m.uploadId });
      }

      if ((path === "/mp/part" && req.method === "PUT") || (path === "/mp/done" && req.method === "POST")) {
        const body = path === "/mp/done" ? await req.json() : null;
        const key = body?.key || u.searchParams.get("key") || "";
        if (!key.startsWith(`media/${uid}/`)) return send({ error: "forbidden" }, 403);
        const m = env.MEDIA_BUCKET.resumeMultipartUpload(key, body?.id || u.searchParams.get("id"));
        if (body) {
          await m.complete(body.parts);
          return file_url(key);
        }
        const n = +u.searchParams.get("n");
        if (!(n >= 1 && n <= 20)) return send({ error: "too big" }, 413); // до 200 МБ
        return send(await m.uploadPart(n, req.body));
      }

      return send({ error: "not found" }, 404);
    } catch (e) {
      return send({ error: e.message }, 500);
    }
  }
};
