import contextlib
import http.server
import io
import pathlib
import stat
import sys
import threading
import unittest
import urllib.request
from unittest import mock

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))


class PythonWebserverTests(unittest.TestCase):
    def test_shebang_and_executable_permissions(self):
        script_path = REPO_ROOT / "python_webserver.py"
        first_line = script_path.read_text(encoding="utf-8").splitlines()[0]
        self.assertEqual(first_line, "#!/usr/bin/env python3")
        mode = script_path.stat().st_mode
        self.assertTrue(mode & stat.S_IXUSR, "python_webserver.py must be executable")

    def test_does_not_mutate_stdlib_extensions_map(self):
        import python_webserver

        self.assertEqual(python_webserver.PORT, 8000)
        self.assertNotIn(".mjs", http.server.SimpleHTTPRequestHandler.extensions_map)
        self.assertEqual(
            python_webserver.PowerHTTPRequestHandler.extensions_map[".mjs"],
            "application/javascript",
        )

    def test_serves_mjs_and_html_over_http(self):
        import python_webserver

        server = python_webserver.create_server(
            port=0,
            host="127.0.0.1",
            directory=str(REPO_ROOT),
        )
        self.assertTrue(server.allow_reuse_address)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()

        try:
            with contextlib.redirect_stderr(io.StringIO()):
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/index.mjs") as resp:
                    self.assertEqual(resp.status, 200)
                    content_type = resp.headers.get("Content-Type", "")
                    self.assertEqual(content_type.split(";")[0].strip(), "application/javascript")
                    body = resp.read()
                    self.assertEqual(body, (REPO_ROOT / "index.mjs").read_bytes())

                with urllib.request.urlopen(f"http://127.0.0.1:{port}/index.html") as resp:
                    self.assertEqual(resp.status, 200)
                    content_type = resp.headers.get("Content-Type", "")
                    self.assertEqual(content_type.split(";")[0].strip(), "text/html")
                    body = resp.read()
                    self.assertEqual(body, (REPO_ROOT / "index.html").read_bytes())
        finally:
            server.shutdown()
            thread.join(timeout=5)
            server.server_close()
            self.assertFalse(thread.is_alive())

    def test_main_handles_keyboard_interrupt_cleanly(self):
        import python_webserver

        fake_server = mock.MagicMock()
        fake_server.__enter__.return_value = fake_server
        fake_server.__exit__.return_value = False
        fake_server.serve_forever.side_effect = KeyboardInterrupt

        stdout = io.StringIO()
        with mock.patch.object(python_webserver, "create_server", return_value=fake_server) as create_mock:
            with contextlib.redirect_stdout(stdout):
                python_webserver.main(port=0, host="127.0.0.1")

        create_mock.assert_called_once_with(port=0, host="127.0.0.1")
        fake_server.serve_forever.assert_called_once_with()
        fake_server.__exit__.assert_called_once()
        self.assertIn("serving at port 0", stdout.getvalue())


if __name__ == "__main__":
    unittest.main()
