import HeroDemo from './hero-demo';
import CopyCommand from './copy-command';

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';
const github = 'https://github.com/Sarthakischauhan/osmo';
const docs = {
  gettingStarted: `${github}/blob/main/docs/getting-started.md`,
  desktop: `${github}/blob/main/apps/desktop/README.md`,
  configuration: `${github}/blob/main/docs/configuration.md`,
  architecture: `${github}/blob/main/docs/architecture.md`,
};

const features = {
  thread: {
    wide: true, narrow: true, position: '30% 60%', label: 'localhost:5173',
    title: "Say it, and it's written down.",
    detail: 'Local Silero VAD v5 handles ~150 ms barge-in and music ducking on-device while every voice turn streams into a transcript you can come back to.',
    alt: "An Osmo thread: a spoken question about voice latency and Osmo's transcribed answer",
    window: { '--oxm': '262px' },
  },
  research: {
    narrow: true, position: '70% 40%',
    title: 'Hand off the slow part.',
    detail: 'Durable Symphony runs work in the background with live plans, mid-run questions, and cross-task context while you keep talking.',
    alt: 'Osmo delegating a WebRTC versus WebSocket comparison to a background Symphony run, marked completed',
    window: { '--ox': '300px', '--oxm': '262px', '--h': '480px' },
  },
  tasks: {
    position: '15% 75%',
    title: 'Check on it in Tasks.',
    detail: 'Every run, approval gate, and browser takeover lives in one place. A run cut off by a restart is marked interrupted, never silently lost.',
    alt: 'The Tasks screen with a task box and one completed background run',
    window: { '--ox': '470px', '--oxm': '510px' },
  },
  notes: {
    wide: true, position: '85% 45%', label: 'localhost:5173/#notes',
    title: 'Your notes stay plain Markdown.',
    detail: 'YAML frontmatter tags plus clickable [[chat]], [[event]], and [[automation]] references—readable by Osmo, stored as local files you own.',
    alt: 'The Notes screen with the Voice tuning note open in the editor',
  },
  calendar: {
    wide: true, position: '50% 80%', label: 'localhost:5173/#calendar',
    title: 'A calendar that can start work.',
    detail: "Ask what's on today, or attach automations that launch ordinary Symphony runs when an event comes up.",
    alt: 'The Calendar week view with a design review, a focus block and a 1:1',
  },
};

const desktopSpecs = [
  {
    tag: 'apps/desktop · Cmd/Ctrl+Shift+O',
    title: 'Always-on-top floating orb',
    summary: 'Two windows share one Symphony WebSocket and audio session over typed IPC. Switching windows never drops or duplicates a call.',
    points: [
      'Orbiting satellite while a background task runs',
      'Pulsing approval ring and yellow-trimmed Needs you bar',
      'Completion hop, rose error shake, and slow idle breathing',
      'Per-launch secret token over stdin—never in env or logs',
    ],
  },
  {
    tag: 'Jev · macOS AX + CDP browser_do',
    title: 'Accessibility-first computer & browser use',
    summary: 'Acts directly on macOS Accessibility controls and Chrome/Electron web trees—and hands whole page goals to browser_do—falling back to pointer clicks only when needed.',
    points: [
      'Streams changed primary-display frames and waits for pixels to settle',
      'Yields the instant you grab the mouse; one-run screen lock prevents races',
      'Multi-tab browser agent with element refs, dialogs, and human takeover',
      'Drives your Chrome profile with site rules and Web Bot Auth support',
    ],
  },
  {
    tag: '@osmo/action-overlay · @osmo/widgets',
    title: '3D action overlay & canvas widgets',
    summary: 'Every on-screen action is visible before and as it lands, and the agent can teach on screen without touching a single control.',
    points: [
      'Cursor glide arcs, click ripples, typing cards, keycap chords, and scroll chevrons',
      'screen_draw points, rings, sketches, traces SVG paths, and lays 3D charts',
      'Structured Chat SDK widgets: agenda, live browser, animated chart, and HTML',
      'GitHub PR actions plus model and task cost tracking (Langfuse-ready)',
    ],
  },
];

