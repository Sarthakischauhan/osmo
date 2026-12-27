import { type VoiceModel, sessionEventSchema } from "@osmo/composer";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { type ProviderInfo, providersResponseSchema } from "./ConnectProvider";

export interface ServerCatalog {
  models: VoiceModel[];
  providers: ProviderInfo[];
}

export type Fetcher = (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;

const RETRY_FIRST_MS = 1000;
const RETRY_MAX_MS = 10_000;

export function retryDelay(attempt: number): number {
  return Math.min(RETRY_FIRST_MS * 2 ** attempt, RETRY_MAX_MS);
}

async function json(fetcher: Fetcher, url: string, signal?: AbortSignal): Promise<unknown> {
  const response = await fetcher(url, { signal });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
}

async function fetchCatalog(fetcher: Fetcher, signal?: AbortSignal): Promise<ServerCatalog> {
  const [modelsBody, providersBody] = await Promise.all([json(fetcher, "/voice-models", signal), json(fetcher, "/providers", signal)]);
  const models = sessionEventSchema.parse(modelsBody);
  if (models.type !== "models") throw new Error(`/voice-models answered a ${models.type} event`);
  return { models: models.models, providers: providersResponseSchema.parse(providersBody).providers };
}

export interface CatalogState {
  catalog: ServerCatalog | undefined;
  error: string | undefined;
}

export type CatalogOutcome = { kind: "loaded"; catalog: ServerCatalog } | { kind: "failed"; error: string };

export function nextCatalogState(state: CatalogState, outcome: CatalogOutcome): CatalogState {
  return outcome.kind === "loaded" ? { catalog: outcome.catalog, error: undefined } : { ...state, error: outcome.error };
}

function failureMessage(error: unknown): string {
  return `Can't reach the Osmo server (${error instanceof Error ? error.message : String(error)}); retrying…`;
}

export async function loadCatalog(
  fetcher: Fetcher,
  signal: AbortSignal,
  wait: (ms: number, signal: AbortSignal) => Promise<void>,
  report: (outcome: CatalogOutcome) => void,
): Promise<ServerCatalog | undefined> {
  for (let attempt = 0; !signal.aborted; attempt++) {
    try {
      const catalog = await fetchCatalog(fetcher, signal);
      report({ kind: "loaded", catalog });
      return catalog;
    } catch (error) {
      if (signal.aborted) break;
      report({ kind: "failed", error: failureMessage(error) });
      await wait(retryDelay(attempt), signal);
    }
  }
  return undefined;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      window.clearTimeout(timer);
      resolve();
    });
  });
}

export function useServerCatalog(fetcher: Fetcher = (url, init) => fetch(url, init)): [CatalogState, () => void] {
  const [state, report] = useReducer(nextCatalogState, { catalog: undefined, error: undefined });
  const [generation, setGeneration] = useState(0);
  const fetcherRef = useRef(fetcher);
  useEffect(() => {
    const controller = new AbortController();
    void loadCatalog(fetcherRef.current, controller.signal, sleep, report);
    return () => controller.abort();
  }, [generation]);
  const refresh = useCallback(() => setGeneration((n) => n + 1), []);
  return [state, refresh];
}
