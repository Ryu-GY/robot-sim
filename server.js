const http = require("node:http");
const crypto = require("node:crypto");
const { Pool } = require("pg");
const { requestHint, hintsEnabled, hintErrorStatus } = require("./hint");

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
const HINT_DAILY_PER_USER = 20;
const HINT_DAILY_TOTAL = 300;
const hintUsage = { day: "", total: 0, users: new Map() };

// Daily caps keep Gemini API usage (free-tier quota or spend) bounded; counters reset at UTC midnight or on restart.
function takeHintQuota(userId) {
  const day = new Date().toISOString().slice(0, 10);
  if (hintUsage.day !== day) { hintUsage.day = day; hintUsage.total = 0; hintUsage.users.clear(); }
  const used = hintUsage.users.get(userId) || 0;
  if (used >= HINT_DAILY_PER_USER) return "오늘 받을 수 있는 AI 조언을 모두 썼어요. 내일 다시 시도해 주세요.";
  if (hintUsage.total >= HINT_DAILY_TOTAL) return "오늘은 AI 조언 요청이 많아 잠시 멈췄어요. 내일 다시 시도해 주세요.";
  hintUsage.users.set(userId, used + 1);
  hintUsage.total += 1;
  return null;
}

function readJson(req, limit = 16384) {
  return new Promise(function (resolve, reject) {
    const chunks = [];
    let size = 0;
    let oversized = false;
    req.on("data", function (chunk) {
      size += chunk.length;
      if (size > limit) { oversized = true; return; }
      chunks.push(chunk);
    });
    req.on("end", function () {
      if (oversized) { reject(new RangeError("Request body is too large.")); return; }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); }
      catch (_) { reject(new SyntaxError("Request body must be valid JSON.")); }
    });
    req.on("error", reject);
  });
}

function clientAddress(req) {
  return String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown").split(",")[0].trim();
}

// Fixed one-minute window per key. Keys are a signed-in user ID where possible, because
// X-Forwarded-For can be forged by anyone who calls the Render URL directly.
function rateLimited(key, limit) {
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.startedAt >= 60000) {
    rateBuckets.set(key, { startedAt: now, count: 1 });
    if (rateBuckets.size > 5000) for (const [k, value] of rateBuckets) if (now - value.startedAt >= 60000) rateBuckets.delete(k);
    return false;
  }
  bucket.count += 1;
  return bucket.count > limit;
}

function normalizeLanguage(value) {
  const language = String(value || "").trim().toLowerCase();
  if (!["python", "ros2", "blocks"].includes(language)) throw new RangeError("Unsupported language.");
  return language;
}

const LABS = ["drive", "arm", "line", "maze"];
function normalizeLab(value, fallback = "drive") {
  if (value === undefined || value === null || value === "") return fallback;
  const lab = String(value).trim().toLowerCase();
  if (!LABS.includes(lab)) throw new RangeError("Unsupported lab.");
  return lab;
}

// Score per lab: the driving robot penalizes path length in px, the arm penalizes total joint travel in degrees,
// and the line tracer and maze are time trials where leaving the line or bumping a wall costs extra.
function runScore(lab, success, distance, durationMs, collisions) {
  if (!success) return 0;
  const seconds = durationMs / 1000;
  if (lab === "arm") return Math.max(0, Math.round(10000 - distance * 2 - seconds * 15 - collisions * 1500));
  if (lab === "line") return Math.max(0, Math.round(10000 - seconds * 120 - collisions * 1000));
  if (lab === "maze") return Math.max(0, Math.round(10000 - seconds * 100 - collisions * 500));
  return Math.max(0, Math.round(10000 - distance * 1.2 - seconds * 10 - collisions * 1500));
}

function integerInRange(value, name, min, max) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new RangeError(name + " must be an integer between " + min + " and " + max + ".");
  return number;
}

const IS_PRODUCTION = process.env.NODE_ENV === "production";
const ALLOWED_ORIGINS = new Set([SITE_ORIGIN].concat(IS_PRODUCTION ? [] : ["http://localhost:8000", "http://localhost:3001"]));
function allowedOrigin(req) {
  const origin = String(req.headers.origin || "");
  return ALLOWED_ORIGINS.has(origin) ? origin : "";
}
// CSRF guard: browsers always send Origin on POST/PUT/DELETE, so a state change must come from our own site.
function trustedWrite(req) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return true;
  if (allowedOrigin(req)) return true;
  const fetchSite = String(req.headers["sec-fetch-site"] || "");
  return !req.headers.origin && fetchSite === "same-origin";
}
const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-site"
};

