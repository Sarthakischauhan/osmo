/**
 * `useFollow` is a view over the stream: `load` reads the snapshot (again whenever the connection reopens), `apply` adds each event after it.
 * `useStream` calls a handler for each event as it happens, for what is not kept (a sound, a title, the running cost).
 */
import type { StreamItem } from "@osmo/composer";
import { useEffect, useMemo, useReducer, useRef } from "react";
import { type Apply, follow, following } from "./follow";
import { streamSource } from "./source";

export interface Snapshot<S> {
  state: S;
  cursor: number;
}

export function useFollow<S>(empty: S, apply: Apply<S>, load: () => Promise<Snapshot<S>>, onError?: () => void): S {
  const reducer = useMemo(() => follow(apply), [apply]);
  const [view, dispatch] = useReducer(reducer, following(empty));
  const failed = useRef(onError);
  failed.current = onError;
  useEffect(() => {
    let newest = 0;
    const read = () => {
      const mine = ++newest;
      dispatch({ kind: "loading" });
      load().then(
        ({ state, cursor }) => {
          if (mine === newest) dispatch({ kind: "loaded", state, cursor });
        },
        () => {
          if (mine !== newest) return;
          dispatch({ kind: "failed" });
          failed.current?.();
        },
      );
    };
    dispatch({ kind: "loading", state: empty });
    const stop = streamSource.listen({ onItem: (item) => dispatch({ kind: "item", item }), onOpen: read });
    return () => {
      newest = -1;
      stop();
    };
  }, [empty, load]);
  return view.state;
}

export function useStream(handler: (item: StreamItem) => void): void {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => streamSource.listen({ onItem: (item) => latest.current(item) }), []);
}