const stackRows = [
  ['apps/web', 'Conversation, interactive canvas, Tasks, Notes, Calendar, and Providers UI.'],
  ['apps/desktop', 'Electron host, floating orb window, audio bridge, and opt-in native control.'],
  ['apps/symphony-server', 'Python FastAPI server: voice proxy, credentials, tools, SQLite, and integrations.'],
  ['packages/composer', '24 kHz PCM capture, local Silero VAD v5, EchoGuard, orb visual, and session transport.'],
  ['packages/action-overlay', '3D desktop overlay for agent actions, screen_draw pointers, sketches, and diagrams.'],
  ['packages/widgets', 'Validated widget schemas and renderers integrated with Chat SDK.'],
  ['Symphony', 'core_ai providers & voice catalog, core_harness tools/approvals, core_server runs.'],
];

const trustPoints = [
  ['Local storage only', 'Threads, run records, and calendar state stay in ~/.config/osmo/osmo.db (SQLite); notes stay plain Markdown on disk.'],
  ['OS keychain credentials', 'Provider keys live in a Fernet-encrypted store keyed in macOS Keychain, Windows Credential Manager, or Secret Service (optional Infisical).'],
  ['Model-blind login fill', 'Saved site logins are filled directly by the runtime without exposing passwords or secrets to the model context.'],
  ['Desktop API isolation', 'Per-launch token via HttpOnly SameSite=Strict cookie, WS subprotocol, and X-Osmo-Desktop-Token blocks untrusted pages or scripts.'],
  ['Explicit approvals & takeover', 'Vault writes, risky browser steps, and computer support require consent; hand bot checks or logins back to yourself anytime.'],
];

