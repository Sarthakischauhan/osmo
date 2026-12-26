import type { CSSProperties, ReactNode } from "react";
import type { RingKey } from "./geometry";

export type OptionState = "idle" | "hover" | "selected";

export interface RadialOptionProps {
  id: string;
  ring: RingKey;
  state: OptionState;
  selected: boolean;
  label: string;
  title?: string;
  locked?: boolean;
  delayMs: number;
  onCommit: () => void;
  children: ReactNode;
}

export function RadialOption({ id, ring, state, selected, label, title, locked, delayMs, onCommit, children }: RadialOptionProps) {
  const style: CSSProperties = { animationDelay: `${delayMs}ms` };
  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      aria-label={label}
      aria-haspopup={locked && ring === "providers" ? "dialog" : undefined}
      aria-disabled={locked && ring !== "providers" ? true : undefined}
      title={title}
      className="rp-option"
      data-ring={ring}
      data-locked={locked ? true : undefined}
      data-state={state}
      style={style}
      onPointerDown={(event) => event.preventDefault()}
      onClick={onCommit}
    >
      {children}
    </div>
  );
}
