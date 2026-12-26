export const ROCKET = `<svg viewBox="0 0 240 420">
  <title>Rocket</title>
  <defs>
    <linearGradient id="hull" x1="0" x2="1"><stop offset="0" stop-color="#cbd5e1"/><stop offset=".45" stop-color="#ffffff"/><stop offset="1" stop-color="#94a3b8"/></linearGradient>
    <linearGradient id="fin" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f43f5e"/><stop offset="1" stop-color="#9f1239"/></linearGradient>
    <radialGradient id="glass" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#e0f2fe"/><stop offset=".5" stop-color="#38bdf8"/><stop offset="1" stop-color="#075985"/></radialGradient>
    <linearGradient id="fire" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fef9c3"/><stop offset=".35" stop-color="#fbbf24"/><stop offset=".75" stop-color="#f97316"/><stop offset="1" stop-color="#ef4444" stop-opacity="0"/></linearGradient>
    <radialGradient id="puff"><stop offset="0" stop-color="#ffffff" stop-opacity=".95"/><stop offset="1" stop-color="#cbd5e1" stop-opacity=".55"/></radialGradient>
    <filter id="glow"><feGaussianBlur stdDeviation="9" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  </defs>
  <g>
    <animateTransform attributeName="transform" type="translate" values="0 0;0 -14;0 0" dur="2.4s" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1" repeatCount="indefinite"/>
    <g filter="url(#glow)">
      <path d="M96 268 C84 318 104 340 120 398 C136 340 156 318 144 268 Z" fill="url(#fire)">
        <animate attributeName="d" dur=".28s" repeatCount="indefinite" values="M96 268 C84 318 104 340 120 398 C136 340 156 318 144 268 Z;M96 268 C78 310 110 336 116 372 C142 330 162 306 144 268 Z;M96 268 C84 318 104 340 120 398 C136 340 156 318 144 268 Z"/>
      </path>
    </g>
    <path d="M78 176 C40 204 34 246 40 286 C56 262 70 252 88 250 Z" fill="url(#fin)"/>
    <path d="M162 176 C200 204 206 246 200 286 C184 262 170 252 152 250 Z" fill="url(#fin)"/>
    <path d="M120 24 C172 72 178 168 152 262 L88 262 C62 168 68 72 120 24 Z" fill="url(#hull)"/>
    <path d="M120 24 C141 43 154 68 161 96 L79 96 C86 68 99 43 120 24 Z" fill="url(#fin)"/>
    <circle cx="120" cy="140" r="27" fill="#334155"/>
    <circle cx="120" cy="140" r="21" fill="url(#glass)"/>
    <path d="M107 131 q6 -10 16 -9" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".9"/>
    <path d="M114 196 h12 l4 82 h-20 z" fill="url(#fin)"/>
    <path d="M86 262 h68 l-6 14 h-56 z" fill="#475569"/>
  </g>
  <g fill="url(#puff)">
    <circle cx="70" cy="392" r="22"/><circle cx="106" cy="400" r="18"/><circle cx="146" cy="398" r="20"/><circle cx="178" cy="390" r="24"/>
  </g>
</svg>`;