const providers = [
  {
    name: 'xAI (Grok)',
    role: 'Default realtime voice & agent',
    path: 'M12.4579 15.6036L26.1529 35H20.0656L6.37059 15.6036H12.4579ZM12.4524 26.3764L15.4974 30.6909L12.4551 35H6.36377L12.4524 26.3764ZM33.6365 7.15727V35H28.647V14.2236L33.6365 7.15727ZM33.6365 5L20.0656 24.2205L17.0206 19.9073L27.5451 5H33.6365Z',
  },
  {
    name: 'OpenAI',
    role: 'Realtime voice & agent',
    path: 'M32.8377 17.282C33.2127 16.25 33.3072 15.218 33.2127 14.1875C33.1197 13.1571 32.7447 12.1251 32.2752 11.1876C31.4322 9.78209 30.2127 8.6571 28.8072 8.0001C27.3072 7.34461 25.7127 7.15711 24.1197 7.53211C23.3698 6.78212 22.5253 6.12512 21.5878 5.65713C20.6503 5.18913 19.5253 5.00013 18.4948 5.00013C16.8851 4.99074 15.3125 5.48246 13.9948 6.40712C12.6824 7.34311 11.7449 8.6571 11.2754 10.1571C10.1504 10.4376 9.21289 10.9071 8.27539 11.4696C7.4324 12.1251 6.77541 12.9696 6.21291 13.8126C5.36992 15.2195 5.08792 16.8125 5.27542 18.407C5.46399 19.9968 6.11605 21.496 7.1504 22.718C6.79608 23.7086 6.66795 24.7659 6.77541 25.8124C6.86991 26.8444 7.2449 27.8749 7.7129 28.8124C8.55739 30.2194 9.77538 31.3444 11.1824 31.9999C12.6824 32.6569 14.2753 32.8444 15.8698 32.4694C16.6198 33.2194 17.4628 33.8749 18.4003 34.3444C19.3378 34.8139 20.4628 34.9999 21.4948 34.9999C23.1043 35.0097 24.6769 34.5185 25.9947 33.5944C27.3072 32.6569 28.2447 31.3444 28.7127 29.8444C29.7719 29.6432 30.7682 29.1934 31.6197 28.5319C32.4627 27.8749 33.2127 27.1249 33.6822 26.1874C34.5251 24.7819 34.8071 23.1875 34.6196 21.5945C34.4322 20 33.8697 18.5015 32.8377 17.282ZM21.5878 33.0304C20.0878 33.0304 18.9628 32.5609 17.9323 31.7179C17.9323 31.7179 18.0253 31.6234 18.1198 31.6234L24.1197 28.1554C24.2862 28.0803 24.4196 27.9469 24.4947 27.7804C24.5698 27.636 24.6021 27.4731 24.5877 27.3109V18.875L27.1197 20.375V27.3124C27.1455 28.0547 27.0215 28.7945 26.755 29.4878C26.4885 30.181 26.085 30.8134 25.5687 31.3473C25.0523 31.8811 24.4337 32.3054 23.7497 32.5949C23.0658 32.8843 22.3305 33.0314 21.5878 33.0304ZM9.49488 27.8749C8.83789 26.7499 8.55739 25.4374 8.83789 24.125C8.83789 24.125 8.93239 24.2195 9.02539 24.2195L15.0253 27.6874C15.1693 27.7638 15.3325 27.7966 15.4948 27.7819C15.6823 27.7819 15.8698 27.7819 15.9628 27.6874L23.2753 23.4695V26.3749L17.1823 29.9374C16.5506 30.3042 15.8527 30.5427 15.1287 30.6393C14.4046 30.7358 13.6686 30.6884 12.9629 30.4999C11.4629 30.1249 10.2449 29.1874 9.49488 27.8749ZM7.9004 14.8445C8.56239 13.7234 9.58826 12.8627 10.8074 12.4056V19.532C10.8074 19.718 10.8074 19.907 10.9004 20C10.9755 20.1665 11.1089 20.2998 11.2754 20.375L18.5878 24.5944L16.0573 26.0944L10.0574 22.625C9.41842 22.2639 8.85742 21.7797 8.40684 21.2004C7.95627 20.6211 7.62506 19.9582 7.4324 19.25C7.05741 17.8445 7.1504 16.157 7.9004 14.8445ZM28.6197 19.625L21.3073 15.407L23.8377 13.9071L29.8377 17.375C30.7752 17.9375 31.5252 18.6875 31.9947 19.625C32.4642 20.5625 32.7447 21.5945 32.6502 22.7195C32.5603 23.7755 32.1699 24.7837 31.5252 25.6249C30.8697 26.4694 30.0252 27.1249 28.9947 27.4999V20.375C28.9947 20.1875 28.9947 20 28.9002 19.907C28.9002 19.907 28.8072 19.718 28.6197 19.625ZM31.1502 15.875C31.1502 15.875 31.0572 15.782 30.9627 15.782L24.9627 12.3126C24.7752 12.2196 24.6822 12.2196 24.4947 12.2196C24.3072 12.2196 24.1197 12.2196 24.0252 12.3126L16.7128 16.532V13.6251L22.8073 10.0626C23.7448 9.50009 24.7752 9.31259 25.9002 9.31259C26.9322 9.31259 27.9627 9.68759 28.9002 10.3446C29.7447 11.0001 30.4947 11.8446 30.8697 12.7821C31.2447 13.7196 31.3377 14.8445 31.1502 15.875ZM15.4003 21.125L12.8699 19.625V12.5946C12.8699 11.5626 13.1503 10.4376 13.7128 9.59459C14.2753 8.6571 15.1198 8.0001 16.0573 7.53211C17.0127 7.05249 18.0956 6.88812 19.1503 7.06261C20.1823 7.15711 21.2128 7.62511 22.0573 8.2821C22.0573 8.2821 21.9628 8.3751 21.8698 8.3751L15.8698 11.8446C15.7033 11.9197 15.57 12.0531 15.4948 12.2196C15.4003 12.4071 15.4003 12.5001 15.4003 12.6876V21.125ZM16.7128 18.125L19.9948 16.25L23.2753 18.125V21.875L19.9948 23.75L16.7128 21.875V18.125Z',
  },
  {
    name: 'Anthropic',
    role: 'Background agent & vision',
    path: 'M26.9568 9.88184H22.1265L30.7753 31.7848H35.4917L26.9568 9.88184ZM13.028 9.88184L4.4917 31.7848H9.32203L11.2305 27.1793H20.2166L22.0126 31.6724H26.8444L18.0832 9.88184H13.028ZM12.5783 23.1361L15.4987 15.3853L18.5315 23.1361H12.5783Z',
  },
  {
    name: 'Google Gemini',
    role: 'Realtime voice & agent',
    path: 'M37 20.034C27.8809 20.5837 20.5808 27.8809 20.0326 37H19.966C19.4163 27.8809 12.1177 20.5837 3 20.034V19.9674C12.1191 19.4163 19.4163 12.1191 19.966 3H20.0326C20.5822 12.1191 27.8809 19.4163 37 19.9674V20.034Z',
  },
  { name: 'OpenRouter', role: 'PKCE OAuth key exchange' },
  { name: 'Vercel AI Gateway', role: 'Sign in with Vercel OAuth' },
];

