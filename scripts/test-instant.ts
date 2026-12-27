/** Real client modules against the real server with a scripted model. `Screen` follows `GET /api/events` as a browser does: named by the last id it saw when it connects again. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { OsmoClient } from "../packages/composer/src/client";
import { type SessionEvent, type StreamEvent, type StreamItem, clientEventSchema, sessionEventSchema, streamEventSchema } from "../packages/composer/src/protocol";
import { type Feed, emptyFeed, reduceFeed } from "../clients/web/src/feed/feed";
import { threadSnapshot } from "../clients/web/src/feed/threadFeed";
import { threadApi } from "../clients/web/src/lib/threads";
import { parseItem } from "../clients/web/src/stream/source";
import {
  agendaPropsSchema,
  browserPropsSchema,
  cardPropsSchema,
  chartPropsSchema,
  htmlPropsSchema,
  optionsPropsSchema,
} from "../packages/widgets/src/schema";
import { createSessionController } from "../clients/desktop/src/session-controller.js";

const root = join(import.meta.dir, "..");
const pythonBin = join(root, "server", ".venv", "bin", "python");
const harnessPath = join(root, "server", "tests", "e2e_harness.py");
const serverTestsDir = join(root, "server", "tests");

type HarnessInfo = { port: number; pid: number; vaultDir: string };

async function bootHarness(): Promise<{ info: HarnessInfo; stop: () => Promise<void> }> {
  const child = spawn(pythonBin, [harnessPath], {
    cwd: join(root, "server"),
    env: { ...process.env, PYTHONPATH: serverTestsDir },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });

  const info = await new Promise<HarnessInfo>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`e2e harness boot timeout\n${stderr}`)), 15000);
    const rl = createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      try {
        const parsed = JSON.parse(line) as HarnessInfo;
        if (typeof parsed.port === "number") {
          clearTimeout(timer);
          rl.close();
          resolve(parsed);
        }
      } catch {
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`e2e harness exited early (${code})\n${stderr}`));
    });
  });

  const stop = async () => {
    if (child.exitCode !== null) return;
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      const killTimer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 3000);
      child.once("exit", () => {
        clearTimeout(killTimer);
        resolve();
      });
    });
  };

  return { info, stop };
}

class EventLog<E extends { type: string }> {
  private items: E[] = [];
  private waiters: Array<{ predicate: (e: E) => boolean; resolve: (e: E) => void }> = [];

  push(event: E): void {
    const idx = this.waiters.findIndex((w) => w.predicate(event));
    if (idx >= 0) {
      const [waiter] = this.waiters.splice(idx, 1);
      waiter!.resolve(event);
      return;
    }
    this.items.push(event);
  }

  waitFor<T extends E["type"]>(type: T, matches: (e: Extract<E, { type: T }>) => boolean = () => true, timeoutMs = 5000): Promise<Extract<E, { type: T }>> {
    type Wanted = Extract<E, { type: T }>;
    const predicate = (e: E) => e.type === type && matches(e as Wanted);
    const existingIdx = this.items.findIndex(predicate);
    if (existingIdx >= 0) {
      const [found] = this.items.splice(existingIdx, 1);
      return Promise.resolve(found as Wanted);
    }
    return new Promise<Wanted>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.resolve === onMatch);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error(`timed out waiting for ${type}`));
      }, timeoutMs);
      const onMatch = (event: E) => {
        clearTimeout(timer);
        resolve(event as Wanted);
      };
      this.waiters.push({ predicate, resolve: onMatch });
    });
  }
}

class Screen {
  readonly log = new EventLog<StreamEvent>();
  readonly items: StreamItem[] = [];
  lastEventId: string | undefined;
  raw = "";
  private abort = new AbortController();

  constructor(private readonly baseUrl: string) {}

  async connect(): Promise<void> {
    this.abort = new AbortController();
    const headers: Record<string, string> = this.lastEventId === undefined ? {} : { "last-event-id": this.lastEventId };
    const response = await fetch(`${this.baseUrl}/api/events`, { headers, signal: this.abort.signal });
    assert.equal(response.headers.get("content-type")?.split(";")[0], "text/event-stream");
    const reader = response.body!.getReader();
    await this.take(reader);
    void this.read(reader).catch(() => undefined);
  }

  disconnect(): void {
    this.abort.abort();
  }

  private async read(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
    while (await this.take(reader));
  }

  private rest = "";
  private async take(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<boolean> {
    const { done, value } = await reader.read();
    if (done) return false;
    const text = new TextDecoder().decode(value);
    this.raw += text;
    const blocks = (this.rest + text).split("\n\n");
    this.rest = blocks.pop() ?? "";
    for (const block of blocks) {
      for (const line of block.split("\n")) {
        if (line.startsWith("id: ")) this.lastEventId = line.slice(4);
        const item = line.startsWith("data: ") ? parseItem(line.slice(6)) : undefined;
        if (item === undefined) continue;
        this.items.push(item);
        this.log.push(item.event);
      }
    }
    return true;
  }
}

function spoken(feed: Feed): unknown[] {
  return feed.turns.map(({ key: _key, ...turn }) => ("activities" in turn ? { ...turn, activities: [], thinking: undefined, thought: undefined } : turn));
}

function unionDiscriminators(schema: { options: ReadonlyArray<{ shape: { type: { value: string } } }> }): string[] {
  return schema.options.map((opt) => opt.shape.type.value).sort();
}

async function main(): Promise<void> {
  const suiteStart = performance.now();
  const { info, stop } = await bootHarness();
  const baseUrl = `http://127.0.0.1:${info.port}`;
  const wsUrl = `ws://127.0.0.1:${info.port}/ws`;

  async function api(path: string, init?: RequestInit): Promise<Response> {
    const res = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    });
    return res;
  }

  async function grokSend(event: Record<string, unknown>): Promise<void> {
    const res = await api("/__e2e/grok/send", { method: "POST", body: JSON.stringify({ event }) });
    assert.equal(res.status, 200);
  }

  async function grokSendAudio(bytes: Uint8Array): Promise<void> {
    const res = await api("/__e2e/grok/send", {
      method: "POST",
      body: JSON.stringify({ bytesBase64: Buffer.from(bytes).toString("base64") }),
    });
    assert.equal(res.status, 200);
  }

  async function grokWait(type: string): Promise<Record<string, unknown>> {
    const res = await api("/__e2e/grok/wait", { method: "POST", body: JSON.stringify({ kind: "json", type }) });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { event: Record<string, unknown> };
    return body.event;
  }

  async function grokWaitBytes(): Promise<number> {
    const res = await api("/__e2e/grok/wait", { method: "POST", body: JSON.stringify({ kind: "bytes" }) });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { bytesLength: number };
    return body.bytesLength;
  }

  async function pushAgentSteps(steps: Array<{ text?: string; tool?: string; arguments?: string }>): Promise<void> {
    const res = await api("/__e2e/agent/push", { method: "POST", body: JSON.stringify({ steps }) });
    assert.equal(res.status, 200);
  }

  async function grokToolCall(name: string, args: Record<string, unknown>, callId: string, responseId: string): Promise<Record<string, unknown>> {
    await grokSend({ type: "response.created", response: { id: responseId } });
    await grokSend({
      type: "response.function_call_arguments.done",
      response_id: responseId,
      call_id: callId,
      name,
      arguments: JSON.stringify(args),
    });
    await grokSend({ type: "response.done", response: { id: responseId } });
    const itemEvent = await grokWait("conversation.item.create");
    await grokWait("response.create");
    const item = itemEvent.item as { type: string; output: string };
    assert.equal(item.type, "function_call_output");
    return JSON.parse(item.output) as Record<string, unknown>;
  }

  const answer = (requestId: string, reply: Record<string, unknown>) => api(`/api/inputs/${requestId}`, { method: "POST", body: JSON.stringify(reply) });

  const results: Array<{ name: string; ms: number }> = [];

  async function runCase(name: string, fn: () => Promise<void>): Promise<void> {
    const t0 = performance.now();
    await fn();
    const ms = Math.round(performance.now() - t0);
    results.push({ name, ms });
    console.log(`  PASS ${name} (${ms}ms)`);
  }

  try {
    console.log(`Osmo instant E2E suite (live server on 127.0.0.1:${info.port})`);

    await runCase("1. cross-language wire protocol & widget schema parity", async () => {
      const res = await api("/__e2e/protocol");
      assert.equal(res.status, 200);
      const py = (await res.json()) as { clientEvents: string[]; sessionEvents: string[]; streamEvents: string[]; widgetTypes: string[] };
      const tsClient = unionDiscriminators(clientEventSchema as never);
      assert.deepEqual(tsClient, py.clientEvents);
      assert.deepEqual(unionDiscriminators(sessionEventSchema as never), py.sessionEvents);
      assert.deepEqual(unionDiscriminators(streamEventSchema as never), py.streamEvents);
      const tsWidgets = ["agenda", "browser", "card", "chart", "html", "options"];
      assert.deepEqual(tsWidgets, py.widgetTypes);
      const providersRes = await api("/providers");
      assert.equal(providersRes.status, 200);
      const modelsRes = await api("/voice-models");
      assert.equal(modelsRes.status, 200);
      const modelsBody = (await modelsRes.json()) as { models: unknown[] };
      assert.ok(modelsBody.models.length > 0);
    });

    let persistedThreadId = "";
    const screen = new Screen(baseUrl);
    await screen.connect();

    await runCase("2. live voice session, binary PCM16 audio, transcripts, barge-in & SQLite persistence", async () => {
      const log = new EventLog<SessionEvent>();
      const audioFrames: ArrayBuffer[] = [];
      let closed = false;
      let noteAudio: (() => void) | undefined;
      const audioReady = new Promise<void>((resolve) => {
        noteAudio = resolve;
      });
      const client = new OsmoClient(wsUrl, {
        onEvent: (event) => log.push(event),
        onAudio: (frame) => {
          audioFrames.push(frame);
          noteAudio?.();
        },
        onClose: () => {
          closed = true;
        },
      });
      await client.connect();
      const modelsEvent = await log.waitFor("models");
      assert.ok(modelsEvent.models.length > 0);

      client.send({ type: "session.start", voice: "eve" });
      await log.waitFor("state", (e) => e.state === "listening");
      const configured = await log.waitFor("voice.configured");
      assert.equal(configured.selection.voice, "eve");
      const threadEv = await log.waitFor("thread");
      persistedThreadId = threadEv.thread.id;
      await grokWait("session.update");

      const micPcm = new Uint8Array(640).fill(7);
      client.sendAudio(micPcm.buffer);
      const receivedBytes = await grokWaitBytes();
      assert.equal(receivedBytes, 640);

      await grokSend({ type: "input_audio_buffer.speech_stopped" });
      await grokSend({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "u-e2e-1",
        transcript: "Hello Osmo from E2E",
      });
      const userFinal = await screen.log.waitFor("transcript.delta", (e) => e.role === "user" && e.final === true);
      assert.equal(userFinal.text, "Hello Osmo from E2E");

      await grokSend({ type: "response.created", response: { id: "resp-1" } });
      await grokSend({ type: "response.output_audio_transcript.delta", response_id: "resp-1", item_id: "a-e2e-1", delta: "Hi there!" });
      await grokSendAudio(new Uint8Array(480).fill(3));
      await grokSend({ type: "response.output_audio_transcript.done", response_id: "resp-1", item_id: "a-e2e-1", transcript: "Hi there!" });
      await grokSend({ type: "response.done", response: { id: "resp-1" } });

      const assistantFinal = await screen.log.waitFor("transcript.delta", (e) => e.role === "assistant" && e.final === true);
      assert.equal(assistantFinal.text, "Hi there!");
      let audioTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          audioReady,
          new Promise<never>((_, reject) => {
            audioTimer = setTimeout(() => reject(new Error("assistant PCM16 audio never reached the client")), 5000);
          }),
        ]);
      } finally {
        if (audioTimer !== undefined) clearTimeout(audioTimer);
      }
      assert.ok(audioFrames.length >= 1);
      assert.equal(audioFrames[0]!.byteLength, 480);

      client.send({ type: "interrupt", by: "tap" });
      const cut = await screen.log.waitFor("barge_in");
      assert.equal(cut.itemId, assistantFinal.itemId);
      client.send({ type: "session.end" });
      client.close();
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(closed, true);

      const threadsRes = await api("/api/threads");
      assert.equal(threadsRes.status, 200);
      const threadsBody = (await threadsRes.json()) as { threads: Array<{ id: string }> };
      assert.ok(threadsBody.threads.some((t) => t.id === persistedThreadId));

      const detailRes = await api(`/api/threads/${persistedThreadId}`);
      assert.equal(detailRes.status, 200);
      const detail = (await detailRes.json()) as { messages: Array<{ role: string; text: string; interrupted?: boolean }> };
      assert.ok(detail.messages.some((m) => m.role === "user" && m.text === "Hello Osmo from E2E"));
      assert.ok(detail.messages.some((m) => m.role === "assistant" && m.text === "Hi there!" && m.interrupted === true));
    });

    await runCase("3. thread replay + background agent run: plan, widget schema, approval gate & user question", async () => {
      await api("/__e2e/grok/drain", { method: "POST" });
      await pushAgentSteps([
        {
          tool: "update_plan",
          arguments: JSON.stringify({
            steps: [
              { text: "Show summary card", status: "active" },
              { text: "Write note with approval", status: "pending" },
            ],
          }),
        },
        {
          tool: "render_widget",
          arguments: JSON.stringify({
            type: "card",
            props: {
              title: "E2E Summary",
              body: "All checks green.",
              actions: [{ id: "ack", label: "Acknowledge" }],
            },
          }),
        },
        {
          tool: "vault_write",
          arguments: JSON.stringify({
            vault: "notes",
            path: "e2e-result.md",
            text: "# E2E\nApproved write.\n",
          }),
        },
        {
          tool: "ask_user",
          arguments: JSON.stringify({
            question: "Should we archive this?",
            choices: ["Yes", "No"],
          }),
        },
        { text: "Saved e2e-result.md and noted your answer." },
      ]);

      const log = new EventLog<SessionEvent>();
      const client = new OsmoClient(wsUrl, {
        onEvent: (event) => log.push(event),
        onAudio: () => {},
        onClose: () => {},
      });
      await client.connect();
      client.send({ type: "session.start", voice: "eve", threadId: persistedThreadId });
      await log.waitFor("state", (e) => e.state === "listening");
      await grokWait("session.update");

      const replayed1 = await grokWait("conversation.item.create");
      const replayed2 = await grokWait("conversation.item.create");
      assert.equal((replayed1.item as { role: string }).role, "user");
      assert.equal((replayed2.item as { role: string }).role, "assistant");

      await grokSend({ type: "input_audio_buffer.speech_stopped" });
      await grokSend({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "u-e2e-2",
        transcript: "Run the full workflow",
      });

      const started = await grokToolCall("run_agent", { task: "Show summary, write note, ask user" }, "call-run-1", "resp-run-1");
      assert.equal(started.status, "running");
      const runId = String(started.run_id);

      const planEv = await screen.log.waitFor("agent.plan", (e) => e.runId === runId);
      assert.equal(planEv.steps.length, 2);

      const widgetEv = await screen.log.waitFor("widget.render");
      assert.equal(widgetEv.widget.type, "card");
      const parsedCard = cardPropsSchema.parse(widgetEv.widget.props);
      assert.equal(parsedCard.title, "E2E Summary");

      const approval = await screen.log.waitFor("input.requested", (e) => e.runId === runId && e.kind === "approval");
      assert.equal(approval.tool, "vault_write");
      assert.equal((await answer(approval.requestId, { approved: true })).status, 204);
      const approved = await screen.log.waitFor("input.resolved", (e) => e.requestId === approval.requestId);
      assert.equal(approved.outcome, "approved");

      const question = await screen.log.waitFor("input.requested", (e) => e.runId === runId && e.kind === "question");
      assert.equal((await answer(question.requestId, { answer: "No" })).status, 204);
      const answered = await screen.log.waitFor("input.resolved", (e) => e.requestId === question.requestId);
      assert.equal(answered.answer, "No");

      const completedEv = await screen.log.waitFor("agent.update", (e) => e.runId === runId && e.status === "completed");
      assert.equal(completedEv.result, "Saved e2e-result.md and noted your answer.");

      const written = readFileSync(join(info.vaultDir, "e2e-result.md"), "utf8");
      assert.ok(written.includes("Approved write."));

      client.close();
    });

    await runCase("4. a note, a secret and a lost connection: the chat read back is the chat that was watched", async () => {
      const token = "ghp_e2eSecretToken9182";
      await pushAgentSteps([
        { tool: "request_secret", arguments: JSON.stringify({ what: "a GitHub access token", reason: "To read your pull requests.", use: "github" }) },
        { text: `Done with ${token}.` },
      ]);
      const thread = (await (await api("/api/threads", { method: "POST", body: "{}" })).json()) as { id: string };
      const started = (await (await api("/api/runs/start/task", { method: "POST", body: JSON.stringify({ threadId: thread.id, task: "Check my pull requests" }) })).json()) as { runId: string };
      const secret = await screen.log.waitFor("input.requested", (e) => e.runId === started.runId && e.kind === "secret");
      const noted = await api(`/api/runs/${started.runId}/message`, { method: "POST", body: JSON.stringify({ text: "only the open ones" }) });
      assert.equal(noted.status, 201);
      await screen.log.waitFor("agent.steer", (e) => e.runId === started.runId && e.state === "queued");

      screen.disconnect();
      assert.equal((await answer(secret.requestId, { secret: token })).status, 204);
      await new Promise((r) => setTimeout(r, 200));
      await screen.connect();
      const given = await screen.log.waitFor("input.resolved", (e) => e.requestId === secret.requestId);
      assert.equal(given.outcome, "provided");
      await screen.log.waitFor("agent.steer", (e) => e.runId === started.runId && e.state === "delivered");
      const done = await screen.log.waitFor("agent.update", (e) => e.runId === started.runId && e.status === "completed");
      assert.equal(done.result, "Done with [secret].");

      const seqs = screen.items.flatMap((item) => (typeof item.seq === "number" ? [item.seq] : []));
      assert.deepEqual(seqs, [...new Set(seqs)].sort((a, b) => a - b));
      for (const id of [persistedThreadId, thread.id]) {
        const watched = screen.items.filter((item) => item.threadId === id).reduce((feed, item) => reduceFeed(feed, item.event, item.at * 1000), emptyFeed);
        const readBack = threadSnapshot(await threadApi((path, init) => fetch(`${baseUrl}${path}`, init)).get(id)).state.feed;
        assert.deepEqual(spoken(watched), spoken(readBack));
      }
      const seen = await (await api("/__e2e/agent/seen")).text();
      const stored = await (await api(`/api/threads/${thread.id}`)).text();
      for (const place of [seen, stored, screen.raw]) assert.ok(!place.includes(token), "the secret was written down");
      assert.ok(seen.includes("only the open ones"));
    });

    await runCase("5. live @osmo/desktop SessionController + desktop.frame/user + computer action roundtrip", async () => {
      await api("/__e2e/grok/drain", { method: "POST" });
      await pushAgentSteps([
        { tool: "computer", arguments: JSON.stringify({ action: "click", x: 0.5, y: 0.5, target: "Run button", observe: false }) },
        { text: "Clicked Run button." },
      ]);

      const desktopActions: Array<Record<string, unknown>> = [];
      const controllerEvents = new EventLog<SessionEvent>();
      const snapshots: Array<{ connection: string; state: string }> = [];

      const controller = createSessionController({
        url: wsUrl,
        createSocket: (targetUrl: string) => new WebSocket(targetUrl),
        audio: {
          start: async () => {},
          stop: () => {},
          play: () => {},
          flush: () => {},
          music: () => {},
        },
        desktop: {
          execute: async (action: Record<string, unknown>) => {
            desktopActions.push(action);
            return { clicked: true };
          },
        },
        onEvent: (event: Record<string, unknown>) => {
          const parsed = sessionEventSchema.safeParse(event);
          if (parsed.success) controllerEvents.push(parsed.data);
        },
        onStatus: (snapshot: { connection: string; state: string }) => {
          snapshots.push({ connection: snapshot.connection, state: snapshot.state });
        },
      });

      await controller.start({ voice: "eve" });
      await controllerEvents.waitFor("state", (e) => e.state === "listening");
      await grokWait("session.update");

      controller.setDesktopEnabled(true);
      assert.equal(
        controller.desktopEvent({
          type: "desktop.frame",
          image: Buffer.from("jpeg-bytes").toString("base64"),
          width: 1280,
          height: 800,
          motion: 0.1,
          keyframe: true,
        }),
        true,
      );
      assert.equal(controller.desktopEvent({ type: "desktop.user", kind: "pointer" }), true);

      await grokSend({ type: "input_audio_buffer.speech_stopped" });
      await grokSend({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "u-e2e-3",
        transcript: "Click the Run button",
      });

      const started = await grokToolCall("run_agent", { task: "Click Run button", mode: "computer" }, "call-comp-1", "resp-comp-1");
      assert.equal(started.status, "running");
      const runId = String(started.run_id);

      const doneEv = await screen.log.waitFor("agent.update", (e) => e.runId === runId && e.status === "completed");
      assert.equal(doneEv.result, "Clicked Run button.");
      assert.equal(desktopActions.length, 1);
      assert.equal(desktopActions[0]!.action, "click");
      assert.equal(desktopActions[0]!.label, "Run button");

      controller.end();
      assert.ok(snapshots.some((s) => s.connection === "connected"));
    });

    await runCase("6. client & server error recovery + widget contract schemas", async () => {
      assert.ok(optionsPropsSchema.safeParse({ prompt: "Pick", choices: [{ id: "a", label: "A" }] }).success);
      assert.ok(chartPropsSchema.safeParse({ kind: "bar", series: [{ name: "s", points: [{ x: "1", y: 2 }] }] }).success);
      assert.ok(htmlPropsSchema.safeParse({ html: "<p>ok</p>" }).success);
      assert.ok(browserPropsSchema.safeParse({ status: "live" }).success);
      assert.ok(agendaPropsSchema.safeParse({ title: "Today", items: [{ time: "9:00", title: "Standup" }] }).success);

      const rawWs = new WebSocket(wsUrl);
      await new Promise<void>((resolve, reject) => {
        rawWs.onopen = () => resolve();
        rawWs.onerror = () => reject(new Error("raw ws connect failed"));
      });
      const firstMsg = await new Promise<string>((resolve) => {
        rawWs.onmessage = (ev) => resolve(String(ev.data));
      });
      assert.equal(sessionEventSchema.parse(JSON.parse(firstMsg)).type, "models");

      rawWs.send("{bad json");
      rawWs.send(JSON.stringify({ type: "unknown.event" }));
      rawWs.send(JSON.stringify({ type: "session.start", voice: "eve" }));
      const nextTypes: string[] = [];
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`did not recover after bad events; saw ${nextTypes.join(",")}`)), 4000);
        rawWs.onmessage = (ev) => {
          if (typeof ev.data !== "string") return;
          const parsed = sessionEventSchema.safeParse(JSON.parse(ev.data));
          if (parsed.success) {
            nextTypes.push(parsed.data.type);
            if (parsed.data.type === "state" && parsed.data.state === "listening") {
              clearTimeout(timer);
              resolve();
            }
          }
        };
      });
      rawWs.close();
    });

    screen.disconnect();

    const totalMs = Math.round(performance.now() - suiteStart);
    console.log(`\nAll ${results.length} instant E2E scenarios passed in ${totalMs}ms.`);
  } finally {
    await stop();
  }
}

await main();
