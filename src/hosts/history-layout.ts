import type { Host } from '../types.js';

export const historyStores = {
  codex: ['sessions', 'archived_sessions'],
  agy: [],
} as const satisfies Record<Host, readonly string[]>;

export const zstdRolloutPath=(file:string)=>/\.jsonl\.zst$/i.test(file);
export const codexRolloutPath=(file:string)=>zstdRolloutPath(file)?file.slice(0,-4):file;
