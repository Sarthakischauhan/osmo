'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

const SLIDES = [
  {
    name: 'thread',
    label: 'localhost:5173',
    tab: 'Thread',
    caption: 'Speak naturally and keep the transcript.',
    narrow: true,
    window: { '--ox': '256px', '--oxm': '262px' },
  },
  {
    name: 'research',
    label: 'localhost:5173',
    tab: 'Research',
    caption: 'Hand off long work and keep talking.',
    narrow: true,
    window: { '--ox': '300px', '--oxm': '262px' },
  },
  {
    name: 'tasks',
    label: 'localhost:5173/#tasks',
    tab: 'Tasks',
    caption: 'Approve a step, or take over anytime.',
    narrow: false,
    window: { '--ox': '420px', '--oxm': '460px' },
  },
  {
    name: 'notes',
    label: 'localhost:5173/#notes',
    tab: 'Notes',
    caption: 'Plain Markdown notes that stay on disk.',
    narrow: false,
    window: { '--ox': '256px', '--oxm': '256px' },
  },
  {
    name: 'calendar',
    label: 'localhost:5173/#calendar',
    tab: 'Calendar',
    caption: 'Events that can start work on their own.',
    narrow: false,
    window: { '--ox': '256px', '--oxm': '256px' },
  },
];

const REDUCED = '(prefers-reduced-motion: reduce)';

