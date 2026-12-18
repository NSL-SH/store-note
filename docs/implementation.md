# Store Note: implementation

**Status: plan, 2026-12-18.** How [architecture.md](architecture.md) will become code: the stack,
the layout, what is taken from the siblings, how one release runs through the code, configuration,
running it, the milestones and how each is verified. Update this file as milestones land; replace
"will" with what was built.

---

## 1. Stack

Lamplighter's, so code and habits move between the two (D9).

| Concern | Choice | From |
|---|---|---|
| Language | TypeScript, Node 22, ESM | both siblings |
| Layout | npm workspaces `server/`, `web/` | Lamplighter |
| HTTP | Fastify 5; `@fastify/static` serves the built SPA on the same port | both |
| UI | React 19, Vite, react-router, react-query, Tailwind v4; every colour a token, light and dark | Lamplighter (tokens: Touchstone) |
| DB | SQLite via `better-sqlite3`, plain-SQL migrations, append-only | Lamplighter |
| Validation | zod; `zod-to-json-schema` for tool schemas | Lamplighter |
| MCP | `@modelcontextprotocol/sdk`, stateless Streamable HTTP (admin) | Lamplighter |
| Inference HTTP | `undici` with no header/body timeout (sessions outlive Node's 300 s default) | Lamplighter |
| YAML | `yaml` (Document API: config written back with comments; compose parsing) | both |
| Semver | `semver` with a loose fallback for non-semver tags | — |
| Markdown render (UI) | `react-markdown` + `remark-gfm`, no raw HTML | — |
| Tests | vitest, flat `server/src/*.test.ts`, 20 s timeout | Lamplighter |

No native dependency beyond `better-sqlite3` (prebuilt for amd64 and arm64). No login screen:
AppShield owns access in deployment; the admin MCP takes an optional bearer; callback tools use
per-session tokens.

## 2. Layout

```
server/src/
  index.ts            composition root: env → config → db → github → origins → services → routes → timers
  env.ts context.ts events.ts
  config/             ConfigStore: config.yaml read, validated (zod), written back with comments
  db/                 openDb + migrations.ts (append-only)
  origins/            origin registry (config ↔ origins table), watermark moves
  hooks/              POST /hooks/github: HMAC, origin match, commits → intake
  intake/             poll (compare API), manual run-commit, forced-push handling
  detect/             compose fetch + parse, appVersion(), classify() → changes, release rows
  gather/             facts builder: metadata, components, previous release, sources, upstream, own commits
  gather/sources/     resolution order: sourcesFile, ociLabel (registry client), heuristics
  queue/              pick next release (foreground first, next_try_at), backoff, attempts
  sessions/           prompt builder, session registry + tokens, run write/repair/regenerate
  inference/          types.ts, claude-code.ts, http.ts, index.ts: copied from Lamplighter
  tools/              workspace.ts (session tools), admin.ts (chat + MCP registry)
  check/              rules over a revision → {ok, messages}
  github/             client.ts (reads, rate-limit aware, token scrubbed), releases.ts (THE ONLY WRITES)
  protocol/           writer.md load, frontmatter, save-with-history, seed upgrade
  alerts/ usage/      deduplicated alerts; token usage per session and day
  chat/               loop.ts, prompt.md, threads
  mcp/                /mcp/admin, /api/v1/ws/:tool
  api/                REST for the SPA, /status/health, /healthz
web/src/
  api.ts              typed REST client (the only caller)
  pages/              Releases, Release, Commits, Apps, Protocol, Chat, Status, Usage, Settings
seed/
  protocol/writer.md  the writer protocol (§3 below) + history.json
  config.yaml         first-boot config
test/fixtures/        compose pairs per change kind; a recorded compare + push payload; registry answers
deploy/Dockerfile     node:22-bookworm-slim, non-root, `npm run build` output only
deploy/dev/           docker-compose.yml for local work
Apps/StoreNote/       store listing: backend + beaconify + AppShield
```

### Taken from the siblings

| What | From | Change |
|---|---|---|
| `inference/*` (driver, `classify`, `usageOf`, `callbackInstructions`) | Lamplighter `server/src/inference/` | callback text says "store files and upstream releases", not "repository" |
| `config/` write-back with comments | Lamplighter | — |
| session tokens + `/api/v1/ws/:tool` | Lamplighter `mcp/`, `sessions/` | read-only toolset (§5.4 of architecture) |
| `tools/admin.ts` single registry, `writes` mark, `read_only` filter | Touchstone `chat/registry.ts`, Lamplighter `tools/admin.ts` | — |
| chat loop + `{{CONTEXT}}` | Touchstone `chat/` | — |
| protocol history (sha256 snapshots, `log.jsonl`, frontmatter carried as bytes) | Touchstone `store/revisions.ts`, `domain/protocoledit.ts` | one file, not a directory of protocols |
| seed upgrade via `history.json` | Lamplighter `seed/checks/history.json` | — |
| app version / blob-sha reading, origin shape | Touchstone `store/registry.ts`, `domain/subjectversion.ts` | per commit, not per refresh |
| store listing (AppShield 5.x static OIDC, `beaconify`, folders, credentials) | `Apps/Lamplighter/docker-compose.yml` | `ALLOWED_PATHS: "status,hooks"` |
| usage page | Lamplighter `usage/`, Metrics page | per release instead of per check |

Copy, don't share: the siblings are separate repositories with no common package, and that stays.

## 3. The seed protocol

`seed/protocol/writer.md` starts from the n8n protocol's Step 3 (the mirror in the Seafile
`claude/bot/release-notes/protocol-mirror.md`), cut to what the writer still decides:

