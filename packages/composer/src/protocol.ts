import { z } from "zod";

/**
 * Osmo wire protocol: one WebSocket between the browser and Symphony.
 * Binary frames carry PCM16 audio (24 kHz mono, little-endian) both ways.
 * Text frames carry the JSON events below. Nothing here mirrors Grok's
 * event format, so the composer can sit on top of any backend.
 */

export const AUDIO_SAMPLE_RATE = 24000;

/** `state.detail` value that tells the client to flush queued assistant audio now. */
export const BARGE_IN = "barge-in";

export const osmoStateSchema = z.enum(["idle", "listening", "thinking", "speaking", "working"]);
export type OsmoState = z.infer<typeof osmoStateSchema>;

export const effortSchema = z.enum(["none", "minimal", "low", "medium", "high", "xhigh"]);
export type Effort = z.infer<typeof effortSchema>;

/** One voice model in Symphony's registry (the `models` event); mirrors osmo_server/voice/catalog.py. */
export const voiceModelSchema = z.object({
  id: z.string(),
  provider: z.string(),
  label: z.string(),
  /** Short, distinct name for the model ring; falls back to `label`. */
  shortLabel: z.string().nullish(),
  capabilities: z.object({
    tools: z.boolean(),
    interrupt: z.boolean(),
    customVoices: z.boolean(),
    reasoningEffort: z.array(effortSchema).nullish(),
    /** False for a transcription-only model (Sarvam's realtime STT): listed, never selectable. */
    speaks: z.boolean().optional(),
  }),
  voices: z.array(z.object({ id: z.string(), label: z.string(), traits: z.array(z.string()) })),
  defaultVoice: z.string(),
  /** The provider has no credential on the server: picking it asks to connect it. */
  locked: z.boolean().optional(),
});
export type VoiceModel = z.infer<typeof voiceModelSchema>;

/** The session's model, voice and reasoning effort. */
export const voiceSelectionSchema = z.object({
  model: z.string().min(1),
  voice: z.string().min(1),
  effort: effortSchema.optional(),
});
export type VoiceSelection = z.infer<typeof voiceSelectionSchema>;

/** A stored conversation (mirrors osmo_server/storage.py ThreadRecord). */
export const threadSchema = z.object({
  id: z.string(),
  title: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
  forkedFrom: z.string().nullish(),
});
export type Thread = z.infer<typeof threadSchema>;

export const agentRunStatusSchema = z.enum(["running", "waiting_approval", "completed", "failed", "cancelled"]);
export type AgentRunStatus = z.infer<typeof agentRunStatusSchema>;

const widgetIdSchema = z.string().min(1);

// The user's own hands on the agent browser widget (no approval). x and y are fractions (0 to 1) of the displayed page;
// the key fields and the wheel deltas are those of the DOM KeyboardEvent and WheelEvent.
const pageFraction = z.number().min(0).max(1);
const browserClickSchema = z.object({ type: z.literal("browser.click"), x: pageFraction, y: pageFraction });
const browserScrollSchema = z.object({ type: z.literal("browser.scroll"), x: pageFraction, y: pageFraction, deltaX: z.number(), deltaY: z.number() });
const browserKeySchema = z.object({ type: z.literal("browser.key"), key: z.string().min(1), code: z.string(), keyCode: z.number().int().min(0) });
export const browserInputSchema = z.discriminatedUnion("type", [browserClickSchema, browserScrollSchema, browserKeySchema]);
export type BrowserInput = z.infer<typeof browserInputSchema>;

/** Something the app's music player can play (server protocol.Track): a local file (`url`) or a Spotify track (`uri`). */
export const trackSchema = z.object({
  id: z.string().min(1),
  source: z.enum(["local", "spotify"]),
  title: z.string(),
  artist: z.string(),
  album: z.string().nullish(),
  durationMs: z.number().int().nonnegative().nullish(),
  art: z.string().nullish(),
  url: z.string().nullish(),
  uri: z.string().nullish(),
});
export type Track = z.infer<typeof trackSchema>;

