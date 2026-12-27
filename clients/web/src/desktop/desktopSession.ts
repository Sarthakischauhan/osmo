import { type OsmoSession, type OsmoSessionOptions, sessionEventSchema, type SessionEvent } from "@osmo/composer";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SessionBridge, SessionSnapshot } from "./desktopBridge";

export const NO_SESSION: SessionSnapshot = {
  connection: "disconnected",
  state: "idle",
  detail: undefined,
  error: undefined,
  startedAt: undefined,
  thread: undefined,
  selection: undefined,
  models: [],
};

export function parseSessionEvent(raw: unknown): SessionEvent | undefined {
  const parsed = sessionEventSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export function createDesktopSession(bridge: SessionBridge): (options: OsmoSessionOptions) => OsmoSession {
  return function useDesktopSession({ voice, model, effort, threadId, onEvent }) {
    const [snapshot, setSnapshot] = useState<SessionSnapshot>(NO_SESSION);
    const [failure, setFailure] = useState<string>();
    const sink = useRef(onEvent);
    sink.current = onEvent;

    useEffect(() => {
      let active = true;
      let live = false;
      const dropStatus = bridge.onStatus((next) => {
        live = true;
        setSnapshot(next);
      });
      const dropEvent = bridge.onEvent((raw) => {
        const event = parseSessionEvent(raw);
        if (event) sink.current?.(event);
      });
      void bridge.snapshot().then(
        (next) => {
          if (!active) return;
          if (!live) setSnapshot(next);
          if (next.thread) sink.current?.({ type: "thread", thread: next.thread });
        },
        (cause) => setFailure(cause instanceof Error ? cause.message : String(cause)),
      );
      return () => {
        active = false;
        dropStatus();
        dropEvent();
      };
    }, []);

    const report = useCallback((request: Promise<unknown>) => {
      setFailure(undefined);
      request.catch((cause) => setFailure(cause instanceof Error ? cause.message : String(cause)));
    }, []);
    const start = useCallback(async () => {
      setFailure(undefined);
      try {
        await bridge.start({ voice, model, effort, threadId });
      } catch (cause) {
        setFailure(cause instanceof Error ? cause.message : String(cause));
      }
    }, [voice, model, effort, threadId]);
    const end = useCallback(() => report(bridge.end()), [report]);
    const interrupt = useCallback(() => report(bridge.interrupt()), [report]);
    const sendWidgetAction = useCallback((id: string, action: string, value?: string) => report(bridge.send({ type: "widget.action", id, action, value })), [report]);
    const sendBrowserInput = useCallback((id: string, input: Parameters<OsmoSession["sendBrowserInput"]>[1]) => report(bridge.send({ ...input, id })), [report]);
    const closeBrowser = useCallback((id: string) => report(bridge.send({ type: "browser.close", id })), [report]);
    const takeOverBrowser = useCallback((id: string, user: boolean) => report(bridge.send({ type: "browser.takeover", id, user })), [report]);
    const configure = useCallback((selection: Parameters<OsmoSession["configure"]>[0]) => report(bridge.send({ type: "session.configure", ...selection })), [report]);
    const reportMusic = useCallback((state: Parameters<OsmoSession["reportMusic"]>[0]) => { void bridge.send(state).catch(() => undefined); }, []);
    const silent = useCallback(() => undefined, []);
    const level = useCallback(() => 0, []);

    return useMemo(
      () => ({
        connection: snapshot.connection,
        state: snapshot.state,
        detail: snapshot.detail,
        error: snapshot.error ?? failure,
        startedAt: snapshot.startedAt,
        start,
        end,
        interrupt,
        sendWidgetAction,
        sendBrowserInput,
        closeBrowser,
        takeOverBrowser,
        reportMusic,
        voiceModels: snapshot.models,
        selection: snapshot.selection,
        configure,
        previewVoice: silent,
        stopPreview: silent,
        previewing: undefined,
        outputLevel: level,
        inputLevel: level,
      }),
      [snapshot, failure, start, end, interrupt, sendWidgetAction, sendBrowserInput, closeBrowser, takeOverBrowser, reportMusic, configure, silent, level],
    );
  };
}
