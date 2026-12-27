/**
 * A view kept from the event stream: a snapshot the server gives, plus every event after it, applied once.
 *
 * Events that arrive while the snapshot is on its way are held, then applied from where the snapshot ends (its
 * `cursor`), so nothing is lost or counted twice however the two race.
 */
import type { StreamItem } from "@osmo/composer";

export interface Following<S> {
  state: S;
  cursor: number;
  held: readonly StreamItem[] | undefined;
}

export type FollowAction<S> = { kind: "loading"; state?: S } | { kind: "loaded"; state: S; cursor: number } | { kind: "failed" } | { kind: "item"; item: StreamItem };

export type Apply<S> = (state: S, item: StreamItem) => S;

export function following<S>(state: S): Following<S> {
  return { state, cursor: 0, held: undefined };
}

export function follow<S>(apply: Apply<S>) {
  const take = (view: Following<S>, item: StreamItem): Following<S> => {
    if (typeof item.seq === "number" && item.seq <= view.cursor) return view;
    const state = apply(view.state, item);
    const cursor = item.seq ?? view.cursor;
    return state === view.state && cursor === view.cursor ? view : { ...view, state, cursor };
  };
  return (view: Following<S>, action: FollowAction<S>): Following<S> => {
    switch (action.kind) {
      case "loading":
        return { state: action.state ?? view.state, cursor: action.state === undefined ? view.cursor : 0, held: action.state === undefined ? (view.held ?? []) : [] };
      case "loaded":
        return (view.held ?? []).reduce(take, { state: action.state, cursor: action.cursor, held: undefined });
      case "failed":
        return (view.held ?? []).reduce(take, { ...view, held: undefined });
      case "item":
        return view.held === undefined ? take(view, action.item) : { ...view, held: [...view.held, action.item] };
    }
  };
}
