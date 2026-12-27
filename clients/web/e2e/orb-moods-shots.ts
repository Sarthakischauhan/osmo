/**
 * The floating orb window (`/#orb`) in each mood, against a mocked desktop bridge and event stream (no server, no Electron).
 *
 *   bun run --filter @osmo/web build
 *   CHROME_PATH=/path/to/chrome node --experimental-strip-types clients/web/e2e/orb-moods-shots.ts [outDir]
 *
 * Writes `<outDir>/<theme>-<mood>.png` (one-shot moods as a few frames) and JPEG copies in `<outDir>/previews`.
 */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium, type Page } from "playwright-core";
import { preview } from "vite";

const OUT = process.argv[2] ?? "/tmp/osmo-orb-moods";
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
const PORT = 4176;

const RUN = { type: "agent.update", runId: "r1", task: "Find a dinner spot for Friday" };
const THREAD = { id: "t1", title: "Dinner", createdAt: 1, updatedAt: 1 };

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function scene(page: Page, theme: string, name: string, frames: number[] = [900]) {
  let last = 0;
  for (const [i, at] of frames.entries()) {
    await pause(Math.max(0, at - last));
    last = at;
    const file = frames.length === 1 ? `${theme}-${name}` : `${theme}-${name}-${i + 1}`;
    const box = await page.locator(".osmo-floating").boundingBox();
    assert(box, "no floating orb");
    const clip = { x: 0, y: 0, width: 380, height: Math.max(150, Math.ceil(box.height) + 16) };
    writeFileSync(`${OUT}/${file}.png`, await page.screenshot({ clip }));
    writeFileSync(`${OUT}/previews/${file}.jpg`, await page.screenshot({ clip, type: "jpeg", quality: 80 }));
  }
}

async function mood(page: Page, expected: string) {
  await page.waitForFunction((want) => document.querySelector(".osmo-floating-orb .orb-canvas")?.getAttribute("data-mood") === want, expected, { timeout: 8000 });
}

