'use client';

import { useEffect, useState } from 'react';

const STORAGE_KEY = 'osmo.appearance.v1';

export default function ThemeToggle() {
  const [theme, setTheme] = useState(null);

  useEffect(() => {
    setTheme(document.documentElement.dataset.theme || 'dark');

    function onExternal(event) {
      if (event.detail === 'light' || event.detail === 'dark') {
        setTheme(event.detail);
      }
    }
    function onStorage(event) {
      if (event.key === STORAGE_KEY && (event.newValue === 'light' || event.newValue === 'dark')) {
        document.documentElement.dataset.theme = event.newValue;
        setTheme(event.newValue);
      }
    }
    window.addEventListener('osmo:theme', onExternal);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('osmo:theme', onExternal);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  function toggle() {
    const current = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
    const next = current === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    setTheme(next);
    try { localStorage.setItem(STORAGE_KEY, next); } catch {}
    window.dispatchEvent(new CustomEvent('osmo:theme', { detail: next }));
  }

  const isDark = theme === 'dark';

  return (
    <button
      type="button"
      className="nav-icon-btn"
      onClick={toggle}
      aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
      title={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
    >
      <span className="theme-icons" aria-hidden="true">
        <svg className="theme-sun" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
          <circle cx="8" cy="8" r="3" />
          <path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1" strokeLinecap="round" />
        </svg>
        <svg className="theme-moon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
          <path d="M13.2 9.6A5.6 5.6 0 0 1 6.4 2.8a5.6 5.6 0 1 0 6.8 6.8Z" strokeLinejoin="round" />
        </svg>
      </span>
    </button>
  );
}
