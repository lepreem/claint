// The contract every mail provider adapter implements. See SPEC.md "Provider adapters".
//
// Everything above this line speaks only these types. Gmail labels, Outlook folders, history ids,
// delta links, token refreshes: all of it is resolved inside the adapter.

import type { Address, Hints, Unsubscribe, location, provider, tagKind } from "../db/schema";

export type Provider = (typeof provider.enumValues)[number];
export type Location = (typeof location.enumValues)[number];
export type TagKind = (typeof tagKind.enumValues)[number];

// Locations a user can move a message to. "sent" and "drafts" are set by the provider.
export type MovableLocation = Exclude<Location, "sent" | "drafts">;

// Any JSON value. The adapter decides the shape; the app stores it and hands it back.
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type SyncCursor = Json;

// A tag as one account's provider sees it.
export type ProviderTag = {
  providerTagId: string;
  name: string;
  kind: TagKind;
};

// One message in our normalized mailbox model (SPEC.md "Mailbox model").
export type ProviderMessage = {
  providerMessageId: string;
  providerThreadId: string;
  internetMessageId?: string;
  from: Address;
  to: Address[];
  cc: Address[];
  subject: string;
  // A short preview of the body, if the provider gives one for free.
  snippet?: string;
  sentAt: Date;
  location: Location;
  providerTagIds: string[];
  isRead: boolean;
  isStarred: boolean;
  hints: Hints;
  hasAttachments: boolean;
  unsubscribe?: Unsubscribe;
};

export type MessageBody = {
  text?: string;
  html?: string;
};

export type Change =
  // New message, or something about it changed. Always carries the full current state, so the
  // sync engine never has to merge partial updates.
  | { type: "upsert"; message: ProviderMessage }
  // Gone from the provider for good (not moved to trash: that's an upsert with location "trash").
  | { type: "delete"; providerMessageId: string };

export type ChangePage = {
  changes: Change[];
  // Pass this to the next listChanges call. Save it only after the changes are saved, so a crash
  // in between means re-reading a page, not losing one.
  cursor: SyncCursor;
  // More changes are ready right now; call again with `cursor` without waiting.
  hasMore: boolean;
};

export type ListChangesOptions = {
  // Only for the first sync (cursor is null): how far back to go.
  since?: Date;
  pageSize?: number;
};

export type Action =
  | { type: "move"; location: MovableLocation }
  | { type: "setRead"; value: boolean }
  | { type: "setStarred"; value: boolean }
  | { type: "addTag"; providerTagId: string }
  | { type: "removeTag"; providerTagId: string };

export interface MailProvider {
  // Changes since `cursor`. A null cursor means "first sync": everything since `options.since`.
  // Throws CursorExpiredError if the provider no longer remembers that far back; the caller
  // then does a fresh first sync.
  listChanges(cursor: SyncCursor | null, options?: ListChangesOptions): Promise<ChangePage>;

  listTags(): Promise<ProviderTag[]>;
  // The adapter picks the kind (e.g. a label on Gmail). Returns the existing tag if the name
  // is taken.
  createTag(name: string): Promise<ProviderTag>;

  getBody(providerMessageId: string): Promise<MessageBody>;

  // The provider's own search. Returns matching message ids, best first.
  search(query: string, limit?: number): Promise<string[]>;

  apply(providerMessageId: string, action: Action): Promise<void>;
}

// Everything an adapter needs to act on one account.
export type AccountContext = {
  address: string;
  credentials: Json | null;
};

export class CursorExpiredError extends Error {
  constructor() {
    super("sync cursor expired; a fresh first sync is needed");
    this.name = "CursorExpiredError";
  }
}

export class MessageNotFoundError extends Error {
  constructor(providerMessageId: string) {
    super(`message not found: ${providerMessageId}`);
    this.name = "MessageNotFoundError";
  }
}
