import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SpendSection } from "../src/components/AgentModelDialog";
import { describe, expect, it } from "vitest";
import { type ModelOption, agentModelApi, agentModelStateSchema, groupOptions, modelName, priceLine } from "../src/providers/agentModel";

const option = (id: string, provider: string, providerLabel: string, via: ModelOption["via"] = "api_key"): ModelOption => ({
  id,
  label: modelName(id),
  provider,
  providerLabel,
  via,
});

describe("agent model picker", () => {
  it("groups options by provider in the server's order", () => {
    const groups = groupOptions([option("openai:gpt-5", "openai", "OpenAI", "subscription"), option("gemini:gemini-2.5-pro", "gemini", "Gemini"), option("openai:gpt-4o", "openai", "OpenAI", "subscription")]);
    expect(groups.map((g) => [g.label, g.via, g.models.map((m) => m.label)])).toEqual([
      ["OpenAI", "subscription", ["gpt-5", "gpt-4o"]],
      ["Gemini", "api_key", ["gemini-2.5-pro"]],
    ]);
  });

  it("puts a choice and surfaces the server's refusal", async () => {
    const sent: unknown[] = [];
    const api = agentModelApi(async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ detail: "grok:grok-4.7 is not available; connect its provider first" }), { status: 400 });
    });
    await expect(api.set("grok:grok-4.7")).rejects.toThrow("not available");
    expect(sent).toEqual([{ model: "grok:grok-4.7" }]);
  });

  it("parses the state, including automatic selection", async () => {
    const body = { chosen: null, effective: "gemini:gemini-3.7-flash", source: "automatic", options: [], notes: ["xAI: no text models"] };
    const state = await agentModelApi(async () => new Response(JSON.stringify(body))).get();
    expect(modelName(state.effective)).toBe("gemini-3.7-flash");
    expect(state.notes).toHaveLength(1);
  });
});

describe("model prices and spend", () => {
  it("reads a price per million tokens as people say it", () => {
    expect(priceLine({ inputPerM: 2, outputPerM: 6, cachedPerM: 0.3 })).toBe("$2 in · $6 out · $0.3 cached per 1M tokens");
    expect(priceLine({ inputPerM: 0.75, outputPerM: 4.5, cachedPerM: 0.075 })).toBe("$0.75 in · $4.5 out · $0.075 cached per 1M tokens");
    expect(priceLine({ inputPerM: 1.75, outputPerM: 14 })).toBe("$1.75 in · $14 out per 1M tokens");
    expect(priceLine({ inputPerM: null, outputPerM: null })).toBeUndefined();
    expect(priceLine(undefined)).toBeUndefined();
  });

  it("parses the settings' price and spend, and an older server's answer without them", () => {
    const base = { chosen: null, effective: "grok:grok-4.7", source: "automatic", options: [], notes: [] };
    expect(agentModelStateSchema.parse(base).spend).toBeUndefined();
    const spend = {
      days: 30, totalUsd: 0.42, voiceUsd: 0, agentUsd: 0.42, unpricedCalls: 3, tasks: 2, perTaskUsd: 0.21,
      models: [{ model: "grok:grok-4.7", calls: 5, inputTokens: 12000, outputTokens: 900, usd: 0.42 }],
      recentTasks: [{ runId: "r1", task: "open a PR", status: "completed", calls: 3, usd: 0.3, models: ["grok:grok-4.7"], seconds: 12.5, at: 1 }],
    };
    const parsed = agentModelStateSchema.parse({ ...base, price: { ...option("grok:grok-4.7", "grok", "xAI"), inputPerM: 2, outputPerM: 6 }, spend });
    expect(parsed.spend?.models[0]?.unpriced).toBe(0);
    expect(priceLine(parsed.price)).toBe("$2 in · $6 out per 1M tokens");
  });
});

describe("the usage and cost section", () => {
  it("shows the totals, each model and the latest tasks", () => {
    const html = renderToStaticMarkup(createElement(SpendSection, { spend: {
      days: 30, totalUsd: 0.42, voiceUsd: 0, agentUsd: 0.42, unpricedCalls: 1, tasks: 1, perTaskUsd: 0.42,
      models: [{ model: "grok:grok-4.7", calls: 5, inputTokens: 12000, outputTokens: 900, usd: 0.42, unpriced: 0 }, { model: "grok:grok-voice", calls: 1, inputTokens: 10, outputTokens: 10, usd: 0, unpriced: 1 }],
      recentTasks: [{ runId: "r1", task: "open a PR on osmo", status: "completed", calls: 3, usd: 0.42, models: ["grok:grok-4.7"], seconds: 12.5, at: 1 }],
    } }));
    expect(html).toContain("Last 30 days");
    expect(html).toContain("$0.42");
    expect(html).toContain("grok-4.7");
    expect(html).toContain("unpriced");
    expect(html).toContain("open a PR on osmo");
    expect(html).toContain("13 s");
    expect(html).toContain("1 call has no list price");
  });
});
