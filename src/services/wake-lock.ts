interface WakeLockDeps {
  /** undefined: the browser cannot keep the screen on. */
  wakeLock?: WakeLock | undefined;
  page?: Document;
}

export interface KeepAwake {
  readonly isSupported: boolean;
  enable(): void;
  disable(): void;
  /** For cleanup. Cannot be enabled again afterwards. */
  destroy(): void;
}

/** Keeps the screen on while enabled. A refusal is silent: the phone may be saving its battery. */
export function createKeepAwake({
  wakeLock = globalThis.navigator && 'wakeLock' in navigator ? navigator.wakeLock : undefined,
  page = globalThis.document,
}: WakeLockDeps = {}): KeepAwake {
  let isWanted = false;
  let isDestroyed = false;
  let isAsking = false;
  let lock: WakeLockSentinel | null = null;

  async function ask(): Promise<void> {
    if (!wakeLock || !isWanted || isAsking || (lock && !lock.released) || page.visibilityState !== 'visible') return;
    isAsking = true;
    try {
      lock = await wakeLock.request('screen');
    } catch {
      // NotAllowedError. The next return to the page tries again.
      lock = null;
    } finally {
      isAsking = false;
    }
    // Turned off while the browser was thinking.
    if (!isWanted) release();
  }

  function release(): void {
    // Releasing a lock that the browser has already taken back is not an error.
    void lock?.release().catch(() => {});
    lock = null;
  }

  // The browser takes the lock back whenever the page is hidden.
  const onVisibilityChange = () => void ask();

  function disable(): void {
    isWanted = false;
    page?.removeEventListener('visibilitychange', onVisibilityChange);
    release();
  }

  return {
    isSupported: wakeLock !== undefined,
    enable() {
      if (!wakeLock || isWanted || isDestroyed) return;
      isWanted = true;
      page.addEventListener('visibilitychange', onVisibilityChange);
      void ask();
    },
    disable,
    destroy() {
      isDestroyed = true;
      disable();
    },
  };
}
