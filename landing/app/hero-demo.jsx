'use client';

import { useEffect, useRef, useState } from 'react';

const key = 'osmo.appearance.v1';

export default function HeroDemo({ basePath }) {
  const frame = useRef(null);
  const stage = useRef(null);
  const opened = useRef(false);
  const [theme, setTheme] = useState(null);

  function applyTheme(nextTheme) {
    document.documentElement.dataset.theme = nextTheme;
    setTheme(nextTheme);
  }

  function post(message) {
    frame.current?.contentWindow?.postMessage(message, window.location.origin);
  }

  function syncFrame() {
    post({ osmoTheme: document.documentElement.dataset.theme });
    if (!opened.current) {
      opened.current = true;
      post({ osmoOpen: 'Research: WebRTC' });
    }
  }

  useEffect(() => {
    setTheme(document.documentElement.dataset.theme);
    // The static iframe can finish loading before React hydrates.
    if (frame.current.contentWindow?.__OSMO_DEMO__) syncFrame();

    function onStorage(event) {
      if (event.key === key && (event.newValue === 'light' || event.newValue === 'dark')) {
        applyTheme(event.newValue);
      }
    }
    function resetScroll(event) {
      const element = event.currentTarget;
      element.scrollLeft = 0;
      element.scrollTop = 0;
    }
    const clipped = [stage.current, ...stage.current.querySelectorAll('.window, .screen')];
    clipped.forEach((element) => element.addEventListener('scroll', resetScroll));
    window.addEventListener('storage', onStorage);
    return () => {
      clipped.forEach((element) => element.removeEventListener('scroll', resetScroll));
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  function chooseTheme(nextTheme) {
    applyTheme(nextTheme);
    try { localStorage.setItem(key, nextTheme); } catch {}
    post({ osmoTheme: nextTheme });
  }

  return (
    <div className="wrap">
      <div className="stage hero-stage" ref={stage}>
        <div className="window" style={{ '--x': '9%', '--y': '72px', '--h': '800px' }}>
          <div className="chrome">
            <div className="dots" aria-hidden="true"><i /><i /><i /></div>
            <div className="switch" role="group" aria-label="Day or night, for this page and the app">
              <button type="button" aria-pressed={theme === 'light'} onClick={() => chooseTheme('light')}>
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><circle cx="8" cy="8" r="3" /><path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1" /></svg>Day
              </button>
              <button type="button" aria-pressed={theme === 'dark'} onClick={() => chooseTheme('dark')}>
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="M13.2 9.6A5.6 5.6 0 0 1 6.4 2.8a5.6 5.6 0 1 0 6.8 6.8Z" /></svg>Night
              </button>
            </div>
            <div className="url"><svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true"><rect x="2" y="5" width="8" height="6" rx="1.2" /><path d="M4 5V3.6a2 2 0 0 1 4 0V5" /></svg>localhost:5173</div>
          </div>
          <div className="screen">
            <iframe id="app" ref={frame} src={`${basePath}/app/index.html#chat`} title="The Osmo web client, running with a sample workspace" loading="eager" onLoad={syncFrame} />
          </div>
        </div>
      </div>
      <p className="caption">The real app, live. Click around.</p>
    </div>
  );
}
