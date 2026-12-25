import './site.css';

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';

export const metadata = {
  title: 'Osmo — Voice-first workspace you run yourself',
  description:
    'Talk it through with live duplex voice and local Silero VAD while Symphony runs research, browser, and desktop tasks in the background. Local Markdown notes, calendar automations, and OS keychain credentials.',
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
        <meta name="theme-color" content="#f8f8f7" media="(prefers-color-scheme: light)" />
        <meta name="theme-color" content="#08090a" media="(prefers-color-scheme: dark)" />
        <link rel="preload" as="image" href={`${basePath}/stage/stage-day.webp`} media="(prefers-color-scheme: light)" />
        <script dangerouslySetInnerHTML={{ __html: initializeTheme }} />
      </head>
      <body>
        <a className="skip-link" href="#main">Skip to content</a>
        {children}
      </body>
    </html>
  );
}
