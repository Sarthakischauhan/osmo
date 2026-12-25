import HeroDemo from './hero-demo';

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';
const github = 'https://github.com/Sarthakischauhan/osmo';

const features = {
  thread: {
    wide: true, narrow: true, position: '30% 60%', label: 'localhost:5173',
    title: "Say it, and it's written down.", detail: 'Every voice turn becomes a transcript you can come back to.',
    alt: "An Osmo thread: a spoken question about voice latency and Osmo's transcribed answer",
    window: { '--oxm': '262px' },
  },
  research: {
    narrow: true, position: '70% 40%',
    title: 'Hand off the slow part.', detail: 'Research runs in the background while you keep talking.',
    alt: 'Osmo delegating a WebRTC versus WebSocket comparison to a background Symphony run, marked completed',
    window: { '--ox': '300px', '--oxm': '262px', '--h': '480px' },
  },
  tasks: {
    position: '15% 75%', title: 'Check on it in Tasks.',
    detail: 'Every run and its result in one place. Nothing risky happens without your OK.',
    alt: 'The Tasks screen with a task box and one completed background run',
    window: { '--ox': '470px', '--oxm': '510px' },
  },
  notes: {
    wide: true, position: '85% 45%', label: 'localhost:5173/#notes',
    title: 'Your notes stay plain Markdown.', detail: 'Osmo reads and writes your notes, and they stay yours.',
    alt: 'The Notes screen with the Voice tuning note open in the editor',
  },
  calendar: {
    wide: true, position: '50% 80%', label: 'localhost:5173/#calendar',
    title: 'A calendar that can start work.', detail: "Ask what's on today, or have Osmo act when an event comes up.",
    alt: 'The Calendar week view with a design review, a focus block and a 1:1',
  },
};

function FeatureCard({ name }) {
  const feature = features[name];
  const style = {
    '--x': feature.wide ? '10%' : '48px',
    '--y': feature.wide ? '72px' : '56px',
    '--w': '1440px', '--ox': '256px', '--h': '620px', ...feature.window,
  };
  const capture = (suffix) => `${basePath}/captures/win-${name}-${suffix}.webp`;
  return (
    <article className={`card${feature.narrow ? ' n' : ''}${feature.wide ? ' wide' : ''}`}>
      <p className="lead"><b>{feature.title}</b> <span>{feature.detail}</span></p>
      <div className="stage" style={{ backgroundPosition: feature.position }}>
        <div className="window" style={style}>
          <div className="chrome">
            <div className="dots" aria-hidden="true"><i /><i /><i /></div>
            {feature.label && <div className="url">{feature.label}</div>}
          </div>
          <div className="screen">
            {['light', 'dark'].map((theme) => (
              <picture key={theme}>
                {feature.narrow && <source media="(max-width: 700px)" srcSet={capture(`n-${theme}`)} />}
                <img className={theme === 'light' ? 'v-l-d' : 'v-d-d'} src={capture(theme)} alt={feature.alt} loading="lazy" />
              </picture>
            ))}
          </div>
        </div>
      </div>
    </article>
  );
}

export default function Home() {
  return (
    <>
      <header className="wrap">
        <nav aria-label="Main">
          <a className="brand" href="#top"><span className="orb" aria-hidden="true" />Osmo</a>
          <div className="navlinks">
            <a href="#features">Features</a>
            <a className="pill sm" href={github}>GitHub</a>
          </div>
        </nav>
      </header>
      <main id="top">
        <div className="wrap hero">
          <h1>Talk it through. <span>Osmo does the legwork while you keep talking.</span></h1>
          <div className="row"><a className="pill" href={`${github}/blob/main/docs/getting-started.md`}>Get Osmo &rarr;</a></div>
        </div>
        <HeroDemo basePath={basePath} />
        <div className="wrap cards" id="features">
          <FeatureCard name="thread" />
          <div className="two">
            <FeatureCard name="research" />
            <FeatureCard name="tasks" />
          </div>
          <FeatureCard name="notes" />
          <FeatureCard name="calendar" />
        </div>
        <p className="wrap guide-link"><a href={`${basePath}/voice-research/`}>Try a background research task by voice →</a></p>
      </main>
      <footer className="wrap">
        <div><a href="https://www.sarchauhan.dev/">Built by Sarthak Chauhan</a> · <a href={github}>GitHub</a></div>
      </footer>
    </>
  );
}
