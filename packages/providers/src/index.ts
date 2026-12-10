// The adapter registry: the one place that maps a provider to its adapter.
// The Record type makes this fail to compile if a provider in PROVIDERS (@claint/core) has no
// adapter.

import type { Provider } from "@claint/core";
import { createFakeAdapter, type FakeMailboxStore } from "./fake";
import type { AccountContext, MailProvider } from "./types";

// What the backend gives adapters to work with, besides the account itself. Grows as adapters need
// things from their host (Gmail will need a way to save refreshed OAuth tokens).
export type AdapterEnv = {
  fakeMailboxes: FakeMailboxStore;
};

const adapters: Record<Provider, (ctx: AccountContext, env: AdapterEnv) => MailProvider> = {
  fake: createFakeAdapter,
};

export function adapterFor(provider: Provider, ctx: AccountContext, env: AdapterEnv): MailProvider {
  return adapters[provider](ctx, env);
}

// For the backend's dev tools, which act as the fake provider's "outside world".
export {
  type FakeMailbox,
  type FakeMailboxState,
  type FakeMailboxStore,
  loadFakeMailbox,
  saveFakeMailbox,
} from "./fake";
export * from "./types";
