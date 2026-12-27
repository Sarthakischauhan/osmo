/** Every conversation's runs: those still going and those that ended in the last `sinceMs` (all of them when absent). */
import { useCallback } from "react";
import { type Runs, fetchRuns, reduceRuns, runsFrom } from "@/lib/runs";
import { useFollow } from "@/stream/useFollow";

const NO_RUNS: Runs = {};

export function useRuns(sinceMs?: number, onError?: () => void): Runs {
  const load = useCallback(async () => {
    const listed = await fetchRuns(sinceMs === undefined ? 0 : Date.now() - sinceMs);
    return { state: runsFrom(listed), cursor: listed.cursor };
  }, [sinceMs]);
  return useFollow(NO_RUNS, reduceRuns, load, onError);
}
