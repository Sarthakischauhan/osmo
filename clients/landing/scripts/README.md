# Rebuilding the landing demo assets

1. Run Osmo (`make dev-server`, `make dev-web`) with a throwaway `OSMO_DATABASE_FILE`.
2. `PYTHONPATH=server/src server/.venv/bin/python clients/landing/scripts/seed.py`: sample threads, notes and calendar.
3. `python3 clients/landing/scripts/capture.py <dir>`: window captures in both themes (Playwright); add `--mobile` for the 400 px captures.
4. `python3 clients/landing/scripts/record.py fixtures.json`: records the API responses the live demo replays.
5. From `clients/web`, run `bunx vite build --base ./ --outDir ../landing/public/app`, then load `demo-fixtures.js` and `demo-shim.js` first in `clients/landing/public/app/index.html`.
6. `python3 clients/landing/scripts/backdrop.py <dir>`: repaints the day and night backdrops.
