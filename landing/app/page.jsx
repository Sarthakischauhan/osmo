import HeroDemo from './hero-demo';
import CopyCommand from './copy-command';

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';
const github = 'https://github.com/Sarthakischauhan/osmo';
const docs = {
  gettingStarted: `${github}/blob/main/docs/getting-started.md`,
  desktop: `${github}/blob/main/apps/desktop/README.md`,
  configuration: `${github}/blob/main/docs/configuration.md`,
  architecture: `${github}/blob/main/docs/architecture.md`,
  contributing: `${github}/blob/main/CONTRIBUTING.md`,
};

const bands = [
  {
    name: 'thread',
    flip: false,
    position: '30% 60%',
    label: 'localhost:5173',
    title: 'Speak naturally, keep the transcript',
    body: 'Local Silero VAD v5 handles 150\u00a0ms barge-in and music ducking on-device while every voice turn streams into a thread you can search and revisit.',
    cta: 'How voice & VAD work',
    href: `${docs.architecture}#voice-and-session-flow`,
    alt: "An Osmo thread showing a spoken question about voice latency and Osmo's transcribed answer",
    narrow: true,
    window: { '--ox': '256px', '--oxm': '262px', '--h': '620px' },
  },
  {
    name: 'research',
    flip: true,
    position: '70% 40%',
    label: 'localhost:5173',
    title: 'Delegate the slow part',
    body: 'Hand research, GitHub PRs, and multi-tab browser work to durable Symphony runs that keep a live plan, ask when stuck, and carry context forward while you talk.',
    cta: 'Background runs',
    href: `${docs.architecture}#background-work`,
    alt: 'Osmo delegating a WebRTC versus WebSocket comparison to a background Symphony run, marked completed',
    narrow: true,
    window: { '--ox': '300px', '--oxm': '262px', '--h': '540px' },
  },
  {
    name: 'tasks',
    flip: false,
    position: '15% 75%',
    label: 'localhost:5173/#tasks',
    title: 'Approvals and takeover in Tasks',
    body: 'Inspect every run and approve risky actions before they execute. Take over the browser for bot checks anytime—runs cut off by a restart are marked interrupted, never lost.',
    cta: 'Approvals & recovery',
    href: `${docs.configuration}#approvals-and-status`,
    alt: 'The Tasks screen with a task composer and a completed background run',
    narrow: false,
    window: { '--ox': '420px', '--oxm': '460px', '--h': '580px' },
  },
  {
    name: 'notes',
    flip: true,
    position: '85% 45%',
    label: 'localhost:5173/#notes',
    title: 'Plain Markdown that links your workspace',
    body: 'Osmo reads your local vaults by default and asks before writing. Organize with YAML tags and clickable [[chat]], [[event]], and [[automation]] chips.',
    cta: 'Notes & vaults',
    href: `${docs.configuration}#notes-and-vaults`,
    alt: 'The Notes screen with the Voice tuning Markdown note open in the editor',
    narrow: false,
    window: { '--ox': '256px', '--oxm': '256px', '--h': '600px' },
  },
  {
    name: 'calendar',
    flip: false,
    position: '50% 80%',
    label: 'localhost:5173/#calendar',
    title: 'A calendar that starts work',
    body: 'Ask what is on today or attach automations to events that launch ordinary Symphony runs, send notifications, or append to a note on schedule.',
    cta: 'Calendar automations',
    href: `${docs.configuration}#calendar-and-automations`,
    alt: 'The Calendar week view with a design review, focus block, and 1:1',
    narrow: false,
    window: { '--ox': '256px', '--oxm': '256px', '--h': '600px' },
  },
];

