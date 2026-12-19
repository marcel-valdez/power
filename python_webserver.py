#!/usr/bin/env python3

from functools import partial
from http.server import SimpleHTTPRequestHandler
import signal
from socketserver import TCPServer

PORT = 8000


class PowerHTTPRequestHandler(SimpleHTTPRequestHandler):
    """HTTP request handler serving .mjs modules with application/javascript."""

    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".mjs": "application/javascript",
    }


class ReusableTCPServer(TCPServer):
    """TCPServer that allows immediate address reuse across restarts."""

    allow_reuse_address = True


def create_server(port=PORT, host="", directory=None):
    """Create and return a configured HTTP server instance."""
    handler = (
        PowerHTTPRequestHandler
        if directory is None
        else partial(PowerHTTPRequestHandler, directory=directory)
    )
    return ReusableTCPServer((host, port), handler)


def main(port=PORT, host=""):
    """Start the local development web server until interrupted."""
    # Restore default SIGPIPE handling on POSIX systems (avoid broken-pipe tracebacks).
    if hasattr(signal, "SIGPIPE"):
        signal.signal(signal.SIGPIPE, signal.SIG_DFL)

    with create_server(port=port, host=host) as httpd:
        print(f"serving at port {port}")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