/** What the app's music player is doing, as it tells the server (`music_status` reads it). */
export const musicStateSchema = z.object({
  type: z.literal("music.state"),
  playing: z.boolean(),
  track: trackSchema.nullish(),
  positionMs: z.number().int().nonnegative(),
  volume: z.number().int().min(0).max(100),
  error: z.string().max(500).nullish(),
});
export type MusicState = z.infer<typeof musicStateSchema>;

export const musicCommandSchema = z.object({
  type: z.literal("music.command"),
  action: z.enum(["play", "pause", "resume", "next", "previous", "volume", "handoff"]),
  query: z.string().max(200).optional(),
  tracks: z.array(trackSchema).default([]),
  volume: z.number().int().min(0).max(100).nullish(),
});
export type MusicCommand = z.infer<typeof musicCommandSchema>;

export const clientEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("session.start"),
    voice: z.string().min(1).optional(),
    model: z.string().min(1).optional(),
    effort: effortSchema.optional(),
    /** Continue this stored thread (the server replays it); a new thread when unset. */
    threadId: z.string().min(1).optional(),
  }),
  z.object({ type: z.literal("session.configure") }).merge(voiceSelectionSchema),
  z.object({
    type: z.literal("voice.preview"),
    requestId: z.string().min(1),
    model: z.string().min(1),
    voice: z.string().min(1),
  }),
  z.object({ type: z.literal("desktop.configure"), enabled: z.boolean() }),
  z.object({ type: z.literal("desktop.result"), requestId: z.string(), result: z.record(z.unknown()).optional(), error: z.string().max(2000).optional() }),
  z.object({
    type: z.literal("desktop.frame"),
    image: z.string().min(1).max(3_000_000),
    width: z.number().int().gt(0).max(8192),
    height: z.number().int().gt(0).max(8192),
    motion: z.number().min(0).max(1),
    keyframe: z.boolean().optional(),
  }),
  z.object({ type: z.literal("desktop.user"), kind: z.literal("pointer").optional() }),
  z.object({ type: z.literal("session.end") }),
  z.object({ type: z.literal("interrupt") }),
  z.object({
    type: z.literal("widget.action"),
    id: z.string().min(1),
    action: z.string().min(1),
    value: z.string().optional(),
  }),
  browserClickSchema.extend({ id: widgetIdSchema }),
  browserScrollSchema.extend({ id: widgetIdSchema }),
  browserKeySchema.extend({ id: widgetIdSchema }),
  z.object({ type: z.literal("browser.close"), id: widgetIdSchema }),
  z.object({ type: z.literal("browser.takeover"), id: widgetIdSchema, user: z.boolean() }),
  musicStateSchema,
]);
export type ClientEvent = z.infer<typeof clientEventSchema>;

/**
 * One model response's tokens and price (server observability.py). `cachedTokens` and `costUsd` are absent
 * when the provider did not report them or the model has no catalog price: shown as n/a, never guessed.
 */
export const usageRecordSchema = z.object({
  threadId: z.string(),
  runId: z.string().nullish(),
  source: z.enum(["voice", "agent"]),
  model: z.string(),
  inputTokens: z.number().int().nonnegative(),
  cachedTokens: z.number().int().nonnegative().nullish(),
  outputTokens: z.number().int().nonnegative(),
  reasoningTokens: z.number().int().nonnegative().default(0),
  costUsd: z.number().nonnegative().nullish(),
  estimated: z.boolean().default(false),
  createdAt: z.number(),
});
export type UsageRecord = z.infer<typeof usageRecordSchema>;

export const agentPlanStepSchema = z.object({
  text: z.string(),
  status: z.enum(["pending", "active", "done", "skipped"]),
});
export type AgentPlanStep = z.infer<typeof agentPlanStepSchema>;

