import { expect, test } from "bun:test";
import { describeMailProviderContract, drain, latest } from "../contract";
import type { ProviderMessage } from "../types";
import { CursorExpiredError } from "../types";
import { createFakeAdapter, fakeMailboxFor, setFakeMailbox } from "./index";
import { sampleMailbox } from "./sample";

let counter = 0;

// A fresh sample mailbox under a new address, so tests don't see each other's changes.
function freshAccount() {
  const address = `test-${crypto.randomUUID()}@example.com`;
  setFakeMailbox(address, sampleMailbox(address));
  return { address, mailbox: fakeMailboxFor(address), adapter: createFakeAdapter({ address, credentials: null }) };
}

function incoming(subject: string, sentAt = new Date()): ProviderMessage {
  counter += 1;
  return {
    providerMessageId: `new-${counter}`,
    providerThreadId: `t-new-${counter}`,
    from: { address: "someone@example.com" },
    to: [],
    cc: [],
    subject,
    sentAt,
    location: "inbox",
    providerTagNames: [],
    isRead: false,
    isStarred: false,
    hints: {},
    hasAttachments: false,
  };
}

describeMailProviderContract("fake", async () => {
  const { mailbox, adapter } = freshAccount();
  return {
    adapter,
    receive: async (subject) => mailbox.deliver(incoming(subject), { text: subject }),
  };
});

test("a message removed for good shows up as a delete", async () => {
  const { mailbox, adapter } = freshAccount();
  const { cursor } = await drain(adapter, null);
  mailbox.remove("m-001");

  const { changes } = await drain(adapter, cursor);
  expect(changes).toEqual([{ type: "delete", providerMessageId: "m-001" }]);
});

test("a message that changed several times is sent once, in its latest state", async () => {
  const { mailbox, adapter } = freshAccount();
  const { cursor } = await drain(adapter, null);
  mailbox.update("m-001", { isRead: true });
  mailbox.update("m-001", { location: "archive" });

  const { changes } = await drain(adapter, cursor);
  expect(changes).toHaveLength(1);
  expect(latest(changes).get("m-001")).toMatchObject({ isRead: true, location: "archive" });
});

test("an expired cursor throws CursorExpiredError", async () => {
  const { mailbox, adapter } = freshAccount();
  const { cursor } = await drain(adapter, null);
  mailbox.deliver(incoming("after the cursor"));
  mailbox.forgetHistory();

  await expect(adapter.listChanges(cursor)).rejects.toBeInstanceOf(CursorExpiredError);
});

test("changes made during a paged first sync are not lost", async () => {
  const { mailbox, adapter } = freshAccount();

  const page1 = await adapter.listChanges(null, { pageSize: 5 });
  // While the first sync is half done: a message from page 1 changes, and new mail arrives.
  const firstId = page1.changes[0]!.type === "upsert" ? page1.changes[0]!.message.providerMessageId : "";
  mailbox.update(firstId, { location: "trash" });
  mailbox.deliver(incoming("arrived mid-sync"));

  const rest = await drain(adapter, page1.cursor, 5);
  const state = latest([...page1.changes, ...rest.changes]);

  expect(state.get(firstId)?.location).toBe("trash");
  expect([...state.values()].map((m) => m?.subject)).toContain("arrived mid-sync");
});

test("first sync only goes back as far as `since`", async () => {
  const { adapter } = freshAccount();
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const page = await adapter.listChanges(null, { since, pageSize: 1000 });

  expect(page.changes.length).toBeGreaterThan(0);
  for (const change of page.changes) {
    if (change.type === "upsert") expect(change.message.sentAt.getTime()).toBeGreaterThanOrEqual(since.getTime());
  }
});
