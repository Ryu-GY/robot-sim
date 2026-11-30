const http = require("node:http");
const { Pool } = require("pg");

const PORT = Number(process.env.PORT || 3001);
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 8000
});
const rateBuckets = new Map();

function send(res, status, payload) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(payload));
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
  if (!Number.isFinite(number) || number < min || number > max) {
    throw new RangeError(name + " is outside the allowed range.");
  }
  return Math.round(number);
}

async function handler(req, res) {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    });
    res.end();
    return;
  }

  const url = new URL(req.url, "http://localhost");
  if (req.method === "GET" && url.pathname === "/api/health") {
    await pool.query("SELECT 1");
    send(res, 200, { ok: true, service: "robot-sim-api" });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/leaderboard") {
    const limit = Math.min(10, Math.max(1, Number(url.searchParams.get("limit") || 5)));
    const result = await pool.query(
      "SELECT player_name, score, distance_px, duration_ms, collisions, created_at " +
      "FROM (SELECT DISTINCT ON (LOWER(player_name)) player_name, score, distance_px, duration_ms, collisions, created_at " +
      "FROM runs WHERE success = TRUE ORDER BY LOWER(player_name), score DESC, created_at ASC) best " +
      "ORDER BY score DESC, created_at ASC LIMIT $1",
      [limit]
    );
    send(res, 200, { ok: true, entries: result.rows });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/runs") {
    const player = normalizePlayer(url.searchParams.get("player"));
    const limit = Math.min(20, Math.max(1, Number(url.searchParams.get("limit") || 5)));
    const result = await pool.query(
      "SELECT id, player_name, success, score, distance_px, duration_ms, collisions, created_at " +
      "FROM runs WHERE LOWER(player_name) = LOWER($1) ORDER BY created_at DESC LIMIT $2",
      [player, limit]
    );
    send(res, 200, { ok: true, entries: result.rows });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/runs") {
    if (rateLimited(req)) {
      send(res, 429, { ok: false, error: "Too many submissions. Try again in a minute." });
      return;
    }
    const body = await readJson(req);
    const player = normalizePlayer(body.player);
    const success = body.success === true;
    const distance = integerInRange(body.distancePx, "distancePx", 0, 100000);
    const duration = integerInRange(body.durationMs, "durationMs", 0, 86400000);
    const collisions = integerInRange(body.collisions, "collisions", 0, 1000);
    const score = success
      ? Math.max(0, Math.round(10000 - distance * 1.2 - duration / 1000 * 10 - collisions * 1500))
      : 0;

    const result = await pool.query(
      "INSERT INTO runs (player_name, success, score, distance_px, duration_ms, collisions) " +
      "VALUES ($1, $2, $3, $4, $5, $6) " +
      "RETURNING id, player_name, success, score, distance_px, duration_ms, collisions, created_at",
      [player, success, score, distance, duration, collisions]
    );
    send(res, 201, { ok: true, run: result.rows[0] });
    return;
  }

  send(res, 404, { ok: false, error: "Not found." });
}

const server = http.createServer(function (req, res) {
  handler(req, res).catch(function (error) {
    const status = error instanceof SyntaxError ? 400 :
      error instanceof RangeError ? 400 : 500;
    if (status === 500) console.error("API request failed:", error.message);
    send(res, status, { ok: false, error: status === 500 ? "Internal server error." : error.message });
  });
});

async function start() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required.");
  await pool.query(
    "CREATE TABLE IF NOT EXISTS runs (" +
    "id BIGSERIAL PRIMARY KEY, " +
    "player_name VARCHAR(24) NOT NULL, " +
    "success BOOLEAN NOT NULL, " +
    "score INTEGER NOT NULL, " +
    "distance_px INTEGER NOT NULL, " +
    "duration_ms INTEGER NOT NULL, " +
    "collisions INTEGER NOT NULL, " +
    "created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()" +
    ")"
  );
  await pool.query("CREATE INDEX IF NOT EXISTS runs_player_created_idx ON runs (LOWER(player_name), created_at DESC)");
  server.listen(PORT, "0.0.0.0", function () {
    console.log("RoboScript API listening on port " + PORT);
  });
}

start().catch(function (error) {
  console.error("Unable to initialize the API database:", error.message);
  process.exit(1);
});

process.on("SIGTERM", function () {
  server.close(function () {
    pool.end().finally(function () { process.exit(0); });
  });
});