const webQuickstart = `git clone https://github.com/Sarthakischauhan/osmo.git
cd osmo
make install

# Terminal 1: Python server (127.0.0.1:8787)
make dev-server

# Terminal 2: web client (http://localhost:5173)
make dev-web`;

const desktopQuickstart = `cd apps/symphony-server
uv pip install -p .venv 'pyautogui>=0.9.54,<1'
cd ../..

make build
bun run desktop`;

function FeatureCard({ name }) {
  const feature = features[name];
  const style = {
    '--x': feature.wide ? '10%' : '48px',
    '--y': feature.wide ? '72px' : '56px',
    '--w': '1440px', '--ox': '256px', '--h': '620px', ...feature.window,
  };
  const capture = (suffix) => `${basePath}/captures/win-${name}-${suffix}.webp`;
  return (
    <article className={`card${feature.narrow ? ' n' : ''}${feature.wide ? ' wide' : ''}`}>
      <p className="lead"><b>{feature.title}</b> <span>{feature.detail}</span></p>
      <div className="stage" style={{ backgroundPosition: feature.position }}>
        <div className="window" style={style}>
          <div className="chrome">
            <div className="dots" aria-hidden="true"><i /><i /><i /></div>
            {feature.label && <div className="url">{feature.label}</div>}
          </div>
          <div className="screen">
            {['light', 'dark'].map((theme) => (
              <picture key={theme}>
                {feature.narrow && <source media="(max-width: 700px)" srcSet={capture(`n-${theme}`)} />}
                <img className={theme === 'light' ? 'v-l-d' : 'v-d-d'} src={capture(theme)} alt={feature.alt} loading="lazy" />
              </picture>
            ))}
          </div>
        </div>
      </div>
    </article>
  );
}

