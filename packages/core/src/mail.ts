// The normalized mailbox model (SPEC.md "Mailbox model"). Shared by the provider adapters and the
// backend, so it lives here rather than in either of them.

// Every provider we have an adapter for. Adding a provider means adding it here and its adapter
// to the registry in @claint/providers (which won't compile until you do).
export const PROVIDERS = ["fake"] as const;
export type Provider = (typeof PROVIDERS)[number];

export const LOCATIONS = ["inbox", "archive", "sent", "drafts", "spam", "trash"] as const;
export type Location = (typeof LOCATIONS)[number];

// Locations a user can move a message to. "sent" and "drafts" are set by the provider.
export type MovableLocation = Exclude<Location, "sent" | "drafts">;

export type Address = { address: string; name?: string };

// Optional provider signals, normalized. Triage may use them as input; nothing depends on them.
export type Hints = {
  promotional?: boolean;
  bulk?: boolean;
  providerImportant?: boolean;
  providerSpam?: boolean;
};

// From the List-Unsubscribe headers. Powers one-click unsubscribe in the brand area.
export type Unsubscribe = { url?: string; mailto?: string; oneClick?: boolean };

// Any JSON value.
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
