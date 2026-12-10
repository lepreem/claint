import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, schema, sql } from "./index";

let userId: string;
let accountId: string;

beforeAll(async () => {
  const [user] = await db
    .insert(schema.users)
    .values({ email: `test-${crypto.randomUUID()}@example.com`, sealedDataKey: new Uint8Array(32) })
    .returning();
  userId = user!.id;
  const [account] = await db
    .insert(schema.accounts)
    .values({ userId, provider: "fake", address: "me@example.com" })
    .returning();
  accountId = account!.id;
});

afterAll(async () => {
  await db.delete(schema.users).where(eq(schema.users.id, userId)); // cascades
  await sql.end();
});

const newMessage = (ref: string) => ({
  userId,
  accountId,
  providerMessageId: ref,
  providerThreadId: `thread-${ref}`,
  fromAddress: "someone@example.com",
  sentAt: new Date(),
  location: "inbox" as const,
});

test("inserts and updates get increasing versions", async () => {
  const [inserted] = await db.insert(schema.messages).values(newMessage("m1")).returning();
  const [updated] = await db
    .update(schema.messages)
    .set({ isRead: true })
    .where(eq(schema.messages.id, inserted!.id))
    .returning();

  expect(inserted!.version).toBeGreaterThan(0);
  expect(updated!.version).toBeGreaterThan(inserted!.version);
});

test("adding a tag is a change to the message row", async () => {
  const [tag] = await db.insert(schema.tags).values({ userId, name: "Receipts", source: "user" }).returning();
  const [msg] = await db.insert(schema.messages).values(newMessage("m2")).returning();
  const [tagged] = await db
    .update(schema.messages)
    .set({ tagIds: [tag!.id] })
    .where(eq(schema.messages.id, msg!.id))
    .returning();

  expect(tagged!.tagIds).toEqual([tag!.id]);
  expect(tagged!.version).toBeGreaterThan(msg!.version);
});

test("a user's versions become visible in order, even with concurrent writers", async () => {
  let releaseA!: () => void;
  const aMayCommit = new Promise<void>((r) => (releaseA = r));
  let aTookVersion!: () => void;
  const aHasVersion = new Promise<void>((r) => (aTookVersion = r));

  // A takes a version, then holds its transaction open.
  const a = sql.begin(async (tx) => {
    const [row] = await tx`
      insert into messages (user_id, account_id, provider_message_id, provider_thread_id, from_address, sent_at, location)
      values (${userId}, ${accountId}, 'conc-a', 't', 'a@example.com', now(), 'inbox')
      returning version`;
    aTookVersion();
    await aMayCommit;
    return Number(row!.version);
  });
  await aHasVersion;

  // B starts while A is open. It must wait for A instead of taking a version and committing first.
  let bDone = false;
  const b = sql
    .begin(async (tx) => {
      const [row] = await tx`
        insert into messages (user_id, account_id, provider_message_id, provider_thread_id, from_address, sent_at, location)
        values (${userId}, ${accountId}, 'conc-b', 't', 'b@example.com', now(), 'inbox')
        returning version`;
      return Number(row!.version);
    })
    .finally(() => (bDone = true));

  await Bun.sleep(200);
  expect(bDone).toBe(false);

  releaseA();
  const [versionA, versionB] = await Promise.all([a, b]);
  expect(versionB).toBeGreaterThan(versionA);
});
