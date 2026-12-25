'use client';

import { useEffect, useRef } from 'react';

const VIGNETTES = [
  { name: 'thread', title: 'Thread', line: 'Speak naturally and keep the transcript.', mobile: 'm' },
  { name: 'research', title: 'Research', line: 'Hand off long work and keep talking.', mobile: 'm' },
  { name: 'tasks', title: 'Tasks', line: 'Approve a step, or take over anytime.', mobile: 'm' },
  { name: 'notes', title: 'Notes', line: 'Plain Markdown notes that stay on disk.', mobile: null },
];

const REDUCED = '(prefers-reduced-motion: reduce)';

// Subtle 0.25x vertical parallax of the scenic backdrop as each stage crosses the viewport.
export default function SurfaceVignettes({ basePath }) {
  const root = useRef(null);

  useEffect(() => {
    const stages = [...root.current.querySelectorAll('.vignette-stage')];
    const motion = window.matchMedia(REDUCED);
    let raf = 0;

    function update() {
      raf = 0;
      const vh = window.innerHeight;
      for (const stage of stages) {
        const bg = stage.querySelector('.parallax-bg');
        if (motion.matches) {
          bg.style.transform = 'none';
          continue;
        }
        const rect = stage.getBoundingClientRect();
        // 0 when the stage enters at the bottom, 1 when it leaves at the top.
        const progress = (vh - rect.top) / (vh + rect.height);
        const range = rect.height * 0.3; // backdrop overscan on each side
        const shift = Math.max(-range, Math.min(range, (progress - 0.5) * rect.height * 0.5));
        bg.style.transform = `translate3d(0, ${shift.toFixed(1)}px, 0)`;
      }
    }
    function schedule() {
      if (!raf) raf = requestAnimationFrame(update);
    }

    update();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    motion.addEventListener('change', update);
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      motion.removeEventListener('change', update);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  const capture = (name, suffix) => `${basePath}/captures/win-${name}-${suffix}.webp`;

  return (
    <div className="vignettes" ref={root}>
      {VIGNETTES.map((v) => (
        <article className="vignette" key={v.name} aria-labelledby={`vignette-${v.name}`}>
          <div className="vignette-copy">
            <h2 className="vignette-title" id={`vignette-${v.name}`}>{v.title}</h2>
            <p className="vignette-line">{v.line}</p>
          </div>
          <div className="stage vignette-stage">
            <div className="parallax-bg" aria-hidden="true" />
            <div className="window float">
              <div className="chrome">
                <div className="dots" aria-hidden="true"><i /><i /><i /></div>
                <div className="url" translate="no">Osmo</div>
              </div>
              <div className={`screen${v.mobile ? ' has-mobile' : ''}`}>
                {['light', 'dark'].map((theme) => (
                  <picture key={theme}>
                    {v.mobile && <source media="(max-width: 700px)" srcSet={capture(v.name, `${v.mobile}-${theme}`)} />}
                    <img
                      className={theme === 'light' ? 'v-l-d' : 'v-d-d'}
                      src={capture(v.name, theme)}
                      alt={`Osmo ${v.title}`}
                      width={1440}
                      height={900}
                      loading="eager"
                    />
                  </picture>
                ))}
              </div>
            </div>
          </div>
        </article>
      ))}
    </div>
  );
}
