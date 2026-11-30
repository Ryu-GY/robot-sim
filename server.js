const http = require("node:http");
const crypto = require("node:crypto");
const { Pool } = require("pg");

const PORT = Number(process.env.PORT || 3001);
const SITE_ORIGIN = (process.env.APP_ORIGIN || "https://robot-sim-psi.vercel.app").replace(/\/$/, "");
const SESSION_COOKIE = "robot_sim_session";
const STATE_COOKIE = "robot_sim_oauth_state";
const SESSION_TTL = 7 * 24 * 60 * 60;
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 8000
});
const rateBuckets = new Map();

function allowedOrigin(req) {
  const origin = String(req.headers.origin || "");
  return origin === SITE_ORIGIN || origin === "http://localhost:8000" || origin === "http://localhost:3001" ? origin : "";
}

function send(req, res, status, payload, extraHeaders = {}) {
  const origin = allowedOrigin(req);
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store",
    Vary: "Origin",
    ...extraHeaders
  };
  if (origin) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Credentials"] = "true";
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(payload));
}

function redirect(res, location, cookies = []) {
  res.writeHead(302, { Location: location, "Cache-Control": "no-store", "Set-Cookie": cookies });
  res.end();
}

function cookie(req, name) {
  const source = String(req.headers.cookie || "");
  for (const part of source.split(";")) {
    const index = part.indexOf("=");
    if (index >= 0 && part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return "";
}

function cookieHeader(name, value, maxAge) {
  return name + "=" + encodeURIComponent(value) + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=" + maxAge;
}

function authEnabled() {
  return Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET && process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 32);
}

function signature(value) {
  return crypto.createHmac("sha256", process.env.SESSION_SECRET).update(value).digest("base64url");
}

function createSession(user) {
  const payload = Buffer.from(JSON.stringify({
    id: String(user.id),
    login: String(user.login).slice(0, 39),
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL
  })).toString("base64url");
  return payload + "." + signature(payload);
}

function sessionUser(req) {
  if (!authEnabled()) return null;
  const token = cookie(req, SESSION_COOKIE);
  const dot = token.lastIndexOf(".");
  if (dot < 1) return null;
  const payload = token.slice(0, dot);
  const provided = Buffer.from(token.slice(dot + 1));
  const expected = Buffer.from(signature(payload));
  if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) return null;
  try {
    const user = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!user.id || !user.login || user.exp <= Date.now() / 1000) return null;
    return { id: String(user.id), login: String(user.login) };
  } catch (_) { return null; }
}

function readJson(req) {
  return new Promise(function (resolve, reject) {
    let raw = "";
    req.on("data", function (chunk) {
      raw += chunk;
      if (raw.length > 4096) {
        reject(new Error("Request body is too large."));
        req.destroy();
      }
    });
    req.on("end", function () {
      try { resolve(JSON.parse(raw || "{}")); }
      catch (_) { reject(new SyntaxError("Request body must be valid JSON.")); }
    });
    req.on("error", reject);
  });
}

function rateLimited(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "");
  const key = forwarded.split(",")[0].trim() || req.socket.remoteAddress || "unknown";
  const now = Date.now();
  const current = rateBuckets.get(key);
  if (!current || now - current.started > 60000) {
    rateBuckets.set(key, { started: now, count: 1 });
    return false;
  }
  current.count += 1;
  return current.count > 15;
}

function normalizePlayer(value) {
  const name = String(value || "Pilot").normalize("NFKC").replace(/[<>]/g, "").trim().slice(0, 24);
  return name || "Pilot";
}

function integerInRange(value, name, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) throw new RangeError(name + " is outside the allowed range.");
  return Math.round(number);
}

function normalizeLanguage(value) {
  const allowed = new Set(["javascript", "python", "java", "ros2", "blocks"]);
  const language = String(value || "ros2").toLowerCase();
  if (!allowed.has(language)) throw new RangeError("Unsupported language.");
  return language;
}

