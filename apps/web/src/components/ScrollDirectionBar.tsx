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
  /**
   * A selector for the elements inside `target` the bars stand for, one bar each (the conversation's questions). Without
   * it the bars are evenly spaced scroll positions.
   */
  marks?: string;
}

/** How many bars the indicator draws, top to bottom, when they are positions (no `marks`). */
export const SCROLL_BARS = 9;

/** The bar for scroll position `ratio` (0 top .. 1 bottom). */
export function activeBar(ratio: number, bars: number = SCROLL_BARS): number {
  return Math.min(bars - 1, Math.max(0, Math.round(ratio * (bars - 1))));
}

/** How far down the view a mark must reach to be the one being read, as a fraction of the view's height. */
const READING_LINE = 0.35;

/**
 * The mark being read: the last one whose top is above the reading line, or the last of all once the view is at the
 * bottom (a short last answer never reaches the line). `tops` are the marks' offsets in the scrolled content, in order.
 */
export function activeMark(tops: readonly number[], scrollTop: number, clientHeight: number, scrollHeight: number): number {
  if (tops.length === 0) return -1;
  if (scrollTop >= scrollHeight - clientHeight - EDGE_PX) return tops.length - 1;
  const line = scrollTop + clientHeight * READING_LINE;
  let active = 0;
  tops.forEach((top, i) => {
    if (top <= line) active = i;
  });
  return active;
}

interface Bars {
  /** One per bar: what it stands for (a question's text), when it stands for a mark. */
  labels: string[];
  active: number;
}

const NO_BARS: Bars = { labels: [], active: -1 };

/** The marks under `el` (in order) and their tops in its scrolled content. */
function marksOf(el: HTMLElement, selector: string): { nodes: HTMLElement[]; tops: number[] } {
  const nodes = [...el.querySelectorAll<HTMLElement>(selector)];
  const origin = el.getBoundingClientRect().top - el.scrollTop;
  return { nodes, tops: nodes.map((node) => node.getBoundingClientRect().top - origin) };
}

/**
 * The scroll position of an `.osmo-scroll` container (whose native bar is hidden) as a column of thin linear bars. With
 * `marks`, a bar is a mark (a question in the conversation): the one being read is bright and longest, hovering one
 * shows what it is, and clicking it scrolls there. Without, the bars are evenly spaced positions.
 */
export function ScrollDirectionBar({ target, label = "Scroll position", marks }: ScrollDirectionBarProps) {
  const [bars, setBars] = useState<Bars>(NO_BARS);

  const sync = useCallback(() => {
    const el = target.current;
    if (!el) return;
    const metrics = computeScrollMetrics(el.scrollTop, el.scrollHeight, el.clientHeight);
    if (!metrics.scrollable) {
      setBars(NO_BARS);
      return;
    }
    if (marks === undefined) {
      setBars({ labels: Array.from({ length: SCROLL_BARS }, () => ""), active: activeBar(metrics.ratio) });
      return;
    }
    const { nodes, tops } = marksOf(el, marks);
    // One question is nothing to move between.
    if (nodes.length < 2) {
      setBars(NO_BARS);
      return;
    }
    const labels = nodes.map((node) => (node.textContent ?? "").replace(/\s+/g, " ").trim());
    const active = activeMark(tops, el.scrollTop, el.clientHeight, el.scrollHeight);
    setBars((previous) => (previous.active === active && previous.labels.join("\n") === labels.join("\n") ? previous : { labels, active }));
  }, [target, marks]);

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
    mutation?.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      resize?.disconnect();
      mutation?.disconnect();
    };
  }, [target, sync]);

  const scrollTo = (bar: number) => {
    const el = target.current;
    if (!el) return;
    if (marks !== undefined) {
      const { tops } = marksOf(el, marks);
      const top = tops[bar];
      // A little room above the question, so it does not sit on the view's edge.
      if (top !== undefined) el.scrollTo({ top: Math.max(0, Math.round(top - 16)), behavior: "smooth" });
      return;
    }
    const max = Math.max(0, el.scrollHeight - el.clientHeight);
    el.scrollTo({ top: Math.round((max * bar) / (SCROLL_BARS - 1)), behavior: "smooth" });
  };

  if (bars.labels.length === 0) return null;

  return (
    <div className="osmo-scroll-indicator" role="group" aria-label={label} data-marks={marks !== undefined || undefined}>
      {bars.labels.map((text, bar) => {
        const name = text !== "" ? text : `${Math.round((bar / Math.max(1, bars.labels.length - 1)) * 100)}%`;
        return (
          <button
            key={bar}
            type="button"
            className="osmo-scroll-bar"
            data-state={bar === bars.active ? "active" : Math.abs(bar - bars.active) === 1 ? "near" : undefined}
            aria-label={`Scroll to ${name}`}
            title={text !== "" ? text : undefined}
            aria-current={bar === bars.active || undefined}
            onClick={() => scrollTo(bar)}
          >
            <span aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}
