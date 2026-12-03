#!/bin/sh
# Double click this to preview the site properly, then open http://localhost:8000
# Opening the .html files directly does not work for everything: browsers block
# fonts and a few other things on file:// pages.
cd "$(dirname "$0")" || exit 1
command -v python3 >/dev/null 2>&1 || { echo "python3 not found"; read -r _; exit 1; }
(sleep 1 && (open http://localhost:8000 2>/dev/null || xdg-open http://localhost:8000 2>/dev/null)) &
echo "Serving at http://localhost:8000 — press Ctrl+C to stop."
# Pages are linked without .html, the way Vercel serves them, so this server
# tries the .html file when a path has no extension.
python3 - <<'PY'
import http.server, os
class H(http.server.SimpleHTTPRequestHandler):
    def send_head(self):
        path = self.path.split('?')[0].split('#')[0]
        if path in ('/home', '/abinci'):
            self.path = '/' if path == '/home' else '/abinci-case-study'
            path = self.path
        if path != '/' and not os.path.splitext(path)[1] and os.path.isfile('.' + path + '.html'):
            self.path = path + '.html' + self.path[len(path):]
        return super().send_head()
http.server.ThreadingHTTPServer(('', 8000), H).serve_forever()
PY
