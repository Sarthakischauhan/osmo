import { useEffect } from "react";

type Shortcuts = {
  newThread: () => void;
  start: () => void;
  interrupt: () => void;
  disconnected: boolean;
  speaking: boolean;
};

export function useKeyboardShortcuts({ newThread, start, interrupt, disconnected, speaking }: Shortcuts): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        newThread();
        return;
      }
      const target = event.target;
      const typing = target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "BUTTON", "SELECT"].includes(target.tagName));
      if (event.code !== "Space" || typing || event.repeat) return;
      event.preventDefault();
      if (disconnected) start();
      else if (speaking) interrupt();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [newThread, start, interrupt, disconnected, speaking]);
}
