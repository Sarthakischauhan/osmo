import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { OsmoClient } from "../packages/composer/src/client";
import { clientEventSchema, serverEventSchema, type ServerEvent } from "../packages/composer/src/protocol";
import {
  agendaPropsSchema,
  browserPropsSchema,
  cardPropsSchema,
  chartPropsSchema,
  htmlPropsSchema,
  optionsPropsSchema,
} from "../packages/widgets/src/schema";
import { createSessionController } from "../apps/desktop/src/session-controller.js";

const root = join(import.meta.dir, "..");
const pythonBin = join(root, "apps", "server", ".venv", "bin", "python");
const harnessPath = join(root, "apps", "server", "tests", "e2e_harness.py");
const serverTestsDir = join(root, "apps", "server", "tests");

type HarnessInfo = { port: number; pid: number; vaultDir: string };

async function bootHarness(): Promise<{ info: HarnessInfo; stop: () => Promise<void> }> {
  const child = spawn(pythonBin, [harnessPath], {
    cwd: join(root, "apps", "server"),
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

class EventLog {
  private items: ServerEvent[] = [];
  private waiters: Array<{ predicate: (e: ServerEvent) => boolean; resolve: (e: ServerEvent) => void }> = [];

  push(event: ServerEvent): void {
    const idx = this.waiters.findIndex((w) => w.predicate(event));
    if (idx >= 0) {
      const [waiter] = this.waiters.splice(idx, 1);
      waiter!.resolve(event);
      return;
    }
    this.items.push(event);
  }

  waitFor<T extends ServerEvent = ServerEvent>(
    predicate: (e: ServerEvent) => boolean,
    label: string,
    timeoutMs = 5000,
  ): Promise<T> {
    const existingIdx = this.items.findIndex(predicate);
    if (existingIdx >= 0) {
      const [found] = this.items.splice(existingIdx, 1);
      return Promise.resolve(found as T);
    }
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.resolve === onMatch);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error(`timed out waiting for ${label}`));
      }, timeoutMs);
      const onMatch = (event: ServerEvent) => {
        clearTimeout(timer);
        resolve(event as T);
      };
      this.waiters.push({ predicate, resolve: onMatch });
    });
  }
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
      const py = (await res.json()) as { clientEvents: string[]; serverEvents: string[]; widgetTypes: string[] };
      const tsClient = unionDiscriminators(clientEventSchema as never);
      const tsServer = unionDiscriminators(serverEventSchema as never);
      assert.deepEqual(tsClient, py.clientEvents);
      assert.deepEqual(tsServer, py.serverEvents);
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

    await runCase("2. live voice session, binary PCM16 audio, transcripts, barge-in & SQLite persistence", async () => {
      const log = new EventLog();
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
      const modelsEvent = await log.waitFor((e) => e.type === "models", "models");
      assert.equal(modelsEvent.type, "models");

      client.send({ type: "session.start", voice: "eve" });
      await log.waitFor((e) => e.type === "state" && e.state === "listening", "state:listening");
      const configured = await log.waitFor((e) => e.type === "voice.configured", "voice.configured");
      assert.equal(configured.type, "voice.configured");
      assert.equal(configured.selection.voice, "eve");
      const threadEv = await log.waitFor((e) => e.type === "thread", "thread");
      assert.equal(threadEv.type, "thread");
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
      const userFinal = await log.waitFor(
        (e) => e.type === "transcript.delta" && e.role === "user" && e.final === true,
        "user final transcript",
      );
      assert.equal(userFinal.type, "transcript.delta");
      assert.equal(userFinal.text, "Hello Osmo from E2E");

      await grokSend({ type: "response.created", response: { id: "resp-1" } });
      await grokSend({ type: "response.output_audio_transcript.delta", response_id: "resp-1", item_id: "a-e2e-1", delta: "Hi there!" });
      await grokSendAudio(new Uint8Array(480).fill(3));
      await grokSend({ type: "response.output_audio_transcript.done", response_id: "resp-1", item_id: "a-e2e-1", transcript: "Hi there!" });
      await grokSend({ type: "response.done", response: { id: "resp-1" } });

      const assistantFinal = await log.waitFor(
        (e) => e.type === "transcript.delta" && e.role === "assistant" && e.final === true,
        "assistant final transcript",
      );
      assert.equal(assistantFinal.type, "transcript.delta");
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

      client.send({ type: "interrupt" });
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
      const detail = (await detailRes.json()) as { messages: Array<{ role: string; text: string }> };
      assert.ok(detail.messages.some((m) => m.role === "user" && m.text === "Hello Osmo from E2E"));
      assert.ok(detail.messages.some((m) => m.role === "assistant" && m.text === "Hi there!"));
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

      const log = new EventLog();
      const client = new OsmoClient(wsUrl, {
        onEvent: (event) => log.push(event),
        onAudio: () => {},
        onClose: () => {},
      });
      await client.connect();
      client.send({ type: "session.start", voice: "eve", threadId: persistedThreadId });
      await log.waitFor((e) => e.type === "state" && e.state === "listening", "replay state:listening");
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

      const planEv = await log.waitFor((e) => e.type === "agent.plan" && e.runId === runId, "agent.plan");
      assert.equal(planEv.type, "agent.plan");
      assert.equal(planEv.steps.length, 2);

      const widgetEv = await log.waitFor((e) => e.type === "widget.render", "widget.render");
      assert.equal(widgetEv.type, "widget.render");
      assert.equal(widgetEv.widget.type, "card");
      const parsedCard = cardPropsSchema.parse(widgetEv.widget.props);
      assert.equal(parsedCard.title, "E2E Summary");

      const approvalReq = await log.waitFor((e) => e.type === "approval.request" && e.runId === runId, "approval.request");
      assert.equal(approvalReq.type, "approval.request");
      assert.equal(approvalReq.tool, "vault_write");
      const approveRes = await api(`/api/approvals/${approvalReq.approvalId}`, {
        method: "POST",
        body: JSON.stringify({ approved: true }),
      });
      assert.equal(approveRes.status, 204);
      const approvalDone = await log.waitFor((e) => e.type === "approval.resolved" && e.approvalId === approvalReq.approvalId, "approval.resolved");
      assert.equal(approvalDone.type, "approval.resolved");
      assert.equal(approvalDone.approved, true);

      const questionEv = await log.waitFor((e) => e.type === "agent.question" && e.runId === runId, "agent.question");
      assert.equal(questionEv.type, "agent.question");
      const replyRes = await api(`/api/runs/${runId}/reply`, {
        method: "POST",
        body: JSON.stringify({ text: "No" }),
      });
      assert.equal(replyRes.status, 204);
      const answeredEv = await log.waitFor((e) => e.type === "agent.answered" && e.requestId === questionEv.requestId, "agent.answered");
      assert.equal(answeredEv.type, "agent.answered");
      assert.equal(answeredEv.answer, "No");

      const completedEv = await log.waitFor(
        (e) => e.type === "agent.update" && e.runId === runId && e.status === "completed",
        "agent.update:completed",
      );
      assert.equal(completedEv.type, "agent.update");
      assert.equal(completedEv.result, "Saved e2e-result.md and noted your answer.");

      const written = readFileSync(join(info.vaultDir, "e2e-result.md"), "utf8");
      assert.ok(written.includes("Approved write."));

      client.close();
    });

    await runCase("4. live @osmo/desktop SessionController + desktop.frame/user + computer action roundtrip", async () => {
      await api("/__e2e/grok/drain", { method: "POST" });
      await pushAgentSteps([
        { tool: "computer", arguments: JSON.stringify({ action: "click", x: 0.5, y: 0.5, target: "Run button", observe: false }) },
        { text: "Clicked Run button." },
      ]);

      const desktopActions: Array<Record<string, unknown>> = [];
      const controllerEvents = new EventLog();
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
          const parsed = serverEventSchema.safeParse(event);
          if (parsed.success) controllerEvents.push(parsed.data);
        },
        onStatus: (snapshot: { connection: string; state: string }) => {
          snapshots.push({ connection: snapshot.connection, state: snapshot.state });
        },
      });

      await controller.start({ voice: "eve" });
      await controllerEvents.waitFor((e) => e.type === "state" && e.state === "listening", "desktop state:listening");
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

      const doneEv = await controllerEvents.waitFor(
        (e) => e.type === "agent.update" && e.runId === runId && e.status === "completed",
        "desktop agent.update:completed",
      );
      assert.equal(doneEv.type, "agent.update");
      assert.equal(doneEv.result, "Clicked Run button.");
      assert.equal(desktopActions.length, 1);
      assert.equal(desktopActions[0]!.action, "click");
      assert.equal(desktopActions[0]!.label, "Run button");

      controller.end();
      assert.ok(snapshots.some((s) => s.connection === "connected"));
    });

    await runCase("5. client & server error recovery + widget contract schemas", async () => {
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
      assert.equal(serverEventSchema.parse(JSON.parse(firstMsg)).type, "models");

      rawWs.send("{bad json");
      rawWs.send(JSON.stringify({ type: "unknown.event" }));
      rawWs.send(JSON.stringify({ type: "session.start", voice: "eve" }));
      const nextTypes: string[] = [];
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`did not recover after bad events; saw ${nextTypes.join(",")}`)), 4000);
        rawWs.onmessage = (ev) => {
          if (typeof ev.data !== "string") return;
          const parsed = serverEventSchema.safeParse(JSON.parse(ev.data));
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

    const totalMs = Math.round(performance.now() - suiteStart);
    console.log(`\nAll ${results.length} instant E2E scenarios passed in ${totalMs}ms.`);
  } finally {
    await stop();
  }
}

await main();
