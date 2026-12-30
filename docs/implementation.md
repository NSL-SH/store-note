# Store Note: implementation

**Status: installed on yunderalabs since 2026-12-18, publishing since 2026-12-28.** How [architecture.md](architecture.md)
became code: the stack, the layout, what is taken from the siblings, how one release runs through the
code, configuration, running it, the milestones and what verified each (§6.1, as of 0.1.0), and what
changed since (§6.2, §6.3).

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
  gather/             also registry.ts (OCI labels), sources.ts (sources.yaml → label → heuristics),
                      upstream.ts (releases in range), render.ts (facts markdown, components table)
  writer/             one write/repair/regenerate: gather → session → check → repair → revision
  queue/              pick next release (foreground first, next_try_at), concurrency, recovery
  sessions/           session registry + tokens
  publish/            the armed stage, Publish / Publish all / Unpublish, arming (hold)
  releases/           release rows and states; person actions (regenerate, skip, edit)
  status/             agent probe on a timer, github.rate, the Status report
  inference/          types.ts, claude-code.ts, http.ts, index.ts: copied from Lamplighter
  tools/              workspace.ts (session tools), admin.ts (chat + MCP registry)
  check/              rules over a revision → {ok, messages}
  github/             client.ts (reads, rate-limit aware, token scrubbed), releases.ts (THE ONLY WRITES)
  protocol/           writer.md load, frontmatter, save-with-history, seed upgrade
  alerts/ usage/      deduplicated alerts; token usage per session and day
  chat/               index.ts (the loop), prompt.md, threads
  mcp/                /mcp/admin (the session tools are /api/v1/ws/:tool, in api/ws.ts)
  api/                REST for the SPA, the gate guard, /status/health
  replay.ts           npm run replay: intake → detect → gather (→ write) over past commits, never publishing
web/src/
  api.ts              typed REST client (the only caller)
  pages/              Releases, Release, Commits, Apps, Protocol, Chat, Status, Usage, Settings
seed/
  protocol/writer.md  the writer protocol (§3 below) + history.json
  sources.yaml        image → upstream repository pins (copied to the volume on first boot)
