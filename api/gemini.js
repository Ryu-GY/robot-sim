// Vercel function (US region) that relays AI-tip requests from the Render API to the Gemini API,
// because Gemini rejects calls from the Render server's location. Only the Render server knows
// the shared secret (HINT_PROXY_SECRET, or by default an HMAC derived from GEMINI_API_KEY);
// the browser never calls this endpoint.
const crypto = require("node:crypto");

const MAX_TEXT = 40000;

function expectedSecret() {
  if (process.env.HINT_PROXY_SECRET) return process.env.HINT_PROXY_SECRET;
  return crypto.createHmac("sha256", process.env.GEMINI_API_KEY).update("roboscript-hint-relay-v1").digest("hex");
}

function sameSecret(given, expected) {
  const a = Buffer.from(String(given || ""));
  const b = Buffer.from(String(expected || ""));
  return a.length === b.length && b.length >= 32 && crypto.timingSafeEqual(a, b);
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  if (!process.env.GEMINI_API_KEY) return res.status(503).json({ error: "Proxy is not configured" });
  if (!sameSecret(req.headers["x-hint-proxy-secret"], expectedSecret())) return res.status(401).json({ error: "Unauthorized" });

  const body = req.body && typeof req.body === "object" ? req.body : {};
  const model = String(body.model || "");
  const text = String(body.contents || "");
  const system = String(body.systemInstruction || "");
  const maxOutputTokens = Math.max(1, Math.min(8192, Number(body.maxOutputTokens) || 1024));
  if (!/^gemini-[\w.-]{1,60}$/.test(model) || !text || text.length > MAX_TEXT || system.length > MAX_TEXT) return res.status(400).json({ error: "Bad request" });

  try {
    const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text }] }],
        systemInstruction: { parts: [{ text: system }] },
        generationConfig: { maxOutputTokens }
      }),
      signal: AbortSignal.timeout(55000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      console.error("Gemini error", response.status, data && data.error && data.error.message);
      return res.status(502).json({ upstreamStatus: response.status, error: "Gemini request failed" });
    }
    const parts = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
    return res.status(200).json({
      text: parts.filter(part => !part.thought && typeof part.text === "string").map(part => part.text).join(""),
      blockReason: (data.promptFeedback && data.promptFeedback.blockReason) || null
    });
  } catch (error) {
    const timeout = error && (error.name === "TimeoutError" || error.name === "AbortError");
    console.error("Gemini relay failed", error && error.name);
    return res.status(timeout ? 504 : 502).json({ error: timeout ? "Gemini timed out" : "Gemini unreachable" });
  }
};
