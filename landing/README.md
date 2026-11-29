# Osmo landing site

This is a standalone Next.js site. Its production build exports static files, including the embedded sample workspace in `public/app/`. It does not run the Osmo server or desktop app.

From `landing/` (Node.js 20.9+):

```sh
npm ci
npm run dev
npm run build
```

Open `http://localhost:3000` for development. To preview the production export, run `python3 -m http.server 4173 --bind 127.0.0.1 --directory out` and open `http://localhost:4173`.

- **Vercel:** Set the project root to `landing` and use the Next.js preset and default build settings. Use `main` for production. No environment variables are needed.
- **Other static hosts:** Publish the contents of `landing/out/`. For a subpath such as GitHub Pages at `/osmo/`, build with `NEXT_PUBLIC_BASE_PATH=/osmo npm run build`. Publish the output at `/osmo/` with a static deployment workflow, not from the repo root.

See [the demo asset notes](scripts/README.md) to refresh the sample workspace and screenshots.
