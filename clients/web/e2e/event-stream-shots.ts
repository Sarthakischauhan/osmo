/**
 * The chat on the event stream, in Chrome, against the real server with a scripted model (server/tests/e2e_harness.py).
 *
 * Two windows watch one conversation: a task asks a question, takes a note, needs a secret and an approval, and the user
 * talks over an answer. Each step is checked in both windows, then the page is reloaded: what comes back from the log
 * must read the same as what was watched.
 *
 *   bun run --filter @osmo/web build
 *   CHROME_PATH=/path/to/chrome node --experimental-strip-types clients/web/e2e/event-stream-shots.ts [outDir]
 */
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { type Page, chromium } from "playwright-core";

const OUT = process.argv[2] ?? "/tmp/osmo-event-stream";
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
const SERVER = fileURLToPath(new URL("../../../server/", import.meta.url));
const DIST = fileURLToPath(new URL("../dist", import.meta.url));
const SECRET = "ghp_onlyForThisTask4417";

function boot(): Promise<{ base: string; child: ChildProcess }> {
  const child = spawn(`${SERVER}.venv/bin/python`, [`${SERVER}tests/e2e_harness.py`], {
    cwd: SERVER,
    env: { ...process.env, PYTHONPATH: `${SERVER}tests`, OSMO_STATIC_DIR: DIST },
    stdio: ["ignore", "pipe", "inherit"],
  });
  return new Promise((resolve, reject) => {
    child.once("exit", (code) => reject(new Error(`the server stopped early (${code})`)));
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (line.startsWith("{")) resolve({ base: `http://127.0.0.1:${(JSON.parse(line) as { port: number }).port}`, child });
    });
  });
}

const feedText = (page: Page) => page.locator(".feed").innerText();

async function shows(page: Page, text: string) {
  await page.locator(".feed").getByText(text, { exact: false }).first().waitFor({ timeout: 8000 });
}

async function main() {
  mkdirSync(`${OUT}/previews`, { recursive: true });
  const { base, child } = await boot();
  const post = async (path: string, body: unknown) => {
    const response = await fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.ok(response.ok, `${path} answered ${response.status}`);
    return response.status === 204 ? undefined : response.json();
  };
  const grok = (event: Record<string, unknown>) => post("/__e2e/grok/send", { event });
  const browser = await chromium.launch({ executablePath: CHROME, args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"] });
  const errors: string[] = [];
  const open = async () => {
    const page = await browser.newPage({ viewport: { width: 1100, height: 820 }, deviceScaleFactor: 1.5 });
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(base);
    await page.locator(".dock").waitFor();
    return page;
  };
  const shot = async (page: Page, name: string) => {
    await page.waitForTimeout(350);
    writeFileSync(`${OUT}/${name}.png`, await page.screenshot());
    writeFileSync(`${OUT}/previews/${name}.jpg`, await page.screenshot({ type: "jpeg", quality: 70 }));
  };
  try {
    const page = await open();
    const other = await open();
    await post("/__e2e/agent/push", {
      steps: [
        { tool: "update_plan", arguments: JSON.stringify({ steps: [{ text: "Find a table for two", status: "active" }, { text: "Save the details to my notes", status: "pending" }] }) },
        { tool: "ask_user", arguments: JSON.stringify({ question: "Which night works?", choices: ["Friday", "Saturday"] }) },
        { tool: "request_secret", arguments: JSON.stringify({ what: "a GitHub access token", reason: "To file the dinner plan in your repository.", use: "github" }) },
        { tool: "vault_write", arguments: JSON.stringify({ vault: "notes", path: "dinner.md", text: "Nona's, Friday 7:30" }) },
        { text: "Nona's has a table for two on Friday at 7:30, and it's in your notes." },
        { text: "Here is the address for Sam: 12 Quay Street." },
      ],
    });
    const thread = (await post("/api/threads", {})) as { id: string };
    await post("/api/runs/start/task", { threadId: thread.id, task: "Book dinner for two near the river" });

    for (const window of [page, other]) {
      await window.locator(".osmo-thread-button", { hasText: "Book dinner for two" }).click();
      await shows(window, "Which night works?");
    }
    await page.locator(".osmo-steer input").fill("somewhere quiet enough to talk");
    await page.keyboard.press("Enter");
    await shows(other, "somewhere quiet enough to talk");
    await page.getByRole("button", { name: "After this" }).click();
    await page.locator(".osmo-steer input").fill("Then find the address for Sam");
    await page.keyboard.press("Enter");
    for (const window of [page, other]) await shows(window, "Up next, after the current task");
    await shot(page, "01-question-and-notes");
    await page.getByRole("button", { name: "Friday", exact: true }).click();
    for (const window of [page, other]) {
      await shows(window, "Which night works? · Friday");
      await shows(window, "The task has it");
      await shows(window, "Osmo needs a GitHub access token");
    }

    await other.locator('.osmo-secret input[type="password"]').fill(SECRET);
    await shot(other, "02-secret");
    await other.getByRole("button", { name: "Give it to Osmo" }).click();
    for (const window of [page, other]) {
      await shows(window, "You gave a GitHub access token");
      await window.getByRole("group", { name: "Approval needed" }).waitFor({ timeout: 8000 });
    }
    await shot(page, "03-approval");
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    for (const window of [page, other]) {
      await shows(window, "it's in your notes");
      await shows(window, "12 Quay Street");
    }
    await shot(other, "04-done");

    await page.locator(".dock .rp-orb").click();
    await post("/__e2e/grok/wait", { type: "session.update" });
    await grok({ type: "input_audio_buffer.speech_stopped" });
    await grok({ type: "conversation.item.input_audio_transcription.completed", item_id: "u", transcript: "What should I wear?" });
    await grok({ type: "response.created", response: { id: "r1" } });
    await grok({ type: "response.output_audio_transcript.delta", response_id: "r1", delta: "Something smart but warm, since the terrace" });
    await shows(other, "since the terrace");
    await grok({ type: "input_audio_buffer.speech_started" });
    for (const window of [page, other]) await shows(window, "You cut in here");
    await page.mouse.move(700, 200);
    await shot(page, "05-barge-in");

    const watched = await feedText(page);
    assert.equal(await feedText(other), watched, "the two windows differ");
    await other.reload();
    await other.locator(".osmo-thread-button", { hasText: "Book dinner for two" }).click();
    await shows(other, "You cut in here");
    assert.equal(await feedText(other), watched, "the chat read back differs from the one watched");
    for (const window of [page, other]) assert.ok(!(await window.content()).includes(SECRET), "the secret is on the page");
    assert.deepEqual(errors, []);
    console.log(`The chat on the event stream works; screenshots in ${OUT}`);
  } catch (error) {
    for (const [at, window] of browser.contexts().flatMap((context) => context.pages()).entries()) {
      await shot(window, `stopped-here-${at + 1}`);
      console.error(await window.locator("body").innerText());
    }
    throw error;
  } finally {
    await browser.close();
    child.removeAllListeners("exit");
    child.kill("SIGTERM");
  }
}

await main();