const providers = [
  {
    name: 'xAI Grok',
    tag: 'Default voice',
    path: 'M12.4579 15.6036L26.1529 35H20.0656L6.37059 15.6036H12.4579ZM12.4524 26.3764L15.4974 30.6909L12.4551 35H6.36377L12.4524 26.3764ZM33.6365 7.15727V35H28.647V14.2236L33.6365 7.15727ZM33.6365 5L20.0656 24.2205L17.0206 19.9073L27.5451 5H33.6365Z',
  },
  {
    name: 'OpenAI',
    tag: 'Voice & agent',
    path: 'M32.8377 17.282C33.2127 16.25 33.3072 15.218 33.2127 14.1875C33.1197 13.1571 32.7447 12.1251 32.2752 11.1876C31.4322 9.78209 30.2127 8.6571 28.8072 8.0001C27.3072 7.34461 25.7127 7.15711 24.1197 7.53211C23.3698 6.78212 22.5253 6.12512 21.5878 5.65713C20.6503 5.18913 19.5253 5.00013 18.4948 5.00013C16.8851 4.99074 15.3125 5.48246 13.9948 6.40712C12.6824 7.34311 11.7449 8.6571 11.2754 10.1571C10.1504 10.4376 9.21289 10.9071 8.27539 11.4696C7.4324 12.1251 6.77541 12.9696 6.21291 13.8126C5.36992 15.2195 5.08792 16.8125 5.27542 18.407C5.46399 19.9968 6.11605 21.496 7.1504 22.718C6.79608 23.7086 6.66795 24.7659 6.77541 25.8124C6.86991 26.8444 7.2449 27.8749 7.7129 28.8124C8.55739 30.2194 9.77538 31.3444 11.1824 31.9999C12.6824 32.6569 14.2753 32.8444 15.8698 32.4694C16.6198 33.2194 17.4628 33.8749 18.4003 34.3444C19.3378 34.8139 20.4628 34.9999 21.4948 34.9999C23.1043 35.0097 24.6769 34.5185 25.9947 33.5944C27.3072 32.6569 28.2447 31.3444 28.7127 29.8444C29.7719 29.6432 30.7682 29.1934 31.6197 28.5319C32.4627 27.8749 33.2127 27.1249 33.6822 26.1874C34.5251 24.7819 34.8071 23.1875 34.6196 21.5945C34.4322 20 33.8697 18.5015 32.8377 17.282ZM21.5878 33.0304C20.0878 33.0304 18.9628 32.5609 17.9323 31.7179C17.9323 31.7179 18.0253 31.6234 18.1198 31.6234L24.1197 28.1554C24.2862 28.0803 24.4196 27.9469 24.4947 27.7804C24.5698 27.636 24.6021 27.4731 24.5877 27.3109V18.875L27.1197 20.375V27.3124C27.1455 28.0547 27.0215 28.7945 26.755 29.4878C26.4885 30.181 26.085 30.8134 25.5687 31.3473C25.0523 31.8811 24.4337 32.3054 23.7497 32.5949C23.0658 32.8843 22.3305 33.0314 21.5878 33.0304ZM9.49488 27.8749C8.83789 26.7499 8.55739 25.4374 8.83789 24.125C8.83789 24.125 8.93239 24.2195 9.02539 24.2195L15.0253 27.6874C15.1693 27.7638 15.3325 27.7966 15.4948 27.7819C15.6823 27.7819 15.8698 27.7819 15.9628 27.6874L23.2753 23.4695V26.3749L17.1823 29.9374C16.5506 30.3042 15.8527 30.5427 15.1287 30.6393C14.4046 30.7358 13.6686 30.6884 12.9629 30.4999C11.4629 30.1249 10.2449 29.1874 9.49488 27.8749ZM7.9004 14.8445C8.56239 13.7234 9.58826 12.8627 10.8074 12.4056V19.532C10.8074 19.718 10.8074 19.907 10.9004 20C10.9755 20.1665 11.1089 20.2998 11.2754 20.375L18.5878 24.5944L16.0573 26.0944L10.0574 22.625C9.41842 22.2639 8.85742 21.7797 8.40684 21.2004C7.95627 20.6211 7.62506 19.9582 7.4324 19.25C7.05741 17.8445 7.1504 16.157 7.9004 14.8445ZM28.6197 19.625L21.3073 15.407L23.8377 13.9071L29.8377 17.375C30.7752 17.9375 31.5252 18.6875 31.9947 19.625C32.4642 20.5625 32.7447 21.5945 32.6502 22.7195C32.5603 23.7755 32.1699 24.7837 31.5252 25.6249C30.8697 26.4694 30.0252 27.1249 28.9947 27.4999V20.375C28.9947 20.1875 28.9947 20 28.9002 19.907C28.9002 19.907 28.8072 19.718 28.6197 19.625ZM31.1502 15.875C31.1502 15.875 31.0572 15.782 30.9627 15.782L24.9627 12.3126C24.7752 12.2196 24.6822 12.2196 24.4947 12.2196C24.3072 12.2196 24.1197 12.2196 24.0252 12.3126L16.7128 16.532V13.6251L22.8073 10.0626C23.7448 9.50009 24.7752 9.31259 25.9002 9.31259C26.9322 9.31259 27.9627 9.68759 28.9002 10.3446C29.7447 11.0001 30.4947 11.8446 30.8697 12.7821C31.2447 13.7196 31.3377 14.8445 31.1502 15.875ZM15.4003 21.125L12.8699 19.625V12.5946C12.8699 11.5626 13.1503 10.4376 13.7128 9.59459C14.2753 8.6571 15.1198 8.0001 16.0573 7.53211C17.0127 7.05249 18.0956 6.88812 19.1503 7.06261C20.1823 7.15711 21.2128 7.62511 22.0573 8.2821C22.0573 8.2821 21.9628 8.3751 21.8698 8.3751L15.8698 11.8446C15.7033 11.9197 15.57 12.0531 15.4948 12.2196C15.4003 12.4071 15.4003 12.5001 15.4003 12.6876V21.125ZM16.7128 18.125L19.9948 16.25L23.2753 18.125V21.875L19.9948 23.75L16.7128 21.875V18.125Z',
  },
  {
    name: 'Anthropic',
    tag: 'Agent & vision',
    path: 'M26.9568 9.88184H22.1265L30.7753 31.7848H35.4917L26.9568 9.88184ZM13.028 9.88184L4.4917 31.7848H9.32203L11.2305 27.1793H20.2166L22.0126 31.6724H26.8444L18.0832 9.88184H13.028ZM12.5783 23.1361L15.4987 15.3853L18.5315 23.1361H12.5783Z',
  },
  {
    name: 'Google Gemini',
    tag: 'Voice & agent',
    path: 'M37 20.034C27.8809 20.5837 20.5808 27.8809 20.0326 37H19.966C19.4163 27.8809 12.1177 20.5837 3 20.034V19.9674C12.1191 19.4163 19.4163 12.1191 19.966 3H20.0326C20.5822 12.1191 27.8809 19.4163 37 19.9674V20.034Z',
  },
];

