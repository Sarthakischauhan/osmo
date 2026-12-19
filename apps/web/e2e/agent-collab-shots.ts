/**
 * A background task working with the user, against a scripted socket and REST list (no server, no key): its plan,
 * its question with choices, the note box, and its browser with two tabs and a confirm dialog holding the page,
 * in the conversation and on the Tasks screen. The browser frame is a real Chrome frame passed as the third argument
 * (a data: URI in a file), so the widget shows an actual page.
 *
 *   bun run --filter @osmo/web build && bun run --filter @osmo/web preview --port 4173 &
 *   node --experimental-strip-types apps/web/e2e/agent-collab-shots.ts <outDir> [frameDataUriFile]
 */
import { readFileSync } from "node:fs";
import { chromium, type WebSocketRoute } from "playwright-core";

const BASE = process.env.OSMO_URL ?? "http://127.0.0.1:4173";
const OUT = process.argv[2] ?? "/workspace/osmo-shots-agent-collab";
const FRAME = process.argv[3] ? readFileSync(process.argv[3], "utf8").trim() : undefined;
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";

const send = (ws: WebSocketRoute, event: Record<string, unknown>) => ws.send(JSON.stringify(event));
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const RUN = "run-dinner";
const TASK = "Find a table for two near Hayes Valley on Friday around 7, and book it";
const PLAN = [
  { text: "Search tables for two on Friday", status: "done" },
  { text: "Compare the three closest", status: "done" },
  { text: "Ask you which place to book", status: "active" },
  { text: "Book the table", status: "pending" },
];
const QUESTION = { runId: RUN, requestId: "q-1", question: "Two places have a 7pm table. Which one should I book?", choices: ["Nopa, $$$", "Rich Table, $$$$", "Neither"] };

async function main() {
  const browser = await chromium.launch({ executablePath: CHROME, args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"] });
  const page = await browser.newPage({ viewport: { width: 1180, height: 900 }, deviceScaleFactor: 1 });
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket(/\/ws$/, (ws) => {
    sockets.push(ws);
  });
  const now = Date.now() / 1000;
  const listed = {
    runs: [
      { runId: RUN, threadId: "t-1", task: TASK, status: "running", createdAt: now - 95, updatedAt: now - 2 },
      { runId: "run-flights", threadId: "t-2", task: "Watch SFO to JFK fares for Dec 26 and tell me if one drops under $300", status: "running", createdAt: now - 400, updatedAt: now - 30 },
      { runId: "run-old", threadId: "t-3", task: "Summarize this week's notes into a short status update", status: "completed", result: "Done: 5 bullet points in Weekly status.md.", createdAt: now - 7200, updatedAt: now - 7000 },
    ],
    approvals: [],
    phases: { [RUN]: "Asking you: which place to book", "run-flights": "Reading the fare calendar · google.com/travel" },
    questions: [QUESTION],
    plans: { [RUN]: PLAN, "run-flights": [{ text: "Open the fare calendar", status: "done" }, { text: "Check the 26th every hour", status: "active" }] },
  };
  await page.route(/\/api\/runs(\?.*)?$/, (route) => route.fulfill({ json: listed }));
  await page.route(/\/api\/threads$/, (route) => route.fulfill({ json: { threads: [] } }));
  await page.goto(BASE);
  await page.click("button.orb");
  await page.waitForFunction(() => document.querySelector('.orb[data-connection="connected"]') !== null);
  const ws = sockets[0];
  if (!ws) throw new Error("app never opened /ws");

  send(ws, { type: "state", state: "listening" });
  send(ws, { type: "transcript.delta", role: "user", text: "Book us dinner Friday around 7, somewhere close to Hayes Valley." });
  send(ws, { type: "transcript.delta", role: "assistant", text: "On it. I'll find a table and check with you before booking." });
  send(ws, { type: "agent.update", runId: RUN, task: TASK, status: "running", phase: "Searching the web" });
  if (FRAME) {
    send(ws, {
      type: "widget.render",
      widget: {
        id: "browser-1",
        type: "browser",
        props: {
          status: "live",
          url: "http://shop.fernandpine.example/",
          frame: FRAME,
          tabs: [
            { id: 1, title: "Fern & Pine · Cart", url: "http://shop.fernandpine.example/", active: true },
            { id: 2, title: "Help & returns · Fern & Pine", url: "http://shop.fernandpine.example/help.html", active: false },
          ],
          dialog: { kind: "confirm", message: "Remove the Boston fern from your cart?" },
          agent: { seq: 3, kind: "hover", x: 0.79, y: 0.26, label: "Remove" },
        },
      },
    });
  }
  send(ws, { type: "agent.plan", runId: RUN, steps: PLAN });
  send(ws, { type: "agent.question", ...QUESTION });
  await pause(1200);
  await page.evaluate(() => document.querySelector(".feed > div:last-of-type")?.scrollIntoView({ block: "end" }));
  await page.screenshot({ path: `${OUT}/ui-1-conversation-plan-question.png`, clip: { x: 256, y: 0, width: 924, height: 760 } });
  await page.locator(".osmo-agent-plan-card").first().screenshot({ path: `${OUT}/ui-2-plan-card.png` });
  await page.locator(".osmo-agent-question").first().screenshot({ path: `${OUT}/ui-3-question-card.png` });
  if (FRAME) await page.locator(".osmo-browser").first().screenshot({ path: `${OUT}/ui-4-browser-tabs-and-dialog.png` });

  send(ws, { type: "agent.answered", runId: RUN, requestId: "q-1", answer: "Nopa, $$$" });
  send(ws, { type: "agent.plan", runId: RUN, steps: PLAN.map((step, i) => ({ ...step, status: i < 3 ? "done" : "active" })) });
  await pause(600);
  await page.locator(".osmo-agent-plan-card").first().screenshot({ path: `${OUT}/ui-5-answered-plan-moves-on.png` });

  await page.getByRole("button", { name: "Tasks" }).first().click();
  await page.waitForSelector(".agent-workbench-run");
  await pause(800);
  await page.screenshot({ path: `${OUT}/ui-6-tasks-screen.png`, clip: { x: 256, y: 0, width: 924, height: 780 } });

  const checks = {
    plan: await page.locator(".agent-workbench-run .osmo-agent-plan li").count(),
    question: await page.locator(".agent-workbench-run .osmo-agent-question").count(),
    notes: await page.locator(".agent-workbench-run .osmo-agent-send input[aria-label='Send the task a note']").count(),
  };
  console.log(JSON.stringify(checks));
  await browser.close();
  if (checks.plan < 4 || checks.question !== 1 || checks.notes !== 1) process.exit(1);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
