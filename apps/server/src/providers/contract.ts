// Tests every adapter must pass. They use only the MailProvider interface, so the same suite runs
// against the fake now and against Gmail and Outlook (with test accounts) later.

import { beforeEach, describe, expect, test } from "bun:test";
import type { Change, MailProvider, ProviderMessage, SyncCursor } from "./types";
import { MessageNotFoundError } from "./types";

export type ContractHarness = {
  adapter: MailProvider;
  // Make a new message arrive from outside, as if someone emailed this account.
  receive(subject: string): Promise<void>;
};

// Read every page until the adapter says there's nothing more right now.
export async function drain(adapter: MailProvider, cursor: SyncCursor | null, pageSize?: number) {
  const changes: Change[] = [];
  let hasMore = true;
  while (hasMore) {
    const page = await adapter.listChanges(cursor, { pageSize });
    changes.push(...page.changes);
    cursor = page.cursor;
    hasMore = page.hasMore;
  }
  return { changes, cursor };
}

// The state each message ends up in after applying changes in order.
export function latest(changes: Change[]) {
  const state = new Map<string, ProviderMessage | null>();
  for (const change of changes) {
    if (change.type === "upsert") state.set(change.message.providerMessageId, change.message);
    else state.set(change.providerMessageId, null);
  }
  return state;
}

export function describeMailProviderContract(name: string, setup: () => Promise<ContractHarness>) {
  describe(`MailProvider contract: ${name}`, () => {
    let h: ContractHarness;
    let cursor: SyncCursor;
    let first: ProviderMessage[];

    beforeEach(async () => {
      h = await setup();
      const result = await drain(h.adapter, null);
      cursor = result.cursor;
      first = [...latest(result.changes).values()].filter((m) => m !== null);
    });

    const someInboxMessage = () => {
      const m = first.find((m) => m.location === "inbox");
      if (!m) throw new Error("the test mailbox needs at least one inbox message");
      return m;
    };

    test("first sync returns normalized messages", () => {
      expect(first.length).toBeGreaterThan(0);
      for (const m of first) {
        expect(m.providerMessageId).toBeString();
        expect(m.providerThreadId).toBeString();
        expect(m.from.address).toContain("@");
        expect(m.sentAt).toBeInstanceOf(Date);
        expect(["inbox", "archive", "sent", "drafts", "spam", "trash"]).toContain(m.location);
      }
    });

    test("paging returns the same messages as one big page", async () => {
      const paged = await drain(h.adapter, null, 3);
      const ids = (changes: Change[]) => [...latest(changes).keys()].sort();
      expect(ids(paged.changes)).toEqual(first.map((m) => m.providerMessageId).sort());
    });

    test("nothing changed means no changes", async () => {
      const { changes } = await drain(h.adapter, cursor);
      expect(changes).toEqual([]);
    });

    test("new mail shows up as an upsert", async () => {
      await h.receive("Contract test: hello");
      const { changes } = await drain(h.adapter, cursor);
      const subjects = [...latest(changes).values()].map((m) => m?.subject);
      expect(subjects).toContain("Contract test: hello");
    });

    test("moving, reading and starring show up as changes", async () => {
      const m = someInboxMessage();
      await h.adapter.apply(m.providerMessageId, { type: "move", location: "archive" });
      await h.adapter.apply(m.providerMessageId, { type: "setRead", value: true });
      await h.adapter.apply(m.providerMessageId, { type: "setStarred", value: true });

      const after = latest((await drain(h.adapter, cursor)).changes).get(m.providerMessageId);
      expect(after).toMatchObject({ location: "archive", isRead: true, isStarred: true });
    });

    test("tags can be created, added and removed", async () => {
      const m = someInboxMessage();
      const tag = await h.adapter.createTag("Contract test tag");
      expect(await h.adapter.createTag("Contract test tag")).toEqual(tag);
      expect((await h.adapter.listTags()).map((t) => t.providerTagId)).toContain(tag.providerTagId);

      await h.adapter.apply(m.providerMessageId, { type: "addTag", providerTagId: tag.providerTagId });
      const tagged = latest((await drain(h.adapter, cursor)).changes).get(m.providerMessageId);
      expect(tagged?.providerTagIds).toContain(tag.providerTagId);

      await h.adapter.apply(m.providerMessageId, { type: "removeTag", providerTagId: tag.providerTagId });
      const untagged = latest((await drain(h.adapter, cursor)).changes).get(m.providerMessageId);
      expect(untagged?.providerTagIds).not.toContain(tag.providerTagId);
    });

    test("bodies can be fetched", async () => {
      const body = await h.adapter.getBody(someInboxMessage().providerMessageId);
      expect(body.text ?? body.html).toBeString();
    });

    test("unknown messages throw MessageNotFoundError", async () => {
      await expect(h.adapter.getBody("does-not-exist")).rejects.toBeInstanceOf(MessageNotFoundError);
    });

    test("provider search finds messages by subject", async () => {
      await h.receive("Contract test: zebra quartz");
      const ids = await h.adapter.search("zebra quartz");
      const { changes } = await drain(h.adapter, cursor);
      const found = ids.map((id) => latest(changes).get(id)?.subject);
      expect(found).toContain("Contract test: zebra quartz");
    });
  });
}