- **Audience**: a Yundera or NSL.sh user deciding whether to update and what to expect; not a
  developer reading a changelog.
- **Template**: `## {App} v{version}`, a bold one-line summary (*Initial AppStore release: …* or
  *Update from v{old} to v{new}: …*), **What's new** (4–8 user-facing bullets from the upstream
  releases or our commits, merged across every release in the range), **Updated Components**
  (the table given in the facts, kept as is), **Breaking Changes** (only if any), **Migration
  Notes** (always: default credentials, data folders, "no migration required" when true),
  **Links** (upstream release notes, documentation, repository).
- **Thin facts**: when no upstream release was found, say so in one line and write from the
  metadata and commits; never invent features.
- **Own images**: summarise the store's commit messages for the user; drop ticket references
  (`Deck #978`) and internal wording.
- **Output**: call `finish` with the body only; the title and the components table are not yours
  to change.

## 4. One release through the code

1. `hooks/github.ts` verifies the signature, finds origin `yundera`, inserts the commits
   (`intake/record.ts`, one transaction), wakes `queue/`. Or `intake/poll.ts` does the same from
   the compare API and moves the watermark after the insert.
2. `detect/index.ts` takes a `commits.state = 'new'` row, lists `Apps/*/docker-compose.yml` in its
   files, reads each compose at `sha` and `sha^` through `github/client.ts` (by blob sha, cached),
   runs `appVersion()` and `classify()`, writes `changes`, and for `new`/`bump` inserts a
   `releases` row unless the tag exists (`github/client.ts → tagExists`).
3. `queue/next.ts` picks the oldest foreground release, else the oldest background one whose
   `next_try_at` has passed, while fewer than `writer.concurrency` sessions run.
4. `gather/index.ts` builds the facts; `facts` row with sha256. Infra errors → `retry` (no attempt).
5. `sessions/write.ts` renders `protocol + facts`, mints a token, calls `driver.runSession()`.
   The agent curls `/api/v1/ws/get_facts`, maybe `get_upstream_release`, then `finish`.
   `finish` stores a `revisions` row (`by: write`) and marks the session done.
6. `check/index.ts` runs the rules. Fail → `sessions/repair.ts` once → still failing →
   `needs-attention` + alert.
