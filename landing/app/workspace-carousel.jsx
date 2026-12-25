'use client';

import { useEffect, useRef, useState } from 'react';

const SLIDES = [
  {
    name: 'thread',
    label: 'localhost:5173',
    tab: 'Thread',
    title: 'Speak naturally, keep the transcript',
    detail: 'Local Silero VAD v5 handles 150 ms barge-in and automatic playback ducking on-device.',
    alt: "An Osmo thread showing a spoken question about voice latency and Osmo's transcribed answer",
    narrow: true,
    window: { '--ox': '256px', '--oxm': '262px' },
  },
  {
    name: 'research',
    label: 'localhost:5173',
    tab: 'Research',
    title: 'Delegate the slow part',
    detail: 'Durable Symphony runs plan, browse, and open PRs in the background while you keep talking.',
    alt: 'Osmo delegating a WebRTC versus WebSocket comparison to a background Symphony run',
    narrow: true,
    window: { '--ox': '300px', '--oxm': '262px' },
  },
  {
    name: 'tasks',
    label: 'localhost:5173/#tasks',
    tab: 'Tasks',
    title: 'Approvals and takeover in Tasks',
    detail: 'Confirm risky writes, grab the mouse anytime, and resume interrupted runs without losing state.',
    alt: 'The Tasks screen with a task composer and a completed background run',
    narrow: false,
    window: { '--ox': '420px', '--oxm': '460px' },
  },
  {
    name: 'notes',
    label: 'localhost:5173/#notes',
    tab: 'Notes',
    title: 'Plain Markdown that links everything',
    detail: 'Local vaults with YAML tags and clickable [[chat]], [[event]], and [[automation]] chips.',
    alt: 'The Notes screen with the Voice tuning Markdown note open in the editor',
    narrow: false,
    window: { '--ox': '256px', '--oxm': '256px' },
  },
  {
    name: 'calendar',
    label: 'localhost:5173/#calendar',
    tab: 'Calendar',
    title: 'A calendar that starts work',
    detail: 'Attach automations to events that launch scheduled Symphony runs directly from disk.',
    alt: 'The Calendar week view with a design review, focus block, and 1:1',
    narrow: false,
    window: { '--ox': '256px', '--oxm': '256px' },
  },
];

export default function WorkspaceCarousel({ basePath }) {
  const trackRef = useRef(null);
  const bgRef = useRef(null);
  const [index, setIndex] = useState(0);

  function applyParallax(scrollLeft) {
    const bg = bgRef.current;
    if (!bg) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      bg.style.transform = 'none';
      return;
    }
    const shift = -Math.round(scrollLeft * 0.25);
    bg.style.transform = `translate3d(${shift}px, 0, 0)`;
  }

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;

    let raf = 0;
    function sync() {
      raf = 0;
      const slideWidth = track.clientWidth || 1;
      const nextIndex = Math.max(0, Math.min(SLIDES.length - 1, Math.round(track.scrollLeft / slideWidth)));
      setIndex(nextIndex);
      applyParallax(track.scrollLeft);
    }

    function onScroll() {
      if (!raf) raf = requestAnimationFrame(sync);
    }

    applyParallax(track.scrollLeft);
    track.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      track.removeEventListener('scroll', onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  function goTo(next) {
    const clamped = Math.max(0, Math.min(SLIDES.length - 1, next));
    const track = trackRef.current;
    if (!track) return;
    const targetLeft = clamped * track.clientWidth;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    track.scrollTo({ left: targetLeft, behavior: reduced ? 'auto' : 'smooth' });
    setIndex(clamped);
    applyParallax(targetLeft);
  }

  function onKeyDown(event) {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      goTo(index + 1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      goTo(index - 1);
    }
  }

  const active = SLIDES[index];
  const capture = (name, suffix) => `${basePath}/captures/win-${name}-${suffix}.webp`;

  return (
    <div className="carousel-shell" onKeyDown={onKeyDown}>
      <div className="wrap">
        <div className="section-head">
          <div>
            <h2 className="section-title" id="workspace-heading">One workspace, five surfaces</h2>
            <p className="section-lead">Voice transcripts, background runs, approvals, Markdown notes, and scheduled automations.</p>
          </div>
          <div className="carousel-controls">
            <div className="carousel-tabs" role="tablist" aria-label="Workspace screens">
              {SLIDES.map((s, i) => (
                <button
                  key={s.name}
                  type="button"
                  role="tab"
                  aria-selected={i === index}
                  onClick={() => goTo(i)}
                >
                  {s.tab}
                </button>
              ))}
            </div>
            <div className="carousel-arrows">
              <button
                type="button"
                className="icon-btn"
                onClick={() => goTo(index - 1)}
                disabled={index === 0}
                aria-label="Previous workspace screen"
              >
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                  <path d="M10 3.5L5.5 8L10 12.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={() => goTo(index + 1)}
                disabled={index === SLIDES.length - 1}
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
          <div className="carousel-track" ref={trackRef} tabIndex={0} role="region" aria-label="Workspace screenshots">
            {SLIDES.map((slide) => (
              <article className={`carousel-slide${slide.narrow ? ' n' : ''}`} key={slide.name}>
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
                            alt={slide.alt}
                            width={1440}
                            height={900}
                            loading="lazy"
                          />
                        </picture>
                      ))}
                    </div>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </div>
      </div>

      <div className="wrap">
        <div className="carousel-caption" aria-live="polite">
          <p>
            <strong>{active.title}.</strong>{' '}
            <span>{active.detail}</span>
          </p>
          <span className="carousel-route" translate="no">{active.label}</span>
        </div>
      </div>
    </div>
  );
}
