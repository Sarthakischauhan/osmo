'use client';

import { useState } from 'react';

const TABS = [
  {
    id: 'web',
    label: 'Web workspace',
    note: 'Starts the Python server on 127.0.0.1:8787 and Vite client on http://localhost:5173.',
    code: `git clone https://github.com/Sarthakischauhan/osmo.git
cd osmo
make install

# Terminal 1: Python server
make dev-server

# Terminal 2: web client
make dev-web`,
  },
  {
    id: 'desktop',
    label: 'Desktop app',
    note: 'Adds the always-on-top floating orb and opt-in native computer support.',
    code: `make install
cd apps/server
uv pip install -p .venv 'pyautogui>=0.9.54,<1'
cd ../..

make build
bun run desktop`,
  },
];

export default function CopyCommand() {
  const [active, setActive] = useState('web');
  const [copied, setCopied] = useState(false);
  const current = TABS.find((t) => t.id === active) || TABS[0];

  async function onCopy() {
    try {
      await navigator.clipboard.writeText(current.code);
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
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre><code translate="no">{current.code}</code></pre>
      <p className="quickstart-note">
        {current.note}
        <span className="sr-only" aria-live="polite">{copied ? 'Commands copied to clipboard.' : ''}</span>
      </p>
    </div>
  );
}
