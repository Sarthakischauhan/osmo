// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AGENT_LINGER_MS, BrowserWidget, addressOf, containRect, pagePoint } from "../src/browser";
import type { BrowserInput } from "../src/controls";
import type { BrowserAgentAction } from "../src/schema";
import { HtmlWidget } from "../src/html";

afterEach(cleanup);

const FRAME = "data:image/jpeg;base64,/9j/4AAQ";

describe("BrowserWidget", () => {
  it("is its own widget that wears the shared frame look, not the html widget's component", () => {
    const html = render(<HtmlWidget html="<p>x</p>" title="t" />).container;
    const browser = render(<BrowserWidget status="live" url="https://example.com/" frame={FRAME} />).container;
    for (const selector of ["section.osmo-frame", "header.osmo-frame-bar", ".osmo-frame-title", ".osmo-frame-tools", ".osmo-frame-viewport", ".osmo-frame-readout", "button.osmo-icon-button"]) {
      expect(html.querySelector(selector), `html ${selector}`).not.toBeNull();
      expect(browser.querySelector(selector), `browser ${selector}`).not.toBeNull();
    }
    expect(browser.querySelector("iframe")).toBeNull();
    expect(html.querySelector(".osmo-browser")).toBeNull();
  });

  it("shows the address in the title, a live readout, and the latest frame", () => {
    render(<BrowserWidget status="live" url="https://example.com/" frame={FRAME} />);
    const address = document.querySelector(".osmo-frame-title");
    expect(address?.getAttribute("title")).toBe("https://example.com/");
    expect(address?.querySelector(".osmo-browser-host")?.textContent).toBe("example.com");
    expect(screen.getByRole("toolbar", { name: "Agent browser · https://example.com/ controls" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Live");
    expect(document.querySelector("img")?.getAttribute("src")).toBe(FRAME);
  });

  it("says it is starting until the first frame, and ended with the last frame kept", () => {
    const { rerender } = render(<BrowserWidget status="live" />);
    expect(screen.getByText("Starting the browser…")).toBeTruthy();
    expect(document.querySelector("img")).toBeNull();
    rerender(<BrowserWidget status="ended" url="https://example.com/" frame={FRAME} />);
    expect(screen.getByRole("status").textContent).toBe("Ended");
    expect(document.querySelector("img")?.getAttribute("src")).toBe(FRAME);
  });

  it("opens fullscreen like the html widget, keeps streaming there, and closes", () => {
    const { rerender } = render(<BrowserWidget status="live" url="https://example.com/" frame={FRAME} />);
    fireEvent.click(screen.getByRole("button", { name: "Open fullscreen" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.querySelectorAll("img")).toHaveLength(1);
    expect(document.querySelectorAll("img")).toHaveLength(1);
    const next = "data:image/jpeg;base64,/9j/4BBB";
    rerender(<BrowserWidget status="live" url="https://example.com/" frame={next} />);
    expect(screen.getByRole("dialog").querySelector("img")?.getAttribute("src")).toBe(next);
    fireEvent.click(screen.getByRole("button", { name: "Close fullscreen" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector("img")?.getAttribute("src")).toBe(next);
  });
});

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, width, height, x: left, y: top, right: left + width, bottom: top + height, toJSON: () => ({}) };
}

describe("pagePoint", () => {
  const frame = { width: 800, height: 600 };

  it("maps a point of a frame that fills its box to fractions of the page", () => {
    expect(pagePoint(rect(10, 20, 400, 300), frame, 10, 20)).toEqual({ x: 0, y: 0 });
    expect(pagePoint(rect(10, 20, 400, 300), frame, 210, 170)).toEqual({ x: 0.5, y: 0.5 });
    expect(pagePoint(rect(10, 20, 400, 300), frame, 110, 245)).toEqual({ x: 0.25, y: 0.75 });
  });

  it("leaves out the bars object-fit: contain leaves beside a frame that is taller than its box", () => {
    // The page is drawn 400 wide in the middle of an 800 x 300 box: 200 of bar on each side.
    const box = rect(0, 0, 800, 300);
    expect(pagePoint(box, frame, 400, 150)).toEqual({ x: 0.5, y: 0.5 });
    expect(pagePoint(box, frame, 200, 0)).toEqual({ x: 0, y: 0 });
    expect(pagePoint(box, frame, 100, 150)).toBeUndefined();
    expect(pagePoint(box, frame, 700, 150)).toBeUndefined();
  });

  it("leaves out the bars above and below a frame that is wider than its box", () => {
    // The page is drawn 400 x 300 in a 400 x 500 box: 100 of bar above and below.
    const box = rect(0, 0, 400, 500);
    expect(pagePoint(box, frame, 200, 250)).toEqual({ x: 0.5, y: 0.5 });
    expect(pagePoint(box, frame, 200, 50)).toBeUndefined();
    expect(pagePoint(box, frame, 200, 450)).toBeUndefined();
  });

  it("knows no page before the frame has loaded", () => {
    expect(pagePoint(rect(0, 0, 400, 300), { width: 0, height: 0 }, 10, 10)).toBeUndefined();
  });
});

describe("BrowserWidget in fullscreen", () => {
  /** Opens fullscreen and makes the frame 800 x 600 shown in a 400 x 400 box at (100, 50): the page is 400 x 300, 50 of bar above and below. */
  function open(props: { status: "live" | "ended" }, onInput?: (input: BrowserInput) => void, onClose?: () => void) {
    render(<BrowserWidget {...props} url="https://example.com/" frame={FRAME} onInput={onInput} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Open fullscreen" }));
    const image = screen.getByRole("dialog").querySelector("img");
    if (!image) throw new Error("no frame");
    Object.defineProperty(image, "naturalWidth", { value: 800 });
    Object.defineProperty(image, "naturalHeight", { value: 600 });
    image.getBoundingClientRect = () => rect(100, 50, 400, 400);
    return screen.getByRole("dialog").querySelector<HTMLElement>(".osmo-frame-viewport");
  }

  it("sends the user's click, as fractions of the page", () => {
    const onInput = vi.fn();
    const page = open({ status: "live" }, onInput);
    if (!page) throw new Error("no page");
    fireEvent.click(page, { clientX: 200, clientY: 250 });
    expect(onInput).toHaveBeenCalledWith({ type: "browser.click", x: 0.25, y: 0.5 });
    // On a bar, not the page: nothing happens.
    fireEvent.click(page, { clientX: 200, clientY: 60 });
    expect(onInput).toHaveBeenCalledTimes(1);
  });

  it("sends a scroll where the pointer is and keeps the page behind from scrolling", () => {
    const onInput = vi.fn();
    const page = open({ status: "live" }, onInput);
    if (!page) throw new Error("no page");
    const notPrevented = fireEvent.wheel(page, { clientX: 300, clientY: 250, deltaX: 3, deltaY: 120 });
    expect(notPrevented).toBe(false);
    expect(onInput).toHaveBeenCalledWith({ type: "browser.scroll", x: 0.5, y: 0.5, deltaX: 3, deltaY: 120 });
    // Over a bar the wheel is the browser's own.
    expect(fireEvent.wheel(page, { clientX: 300, clientY: 450, deltaY: 120 })).toBe(true);
    expect(onInput).toHaveBeenCalledTimes(1);
  });

  it("sends keys, including Enter, and leaves Escape and shortcuts alone", () => {
    const onInput = vi.fn();
    const page = open({ status: "live" }, onInput);
    if (!page) throw new Error("no page");
    expect(fireEvent.keyDown(page, { key: "a", code: "KeyA", keyCode: 65 })).toBe(false);
    expect(fireEvent.keyDown(page, { key: "Enter", code: "Enter", keyCode: 13 })).toBe(false);
    expect(onInput.mock.calls).toEqual([
      [{ type: "browser.key", key: "a", code: "KeyA", keyCode: 65 }],
      [{ type: "browser.key", key: "Enter", code: "Enter", keyCode: 13 }],
    ]);
    // A shortcut is not typed into the page, and the browser keeps it.
    expect(fireEvent.keyDown(page, { key: "r", code: "KeyR", keyCode: 82, metaKey: true })).toBe(true);
    expect(onInput).toHaveBeenCalledTimes(2);
    // Escape leaves fullscreen.
    fireEvent.keyDown(page, { key: "Escape", code: "Escape", keyCode: 27 });
    expect(onInput).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("can be focused to type, and says so", () => {
    const page = open({ status: "live" }, vi.fn());
    expect(page?.getAttribute("tabindex")).toBe("0");
    expect(page?.getAttribute("role")).toBe("application");
  });

  it("is only a view when the browser has ended or nobody handles input", () => {
    const onInput = vi.fn();
    const ended = open({ status: "ended" }, onInput);
    if (!ended) throw new Error("no page");
    fireEvent.click(ended, { clientX: 200, clientY: 250 });
    fireEvent.keyDown(ended, { key: "a", code: "KeyA", keyCode: 65 });
    expect(fireEvent.wheel(ended, { clientX: 300, clientY: 250, deltaY: 120 })).toBe(true);
    expect(onInput).not.toHaveBeenCalled();
    expect(ended.getAttribute("tabindex")).toBeNull();
    cleanup();

    const viewOnly = open({ status: "live" });
    expect(viewOnly?.getAttribute("tabindex")).toBeNull();
  });

  it("does not take input inline, only in fullscreen", () => {
    render(<BrowserWidget status="live" url="https://example.com/" frame={FRAME} onInput={vi.fn()} />);
    expect(document.querySelector(".osmo-frame-viewport")?.getAttribute("tabindex")).toBeNull();
  });

  it("closes the browser from its button while it is live, and offers no button after", () => {
    const onClose = vi.fn();
    const { rerender } = render(<BrowserWidget status="live" frame={FRAME} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Close browser" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    rerender(<BrowserWidget status="ended" frame={FRAME} onClose={onClose} />);
    expect(screen.queryByRole("button", { name: "Close browser" })).toBeNull();
  });
});

describe("BrowserWidget take over and site rules", () => {
  it("takes the browser over into fullscreen, says the user drives, and hands it back", () => {
    const onTakeOver = vi.fn();
    const onInput = vi.fn();
    const { rerender } = render(<BrowserWidget status="live" url="https://shop.test/" frame={FRAME} onInput={onInput} onTakeOver={onTakeOver} />);
    fireEvent.click(screen.getByRole("button", { name: "Take over" }));
    expect(onTakeOver).toHaveBeenCalledWith(true);
    // Fullscreen opened, so the page takes the user's input right away.
    const dialog = screen.getByRole("dialog");
    expect(dialog.querySelector(".osmo-browser-live")).not.toBeNull();

    rerender(<BrowserWidget status="live" url="https://shop.test/" frame={FRAME} control="user" onInput={onInput} onTakeOver={onTakeOver} />);
    const statuses = screen.getAllByRole("status").map((status) => status.textContent);
    expect(statuses.every((text) => text === "You")).toBe(true);
    const handBack = screen.getAllByRole("button", { name: "Hand back" })[0];
    expect(handBack?.getAttribute("aria-pressed")).toBe("true");
    if (handBack) fireEvent.click(handBack);
    expect(onTakeOver).toHaveBeenLastCalledWith(false);
  });

  it("names a trusted or blocked site, and offers no take over once ended", () => {
    const { rerender } = render(<BrowserWidget status="live" url="https://github.com/" rule="allow" onTakeOver={vi.fn()} />);
    expect(screen.getByRole("status").textContent).toBe("Trusted");
    rerender(<BrowserWidget status="live" url="https://bank.test/" rule="deny" onTakeOver={vi.fn()} />);
    expect(screen.getByRole("status").textContent).toBe("Blocked");
    rerender(<BrowserWidget status="live" url="https://news.test/" rule="ask" onTakeOver={vi.fn()} />);
    expect(screen.getByRole("status").textContent).toBe("Live");
    rerender(<BrowserWidget status="ended" url="https://news.test/" rule="ask" onTakeOver={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Take over" })).toBeNull();
  });
});

describe("the browser window's header", () => {
  it("reads like an address field: a lock and the host first for https, the path muted after it", () => {
    render(<BrowserWidget status="live" url="https://shop.example.com/cart?step=2#pay" frame={FRAME} />);
    const address = document.querySelector(".osmo-browser-address");
    expect(address?.getAttribute("data-security")).toBe("secure");
    expect(address?.querySelector(".osmo-browser-host")?.textContent).toBe("shop.example.com");
    expect(address?.querySelector(".osmo-browser-path")?.textContent).toBe("/cart?step=2#pay");
    expect(address?.querySelector("svg")).not.toBeNull();
  });

  it("warns that plain http is not secure, and shows no path for the root", () => {
    render(<BrowserWidget status="live" url="http://shop.test/" frame={FRAME} />);
    const address = document.querySelector(".osmo-browser-address");
    expect(address?.getAttribute("data-security")).toBe("insecure");
    expect(address?.textContent).toBe("Not secure: shop.test");
    expect(address?.querySelector(".osmo-browser-path")).toBeNull();
  });

  it("names the browser before it has a page, and splits other addresses not at all", () => {
    const { rerender } = render(<BrowserWidget status="live" />);
    expect(document.querySelector(".osmo-frame-title")?.textContent).toBe("Agent browser");
    rerender(<BrowserWidget status="live" url="about:blank" />);
    expect(document.querySelector(".osmo-browser-address")?.getAttribute("data-security")).toBe("other");
    expect(addressOf("not a url")).toEqual({ host: "not a url", path: "", security: "other" });
    expect(addressOf("https://example.com:8443/a")).toEqual({ host: "example.com:8443", path: "/a", security: "secure" });
  });

  it("shows it is loading while the live browser has no frame yet, and not after", () => {
    const { rerender } = render(<BrowserWidget status="live" url="https://example.com/" />);
    expect(document.querySelector(".osmo-browser-progress")).not.toBeNull();
    rerender(<BrowserWidget status="live" url="https://example.com/" frame={FRAME} />);
    expect(document.querySelector(".osmo-browser-progress")).toBeNull();
    rerender(<BrowserWidget status="ended" url="https://example.com/" />);
    expect(document.querySelector(".osmo-browser-progress")).toBeNull();
  });
});

describe("containRect", () => {
  it("is where object-fit: contain draws the frame in its box", () => {
    expect(containRect({ width: 400, height: 300 }, { width: 800, height: 600 })).toEqual({ left: 0, top: 0, width: 400, height: 300 });
    expect(containRect({ width: 800, height: 300 }, { width: 800, height: 600 })).toEqual({ left: 200, top: 0, width: 400, height: 300 });
    expect(containRect({ width: 400, height: 500 }, { width: 800, height: 600 })).toEqual({ left: 0, top: 100, width: 400, height: 300 });
    expect(containRect({ width: 400, height: 300 }, { width: 0, height: 0 })).toBeUndefined();
  });
});

describe("the agent's actions over the page", () => {
  const click: BrowserAgentAction = { kind: "click", seq: 0, x: 0.25, y: 0.5, label: "Buy now" };
  const layer = () => document.querySelector<HTMLElement>(".osmo-browser-agent");
  const track = () => document.querySelector<HTMLElement>(".osmo-browser-agent-track");

  it("puts the cursor where the agent clicked, with a ripple and what it clicked", () => {
    render(<BrowserWidget status="live" url="https://shop.test/" frame={FRAME} agent={click} />);
    expect(layer()?.getAttribute("aria-hidden")).toBe("true");
    expect(track()?.style.transform).toBe("translate(25%, 50%)");
    const ripple = document.querySelector<HTMLElement>(".osmo-browser-agent-ripple");
    expect([ripple?.style.left, ripple?.style.top]).toEqual(["25%", "50%"]);
    expect(document.querySelector(".osmo-browser-agent-caption")?.textContent).toBe("Buy now");
    // The first place is jumped to; only later ones glide.
    expect(track()?.hasAttribute("data-glide")).toBe(false);
  });

  it("outlines the field it types into, with its name and the text", () => {
    const typing: BrowserAgentAction = { kind: "type", seq: 1, x: 0.3, y: 0.2, box: { x: 0.1, y: 0.15, w: 0.4, h: 0.1 }, label: "Search", text: "boots" };
    render(<BrowserWidget status="live" url="https://shop.test/" frame={FRAME} agent={typing} />);
    const box = document.querySelector<HTMLElement>(".osmo-browser-agent-box");
    expect([box?.style.left, box?.style.top, box?.style.width, box?.style.height]).toEqual(["10%", "15%", "40%", "10%"]);
    expect(box?.querySelector(".osmo-browser-agent-pill")?.textContent).toBe("Search");
    expect(box?.querySelector(".osmo-browser-agent-typed")?.textContent).toBe("boots");
    expect(document.querySelector(".osmo-browser-agent-ripple")).toBeNull();
  });

  it("shows a scroll's direction, a key and the page being opened", () => {
    const { rerender } = render(<BrowserWidget status="live" frame={FRAME} agent={{ kind: "scroll", seq: 2, label: "up" }} />);
    expect(document.querySelector(".osmo-browser-agent-scroll")?.getAttribute("data-direction")).toBe("up");
    rerender(<BrowserWidget status="live" frame={FRAME} agent={{ kind: "key", seq: 3, label: "Enter" }} />);
    expect(document.querySelector(".osmo-browser-agent-chip")?.textContent).toBe("Pressed Enter");
    rerender(<BrowserWidget status="live" frame={FRAME} agent={{ kind: "open", seq: 4, label: "shop.test" }} />);
    expect(document.querySelector(".osmo-browser-agent-chip")?.textContent).toBe("Opening shop.test");
    expect(document.querySelector(".osmo-browser-agent-scroll")).toBeNull();
  });

  it("glides to the next place and plays the ripple again for each new action", () => {
    const { rerender } = render(<BrowserWidget status="live" frame={FRAME} agent={click} />);
    const first = document.querySelector(".osmo-browser-agent-ripple");
    rerender(<BrowserWidget status="live" frame={FRAME} agent={{ ...click, seq: 1, x: 0.75 }} />);
    const second = document.querySelector(".osmo-browser-agent-ripple");
    expect(second).not.toBe(first);
    expect(track()?.style.transform).toBe("translate(75%, 50%)");
    expect(track()?.hasAttribute("data-glide")).toBe(true);
    // The same action again (another frame's patch) is not a new one.
    rerender(<BrowserWidget status="live" frame={FRAME} agent={{ ...click, seq: 1, x: 0.75 }} />);
    expect(document.querySelector(".osmo-browser-agent-ripple")).toBe(second);
  });

  it("fades a while after the last action, and shows again for the next", () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(<BrowserWidget status="live" frame={FRAME} agent={click} />);
      expect(layer()?.hasAttribute("data-idle")).toBe(false);
      act(() => vi.advanceTimersByTime(AGENT_LINGER_MS - 1));
      expect(layer()?.hasAttribute("data-idle")).toBe(false);
      act(() => vi.advanceTimersByTime(1));
      expect(layer()?.hasAttribute("data-idle")).toBe(true);
      rerender(<BrowserWidget status="live" frame={FRAME} agent={{ ...click, seq: 1 }} />);
      expect(layer()?.hasAttribute("data-idle")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is not drawn while the user drives, once the browser has ended, or before a frame", () => {
    const { rerender } = render(<BrowserWidget status="live" frame={FRAME} agent={click} control="user" />);
    expect(layer()).toBeNull();
    rerender(<BrowserWidget status="ended" frame={FRAME} agent={click} />);
    expect(layer()).toBeNull();
    rerender(<BrowserWidget status="live" agent={click} />);
    expect(layer()).toBeNull();
    rerender(<BrowserWidget status="live" frame={FRAME} agent={{ ...click, seq: 1 }} control="agent" />);
    expect(layer()).not.toBeNull();
  });

  it("does not show the agent's old action again when the user hands the browser back", () => {
    const { rerender } = render(<BrowserWidget status="live" frame={FRAME} agent={click} control="user" />);
    rerender(<BrowserWidget status="live" frame={FRAME} agent={click} control="agent" />);
    expect(layer()).toBeNull();
    rerender(<BrowserWidget status="live" frame={FRAME} agent={{ ...click, seq: 1 }} control="agent" />);
    expect(layer()).not.toBeNull();
  });

  it("is drawn in fullscreen too, over the page the user can still click", () => {
    const onInput = vi.fn();
    render(<BrowserWidget status="live" url="https://example.com/" frame={FRAME} agent={click} onInput={onInput} />);
    fireEvent.click(screen.getByRole("button", { name: "Open fullscreen" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.querySelector(".osmo-browser-agent")).not.toBeNull();
    const image = dialog.querySelector("img");
    if (!image) throw new Error("no frame");
    Object.defineProperty(image, "naturalWidth", { value: 800 });
    Object.defineProperty(image, "naturalHeight", { value: 600 });
    image.getBoundingClientRect = () => rect(100, 50, 400, 400);
    fireEvent.click(dialog.querySelector(".osmo-browser-agent-page") ?? image, { clientX: 200, clientY: 250 });
    expect(onInput).toHaveBeenCalledWith({ type: "browser.click", x: 0.25, y: 0.5 });
  });

  it("lays itself over the page inside the bars once the frame and its box are measured", () => {
    let observed: (() => void) | undefined;
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(callback: () => void) {
        observed = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    const measured = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("osmo-browser-agent") ? rect(0, 0, 800, 300) : rect(0, 0, 0, 0);
    });
    try {
      render(<BrowserWidget status="live" frame={FRAME} agent={click} />);
      const image = document.querySelector("img");
      if (!image) throw new Error("no frame");
      Object.defineProperty(image, "naturalWidth", { value: 800 });
      Object.defineProperty(image, "naturalHeight", { value: 600 });
      fireEvent.load(image);
      act(() => observed?.());
      const page = document.querySelector<HTMLElement>(".osmo-browser-agent-page");
      // An 800 x 600 frame in an 800 x 300 box is drawn 400 wide, 200 in from each side.
      expect([page?.style.left, page?.style.top, page?.style.width, page?.style.height]).toEqual(["200px", "0px", "400px", "300px"]);
    } finally {
      measured.mockRestore();
      globalThis.ResizeObserver = original;
    }
  });
});
