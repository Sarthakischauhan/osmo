import { useEffect, useState } from "react";

export type AppView = "chat" | "tasks" | "calendar" | "notes";
const VIEWS: readonly AppView[] = ["chat", "tasks", "calendar", "notes"];

function initialView(): AppView {
  const hash = window.location.hash.slice(1);
  return VIEWS.find((view) => view === hash) ?? "chat";
}

export function useAppView(): [AppView, (view: AppView) => void] {
  const [view, setView] = useState<AppView>(initialView);
  useEffect(() => {
    const follow = () => setView(initialView());
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);
  return [view, setView];
}
