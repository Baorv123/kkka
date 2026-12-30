const ADMIN_OWNER_ID = process.env.ADMIN_OWNER_ID || "1252101918382231675";
const REDIS_URL = (process.env.UPSTASH_REDIS_REST_URL || "").replace(/\/+$/, "");
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || "";

const memStore = globalThis.__GB_KEYS__ || (globalThis.__GB_KEYS__ = new Map());

async function redisCmd(args) {
  if (!REDIS_URL || !REDIS_TOKEN) return null;
  const r = await fetch(REDIS_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${REDIS_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
  });
  const j = await r.json().catch(() => ({}));
  return j.result;
}

async function getKey(key) {
  if (REDIS_URL && REDIS_TOKEN) {
    const raw = await redisCmd(["GET", `gbkey:${key}`]);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return null; }
  }
  const item = memStore.get(key);
  if (!item) return null;
  if (item._exp && item._exp <= Date.now()) {
    memStore.delete(key);
    return null;
  }
  return item;
}

async function setKey(key, rec, ttlSec) {
  if (REDIS_URL && REDIS_TOKEN) {
    await redisCmd(["SET", `gbkey:${key}`, JSON.stringify(rec), "EX", Math.max(1, Math.floor(ttlSec))]);
    return;
  }
  memStore.set(key, { ...rec, _exp: Date.now() + ttlSec * 1000 });
}

async function delKey(key) {
  if (REDIS_URL && REDIS_TOKEN) {
    await redisCmd(["DEL", `gbkey:${key}`]);
    return;
  }
  memStore.delete(key);
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Admin-Id");
  if (req.method === "OPTIONS") return res.status(204).end();

  const action = String(req.query.action || "");
  const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});

  if (req.method === "POST" && action === "push") {
    const key = String(body.key || "").trim();
    if (!/^gb\d{6,30}$/.test(key)) {
      return res.status(400).json({ ok: false, error: "Key phải là gb + số" });
    }
    const days = Math.max(0.01, Number(body.days || 3));
    const ttlSec = Math.floor(days * 86400);
    const now = Date.now();
    const rec = {
      key,
      owner_id: String(body.owner_id || "0"),
      created_at: new Date(now).toISOString(),
      expires_at: new Date(now + ttlSec * 1000).toISOString(),
    };
    await setKey(key, rec, ttlSec);
    return res.json({ ok: true, key, expiresAt: rec.expires_at });
  }

  if (action === "verify") {
    const key = String(body.key || req.query.key || "").trim();
    const rec = await getKey(key);
    const expMs = rec ? Date.parse(rec.expires_at || 0) : 0;
    if (!rec || !expMs || expMs <= Date.now()) {
      return res.status(401).json({ ok: false, valid: false, error: "Key không tồn tại hoặc hết hạn" });
    }
    return res.json({
      ok: true,
      valid: true,
      key,
      owner_id: rec.owner_id,
      createdAt: rec.created_at,
      expiresAt: rec.expires_at,
      remainingSeconds: Math.max(0, Math.floor((expMs - Date.now()) / 1000)),
    });
  }

  if (req.method === "POST" && action === "revoke") {
    const adminId = String(req.headers["x-admin-id"] || "").trim();
    if (adminId !== ADMIN_OWNER_ID) {
      return res.status(403).json({ ok: false, error: "Không có quyền" });
    }
    const key = String(body.key || "").trim();
    await delKey(key);
    return res.json({ ok: true, deleted: key });
  }

  return res.json({ ok: true, storage: REDIS_URL ? "upstash" : "memory" });
}
