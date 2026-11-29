export default {
  output: 'export',
  trailingSlash: true,
  // Leave unset for Vercel or any other host serving the site at its root.
  basePath: process.env.NEXT_PUBLIC_BASE_PATH || '',
};