export const CAT = `<svg viewBox="0 0 260 230">
  <title>Cat keeping watch</title>
  <defs>
    <linearGradient id="fur" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fdba74"/><stop offset="1" stop-color="#ea580c"/></linearGradient>
  </defs>
  <path d="M176 178 C226 188 240 150 222 116 C214 100 226 88 236 94" fill="none" stroke="#ea580c" stroke-width="17" stroke-linecap="round">
    <animate attributeName="d" dur="2.6s" repeatCount="indefinite" values="M176 178 C226 188 240 150 222 116 C214 100 226 88 236 94;M176 178 C222 194 244 166 238 128 C234 106 216 98 208 108;M176 178 C226 188 240 150 222 116 C214 100 226 88 236 94"/>
  </path>
  <path d="M74 206 C58 142 84 108 126 108 C170 108 194 144 182 206 Z" fill="url(#fur)"/>
  <path d="M104 206 C98 164 108 136 127 136 C146 136 156 164 150 206 Z" fill="#ffedd5"/>
  <path d="M62 34 L78 78 L104 54 Z M178 26 L172 76 L142 54 Z" fill="#ea580c"/>
  <path d="M69 47 L81 72 L95 58 Z M172 42 L167 70 L150 57 Z" fill="#fda4af"/>
  <ellipse cx="124" cy="92" rx="58" ry="48" fill="url(#fur)"/>
  <path d="M124 46 v18 M106 50 l4 15 M142 50 l-4 15" stroke="#c2410c" stroke-width="6" stroke-linecap="round" fill="none"/>
  <g fill="#1c1917">
    <ellipse cx="102" cy="90" rx="8" ry="11"><animate attributeName="ry" values="11;11;1;11" keyTimes="0;.9;.95;1" dur="3.2s" repeatCount="indefinite"/></ellipse>
    <ellipse cx="146" cy="90" rx="8" ry="11"><animate attributeName="ry" values="11;11;1;11" keyTimes="0;.9;.95;1" dur="3.2s" repeatCount="indefinite"/></ellipse>
  </g>
  <circle cx="105" cy="86" r="3" fill="#fff"/><circle cx="149" cy="86" r="3" fill="#fff"/>
  <path d="M118 106 h12 l-6 7 z" fill="#be123c"/>
  <path d="M124 113 q-7 10 -15 4 M124 113 q7 10 15 4" fill="none" stroke="#7c2d12" stroke-width="3" stroke-linecap="round"/>
  <path d="M86 104 l-34 -6 M86 111 l-33 5 M162 104 l34 -8 M162 111 l34 3" stroke="#fff7ed" stroke-width="2.4" stroke-linecap="round"/>
  <ellipse cx="102" cy="206" rx="22" ry="13" fill="#fff7ed"/><ellipse cx="152" cy="206" rx="22" ry="13" fill="#fff7ed"/>
  <path d="M95 202 v8 M104 202 v8 M146 202 v8 M155 202 v8" stroke="#fdba74" stroke-width="2.5" stroke-linecap="round"/>
</svg>`;

export const PAPER_PLANE = `<svg viewBox="-20 0 640 340">
  <title>Paper plane route</title>
  <defs>
    <path id="route" d="M30 270 C120 60 230 40 280 130 C318 200 230 236 226 168 C222 80 420 40 560 214"/>
    <linearGradient id="wing" x1="0" x2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#c7d2fe"/></linearGradient>
    <filter id="soft"><feDropShadow dx="0" dy="6" stdDeviation="5" flood-color="#1e1b4b" flood-opacity=".45"/></filter>
  </defs>
  <use href="#route" fill="none" stroke="#ffffff" stroke-width="5" stroke-linecap="round" stroke-dasharray="2 16" opacity=".9"/>
  <g transform="translate(30 270)">
    <circle r="13" fill="#22c55e"/><circle r="5" fill="#fff"/>
  </g>
  <g transform="translate(560 214)">
    <path d="M0 0 C-22 -26 -24 -58 0 -58 C24 -58 22 -26 0 0 Z" fill="#ef4444"/><circle cy="-37" r="9" fill="#fff"/>
  </g>
  <g filter="url(#soft)">
    <animateMotion dur="4s" repeatCount="indefinite" rotate="auto" calcMode="spline" keySplines=".45 0 .4 1"><mpath href="#route"/></animateMotion>
    <path d="M44 0 L-34 -30 L-18 0 Z" fill="url(#wing)"/>
    <path d="M44 0 L-34 30 L-18 0 Z" fill="#a5b4fc"/>
    <path d="M44 0 L-18 0 L-22 14 Z" fill="#6366f1"/>
  </g>
</svg>`;

