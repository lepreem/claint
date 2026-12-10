// Sync rules (SPEC.md "Sync"): plain data in, plain data out.

const DAY = 24 * 60 * 60 * 1000;

export const FULL_SYNC_DAYS = 90;

export type FullSync = {
  startedAt: number; // stamped on every message the full sync sees
  since: number; // the oldest messages it downloads
};

export function newFullSync(now: number): FullSync {
  return { startedAt: now, since: now - FULL_SYNC_DAYS * DAY };
}

// The sweep skips the first day of the window: a provider may count "since" a little differently
// (whole days, time zones), and keeping a deleted message beats deleting a real one.
export function sweepFrom(fullSync: FullSync): number {
  return fullSync.since + DAY;
}

export function missedByFullSync(
  message: { seenInFullSync?: number },
  fullSync: FullSync,
): boolean {
  return message.seenInFullSync !== fullSync.startedAt;
}