async function handleAuth(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/auth/me") {
    const user = sessionUser(req);
    send(req, res, 200, { enabled: authEnabled(), authenticated: Boolean(user), user: user ? { login: user.login } : null });
    return true;
  }
  if (req.method === "GET" && url.pathname === "/api/auth/github") {
    if (!authEnabled()) {
      redirect(res, SITE_ORIGIN + "/?auth=unavailable");
      return true;
    }
    const state = crypto.randomBytes(24).toString("base64url");
    const target = new URL("https://github.com/login/oauth/authorize");
    target.searchParams.set("client_id", process.env.GITHUB_CLIENT_ID);
    target.searchParams.set("redirect_uri", SITE_ORIGIN + "/api/auth/callback");
    target.searchParams.set("scope", "read:user");
    target.searchParams.set("state", state);
    redirect(res, target.toString(), [cookieHeader(STATE_COOKIE, state, 600)]);
    return true;
  }
  if (req.method === "GET" && url.pathname === "/api/auth/callback") {
    if (!authEnabled()) {
      redirect(res, SITE_ORIGIN + "/?auth=unavailable", [cookieHeader(STATE_COOKIE, "", 0)]);
      return true;
    }
    const state = url.searchParams.get("state") || "";
    if (!url.searchParams.get("code") || !state || state !== cookie(req, STATE_COOKIE)) {
      redirect(res, SITE_ORIGIN + "/?auth=failed", [cookieHeader(STATE_COOKIE, "", 0)]);
      return true;
    }
    try {
      const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "RoboScript-Sim" },
        body: JSON.stringify({ client_id: process.env.GITHUB_CLIENT_ID, client_secret: process.env.GITHUB_CLIENT_SECRET, code: url.searchParams.get("code"), redirect_uri: SITE_ORIGIN + "/api/auth/callback", state })
      });
      const tokenData = await tokenResponse.json();
      if (!tokenResponse.ok || !tokenData.access_token) throw new Error("GitHub token exchange failed");
      const userResponse = await fetch("https://api.github.com/user", {
        headers: { Authorization: "Bearer " + tokenData.access_token, Accept: "application/vnd.github+json", "User-Agent": "RoboScript-Sim" }
      });
      const profile = await userResponse.json();
      if (!userResponse.ok || !profile.id || !profile.login) throw new Error("GitHub profile lookup failed");
      redirect(res, SITE_ORIGIN + "/?login=success", [cookieHeader(SESSION_COOKIE, createSession(profile), SESSION_TTL), cookieHeader(STATE_COOKIE, "", 0)]);
    } catch (error) {
      console.error("GitHub sign-in failed:", error.message);
      redirect(res, SITE_ORIGIN + "/?auth=failed", [cookieHeader(STATE_COOKIE, "", 0)]);
    }
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/auth/logout") {
    send(req, res, 200, { ok: true }, { "Set-Cookie": cookieHeader(SESSION_COOKIE, "", 0) });
    return true;
  }
  return false;
}

