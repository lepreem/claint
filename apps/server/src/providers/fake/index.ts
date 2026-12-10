// The fake adapter: implements MailProvider on top of a FakeMailbox, the same way the Gmail
// adapter will on top of the Gmail API.

import type {
  AccountContext,
  Action,
  Change,
  ChangePage,
  ListChangesOptions,
  MailProvider,
  ProviderTag,
  SyncCursor,
} from "../types";
import { CursorExpiredError } from "../types";
import { FakeMailbox } from "./mailbox";
import { sampleMailbox } from "./sample";

export { FakeMailbox };

// This adapter's cursor. During the first sync it pages through messages by id ("backfill");
// after that it follows the change log by sequence number.
type BackfillCursor = { seq: number; backfillAfter: string; since: string | null };
type FakeCursor = { seq: number } | BackfillCursor;

const DEFAULT_PAGE_SIZE = 100;

// One mailbox per address, so every fake account keeps its state while the server runs.
const mailboxes = new Map<string, FakeMailbox>();

export function fakeMailboxFor(address: string): FakeMailbox {
  let mailbox = mailboxes.get(address);
  if (!mailbox) {
    mailbox = sampleMailbox(address);
    mailboxes.set(address, mailbox);
  }
  return mailbox;
}

// Lets tests start an account with a specific mailbox instead of the sample one.
export function setFakeMailbox(address: string, mailbox: FakeMailbox) {
  mailboxes.set(address, mailbox);
}

export function createFakeAdapter(ctx: AccountContext): MailProvider {
  const box = () => fakeMailboxFor(ctx.address);

  return {
    async listChanges(cursor: SyncCursor | null, options: ListChangesOptions = {}): Promise<ChangePage> {
      const pageSize = options.pageSize ?? DEFAULT_PAGE_SIZE;
      const parsed = cursor === null ? null : parseCursor(cursor);

      if (parsed === null) return backfill(box(), startBackfill(box(), options.since), pageSize);
      if (isBackfill(parsed)) return backfill(box(), parsed, pageSize);
      return followLog(box(), parsed.seq, pageSize);
    },

    async listTags() {
      return box().allTags();
    },

    async createTag(name: string): Promise<ProviderTag> {
      const existing = box().allTags().find((t) => t.name === name);
      if (existing) return existing;
      const tag: ProviderTag = { providerTagId: `tag-${crypto.randomUUID()}`, name, kind: "label" };
      box().addTag(tag);
      return tag;
    },

    async getBody(providerMessageId) {
      return box().mustGet(providerMessageId).body;
    },

    async search(query, limit = 50) {
      const q = query.toLowerCase();
      return box()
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
      const { message } = box().mustGet(providerMessageId);
      switch (action.type) {
        case "move":
          return box().update(providerMessageId, { location: action.location });
        case "setRead":
          return box().update(providerMessageId, { isRead: action.value });
        case "setStarred":
          return box().update(providerMessageId, { isStarred: action.value });
        case "addTag":
          if (!box().allTags().some((t) => t.providerTagId === action.providerTagId)) {
            throw new Error(`unknown tag: ${action.providerTagId}`);
          }
          if (message.providerTagIds.includes(action.providerTagId)) return;
          return box().update(providerMessageId, {
            providerTagIds: [...message.providerTagIds, action.providerTagId],
          });
        case "removeTag":
          return box().update(providerMessageId, {
            providerTagIds: message.providerTagIds.filter((id) => id !== action.providerTagId),
          });
      }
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
