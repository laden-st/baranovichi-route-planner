export type CancellableTask = (signal: AbortSignal) => void | Promise<void>;

export interface DebouncedTask {
  /** Runs `task` after the delay. The task that was waiting or running is cancelled at once. */
  schedule(task: CancellableTask): void;
  /** Cancels the previous task and runs this one without the delay. */
  runNow(task: CancellableTask): void;
  /** For cleanup. The object can be used again afterwards. */
  cancel(): void;
}

/** Keeps only the latest task, so that a slow old answer cannot replace a newer one. */
export function createDebouncedTask(delayMs: number): DebouncedTask {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;

  function cancel(): void {
    clearTimeout(timer);
    controller?.abort();
    controller = undefined;
  }

  async function run(task: CancellableTask): Promise<void> {
    const { signal } = (controller = new AbortController());
    try {
      await task(signal);
    } catch (error) {
      // Cancelled by us. Any other error must stay visible.
      if (!signal.aborted) throw error;
    }
  }

  return {
    schedule(task) {
      cancel();
      timer = setTimeout(() => void run(task), delayMs);
    },
    runNow(task) {
      cancel();
      void run(task);
    },
    cancel,
  };
}