export const WIFI_HOUSE = `<svg viewBox="0 0 640 400">
  <title>How Wi-Fi reaches your laptop</title>
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1e1b4b"/><stop offset="1" stop-color="#4c1d95"/></linearGradient>
    <linearGradient id="roof" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fb7185"/><stop offset="1" stop-color="#be123c"/></linearGradient>
    <linearGradient id="room" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fef3c7"/><stop offset="1" stop-color="#fcd34d"/></linearGradient>
    <clipPath id="frame"><rect width="640" height="400" rx="22"/></clipPath>
    <g id="star"><circle r="2" fill="#fff"/></g>
  </defs>
  <g clip-path="url(#frame)">
    <rect width="640" height="400" fill="url(#sky)"/>
    <use href="#star" x="60" y="48"/><use href="#star" x="150" y="86"/><use href="#star" x="246" y="34"/><use href="#star" x="596" y="60"/><use href="#star" x="40" y="150"/><use href="#star" x="610" y="150"/>
    <circle cx="560" cy="72" r="30" fill="#fef9c3"/><circle cx="548" cy="64" r="27" fill="#2a2060"/>
    <path d="M0 340 Q160 312 320 334 T640 326 V400 H0 Z" fill="#14532d"/>
    <rect x="214" y="160" width="300" height="184" fill="url(#room)"/>
    <path d="M190 166 L364 62 L538 166 Z" fill="url(#roof)"/>
    <path d="M364 160 v184" stroke="#b45309" stroke-width="5"/>
    <path d="M70 330 C90 250 130 300 150 330 S 220 336 252 318" fill="none" stroke="#38bdf8" stroke-width="6" stroke-linecap="round"/>
    <circle r="7" fill="#e0f2fe"><animateMotion dur="1.8s" repeatCount="indefinite" path="M70 330 C90 250 130 300 150 330 S 220 336 252 318"/></circle>
    <rect x="42" y="254" width="42" height="80" rx="6" fill="#64748b"/><path d="M50 270 h26 M50 282 h26 M50 294 h26" stroke="#cbd5e1" stroke-width="4" stroke-linecap="round"/>
    <g>
      <rect x="244" y="296" width="76" height="24" rx="8" fill="#1e293b"/><path d="M256 296 L246 258 M308 296 L318 258" stroke="#1e293b" stroke-width="6" stroke-linecap="round"/>
      <circle cx="262" cy="308" r="4" fill="#22c55e"/><circle cx="276" cy="308" r="4" fill="#22c55e"/><circle cx="290" cy="308" r="4" fill="#fbbf24"/>
    </g>
    <g fill="none" stroke="#6366f1" stroke-width="6" stroke-linecap="round">
      <path d="M326 262 q14 18 0 36"><animate attributeName="opacity" values=".15;1;.15" dur="1.5s" repeatCount="indefinite"/></path>
      <path d="M342 248 q26 32 0 64"><animate attributeName="opacity" values=".15;1;.15" dur="1.5s" begin=".25s" repeatCount="indefinite"/></path>
      <path d="M384 236 q34 44 0 88"><animate attributeName="opacity" values=".15;1;.15" dur="1.5s" begin=".5s" repeatCount="indefinite"/></path>
    </g>
    <rect x="424" y="254" width="72" height="50" rx="5" fill="#0f172a"/><rect x="430" y="260" width="60" height="38" fill="#38bdf8"/><path d="M412 308 h96 l6 12 h-108 z" fill="#94a3b8"/>
    <g font-size="17" font-weight="700" fill="#fff" text-anchor="middle">
      <text x="63" y="372">Street box</text><text x="282" y="372">Router</text><text x="460" y="372">You</text>
    </g>
    <text x="364" y="140" font-size="19" font-weight="700" fill="#fff" text-anchor="middle">Walls weaken it</text>
  </g>
</svg>`;

