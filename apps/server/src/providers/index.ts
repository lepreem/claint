// The adapter registry: the one place that maps a provider to its adapter.
// The Record type makes this fail to compile if a provider in the database enum has no adapter.

import { createFakeAdapter } from "./fake";
import type { AccountContext, MailProvider, Provider } from "./types";

const adapters: Record<Provider, (ctx: AccountContext) => MailProvider> = {
  fake: createFakeAdapter,
};

export function adapterFor(provider: Provider, ctx: AccountContext): MailProvider {
  return adapters[provider](ctx);
}

export * from "./types";
