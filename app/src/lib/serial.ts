/** Runs async tasks one at a time, in the order they were queued. */
export class SerialQueue {
  private tail: Promise<void> = Promise.resolve();

  async run<T>(task: () => Promise<T>): Promise<T> {
    const previous = this.tail;
    let release: () => void = () => {};
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await task();
    } finally {
      release();
    }
  }
}

/** How soon a queued task should run: what's on screen, then an agent's call, then work nobody is waiting on. */
export type Lane = "now" | "agent" | "later";

/** Runs async tasks one at a time. When one finishes, the next comes from the most urgent lane with work, oldest first. */
export class LaneQueue {
  private readonly waiting: Record<Lane, (() => void)[]> = { now: [], agent: [], later: [] };
  private busy = false;

  async run<T>(lane: Lane, task: () => Promise<T>): Promise<T> {
    if (this.busy) await new Promise<void>((start) => this.waiting[lane].push(start));
    this.busy = true;
    try {
      return await task();
    } finally {
      this.startNext();
    }
  }

  private startNext(): void {
    const start = this.waiting.now.shift() ?? this.waiting.agent.shift() ?? this.waiting.later.shift();
    if (start) start();
    else this.busy = false;
  }
}
