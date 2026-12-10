// Where fake mailboxes live between calls. A real provider keeps mail on its own servers; the fake
// has none, and the backend can't keep anything in memory between function runs, so whoever uses
// the fake gives it a place to save each mailbox (in Convex: the devFakeMailboxes table). Keyed by
// address.

import { FakeMailbox, type FakeMailboxState } from "./mailbox";
import { sampleMailbox } from "./sample";

export interface FakeMailboxStore {
  load(address: string): Promise<FakeMailboxState | null>;
  save(address: string, state: FakeMailboxState): Promise<void>;
}

// A store that keeps mailboxes in memory, for tests. It keeps them as JSON text, so every load is
// a fresh copy and anything that wouldn't survive being saved for real breaks the tests.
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

// An account's mailbox. The first time an address is used, it starts as the sample mailbox.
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
