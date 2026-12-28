import type { Action, ActionResult, ReplayDocument, Snapshot } from './types.ts';
import type { PartitionStory } from './story.ts';

export type Request =
  | { type: 'story'; chapter: number }
  | { type: 'echo' }
  | { type: 'init'; seed: number; starter?: boolean }
  | { type: 'act'; action: Action }
  | { type: 'seek'; cursor: number }
  | { type: 'load'; text: string };

export type ReplayUpdate =
  | { type: 'replace'; document: ReplayDocument }
  | { type: 'append'; keep: number; actions: Action[] };
export interface Response {
  id: number;
  snapshot: Snapshot;
  historyLength: number;
  result?: ActionResult;
  replay?: ReplayUpdate;
  error?: string;
  story?: Omit<PartitionStory, 'document'>;
}

// The window owns this private replay log; appending in place avoids copying all
// confirmed actions on every simulation tick. An inconsistent update fails closed.
export function updateReplay(
  current: ReplayDocument | null,
  update: ReplayUpdate | undefined,
  historyLength: number,
  seed: number,
): ReplayDocument | null {
  if (update?.type === 'replace') current = update.document;
  else if (update?.type === 'append') {
    if (
      !current ||
      current.seed !== seed ||
      !Number.isInteger(update.keep) ||
      update.keep < 0 ||
      update.keep > current.actions.length ||
      update.keep + update.actions.length !== historyLength
    )
      return null;
    current.actions.length = update.keep;
    current.actions.push(...update.actions);
  }
  return current?.seed === seed && current.actions.length === historyLength ? current : null;
}