server/src/*.test.ts  flat test files (fixtures inline; `testing.ts` builds an App on a temp volume)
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
| `tools/admin.ts` single registry, `readOnly` / `scope` marks, `read_only` filter | Lamplighter `tools/admin.ts` | new tool list |
| chat loop (one tool per round, JSON answers, typed confirmation) | Lamplighter `chat/` | no context file |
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
| `STORE_NOTE_INFERENCE_DRIVER` / `_BEARER` | `claude-code` / — | `fake` writes placeholder notes (tests, dev) |
| `STORE_NOTE_GITHUB_TOKEN` | — | seeds `data/github-token` once; Settings replaces it |
| `STORE_NOTE_ORIGINS` | `yundera=Yundera/AppStore@main:Apps` | seeds `origins` |
| `STORE_NOTE_ADMIN_MCP_TOKEN` | generated | seeds the admin MCP bearer once (shared with the beaconify sidecar) |
| `STORE_NOTE_GATE_HOSTS` | — | peer hosts allowed on `/api/v1` (the gate's container name); unset in local dev |

### Locally (this workspace)

`npm run dev` (tsx watch server on :8090, Vite on :5173 proxying `/api`, `/mcp`, `/hooks`,
`/status`). On this Windows host the POSIX env syntax in scripts fails under `cmd`, so use the
dev compose (Touchstone's lesson):

```bash
docker compose -f deploy/dev/docker-compose.yml up -d --build    # UI + API on :8090
```

- **Inference**: point at the yunderalabs Beacon from outside, or at a local claude-code
  container. A `fake` driver (tests and `STORE_NOTE_INFERENCE_DRIVER=fake`) returns a canned body
  so the pipeline runs without a model.
- **GitHub**: reads against the real `Yundera/AppStore` are fine (public). Writes only against a
  throwaway repository (proposed: `NSL-SH/store-note-sandbox`, a copy of a few `Apps/` folders),
  configured as a second origin; `Yundera/AppStore` stays disarmed locally.
- **Replay**: `npm run replay -- --origin yundera --last 300 --data <scratch dir> [--clone <local
  clone>] [--sources] [--gather <tag,…>] [--write N]` runs intake and detect over past commits into a
  scratch volume (`--clone` reads a local clone instead of the API), reports source resolution,
  prints the facts of the releases named by `--gather`, and with `--write N` writes the newest N
  notes into `notes/<tag>.md` there (the session tools are served on `STORE_NOTE_PORT` meanwhile, for
  the agent to call back; it stops at the first infrastructure failure). It never publishes. It is how
  detection and notes are judged before go-live, without touching D8.

### On yunderalabs

`Apps/StoreNote/docker-compose.yml`, shaped like Lamplighter's listing:

| Service | Image | Notes |
|---|---|---|
| `store-note-backend` | `ghcr.io/nsl-sh/store-note:0.1.0` | `user: $PUID:$PGID`, `expose: 8080`, volume `/DATA/AppData/store-note/:/DATA`, on `pcs`, `cpu_shares`, memory limit 512M |
| `store-note-mcp` | `ghcr.io/worph/beaconify:1.0.3` | `BEACONIFY_UPSTREAM_URL=http://store-note-backend:8080/mcp/admin` |
| `store-note` | `ghcr.io/nsl-sh/appshield:5.1.1` | the only route; `ALLOWED_PATHS: "status,hooks"` (the probe and the HMAC-verified webhook); OIDC via `x-compose-app.oidc`, `PASSWORD` break-glass |

Install from the repository's own store (`store.json` + `Apps/`), as Touchstone and Lamplighter
are. Then, on the box:

1. Settings → GitHub token (§11 Q2 decides which account); Status shows its scopes.
2. Settings → Push webhook: copy the URL (the page's own public address + `/hooks/github`) and the
   secret into `Yundera/AppStore` → Settings → Webhooks (push events, JSON).
3. Leave `publish.armed` off for the first days: every bump is written and shown *ready*.
4. Add the Uptime Kuma monitor on `/status/health`: one monitor, red when the app is down or when it
   needs a person (503).
5. The user arms publishing.

### Release of Store Note itself

Two commits, because the second one deploys (§6.2):

1. Bump the version in `package.json`, `server/package.json`, `web/package.json`, `package-lock.json` and
   `VERSION` in `server/src/version.ts` (a test keeps `VERSION` and the three `package.json` equal). Commit
   `release: X.Y.Z, <what>`, tag `vX.Y.Z`, push both; `.github/workflows/docker-publish.yml` runs the
   gates and builds `ghcr.io/nsl-sh/store-note` for amd64 and arm64.
2. Once the image is built and the install is authorized, bump the image tag and `x-compose-app.version`
   in `Apps/StoreNote/docker-compose.yml`. Commit `listing: Store Note X.Y.Z`, push.

The gates: `npm run typecheck`, `npm test`, image build, `deploy/smoke.sh`; `test.yml` runs the same ones on
other branches and pull requests. Commit on `main`, no feature branches.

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

### 6.1 What verified each milestone (0.1.0)

A record of 2026-12-18, before the install: "not yet done" below means at that date.

- **M0**: typecheck and tests green; the image builds and `deploy/smoke.sh` answers
  `{"ok":true,"version":"0.1.0"}`.
- **M1**: replay of the last 300 `Yundera/AppStore` commits (from a local clone): all 300 detected,
  0 errors; changes new 226, component 43, bump 22, metadata 10; 248 releases would be written. The
  MetaWatch `meta-core` commits show as `component`. Version picking skips routers and gates
  (nginx, caddy, AppShield…), which first gave Rallly nginx's version and ~50 desktop apps
  AppShield's. About 20 commits a day come from the store's automated app additions.
- **M2**: source resolution over 253 images: lscr.io 116/116, docker.io 72/89, ghcr.io 39/41,
  ipcr-metastar 0/6 (labels point at gitea), gitlab 0/1, about 90 % overall; the 10 pins in
  `seed/sources.yaml` resolve. Gather on six varied releases gave correct facts within ~35 API calls.
- **M3**: tests cover ready, repair, needs-attention, free retries (agent and GitHub outages),
  `cannot`, no-finish, and tool scoping over HTTP. In the UI with the fake driver: three releases
  went through a free retry (agent unreachable) and then to ready; Release, Protocol and Usage pages
  render. **Not yet done:** the ~20-note run against the real claude-code (needs a reachable Beacon
  and a read token).
- **M4**: tests against an in-memory GitHub: disarmed sends nothing; arming holds what was ready;
  create with the marker; a foreign tag is `already-released`, our own lost answer is adopted;
  update with and without our marker; unpublish deletes release and tag and holds; a refused token
  alerts and retries free. Publish without a token fails cleanly in the UI. **Not yet done:** the end
  to end on `NSL-SH/store-note-sandbox` (the repository and its token do not exist yet).
- **M5**: tests: the chat loop (tool round, unknown tool, bad input), the MCP bearer, tool list,
  call, `read_only` and `enabled`, the probe (503 on an open alert or a release needing attention,
  counts only) and the agent alert opening and closing. Over real HTTP on the preview: `/mcp/admin`
  401 without the bearer, 14 tools listed, `list_commits` answered; the chat round-trip in the UI.
  **Not yet done:** `run_commit` through beaconify and a Beacon.
- **Listing**: `Apps/StoreNote/docker-compose.yml` passes `docker compose config`. The amd64 and
  arm64 images come from CI on the `v0.1.0` tag.
- **M6** (install on yunderalabs, webhook on `Yundera/AppStore`) is production and waits for the
  user's authorization.

### 6.2 Fixed in 0.1.1

Found on the first real publishing run (2026-12-28, 20 notes):

- **Two releases on one tag.** *Publish all* and the armed stage took the same release at the same
  moment, and GitHub accepted both creates (`navidrome-v0.66.0`). Writes to GitHub now go one at a
  time, and whoever comes second reads the state again. Any `422` now looks up the tag before deciding.
- **A wrong "Before" version.** Components were matched to the previous release by service name, so
  Seafile's `seafile` (a caddy router before, the app now) showed caddy's `2.9-alpine`. `matchBefore`
  follows the image: same service and image, then a renamed service, then a changed registry or owner.

**Releasing is deploying where Maison's `auto_update` is on** (yunderalabs): the version in
`Apps/StoreNote/docker-compose.yml` on `main` is installed there at 04:00. Bump the listing in its own
commit, once the install is authorized.

### 6.3 The weekly article (0.2.0)

Checked on 2026-12-28 with the built image against a local Ghost 6.79.0 and the 20 notes published that
day, from a config file without a `weekly` section: the key check, a trial draft, no post for a slot
already past when turned on, then one published post at the next slot with its tag page and RSS feed.

## 7. Tests that guard the invariants

The list below is the design; in 0.1.0 these live in `guards.test.ts` (invariants 1 and 11, by
source grep and with a fake GitHub), `publish.test.ts` (marker, 422, update, unpublish, arming),
`writer.test.ts` (session tools, check, failures), `intake.test.ts`, `detect.test.ts`,
`hooks.test.ts`, `ops.test.ts` (chat, admin MCP, probe), `sources.test.ts` and `version.test.ts`.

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