export const serverEventSchema = z.discriminatedUnion("type", [
  // `music_play` / `music_control`: what the app's music player should do.
  musicCommandSchema,
  z.object({ type: z.literal("desktop.request"), requestId: z.string(), action: z.record(z.unknown()) }),
  z.object({ type: z.literal("state"), state: osmoStateSchema, detail: z.string().optional() }),
  z.object({ type: z.literal("voice.error"), code: z.enum(["transcript_timeout", "provider_error"]), message: z.string() }),
  z.object({
    type: z.literal("transcript.delta"),
    role: z.enum(["user", "assistant"]),
    text: z.string(),
    // One bubble per itemId, utterance or answer (a chat SDK text part): deltas append, `final` carries
    // the whole text. An utterance's empty delta opens its bubble when speech stops.
    itemId: z.string().optional(),
    final: z.boolean().optional(),
    reasoning: z.string().optional(),
  }),
  // The spec's payload is (id, type, props); it is nested under `widget`
  // because `type` is already the event discriminator.
  z.object({
    type: z.literal("widget.render"),
    widget: z.object({ id: z.string(), type: z.string(), props: z.unknown() }),
  }),
  z.object({
    type: z.literal("widget.update"),
    id: z.string(),
    patch: z.record(z.unknown()),
  }),
  z.object({ type: z.literal("models"), models: z.array(voiceModelSchema), selection: voiceSelectionSchema }),
  // `error` set: the change was rejected or failed and `selection` is what is still in effect.
  z.object({
    type: z.literal("voice.configured"),
    selection: voiceSelectionSchema,
    source: z.enum(["client", "tool"]),
    error: z.string().optional(),
  }),
  // The stored thread this session reads and writes (on start and when its title changes).
  z.object({ type: z.literal("thread"), thread: threadSchema }),
  // A background agent run (`run_agent`) changed status or phase.
  z.object({
    type: z.literal("agent.update"),
    runId: z.string(),
    task: z.string(),
    status: agentRunStatusSchema,
    phase: z.string().nullish(),
    reasoning: z.string().nullish(),
    result: z.string().nullish(),
  }),
  // An agent run waits for the user: answer with `POST /api/approvals/{approvalId}`.
  z.object({
    type: z.literal("approval.request"),
    approvalId: z.string(),
    runId: z.string(),
    tool: z.string(),
    summary: z.string(),
    // All of the step's arguments (JSON), never cut, and their SHA-256 (absent from servers before it was sent).
    arguments: z.string(),
    digest: z.string().optional(),
  }),
  z.object({ type: z.literal("approval.resolved"), approvalId: z.string(), runId: z.string(), approved: z.boolean() }),
  // An agent run's plan (`update_plan`): its steps in order, the whole list each time it changes.
  z.object({ type: z.literal("agent.plan"), runId: z.string(), steps: z.array(agentPlanStepSchema) }),
  // An agent run asks the user one question (`ask_user`): answer with `POST /api/runs/{runId}/reply` or by voice.
  z.object({
    type: z.literal("agent.question"),
    runId: z.string(),
    requestId: z.string(),
    question: z.string(),
    choices: z.array(z.string()).default([]),
    // "handoff": the run waits for the user to do a step in the browser (a site's bot check, a sign-in).
    kind: z.enum(["question", "handoff"]).default("question"),
  }),
  z.object({ type: z.literal("agent.answered"), runId: z.string(), requestId: z.string(), answer: z.string() }),
  // A voice response or agent turn on this thread used tokens; the usage dialog ticks.
  z.object({ type: z.literal("usage"), usage: usageRecordSchema }),
  // Answer to a `voice.preview` request: base64 PCM16 (24 kHz mono, ~2 s) or an error.
  z.object({
    type: z.literal("voice.preview"),
    requestId: z.string(),
    model: z.string(),
    voice: z.string(),
    audio: z.string().optional(),
    error: z.string().optional(),
  }),
]);
export type ServerEvent = z.infer<typeof serverEventSchema>;
