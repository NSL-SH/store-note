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

On this Windows host, run the stack in Docker rather than `npm run dev`:

```bash
docker compose -f deploy/dev/docker-compose.yml up -d --build      # UI + API on :8090
docker build -f deploy/Dockerfile -t store-note:smoke . && sh deploy/smoke.sh store-note:smoke <version>
```

Secrets for local work go in `deploy/dev/.env` (gitignored): `STORE_NOTE_GITHUB_TOKEN`,
`STORE_NOTE_INFERENCE_URL`. Without an inference URL the dev stack uses the `fake` driver.

## Architecture

- **Composition root** `server/src/index.ts`: env → config → db → secrets → GitHub client → services →
  routes → timers. `context.ts` is the `App` every route, job and tool gets.
- **Pipeline** (architecture §5): `hooks/` + `intake/` record commits and move the watermark →
  `detect/` classifies each app change and creates release rows → `queue/` → `gather/` builds the
  facts → `sessions/` runs the writer through `inference/` with the read-only `tools/workspace.ts`
  → `check/` → `github/releases.ts` publishes.
- **Weekly article** (§5.9): `weekly/` composes a post from the published notes, `ghost/client.ts` posts it.
- **State** on the data volume: `store-note.db` (SQLite, `db/migrations.ts` **append-only**),
  `config.yaml` (written back with comments kept), `protocol/writer.md` + `.history/`,
  `sources.yaml`, `github-token`, `webhook-secret` and `ghost-key` (0600).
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
- `publish.armed`, the token, the webhook secret and Unpublish are a person's: UI only, never chat or MCP.

## Releases

Bump the version in `package.json`, `server/package.json`, `web/package.json`, `package-lock.json`,
`server/src/version.ts`, and the image tag + `x-compose-app.version` in
`Apps/StoreNote/docker-compose.yml`. Commit `release: X.Y.Z, <what changed>`, tag `vX.Y.Z`, push both;
`docker-publish.yml` builds `ghcr.io/nsl-sh/store-note`. Other commits use `<area>: <change>`. Commit on
`main`, no feature branches.

## Not to do

- Don't install Store Note on yunderalabs or touch the webhook of `Yundera/AppStore` without the user's
  explicit authorization in the chat: yunderalabs is a production box.
- Don't publish to `Yundera/AppStore` from a dev stack: dev writes go to `NSL-SH/store-note-sandbox`.
