// Where fake mailboxes are kept between calls: the fake has no servers of its own, and the backend
// keeps nothing in memory between function runs. In Convex: the devFakeMailboxes table.

import { FakeMailbox, type FakeMailboxState } from "./mailbox";
import { sampleMailbox } from "./sample";

export interface FakeMailboxStore {
  load(address: string): Promise<FakeMailboxState | null>;
  save(address: string, state: FakeMailboxState): Promise<void>;
}

// For tests. Stored as JSON text, so anything that wouldn't survive a real save breaks the tests.
export function memoryMailboxStore(): FakeMailboxStore {
  const saved = new Map<string, string>();
  return {
    async load(address) {
      const json = saved.get(address);
      return json === undefined ? null : JSON.parse(json);
    },
    async save(address, state) {
      saved.set(address, JSON.stringify(state));
    },
  };
}

// A new address starts with the sample mailbox.
export async function loadFakeMailbox(
  store: FakeMailboxStore,
  address: string,
): Promise<FakeMailbox> {
  const state = await store.load(address);
  if (state) return FakeMailbox.fromState(state);
  const mailbox = sampleMailbox(address);
  await saveFakeMailbox(store, address, mailbox);
  return mailbox;
}

export async function saveFakeMailbox(
  store: FakeMailboxStore,
  address: string,
  mailbox: FakeMailbox,
) {
  await store.save(address, mailbox.toState());
}
