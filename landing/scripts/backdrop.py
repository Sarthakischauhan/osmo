"""Paint Osmo's stage backdrops: a hazy lake-and-ridges landscape, day and night, as layered SVG
with turbulence displacement for a brushed look. Rendered to WebP with headless Chrome.
python3 -I backdrop.py OUTDIR"""
import random, sys
from playwright.sync_api import sync_playwright

OUT = sys.argv[1]
W, H = 2400, 1500

def ridge(seed, base, amp, rough=0.55, n=9):
    r = random.Random(seed)
    pts = [base + r.uniform(-amp, amp), base + r.uniform(-amp, amp)]
    for _ in range(n):  # midpoint displacement
        nxt, a = [], amp
        for i in range(len(pts) - 1):
            nxt += [pts[i], (pts[i] + pts[i + 1]) / 2 + r.uniform(-a, a)]
        nxt.append(pts[-1]); pts = nxt; amp *= rough
    step = (W + 240) / (len(pts) - 1)
    return f"M-120,{H} " + " ".join(f"L{i*step-120:.1f},{y:.1f}" for i, y in enumerate(pts)) + f" L{W+120},{H} Z"

def shore(seed):
    # a wooded spit on the left that slopes into the lake, with ragged tree-line noise
    r = random.Random(seed); pts = []
    for i in range(0, 241):
        x = -120 + i * 7
        t = max(0.0, 1 - x / 1150)
        y = 1062 - 120 * t ** 1.6 - (r.uniform(0, 22) * t if t > 0 else 0)
        pts.append(f"L{x:.0f},{y:.1f}")
    return f"M-120,1068 " + " ".join(pts) + " L1200,1068 Z"

PALETTES = {
    "day": dict(sky=["#c9ccd6", "#dcd9d6", "#ece5dc"], sun="#fff6e6",
                ridges=["#b9b6c4", "#a29fb3", "#8b8aa0", "#6f7486", "#59606b"],
                lake=["#aeb4c2", "#c8ccd4"], shore="#596457", haze="#efe9e2", grain=0.10),
    "night": dict(sky=["#0b0d18", "#171b30", "#262a44"], sun="#d9dcf5",
                  ridges=["#2a2e48", "#23273f", "#1c2034", "#151827", "#0f111c"],
                  lake=["#14172a", "#1f2440"], shore="#0c0e16", haze="#30355a", grain=0.16),
}

def svg(theme):
    p = PALETTES[theme]
    layers = []
    for i, c in enumerate(p["ridges"]):
        base = 640 + i * 70
        amp = 260 - i * 38
        layers.append(f'<path d="{ridge(11 + i*7, base, amp)}" fill="{c}" opacity="{0.92 if i else 0.75}" filter="url(#brush)"/>')
        layers.append(f'<rect x="0" y="0" width="{W}" height="{H}" fill="url(#haze)" opacity="{0.22 - i*0.035:.3f}"/>')
    sh = shore(97)
    stars = ""
    if theme == "night":
        r = random.Random(3)
        stars = "".join(f'<circle cx="{r.uniform(0,W):.0f}" cy="{r.uniform(0,560):.0f}" r="{r.choice([1.2,1.6,2.2])}" fill="#e8eaff" opacity="{r.uniform(.25,.8):.2f}"/>' for _ in range(140))
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">
<defs>
  <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="{p['sky'][0]}"/><stop offset=".55" stop-color="{p['sky'][1]}"/><stop offset="1" stop-color="{p['sky'][2]}"/></linearGradient>
  <radialGradient id="sun" cx=".68" cy=".3" r="{.38 if theme=='day' else .0001}"><stop offset="0" stop-color="{p['sun']}" stop-opacity="{.85 if theme=='day' else .45}"/><stop offset="1" stop-color="{p['sun']}" stop-opacity="0"/></radialGradient>
  <linearGradient id="haze" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{p['haze']}" stop-opacity="0"/><stop offset="1" stop-color="{p['haze']}"/></linearGradient>
  <linearGradient id="lake" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{p['lake'][1]}"/><stop offset="1" stop-color="{p['lake'][0]}"/></linearGradient>
  <filter id="brush" x="-5%" y="-5%" width="110%" height="110%">
    <feTurbulence type="fractalNoise" baseFrequency="0.012 0.03" numOctaves="4" seed="4"/>
    <feDisplacementMap in="SourceGraphic" scale="38"/></filter>
  <filter id="strokes"><feTurbulence type="fractalNoise" baseFrequency="0.004 0.09" numOctaves="3" seed="9"/>
    <feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .55 0"/></filter>
  <filter id="soft"><feGaussianBlur stdDeviation="40"/></filter>
  <filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" seed="2"/>
    <feColorMatrix values="0 0 0 0 .5  0 0 0 0 .5  0 0 0 0 .5  0 0 0 {p['grain']} 0"/></filter>
</defs>
<rect width="{W}" height="{H}" fill="url(#sky)"/>
<rect width="{W}" height="{H}" fill="url(#sun)"/>
{'' if theme=='day' else '<circle cx="1640" cy="420" r="150" fill="#cfd3f0" opacity=".10" filter="url(#soft)"/><circle cx="1640" cy="420" r="30" fill="#e9ebfb"/>'}
{stars}
{''.join(layers)}
<rect x="0" y="1060" width="{W}" height="{H-1060}" fill="url(#lake)"/>
<rect x="0" y="1060" width="{W}" height="{H-1060}" filter="url(#strokes)" opacity="{.35 if theme=='day' else .12}"/>
<path d="{sh}" fill="{p['shore']}" filter="url(#brush)"/>
<path d="{sh}" fill="{p['shore']}" opacity=".35" transform="translate(0,2125) scale(1,-1)" filter="url(#brush)"/>
<rect width="{W}" height="{H}" filter="url(#strokes)" opacity="{.10 if theme=='day' else .05}"/>
<rect width="{W}" height="{H}" filter="url(#grain)"/>
</svg>'''

with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path="/usr/bin/google-chrome")
    pg = b.new_page(viewport={"width": W, "height": H})
    for t in ("day", "night"):
        pg.set_content(f'<html><body style="margin:0">{svg(t)}</body></html>')
        pg.wait_for_timeout(600)
        pg.screenshot(path=f"{OUT}/stage-{t}.png")
    b.close()
print("ok")
