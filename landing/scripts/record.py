"""Record the real server's responses while clicking through the app -> fixtures.json"""
import json, sys, time
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

OUT = sys.argv[1]
BASE = "http://127.0.0.1:5173"
fx, ws_frames = {}, []

def on_response(r):
    u = urlsplit(r.url)
    if not u.path.startswith(("/api", "/providers", "/voice-models", "/agent-model")) or r.request.method != "GET":
        return
    try:
        body = r.text()
    except Exception:
        return
    fx[u.path + ("?" + u.query if u.query else "")] = {"status": r.status, "type": r.headers.get("content-type", ""), "body": body}

with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path="/usr/bin/google-chrome")
    p = b.new_page(viewport={"width": 1440, "height": 900})
    p.on("response", on_response)
    p.on("websocket", lambda ws: ws.on("framereceived", lambda f: ws_frames.append(f if isinstance(f, str) else "<bin>")))
    p.goto(BASE + "/", wait_until="networkidle"); p.wait_for_timeout(1500)
    for t in ["Latency budget for the voice loop", "Research: WebRTC vs WebSocket for realtime audio",
              "Plan the Osmo launch post", "Morning: what's on today"]:
        p.get_by_text(t, exact=True).first.click(); p.wait_for_timeout(800)
    for v in ["Tasks", "Calendar", "Notes"]:
        p.get_by_text(v, exact=True).first.click(); p.wait_for_timeout(1000)
    for n in ["Osmo launch", "Voice tuning", "Daily", "Orb composer"]:
        try:
            p.get_by_text(n, exact=True).first.click(); p.wait_for_timeout(700)
        except Exception as e:
            print("note miss", n)
    p.get_by_text("Calendar", exact=True).first.click(); p.wait_for_timeout(600)
    for _ in range(2):
        p.get_by_role("button", name="Next week").first.click() if p.get_by_role("button", name="Next week").count() else None
        p.wait_for_timeout(500)
    b.close()

json.dump({"recordedAt": time.time(), "fixtures": fx, "ws": ws_frames[:50]}, open(OUT, "w"), indent=1)
print(len(fx), "fixtures;", len(ws_frames), "ws frames")
for k in sorted(fx): print(fx[k]["status"], k[:110])
print("WS sample:", [f[:160] for f in ws_frames[:6]])
