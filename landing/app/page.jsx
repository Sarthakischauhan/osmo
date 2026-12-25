import HeroDemo from './hero-demo';
import ThemeToggle from './theme-toggle';
import WorkspaceCarousel from './workspace-carousel';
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

const providers = [
  {
    name: 'xAI',
    role: 'Default voice',
    path: 'M12.4579 15.6036L26.1529 35H20.0656L6.37059 15.6036H12.4579ZM12.4524 26.3764L15.4974 30.6909L12.4551 35H6.36377L12.4524 26.3764ZM33.6365 7.15727V35H28.647V14.2236L33.6365 7.15727ZM33.6365 5L20.0656 24.2205L17.0206 19.9073L27.5451 5H33.6365Z',
  },
  {
    name: 'OpenAI',
    role: 'Voice & agent',
    path: 'M32.8377 17.282C33.2127 16.25 33.3072 15.218 33.2127 14.1875C33.1197 13.1571 32.7447 12.1251 32.2752 11.1876C31.4322 9.78209 30.2127 8.6571 28.8072 8.0001C27.3072 7.34461 25.7127 7.15711 24.1197 7.53211C23.3698 6.78212 22.5253 6.12512 21.5878 5.65713C20.6503 5.18913 19.5253 5.00013 18.4948 5.00013C16.8851 4.99074 15.3125 5.48246 13.9948 6.40712C12.6824 7.34311 11.7449 8.6571 11.2754 10.1571C10.1504 10.4376 9.21289 10.9071 8.27539 11.4696C7.4324 12.1251 6.77541 12.9696 6.21291 13.8126C5.36992 15.2195 5.08792 16.8125 5.27542 18.407C5.46399 19.9968 6.11605 21.496 7.1504 22.718C6.79608 23.7086 6.66795 24.7659 6.77541 25.8124C6.86991 26.8444 7.2449 27.8749 7.7129 28.8124C8.55739 30.2194 9.77538 31.3444 11.1824 31.9999C12.6824 32.6569 14.2753 32.8444 15.8698 32.4694C16.6198 33.2194 17.4628 33.8749 18.4003 34.3444C19.3378 34.8139 20.4628 34.9999 21.4948 34.9999C23.1043 35.0097 24.6769 34.5185 25.9947 33.5944C27.3072 32.6569 28.2447 31.3444 28.7127 29.8444C29.7719 29.6432 30.7682 29.1934 31.6197 28.5319C32.4627 27.8749 33.2127 27.1249 33.6822 26.1874C34.5251 24.7819 34.8071 23.1875 34.6196 21.5945C34.4322 20 33.8697 18.5015 32.8377 17.282ZM21.5878 33.0304C20.0878 33.0304 18.9628 32.5609 17.9323 31.7179C17.9323 31.7179 18.0253 31.6234 18.1198 31.6234L24.1197 28.1554C24.2862 28.0803 24.4196 27.9469 24.4947 27.7804C24.5698 27.636 24.6021 27.4731 24.5877 27.3109V18.875L27.1197 20.375V27.3124C27.1455 28.0547 27.0215 28.7945 26.755 29.4878C26.4885 30.181 26.085 30.8134 25.5687 31.3473C25.0523 31.8811 24.4337 32.3054 23.7497 32.5949C23.0658 32.8843 22.3305 33.0314 21.5878 33.0304ZM9.49488 27.8749C8.83789 26.7499 8.55739 25.4374 8.83789 24.125C8.83789 24.125 8.93239 24.2195 9.02539 24.2195L15.0253 27.6874C15.1693 27.7638 15.3325 27.7966 15.4948 27.7819C15.6823 27.7819 15.8698 27.7819 15.9628 27.6874L23.2753 23.4695V26.3749L17.1823 29.9374C16.5506 30.3042 15.8527 30.5427 15.1287 30.6393C14.4046 30.7358 13.6686 30.6884 12.9629 30.4999C11.4629 30.1249 10.2449 29.1874 9.49488 27.8749ZM7.9004 14.8445C8.56239 13.7234 9.58826 12.8627 10.8074 12.4056V19.532C10.8074 19.718 10.8074 19.907 10.9004 20C10.9755 20.1665 11.1089 20.2998 11.2754 20.375L18.5878 24.5944L16.0573 26.0944L10.0574 22.625C9.41842 22.2639 8.85742 21.7797 8.40684 21.2004C7.95627 20.6211 7.62506 19.9582 7.4324 19.25C7.05741 17.8445 7.1504 16.157 7.9004 14.8445ZM28.6197 19.625L21.3073 15.407L23.8377 13.9071L29.8377 17.375C30.7752 17.9375 31.5252 18.6875 31.9947 19.625C32.4642 20.5625 32.7447 21.5945 32.6502 22.7195C32.5603 23.7755 32.1699 24.7837 31.5252 25.6249C30.8697 26.4694 30.0252 27.1249 28.9947 27.4999V20.375C28.9947 20.1875 28.9947 20 28.9002 19.907C28.9002 19.907 28.8072 19.718 28.6197 19.625ZM31.1502 15.875C31.1502 15.875 31.0572 15.782 30.9627 15.782L24.9627 12.3126C24.7752 12.2196 24.6822 12.2196 24.4947 12.2196C24.3072 12.2196 24.1197 12.2196 24.0252 12.3126L16.7128 16.532V13.6251L22.8073 10.0626C23.7448 9.50009 24.7752 9.31259 25.9002 9.31259C26.9322 9.31259 27.9627 9.68759 28.9002 10.3446C29.7447 11.0001 30.4947 11.8446 30.8697 12.7821C31.2447 13.7196 31.3377 14.8445 31.1502 15.875ZM15.4003 21.125L12.8699 19.625V12.5946C12.8699 11.5626 13.1503 10.4376 13.7128 9.59459C14.2753 8.6571 15.1198 8.0001 16.0573 7.53211C17.0127 7.05249 18.0956 6.88812 19.1503 7.06261C20.1823 7.15711 21.2128 7.62511 22.0573 8.2821C22.0573 8.2821 21.9628 8.3751 21.8698 8.3751L15.8698 11.8446C15.7033 11.9197 15.57 12.0531 15.4948 12.2196C15.4003 12.4071 15.4003 12.5001 15.4003 12.6876V21.125ZM16.7128 18.125L19.9948 16.25L23.2753 18.125V21.875L19.9948 23.75L16.7128 21.875V18.125Z',
  },
  {
    name: 'Anthropic',
    role: 'Agent & vision',
    path: 'M26.9568 9.88184H22.1265L30.7753 31.7848H35.4917L26.9568 9.88184ZM13.028 9.88184L4.4917 31.7848H9.32203L11.2305 27.1793H20.2166L22.0126 31.6724H26.8444L18.0832 9.88184H13.028ZM12.5783 23.1361L15.4987 15.3853L18.5315 23.1361H12.5783Z',
  },
  {
    name: 'Gemini',
    role: 'Voice & agent',
    path: 'M37 20.034C27.8809 20.5837 20.5808 27.8809 20.0326 37H19.966C19.4163 27.8809 12.1177 20.5837 3 20.034V19.9674C12.1191 19.4163 19.4163 12.1191 19.966 3H20.0326C20.5822 12.1191 27.8809 19.4163 37 19.9674V20.034Z',
  },
];

