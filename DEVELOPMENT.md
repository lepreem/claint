# Development

How to set up, run and test clAInt. SPEC.md says what we're building and why; this file says how to
work on it.

## Setup

1. Only install package versions at least 60 days old. In `~/.bunfig.toml`:

   ```toml
   [install]
   minimumReleaseAge = 5184000
   ```

2. `bun install` at the repo root.
3. Start the local Convex backend (in `apps/backend`):
   `CONVEX_AGENT_MODE=anonymous bunx convex dev`. Keep it running: `--once` stops the backend when
   it exits, so scheduled functions (like sync) never run.

## Checks

`bun run lint`, `bun run typecheck`, `bun run test` at the repo root. All three must pass before a
commit.

## Trying sync by hand

With `convex dev` running, the commands at the top of `apps/backend/convex/dev/fakeProvider.ts`
create a fake account, deliver mail, delete mail and expire the cursor. `bunx convex data messages`
shows the result.

## In the Docker sandbox

- Bun lives in `~/.bun/bin`. If `bun` isn't found, run commands through `bash -l -c "..."`.
- The project folder is mounted from the Mac, and SQLite can't write there ("attempt to write a
  readonly database"), so `convex dev` fails with "Local backend did not start". Fix: delete
  `apps/backend/.convex/local` and create
  `~/.convex/anonymous-convex-backend-state/anonymous-agent/`. With no project-local state, the
  Convex CLI falls back to that folder, which is on the sandbox's own disk.
- The firewall must allow `version.convex.dev`.
- The sandbox has no git identity. Commit with
  `git -c user.name="..." -c user.email="..." commit`, using the author of the existing commits.
