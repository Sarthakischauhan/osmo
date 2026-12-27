/**
 * Osmo's wire protocol, mirroring server/src/osmo_server/protocol.py. Two channels, one job each:
 *
 * - The event stream (`GET /api/events`) carries everything that happens in a conversation, as `StreamItem`s.
 * - The voice session's socket (`/ws`) carries what belongs to that one connection: `ClientEvent`s one way, and audio
 *   and `SessionEvent`s (its state, voice, model and requests to the device it runs on) the other.
 */
import { z } from "zod";

export const AUDIO_SAMPLE_RATE = 24000;

export const BARGE_IN = "barge-in";

export const osmoStateSchema = z.enum(["idle", "listening", "thinking", "speaking", "working"]);
export type OsmoState = z.infer<typeof osmoStateSchema>;

export const effortSchema = z.enum(["none", "minimal", "low", "medium", "high", "xhigh"]);
export type Effort = z.infer<typeof effortSchema>;

export const voiceModelSchema = z.object({
  id: z.string(),
  provider: z.string(),
  label: z.string(),
  shortLabel: z.string().nullish(),
  capabilities: z.object({
    tools: z.boolean(),
    interrupt: z.boolean(),
    customVoices: z.boolean(),
    reasoningEffort: z.array(effortSchema).nullish(),
    speaks: z.boolean().optional(),
  }),
  voices: z.array(z.object({ id: z.string(), label: z.string(), traits: z.array(z.string()) })),
  defaultVoice: z.string(),
  locked: z.boolean().optional(),
});
export type VoiceModel = z.infer<typeof voiceModelSchema>;

export const voiceSelectionSchema = z.object({
  model: z.string().min(1),
  voice: z.string().min(1),
  effort: effortSchema.optional(),
});
export type VoiceSelection = z.infer<typeof voiceSelectionSchema>;

export const threadSchema = z.object({
  id: z.string(),
  title: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
  forkedFrom: z.string().nullish(),
});
export type Thread = z.infer<typeof threadSchema>;

export const agentRunStatusSchema = z.enum(["running", "waiting", "completed", "failed", "cancelled"]);
export type AgentRunStatus = z.infer<typeof agentRunStatusSchema>;

const widgetIdSchema = z.string().min(1);

const pageFraction = z.number().min(0).max(1);
const browserClickSchema = z.object({ type: z.literal("browser.click"), x: pageFraction, y: pageFraction });
const browserScrollSchema = z.object({ type: z.literal("browser.scroll"), x: pageFraction, y: pageFraction, deltaX: z.number(), deltaY: z.number() });
const browserKeySchema = z.object({ type: z.literal("browser.key"), key: z.string().min(1), code: z.string(), keyCode: z.number().int().min(0) });
export const browserInputSchema = z.discriminatedUnion("type", [browserClickSchema, browserScrollSchema, browserKeySchema]);
export type BrowserInput = z.infer<typeof browserInputSchema>;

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
  z.object({ type: z.literal("interrupt"), by: z.enum(["voice", "tap"]).optional() }),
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

const stateEventSchema = z.object({ type: z.literal("state"), state: osmoStateSchema, detail: z.string().optional() });
const threadEventSchema = z.object({ type: z.literal("thread"), thread: threadSchema });

export const sessionEventSchema = z.discriminatedUnion("type", [
  stateEventSchema,
  threadEventSchema,
  musicCommandSchema,
  z.object({ type: z.literal("desktop.request"), requestId: z.string(), action: z.record(z.unknown()) }),
  z.object({ type: z.literal("voice.error"), code: z.enum(["transcript_timeout", "provider_error"]), message: z.string() }),
  z.object({ type: z.literal("models"), models: z.array(voiceModelSchema), selection: voiceSelectionSchema }),
  z.object({
    type: z.literal("voice.configured"),
    selection: voiceSelectionSchema,
    source: z.enum(["client", "tool"]),
    error: z.string().optional(),
  }),
  z.object({
    type: z.literal("voice.preview"),
    requestId: z.string(),
    model: z.string(),
    voice: z.string(),
    audio: z.string().optional(),
    error: z.string().optional(),
  }),
]);
export type SessionEvent = z.infer<typeof sessionEventSchema>;

const saidViaSchema = z.enum(["voice", "typed", "tap"]);

export const agentSteerSchema = z.object({
  type: z.literal("agent.steer"),
  steerId: z.string(),
  runId: z.string(),
  text: z.string(),
  via: saidViaSchema,
  delivery: z.enum(["steer", "queue"]),
  state: z.enum(["queued", "delivered", "carried", "dropped"]),
  nextRunId: z.string().nullish(),
});
export type AgentSteer = z.infer<typeof agentSteerSchema>;

const inputKindSchema = z.enum(["approval", "question", "handoff", "secret"]);

export const inputRequestedSchema = z.object({
  type: z.literal("input.requested"),
  requestId: z.string(),
  runId: z.string(),
  kind: inputKindSchema,
  prompt: z.string(),
  choices: z.array(z.string()).default([]),
  tool: z.string().nullish(),
  arguments: z.string().nullish(),
  digest: z.string().nullish(),
  destination: z.string().nullish(),
  reason: z.string().nullish(),
});
export type InputRequested = z.infer<typeof inputRequestedSchema>;

const inputOutcomeSchema = z.enum(["approved", "denied", "answered", "provided", "declined", "expired", "cancelled"]);
export type InputOutcome = z.infer<typeof inputOutcomeSchema>;

export const streamEventSchema = z.discriminatedUnion("type", [
  stateEventSchema,
  threadEventSchema,
  z.object({
    type: z.literal("transcript.delta"),
    role: z.enum(["user", "assistant"]),
    text: z.string(),
    itemId: z.string().optional(),
    final: z.boolean().optional(),
    reasoning: z.string().optional(),
    via: saidViaSchema.optional(),
    display: z.string().optional(),
  }),
  z.object({ type: z.literal("barge_in"), by: z.enum(["voice", "tap"]), itemId: z.string() }),
  z.object({
    type: z.literal("widget.render"),
    widget: z.object({ id: z.string(), type: z.string(), props: z.unknown() }),
  }),
  z.object({ type: z.literal("widget.update"), id: z.string(), patch: z.record(z.unknown()) }),
  z.object({
    type: z.literal("agent.update"),
    runId: z.string(),
    task: z.string(),
    status: agentRunStatusSchema,
    phase: z.string().nullish(),
    reasoning: z.string().nullish(),
    result: z.string().nullish(),
    quiet: z.boolean().nullish(),
  }),
  z.object({ type: z.literal("agent.plan"), runId: z.string(), steps: z.array(agentPlanStepSchema) }),
  agentSteerSchema,
  inputRequestedSchema,
  z.object({
    type: z.literal("input.resolved"),
    requestId: z.string(),
    runId: z.string(),
    kind: inputKindSchema,
    outcome: inputOutcomeSchema,
    answer: z.string().nullish(),
  }),
  z.object({ type: z.literal("usage"), usage: usageRecordSchema }),
]);
export type StreamEvent = z.infer<typeof streamEventSchema>;

export const streamItemSchema = z.object({
  seq: z.number().int().nullish(),
  threadId: z.string(),
  at: z.number(),
  event: streamEventSchema,
});
export type StreamItem = z.infer<typeof streamItemSchema>;