const architectureCards = [
  {
    pkg: 'apps/server',
    title: 'osmo_server on Symphony',
    body: 'FastAPI session server wired to Symphony core_ai, core_harness, and core_server. Threads and runs persist in SQLite (~/.config/osmo/osmo.db).',
  },
  {
    pkg: 'apps/desktop',
    title: 'Two windows, isolated API',
    body: 'Electron hosts the full workspace and floating orb on one session. A per-launch stdin token gates cookies, WebSockets, and tray headers.',
  },
  {
    pkg: 'packages/composer',
    title: 'On-device audio pipeline',
    body: '24\u00a0kHz PCM capture, bundled Silero VAD v5 ONNX/WASM, and EchoGuard keep playback and music from triggering false turns.',
  },
  {
    pkg: 'credentials & logins',
    title: 'OS keychain, model-blind fill',
    body: 'Fernet-encrypted credentials keyed in macOS Keychain, Windows Credential Manager, or Secret Service. Saved logins fill without exposing secrets to the model.',
  },
];

function FeatureBand({ band }) {
  const style = {
    '--x': '40px',
    '--y': '44px',
    '--w': '1440px',
    ...band.window,
  };
  const capture = (suffix) => `${basePath}/captures/win-${band.name}-${suffix}.webp`;

  return (
    <article className={`band${band.flip ? ' flip' : ''}${band.narrow ? ' n' : ''}`}>
      <div className="band-copy">
        <h2>{band.title}</h2>
        <p>{band.body}</p>
        <a className="inline-link" href={band.href}>{band.cta} &rarr;</a>
      </div>
      <div className="band-media">
        <div className="stage" style={{ backgroundPosition: band.position }}>
          <div className="window" style={style}>
            <div className="chrome">
              <div className="dots" aria-hidden="true"><i /><i /><i /></div>
              <div className="url" translate="no">{band.label}</div>
            </div>
            <div className="screen">
              {['light', 'dark'].map((theme) => (
                <picture key={theme}>
                  {band.narrow && <source media="(max-width: 700px)" srcSet={capture(`n-${theme}`)} />}
                  <img
                    className={theme === 'light' ? 'v-l-d' : 'v-d-d'}
                    src={capture(theme)}
                    alt={band.alt}
                    width={1440}
                    height={900}
                    loading="lazy"
                  />
                </picture>
              ))}
            </div>
          </div>
        </div>
      </div>
    </article>
  );
}

