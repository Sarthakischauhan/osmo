'use client';

import { useEffect, useRef } from 'react';

const STORAGE_KEY = 'osmo.appearance.v1';

export default function HeroDemo({ basePath }) {
  const frame = useRef(null);
  const stage = useRef(null);
  const opened = useRef(false);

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
    if (frame.current?.contentWindow?.__OSMO_DEMO__) syncFrame();

    function onTheme(event) {
      if (event.detail === 'light' || event.detail === 'dark') {
        post({ osmoTheme: event.detail });
      }
    }
    function onStorage(event) {
      if (event.key === STORAGE_KEY && (event.newValue === 'light' || event.newValue === 'dark')) {
        post({ osmoTheme: event.newValue });
      }
    }
    function resetScroll(event) {
      const element = event.currentTarget;
      element.scrollLeft = 0;
      element.scrollTop = 0;
    }

    const clipped = [stage.current, ...stage.current.querySelectorAll('.window, .screen')];
    clipped.forEach((element) => element.addEventListener('scroll', resetScroll));
    window.addEventListener('osmo:theme', onTheme);
    window.addEventListener('storage', onStorage);
    return () => {
      clipped.forEach((element) => element.removeEventListener('scroll', resetScroll));
      window.removeEventListener('osmo:theme', onTheme);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  return (
    <div className="stage-wrap">
      <div className="stage hero-stage" ref={stage}>
        <div className="window" style={{ '--x': '7%', '--y': '56px', '--h': '780px' }}>
          <div className="chrome">
            <div className="dots" aria-hidden="true"><i /><i /><i /></div>
            <div className="url" translate="no">
              <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
                <rect x="2" y="5" width="8" height="6" rx="1.2" />
                <path d="M4 5V3.6a2 2 0 0 1 4 0V5" />
              </svg>
              localhost:5173
            </div>
          </div>
          <div className="screen">
            <iframe
              id="app"
              ref={frame}
              src={`${basePath}/app/#chat`}
              title="The Osmo web client, running with a sample workspace"
              loading="eager"
              onLoad={syncFrame}
            />
          </div>
        </div>
      </div>
      <div className="wrap">
        <p className="stage-caption">Live sample workspace. Click any thread, task, note, or calendar event.</p>
      </div>
    </div>
  );
}
