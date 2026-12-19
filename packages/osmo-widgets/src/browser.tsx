import { type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, type SyntheticEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { BrowserInput } from "./controls";
import { CloseIcon, ExpandIcon, INLINE_HEIGHT, Icon, PowerIcon, useFullscreen } from "./frame";
import type { BrowserAgentAction, BrowserProps } from "./schema";

interface Size {
  width: number;
  height: number;
}

interface Box extends Size {
  left: number;
  top: number;
}

/**
 * Where the page is in a `box` that shows its `frame` with `object-fit: contain`: the largest centred rectangle of
 * the frame's aspect ratio that fits there (the bars around it are not the page), relative to the box's corner.
 */
export function containRect(box: Size, frame: Size): Box | undefined {
  if (frame.width === 0 || frame.height === 0) return undefined;
  const scale = Math.min(box.width / frame.width, box.height / frame.height);
  const width = frame.width * scale;
  const height = frame.height * scale;
  return { left: (box.width - width) / 2, top: (box.height - height) / 2, width, height };
}

/**
 * Where a pointer is on the page a frame shows, as fractions (0 to 1) across and down it; undefined when it is
 * outside the page (on a bar `object-fit: contain` leaves beside or above it, see `containRect`).
 */
export function pagePoint(box: Box, frame: Size, clientX: number, clientY: number): { x: number; y: number } | undefined {
  const page = containRect(box, frame);
  if (!page) return undefined;
  const x = (clientX - box.left - page.left) / page.width;
  const y = (clientY - box.top - page.top) / page.height;
  return x < 0 || x > 1 || y < 0 || y > 1 ? undefined : { x, y };
}


function pointOn(image: HTMLImageElement | null, clientX: number, clientY: number) {
  return image ? pagePoint(image.getBoundingClientRect(), { width: image.naturalWidth, height: image.naturalHeight }, clientX, clientY) : undefined;
}

/** How long the agent's last action stays drawn over the page before it fades. */
export const AGENT_LINGER_MS = 2500;

/**
 * The agent browser: the latest frame of the browser a background run is driving. It is its own widget
 * (own type, props and lifecycle) that wears the shared `.osmo-frame*` look of the html widget. The header reads
 * like a browser's: the page's address (its host, its path, a lock or a warning for http) and a readout that says
 * whether the browser is still up. The server streams CDP screencast frames into `frame`; when the browser is
 * closed `status` becomes "ended" and the last frame stays.
 *
 * What the agent does on the page (`agent`: a click, typing, a scroll, a key, opening a page) is drawn over the
 * frame by `AgentLayer`: its cursor glides to the place, a click ripples, the field typed into is outlined with
 * the text. Not while the user drives, and not once the browser has ended.
 *
 * Fullscreen of a live browser is also the user's hands on it: clicks, scrolls and keys on the page go to
 * `onInput` (the app sends them to the server, which plays them into the page; no approval, they are the user's own).
 * Take over (`onTakeOver(true)`) also stops the agent's browser tools until Hand back, and opens fullscreen to drive;
 * use it to log in or pay. The readout names an allowed or blocked site (`rule`), and "You" while the user drives.
 */
export function BrowserWidget({
  status,
  url,
  frame,
  rule,
  control,
  agent,
  tabs,
  dialog,
  block,
  save_login: saveLogin,
  onInput,
  onClose,
  onTakeOver,
  onSaveLogin,
}: BrowserProps & {
  onInput?: (input: BrowserInput) => void;
  onClose?: () => void;
  onTakeOver?: (user: boolean) => void;
  onSaveLogin?: (offerId: string, save: boolean) => void;
}) {
  const [fullscreen, setFullscreen] = useFullscreen();
  const title = url ? `Agent browser · ${url}` : "Agent browser";
  const userDrives = control === "user";
  const readout = status !== "live" ? "Ended" : userDrives ? "You" : rule === "allow" ? "Trusted" : rule === "deny" ? "Blocked" : "Live";
  const driving = fullscreen && status === "live" && onInput !== undefined;
  const page = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  // The frame's size in pixels, to lay the agent's layer over the page and not over the bars beside it.
  const [frameSize, setFrameSize] = useState<Size>();
  // The action shown when the user took the browser over is old news once they hand it back.
  const [handedBack, setHandedBack] = useState<number>();
  const agentSeq = agent?.seq;
  useEffect(() => {
    if (userDrives && agentSeq !== undefined) setHandedBack(agentSeq);
  }, [userDrives, agentSeq]);
  const showAgent = agent !== undefined && status === "live" && !userDrives && agent.seq !== handedBack;

  // A wheel handler must be able to stop the page behind the modal from scrolling, which React's passive one cannot.
  useEffect(() => {
    const element = page.current;
    if (!driving || !element) return;
    const onWheel = (event: WheelEvent) => {
      const at = pointOn(image.current, event.clientX, event.clientY);
      if (!at) return;
      event.preventDefault();
      onInput({ type: "browser.scroll", ...at, deltaX: event.deltaX, deltaY: event.deltaY });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [driving, onInput]);

  const click = (event: MouseEvent) => {
    const at = pointOn(image.current, event.clientX, event.clientY);
    if (at && onInput) onInput({ type: "browser.click", ...at });
  };
  const key = (event: KeyboardEvent) => {
    // Escape leaves fullscreen and shortcuts stay the browser's own; everything else is typed into the page.
    if (!onInput || event.key === "Escape" || event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    onInput({ type: "browser.key", key: event.key, code: event.code, keyCode: event.keyCode });
  };
  const loaded = (event: SyntheticEvent<HTMLImageElement>) => {
    const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
    if (width > 0 && height > 0) setFrameSize((size) => (size?.width === width && size.height === height ? size : { width, height }));
  };

  const header = (trailing: ReactNode) => (
    <header className="osmo-frame-bar osmo-browser-bar">
      <Address url={url} />
      <div className="osmo-frame-tools" role="toolbar" aria-label={`${title} controls`}>
        <span className="osmo-frame-readout" role="status" data-rule={rule}>
          {readout}
        </span>
        {status === "live" && onTakeOver && (
          <button
            type="button"
            className="osmo-browser-takeover"
            aria-pressed={userDrives}
            title={userDrives ? "Let the agent use the browser again" : "Stop the agent and use the browser yourself (log in, pay)"}
            onClick={() => {
              onTakeOver(!userDrives);
              if (!userDrives) setFullscreen(true);
            }}
          >
            {userDrives ? "Hand back" : "Take over"}
          </button>
        )}
        {status === "live" && onClose && (
          <button type="button" className="osmo-icon-button" aria-label="Close browser" title="Close browser" onClick={onClose}>
            <PowerIcon />
          </button>
        )}
        {trailing}
      </div>
      {status === "live" && !frame && <span className="osmo-browser-progress" aria-hidden="true" />}
    </header>
  );
  // Tabs show once a page opens a second one (popups, links with a new window, the agent's browser_tabs).
  const tabStrip = status === "live" && tabs && tabs.length > 1 && (
    <ol className="osmo-browser-tabs" aria-label="Tabs">
      {tabs.map((tab) => (
        <li key={tab.id} aria-current={tab.active ? "page" : undefined} title={tab.url || undefined}>
          {tab.title || addressOf(tab.url)?.host || "New tab"}
        </li>
      ))}
    </ol>
  );
  // A confirm or prompt the page opened holds it until the agent (or the user, driving) answers.
  const dialogBanner = status === "live" && dialog && (
    <p className="osmo-browser-dialog" role="status">
      <strong>{dialog.kind === "prompt" ? "The page asks for an answer" : "The page asks to confirm"}</strong>
      <span>{dialog.message || "(no message)"}</span>
    </p>
  );
  // A site's bot check: Osmo never solves one. While the agent waits, the user takes over (or uses their own Chrome).
  const blockBanner = status === "live" && block && (
    <p className="osmo-browser-block" data-kind={block.kind} role="status">
      <strong>{block.kind === "blocked" ? "The site refused the browser" : block.kind === "captcha" ? "The page has a CAPTCHA" : "The site wants to check you're human"}</strong>
      <span>{block.reason}</span>
      {block.waiting && control !== "user" && <span>Osmo is waiting for you: Take over, get past it, then hand back.</span>}
    </p>
  );
  // The user just signed in themselves: offer to keep the login in Osmo's vault (the OS keychain). Never the password.
  const saveBanner = status === "live" && saveLogin && (
    <div className="osmo-browser-save" role="group" aria-label="Save this login">
      <strong>{saveLogin.update ? "Update your saved login?" : "Save this login to Osmo?"}</strong>
      <span>
        {saveLogin.username ? `${saveLogin.username} on ${saveLogin.host}` : saveLogin.host}. It goes to your system keychain, and Osmo fills it only on {saveLogin.host}, after you approve.
      </span>
      {onSaveLogin && (
        <span className="osmo-browser-save-actions">
          <button type="button" className="osmo-btn" onClick={(event) => { event.stopPropagation(); onSaveLogin(saveLogin.id, true); }}>
            {saveLogin.update ? "Update" : "Save"}
          </button>
          <button type="button" className="osmo-btn osmo-btn-ghost" onClick={(event) => { event.stopPropagation(); onSaveLogin(saveLogin.id, false); }}>
            Not now
          </button>
        </span>
      )}
    </div>
  );
  const viewport = (height: number | undefined) => (
    <div
      ref={page}
      className={driving ? "osmo-frame-viewport osmo-browser-live" : "osmo-frame-viewport"}
      style={height === undefined ? undefined : { height }}
      role={driving ? "application" : undefined}
      tabIndex={driving ? 0 : undefined}
      aria-label={driving ? "The page: click, scroll or type to use it" : undefined}
      onClick={driving ? click : undefined}
      onKeyDown={driving ? key : undefined}
    >
      {dialogBanner}
      {blockBanner}
      {saveBanner}
      {frame ? (
        <img ref={image} src={frame} alt={url ? `The agent browser showing ${url}` : "The agent browser"} draggable={false} onLoad={loaded} />
      ) : (
        <p className="osmo-browser-wait">Starting the browser…</p>
      )}
      {showAgent && frame && <AgentLayer agent={agent} frame={frameSize} />}
    </div>
  );

  return (
    <section className="osmo-frame osmo-browser" aria-label="Agent browser" data-status={status}>
      {header(
        <button type="button" className="osmo-icon-button" aria-label="Open fullscreen" title="Fullscreen" onClick={() => setFullscreen(true)}>
          <ExpandIcon />
        </button>,
      )}
      {tabStrip}
      {!fullscreen && viewport(INLINE_HEIGHT)}
      {fullscreen &&
        createPortal(
          <div className="osmo-frame-overlay" onClick={() => setFullscreen(false)}>
            <div className="osmo-frame-modal osmo-browser" role="dialog" aria-modal="true" aria-label="Agent browser" onClick={(event) => event.stopPropagation()}>
              {header(
                <button type="button" className="osmo-icon-button" aria-label="Close fullscreen" title="Close (Esc)" onClick={() => setFullscreen(false)} autoFocus>
                  <CloseIcon />
                </button>,
              )}
              {tabStrip}
              {viewport(undefined)}
            </div>
          </div>,
          document.body,
        )}
    </section>
  );
}

/** A page address split the way a browser's address field shows it: the host to read first, then the rest. */
export function addressOf(url: string | undefined): { host: string; path: string; security: "secure" | "insecure" | "other" } | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return { host: url, path: "", security: "other" };
    const rest = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    return { host: parsed.host, path: rest === "/" ? "" : rest, security: parsed.protocol === "https:" ? "secure" : "insecure" };
  } catch {
    return { host: url, path: "", security: "other" };
  }
}

const LockIcon = () => (
  <Icon>
    <rect x="5" y="11" width="14" height="10" rx="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </Icon>
);
const WarningIcon = () => (
  <Icon>
    <path d="M12 4 2.5 20h19L12 4zM12 10v4M12 17.5v.01" />
  </Icon>
);
const GlobeIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
  </Icon>
);

/** The header's address field: a lock for https (a warning for http), the host emphasized and the path muted. */
function Address({ url }: { url?: string }) {
  const address = addressOf(url);
  if (!address) return <span className="osmo-frame-title osmo-browser-address osmo-browser-blank">Agent browser</span>;
  return (
    <span className="osmo-frame-title osmo-browser-address" title={url} data-security={address.security}>
      {address.security === "secure" ? <LockIcon /> : address.security === "insecure" ? <WarningIcon /> : <GlobeIcon />}
      {address.security === "insecure" && <span className="osmo-sr-only">Not secure: </span>}
      <span className="osmo-browser-host">{address.host}</span>
      {address.path && <span className="osmo-browser-path">{address.path}</span>}
    </span>
  );
}

const percent = (fraction: number) => `${Number((fraction * 100).toFixed(3))}%`;

/** Whether the user asked for less motion (no glide or ripple then; everything is simply shown). */
function useReducedMotion(): boolean {
  const [query] = useState(() => (typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : undefined));
  const [reduced, setReduced] = useState(query?.matches ?? false);
  useEffect(() => {
    if (!query) return;
    const changed = () => setReduced(query.matches);
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  }, [query]);
  return reduced;
}

/**
 * The agent's last action drawn over the page: a layer laid exactly over the page the frame shows (inside the
 * `object-fit: contain` bars, measured with a ResizeObserver), in which places are fractions of the page. The
 * cursor (Osmo indigo, white edge) glides to the new place, a click ripples there (again for each `seq`), the field
 * typed into is outlined with its label and the text, a scroll shows chevrons and opening a page a chip with its host.
 * It fades `AGENT_LINGER_MS` after the last action. Pointer events go through it to the page.
 */
export function AgentLayer({ agent, frame }: { agent: BrowserAgentAction; frame?: Size }) {
  const host = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Size>();
  const [cursor, setCursor] = useState<{ x: number; y: number; glide: boolean }>();
  const [idle, setIdle] = useState(false);
  const reduced = useReducedMotion();
  const { seq, kind, x, y } = agent;

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const measure = () => {
      const { width, height } = element.getBoundingClientRect();
      setBox((size) => (size?.width === width && size.height === height ? size : { width, height }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setIdle(false);
    if (x !== undefined && y !== undefined) setCursor((last) => ({ x, y, glide: last !== undefined && !reduced }));
    const timer = setTimeout(() => setIdle(true), AGENT_LINGER_MS);
    return () => clearTimeout(timer);
  }, [seq, x, y, reduced]);

  const page = box && box.width > 0 && box.height > 0 && frame ? containRect(box, frame) : undefined;
  const placed: CSSProperties = page ? { left: page.left, top: page.top, width: page.width, height: page.height } : { inset: 0 };
  const at = (px: number, py: number): CSSProperties => ({ left: percent(px), top: percent(py) });
  const right = (cursor?.x ?? 0) > 0.7;

  return (
    <div ref={host} className="osmo-browser-agent" data-idle={idle || undefined} aria-hidden="true">
      <div className="osmo-browser-agent-page" style={placed} data-kind={kind}>
        {agent.box && (
          <div
            key={`box-${seq}`}
            className="osmo-browser-agent-box"
            style={{ left: percent(agent.box.x), top: percent(agent.box.y), width: percent(agent.box.w), height: percent(agent.box.h) }}
          >
            {agent.label && <span className="osmo-browser-agent-pill">{agent.label}</span>}
            {agent.text && <span className="osmo-browser-agent-typed">{agent.text}</span>}
          </div>
        )}
        {kind === "click" && x !== undefined && y !== undefined && !reduced && <span key={`ripple-${seq}`} className="osmo-browser-agent-ripple" style={at(x, y)} />}
        {cursor && (
          <div className="osmo-browser-agent-track" data-glide={cursor.glide || undefined} style={{ transform: `translate(${percent(cursor.x)}, ${percent(cursor.y)})` }}>
            <svg className="osmo-browser-cursor" viewBox="0 0 20 22" width="20" height="22" focusable="false">
              <path d="M2 1.5v17.2l4.7-4.4 3 6.6 3-1.4-3-6.5h6.6L2 1.5z" />
            </svg>
            {(kind === "click" || kind === "hover") && agent.label && (
              <span key={`label-${seq}`} className="osmo-browser-agent-pill osmo-browser-agent-caption" data-flip={right || undefined}>
                {agent.label}
              </span>
            )}
          </div>
        )}
        {kind === "scroll" && (
          <div key={`scroll-${seq}`} className="osmo-browser-agent-scroll" data-direction={agent.label === "up" ? "up" : "down"}>
            <Icon>
              <path d="M6 9l6 6 6-6" />
            </Icon>
            <Icon>
              <path d="M6 9l6 6 6-6" />
            </Icon>
          </div>
        )}
        {kind === "key" && agent.label && (
          <span key={`key-${seq}`} className="osmo-browser-agent-chip">
            Pressed <kbd>{agent.label}</kbd>
          </span>
        )}
        {kind === "open" && (
          <span key={`open-${seq}`} className="osmo-browser-agent-chip">
            Opening {agent.label ?? "a page"}
          </span>
        )}
      </div>
    </div>
  );
}
