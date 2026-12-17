import { type RefObject, useCallback, useEffect, useState } from "react";

export interface ScrollDirectionMetrics {
  scrollable: boolean;
  canUp: boolean;
  canDown: boolean;
  ratio: number;
}

const EDGE_PX = 4;
const STEP_FRACTION = 0.65;

export function computeScrollMetrics(scrollTop: number, scrollHeight: number, clientHeight: number): ScrollDirectionMetrics {
  const max = scrollHeight - clientHeight;
  if (max <= EDGE_PX || clientHeight <= 0) {
    return { scrollable: false, canUp: false, canDown: false, ratio: 0.5 };
  }
  const clamped = Math.min(max, Math.max(0, scrollTop));
  return {
    scrollable: true,
    canUp: clamped > EDGE_PX,
    canDown: clamped < max - EDGE_PX,
    ratio: max > 0 ? clamped / max : 0.5,
  };
}

export interface ScrollDirectionBarProps {
  target: RefObject<HTMLElement | null>;
  label?: string;
}

/** How many bars the indicator draws, top to bottom. */
export const SCROLL_BARS = 9;

/** The bar for scroll position `ratio` (0 top .. 1 bottom). */
export function activeBar(ratio: number, bars: number = SCROLL_BARS): number {
  return Math.min(bars - 1, Math.max(0, Math.round(ratio * (bars - 1))));
}

/**
 * The scroll position of an `.osmo-scroll` container (whose native bar is hidden) as a column of thin linear bars:
 * the bar at the current position is bright and longest, its neighbours a little brighter. A bar scrolls there.
 */
export function ScrollDirectionBar({ target, label = "Scroll position" }: ScrollDirectionBarProps) {
  const [metrics, setMetrics] = useState<ScrollDirectionMetrics>({
    scrollable: false,
    canUp: false,
    canDown: false,
    ratio: 0.5,
  });

  const sync = useCallback(() => {
    const el = target.current;
    if (!el) return;
    setMetrics(computeScrollMetrics(el.scrollTop, el.scrollHeight, el.clientHeight));
  }, [target]);

  useEffect(() => {
    const el = target.current;
    if (!el) return;
    sync();
    const onScroll = () => sync();
    el.addEventListener("scroll", onScroll, { passive: true });
    const resize = typeof ResizeObserver !== "undefined" ? new ResizeObserver(sync) : undefined;
    resize?.observe(el);
    const firstChild = el.firstElementChild;
    if (firstChild) resize?.observe(firstChild);
    const mutation = typeof MutationObserver !== "undefined" ? new MutationObserver(sync) : undefined;
    mutation?.observe(el, { childList: true, subtree: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      resize?.disconnect();
      mutation?.disconnect();
    };
  }, [target, sync]);

  const scrollTo = (bar: number) => {
    const el = target.current;
    if (!el) return;
    const max = Math.max(0, el.scrollHeight - el.clientHeight);
    el.scrollTo({ top: Math.round((max * bar) / (SCROLL_BARS - 1)), behavior: "smooth" });
  };

  if (!metrics.scrollable) return null;
  const active = activeBar(metrics.ratio);

  return (
    <div className="osmo-scroll-indicator" role="group" aria-label={label}>
      {Array.from({ length: SCROLL_BARS }, (_, bar) => (
        <button
          key={bar}
          type="button"
          className="osmo-scroll-bar"
          data-state={bar === active ? "active" : Math.abs(bar - active) === 1 ? "near" : undefined}
          aria-label={`Scroll to ${Math.round((bar / (SCROLL_BARS - 1)) * 100)}%`}
          aria-current={bar === active || undefined}
          onClick={() => scrollTo(bar)}
        >
          <span aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}
