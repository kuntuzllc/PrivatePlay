import os
import re
from http.server import ThreadingHTTPServer
from server import Handler, TOKEN

if __name__ == "__main__":
    if not re.fullmatch(r"[A-Za-z0-9_-]{32,256}", TOKEN):
        raise SystemExit("Set a valid PRIVATEPLAY_TOKEN.")
    port = int(os.environ.get("PORT", "10000"))
    print(f"PrivatePlay backend running on port {port}")
    ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()
