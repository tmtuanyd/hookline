/**
 * Lets the worker loop sleep until something happens. A wake-up that arrives
 * while the loop is busy is remembered, so it cannot fall between two waits.
 */
export class WakeUp {
  #pending = false;
  #resolve: (() => void) | null = null;

  wake(): void {
    if (this.#resolve === null) this.#pending = true;
    else this.#resolve();
  }

  wait(timeoutMs: number): Promise<void> {
    if (this.#pending) {
      this.#pending = false;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.#resolve?.(), timeoutMs);
      this.#resolve = () => {
        clearTimeout(timer);
        this.#resolve = null;
        resolve();
      };
    });
  }
}
