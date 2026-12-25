'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';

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
      [['fn', 'git'], ['sp', ' '], ['kw', 'clone'], ['sp', ' '], ['str', 'https://github.com/Sarthakischauhan/osmo.git']],
      [['fn', 'cd'], ['sp', ' '], ['op', 'osmo'], ['op', ' && '], ['fn', 'make'], ['sp', ' '], ['kw', 'install']],
      [],
      [['com', '# Terminal 1: Python server']],
      [['fn', 'make'], ['sp', ' '], ['kw', 'dev-server']],
      [],
      [['com', '# Terminal 2: web client']],
      [['fn', 'make'], ['sp', ' '], ['kw', 'dev-web']],
    ],
  },
  {
    id: 'desktop',
    label: 'Desktop app',
    note: 'Adds the floating orb and native computer support',
    raw: `make install
cd apps/server
uv pip install -p .venv 'pyautogui>=0.9.54,<1'
cd ../.. && make build && bun run desktop`,
    lines: [
      [['fn', 'make'], ['sp', ' '], ['kw', 'install']],
      [['fn', 'cd'], ['sp', ' '], ['op', 'apps/server']],
      [['fn', 'uv'], ['sp', ' '], ['kw', 'pip install'], ['sp', ' '], ['num', '-p'], ['sp', ' '], ['op', '.venv'], ['sp', ' '], ['str', "'pyautogui>=0.9.54,<1'"]],
      [['fn', 'cd'], ['sp', ' '], ['op', '../..'], ['op', ' && '], ['fn', 'make'], ['sp', ' '], ['kw', 'build'], ['op', ' && '], ['fn', 'bun'], ['sp', ' '], ['kw', 'run desktop']],
    ],
  },
];

function fallbackCopy(text) {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '0';
  area.style.left = '-9999px';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  area.remove();
  return ok;
}

export default function CopyCommand() {
  const [active, setActive] = useState(0);
  const [state, setState] = useState('idle'); // idle | copied | error
  const [entering, setEntering] = useState(false);
  const [indicator, setIndicator] = useState({ x: 0, w: 0, ready: false });
  const listRef = useRef(null);
  const tabRefs = useRef([]);
  const timer = useRef(null);
  const current = TABS[active];

  useEffect(() => () => clearTimeout(timer.current), []);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => {
      const tab = list.querySelectorAll('[role="tab"]')[active];
      if (!tab) return;
      setIndicator({ x: tab.offsetLeft, w: tab.offsetWidth, ready: true });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(list);
    document.fonts?.ready.then(measure);
    return () => ro.disconnect();
  }, [active]);

  function select(next) {
    if (next === active) return;
    setActive(next);
    setState('idle');
    clearTimeout(timer.current);
    setEntering(true);
    requestAnimationFrame(() => requestAnimationFrame(() => setEntering(false)));
  }

  function onTabKeyDown(event) {
    const last = TABS.length - 1;
    let next = null;
    if (event.key === 'ArrowRight') next = active === last ? 0 : active + 1;
    else if (event.key === 'ArrowLeft') next = active === 0 ? last : active - 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = last;
    if (next === null) return;
    event.preventDefault();
    select(next);
    tabRefs.current[next]?.focus();
  }

  async function onCopy() {
    let ok = false;
    try {
      await navigator.clipboard.writeText(current.raw);
      ok = true;
    } catch {
      ok = fallbackCopy(current.raw);
    }
    setState(ok ? 'copied' : 'error');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), 1800);
  }

  return (
    <div className="code-frame">
      <div className="code-bar">
        <div className="code-tabs" role="tablist" aria-label="Install target" ref={listRef} onKeyDown={onTabKeyDown}>
          {TABS.map((tab, i) => (
            <button
              key={tab.id}
              ref={(el) => { tabRefs.current[i] = el; }}
              type="button"
              role="tab"
              id={`install-tab-${tab.id}`}
              aria-controls={`install-panel-${tab.id}`}
              aria-selected={active === i}
              tabIndex={active === i ? 0 : -1}
              onClick={() => select(i)}
            >
              {tab.label}
            </button>
          ))}
          <span
            className="tab-indicator"
            aria-hidden="true"
            style={{
              transform: `translateX(${indicator.x}px) scaleX(${indicator.w})`,
              opacity: indicator.ready ? 1 : 0,
            }}
          />
        </div>
        <button
          type="button"
          className="copy-btn"
          onClick={onCopy}
          data-state={state}
          aria-label={`Copy ${current.label} commands`}
        >
          <span className="copy-icon" aria-hidden="true">
            <svg className="i-copy" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
              <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
              <path d="M10.5 5.5V3.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" />
            </svg>
            <svg className="i-check" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
              <path d="M3 8.5L6.5 12L13 4.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          <span className="copy-label" aria-hidden="true">
            {state === 'copied' ? 'Copied' : state === 'error' ? 'Failed' : 'Copy'}
          </span>
        </button>
      </div>
      <div
        className="code-panel"
        role="tabpanel"
        id={`install-panel-${current.id}`}
        aria-labelledby={`install-tab-${current.id}`}
        tabIndex={0}
      >
        <div className="code-panel-body" data-enter={entering}>
          <pre><code translate="no">{current.lines.map((tokens, i) => (
            <span className="code-line" key={i}>
              {tokens.length === 0 ? '\n' : (
                <>
                  {tokens.map(([kind, text], j) => (
                    kind === 'sp' ? text : <span key={j} className={`syn-${kind}`}>{text}</span>
                  ))}
                  {'\n'}
                </>
              )}
            </span>
          ))}</code></pre>
          <div className="code-foot">
            <span translate="no">{current.note}</span>
          </div>
        </div>
      </div>
      <span className="sr-only" role="status" aria-live="polite">
        {state === 'copied' ? 'Copied to clipboard' : state === 'error' ? 'Copy failed' : ''}
      </span>
    </div>
  );
}