async function handler(req, res) {
  if (req.method === "OPTIONS") {
    const origin = allowedOrigin(req);
    const headers = { "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", Vary: "Origin" };
    if (origin) { headers["Access-Control-Allow-Origin"] = origin; headers["Access-Control-Allow-Credentials"] = "true"; }
    res.writeHead(204, headers);
    res.end();
    return;
  }

  const url = new URL(req.url, "http://localhost");
  if (await handleAuth(req, res, url)) return;
  if (req.method === "GET" && url.pathname === "/api/health") {
    await pool.query("SELECT 1");
    send(req, res, 200, { ok: true, service: "robot-sim-api", authEnabled: authEnabled() });
    return;
  }

  const user = sessionUser(req);
  if (url.pathname === "/api/runs" && ["GET", "POST"].includes(req.method)) {
    if (!user) {
      send(req, res, 401, { ok: false, error: "Sign in with GitHub to view or save run records." });
      return;
    }
  }

  if (req.method === "GET" && url.pathname === "/api/leaderboard") {
    const limit = Math.min(10, Math.max(1, Number(url.searchParams.get("limit") || 5)));
    const result = await pool.query(
      "SELECT player_name, language, score, distance_px, duration_ms, collisions, created_at " +
      "FROM (SELECT DISTINCT ON (COALESCE(user_id, 'legacy:' || LOWER(player_name))) user_id, player_name, language, score, distance_px, duration_ms, collisions, created_at " +
      "FROM runs WHERE success = TRUE ORDER BY COALESCE(user_id, 'legacy:' || LOWER(player_name)), score DESC, created_at ASC) best " +
      "ORDER BY score DESC, created_at ASC LIMIT $1",
      [limit]
    );
    send(req, res, 200, { ok: true, entries: result.rows });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/runs") {
    const limit = Math.min(20, Math.max(1, Number(url.searchParams.get("limit") || 5)));
    const result = await pool.query(
      "SELECT id, player_name, language, success, score, distance_px, duration_ms, collisions, created_at " +
      "FROM runs WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2",
      [user.id, limit]
    );
    send(req, res, 200, { ok: true, entries: result.rows });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/runs") {
    if (rateLimited(req)) {
      send(req, res, 429, { ok: false, error: "Too many submissions. Try again in a minute." });
      return;
    }
    const body = await readJson(req);
    const player = normalizePlayer(user.login);
    const language = normalizeLanguage(body.language);
    const success = body.success === true;
    const distance = integerInRange(body.distancePx, "distancePx", 0, 100000);
    const duration = integerInRange(body.durationMs, "durationMs", 0, 86400000);
    const collisions = integerInRange(body.collisions, "collisions", 0, 1000);
    const score = success ? Math.max(0, Math.round(10000 - distance * 1.2 - duration / 1000 * 10 - collisions * 1500)) : 0;

    const result = await pool.query(
      "INSERT INTO runs (user_id, player_name, language, success, score, distance_px, duration_ms, collisions) " +
      "VALUES ($1, $2, $3, $4, $5, $6, $7, $8) " +
      "RETURNING id, player_name, language, success, score, distance_px, duration_ms, collisions, created_at",
      [user.id, player, language, success, score, distance, duration, collisions]
    );
    send(req, res, 201, { ok: true, run: result.rows[0] });
    return;
  }

  send(req, res, 404, { ok: false, error: "Not found." });
}

const server = http.createServer(function (req, res) {
  handler(req, res).catch(function (error) {
    const status = error instanceof SyntaxError ? 400 : error instanceof RangeError ? 400 : 500;
    if (status === 500) console.error("API request failed:", error.message);
    if (!res.headersSent) send(req, res, status, { ok: false, error: status === 500 ? "Internal server error." : error.message });
  });
});

async function start() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required.");
  await pool.query(
    "CREATE TABLE IF NOT EXISTS runs (" +
    "id BIGSERIAL PRIMARY KEY, " +
    "user_id TEXT, " +
    "player_name VARCHAR(24) NOT NULL, " +
    "language VARCHAR(24) NOT NULL DEFAULT 'javascript', " +
    "success BOOLEAN NOT NULL, " +
    "score INTEGER NOT NULL, " +
    "distance_px INTEGER NOT NULL, " +
    "duration_ms INTEGER NOT NULL, " +
    "collisions INTEGER NOT NULL, " +
    "created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()" +
    ")"
  );
  await pool.query("ALTER TABLE runs ADD COLUMN IF NOT EXISTS user_id TEXT, ADD COLUMN IF NOT EXISTS language VARCHAR(24) NOT NULL DEFAULT 'javascript'");
  await pool.query("CREATE INDEX IF NOT EXISTS runs_user_created_idx ON runs (user_id, created_at DESC)");
  server.listen(PORT, "0.0.0.0", function () { console.log("RoboScript API listening on port " + PORT); });
}

start().catch(function (error) {
  console.error("Unable to initialize the API database:", error.message);
  process.exit(1);
});

process.on("SIGTERM", function () {
  server.close(function () { pool.end().finally(function () { process.exit(0); }); });
});
