'use client';

import { useEffect, useRef, useState } from 'react';

const SLIDES = [
  {
    name: 'thread',
    label: 'localhost:5173',
    bgPos: '25% 58%',
    title: 'Speak naturally, keep the transcript',
    detail: 'Local Silero VAD v5 handles 150\u00a0ms barge-in and music ducking on-device.',
    alt: "An Osmo thread showing a spoken question about voice latency and Osmo's transcribed answer",
    narrow: true,
    window: { '--ox': '256px', '--oxm': '262px' },
  },
  {
    name: 'research',
    label: 'localhost:5173',
    bgPos: '68% 42%',
    title: 'Delegate the slow part',
    detail: 'Durable Symphony runs plan, browse, and open PRs while you keep talking.',
    alt: 'Osmo delegating a WebRTC versus WebSocket comparison to a background Symphony run',
    narrow: true,
    window: { '--ox': '300px', '--oxm': '262px' },
  },
  {
    name: 'tasks',
    label: 'localhost:5173/#tasks',
    bgPos: '18% 74%',
    title: 'Approvals and takeover in Tasks',
    detail: 'Approve risky steps, take over bot checks, and never lose interrupted runs.',
    alt: 'The Tasks screen with a task composer and a completed background run',
    narrow: false,
    window: { '--ox': '420px', '--oxm': '460px' },
  },
  {
    name: 'notes',
    label: 'localhost:5173/#notes',
    bgPos: '82% 46%',
    title: 'Plain Markdown that links everything',
    detail: 'Local vaults with YAML tags and clickable [[chat]], [[event]], and [[automation]] chips.',
    alt: 'The Notes screen with the Voice tuning Markdown note open in the editor',
    narrow: false,
    window: { '--ox': '256px', '--oxm': '256px' },
  },
  {
    name: 'calendar',
    label: 'localhost:5173/#calendar',
    bgPos: '50% 78%',
    title: 'A calendar that starts work',
    detail: 'Attach automations to events that launch Symphony runs on schedule.',
    alt: 'The Calendar week view with a design review, focus block, and 1:1',
    narrow: false,
    window: { '--ox': '256px', '--oxm': '256px' },
  },
];

export default function WorkspaceCarousel({ basePath }) {
  const trackRef = useRef(null);
  const bgRef = useRef(null);
  const [index, setIndex] = useState(0);

  useEffect(() => {
    const track = trackRef.current;
    const bg = bgRef.current;
    if (!track || !bg) return;

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let raf = 0;

    function sync() {
      raf = 0;
      const slideWidth = track.clientWidth || 1;
      const nextIndex = Math.max(0, Math.min(SLIDES.length - 1, Math.round(track.scrollLeft / slideWidth)));
      setIndex(nextIndex);
      if (!reduced.matches) {
        const shift = -Math.round(track.scrollLeft * 0.25);
        bg.style.transform = `translate3d(${shift}px, 0, 0)`;
      } else {
        bg.style.transform = 'none';
      }
    }

    function onScroll() {
      if (!raf) raf = requestAnimationFrame(sync);
    }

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
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    track.scrollTo({ left: clamped * track.clientWidth, behavior: reduced ? 'auto' : 'smooth' });
    setIndex(clamped);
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
      <div className="carousel-head">
        <div>
          <h2 className="section-title" id="workspace-heading">One workspace, five surfaces</h2>
          <p className="section-lead">Voice transcripts, background runs, approvals, Markdown notes, and calendar automations.</p>
        </div>
        <div className="carousel-controls">
          <div className="carousel-pills" role="tablist" aria-label="Workspace screens">
            {SLIDES.map((s, i) => (
              <button
                key={s.name}
                type="button"
                role="tab"
                aria-selected={i === index}
                onClick={() => goTo(i)}
              >
                {s.name[0].toUpperCase() + s.name.slice(1)}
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
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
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
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                <path d="M6 3.5L10.5 8L6 12.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
        </div>
      </div>

      <div className="carousel-stage">
        <div className="parallax-bg" ref={bgRef} style={{ backgroundPosition: active.bgPos }} aria-hidden="true" />
        <div className="carousel-track" ref={trackRef} tabIndex={0} role="region" aria-label="Workspace screenshots">
          {SLIDES.map((slide) => (
            <article className={`carousel-slide${slide.narrow ? ' n' : ''}`} key={slide.name}>
              <div className="slide-caption">
                <h3>{slide.title}</h3>
                <p>{slide.detail}</p>
              </div>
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
  );
}