const timeline = [
  {
    stage: 'Speak',
    line: 'Stream 24 kHz voice locally while playback ducks automatically.',
    meta: 'Silero VAD v5 · 150 ms barge-in',
    icon: (
      <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <path d="M4 10v0M7 6.5v7M10 4v12M13 6.5v7M16 10v0" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    stage: 'Dispatch',
    line: 'Hand research, PRs, or browser goals to a durable background run.',
    meta: 'Symphony core_server',
    icon: (
      <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <circle cx="5.5" cy="5.5" r="2.2" />
        <circle cx="14.5" cy="14.5" r="2.2" />
        <path d="M7.7 5.5h3.8a3 3 0 0 1 3 3v3.8" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    stage: 'Approve or take over',
    line: 'Confirm risky writes, grab the mouse anytime, or handle bot checks.',
    meta: 'Tasks gate · Jev AX & CDP',
    icon: (
      <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <path d="M10 2.8l6 2.4v4.6c0 3.7-2.5 6.4-6 7.4-3.5-1-6-3.7-6-7.4V5.2l6-2.4Z" strokeLinejoin="round" />
        <path d="M7.4 10.2l1.8 1.8 3.6-3.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    ),
  },
  {
    stage: 'Save locally',
    line: 'Keep transcripts, tagged notes, and scheduled automations on disk.',
    meta: 'SQLite · Markdown · Calendar',
    icon: (
      <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <path d="M5 3.5h6.5L15.5 7.5v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-12a1 1 0 0 1 1-1Z" strokeLinejoin="round" />
        <path d="M11.5 3.5v4h4M7.5 11.5h5M7.5 14.2h3.5" strokeLinecap="round" />
      </svg>
    ),
  },
];

const desktopFeatures = [
  {
    title: 'Floating orb',
    line: 'One session across two windows. Summon the orb with ⌘⇧O from any app without breaking focus.',
    href: docs.desktop,
    linkLabel: 'Desktop docs',
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <circle cx="10" cy="10" r="6.5" />
        <circle cx="10" cy="10" r="2.2" />
      </svg>
    ),
  },
  {
    title: 'Jev screen control',
    line: 'macOS Accessibility, CDP browser control, and 3D overlays with instant mouse takeover.',
    href: docs.architecture,
    linkLabel: 'Screen architecture',
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <rect x="2.5" y="3.5" width="15" height="10.5" rx="1.8" />
        <path d="M8.5 8.5l4.2 1.8-1.9.7-.7 1.9-1.6-4.4Z" strokeLinejoin="round" />
        <path d="M7 16.5h6" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    title: 'Multi-provider, local keys',
    line: 'Connect API keys or OAuth across voice and agent providers. Secrets stay in your OS keychain.',
    href: docs.configuration,
    linkLabel: 'Providers & security',
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <rect x="4" y="9" width="12" height="8" rx="1.8" />
        <path d="M7 9V6.5a3 3 0 0 1 6 0V9" />
      </svg>
    ),
  },
];

const architecture = [
  {
    pkg: 'apps/server',
    title: 'osmo_server',
    line: 'FastAPI on Symphony core_ai, core_harness, core_server, and SQLite.',
    icon: (
      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <rect x="3" y="3.5" width="14" height="5" rx="1.5" />
        <rect x="3" y="11.5" width="14" height="5" rx="1.5" />
        <circle cx="6.2" cy="6" r=".8" fill="currentColor" />
        <circle cx="6.2" cy="14" r=".8" fill="currentColor" />
      </svg>
    ),
  },
  {
    pkg: 'apps/desktop',
    title: 'Electron host',
    line: 'Full window and floating orb on one session, gated by a per-launch stdin token.',
    icon: (
      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <rect x="2.5" y="3.5" width="15" height="10.5" rx="1.8" />
        <path d="M7 16.5h6M10 14v2.5" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    pkg: 'packages/composer',
    title: 'Local audio & VAD',
    line: '24 kHz PCM, bundled Silero VAD v5 ONNX/WASM, and EchoGuard.',
    icon: (
      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <path d="M4 10v0M7 6.5v7M10 4v12M13 6.5v7M16 10v0" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    pkg: 'credentials',
    title: 'OS keychain store',
    line: 'Fernet keys in the OS keychain; saved logins fill without the model.',
    icon: (
      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <rect x="4" y="9" width="12" height="8" rx="1.8" />
        <path d="M7 9V6.5a3 3 0 0 1 6 0V9" />
      </svg>
    ),
  },
];

function GitHubMark({ size = 16 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

export default function Home() {
  return (
    <>
      <header className="topbar" id="top">
        <div className="wrap">
          <nav className="nav-inner" aria-label="Main">
            <a className="brand" href="#top" translate="no">
              <span className="orb" aria-hidden="true" />
              Osmo
            </a>
            <div className="nav-links">
              <a href="#workspace">Workspace</a>
              <a href="#flow">Flow</a>
              <a href="#desktop">Desktop</a>
              <a href="#architecture">Architecture</a>
              <a href="#quickstart">Quickstart</a>
            </div>
            <div className="nav-actions">
              <a className="nav-icon-btn" href={github} aria-label="Osmo on GitHub" title="GitHub">
                <GitHubMark size={16} />
              </a>
              <ThemeToggle />
              <a className="btn btn-primary btn-sm" href="#quickstart">Run locally</a>
            </div>
          </nav>
        </div>
      </header>

      <main id="main">
        <section className="hero">
          <div className="wrap">
            <h1>
              Talk it through.{' '}
              <span className="hero-muted">Osmo does the legwork.</span>
            </h1>
            <p className="hero-sub">
              Live duplex voice with local Silero VAD, durable Symphony runs, plain Markdown notes, and a calendar that starts work.
            </p>
            <div className="hero-actions">
              <a className="btn btn-primary" href="#quickstart">
                Run locally
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                  <path d="M3.5 8h9M9 4.5L12.5 8 9 11.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </a>
              <a className="btn btn-secondary" href={github}>
                <GitHubMark size={14} />
                GitHub
              </a>
            </div>
          </div>
        </section>

        <HeroDemo basePath={basePath} />

        <section className="section" id="workspace" aria-labelledby="workspace-heading">
          <WorkspaceCarousel basePath={basePath} />
        </section>

        <section className="section" id="flow" aria-labelledby="flow-heading">
          <div className="wrap">
            <div className="section-head">
              <div>
                <h2 className="section-title" id="flow-heading">From voice to finished work</h2>
                <p className="section-lead">Every spoken turn moves through one local pipeline without losing state.</p>
              </div>
            </div>
            <ol className="timeline">
              {timeline.map((step) => (
                <li className="timeline-step" key={step.stage}>
                  <div className="timeline-node" aria-hidden="true">
                    {step.icon}
                  </div>
                  <div className="timeline-body">
                    <h3>{step.stage}</h3>
                    <p>{step.line}</p>
                    <span className="timeline-meta" translate="no">{step.meta}</span>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="section" id="desktop" aria-labelledby="desktop-heading">
          <div className="wrap">
            <div className="section-head">
              <div>
                <h2 className="section-title" id="desktop-heading">Built for your desktop</h2>
                <p className="section-lead">Native Electron host, accessibility-first screen control, and local credentials.</p>
              </div>
            </div>
            <div className="hairline-grid cols-3">
              {desktopFeatures.map((item) => (
                <div className="hairline-cell" key={item.title}>
                  <div className="cell-icon">{item.icon}</div>
                  <h3>{item.title}</h3>
                  <p>{item.line}</p>
                  <a className="cell-link" href={item.href}>
                    {item.linkLabel}
                    <span aria-hidden="true">&rarr;</span>
                  </a>
                </div>
              ))}
            </div>
            <div className="provider-strip" aria-label="Supported providers">
              {providers.map((p) => (
                <div className="provider-item" key={p.name}>
                  <svg className="provider-mark" width="18" height="18" viewBox="0 0 40 40" fill="currentColor" aria-hidden="true">
                    <path d={p.path} />
                  </svg>
                  <span className="provider-name" translate="no">{p.name}</span>
                  <span className="provider-role">{p.role}</span>
                </div>
              ))}
            </div>
            <p className="provider-note">Also supports OpenRouter, AWS Bedrock, Ollama, and 25+ model providers.</p>
          </div>
        </section>

        <section className="section" id="architecture" aria-labelledby="arch-heading">
          <div className="wrap">
            <div className="section-head">
              <div>
                <h2 className="section-title" id="arch-heading">Under the hood</h2>
                <p className="section-lead">Local Python server on Symphony, native Electron host, and on-device VAD.</p>
              </div>
              <a className="section-link" href={docs.architecture}>
                Architecture docs <span aria-hidden="true">&rarr;</span>
              </a>
            </div>
            <div className="hairline-grid cols-4">
              {architecture.map((item) => (
                <div className="hairline-cell" key={item.pkg}>
                  <div className="arch-top">
                    <span className="cell-icon">{item.icon}</span>
                    <span className="arch-pkg" translate="no">{item.pkg}</span>
                  </div>
                  <h3>{item.title}</h3>
                  <p>{item.line}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="section section-last" id="quickstart" aria-labelledby="quickstart-heading">
          <div className="wrap">
            <div className="quickstart-grid">
              <div className="quickstart-copy">
                <h2 className="section-title" id="quickstart-heading">Run Osmo locally.</h2>
                <p className="section-lead">
                  Requires <code translate="no">Bun</code> and <code translate="no">uv</code> (Python 3.12). Add your xAI key in the Providers UI.
                </p>
                <div className="hero-actions">
                  <a className="btn btn-primary" href={docs.gettingStarted}>
                    Getting started
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                      <path d="M3.5 8h9M9 4.5L12.5 8 9 11.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </a>
                  <a className="btn btn-secondary" href={github}>
                    <GitHubMark size={14} />
                    GitHub
                  </a>
                </div>
              </div>
              <CopyCommand />
            </div>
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
              <a href="#workspace">Calendar</a>
            </div>
            <div>
              <h4>Desktop</h4>
              <a href="#desktop">Floating Orb</a>
              <a href="#desktop">Jev Accessibility</a>
              <a href="#desktop">Providers</a>
              <a href={docs.desktop}>Desktop Setup</a>
            </div>
            <div>
              <h4>Docs</h4>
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
