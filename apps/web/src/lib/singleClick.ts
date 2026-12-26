import type { Scheduler } from "./scheduler";

export const DOUBLE_CLICK_MS = 500;

export class SingleClick<Handle> {
  private pending: Handle | undefined;

  constructor(
    private readonly scheduler: Scheduler<Handle>,
    private readonly act: () => void,
  ) {}

  click(): void {
    this.cancel();
    this.pending = this.scheduler.after(() => {
      this.pending = undefined;
      this.act();
    }, DOUBLE_CLICK_MS);
  }

  cancel(): void {
    if (this.pending === undefined) return;
    this.scheduler.cancel(this.pending);
    this.pending = undefined;
  }
}