function send(req, res, status, payload, extraHeaders = {}) {
  const origin = allowedOrigin(req);
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store",
    Vary: "Origin",
    ...SECURITY_HEADERS,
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
  res.writeHead(302, { Location: location, "Cache-Control": "no-store", "Set-Cookie": cookies, ...SECURITY_HEADERS });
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

const PROVIDER_IDS = ["github", "google", "kakao"];
function hasSessionSecret() {
  return Boolean(process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 32);
}
function providerCredentials(provider) {
  if (provider === "github") return Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET);
  if (provider === "google") return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
  if (provider === "kakao") return Boolean(process.env.KAKAO_REST_API_KEY);
  return false;
}
function enabledProviders() {
  return hasSessionSecret() ? PROVIDER_IDS.filter(providerCredentials) : [];
}
function isAdmin(user) {
  return Boolean(user && user.provider === "github" && process.env.ADMIN_GITHUB_LOGIN && user.login.toLowerCase() === process.env.ADMIN_GITHUB_LOGIN.trim().toLowerCase());
}
async function saveAccount(user) {
  if (!user) return;
  await pool.query("INSERT INTO user_accounts (user_id, provider, account_name, last_login_at) VALUES ($1, $2, $3, NOW()) ON CONFLICT (user_id) DO UPDATE SET provider = EXCLUDED.provider, account_name = EXCLUDED.account_name, last_login_at = NOW()", [user.id, user.provider, user.login]);
}
async function accountWithdrawn(userId) {
  const result = await pool.query("SELECT 1 FROM withdrawn_accounts WHERE user_id = $1", [userId]);
  return result.rowCount > 0;
}
function authEnabled(provider) {
  return hasSessionSecret() && (provider ? providerCredentials(provider) : PROVIDER_IDS.some(providerCredentials));
}
function signature(value) {
  return crypto.createHmac("sha256", process.env.SESSION_SECRET).update(value).digest("base64url");
}
function createSession(provider, user) {
  const payload = Buffer.from(JSON.stringify({
    id: provider + ":" + String(user.id),
    provider,
    login: String(user.login).slice(0, 39),
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL
  })).toString("base64url");
  return payload + "." + signature(payload);
}
function sessionUser(req) {
  if (!hasSessionSecret()) return null;
  const token = cookie(req, SESSION_COOKIE);
  const dot = token.lastIndexOf(".");
  if (dot < 1) return null;
  const payload = token.slice(0, dot);
  const provided = Buffer.from(token.slice(dot + 1));
  const expected = Buffer.from(signature(payload));
  if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) return null;
  try {
    const user = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!user.id || !user.login || !user.provider || user.exp <= Date.now() / 1000) return null;
    return { id: String(user.id), login: String(user.login), provider: String(user.provider) };
  } catch (_) { return null; }
}
function callbackUrl(provider) {
  return SITE_ORIGIN + "/api/auth/callback/" + provider;
}
function equalSecret(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}
function buildAuthorizationUrl(provider, state) {
  const url = new URL(provider === "github" ? "https://github.com/login/oauth/authorize" : provider === "google" ? "https://accounts.google.com/o/oauth2/v2/auth" : "https://kauth.kakao.com/oauth/authorize");
  url.searchParams.set("client_id", provider === "github" ? process.env.GITHUB_CLIENT_ID : provider === "google" ? process.env.GOOGLE_CLIENT_ID : process.env.KAKAO_REST_API_KEY);
  url.searchParams.set("redirect_uri", callbackUrl(provider));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", state);
  if (provider === "github") url.searchParams.set("scope", "read:user");
  if (provider === "google") url.searchParams.set("scope", "openid email profile");
  return url.toString();
}
async function exchangeCode(provider, code) {
  const body = new URLSearchParams({
    code,
    client_id: provider === "github" ? process.env.GITHUB_CLIENT_ID : provider === "google" ? process.env.GOOGLE_CLIENT_ID : process.env.KAKAO_REST_API_KEY,
    redirect_uri: callbackUrl(provider)
  });
  let endpoint;
  let headers = { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", "User-Agent": "RoboScript-Sim" };
  if (provider === "github") {
    endpoint = "https://github.com/login/oauth/access_token";
    body.set("client_secret", process.env.GITHUB_CLIENT_SECRET);
    headers = { "Content-Type": "application/json", Accept: "application/json", "User-Agent": "RoboScript-Sim" };
  } else if (provider === "google") {
    endpoint = "https://oauth2.googleapis.com/token";
    body.set("client_secret", process.env.GOOGLE_CLIENT_SECRET);
    body.set("grant_type", "authorization_code");
  } else {
    endpoint = "https://kauth.kakao.com/oauth/token";
    body.set("grant_type", "authorization_code");
    if (process.env.KAKAO_CLIENT_SECRET) body.set("client_secret", process.env.KAKAO_CLIENT_SECRET);
  }
  const response = await fetch(endpoint, { method: "POST", headers, body: provider === "github" ? JSON.stringify(Object.fromEntries(body)) : body.toString() });
  const data = await response.json();
  if (!response.ok || !data.access_token) throw new Error(provider + " token exchange failed");
  return data.access_token;
}
async function loadProviderProfile(provider, accessToken) {
  const endpoint = provider === "github" ? "https://api.github.com/user" : provider === "google" ? "https://openidconnect.googleapis.com/v1/userinfo" : "https://kapi.kakao.com/v2/user/me";
  const response = await fetch(endpoint, { headers: { Authorization: "Bearer " + accessToken, Accept: "application/json", "User-Agent": "RoboScript-Sim" } });
  const data = await response.json();
  if (!response.ok) throw new Error(provider + " profile lookup failed");
  if (provider === "github" && data.id && data.login) return { id: data.id, login: data.login };
  if (provider === "google" && data.sub) return { id: data.sub, login: data.name || data.email || ("Google user " + data.sub.slice(-6)) };
  if (provider === "kakao" && data.id) {
    const nickname = data.kakao_account && data.kakao_account.profile && data.kakao_account.profile.nickname || data.properties && data.properties.nickname || data.kakao_account && data.kakao_account.email;
    return { id: data.id, login: nickname || ("Kakao user " + String(data.id).slice(-6)) };
  }
  throw new Error(provider + " profile is missing a stable user ID");
}
async function handleAuth(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/auth/me") {
    const user = sessionUser(req);
    if (user && await accountWithdrawn(user.id)) {
      send(req, res, 200, { enabledProviders: enabledProviders(), authenticated: false, user: null }, { "Set-Cookie": cookieHeader(SESSION_COOKIE, "", 0) });
      return true;
    }
    if (user) await saveAccount(user);
    send(req, res, 200, { enabledProviders: enabledProviders(), authenticated: Boolean(user), aiHints: hintsEnabled(), user: user ? { login: user.login, provider: user.provider, isAdmin: isAdmin(user) } : null });
    return true;
  }
  const startMatch = url.pathname.match(/^\/api\/auth\/(github|google|kakao)$/);
  if (req.method === "GET" && startMatch) {
    const provider = startMatch[1];
    if (rateLimited("auth:" + clientAddress(req), 20)) {
      redirect(res, SITE_ORIGIN + "/?auth=failed");
      return true;
    }
    if (!authEnabled(provider)) {
      redirect(res, SITE_ORIGIN + "/?auth=unconfigured&provider=" + provider);
      return true;
    }
    const state = crypto.randomBytes(24).toString("base64url");
    redirect(res, buildAuthorizationUrl(provider, state), [cookieHeader(STATE_COOKIE, provider + ":" + state, 600)]);
    return true;
  }
  const callbackMatch = url.pathname.match(/^\/api\/auth\/callback\/(github|google|kakao)$/);
  if (req.method === "GET" && callbackMatch) {
    const provider = callbackMatch[1];
    if (!authEnabled(provider)) {
      redirect(res, SITE_ORIGIN + "/?auth=unconfigured&provider=" + provider, [cookieHeader(STATE_COOKIE, "", 0)]);
      return true;
    }
    const state = url.searchParams.get("state") || "";
    if (!url.searchParams.get("code") || !equalSecret(cookie(req, STATE_COOKIE), provider + ":" + state)) {
      redirect(res, SITE_ORIGIN + "/?auth=failed", [cookieHeader(STATE_COOKIE, "", 0)]);
      return true;
    }
    try {
      const accessToken = await exchangeCode(provider, url.searchParams.get("code"));
      const profile = await loadProviderProfile(provider, accessToken);
      profile.login = String(profile.login).replace(/[ -<>]/g, "").trim().slice(0, 39) || (provider + " user");
      const account = { id: provider + ":" + String(profile.id), provider, login: profile.login };
      await pool.query("DELETE FROM withdrawn_accounts WHERE user_id = $1", [account.id]);
      await saveAccount(account);
      redirect(res, SITE_ORIGIN + "/?login=success", [cookieHeader(SESSION_COOKIE, createSession(provider, profile), SESSION_TTL), cookieHeader(STATE_COOKIE, "", 0)]);
    } catch (error) {
      console.error(provider + " sign-in failed:", error.message);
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
    const headers = { "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", Vary: "Origin" };
    if (origin) { headers["Access-Control-Allow-Origin"] = origin; headers["Access-Control-Allow-Credentials"] = "true"; }
    res.writeHead(204, headers);
    res.end();
    return;
  }

  if (!trustedWrite(req)) {
    send(req, res, 403, { ok: false, error: "허용되지 않은 출처의 요청입니다." });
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
  if (user && await accountWithdrawn(user.id)) {
    send(req, res, 401, { ok: false, error: "이 계정은 탈퇴 처리되었습니다. 다시 이용하려면 로그인해 주세요." }, { "Set-Cookie": cookieHeader(SESSION_COOKIE, "", 0) });
    return;
  }
  if (user && req.method !== "GET" && rateLimited("write:" + user.id, 30)) {
    send(req, res, 429, { ok: false, error: "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요." });
    return;
  }
  if (url.pathname.startsWith("/api/admin/")) {
    if (!user || !isAdmin(user)) {
      send(req, res, user ? 403 : 401, { ok: false, error: "관리자 권한이 없습니다." });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/admin/overview") {
      const [accounts, entries] = await Promise.all([
        pool.query("SELECT a.user_id, a.provider, a.account_name, a.last_login_at, p.nickname, COUNT(r.id)::int AS run_count, (a.user_id = $1) AS is_self FROM user_accounts a LEFT JOIN user_profiles p USING (user_id) LEFT JOIN runs r USING (user_id) GROUP BY a.user_id, a.provider, a.account_name, a.last_login_at, p.nickname ORDER BY a.last_login_at DESC", [user.id]),
        pool.query("SELECT r.id, r.user_id, a.provider, a.account_name, r.player_name, r.message, r.language, r.lab, r.success, r.score, r.distance_px, r.duration_ms, r.collisions, r.created_at FROM runs r LEFT JOIN user_accounts a USING (user_id) WHERE r.success = TRUE ORDER BY r.created_at DESC LIMIT 500")
      ]);
      send(req, res, 200, { ok: true, accounts: accounts.rows, entries: entries.rows });
      return;
    }
    const accountMatch = url.pathname.match(/^\/api\/admin\/accounts\/(github|google|kakao)\/([^/]+)$/);
    if (accountMatch && req.method === "DELETE") {
      let providerId;
      try { providerId = decodeURIComponent(accountMatch[2]); }
      catch (_) { send(req, res, 400, { ok: false, error: "잘못된 계정 식별자입니다." }); return; }
      const targetId = accountMatch[1] + ":" + providerId;
      if (targetId === user.id) { send(req, res, 400, { ok: false, error: "관리자 본인 계정은 이 화면에서 탈퇴 처리할 수 없습니다." }); return; }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const runs = await client.query("DELETE FROM runs WHERE user_id = $1", [targetId]);
        await client.query("DELETE FROM user_profiles WHERE user_id = $1", [targetId]);
        const account = await client.query("DELETE FROM user_accounts WHERE user_id = $1 RETURNING user_id", [targetId]);
        if (!account.rowCount) { await client.query("ROLLBACK"); send(req, res, 404, { ok: false, error: "계정을 찾을 수 없습니다." }); return; }
        await client.query("INSERT INTO withdrawn_accounts (user_id) VALUES ($1) ON CONFLICT (user_id) DO UPDATE SET withdrawn_at = NOW()", [targetId]);
        await client.query("COMMIT");
        send(req, res, 200, { ok: true, deletedRuns: runs.rowCount });
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally { client.release(); }
      return;
    }
    const editMatch = url.pathname.match(/^\/api\/admin\/runs\/(\d+)$/);
    if (editMatch && req.method === "PUT") {
      const body = await readJson(req);
      const nickname = String(body.player_name || "").trim().replace(/\s+/g, " ");
      const message = String(body.message || "").trim().replace(/\s+/g, " ");
      const score = integerInRange(body.score, "score", 0, 1000000);
      if (nickname.length < 2 || nickname.length > 24 || /[<>\r\n]/.test(nickname) || message.length > 80) throw new RangeError("닉네임은 2~24자, 메시지는 80자 이내로 입력해 주세요.");
      const result = await pool.query("UPDATE runs SET player_name = $2, message = $3, score = $4 WHERE id = $1 RETURNING id", [editMatch[1], nickname, message || null, score]);
      if (!result.rowCount) { send(req, res, 404, { ok: false, error: "기록을 찾을 수 없습니다." }); return; }
      send(req, res, 200, { ok: true });
      return;
    }
    if (editMatch && req.method === "DELETE") {
      const result = await pool.query("DELETE FROM runs WHERE id = $1 RETURNING id", [editMatch[1]]);
      if (!result.rowCount) { send(req, res, 404, { ok: false, error: "기록을 찾을 수 없습니다." }); return; }
      send(req, res, 200, { ok: true });
      return;
    }
  }
  if (url.pathname === "/api/auth/profile" && ["GET", "PUT"].includes(req.method)) {
    if (!user) {
      send(req, res, 401, { ok: false, error: "Sign in to view or update your profile." });
      return;
    }
    if (req.method === "GET") {
      const result = await pool.query("SELECT nickname FROM user_profiles WHERE user_id = $1", [user.id]);
      send(req, res, 200, { ok: true, nickname: result.rows[0]?.nickname || user.login, configured: Boolean(result.rows[0]), provider: user.provider });
      return;
    }
    const body = await readJson(req);
    const nickname = String(body.nickname || "").trim().replace(/\s+/g, " ");
    if (nickname.length < 2 || nickname.length > 24 || /[<>\r\n]/.test(nickname)) {
      send(req, res, 400, { ok: false, error: "닉네임은 2~24자이며 꺾쇠 괄호를 사용할 수 없습니다." });
      return;
    }
    await pool.query("INSERT INTO user_profiles (user_id, nickname, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (user_id) DO UPDATE SET nickname = EXCLUDED.nickname, updated_at = NOW()", [user.id, nickname]);
    await pool.query("UPDATE runs SET player_name = $2 WHERE user_id = $1", [user.id, nickname]);
    send(req, res, 200, { ok: true, nickname, provider: user.provider });
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/hint") {
    if (!user) {
      send(req, res, 401, { ok: false, error: "로그인하면 AI 조언을 받을 수 있어요." });
      return;
    }
    if (!hintsEnabled()) {
      send(req, res, 503, { ok: false, error: "AI 조언이 아직 설정되지 않았어요." });
      return;
    }
    if (rateLimited("hint:" + user.id, 3)) {
      send(req, res, 429, { ok: false, error: "AI 조언은 1분에 3번까지 받을 수 있어요." });
      return;
    }
    const body = await readJson(req, 65536);
    const quotaError = takeHintQuota(user.id);
    if (quotaError) {
      send(req, res, 429, { ok: false, error: quotaError });
      return;
    }
    try {
      send(req, res, 200, { ok: true, tip: await requestHint(body) });
    } catch (error) {
      const mapped = hintErrorStatus(error);
      if (!mapped) throw error;
      if (mapped.status >= 500) console.error("AI hint failed:", error.message);
      send(req, res, mapped.status, { ok: false, error: mapped.message });
    }
    return;
  }
  if (url.pathname === "/api/runs" && ["GET", "POST"].includes(req.method)) {
    if (!user) {
      send(req, res, 401, { ok: false, error: "Sign in to save runs or view personal history." });
      return;
    }
  }

  if (req.method === "GET" && url.pathname === "/api/leaderboard") {
    const limit = Math.min(10, Math.max(1, Number(url.searchParams.get("limit") || 5)));
    const lab = normalizeLab(url.searchParams.get("lab"));
    const result = await pool.query(
      "SELECT player_name, message, language, lab, score, distance_px, duration_ms, collisions, created_at " +
      "FROM (SELECT DISTINCT ON (COALESCE(user_id, 'legacy:' || LOWER(player_name))) user_id, player_name, message, language, lab, score, distance_px, duration_ms, collisions, created_at " +
      "FROM runs WHERE success = TRUE AND lab = $2 ORDER BY COALESCE(user_id, 'legacy:' || LOWER(player_name)), score DESC, created_at ASC) best " +
      "ORDER BY score DESC, created_at ASC LIMIT $1",
      [limit, lab]
    );
    send(req, res, 200, { ok: true, entries: result.rows });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/runs") {
    const limit = Math.min(20, Math.max(1, Number(url.searchParams.get("limit") || 5)));
    const lab = url.searchParams.has("lab") ? normalizeLab(url.searchParams.get("lab")) : null;
    const result = await pool.query(
      "SELECT id, player_name, language, lab, success, score, distance_px, duration_ms, collisions, created_at " +
      "FROM runs WHERE user_id = $1 AND ($3::text IS NULL OR lab = $3) ORDER BY created_at DESC LIMIT $2",
      [user.id, limit, lab]
    );
    send(req, res, 200, { ok: true, entries: result.rows });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/runs") {
    if (rateLimited("runs:" + user.id, 10)) {
      send(req, res, 429, { ok: false, error: "Too many submissions. Try again in a minute." });
      return;
    }
    const body = await readJson(req);
    const message = String(body.message || "").trim().replace(/\s+/g, " ");
    if (message.length > 80) {
      send(req, res, 400, { ok: false, error: "한 줄 메시지는 80자 이내로 입력해 주세요." });
      return;
    }
    const profile = await pool.query("SELECT nickname FROM user_profiles WHERE user_id = $1", [user.id]);
    const player = profile.rows[0]?.nickname || user.login;
    const language = normalizeLanguage(body.language);
    const lab = normalizeLab(body.lab);
    const success = body.success === true;
    const distance = integerInRange(body.distancePx, "distancePx", 0, 100000);
    const duration = integerInRange(body.durationMs, "durationMs", 0, 86400000);
    const collisions = integerInRange(body.collisions, "collisions", 0, 1000);
    const score = runScore(lab, success, distance, duration, collisions);

    const result = await pool.query(
      "INSERT INTO runs (user_id, player_name, message, language, lab, success, score, distance_px, duration_ms, collisions) " +
      "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) " +
      "RETURNING id, player_name, message, language, lab, success, score, distance_px, duration_ms, collisions, created_at",
      [user.id, player, message, language, lab, success, score, distance, duration, collisions]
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
    "message VARCHAR(80), " +
    "language VARCHAR(24) NOT NULL DEFAULT 'javascript', " +
    "success BOOLEAN NOT NULL, " +
    "score INTEGER NOT NULL, " +
    "distance_px INTEGER NOT NULL, " +
    "duration_ms INTEGER NOT NULL, " +
    "collisions INTEGER NOT NULL, " +
    "created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()" +
    ")"
  );
  await pool.query("ALTER TABLE runs ADD COLUMN IF NOT EXISTS user_id TEXT, ADD COLUMN IF NOT EXISTS language VARCHAR(24) NOT NULL DEFAULT 'javascript', ADD COLUMN IF NOT EXISTS message VARCHAR(80), ADD COLUMN IF NOT EXISTS lab VARCHAR(16) NOT NULL DEFAULT 'drive'");
  await pool.query("CREATE INDEX IF NOT EXISTS runs_user_created_idx ON runs (user_id, created_at DESC)");
  await pool.query("CREATE TABLE IF NOT EXISTS user_profiles (user_id TEXT PRIMARY KEY, nickname VARCHAR(24) NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("CREATE TABLE IF NOT EXISTS user_accounts (user_id TEXT PRIMARY KEY, provider VARCHAR(16) NOT NULL, account_name VARCHAR(80) NOT NULL, last_login_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("CREATE TABLE IF NOT EXISTS withdrawn_accounts (user_id TEXT PRIMARY KEY, withdrawn_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("INSERT INTO user_accounts (user_id, provider, account_name, last_login_at) SELECT user_id, split_part(user_id, ':', 1), '이전 계정 ID ' || substring(user_id from position(':' in user_id) + 1), COALESCE(MAX(seen_at), NOW()) FROM (SELECT user_id, updated_at AS seen_at FROM user_profiles UNION ALL SELECT user_id, created_at AS seen_at FROM runs WHERE user_id IS NOT NULL) old_accounts WHERE user_id ~ '^(github|google|kakao):[^:]+$' AND NOT EXISTS (SELECT 1 FROM withdrawn_accounts withdrawn WHERE withdrawn.user_id = old_accounts.user_id) GROUP BY user_id ON CONFLICT (user_id) DO NOTHING");
  server.listen(PORT, "0.0.0.0", function () { console.log("RoboScript API listening on port " + PORT); });
}

start().catch(function (error) {
  console.error("Unable to initialize the API database:", error.message);
  process.exit(1);
});

process.on("SIGTERM", function () {
  server.close(function () { pool.end().finally(function () { process.exit(0); }); });
});
