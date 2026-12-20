import { timingSafeEqual } from "node:crypto";

export const config = { path: ["/search", "/stream", "/health"], method: "GET" };
const videoID = /^[A-Za-z0-9_-]{11}$/;
const validToken = /^[A-Za-z0-9_-]{32,256}$/;

function response(status, value) {
  return new Response(JSON.stringify(value), {
    status, headers: { "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }
  });
}
function authorized(header, token) {
  if (!validToken.test(token || "")) return false;
  const a = Buffer.from(header || "");
  const b = Buffer.from("Bearer " + token);
  return a.length === b.length && timingSafeEqual(a, b);
}
// Google's search snippets may contain HTML-escaped characters. Decode text only.
function decodeTitle(raw, fallback, limit) {
  return (typeof raw === "string" && raw ? raw : fallback)
    .replace(/&(?:amp|quot|apos|lt|gt|#39|#x27);/g, entity => ({
      "&amp;":"&", "&quot;":'"', "&apos;":"'", "&lt;":"<", "&gt;":">",
      "&#39;":"'", "&#x27;":"'"
    })[entity] || entity).slice(0, limit);
}
export function createHandler({
  request = fetch,
  getToken = () => process.env.PRIVATEPLAY_TOKEN,
  getKey = () => process.env.YOUTUBE_API_KEY,
  reportFailure = reason => console.warn("PrivatePlay YouTube API:", reason)
} = {}) {
  return async function handler(req) {
    const url = new URL(req.url);
    if (req.method !== "GET") return response(405, { error: "Method not allowed." });
    if (url.pathname === "/health") return response(200, { status: "ok", mode: "youtube-data-api" });
    if (!authorized(req.headers.get("authorization"), getToken())) return response(401, { error: "Authentication required." });
    if (url.search.length > 2048) return response(414, { error: "Request too long." });
    if (url.pathname === "/stream") return response(410, { error: "Update PrivatePlay to open YouTube videos in the official player." });
    if (url.pathname !== "/search") return response(404, { error: "Not found." });
    const q = (url.searchParams.get("q") || "").trim();
    if (!q || q.length > 150) return response(400, { error: "Invalid search." });
    const key = getKey()?.trim();
    if (!key) return response(503, { error: "YouTube API key has not been configured on the server." });
    try {
      const endpoint = new URL("https://youtube.googleapis.com/youtube/v3/search");
      endpoint.search = new URLSearchParams({ part: "snippet", type: "video", maxResults: "12", q,
        fields: "items(id(videoId),snippet(title,channelTitle))" }).toString();
      const upstream = await request(endpoint, { headers: { "x-goog-api-key": key },
        signal: AbortSignal.timeout(12000), redirect: "error" });
      if (!upstream.ok) {
        // Fixed labels only; never log a credential, query, provider payload or URL.
        reportFailure(upstream.status === 429 ? "quota_or_rate_limit" :
          upstream.status === 401 || upstream.status === 403 || upstream.status === 400 ? "key_or_quota_rejected" : "upstream_error");
        return response(502, { error: upstream.status === 429
          ? "YouTube search quota or rate limit reached. Try again later."
          : [400,401,403].includes(upstream.status)
            ? "YouTube rejected the API key or quota. Check the Google Cloud configuration."
            : "YouTube search is temporarily unavailable." });
      }
      const data = await upstream.json();
      if (!Array.isArray(data.items)) return response(502, { error: "YouTube search returned an unexpected response." });
      return response(200, data.items.slice(0,12)
        .filter(row => typeof row?.id?.videoId === "string" && videoID.test(row.id.videoId))
        .map(row => ({ id: row.id.videoId, title: decodeTitle(row.snippet?.title, "Untitled", 400),
          channel: decodeTitle(row.snippet?.channelTitle, "", 200) })));
    } catch {
      reportFailure("network_or_response_error");
      return response(502, { error: "YouTube search is temporarily unavailable." });
    }
  };
}
export default createHandler();
