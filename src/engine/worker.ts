import type { Request, Response } from './bridge.ts';
import { parseReplay, replay } from './replay.ts';
import { Simulator } from './simulator.ts';
import type { ReplayDocument } from './types.ts';
import { buildPartitionStory } from './story.ts';
import { buildVoteEcho } from './echo.ts';

let sim = new Simulator();
let history: ReplayDocument | null = null;
self.onmessage = (event: MessageEvent<Request & { id: number }>) => {
  const request = event.data;
  let result: Response['result'];
  let replayUpdate: Response['replay'];
  const previousCursor = sim.actionCount;
  let error: string | undefined;
  let story: Response['story'];
  try {
    switch (request.type) {
      case 'echo': {
        const built = buildVoteEcho();
        sim = replay(built.document);
        history = built.document;
        replayUpdate = { type: 'replace', document: history };
        break;
      }
      case 'story': {
        if (!Number.isInteger(request.chapter) || request.chapter < 0 || request.chapter > 5)
          throw new Error('实验章节无效。');
        const built = buildPartitionStory();
        sim = replay(built.document, built.checkpoints[request.chapter]);
        history = built.document;
        replayUpdate = { type: 'replace', document: history };
        story = {
          checkpoints: built.checkpoints,
          oldLeader: built.oldLeader,
          newLeader: built.newLeader,
        };
        break;
      }
      case 'init': {
        sim = new Simulator(request.seed);
        history = null;
        if (request.starter !== false) {
          sim.act({ type: 'advance', ms: 1800 });
          const leader = sim.snapshot().nodes.find((n) => n.role === 'leader');
          if (leader) {
            sim.act({ type: 'write', node: leader.id, key: 'mission', value: 'orbit' });
            sim.act({ type: 'advance', ms: 200 });
            sim.act({ type: 'write', node: leader.id, key: 'mode', value: 'nominal' });
            sim.act({ type: 'advance', ms: 200 });
          }
        }
        replayUpdate = { type: 'replace', document: sim.export() };
        break;
      }
      case 'act':
        result = sim.act(request.action);
        history = null;
        replayUpdate = {
          type: 'append',
          keep: previousCursor,
          actions: sim.exportActions(previousCursor),
        };
        break;
      case 'load': {
        const doc = parseReplay(request.text);
        const restored = replay(doc);
        sim = restored;
        history = doc;
        replayUpdate = { type: 'replace', document: history };
        break;
      }
      case 'seek': {
        const doc = history ?? sim.export();
        const restored = replay(doc, request.cursor);
        history = doc;
        sim = restored;
        break;
      }
    }
  } catch (e) {
    error = e instanceof Error ? e.message : '实验执行失败。';
    // Preserve the same export semantics even if an action mutated its log
    // before throwing. Invalid preflight actions leave the replay untouched.
    if (request.type === 'act' && !history && sim.actionCount > previousCursor) {
      replayUpdate = {
        type: 'append',
        keep: previousCursor,
        actions: sim.exportActions(previousCursor),
      };
    }
  }
  const response: Response = {
    id: request.id,
    snapshot: sim.snapshot(),
    historyLength: history?.actions.length ?? sim.actionCount,
    result,
    replay: replayUpdate,
    error,
    story,
  };
  self.postMessage(response);
};
