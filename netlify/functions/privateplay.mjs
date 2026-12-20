import { timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, chmod, copyFile, mkdtemp } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

export const config = { path: ["/search", "/stream", "/health"], method: "GET" };
const videoID = /^[A-Za-z0-9_-]{11}$/;
const validToken = /^[A-Za-z0-9_-]{32,256}$/;
const exec = promisify(execFile);
let toolPromise;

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
function safeMediaURL(value) {
  if (typeof value !== "string") return false;
  try {
    const u = new URL(value);
    return u.protocol === "https:" && !u.username && !u.password &&
      (!u.port || u.port === "443") &&
      (u.hostname === "googlevideo.com" || u.hostname.endsWith(".googlevideo.com"));
  } catch { return false; }
}
async function executable() {
  if (process.platform !== "linux" || process.arch !== "x64") {
    throw new Error("Unsupported extraction runtime.");
  }
  const candidates = [
    resolve(process.cwd(), "netlify/bin/yt-dlp_linux"),
    resolve(dirname(fileURLToPath(import.meta.url)), "../bin/yt-dlp_linux"),
    "/var/task/netlify/bin/yt-dlp_linux",
  ];
  for (const source of candidates) {
    try { await access(source); } catch { continue; }
    const directory = await mkdtemp(join(tmpdir(), "privateplay-"));
    const target = join(directory, "yt-dlp");
    await copyFile(source, target);
    await chmod(target, 0o700);
    return target;
  }
  throw new Error("Missing extraction executable.");
}
async function runYtdlp(args) {
  if (!toolPromise) toolPromise = executable().catch(error => { toolPromise = undefined; throw error; });
  const tool = await toolPromise;
  // Do not pass the Netlify secret environment into the extraction process.
  const env = {
    PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
    HOME: tmpdir(), TMPDIR: tmpdir(), LANG: "C.UTF-8",
    ...(process.env.LD_LIBRARY_PATH ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH } : {})
  };
  const { stdout } = await exec(tool, [
    "--ignore-config", "--no-cache-dir", "--no-playlist", "--skip-download",
    "--socket-timeout", "10", "--retries", "1", "--no-warnings",
    "--js-runtimes", "node:" + process.execPath, ...args
  ], { env, timeout: 40000, maxBuffer: 5 * 1024 * 1024, windowsHide: true });
  return JSON.parse(stdout);
}
// Return only fixed diagnostic labels. Never record provider text or command arguments.
export function classifyFailure(error) {
  const message = String(error?.message || "");
  const stderr = String(error?.stderr || "");
  if (message === "Missing extraction executable.") return "missing_binary";
  if (message === "Unsupported extraction runtime.") return "unsupported_runtime";
  if (["ENOENT", "EACCES", "ENOEXEC", "EPERM"].includes(error?.code)) return "executable_error";
  if (error?.killed || error?.code === "ETIMEDOUT") return "execution_timeout";
  if (/GLIBC_[0-9]|GLIBCXX_|error while loading shared libraries|failed to load python shared library/i.test(stderr)) return "runtime_library_error";
  if (/sign in to confirm|confirm you.re not a bot|captcha|login required/i.test(stderr)) return "provider_authentication_required";
  if (/HTTP Error 429|too many requests/i.test(stderr)) return "provider_rate_limited";
  if (/HTTP Error 403|forbidden/i.test(stderr)) return "provider_forbidden";
  if (/unable to download|timed out|temporary failure in name resolution|connection refused|network is unreachable/i.test(stderr)) return "provider_network_error";
  if (/no supported javascript runtime|javascript runtime|challenge solver/i.test(stderr)) return "javascript_runtime_error";
  if (error instanceof SyntaxError) return "invalid_provider_response";
  return "extraction_failed";
}

async function sponsorSegments(id) {
  try {
    const url = new URL("https://sponsor.ajay.app/api/skipSegments");
    url.searchParams.set("videoID", id);
    url.searchParams.set("categories", JSON.stringify(["sponsor"]));
    const result = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: "error" });
    if (!result.ok) return [];
    const rows = await result.json();
    if (!Array.isArray(rows)) return [];
    return rows.filter(row => row?.category === "sponsor"
      && Array.isArray(row.segment) && row.segment.length === 2
      && row.segment.every(x => Number.isFinite(x) && x >= 0 && x < 86400)
      && row.segment[0] < row.segment[1])
      .slice(0, 100).map(row => row.segment);
  } catch { return []; }
}
export function createHandler({ run = runYtdlp, segments = sponsorSegments,
  getToken = () => process.env.PRIVATEPLAY_TOKEN,
  sponsorEnabled = () => process.env.PRIVATEPLAY_SPONSORBLOCK === "1",
  reportFailure = (reason) => console.warn("PrivatePlay extraction failure:", reason)
} = {}) {
  return async function handler(req) {
    const url = new URL(req.url);
    if (req.method !== "GET") return response(405, { error: "Method not allowed." });
    if (url.pathname === "/health") return response(200, { status: "ok" });
    const token = getToken();
    if (!authorized(req.headers.get("authorization"), token)) {
      return response(401, { error: "Authentication required." });
    }
    if (url.search.length > 2048) return response(414, { error: "Request too long." });
    try {
      if (url.pathname === "/search") {
        const q = (url.searchParams.get("q") || "").trim();
        if (!q || q.length > 150) return response(400, { error: "Invalid search." });
        const data = await run(["--flat-playlist", "--dump-single-json", "--", "ytsearch12:" + q]);
        const rows = Array.isArray(data.entries) ? data.entries : [];
        return response(200, rows.slice(0, 12).filter(row => typeof row?.id === "string" && videoID.test(row.id))
          .map(row => ({ id: row.id, title: String(row.title || "Untitled").slice(0, 400),
                        channel: String(row.channel || row.uploader || "").slice(0, 200) })));
      }
      if (url.pathname === "/stream") {
        const id = url.searchParams.get("id") || "";
        if (!videoID.test(id)) return response(400, { error: "Invalid video ID." });
        const data = await run(["--dump-single-json", "-f",
          "b[ext=mp4][vcodec^=avc1][acodec^=mp4a]/b[ext=mp4]", "--",
          "https://www.youtube.com/watch?v=" + id]);
        if (!safeMediaURL(data.url)) return response(502, { error: "No compatible direct video stream." });
        const skips = sponsorEnabled() && url.searchParams.get("sponsor") === "1" ? await segments(id) : [];
        return response(200, { url: data.url, segments: skips });
      }
      return response(404, { error: "Not found." });
    } catch (error) {
      // Do not log tokens, query text, provider output, or signed media URLs.
      reportFailure(classifyFailure(error));
      return response(502, { error: "Video provider unavailable." });
    }
  };
}
export default createHandler();
