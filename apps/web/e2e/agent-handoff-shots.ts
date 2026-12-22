/**
 * A background task stopped by a site's bot check, against a scripted socket (no server, no key): the browser widget
 * names the check and that Osmo waits, the conversation asks the user to get past it (Done / Skip it), and once they
 * are through the question closes by itself and the page is the site. The frames are real Chrome frames passed as
 * files holding data: URIs (the check page, then the page behind it).
 *
 *   bun run --filter @osmo/web build && bun run --filter @osmo/web preview --port 4173 &
 *   node --experimental-strip-types apps/web/e2e/agent-handoff-shots.ts <outDir> <checkFrameFile> <throughFrameFile>
 */
import { readFileSync } from "node:fs";
import { chromium, type WebSocketRoute } from "playwright-core";

const BASE = process.env.OSMO_URL ?? "http://127.0.0.1:4173";
const [OUT, CHECK_FILE, THROUGH_FILE] = process.argv.slice(2);
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
if (!OUT || !CHECK_FILE || !THROUGH_FILE) throw new Error("usage: agent-handoff-shots.ts <outDir> <checkFrameFile> <throughFrameFile>");
const CHECK = readFileSync(CHECK_FILE, "utf8").trim();
const THROUGH = readFileSync(THROUGH_FILE, "utf8").trim();

const send = (ws: WebSocketRoute, event: Record<string, unknown>) => ws.send(JSON.stringify(event));
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const RUN = "run-cart";
const TASK = "Check what's in my Fern & Pine cart and what it comes to";
const URL = "http://shop.fernandpine.example/protected";
const REASON = "Cloudflare wants to check that a person is using the browser (HTTP 403)";
const QUESTION = {
  runId: RUN,
  requestId: "h-1",
  question: `shop.fernandpine.example: ${REASON}. Could you get past it in the browser (Take over, then hand it back)? I'll carry on once you're through.`,
  choices: ["Done", "Skip it"],
  kind: "handoff",
};

async function main() {
  const browser = await chromium.launch({ executablePath: CHROME, args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"] });
  const page = await browser.newPage({ viewport: { width: 1180, height: 900 }, deviceScaleFactor: 1 });
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket(/\/ws$/, (ws) => {
    sockets.push(ws);
  });
  const now = Date.now() / 1000;
  const listed = {
    runs: [{ runId: RUN, threadId: "t-1", task: TASK, status: "running", createdAt: now - 40, updatedAt: now - 2 }],
    approvals: [],
    phases: { [RUN]: "Needs you in the browser: get past the site's check" },
    questions: [QUESTION],
    plans: {},
  };
  await page.route(/\/api\/runs(\?.*)?$/, (route) => route.fulfill({ json: listed }));
  await page.route(/\/api\/threads$/, (route) => route.fulfill({ json: { threads: [] } }));
  await page.goto(BASE);
  await page.click("button.orb");
  await page.waitForFunction(() => document.querySelector('.orb[data-connection="connected"]') !== null);
  const ws = sockets[0];
  if (!ws) throw new Error("app never opened /ws");

  send(ws, { type: "state", state: "listening" });
  send(ws, { type: "transcript.delta", role: "user", text: "What's in my Fern and Pine cart right now?" });
  send(ws, { type: "transcript.delta", role: "assistant", text: "I'll open your cart and tell you what it comes to." });
  send(ws, { type: "agent.update", runId: RUN, task: TASK, status: "running", phase: "Opening shop.fernandpine.example" });
  const block = { kind: "challenge", by: "Cloudflare", reason: REASON, waiting: true };
  send(ws, { type: "widget.render", widget: { id: "browser-1", type: "browser", props: { status: "live", url: URL, frame: CHECK, block } } });
  send(ws, { type: "agent.question", ...QUESTION });
  send(ws, { type: "transcript.delta", role: "assistant", text: "The shop wants to check you're human before I can see your cart. Could you tick it in the browser? I'll carry on after." });
  await pause(1200);
  await page.evaluate(() => document.querySelector(".feed > div:last-of-type")?.scrollIntoView({ block: "end" }));
  await page.screenshot({ path: `${OUT}/ui-7-conversation-bot-check-handoff.png`, clip: { x: 256, y: 0, width: 924, height: 820 } });
  await page.locator(".osmo-browser").first().screenshot({ path: `${OUT}/ui-8-browser-names-the-check.png` });
  const banner = await page.locator(".osmo-browser-block").count();
  const handoff = await page.locator('.osmo-agent-question[data-kind="handoff"]').count();

  // The user got through: the question closes by itself and the widget shows the page behind the check.
  send(ws, { type: "widget.update", id: "browser-1", patch: { frame: THROUGH, block: null } });
  send(ws, { type: "agent.answered", runId: RUN, requestId: "h-1", answer: "Done: you're through" });
  send(ws, { type: "agent.update", runId: RUN, task: TASK, status: "running", phase: "Carrying on: Done: you're through" });
  await pause(900);
  await page.evaluate(() => document.querySelector(".feed > div:last-of-type")?.scrollIntoView({ block: "end" }));
  await page.screenshot({ path: `${OUT}/ui-9-through-the-check.png`, clip: { x: 256, y: 0, width: 924, height: 820 } });
  const after = await page.locator(".osmo-browser-block").count();

  console.log(JSON.stringify({ banner, handoff, after }));
  await browser.close();
  if (banner !== 1 || handoff !== 1 || after !== 0) process.exit(1);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