async function main() {
  mkdirSync(`${OUT}/previews`, { recursive: true });
  const server = await preview({ root: new URL("../", import.meta.url).pathname, preview: { host: "127.0.0.1", port: PORT, strictPort: true } });
  const browser = await chromium.launch({
    executablePath: CHROME,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"],
  });
  const errors: string[] = [];
  try {
    for (const theme of ["dark", "light"]) {
      const page = await browser.newPage({ viewport: { width: 380, height: 420 }, deviceScaleFactor: 2 });
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("**/api/runs?*", (route) => route.fulfill({ json: { cursor: 0, runs: [], phases: {}, inputs: [], plans: {} } }));
      await page.route("**/api/threads/t1", (route) => route.fulfill({ json: { thread: THREAD, cursor: 0, events: [], live: [], messages: [], runs: [] } }));
      await page.addInitScript((appearance) => {
        localStorage.setItem("osmo.appearance.v1", appearance);
        const realNow = Date.now.bind(Date);
        const w = window as unknown as Record<string, unknown>;
        w.__skew = 0;
        Date.now = () => realNow() + (w.__skew as number);
        const statusListeners = new Set<(snapshot: unknown) => void>();
        const eventListeners = new Set<(event: unknown) => void>();
        const streams = new Set<{ onmessage: ((message: { data: string }) => void) | null }>();
        w.EventSource = class {
          readyState = 1;
          onopen: (() => void) | null = null;
          onmessage: ((message: { data: string }) => void) | null = null;
          onerror: (() => void) | null = null;
          constructor() {
            streams.add(this);
            setTimeout(() => this.onopen?.(), 0);
          }
          close() {
            streams.delete(this);
          }
        };
        let snapshot: Record<string, unknown> = { connection: "disconnected", state: "idle", detail: undefined, error: undefined, startedAt: undefined, thread: undefined, selection: undefined, models: [] };
        const placement = { side: "below", orbLeft: 0 };
        w.__orb = {
          status(next: Record<string, unknown>) {
            snapshot = { ...snapshot, ...next };
            for (const listener of statusListeners) listener(snapshot);
          },
          event(event: unknown) {
            for (const listener of eventListeners) listener(event);
          },
          stream(event: unknown, at: number) {
            for (const stream of streams) stream.onmessage?.({ data: JSON.stringify({ threadId: "t1", at, event }) });
          },
        };
        w.osmoDesktop = {
          status: async () => ({ enabled: false, platform: "darwin", stopShortcut: "CommandOrControl+Shift+Escape" }),
          setEnabled: async () => ({ enabled: false, platform: "darwin", stopShortcut: "CommandOrControl+Shift+Escape" }),
          onStatus: () => () => {},
          session: {
            snapshot: async () => snapshot,
            start: async () => snapshot,
            end: async () => snapshot,
            interrupt: async () => {},
            send: async () => {},
            openThread: async () => {},
            onEvent: (callback: (event: unknown) => void) => {
              eventListeners.add(callback);
              return () => eventListeners.delete(callback);
            },
            onStatus: (callback: (snapshot: unknown) => void) => {
              statusListeners.add(callback);
              return () => statusListeners.delete(callback);
            },
          },
          orb: { showFull: async () => {}, setBox: async () => placement, move: async () => placement },
        };
      }, theme);
      await page.goto(`http://127.0.0.1:${PORT}/#orb`);
      await page.addStyleTag({
        content: `html.osmo-orb-window, html.osmo-orb-window body { background: ${theme === "dark" ? "#16161c" : "#e9e9ee"} !important; }
          :root { --font-sans: "Inter", "Noto Sans", "Liberation Sans", Arial, sans-serif !important; }`,
      });
      await page.locator(".osmo-floating-orb").waitFor();
      const status = (next: Record<string, unknown>) => page.evaluate((value) => (window as unknown as { __orb: { status(v: unknown): void } }).__orb.status(value), next);
      const session = (next: Record<string, unknown>) => page.evaluate((value) => (window as unknown as { __orb: { event(v: unknown): void } }).__orb.event(value), next);
      const event = (next: Record<string, unknown>, ago = 0) =>
        page.evaluate(([value, at]) => (window as unknown as { __orb: { stream(v: unknown, at: number): void } }).__orb.stream(value, at), [next, Date.now() / 1000 - ago] as const);
      const bar = (variant: string, shape: string) =>
        page.waitForFunction(([v, s]) => { const box = document.querySelector(".osmo-floating-box[data-placed]"); return box?.getAttribute("data-variant") === v && box.getAttribute("data-shape") === s; }, [variant, shape], { timeout: 8000 });

      await mood(page, "idle");
      await scene(page, theme, "01-idle");
      await status({ connection: "connecting" });
      await mood(page, "connecting");
      await scene(page, theme, "02-connecting");
      await status({ connection: "connected", state: "listening" });
      await mood(page, "listening");
      await scene(page, theme, "03-listening");
      await status({ state: "thinking" });
      await mood(page, "thinking");
      await scene(page, theme, "04-thinking");
      await status({ state: "speaking" });
      await mood(page, "speaking");
      await scene(page, theme, "05-speaking", [400, 650, 900]);

      await session({ type: "thread", thread: THREAD });
      await event({ type: "transcript.delta", role: "user", text: "Find me a dinner spot for Friday", itemId: "u1", final: true });
      await status({ state: "working" });
      await event({ type: "state", state: "working", detail: "Searching the web for dinner spots" });
      await bar("status", "pill");
      await scene(page, theme, "11-bar-tool-status", [400]);
      await event({ type: "state", state: "speaking" });
      await status({ state: "speaking" });
      await event({ type: "transcript.delta", role: "assistant", text: "Nona's has a table at 7:30." });
      await bar("answer", "pill");
      await scene(page, theme, "12-bar-answer-one-line", [400]);
      await event({ type: "transcript.delta", role: "assistant", text: " It's quiet enough to talk, has no stairs, and is ten minutes from you. Should I book it?" });
      await bar("answer", "block");
      await scene(page, theme, "13-bar-answer-wrapped", [400]);
      await event({ type: "state", state: "listening" });
      await status({ connection: "disconnected", state: "idle" });
      await page.locator(".osmo-floating-box").waitFor({ state: "detached", timeout: 12000 });

      await event({ ...RUN, status: "running" }, 40);
      await mood(page, "working");
      await scene(page, theme, "06-working", [500, 1300]);

      const ask = { type: "input.requested", requestId: "a1", runId: "r1", kind: "approval", prompt: "Book the 7:30 table at Nona's", choices: [], tool: "browser_click", arguments: "{}" };
      await event({ ...RUN, status: "waiting" });
      await event(ask);
      await mood(page, "attention");
      await bar("approval", "block");
      await scene(page, theme, "07-attention", [300, 900]);

      await event({ type: "input.resolved", requestId: "a1", runId: "r1", kind: "approval", outcome: "approved" });
      const question = { ...ask, requestId: "q1", kind: "question", prompt: "Nona's or Harbor Room?", choices: ["Nona's", "Harbor Room"] };
      await event(question);
      await bar("approval", "block");
      await scene(page, theme, "14-question", [400]);
      await event({ type: "input.resolved", requestId: "q1", runId: "r1", kind: "question", outcome: "answered", answer: "Nona's" });
      await event({ ...ask, requestId: "s1", kind: "secret", prompt: "the code Nona's texted you.", destination: "nonas.example" });
      await bar("approval", "block");
      await scene(page, theme, "15-secret", [400]);
      await event({ type: "input.resolved", requestId: "s1", runId: "r1", kind: "secret", outcome: "provided" });

      await event({ ...RUN, status: "completed" });
      await mood(page, "happy");
      await scene(page, theme, "08-happy", [60, 220, 420, 1400]);

      await page.waitForFunction(() => document.querySelector(".osmo-floating-orb .orb-canvas")?.getAttribute("data-mood") !== "happy", undefined, { timeout: 8000 });
      await status({ error: "The connection to Osmo closed" });
      await mood(page, "error");
      await scene(page, theme, "09-error", [30, 120, 1200]);
      await status({ error: undefined });

      await page.evaluate(() => ((window as unknown as { __skew: number }).__skew = 11 * 60_000));
      await mood(page, "sleepy");
      await scene(page, theme, "10-sleepy", [1500]);
      await page.close();
    }
    assert.deepEqual(errors, []);
    console.log(`Orb moods written to ${OUT}`);
  } finally {
    await browser.close();
    await new Promise<void>((resolve) => server.httpServer.close(() => resolve()));
  }
}

await main();
