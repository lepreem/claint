// A pretend mail provider, held in memory. It behaves like a real provider from the outside:
// messages change over time, every change goes into a change log, and old log entries can be
// forgotten (like Gmail's history expiring). Tests and dev use it to make things happen.

import type { MessageBody, ProviderMessage, ProviderTag } from "../types";
import { MessageNotFoundError } from "../types";

type Stored = { message: ProviderMessage; body: MessageBody };

export class FakeMailbox {
  private messages = new Map<string, Stored>();
  private tags = new Map<string, ProviderTag>();
  // Every change, in order: which message changed at which sequence number.
  private log: { seq: number; providerMessageId: string }[] = [];
  private seq = 0;

  constructor(seed: { messages?: Stored[]; tags?: ProviderTag[] } = {}) {
    for (const tag of seed.tags ?? []) this.tags.set(tag.providerTagId, tag);
    for (const { message, body } of seed.messages ?? []) {
      this.messages.set(message.providerMessageId, { message: { ...message }, body });
    }
  }

  // --- What the "provider server" does on its own -------------------------------------------

  deliver(message: ProviderMessage, body: MessageBody = {}) {
    this.messages.set(message.providerMessageId, { message: { ...message }, body });
    this.record(message.providerMessageId);
  }

  update(providerMessageId: string, patch: Partial<ProviderMessage>) {
    const stored = this.mustGet(providerMessageId);
    stored.message = { ...stored.message, ...patch, providerMessageId };
    this.record(providerMessageId);
  }

  remove(providerMessageId: string) {
    this.mustGet(providerMessageId);
    this.messages.delete(providerMessageId);
    this.record(providerMessageId);
  }

  // Drop all change-log history, so any cursor from before now is expired.
  forgetHistory() {
    this.log = [];
  }

  // --- What the adapter reads -----------------------------------------------------------------

  get latestSeq() {
    return this.seq;
  }

  // Oldest sequence number a cursor can still resume from.
  get oldestResumableSeq() {
    const first = this.log[0];
    return first ? first.seq - 1 : this.seq;
  }

  changesAfter(seq: number) {
    return this.log.filter((entry) => entry.seq > seq);
  }

  get(providerMessageId: string): Stored | undefined {
    return this.messages.get(providerMessageId);
  }

  mustGet(providerMessageId: string): Stored {
    const stored = this.messages.get(providerMessageId);
    if (!stored) throw new MessageNotFoundError(providerMessageId);
    return stored;
  }

  allMessages(): Stored[] {
    return [...this.messages.values()];
  }

  allTags(): ProviderTag[] {
    return [...this.tags.values()];
  }

  addTag(tag: ProviderTag) {
    this.tags.set(tag.providerTagId, tag);
  }

  private record(providerMessageId: string) {
    this.seq += 1;
    this.log.push({ seq: this.seq, providerMessageId });
  }
}
