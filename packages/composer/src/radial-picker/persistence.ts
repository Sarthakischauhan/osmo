import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { type VoiceModel, type VoiceSelection, effortSchema, voiceSelectionSchema } from "../protocol";
import { type PickMemory, emptyMemory, onModel, pickModel, remember, selectable, speaks } from "./reducer";

export const PICK_STORAGE_KEY = "osmo.voice-pick.v2";
export const MEMORY_STORAGE_KEY = "osmo.voice-memory.v1";

const memorySchema = z.object({
  providers: z.record(z.string()),
  models: z.record(z.object({ voice: z.string(), effort: effortSchema.optional() })),
});

export function defaultPick(registry: readonly VoiceModel[]): VoiceSelection | undefined {
  const first = registry.find(selectable) ?? registry.find(speaks);
  return first ? pickModel(first, { model: first.id, voice: first.defaultVoice }) : undefined;
}

export function restorePick(saved: string | null, registry: readonly VoiceModel[]): VoiceSelection | undefined {
  const fallback = defaultPick(registry);
  if (saved === null) return fallback;
  let raw: unknown;
  try {
    raw = JSON.parse(saved);
  } catch {
    return fallback;
  }
  const parsed = voiceSelectionSchema.safeParse(raw);
  if (!parsed.success) return fallback;
  const model = registry.find((m) => m.id === parsed.data.model && speaks(m));
  if (!model) return fallback;
  const usable = registry.find((m) => m.id === fallback?.model);
  if (model.locked === true && usable !== undefined && selectable(usable)) return fallback;
  return onModel(model, parsed.data);
}

export function restoreMemory(saved: string | null): PickMemory {
  if (saved === null) return emptyMemory;
  try {
    const parsed = memorySchema.safeParse(JSON.parse(saved));
    return parsed.success ? parsed.data : emptyMemory;
  } catch {
    return emptyMemory;
  }
}

export function readSavedPick(key = PICK_STORAGE_KEY): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage unavailable: the pick still applies for this page.
  }
}

export function usePersistedPick(
  registry: readonly VoiceModel[],
  key = PICK_STORAGE_KEY,
  memoryKey = MEMORY_STORAGE_KEY,
): [VoiceSelection | undefined, (next: VoiceSelection) => void, PickMemory] {
  const [pick, setPick] = useState<VoiceSelection | undefined>(() => restorePick(readSavedPick(key), registry));
  const [memory, setMemory] = useState<PickMemory>(() => restoreMemory(readSavedPick(memoryKey)));
  const registryRef = useRef(registry);
  registryRef.current = registry;
  useEffect(() => {
    setPick(restorePick(readSavedPick(key), registry));
  }, [registry, key]);
  const save = useCallback(
    (next: VoiceSelection) => {
      write(key, next);
      setPick(next);
      setMemory((previous) => {
        const updated = remember(previous, registryRef.current, next);
        write(memoryKey, updated);
        return updated;
      });
    },
    [key, memoryKey],
  );
  return [pick, save, memory];
}