export default function Home() {
  return (
    <>
      <header className="topbar">
        <div className="wrap">
          <nav aria-label="Main">
            <a className="brand" href="#top" translate="no"><span className="orb" aria-hidden="true" />Osmo</a>
            <div className="nav-center">
              <a href="#workspace">Workspace</a>
              <a href="#desktop">Desktop</a>
              <a href="#architecture">Architecture</a>
              <a href={docs.gettingStarted}>Docs</a>
            </div>
            <div className="nav-actions">
              <a className="nav-text" href={github}>GitHub</a>
              <a className="pill sm" href="#quickstart">Run locally</a>
            </div>
          </nav>
        </div>
      </header>

      <main id="main">
        <section className="wrap hero" id="top">
          <h1>Talk it through. <span>Osmo does the legwork while you keep talking.</span></h1>
          <div className="hero-actions">
            <a className="pill" href="#quickstart">Run locally &rarr;</a>
            <a className="pill ghost" href={github}>View on GitHub</a>
          </div>
        </section>

        <HeroDemo basePath={basePath} />

        <section className="wrap bands" id="workspace" aria-label="Workspace features">
          {bands.map((band) => <FeatureBand key={band.name} band={band} />)}
        </section>

        <section className="wrap frontier" id="desktop" aria-labelledby="desktop-heading">
          <h2 className="section-title" id="desktop-heading">Built for your desktop</h2>
          <div className="frontier-grid">
            <article className="frontier-card">
              <div className="frontier-copy">
                <h3>Always-on-top floating orb</h3>
                <p>One Symphony session shared across the full window and floating orb (<span translate="no">⌘&nbsp;⇧&nbsp;O</span>). Moods show running tasks, approvals, and errors at a glance.</p>
                <a className="inline-link" href={docs.desktop}>Desktop app &rarr;</a>
              </div>
              <div className="mini-stage" aria-hidden="true">
                <div className="mini-orb-scene">
                  <div className="mini-orb-bar">
                    <span className="mini-badge">Needs you</span>
                    <span className="mini-bar-text">Approve write to notes/launch.md</span>
                  </div>
                  <div className="mini-orb-row">
                    <div className="mini-orb-wrap">
                      <span className="mini-ring" />
                      <span className="orb lg" />
                      <span className="mini-sat" />
                    </div>
                    <div className="mini-states" translate="no">
                      <span>Running · satellite</span>
                      <span>Approval · pulsing ring</span>
                      <span>Idle · slow breath</span>
                    </div>
                  </div>
                </div>
              </div>
            </article>

            <article className="frontier-card">
              <div className="frontier-copy">
                <h3>Accessibility-first screen control</h3>
                <p><span translate="no">Jev</span> acts directly on macOS Accessibility controls and <span translate="no">CDP browser_do</span>, streams changed frames, yields when you grab the mouse, and draws 3D overlays.</p>
                <a className="inline-link" href={`${docs.architecture}#background-work`}>Screen intelligence &rarr;</a>
              </div>
              <div className="mini-stage" aria-hidden="true">
                <div className="mini-jev-scene" translate="no">
                  <div className="mini-jev-top">
                    <span className="mini-dot" /><span className="mini-dot" /><span className="mini-dot" />
                    <span className="mini-jev-label">screen_stream · 1-run lock</span>
                  </div>
                  <div className="mini-jev-body">
                    <div className="mini-ax-row">
                      <span>AXButton</span>
                      <span className="mini-ax-target">Create Pull Request</span>
                    </div>
                    <div className="mini-overlay-pill">
                      <span className="mini-cursor" />
                      <span>Click · Create Pull Request</span>
                    </div>
                    <div className="mini-jev-meta">
                      <span>macOS AX</span>
                      <span>CDP browser_do</span>
                      <span>screen_draw</span>
                    </div>
                  </div>
                </div>
              </div>
            </article>

            <article className="frontier-card">
              <div className="frontier-copy">
                <h3>Every model, local credentials</h3>
                <p>Connect xAI, OpenAI, Anthropic, Gemini, OpenRouter PKCE, or Vercel OAuth. Keys stay in your OS keychain; saved logins fill without reaching the model.</p>
                <a className="inline-link" href={docs.configuration}>Providers &amp; security &rarr;</a>
              </div>
              <div className="mini-stage" aria-hidden="true">
                <div className="mini-picker" translate="no">
                  {providers.map((p) => (
                    <div className="mini-picker-row" key={p.name}>
                      <svg width="15" height="15" viewBox="0 0 40 40">
                        <path d={p.path} fill="currentColor" />
                      </svg>
                      <span className="mini-picker-name">{p.name}</span>
                      <span className="mini-picker-tag">{p.tag}</span>
                    </div>
                  ))}
                  <div className="mini-picker-foot">OpenRouter · Vercel OAuth · OS Keychain</div>
                </div>
              </div>
            </article>
          </div>
        </section>

        <section className="wrap arch-section" id="architecture" aria-labelledby="arch-heading">
          <div className="arch-head">
            <h2 className="section-title" id="arch-heading">Under the hood</h2>
            <a className="inline-link" href={docs.architecture}>Read architecture &rarr;</a>
          </div>
          <div className="arch-grid">
            {architectureCards.map((item) => (
              <article className="arch-card" key={item.pkg}>
                <p className="arch-pkg" translate="no">{item.pkg}</p>
                <h3>{item.title}</h3>
                <p className="arch-body">{item.body}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="wrap bottom-cta" id="quickstart" aria-labelledby="quickstart-heading">
          <h2 id="quickstart-heading">Run Osmo locally.</h2>
          <p className="cta-sub">
            Open source and self-hosted. Install with <code translate="no">Bun</code> and <code translate="no">uv</code> (Python 3.12), then add your xAI key in the Providers UI.
          </p>
          <CopyCommand />
          <div className="cta-actions">
            <a className="pill" href={docs.gettingStarted}>Read getting started &rarr;</a>
            <a className="pill ghost" href={github}>View on GitHub</a>
          </div>
        </section>
      </main>

      <footer className="site-footer">
        <div className="wrap">
          <div className="footer-cols">
            <div>
              <h4>Workspace</h4>
              <a href="#workspace">Voice &amp; Silero VAD</a>
              <a href="#workspace">Symphony Runs</a>
              <a href="#workspace">Markdown Notes</a>
              <a href="#workspace">Calendar Automations</a>
            </div>
            <div>
              <h4>Desktop</h4>
              <a href="#desktop">Floating Orb</a>
              <a href="#desktop">Jev Accessibility</a>
              <a href="#desktop">3D Action Overlay</a>
              <a href={docs.desktop}>Desktop Setup</a>
            </div>
            <div>
              <h4>Documentation</h4>
              <a href={docs.gettingStarted}>Getting Started</a>
              <a href={docs.configuration}>Configuration</a>
              <a href={docs.architecture}>Architecture</a>
              <a href={docs.contributing}>Contributing</a>
            </div>
            <div>
              <h4>Project</h4>
              <a href={github}>GitHub</a>
              <a href="https://sarchauhan.dev">Sarthak Chauhan</a>
            </div>
          </div>
          <div className="footer-bottom">
            <span>Built by <a href="https://sarchauhan.dev">Sarthak Chauhan</a></span>
            <span>Open source · Self-hosted</span>
          </div>
        </div>
      </footer>
    </>
  );
}