export default function Home() {
  return (
    <>
      <header className="wrap">
        <nav aria-label="Main">
          <a className="brand" href="#top"><span className="orb" aria-hidden="true" />Osmo</a>
          <div className="navlinks">
            <a href="#features">Features</a>
            <a href="#desktop">Desktop</a>
            <a href="#architecture">Architecture</a>
            <a href="#quickstart">Quickstart</a>
            <a href={docs.gettingStarted}>Docs</a>
            <a className="pill sm" href={github}>GitHub</a>
          </div>
        </nav>
      </header>

      <main id="top">
        <div className="wrap hero">
          <h1>Talk it through. <span>Osmo does the legwork while you keep talking.</span></h1>
          <p className="hero-sub">
            Live duplex voice with local Silero VAD, durable Symphony background runs, an always-on-top desktop orb, and accessibility-first computer use—all self-hosted.
          </p>
          <div className="row">
            <a className="pill" href="#quickstart">Run locally &rarr;</a>
            <a className="pill ghost" href={github}>View on GitHub</a>
          </div>
        </div>

        <HeroDemo basePath={basePath} />

        <div className="wrap cards" id="features">
          <FeatureCard name="thread" />
          <div className="two">
            <FeatureCard name="research" />
            <FeatureCard name="tasks" />
          </div>
          <FeatureCard name="notes" />
          <FeatureCard name="calendar" />
        </div>

        <section className="wrap section" id="desktop" aria-labelledby="desktop-heading">
          <div className="section-head">
            <p className="eyebrow">Desktop &amp; Screen Intelligence</p>
            <h2 id="desktop-heading">Stay close on desktop. <span>Act on screen without losing control.</span></h2>
            <p className="section-sub">
              The Electron app keeps a compact orb above your workspace and unlocks opt-in native control—using accessibility trees, changed-frame screen streaming, and a 3D action overlay.
            </p>
          </div>
          <div className="spec-grid">
            {desktopSpecs.map((spec) => (
              <article className="spec-card" key={spec.title}>
                <p className="spec-tag">{spec.tag}</p>
                <h3>{spec.title}</h3>
                <p className="spec-summary">{spec.summary}</p>
                <ul className="spec-points">
                  {spec.points.map((point) => <li key={point}>{point}</li>)}
                </ul>
              </article>
            ))}
          </div>
        </section>

        <section className="wrap section" id="architecture" aria-labelledby="arch-heading">
          <div className="section-head">
            <p className="eyebrow">Architecture &amp; Trust</p>
            <h2 id="arch-heading">Open-source stack. <span>Local storage and explicit boundaries.</span></h2>
            <p className="section-sub">
              Execution stays in your local Python server on Symphony; presentation streams as structured events. Provider keys, transcripts, and notes never leave your machine except to the models you connect.
            </p>
          </div>

          <div className="arch-grid">
            <div className="panel">
              <h3>Monorepo &amp; runtime</h3>
              <dl className="stack-list">
                {stackRows.map(([pkg, desc]) => (
                  <div className="stack-row" key={pkg}>
                    <dt>{pkg}</dt>
                    <dd>{desc}</dd>
                  </div>
                ))}
              </dl>
            </div>

            <div className="panel">
              <h3>Trust &amp; storage boundaries</h3>
              <ul className="trust-list">
                {trustPoints.map(([title, desc]) => (
                  <li key={title}>
                    <b>{title}</b>
                    <span>{desc}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="panel providers-panel">
            <div className="providers-head">
              <h3>Model providers</h3>
              <p>Connect API keys, OAuth, or existing subscriptions in the Providers UI. Local music works out of the box; Spotify Connect is optional.</p>
            </div>
            <div className="providers-bar">
              {providers.map((p) => (
                <div className="provider-chip" key={p.name}>
                  {p.path ? (
                    <svg width="16" height="16" viewBox="0 0 40 40" aria-hidden="true">
                      <path d={p.path} fill="currentColor" />
                    </svg>
                  ) : (
                    <span className="provider-dot" aria-hidden="true" />
                  )}
                  <span className="provider-name">{p.name}</span>
                  <span className="provider-role">{p.role}</span>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="wrap section" id="quickstart" aria-labelledby="quickstart-heading">
          <div className="section-head">
            <p className="eyebrow">Run It Locally</p>
            <h2 id="quickstart-heading">From source in two minutes.</h2>
            <p className="section-sub">
              Requires <code>Bun</code> and <code>uv</code> (installs Python 3.12 automatically). Add your xAI key in the in-app Providers panel—environment variables are not read.
            </p>
          </div>

          <div className="quick-grid">
            <CopyCommand label="Web workspace" code={webQuickstart} />
            <CopyCommand label="Desktop app (orb + computer use)" code={desktopQuickstart} />
          </div>

          <div className="doc-links">
            <a href={docs.gettingStarted}>Getting started &rarr;</a>
            <a href={docs.desktop}>Desktop setup &rarr;</a>
            <a href={docs.configuration}>Configuration &rarr;</a>
            <a href={docs.architecture}>Architecture &rarr;</a>
          </div>
        </section>
      </main>

      <footer className="wrap">
        <div><a href="https://sarchauhan.dev">Built by Sarthak Chauhan</a></div>
        <div className="footer-links">
          <a href={github}>GitHub</a>
          <a href={docs.gettingStarted}>Docs</a>
          <a href={docs.architecture}>Architecture</a>
          <a href={docs.desktop}>Desktop</a>
        </div>
      </footer>
    </>
  );
}
