import './site.css';

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';

export const metadata = {
  title: 'Osmo — Voice-first workspace you run yourself',
  description:
    'Live duplex voice with local Silero VAD, durable Symphony runs, plain Markdown notes, and a calendar that starts work. Open source and self-hosted.',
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
        <meta name="theme-color" content="#f7f7f4" media="(prefers-color-scheme: light)" />
        <meta name="theme-color" content="#09090b" media="(prefers-color-scheme: dark)" />
        <link rel="preload" as="image" href={`${basePath}/stage/stage-day.webp`} media="(prefers-color-scheme: light)" />
        <link rel="preload" as="image" href={`${basePath}/stage/stage-night.webp`} media="(prefers-color-scheme: dark)" />
        <script dangerouslySetInnerHTML={{ __html: initializeTheme }} />
      </head>
      <body>
        <a className="skip-link" href="#main">Skip to content</a>
        {children}
      </body>
    </html>
  );
}