export const RAMEN = `<svg viewBox="0 0 620 420">
  <title>What is in the bowl</title>
  <defs>
    <linearGradient id="bowl" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#dc2626"/><stop offset="1" stop-color="#7f1d1d"/></linearGradient>
    <radialGradient id="broth" cx=".5" cy=".4" r=".7"><stop offset="0" stop-color="#fcd34d"/><stop offset="1" stop-color="#b45309"/></radialGradient>
    <filter id="steam"><feGaussianBlur stdDeviation="5"/></filter>
    <clipPath id="soup"><ellipse cx="310" cy="222" rx="150" ry="48"/></clipPath>
  </defs>
  <path d="M146 222 C150 330 220 374 310 374 C400 374 470 330 474 222 Z" fill="url(#bowl)"/>
  <path d="M170 280 q20 -22 40 0 t40 0 t40 0 t40 0 t40 0 t40 0 t40 0" fill="none" stroke="#fef3c7" stroke-width="5" stroke-linecap="round"/>
  <ellipse cx="310" cy="222" rx="164" ry="56" fill="#b91c1c"/>
  <ellipse cx="310" cy="222" rx="150" ry="48" fill="url(#broth)"/>
  <g clip-path="url(#soup)">
    <g fill="none" stroke="#fef08a" stroke-width="6" stroke-linecap="round">
      <path d="M196 236 q30 -30 60 0 t60 0 t60 0 t60 0"/><path d="M206 250 q30 -30 60 0 t60 0 t60 0"/><path d="M190 222 q30 -28 60 0 t60 0 t60 0"/>
    </g>
    <path d="M372 176 h64 v66 h-64 z" fill="#14532d" transform="rotate(12 404 209)"/>
  </g>
  <g><ellipse cx="252" cy="208" rx="36" ry="24" fill="#fff"/><ellipse cx="252" cy="208" rx="18" ry="13" fill="#f59e0b"/><ellipse cx="247" cy="204" rx="6" ry="4" fill="#fde68a"/></g>
  <g><circle cx="342" cy="216" r="25" fill="#fff"/><path d="M342 216 m0 -4 a5 5 0 1 1 -6 6 a11 11 0 1 0 12 -14" fill="none" stroke="#ec4899" stroke-width="5" stroke-linecap="round"/></g>
  <g fill="#4ade80"><circle cx="296" cy="238" r="5"/><circle cx="306" cy="246" r="5"/><circle cx="290" cy="250" r="5"/><circle cx="384" cy="246" r="5"/></g>
  <path d="M430 60 L330 206 M456 72 L346 212" stroke="#92400e" stroke-width="9" stroke-linecap="round"/>
  <g fill="none" stroke="#ffffff" stroke-width="9" stroke-linecap="round" filter="url(#steam)" opacity=".75">
    <path d="M236 150 q-18 -24 0 -46 t0 -46"><animate attributeName="d" dur="2.8s" repeatCount="indefinite" values="M236 150 q-18 -24 0 -46 t0 -46;M236 150 q18 -24 0 -46 t0 -46;M236 150 q-18 -24 0 -46 t0 -46"/></path>
    <path d="M290 140 q18 -24 0 -46 t0 -46"><animate attributeName="d" dur="2.8s" repeatCount="indefinite" values="M290 140 q18 -24 0 -46 t0 -46;M290 140 q-18 -24 0 -46 t0 -46;M290 140 q18 -24 0 -46 t0 -46"/></path>
  </g>
  <g fill="none" stroke="#ffffff" stroke-width="3" stroke-linecap="round">
    <path d="M226 200 C180 170 150 150 128 122"/><path d="M364 224 C430 250 480 250 512 236"/><path d="M426 190 C470 170 500 150 520 128"/><path d="M196 246 C150 262 126 262 102 244"/>
  </g>
  <g font-size="19" font-weight="700" fill="#111827">
    <rect x="28" y="90" width="112" height="34" rx="17" fill="#fff"/><text x="84" y="113" text-anchor="middle">Soft egg</text>
    <rect x="510" y="218" width="104" height="34" rx="17" fill="#fff"/><text x="562" y="241" text-anchor="middle">Naruto</text>
    <rect x="500" y="94" width="80" height="34" rx="17" fill="#fff"/><text x="540" y="117" text-anchor="middle">Nori</text>
    <rect x="6" y="212" width="98" height="34" rx="17" fill="#fff"/><text x="55" y="235" text-anchor="middle">Noodles</text>
  </g>
</svg>`;

const RAIN = [150, 190, 232, 274, 316, 358, 400]
  .map(
    (x, i) =>
      `<path d="M${x} 196 l-9 24" stroke="#38bdf8" stroke-width="6" stroke-linecap="round"><animateTransform attributeName="transform" type="translate" values="0 0;-46 124" dur=".9s" begin="${(i * 0.37) % 0.9}s" repeatCount="indefinite"/><animate attributeName="opacity" values="1;1;0" keyTimes="0;.7;1" dur=".9s" begin="${(i * 0.37) % 0.9}s" repeatCount="indefinite"/></path>`,
  )
  .join("");

