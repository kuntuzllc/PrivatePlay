import unittest
from unittest.mock import patch
import server
import json
import threading
import urllib.request
import urllib.error


class ServerTests(unittest.TestCase):
    def test_video_id(self):
        self.assertTrue(server.video_id("abcdefghijk"))
        for value in ["-x", "https://example.com", "abc/defghij", None]:
            self.assertFalse(server.video_id(value))

    def test_media_allowlist(self):
        self.assertTrue(server.validate_media_url("https://rr1.googlevideo.com/videoplayback?test=1"))
        for value in ["http://rr1.googlevideo.com", "https://googlevideo.com.evil.com",
                      "https://evilgooglevideo.com", "https://user@googlevideo.com",
                      "https://127.0.0.1", "https://googlevideo.com:9999", None]:
            self.assertFalse(server.validate_media_url(value))

    @patch("server.run_ytdlp")
    def test_search(self, call):
        call.return_value = {"entries": [{"id": "abcdefghijk", "title": "Example", "uploader": "Creator"},
                                         {"id": "invalid"}, None]}
        self.assertEqual(server.search("hello"), [{"id": "abcdefghijk", "title": "Example", "channel": "Creator"}])
        self.assertEqual(call.call_args.args[0][-1], "ytsearch12:hello")

    @patch("server.run_ytdlp")
    @patch("server.sponsor_segments")
    def test_opt_in(self, sponsor, call):
        call.return_value = {"url": "https://rr1.googlevideo.com/videoplayback"}
        with patch.object(server, "ALLOW_SPONSOR", False):
            self.assertEqual(server.resolve("abcdefghijk", True)["segments"], [])
            sponsor.assert_not_called()
        with patch.object(server, "ALLOW_SPONSOR", True):
            sponsor.return_value = [[1, 5]]
            self.assertEqual(server.resolve("abcdefghijk", True)["segments"], [[1, 5]])

    def test_http_authentication_and_no_store(self):
        http = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        thread = threading.Thread(target=http.serve_forever, daemon=True)
        thread.start()
        try:
            base = f"http://127.0.0.1:{http.server_port}"
            with patch.object(server, "TOKEN", "x" * 32):
                with self.assertRaises(urllib.error.HTTPError) as ex:
                    urllib.request.urlopen(base + "/search?q=test", timeout=2)
                self.assertEqual(ex.exception.code, 401)
                req = urllib.request.Request(base + "/search?q=test", headers={"Authorization": "Bearer " + "x" * 32})
                with patch.object(server, "search", return_value=[]):
                    with urllib.request.urlopen(req, timeout=2) as response:
                        self.assertEqual(response.headers["Cache-Control"], "no-store")
                        self.assertEqual(json.load(response), [])
        finally:
            http.shutdown()
            http.server_close()
            thread.join()

    @patch("server.run_ytdlp")
    def test_invalid_identifier_cannot_call_provider(self, call):
        with self.assertRaises(server.Failure):
            server.resolve("https://127.0.0.1")
        call.assert_not_called()


if __name__ == "__main__":
    unittest.main()
