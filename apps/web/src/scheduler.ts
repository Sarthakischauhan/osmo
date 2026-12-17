/** Timers behind an interface, so timing logic (single clicks, how long the orb's answer stays) is testable. */
export interface Scheduler<Handle> {
  after: (callback: () => void, ms: number) => Handle;
  cancel: (handle: Handle) => void;
}