export const WEATHER = `<svg viewBox="0 0 520 440">
  <title>Rain on Friday</title>
  <defs>
    <radialGradient id="sun"><stop offset="0" stop-color="#fef9c3"/><stop offset=".6" stop-color="#facc15"/><stop offset="1" stop-color="#f59e0b"/></radialGradient>
    <linearGradient id="cloud" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#94a3b8"/></linearGradient>
    <filter id="halo"><feGaussianBlur stdDeviation="14" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  </defs>
  <g filter="url(#halo)">
    <g stroke="#facc15" stroke-width="9" stroke-linecap="round">
      <animateTransform attributeName="transform" type="rotate" from="0 372 104" to="360 372 104" dur="18s" repeatCount="indefinite"/>
      <path d="M372 18 v22 M372 168 v22 M286 104 h22 M436 104 h22 M311 43 l16 16 M417 149 l16 16 M433 43 l-16 16 M327 149 l-16 16"/>
    </g>
    <circle cx="372" cy="104" r="48" fill="url(#sun)"/>
  </g>
  <path d="M128 200 C78 200 70 136 122 128 C126 78 196 62 226 104 C262 74 324 92 326 134 C384 130 394 200 338 200 Z" fill="url(#cloud)"/>
  ${RAIN}
  <g transform="rotate(-10 262 380)">
    <path d="M262 262 v128 q0 24 -24 24 q-20 0 -20 -20" fill="none" stroke="#78350f" stroke-width="9" stroke-linecap="round"/>
    <path d="M146 330 C152 250 210 226 262 226 C314 226 372 250 378 330 Q349 306 320 330 Q291 306 262 330 Q233 306 204 330 Q175 306 146 330 Z" fill="#8b5cf6"/>
    <path d="M204 330 C206 276 230 236 262 226 C294 236 318 276 320 330 Q291 306 262 330 Q233 306 204 330 Z" fill="#a78bfa"/>
    <path d="M262 226 v-14" stroke="#78350f" stroke-width="7" stroke-linecap="round"/>
  </g>
</svg>`;

export const OCTOPUS = `<svg viewBox="0 0 520 420">
  <title>Octopus juggling your apps</title>
  <defs>
    <radialGradient id="skin" cx=".4" cy=".3" r=".8"><stop offset="0" stop-color="#f0abfc"/><stop offset=".6" stop-color="#c026d3"/><stop offset="1" stop-color="#701a75"/></radialGradient>
    <linearGradient id="arm" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#c026d3"/><stop offset="1" stop-color="#e879f9"/></linearGradient>
    <linearGradient id="mail" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#60a5fa"/><stop offset="1" stop-color="#1d4ed8"/></linearGradient>
    <linearGradient id="music" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fb7185"/><stop offset="1" stop-color="#e11d48"/></linearGradient>
    <path id="arc" d="M92 196 C104 26 416 26 428 196"/>
  </defs>
  <g fill="none" stroke="url(#arm)" stroke-width="26" stroke-linecap="round">
    <path d="M214 300 C150 320 90 300 96 224"/><path d="M306 300 C370 320 430 300 424 224"/>
    <path d="M222 318 C190 380 130 390 96 366"/><path d="M298 318 C330 380 390 390 424 366"/>
    <path d="M242 326 C236 372 214 400 184 404"/><path d="M278 326 C284 372 306 400 336 404"/>
  </g>
  <path d="M174 250 C166 170 206 128 260 128 C314 128 354 170 346 250 C342 312 312 336 260 336 C208 336 178 312 174 250 Z" fill="url(#skin)"/>
  <g fill="#fdf4ff"><circle cx="228" cy="234" r="24"/><circle cx="292" cy="234" r="24"/></g>
  <g fill="#1e1b4b">
    <animateTransform attributeName="transform" type="translate" values="-7 -6;7 -6;-7 -6" dur="2.4s" repeatCount="indefinite"/>
    <circle cx="228" cy="236" r="11"/><circle cx="292" cy="236" r="11"/>
  </g>
  <path d="M236 280 q24 22 48 0" fill="none" stroke="#4a044e" stroke-width="6" stroke-linecap="round"/>
  <g fill="#f9a8d4" opacity=".7"><circle cx="200" cy="266" r="10"/><circle cx="320" cy="266" r="10"/></g>
  <g><animateMotion dur="3.6s" keyPoints="0;1;0" keyTimes="0;.5;1" repeatCount="indefinite"><mpath href="#arc"/></animateMotion>
    <rect x="-27" y="-27" width="54" height="54" rx="13" fill="url(#mail)"/><path d="M-16 -9 h32 v20 h-32 z M-16 -9 l16 12 l16 -12" fill="none" stroke="#fff" stroke-width="3.5" stroke-linejoin="round"/></g>
  <g><animateMotion dur="3.6s" begin="-1.2s" keyPoints="0;1;0" keyTimes="0;.5;1" repeatCount="indefinite"><mpath href="#arc"/></animateMotion>
    <rect x="-27" y="-27" width="54" height="54" rx="13" fill="url(#music)"/><path d="M-7 12 v-24 l16 -4 v24" fill="none" stroke="#fff" stroke-width="4" stroke-linejoin="round"/><circle cx="-11" cy="12" r="5" fill="#fff"/><circle cx="5" cy="8" r="5" fill="#fff"/></g>
  <g><animateMotion dur="3.6s" begin="-2.4s" keyPoints="0;1;0" keyTimes="0;.5;1" repeatCount="indefinite"><mpath href="#arc"/></animateMotion>
    <rect x="-27" y="-27" width="54" height="54" rx="13" fill="#fff"/><rect x="-27" y="-27" width="54" height="17" rx="8" fill="#ef4444"/><text y="18" font-size="25" font-weight="700" text-anchor="middle" fill="#111827">25</text></g>
</svg>`;

