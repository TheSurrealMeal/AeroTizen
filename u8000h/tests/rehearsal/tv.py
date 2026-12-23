# A pretend TV on this computer: Samsung's local API on port 8001, as far as the setup file uses it.
# INSTALLED is the version that it has, AUTHOR the fingerprint of the author certificate that signed it.
import http.server, json, os

PORT = 8001
APP = "DclHome001.Home"
DEVICE = {
    "name": "Pretend TV",
    "modelName": "UN55U8000H",
    "OS": "Tizen",
    "PowerState": "on",
    "developerMode": "1",
    "developerIP": "127.0.0.9",
}
tv = {"installed": os.environ["INSTALLED"], "author": os.environ["AUTHOR"], "level": "partner", "screen": ""}


def install(package):
    """Like a real TV, it only takes an update with the same author and the same kind of certificate."""
    if (package["author"], package["level"]) != (tv["author"], tv["level"]):
        return "install failed[118, -12], reason: Non-trusted package with same id and different certificate"
    tv["installed"] = package["version"]
    return "install completed"


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, body, code=200):
        data = json.dumps(body, separators=(",", ":")).encode()
        self.send_response(code)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        self.reply(install(json.loads(self.rfile.read(int(self.headers["Content-Length"])))))

    def do_GET(self):
        if self.path == "/_state":
            self.reply(tv)
        elif self.path.startswith("/_open/"):
            tv["screen"] = self.path.split("/")[-1]
            self.reply(True)
        elif self.path == "/api/v2/":
            self.reply({"device": DEVICE})
        elif self.path.split("/")[-1] == APP:
            self.reply({"id": APP, "running": True, "version": tv["installed"], "visible": tv["screen"] == APP})
        else:
            self.reply({"code": 404}, 404)


http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
