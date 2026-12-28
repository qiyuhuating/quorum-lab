import { afterEach, describe, expect, it, vi } from 'vitest';
import { updateReplay, type Request, type Response } from '../src/engine/bridge.ts';
import { replay } from '../src/engine/replay.ts';
import type { ReplayDocument } from '../src/engine/types.ts';

async function workerHarness() {
  vi.resetModules();
  let reply: Response | undefined;
  let document: ReplayDocument | null = null;
  let id = 0;
  const worker = {
    onmessage: (_event: MessageEvent<Request & { id: number }>) => {},
    postMessage: (response: Response) => {
      // Match the actual worker boundary: subsequent worker updates cannot
      // mutate a document already received by the window.
      reply = structuredClone(response);
    },
  };
  vi.stubGlobal('self', worker);
  await import('../src/engine/worker.ts');
  return {
    send(request: Request) {
      reply = undefined;
      worker.onmessage({ data: { ...request, id: ++id } } as MessageEvent<
        Request & { id: number }
      >);
      const response = reply as Response | undefined;
      expect(response?.id).toBe(id);
      document = updateReplay(
        document,
        response!.replay,
        response!.historyLength,
        response!.snapshot.seed,
      );
      expect(document).not.toBeNull();
      expect(replay(document!, response!.snapshot.actionCount).snapshot()).toEqual(
        response!.snapshot,
      );
      return response!;
    },
    read: () => document!,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('worker replay cache', () => {
  it('keeps future actions on seek, then truncates at the actual accepted branch', async () => {
    const worker = await workerHarness();
    const story = worker.send({ type: 'story', chapter: 5 });
    expect(story.replay?.type).toBe('replace');
    const original = structuredClone(worker.read());
    expect(original.actions.length).toBeGreaterThan(2);
    const cached = worker.read();
    const seek = worker.send({ type: 'seek', cursor: 2 });
    expect(seek.replay).toBeUndefined();
    expect(worker.read()).toBe(cached);
    expect(worker.read()).toEqual(original);
    const rejected = worker.send({ type: 'act', action: { type: 'hold', packet: 999999 } });
    expect(rejected.error).toBeTruthy();
    expect(rejected.replay).toBeUndefined();
    expect(worker.read()).toEqual(original);
    const action = { type: 'network', latency: 10, loss: 0 } as const;
    const branch = worker.send({ type: 'act', action });
    expect(branch.replay).toEqual({ type: 'append', keep: 2, actions: [action] });
    expect(worker.read()).toBe(cached);
    expect(worker.read().actions).toEqual([...original.actions.slice(0, 2), action]);
  });

  it('synchronizes reset, loaded replay, invalid input, and echo without stale state', async () => {
    const worker = await workerHarness();
    worker.send({ type: 'init', seed: 11, starter: false });
    expect(worker.read()).toEqual({ version: 1, seed: 11, actions: [] });
    const doc: ReplayDocument = {
      version: 1,
      seed: 42,
      actions: [{ type: 'advance', ms: 1800 }],
    };
    expect(worker.send({ type: 'load', text: JSON.stringify(doc) }).replay?.type).toBe('replace');
    expect(worker.read()).toEqual(doc);
    expect(worker.send({ type: 'load', text: '{"version":99}' }).error).toBeTruthy();
    expect(worker.read()).toEqual(doc);
    expect(worker.send({ type: 'echo' }).replay?.type).toBe('replace');
    expect(worker.read().actions.length).toBeGreaterThan(1);
    worker.send({ type: 'init', seed: 7 });
    expect(worker.read().seed).toBe(7);
  });

  it('sends only one canonical action for a long history and mutates no old worker data', async () => {
    const worker = await workerHarness();
    const action = { type: 'network', latency: 10, loss: 0 } as const;
    const doc: ReplayDocument = {
      version: 1,
      seed: 7,
      actions: Array.from({ length: 5999 }, () => action),
    };
    worker.send({ type: 'load', text: JSON.stringify(doc) });
    const cached = worker.read();
    const reply = worker.send({ type: 'act', action });
    expect(reply.replay).toEqual({ type: 'append', keep: 5999, actions: [action] });
    expect(worker.read()).toBe(cached);
    expect(worker.read().actions).toHaveLength(6000);
    expect(worker.send({ type: 'act', action }).error).toBeTruthy();
    expect(worker.read().actions).toHaveLength(6000);
  });

  it('rejects inconsistent cache updates', () => {
    const current: ReplayDocument = { version: 1, seed: 7, actions: [] };
    expect(updateReplay(current, { type: 'append', keep: 1, actions: [] }, 1, 7)).toBeNull();
    expect(updateReplay(current, undefined, 0, 8)).toBeNull();
    expect(updateReplay(current, undefined, 1, 7)).toBeNull();
    expect(updateReplay(null, undefined, 0, 7)).toBeNull();
  });
});
