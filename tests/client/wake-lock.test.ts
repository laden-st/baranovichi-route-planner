import { describe, expect, it, vi } from 'vitest';
import { createKeepAwake } from '../../src/services/wake-lock.js';

const settle = () => new Promise((resolve) => setTimeout(resolve));

function setup() {
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
  const locks: { released: boolean; release: ReturnType<typeof vi.fn> }[] = [];
  const request = vi.fn(async () => {
    const lock = { released: false, release: vi.fn(async () => void (lock.released = true)) };
    locks.push(lock);
    return lock as unknown as WakeLockSentinel;
  });
  const keepAwake = createKeepAwake({ wakeLock: { request } as unknown as WakeLock, page: page as unknown as Document });
  /** Like the browser: a hidden page loses the lock. */
  const show = async (visibilityState: DocumentVisibilityState) => {
    page.visibilityState = visibilityState;
    if (visibilityState === 'hidden') for (const lock of locks) lock.released = true;
    page.dispatchEvent(new Event('visibilitychange'));
    await settle();
  };
  const held = () => locks.filter(({ released }) => !released).length;
  return { keepAwake, request, show, held };
}

describe('createKeepAwake', () => {
  it('does nothing in a browser without the API', () => {
    const keepAwake = createKeepAwake({ wakeLock: undefined });
    expect(keepAwake.isSupported).toBe(false);
    keepAwake.enable();
    keepAwake.disable();
    keepAwake.destroy();
  });

  it('holds one lock while enabled', async () => {
    const { keepAwake, request, held } = setup();
    expect(keepAwake.isSupported).toBe(true);
    expect(request).not.toHaveBeenCalled();
    keepAwake.enable();
    keepAwake.enable();
    await settle();
    expect([request.mock.calls, held()]).toEqual([[['screen']], 1]);
    keepAwake.disable();
    expect(held()).toBe(0);
  });

  it('takes the lock again when the page is shown again, but only while enabled', async () => {
    const { keepAwake, request, show, held } = setup();
    keepAwake.enable();
    await settle();
    await show('hidden');
    expect([request.mock.calls.length, held()]).toEqual([1, 0]);
    await show('visible');
    expect([request.mock.calls.length, held()]).toEqual([2, 1]);
    keepAwake.disable();
    await show('hidden');
    await show('visible');
    expect([request.mock.calls.length, held()]).toEqual([2, 0]);
  });

  it('waits for the page when it is enabled while hidden', async () => {
    const { keepAwake, request, show, held } = setup();
    await show('hidden');
    keepAwake.enable();
    await settle();
    expect(request).not.toHaveBeenCalled();
    await show('visible');
    expect(held()).toBe(1);
  });

  it('survives a refusal and tries again later', async () => {
    const { keepAwake, request, show, held } = setup();
    request.mockRejectedValueOnce(new DOMException('Low battery', 'NotAllowedError'));
    keepAwake.enable();
    await settle();
    expect(held()).toBe(0);
    await show('visible');
    expect(held()).toBe(1);
  });

  it('gives back a lock that came after it was turned off', async () => {
    const { keepAwake, request, held } = setup();
    keepAwake.enable();
    keepAwake.disable();
    await settle();
    expect([request.mock.calls.length, held()]).toEqual([1, 0]);
  });

  it('destroy releases the lock for good', async () => {
    const { keepAwake, request, show, held } = setup();
    keepAwake.enable();
    await settle();
    keepAwake.destroy();
    keepAwake.enable();
    await show('visible');
    expect([request.mock.calls.length, held()]).toEqual([1, 0]);
  });
});