7. `publish` (in `queue/after.ts`): armed → `github/releases.ts#create`; else `ready`.
   `published` stores `github_id`, `url`, `published_at`; `events` logs `RELEASE_PUBLISHED`.
8. `usage/` records the session's `_meta.usage` against the release.

## 5. Configuration and running it

### Environment (first boot seeds `config.yaml`; afterwards Settings wins)

| Variable | Default | Meaning |
|---|---|---|
| `STORE_NOTE_DATA_DIR` | `/DATA` | the volume |
| `STORE_NOTE_PORT` / `STORE_NOTE_HOST` | `8080` / `0.0.0.0` | |
| `STORE_NOTE_CALLBACK_URL` | `http://store-note-backend:8080` | where the agent reaches the session tools: the backend on `pcs`, never through AppShield (Touchstone's `CALLBACK_URL` rule) |
| `STORE_NOTE_INFERENCE_URL` / `_TOOL` / `_VIA` | `http://beacon-backend:9300/mcp` / `claude-code__query_claude` / `beacon` | |
| `STORE_NOTE_GITHUB_TOKEN` | — | seeds `data/github-token` once; Settings replaces it |
| `STORE_NOTE_ORIGINS` | `yundera=Yundera/AppStore@main:Apps` | seeds `origins` |

### Locally (this workspace)

`npm run dev` (tsx watch server on :8090, Vite on :5173 proxying `/api`, `/mcp`, `/hooks`,
`/status`). On this Windows host the POSIX env syntax in scripts fails under `cmd`, so use the
dev compose (Touchstone's lesson):

```bash
docker compose -f deploy/dev/docker-compose.yml up -d --build    # UI :5173, API :8090
```

- **Inference**: point at the yunderalabs Beacon from outside, or at a local claude-code
  container. A `fake` driver (tests and `STORE_NOTE_INFERENCE_DRIVER=fake`) returns a canned body
  so the pipeline runs without a model.
- **GitHub**: reads against the real `Yundera/AppStore` are fine (public). Writes only against a
  throwaway repository (proposed: `NSL-SH/store-note-sandbox`, a copy of a few `Apps/` folders),
  configured as a second origin; `Yundera/AppStore` stays disarmed locally.
- **Replay**: `npm run replay -- --origin yundera --since <sha> --db /tmp/replay.db` runs intake,
  detect and gather (and, with `--write`, the writer) over a past range into a scratch database,
  never publishing. It is how detection and notes are judged before go-live, without touching D8.

### On yunderalabs

`Apps/StoreNote/docker-compose.yml`, shaped like Lamplighter's listing:

| Service | Image | Notes |
|---|---|---|
| `store-note-backend` | `ghcr.io/nsl-sh/store-note:<exact>` | `user: $PUID:$PGID`, `expose: 8080`, volume `/DATA/AppData/store-note/data:/DATA`, on `pcs`, `cpu_shares`, memory limit 512M |
| `store-note-mcp` | `ghcr.io/worph/beaconify:<exact>` | `BEACONIFY_UPSTREAM_URL=http://store-note-backend:8080/mcp/admin` |
| `store-note` | `ghcr.io/nsl-sh/appshield:5.1.1` | the only route; `ALLOWED_PATHS: "status,hooks"` (the probe and the HMAC-verified webhook); OIDC via `x-compose-app.oidc`, `PASSWORD` break-glass |

Install from the repository's own store (`store.json` + `Apps/`), as Touchstone and Lamplighter
are. Then, on the box:

1. Settings → GitHub token (§11 Q2 decides which account); Status shows its scopes.
2. Settings → Webhook: copy the URL `https://store-note-<box>.nsl.sh/hooks/github` and the secret
   into `Yundera/AppStore` → Settings → Webhooks (push events, JSON).
3. Leave `publish.armed` off for the first days: every bump is written and shown *ready*.
4. Add the Uptime Kuma monitor on `/status/health`.
5. The user arms publishing.

### Release of Store Note itself

Bump the version in `package.json`, `server/package.json`, `web/package.json`,
`package-lock.json`, `VERSION` in `server/src/mcp/index.ts`, and the image tag and
`x-compose-app.version` in `Apps/StoreNote/docker-compose.yml`. Commit `release: X.Y.Z, <what>`,
tag `vX.Y.Z`, push both; `.github/workflows/docker-publish.yml` builds `ghcr.io/nsl-sh/store-note`
for amd64 and arm64. CI (`test.yml`): `npm run typecheck`, `npm test`, image build, `deploy/smoke.sh`.
Commit on `main`, no feature branches.

## 6. Milestones

Each ends with its verification; none needs the next to be useful.

| # | Scope | Done when |
|---|---|---|
| **M0** Skeleton | workspaces, composition root, config, db + migrations, SPA shell, `/healthz`, Dockerfile, CI, a `CLAUDE.md` for this repo | CI green; the image starts and serves the empty UI |
| **M1** Intake + detect | origins, poll, webhook (HMAC), manual run, watermark, `detect/` with the change table, Commits page | replay of the last 300 `Yundera/AppStore` commits classifies every app change; the `bump`/`new` list matches the tags those versions should have had; MetaWatch's `meta-core` commits show as `component` |
| **M2** Gather | facts, sources (file → OCI label → heuristics), upstream releases in range, own commits, Apps page | for the M1 replay set, the source resolution rate is reported per registry, and each miss is fixable through `sources.yaml` |
| **M3** Write + check | inference driver, session tools, seed protocol, repair turn, Release page, usage, protocol page with history | replay `--write` on ~20 varied bumps (upstream with releases, linuxserver, our own image, new app, no upstream found); notes read correctly to the user; check failures make sense |
| **M4** Publish | `github/releases.ts`, marker, armed/disarmed paths, updates, Unpublish, token in Settings | end to end on the sandbox repository: create, `422` race, update with and without our marker, unpublish |
| **M5** Operator | chat, admin MCP + `beaconify`, alerts, `/status/health`, Status page | chat answers "why no release for X"; MCP `run_commit` works through the box's Beacon; killing the agent opens `agent.unreachable` and turns the probe 503 |
| **M6** Deploy | `Apps/StoreNote` listing, first published image, install on yunderalabs disarmed, webhook on the store | a real push to `Yundera/AppStore` appears within seconds; a few days of ready notes reviewed; the user arms |

## 7. Tests that guard the invariants

- `github-writes.test.ts`: greps `server/src` and fails if any file but `github/releases.ts` sends
  `POST`, `PATCH`, `PUT` or `DELETE` to GitHub, or if `releases.ts` touches anything but
  `/releases` (and the tag delete of Unpublish) (invariant 1).
- `token.test.ts`: the token never appears in an error, a log line, a REST answer or a tool
  result (invariant 1).
- `tools.test.ts`: the session toolset has no write and no URL fetcher; `finish` is the only way a
  body enters the database from a session (invariant 2); `tools/admin.ts` exposes no arm,
  publish-while-disarmed, unpublish or token tool (invariant 11).
- `marker.test.ts`: an update is refused when the live body lacks our marker or carries another
  id (invariant 3).
- `detect.test.ts`: one fixture pair per change kind, version normalisation, `x-compose-app.version`
  precedence, unparsable compose, digest-only image.
- `intake.test.ts`: a crash between insert and watermark move loses nothing; a duplicate webhook
  and poll make one row; a forced push moves the watermark to the merge base (invariants 9, 10).
- `failures.test.ts`: each infra class retries without an attempt; `cannot`/`check` count
  (invariant 5). The driver's `classify` tests come with it from Lamplighter.
- `check.test.ts`: each rule, and that a failing body never reaches `releases.ts`.

## 8. Next (after v1)

Not designed further until v1 has run: a public read-only changelog page per app (`/public`,
Touchstone's board), more outlets, more forges than GitHub, other inference drivers, and a release for component-only bumps if D15 is ever revisited.
