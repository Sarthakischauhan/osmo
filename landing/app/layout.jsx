import './site.css';

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';

export const metadata = {
  title: "Osmo | Open-source voice assistant for background tasks",
  description: "Talk to Osmo while a background agent researches a question. Explore an interactive sample workspace, then run the voice assistant locally.",
  alternates: { canonical: 'https://osmo.sarchauhan.dev/' },
  openGraph: { title: "Osmo | Open-source voice assistant for background tasks", description: "Talk to Osmo while a background agent researches a question. Explore an interactive sample workspace, then run the voice assistant locally.", url: 'https://osmo.sarchauhan.dev/', siteName: 'Osmo' },
  twitter: { card: 'summary', title: "Osmo | Open-source voice assistant for background tasks", description: "Talk to Osmo while a background agent researches a question. Explore an interactive sample workspace, then run the voice assistant locally." },
  icons: { icon: `${basePath}/app/favicon.svg` },
};

// Apply the same preference as the embedded demo before the browser paints.
const initializeTheme = `(() => {
  let theme;
  try { theme = localStorage.getItem('osmo.appearance.v1'); } catch {}
  if (theme !== 'light' && theme !== 'dark') {
    theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  document.documentElement.dataset.theme = theme;
})();`;

export default function RootLayout({ children }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="preload" as="image" href={`${basePath}/stage/stage-day.webp`} media="(prefers-color-scheme: light)" />
        <script dangerouslySetInnerHTML={{ __html: initializeTheme }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
