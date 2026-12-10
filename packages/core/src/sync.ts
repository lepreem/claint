// The rules for syncing a mailbox (SPEC.md "Sync"). Plain data in, plain data out: no database,
// no provider. apps/backend/convex/sync.ts does the reading and writing and asks these.

const DAY = 24 * 60 * 60 * 1000;

// How far back a full sync (a download from scratch) goes.
export const FULL_SYNC_DAYS = 90;

export type FullSync = {
  // When it started. Every message it sees is stamped with this.
  startedAt: number;
  // The oldest messages it downloads.
  since: number;
};

export function newFullSync(now: number): FullSync {
  return { startedAt: now, since: now - FULL_SYNC_DAYS * DAY };
}

// At the end of a full sync, messages it didn't see are gone from the provider and get deleted.
// Only messages sent after this time are judged: a provider may count "since" a bit differently
// (whole days, another time zone), so near the start of the window we can't be sure it was
// listed. Better to keep a deleted message than to delete a real one.
export function sweepFrom(fullSync: FullSync): number {
  return fullSync.since + DAY;
}

export function missedByFullSync(
  message: { seenInFullSync?: number },
  fullSync: FullSync,
): boolean {
  return message.seenInFullSync !== fullSync.startedAt;
}
