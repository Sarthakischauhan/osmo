import { z } from "zod";

export const modelOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  provider: z.string(),
  providerLabel: z.string(),
  via: z.enum(["subscription", "api_key"]),
  inputPerM: z.number().nullish(),
  outputPerM: z.number().nullish(),
  cachedPerM: z.number().nullish(),
});
export type ModelOption = z.infer<typeof modelOptionSchema>;

export const spendSchema = z.object({
  days: z.number(),
  totalUsd: z.number(),
  voiceUsd: z.number(),
  agentUsd: z.number(),
  unpricedCalls: z.number(),
  tasks: z.number(),
  perTaskUsd: z.number().nullable(),
  models: z.array(z.object({ model: z.string(), calls: z.number(), inputTokens: z.number(), outputTokens: z.number(), usd: z.number(), unpriced: z.number().default(0) })),
  recentTasks: z.array(z.object({ runId: z.string(), task: z.string(), status: z.string(), calls: z.number(), usd: z.number(), models: z.array(z.string()), seconds: z.number().nullish(), at: z.number() })),
});
export type Spend = z.infer<typeof spendSchema>;

export const agentModelStateSchema = z.object({
  chosen: z.string().nullable(),
  effective: z.string(),
  source: z.enum(["chosen", "configured", "automatic"]),
  options: z.array(modelOptionSchema),
  notes: z.array(z.string()).default([]),
  price: modelOptionSchema.nullish(),
  spend: spendSchema.nullish(),
});
export type AgentModelState = z.infer<typeof agentModelStateSchema>;

const errorSchema = z.object({ detail: z.string() });

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

async function parse(response: Response | undefined): Promise<AgentModelState> {
  if (response === undefined) throw new Error("Could not reach the server");
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const detail = errorSchema.safeParse(body);
    throw new Error(detail.success ? detail.data.detail : `Request failed (HTTP ${response.status})`);
  }
  return agentModelStateSchema.parse(body);
}

export function agentModelApi(fetcher: Fetcher = (input, init) => fetch(input, init)) {
  return {
    get: () => fetcher("/agent-model").catch(() => undefined).then(parse),
    set: (model: string | null) =>
      fetcher("/agent-model", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model }) })
        .catch(() => undefined)
        .then(parse),
  };
}

export function groupOptions(options: readonly ModelOption[]): { provider: string; label: string; via: ModelOption["via"]; models: ModelOption[] }[] {
  const groups = new Map<string, { provider: string; label: string; via: ModelOption["via"]; models: ModelOption[] }>();
  for (const option of options) {
    const group = groups.get(option.provider) ?? { provider: option.provider, label: option.providerLabel, via: option.via, models: [] };
    group.models.push(option);
    groups.set(option.provider, group);
  }
  return [...groups.values()];
}

export function modelName(id: string): string {
  return id.split(":", 2)[1] ?? id;
}

function rate(value: number): string {
  if (Number.isInteger(value)) return `$${value}`;
  return `$${Number(value.toFixed(3))}`;
}

export function priceLine(option: Pick<ModelOption, "inputPerM" | "outputPerM" | "cachedPerM"> | null | undefined): string | undefined {
  if (option?.inputPerM == null || option.outputPerM == null) return undefined;
  const cached = option.cachedPerM != null ? ` · ${rate(option.cachedPerM)} cached` : "";
  return `${rate(option.inputPerM)} in · ${rate(option.outputPerM)} out${cached} per 1M tokens`;
}
