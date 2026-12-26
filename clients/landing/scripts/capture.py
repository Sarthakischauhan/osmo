"""Reproducible captures of the running Osmo web app, in both themes.
python3 -I capture.py OUTDIR [--mobile]"""
import sys
from playwright.sync_api import sync_playwright

OUT = sys.argv[1]
MOBILE = "--mobile" in sys.argv[2:]
PREFIX = "m-" if MOBILE else ""
BASE = "http://127.0.0.1:5173"
HIDE = "nextjs-portal,[data-sonner-toaster]{display:none!important} *{caret-color:transparent!important} ::-webkit-scrollbar{display:none}"

def nav(label):
    return lambda p: (p.get_by_text(label, exact=True).first.click(), p.wait_for_timeout(900))

shots = [
    ("home", None),
    ("thread", nav("Latency budget for the voice loop")),
    ("research", nav("Research: WebRTC vs WebSocket for realtime audio")),
    ("notes", lambda p: (nav("Notes")(p), p.get_by_text("Voice tuning", exact=False).first.click(), p.wait_for_timeout(900))),
    ("calendar", nav("Calendar")),
    ("tasks", nav("Tasks")),
]

with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path="/usr/bin/google-chrome")
    for theme in ("dark", "light"):
        for name, act in shots:
            c = b.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=2, color_scheme=theme)
            p = c.new_page()
            p.goto(f"{BASE}/?theme={theme}", wait_until="networkidle")
            p.add_style_tag(content=HIDE)
            p.wait_for_timeout(800)
            try:
                if act: act(p)
            except Exception as e:
                print("FAIL", name, e)
            if MOBILE:
                p.set_viewport_size({"width": 400, "height": 720}); p.wait_for_timeout(700)
            p.mouse.move(0, 0)
            p.wait_for_timeout(500)
            p.screenshot(path=f"{OUT}/{PREFIX}{name}-{theme}.png")
            c.close()
    b.close()
print("ok")