export default function WorkspaceCarousel({ basePath }) {
  const trackRef = useRef(null);
  const bgRef = useRef(null);
  const listRef = useRef(null);
  const tabRefs = useRef([]);
  const indexRef = useRef(0);
  const keyTimer = useRef(0);
  const [index, setIndex] = useState(0);
  const [pressed, setPressed] = useState(null);
  const [announce, setAnnounce] = useState('');
  const [indicator, setIndicator] = useState({ x: 0, w: 0, ready: false });

  const applyParallax = useCallback((scrollLeft) => {
    const bg = bgRef.current;
    if (!bg) return;
    if (window.matchMedia(REDUCED).matches) {
      bg.style.transform = 'none';
      return;
    }
    const shift = -Math.round(scrollLeft * 0.25);
    bg.style.transform = `translate3d(${shift}px, 0, 0)`;
  }, []);

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    let raf = 0;
    function sync() {
      raf = 0;
      const slideWidth = track.clientWidth || 1;
      const next = Math.max(0, Math.min(SLIDES.length - 1, Math.round(track.scrollLeft / slideWidth)));
      if (next !== indexRef.current) {
        indexRef.current = next;
        setIndex(next);
        setAnnounce(`${SLIDES[next].tab}: ${SLIDES[next].caption}`);
      }
      applyParallax(track.scrollLeft);
    }
    function onScroll() {
      if (!raf) raf = requestAnimationFrame(sync);
    }
    const motion = window.matchMedia(REDUCED);
    const onMotion = () => applyParallax(track.scrollLeft);
    applyParallax(track.scrollLeft);
    track.addEventListener('scroll', onScroll, { passive: true });
    motion.addEventListener('change', onMotion);
    return () => {
      track.removeEventListener('scroll', onScroll);
      motion.removeEventListener('change', onMotion);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [applyParallax]);

  // Sliding active-tab underline: measure the selected tab.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => {
      const tab = list.querySelectorAll('[role="tab"]')[index];
      if (!tab) return;
      setIndicator({ x: tab.offsetLeft, w: tab.offsetWidth, ready: true });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(list);
    document.fonts?.ready.then(measure);
    return () => ro.disconnect();
  }, [index]);

  useEffect(() => () => clearTimeout(keyTimer.current), []);

  function goTo(next) {
    const clamped = Math.max(0, Math.min(SLIDES.length - 1, next));
    const track = trackRef.current;
    if (!track || clamped === indexRef.current) return;
    const targetLeft = clamped * track.clientWidth;
    const reduced = window.matchMedia(REDUCED).matches;
    track.scrollTo({ left: targetLeft, behavior: reduced ? 'auto' : 'smooth' });
    indexRef.current = clamped;
    setIndex(clamped);
    setAnnounce(`${SLIDES[clamped].tab}: ${SLIDES[clamped].caption}`);
  }

  function flashKey(key) {
    setPressed(key);
    clearTimeout(keyTimer.current);
    keyTimer.current = setTimeout(() => setPressed(null), 140);
  }

  // APG tabs: Left/Right move and activate, Home/End jump. Wraps at the ends.
  function onTabKeyDown(event) {
    const last = SLIDES.length - 1;
    let next = null;
    if (event.key === 'ArrowRight') next = index === last ? 0 : index + 1;
    else if (event.key === 'ArrowLeft') next = index === 0 ? last : index - 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = last;
    if (next === null) return;
    event.preventDefault();
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') flashKey(event.key);
    goTo(next);
    tabRefs.current[next]?.focus();
  }

  // Arrow keys on a focused slide panel change slides (only when the panel has focus).
  function onPanelKeyDown(event) {
    if (event.target !== event.currentTarget) return;
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const next = event.key === 'ArrowRight' ? index + 1 : index - 1;
    if (next < 0 || next >= SLIDES.length) return;
    flashKey(event.key);
    goTo(next);
  }

  const active = SLIDES[index];
  const capture = (name, suffix) => `${basePath}/captures/win-${name}-${suffix}.webp`;

  return (
    <div
      className="carousel-shell"
      role="region"
      aria-roledescription="carousel"
      aria-labelledby="showcase-heading"
    >
      <div className="wrap">
        <div className="section-head">
          <h2 className="section-title" id="showcase-heading">Every surface in view</h2>
          <div className="carousel-controls">
            <div className="carousel-tabs" role="tablist" aria-label="Choose workspace screen" ref={listRef} onKeyDown={onTabKeyDown}>
              {SLIDES.map((s, i) => (
                <button
                  key={s.name}
                  ref={(el) => { tabRefs.current[i] = el; }}
                  type="button"
                  role="tab"
                  id={`showcase-tab-${i}`}
                  aria-controls={`showcase-panel-${i}`}
                  aria-selected={i === index}
                  tabIndex={i === index ? 0 : -1}
                  onClick={() => goTo(i)}
                >
                  {s.tab}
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
            <div className="carousel-arrows">
              <button
                type="button"
                className="icon-btn"
                onClick={() => { if (index > 0) goTo(index - 1); }}
                aria-disabled={index === 0}
                aria-label="Previous workspace screen"
              >
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                  <path d="M10 3.5L5.5 8L10 12.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={() => { if (index < SLIDES.length - 1) goTo(index + 1); }}
                aria-disabled={index === SLIDES.length - 1}
                aria-label="Next workspace screen"
              >
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                  <path d="M6 3.5L10.5 8L6 12.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="stage-wrap">
        <div className="carousel-stage">
          <div className="parallax-bg" ref={bgRef} aria-hidden="true" />
          <div className="carousel-track" ref={trackRef}>
            {SLIDES.map((slide, i) => (
              <div
                className={`carousel-slide${slide.narrow ? ' n' : ''}`}
                key={slide.name}
                role="tabpanel"
                id={`showcase-panel-${i}`}
                aria-labelledby={`showcase-tab-${i}`}
                tabIndex={0}
                inert={i !== index}
                onKeyDown={onPanelKeyDown}
              >
                <div className="slide-frame">
                  <div className="window float" style={{ '--w': '1440px', '--h': '620px', ...slide.window }}>
                    <div className="chrome">
                      <div className="dots" aria-hidden="true"><i /><i /><i /></div>
                      <div className="url" translate="no">{slide.label}</div>
                    </div>
                    <div className="screen">
                      {['light', 'dark'].map((theme) => (
                        <picture key={theme}>
                          {slide.narrow && <source media="(max-width: 700px)" srcSet={capture(slide.name, `n-${theme}`)} />}
                          <img
                            className={theme === 'light' ? 'v-l-d' : 'v-d-d'}
                            src={capture(slide.name, theme)}
                            alt=""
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
            ))}
          </div>
        </div>
      </div>

      <div className="wrap">
        <div className="carousel-caption">
          <p>{active.caption}</p>
          <span className="carousel-hint" aria-hidden="true">
            <kbd className="kbd" data-pressed={pressed === 'ArrowLeft'}>←</kbd>
            <kbd className="kbd" data-pressed={pressed === 'ArrowRight'}>→</kbd>
          </span>
        </div>
      </div>
      <p className="sr-only" aria-live="polite">{announce}</p>
    </div>
  );
}
