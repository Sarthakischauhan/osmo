import './site.css';

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';

export const metadata = {
  title: 'Osmo: a voice-first workspace you run yourself',
  description:
    'Live duplex voice with local Silero VAD, durable Symphony background runs, an always-on-top desktop orb, Jev accessibility computer and browser use, 3D action overlays, local Markdown notes, and a calendar. Open source.',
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
