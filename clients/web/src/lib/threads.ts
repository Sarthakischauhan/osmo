import { agentRunStatusSchema, streamEventSchema, streamItemSchema, threadSchema, type Thread } from "@osmo/composer";
import { z } from "zod";

export const agentRunSchema = z.object({
  runId: z.string(),
  threadId: z.string(),
  task: z.string(),
  status: agentRunStatusSchema,
  result: z.string().nullish(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type AgentRun = z.infer<typeof agentRunSchema>;

function known<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, raw: unknown): T[] {
  const parsed = schema.safeParse(raw);
  return parsed.success ? [parsed.data] : [];
}

const threadDetailSchema = z.object({
  thread: threadSchema,
  cursor: z.number().int(),
  events: z.array(z.unknown()).transform((items) => items.flatMap((item) => known(streamItemSchema, item))),
  live: z.array(z.unknown()).transform((events) => events.flatMap((event) => known(streamEventSchema, event))),
  messages: z.array(z.object({ id: z.number() })),
});
export type ThreadDetail = z.infer<typeof threadDetailSchema>;

const threadListSchema = z.object({ threads: z.array(threadSchema) });

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

async function call<T>(fetcher: Fetcher, url: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>, init?: RequestInit): Promise<T> {
  const response = await fetcher(url, init);
  if (!response.ok) throw new Error(`${init?.method ?? "GET"} ${url} answered ${response.status}`);
  return schema.parse(await response.json());
}

function jsonBody(method: string, body: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

export function threadApi(fetcher: Fetcher = (url, init) => fetch(url, init)) {
  return {
    list: async () => (await call(fetcher, "/api/threads", threadListSchema)).threads,
    get: (id: string) => call(fetcher, `/api/threads/${encodeURIComponent(id)}`, threadDetailSchema),
    create: () => call(fetcher, "/api/threads", threadSchema, jsonBody("POST", {})),
    rename: (id: string, title: string) => call(fetcher, `/api/threads/${encodeURIComponent(id)}`, threadSchema, jsonBody("PATCH", { title })),
    fork: (id: string) => call(fetcher, `/api/threads/${encodeURIComponent(id)}/fork`, threadSchema, jsonBody("POST", {})),
    remove: async (id: string) => {
      const response = await fetcher(`/api/threads/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!response.ok && response.status !== 404) throw new Error(`DELETE thread answered ${response.status}`);
    },
  };
}
export type ThreadApi = ReturnType<typeof threadApi>;

export type ThreadGroup = "Today" | "Yesterday" | "Previous 7 days" | "Older";
const GROUPS: ThreadGroup[] = ["Today", "Yesterday", "Previous 7 days", "Older"];
const DAY_MS = 86_400_000;

function startOfDay(ms: number): number {
  const day = new Date(ms);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

function threadGroup(updatedAt: number, now: number): ThreadGroup {
  const today = startOfDay(now);
  const at = updatedAt * 1000;
  if (at >= today) return "Today";
  if (at >= today - DAY_MS) return "Yesterday";
  if (at >= today - 7 * DAY_MS) return "Previous 7 days";
  return "Older";
}

export function groupThreads(threads: readonly Thread[], now: number): { group: ThreadGroup; threads: Thread[] }[] {
  const sorted = [...threads].sort((a, b) => b.updatedAt - a.updatedAt);
  return GROUPS.map((group) => ({ group, threads: sorted.filter((t) => threadGroup(t.updatedAt, now) === group) })).filter(
    (g) => g.threads.length > 0,
  );
}

export function relativeTime(updatedAt: number, now: number): string {
  const at = new Date(updatedAt * 1000);
  const group = threadGroup(updatedAt, now);
  if (group === "Today") return at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (group === "Yesterday") return "Yesterday";
  return at.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function insertAfter(threads: readonly Thread[], after: string, thread: Thread): Thread[] {
  const rest = threads.filter((t) => t.id !== thread.id);
  const at = rest.findIndex((t) => t.id === after);
  return at === -1 ? [thread, ...rest] : [...rest.slice(0, at + 1), thread, ...rest.slice(at + 1)];
}