const SPARKS = ["#f472b6", "#facc15", "#38bdf8", "#4ade80"];
const burst = (x: number, y: number, r: number, color: string, begin: number) =>
  `<g transform="translate(${x} ${y})" stroke="${color}" stroke-width="7" stroke-linecap="round" fill="none"><g>${Array.from({ length: 12 }, (_, i) => `<path d="M0 -${Math.round(r * 0.36)} V-${r}" transform="rotate(${i * 30})"/>`).join("")}<animateTransform attributeName="transform" type="scale" values=".25;1;1.15" keyTimes="0;.5;1" dur="1.6s" begin="${begin}s" repeatCount="indefinite"/><animate attributeName="opacity" values="1;1;0" keyTimes="0;.5;1" dur="1.6s" begin="${begin}s" repeatCount="indefinite"/></g></g>`;

export const CELEBRATION = `<svg viewBox="0 0 760 420">
  <title>Sent</title>
  <defs>
    <linearGradient id="gold" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fef08a"/><stop offset=".5" stop-color="#fbbf24"/><stop offset="1" stop-color="#d97706"/></linearGradient>
    <linearGradient id="ribbon" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#818cf8"/><stop offset="1" stop-color="#4338ca"/></linearGradient>
    <filter id="shine"><feGaussianBlur stdDeviation="8" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  </defs>
  <g filter="url(#shine)">${burst(150, 130, 92, SPARKS[0]!, 0)}${burst(380, 104, 88, SPARKS[1]!, 0.5)}${burst(612, 134, 96, SPARKS[2]!, 0.25)}</g>
  <path d="M60 268 L20 330 L74 326 L96 372 L150 296 Z M700 268 L740 330 L686 326 L664 372 L610 296 Z" fill="#312e81"/>
  <path d="M84 238 Q380 176 676 238 V330 Q380 268 84 330 Z" fill="url(#ribbon)"/>
  <text x="380" y="279" font-size="70" font-weight="800" text-anchor="middle" fill="url(#gold)" letter-spacing="3">Sent!</text>
  <path d="M380 346 l12 25 27 4 -20 19 5 27 -24 -13 -24 13 5 -27 -20 -19 27 -4 z" fill="url(#gold)"/>
</svg>`;

export const MAGNIFIER = `<svg viewBox="0 0 300 300">
  <title>Magnifying glass</title>
  <defs>
    <radialGradient id="lens" cx=".35" cy=".3" r=".9"><stop offset="0" stop-color="#ffffff" stop-opacity=".26"/><stop offset=".5" stop-color="#bae6fd" stop-opacity=".04"/><stop offset="1" stop-color="#0ea5e9" stop-opacity=".3"/></radialGradient>
    <linearGradient id="brass" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fef3c7"/><stop offset=".5" stop-color="#f59e0b"/><stop offset="1" stop-color="#92400e"/></linearGradient>
    <linearGradient id="wood" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#7c2d12"/><stop offset=".5" stop-color="#c2410c"/><stop offset="1" stop-color="#431407"/></linearGradient>
  </defs>
  <animateTransform attributeName="transform" type="translate" values="0 0;12 -6;0 0" dur="3s" repeatCount="indefinite"/>
  <g transform="rotate(-42 120 120)"><rect x="108" y="206" width="24" height="86" rx="12" fill="url(#wood)"/><rect x="105" y="196" width="30" height="20" rx="5" fill="url(#brass)"/></g>
  <circle cx="120" cy="120" r="86" fill="url(#lens)" stroke="url(#brass)" stroke-width="15"/>
  <path d="M68 96 a58 58 0 0 1 44 -36" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round" opacity=".85"/>
  <path d="M226 40 l7 19 19 7 -19 7 -7 19 -7 -19 -19 -7 19 -7 z" fill="#fde047"><animate attributeName="opacity" values="1;.2;1" dur="1.4s" repeatCount="indefinite"/></path>
</svg>`;
