# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Store Note turns a version bump on an app store's `main` (`Yundera/AppStore` first) into a GitHub
release with a note written by an LLM. The service detects, gathers facts, checks and publishes; the
LLM (the shared claude-code container, through Beacon) writes only the body. `README.md` is what and
why, `docs/architecture.md` is the model (decisions D1–D16, invariants, pipeline §5.x, cited in code
comments), `docs/implementation.md` is how it is built and run. Read the relevant section before
changing behaviour; if the code must differ from the docs, update the doc in the same commit.

It is a sibling of Touchstone and Lamplighter (`D:\workspace\sandbox\Touchstone`, `..\lamplighter`) and
copies their modules rather than sharing a package. When in doubt about a pattern, Lamplighter's is the
reference.

## Commands

Run from the repo root (npm workspaces `server/`, `web/`; Node ≥ 22, ESM):

```bash
npm ci                      # install (npm 11 asks to approve install scripts: they are listed in package.json allowScripts)
npm run typecheck           # tsc for server and web (CI gate)
npm test                    # vitest run, server/src/**/*.test.ts (CI gate)
npx vitest run server/src/detect.test.ts -t "bump"     # one test
npm run build               # web (vite → server/public) then server (tsc → dist + copy assets)
npm run replay -- --origin yundera --last 300 --data <scratch dir> [--write N]   # dry run over past commits
```

`replay` never publishes. Add `--clone <local AppStore clone>` to spare the GitHub API quota (60 requests
an hour without a token); the other flags are in the header of `server/src/replay.ts`. Tests are flat files
in `server/src/`; `testApp()` in `testing.ts` builds an `App` on a temp volume with GitHub stubbed.

On this Windows host, run the stack in Docker rather than `npm run dev`:

```bash
docker compose -f deploy/dev/docker-compose.yml up -d --build      # UI + API on :8090
docker build -f deploy/Dockerfile -t store-note:smoke . && sh deploy/smoke.sh store-note:smoke <version>
```

Secrets for local work go in `deploy/dev/.env` (gitignored): `STORE_NOTE_GITHUB_TOKEN`,
`STORE_NOTE_INFERENCE_URL`. The dev stack uses the `fake` driver unless `STORE_NOTE_INFERENCE_DRIVER=claude-code`
is set too. Most `STORE_NOTE_*` variables only seed the volume on first boot; afterwards change them in
Settings, or recreate the volume.

## Architecture

- **Composition root** `server/src/index.ts`: env → config → db → secrets → GitHub client → services →
  routes → timers. `context.ts` is the `App` every route, job and tool gets.
- **Pipeline** (architecture §5): `hooks/` + `intake/` record commits and move the watermark →
  `detect/` classifies each app change and creates release rows → `queue/` picks one → `writer/` runs
  it: `gather/` builds the facts, a session through `inference/` writes with the read-only
  `tools/workspace.ts`, `check/` judges, one repair turn → `publish/` (when armed) → `github/releases.ts`.
  `pipeline/` is the timer loop that runs these stages; `index.ts` registers them.
- **Weekly article** (§5.9): `weekly/` composes a post from the published notes, `ghost/client.ts` posts it.
- **State** on the data volume: `store-note.db` (SQLite, `db/migrations.ts` **append-only**),
  `config.yaml` (written back with comments kept), `protocol/writer.md` + `.history/`,
  `sources.yaml`, `github-token`, `webhook-secret` and `ghost-key` (0600).
- **Seeds**: `seed/` is copied to a fresh volume. A changed `seed/protocol/writer.md` reaches existing
  installs only if the sha256 of the version they hold is in `seed/protocol/history.json`: list every
  shipped version there. `sources.yaml` is never overwritten once on a volume.
- **Surfaces**: REST under `/api/v1` (gate-guarded), `/api/v1/ws/:tool` (session tokens),
  `/mcp/admin` (bearer), `/hooks/github` (HMAC), `/status/health` (counts only), the SPA.
  `tools/admin.ts` is the one registry for the chat and the admin MCP.

## Invariants (tests guard them; architecture §3)

- Only `server/src/github/releases.ts` writes to GitHub, and only releases (+ the tag on Unpublish).
  The token is never returned, logged or put in an error.
- The model returns a body through `finish`; it never decides tag, version, title, target commit or
  whether there is a release, and never holds a credential.
- Never update a release whose body lacks our `<!-- store-note release=… -->` marker.
- Infrastructure failures (agent busy/missing/auth/timeout, GitHub 5xx/rate) never consume an attempt.
- Every commit seen gets a row and a reason; the watermark moves only after the rows exist.
- `publish.armed`, the token, the webhook secret, Unpublish, and the weekly article's switch and Ghost key are a person's: UI only, never chat or MCP.

## Releases

Two commits, because the second one deploys: Maison's `auto_update` on yunderalabs installs whatever
version the listing on `main` names, at 04:00.

1. Bump the version in `package.json`, `server/package.json`, `web/package.json`, `package-lock.json` and
   `server/src/version.ts`. Commit `release: X.Y.Z, <what changed>`, tag `vX.Y.Z`, push both;
   `docker-publish.yml` builds `ghcr.io/nsl-sh/store-note`.
2. Once the image is built and the user has authorized the install, bump the image tag and
   `x-compose-app.version` in `Apps/StoreNote/docker-compose.yml`. Commit `listing: Store Note X.Y.Z`, push.

Other commits use `<area>: <change>`. Commit on `main`, no feature branches.

## Not to do

- Don't install or update Store Note on yunderalabs (pushing a listing bump does), or touch the webhook of `Yundera/AppStore` without the user's
  explicit authorization in the chat: yunderalabs is a production box.
- Don't publish to `Yundera/AppStore` from a dev stack: dev writes go to `NSL-SH/store-note-sandbox`.
