// The fake adapter: implements MailProvider on top of a FakeMailbox, the same way the Gmail
// adapter will on top of the Gmail API.

import type {
  AccountContext,
  Action,
  Change,
  ChangePage,
  ListChangesOptions,
  MailProvider,
  SyncCursor,
} from "../types";
import { CursorExpiredError } from "../types";
import { FakeMailbox, type FakeMailboxState } from "./mailbox";
import { sampleMailbox } from "./sample";

export { FakeMailbox, type FakeMailboxState };

// Where fake mailboxes live between calls. A real provider keeps mail on its own servers; the fake
// has none, and the backend can't keep anything in memory between function runs, so whoever uses
// the fake gives it a place to save each mailbox (in Convex: a dev-only table). Keyed by address.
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
export async function loadFakeMailbox(store: FakeMailboxStore, address: string): Promise<FakeMailbox> {
  const state = await store.load(address);
  if (state) return FakeMailbox.fromState(state);
  const mailbox = sampleMailbox(address);
  await store.save(address, mailbox.toState());
  return mailbox;
}

// Load a mailbox, change it, save it. How tests and dev tools make things happen "at the provider".
export async function changeFakeMailbox<T>(
  store: FakeMailboxStore,
  address: string,
  change: (mailbox: FakeMailbox) => T,
): Promise<T> {
  const mailbox = await loadFakeMailbox(store, address);
  const result = change(mailbox);
  await store.save(address, mailbox.toState());
  return result;
}

// This adapter's cursor. During the first sync it pages through messages by id ("backfill");
// after that it follows the change log by sequence number.
type BackfillCursor = { seq: number; backfillAfter: string; since: string | null };
type FakeCursor = { seq: number } | BackfillCursor;

const DEFAULT_PAGE_SIZE = 100;

export function createFakeAdapter(
  ctx: AccountContext,
  env: { fakeMailboxes: FakeMailboxStore },
): MailProvider {
  const box = () => loadFakeMailbox(env.fakeMailboxes, ctx.address);

  return {
    async listChanges(cursor: SyncCursor | null, options: ListChangesOptions = {}): Promise<ChangePage> {
      const pageSize = options.pageSize ?? DEFAULT_PAGE_SIZE;
      const parsed = cursor === null ? null : parseCursor(cursor);
      const mailbox = await box();

      if (parsed === null) return backfill(mailbox, startBackfill(mailbox, options.since), pageSize);
      if (isBackfill(parsed)) return backfill(mailbox, parsed, pageSize);
      return followLog(mailbox, parsed.seq, pageSize);
    },

    async getBody(providerMessageId) {
      return (await box()).mustGet(providerMessageId).body;
    },

    async search(query, limit = 50) {
      const q = query.toLowerCase();
      return (await box())
        .allMessages()
        .filter(({ message, body }) =>
          [message.subject, message.from.address, message.from.name ?? "", body.text ?? ""].some((field) =>
            field.toLowerCase().includes(q),
          ),
        )
        .sort((a, b) => b.message.sentAt.getTime() - a.message.sentAt.getTime())
        .slice(0, limit)
        .map(({ message }) => message.providerMessageId);
    },

    async apply(providerMessageId, action: Action) {
      await changeFakeMailbox(env.fakeMailboxes, ctx.address, (mailbox) => {
        switch (action.type) {
          case "move":
            return mailbox.update(providerMessageId, { location: action.location });
          case "setRead":
            return mailbox.update(providerMessageId, { isRead: action.value });
          case "setStarred":
            return mailbox.update(providerMessageId, { isStarred: action.value });
        }
      });
    },
  };
}

function startBackfill(mailbox: FakeMailbox, since: Date | undefined): BackfillCursor {
  // Remember where the change log is now. Anything that changes while we page through the
  // backfill gets replayed from here afterwards.
  return { seq: mailbox.latestSeq, backfillAfter: "", since: since?.toISOString() ?? null };
}

// Page through all messages, ordered by id. Ordering by something that never changes means a
// message can't be skipped when others are added or removed between pages.
function backfill(
  mailbox: FakeMailbox,
  cursor: BackfillCursor,
  pageSize: number,
): ChangePage {
  const since = cursor.since ? new Date(cursor.since) : null;
  const remaining = mailbox
    .allMessages()
    .filter(({ message }) => !since || message.sentAt >= since)
    .filter(({ message }) => message.providerMessageId > cursor.backfillAfter)
    .sort((a, b) => (a.message.providerMessageId < b.message.providerMessageId ? -1 : 1));

  const page = remaining.slice(0, pageSize);
  const changes: Change[] = page.map(({ message }) => ({ type: "upsert", message: { ...message } }));
  const last = page.at(-1);

  if (remaining.length > pageSize && last) {
    return {
      changes,
      cursor: { ...cursor, backfillAfter: last.message.providerMessageId },
      hasMore: true,
    };
  }
  // Backfill done; switch to following the change log. hasMore is true if anything changed
  // since the backfill started.
  return {
    changes,
    cursor: { seq: cursor.seq },
    hasMore: mailbox.latestSeq > cursor.seq,
  };
}

function followLog(mailbox: FakeMailbox, seq: number, pageSize: number): ChangePage {
  if (seq < mailbox.oldestResumableSeq) throw new CursorExpiredError();

  const entries = mailbox.changesAfter(seq);
  const page = entries.slice(0, pageSize);

  // A message that changed three times only needs to be sent once, with its current state.
  const ids = [...new Set(page.map((e) => e.providerMessageId))];
  const changes: Change[] = ids.map((providerMessageId) => {
    const stored = mailbox.get(providerMessageId);
    return stored
      ? { type: "upsert", message: { ...stored.message } }
      : { type: "delete", providerMessageId };
  });

  return {
    changes,
    cursor: { seq: page.at(-1)?.seq ?? seq },
    hasMore: entries.length > page.length,
  };
}

function isBackfill(cursor: FakeCursor): cursor is BackfillCursor {
  return "backfillAfter" in cursor;
}

function parseCursor(cursor: SyncCursor): FakeCursor {
  if (typeof cursor !== "object" || cursor === null || Array.isArray(cursor)) {
    throw new Error("invalid fake cursor");
  }
  const { seq, backfillAfter, since } = cursor;
  if (typeof seq !== "number") throw new Error("invalid fake cursor");
  if (typeof backfillAfter === "string") {
    return { seq, backfillAfter, since: typeof since === "string" ? since : null };
  }
  return { seq };
}
