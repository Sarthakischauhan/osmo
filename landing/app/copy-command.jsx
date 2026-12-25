'use client';

import { useState } from 'react';

const TABS = [
  {
    id: 'web',
    label: 'Web workspace',
    note: 'Server on 127.0.0.1:8787 · Client on http://localhost:5173',
    raw: `git clone https://github.com/Sarthakischauhan/osmo.git
cd osmo && make install

# Terminal 1: Python server
make dev-server

# Terminal 2: web client
make dev-web`,
    lines: [
      [['cmd', 'git'], ['sp', ' '], ['arg', 'clone'], ['sp', ' '], ['str', 'https://github.com/Sarthakischauhan/osmo.git']],
      [['cmd', 'cd'], ['sp', ' '], ['path', 'osmo'], ['op', ' && '], ['cmd', 'make'], ['sp', ' '], ['arg', 'install']],
      [],
      [['cmt', '# Terminal 1: Python server']],
      [['cmd', 'make'], ['sp', ' '], ['arg', 'dev-server']],
      [],
      [['cmt', '# Terminal 2: web client']],
      [['cmd', 'make'], ['sp', ' '], ['arg', 'dev-web']],
    ],
  },
  {
    id: 'desktop',
    label: 'Desktop app',
    note: 'Floating orb (⌘⇧O) + opt-in native computer support',
    raw: `make install
cd apps/server
uv pip install -p .venv 'pyautogui>=0.9.54,<1'
cd ../.. && make build && bun run desktop`,
    lines: [
      [['cmd', 'make'], ['sp', ' '], ['arg', 'install']],
      [['cmd', 'cd'], ['sp', ' '], ['path', 'apps/server']],
      [['cmd', 'uv'], ['sp', ' '], ['arg', 'pip install'], ['sp', ' '], ['flag', '-p'], ['sp', ' '], ['path', '.venv'], ['sp', ' '], ['str', "'pyautogui>=0.9.54,<1'"]],
      [['cmd', 'cd'], ['sp', ' '], ['path', '../..'], ['op', ' && '], ['cmd', 'make'], ['sp', ' '], ['arg', 'build'], ['op', ' && '], ['cmd', 'bun'], ['sp', ' '], ['arg', 'run desktop']],
    ],
  },
];

export default function CopyCommand() {
  const [active, setActive] = useState('web');
  const [copied, setCopied] = useState(false);
  const current = TABS.find((t) => t.id === active) || TABS[0];

  async function onCopy() {
    try {
      await navigator.clipboard.writeText(current.raw);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {}
  }

  return (
    <div className="quickstart-box">
      <div className="quickstart-bar">
        <div className="quickstart-tabs" role="tablist" aria-label="Install target">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active === tab.id}
              onClick={() => { setActive(tab.id); setCopied(false); }}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="copy-btn"
          onClick={onCopy}
          aria-label={`Copy ${current.label} commands`}
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            {copied ? (
              <path d="M3 8.5L6.5 12L13 4.5" strokeLinecap="round" strokeLinejoin="round" />
            ) : (
              <>
                <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
                <path d="M10.5 5.5V3.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" />
              </>
            )}
          </svg>
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre><code translate="no">{current.lines.map((tokens, i) => (
        <span className="code-line" key={i}>
          {tokens.length === 0 ? '\n' : (
            <>
              {tokens.map(([kind, text], j) => (
                kind === 'sp' ? text : <span key={j} className={`tok-${kind}`}>{text}</span>
              ))}
              {'\n'}
            </>
          )}
        </span>
      ))}</code></pre>
      <p className="quickstart-note">
        {current.note}
        <span className="sr-only" aria-live="polite">{copied ? 'Commands copied to clipboard.' : ''}</span>
      </p>
    </div>
  );
}
