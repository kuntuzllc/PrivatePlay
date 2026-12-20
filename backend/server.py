"""Small personal, authenticated metadata/stream resolver. Run behind private HTTPS."""
import hmac
import json
import os
import re
import subprocess
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}\Z")
LIMIT = threading.BoundedSemaphore(3)
TOKEN = os.environ.get("PRIVATEPLAY_TOKEN", "")
ALLOW_SPONSOR = os.environ.get("PRIVATEPLAY_SPONSORBLOCK", "0") == "1"


class Failure(Exception):
    pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def run_ytdlp(args):
    try:
        proc = subprocess.run(
            [sys.executable, "-m", "yt_dlp", "--ignore-config", "--no-cache-dir",
             "--no-playlist", "--skip-download", "--socket-timeout", "12",
             "--retries", "1", "--no-warnings", *args],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            text=True, timeout=40, check=True,
        )
        return json.loads(proc.stdout)
    except (subprocess.SubprocessError, ValueError, OSError):
        raise Failure("Video provider unavailable.") from None


def video_id(value):
    return isinstance(value, str) and VIDEO_ID.fullmatch(value) is not None


def search(query):
    if not isinstance(query, str) or not (1 <= len(query.strip()) <= 150):
        raise Failure("Invalid search.")
    data = run_ytdlp(["--flat-playlist", "--dump-single-json", "--", "ytsearch12:" + query.strip()])
    result = []
    for row in (data.get("entries") or [])[:12]:
        if isinstance(row, dict) and video_id(row.get("id")):
            result.append({"id": row["id"], "title": str(row.get("title") or "Untitled")[:400],
                           "channel": str(row.get("channel") or row.get("uploader") or "")[:200]})
    return result


def validate_media_url(url):
    try:
        parsed = urllib.parse.urlsplit(url)
        host = parsed.hostname or ""
        return (parsed.scheme == "https" and not parsed.username and not parsed.password
                and parsed.port in (None, 443)
                and (host == "googlevideo.com" or host.endswith(".googlevideo.com")))
    except (ValueError, TypeError, AttributeError):
        return False


def sponsor_segments(identifier):
    # Optional. Exact video ID is disclosed to SponsorBlock only when selected.
    url = "https://sponsor.ajay.app/api/skipSegments?" + urllib.parse.urlencode({
        "videoID": identifier, "categories": json.dumps(["sponsor"])
    })
    try:
        opener = urllib.request.build_opener(NoRedirect)
        with opener.open(url, timeout=5) as res:
            payload = json.loads(res.read(262144))
        return [row["segment"] for row in payload
                if isinstance(row, dict) and row.get("category") == "sponsor"
                and isinstance(row.get("segment"), list) and len(row["segment"]) == 2
                and all(isinstance(n, (int, float)) and 0 <= n < 86400 for n in row["segment"])
                and row["segment"][0] < row["segment"][1]][:100]
    except (OSError, ValueError, TypeError, KeyError):
        return []


def resolve(identifier, sponsor=False):
    if not video_id(identifier):
        raise Failure("Invalid video ID.")
    data = run_ytdlp(["--dump-single-json", "-f",
                      "b[ext=mp4][vcodec^=avc1][acodec^=mp4a]/b[ext=mp4]",
                      "--", "https://www.youtube.com/watch?v=" + identifier])
    url = data.get("url")
    if not validate_media_url(url):
        raise Failure("No compatible direct video stream.")
    return {"url": url, "segments": sponsor_segments(identifier) if sponsor and ALLOW_SPONSOR else []}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"

    def setup(self):
        super().setup()
        self.connection.settimeout(8)

    def log_message(self, *_):
        # Do not log IPs, paths, search terms, or tokens.
        pass

    def send_json(self, status, obj):
        body = json.dumps(obj, allow_nan=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        supplied = self.headers.get("Authorization", "")
        if not TOKEN or not hmac.compare_digest(supplied.encode(), ("Bearer " + TOKEN).encode()):
            return self.send_json(401, {"error": "Authentication required."})
        if len(self.path) > 2048:
            return self.send_json(414, {"error": "Request too long."})
        if not LIMIT.acquire(blocking=False):
            return self.send_json(429, {"error": "Busy."})
        try:
            parsed = urllib.parse.urlsplit(self.path)
            params = urllib.parse.parse_qs(parsed.query, max_num_fields=4)
            if parsed.path == "/search":
                return self.send_json(200, search(params.get("q", [""])[0]))
            if parsed.path == "/stream":
                return self.send_json(200, resolve(params.get("id", [""])[0],
                                                  params.get("sponsor", ["0"])[0] == "1"))
            return self.send_json(404, {"error": "Not found."})
        except Failure as ex:
            return self.send_json(502, {"error": str(ex)})
        except (ValueError, TypeError):
            return self.send_json(400, {"error": "Invalid request."})
        except Exception:
            return self.send_json(500, {"error": "Internal server error."})
        finally:
            LIMIT.release()


def main():
    if len(TOKEN) < 32 or not re.fullmatch(r"[A-Za-z0-9_-]+", TOKEN):
        raise SystemExit("Set PRIVATEPLAY_TOKEN to a random URL-safe token of at least 32 characters.")
    print("PrivatePlay resolver listening only on 127.0.0.1:8787. Use a trusted HTTPS private proxy.")
    ThreadingHTTPServer(("127.0.0.1", 8787), Handler).serve_forever()


if __name__ == "__main__":
    main()
