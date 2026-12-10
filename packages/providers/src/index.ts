// The adapter registry: the one place that maps a provider to its adapter.
// The Record type makes this fail to compile if a provider in PROVIDERS (@claint/core) has no
// adapter.

import type { Provider } from "@claint/core";
import { createFakeAdapter } from "./fake";
import type { AccountContext, MailProvider } from "./types";

const adapters: Record<Provider, (ctx: AccountContext) => MailProvider> = {
  fake: createFakeAdapter,
};

export function adapterFor(provider: Provider, ctx: AccountContext): MailProvider {
  return adapters[provider](ctx);
}

export * from "./types";
