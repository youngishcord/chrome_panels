# Локальный dev-сервер без кэширования (для test/harness.html)
# Запуск: python tools/noserve.py [port]
import http.server
import socketserver
import sys


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        self.send_header("Pragma", "no-cache")
        super().end_headers()

    def log_message(self, fmt, *args):  # тишина в логах
        pass


port = int(sys.argv[1]) if len(sys.argv) > 1 else 8123
socketserver.TCPServer.allow_reuse_address = True
with socketserver.TCPServer(("127.0.0.1", port), NoCacheHandler) as httpd:
    print(f"serving no-store on http://127.0.0.1:{port}")
    httpd.serve_forever()
