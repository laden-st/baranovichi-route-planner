import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDebouncedTask, type CancellableTask } from '../src/services/debounce.js';

describe('createDebouncedTask', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** Never ends by itself: it is running until cancelled. */
  const running = () => vi.fn<CancellableTask>(() => new Promise(() => {}));
  const signalOf = (task: ReturnType<typeof running>) => task.mock.calls[0]![0];

  it('runs only the last task, after the delay', () => {
    const debounced = createDebouncedTask(300);
    const [first, second] = [running(), running()];
    debounced.schedule(first);
    vi.advanceTimersByTime(299);
    debounced.schedule(second);
    vi.advanceTimersByTime(299);
    expect(second).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    expect(signalOf(second).aborted).toBe(false);
  });

  it('cancels the running task as soon as a new one is scheduled', () => {
    const debounced = createDebouncedTask(300);
    const first = running();
    debounced.schedule(first);
    vi.advanceTimersByTime(300);
    debounced.schedule(running());
    expect(signalOf(first).aborted).toBe(true);
  });

  it('runNow starts at once and cancels both the waiting and the running task', () => {
    const debounced = createDebouncedTask(300);
    const [first, waiting, urgent] = [running(), running(), running()];
    debounced.runNow(first);
    expect(first).toHaveBeenCalledTimes(1);
    debounced.schedule(waiting);
    debounced.runNow(urgent);
    vi.advanceTimersByTime(1000);
    expect(signalOf(first).aborted).toBe(true);
    expect(waiting).not.toHaveBeenCalled();
    expect(urgent).toHaveBeenCalledTimes(1);
    expect(signalOf(urgent).aborted).toBe(false);
  });

  it('cancel stops everything, and the object still works afterwards', () => {
    const debounced = createDebouncedTask(300);
    const [first, waiting, later] = [running(), running(), running()];
    debounced.cancel();
    debounced.runNow(first);
    debounced.cancel();
    debounced.schedule(waiting);
    debounced.cancel();
    vi.advanceTimersByTime(1000);
    expect(signalOf(first).aborted).toBe(true);
    expect(waiting).not.toHaveBeenCalled();
    debounced.runNow(later);
    expect(signalOf(later).aborted).toBe(false);
  });

  it('hides the error of a cancelled task, but not of a live one', async () => {
    vi.useRealTimers();
    const unhandled = vi.fn();
    const before = process.rawListeners('unhandledRejection') as NodeJS.UnhandledRejectionListener[];
    process.removeAllListeners('unhandledRejection').on('unhandledRejection', unhandled);
    try {
      const debounced = createDebouncedTask(0);
      const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
      debounced.runNow((signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))));
      debounced.cancel();
      await settled();
      expect(unhandled).not.toHaveBeenCalled();

      const bug = new Error('bug');
      debounced.runNow(() => Promise.reject(bug));
      await settled();
      expect(unhandled.mock.calls[0]![0]).toBe(bug);
    } finally {
      process.removeAllListeners('unhandledRejection');
      for (const listener of before) process.on('unhandledRejection', listener);
    }
  });
});
