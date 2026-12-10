import { expect, test } from "bun:test";
import { FULL_SYNC_DAYS, missedByFullSync, newFullSync, sweepFrom } from "./sync";

const DAY = 24 * 60 * 60 * 1000;

test("a full sync goes back FULL_SYNC_DAYS", () => {
  const fullSync = newFullSync(1000 * DAY);
  expect(fullSync).toEqual({ startedAt: 1000 * DAY, since: (1000 - FULL_SYNC_DAYS) * DAY });
});

test("the sweep leaves the first day of the window alone", () => {
  const fullSync = newFullSync(1000 * DAY);
  expect(sweepFrom(fullSync)).toBe(fullSync.since + DAY);
});

test("a message counts as missed unless this full sync stamped it", () => {
  const fullSync = newFullSync(1000 * DAY);
  expect(missedByFullSync({ seenInFullSync: fullSync.startedAt }, fullSync)).toBe(false);
  expect(missedByFullSync({ seenInFullSync: fullSync.startedAt - 1 }, fullSync)).toBe(true);
  expect(missedByFullSync({}, fullSync)).toBe(true);
});
