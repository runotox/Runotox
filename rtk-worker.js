// Добавьте в код Worker. Нужны: R2 binding BUCKET, переменные FIREBASE_API_KEY и PUBLIC_URL (https://pub-….r2.dev)
// В начале fetch(request, env):  const res = await handleRtk(request, env); if (res) return res;
const CORS = { "Access-Control-Allow-Origin": "https://runotox.github.io", "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS", "Access-Control-Allow-Headers": "Authorization,Content-Type" };
const CACHE = "public, max-age=31536000, immutable";
const json = (d, status = 200) => Response.json(d, { status, headers: CORS });

async function uidOf(req, env) {
  const idToken = (req.headers.get("Authorization") || "").slice(7);
  if (!idToken) return null;
  const r = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + env.FIREBASE_API_KEY, { method: "POST", body: JSON.stringify({ idToken }) });
  return r.ok ? (await r.json()).users?.[0]?.localId : null;
}

async function handleRtk(req, env) {
  const u = new URL(req.url), p = u.pathname;
  if (!p.startsWith("/mp/") && !p.startsWith("/cm/")) return null;
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const uid = await uidOf(req, env);
  if (!uid) return json({ error: "auth" }, 401);
  const url = (key) => ({ url: env.PUBLIC_URL + "/" + key });

  const cm = p.match(/^\/cm\/([\w-]+)\/(c\d+)$/);
  if (cm && req.method === "PUT") {
    if (+req.headers.get("Content-Length") > 100000) return json({ error: "too big" }, 413);
    const key = `Comments/${cm[1]}/${cm[2]}.webp`;
    if (await env.BUCKET.head(key)) return json({ error: "exists" }, 409);
    await env.BUCKET.put(key, req.body, { httpMetadata: { contentType: "image/webp", cacheControl: CACHE } });
    return json(url(key));
  }
  if (p === "/mp/start") {
    const type = u.searchParams.get("type") || "";
    if (!/^(video|audio|image)\/(?!svg)/.test(type)) return json({ error: "type" }, 415);
    const key = `media/${uid}/${crypto.randomUUID()}.${type.split("/")[1].replace(/\W/g, "")}`;
    const m = await env.BUCKET.createMultipartUpload(key, { httpMetadata: { contentType: type, cacheControl: CACHE } });
    return json({ key, id: m.uploadId });
  }
  const body = p === "/mp/done" ? await req.json() : null;
  const key = body?.key || u.searchParams.get("key") || "";
  if (!key.startsWith(`media/${uid}/`)) return json({ error: "forbidden" }, 403);
  const m = env.BUCKET.resumeMultipartUpload(key, body?.id || u.searchParams.get("id"));
  if (p === "/mp/part") {
    const n = +u.searchParams.get("n");
    if (n < 1 || n > 20) return json({ error: "too big" }, 413); // до 200 МБ
    return json(await m.uploadPart(n, req.body));
  }
  await m.complete(body.parts);
  return json(url(key));
}
