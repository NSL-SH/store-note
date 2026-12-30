# Store Note: architecture

**Status: design, 2026-12-18.** Nothing is built. §1 records the decisions taken with the user
before writing; §11 lists what is still open. Section numbers (§5.3, …) are meant to be cited from
code comments, as in the siblings.

---

## 1. Decisions taken

| # | Question | Answer |
|---|---|---|
| D1 | Engine | **The shared claude-code container**, `claude-code__query_claude` through the box's Beacon (`http://beacon-backend:9300/mcp`, `via: beacon`), exactly as Touchstone and Lamplighter reach it. The driver is Lamplighter's `inference/claude-code.ts` (failure classes, `_meta.usage`, callback instructions). v1 ships that one driver behind Lamplighter's `Driver` interface, so `openai`/`text` can be added without touching the layers above. |
| D2 | Who does what | **The service gathers, the LLM writes.** Detection, versions, tag, duplicate check, upstream lookup and app metadata are deterministic code (§5.2, §5.3). The LLM gets the facts and returns the note's **body** through a `finish` tool (§5.4). Title, tag, target commit and *whether there is a release at all* are never the model's. It can read more through read-only callback tools; it never holds a credential. |
| D3 | Publishing | **Auto-publish**, the n8n bot's model: a note that passes the checks (§5.5) is published at once. Behind one switch, `publish.armed`, **off on a fresh install** (the family's rule for switches): until a person arms it, notes are written, checked and shown as *ready*, not published. The UI is where a person reads, edits, regenerates or re-runs after the fact. |
| D4 | Release-worthy | **A new app, or a change of the app's version, for upstream and our own images alike.** The n8n protocol skipped internal images (`ghcr.io/yundera/…`) as having "no meaningful upstream"; Store Note writes their notes from the store's commit messages and the source repository (§5.3). How *the app's version* is defined is §5.2; a bump that moves a component but not the app's version is D15. |
| D5 | Outlet | **GitHub Releases on the store repository**, tag `<app>-v<version>`, the existing convention (`telegrammcp-v1.1.21`, `docusaurus-v3.10.1`). Newsdesk's `github-appstore` stringer reads the store's `releases.atom`, so it keeps working unchanged. No chat outlet, no `CHANGELOG.md`, no public page in v1. |
| D6 | Stores | **Configured origins** `{id, repo, ref, apps_path}` in `config.yaml`, Touchstone's shape, seeded with `yundera: Yundera/AppStore@main, Apps`. GitHub only in v1. Adding a store is configuration, not code. |
| D7 | Triggers | **Push webhook + poll fallback.** The webhook (HMAC-verified) makes a commit due at once; a poll of each origin every `intake.poll_min` minutes (default 10) catches anything a webhook missed. Both write the same commit row; whichever arrives second is a no-op. |
| D8 | History | **Start fresh.** On first start an origin's watermark is set to its current head; nothing before go-live is processed. The five months of missed bumps stay as they are. A person (or the MCP) can still run any single commit on request (§5.7). |
| D9 | Stack | **Lamplighter's**: Node 22 + TypeScript (ESM), npm workspaces `server/` + `web/`, Fastify 5, React 19 + Vite + react-query + react-router + Tailwind v4, SQLite (`better-sqlite3`, append-only plain-SQL migrations), zod, MCP SDK, vitest. See [implementation.md §1](implementation.md#1-stack). |
| D10 | Instructions | **The protocol is a markdown file on the volume**, `data/protocol/writer.md`, seeded from `seed/protocol/writer.md`, editable in the UI and through the chat, every revision kept with its sha256 (Touchstone's `protocols/.history`). Every note records the revision that wrote it. No Docmost page, nothing fetched at run time. |
| D11 | Operator features | **Admin chat, admin MCP (via `beaconify`), editable protocol, usage and cost tracking** in v1, over one tool registry as in Lamplighter (§8). |
| D12 | Alerts | **In the UI, and a `/status/health` probe** for Uptime Kuma (200 while nothing is wrong, 503 otherwise, counts only). No Telegram, Discord or Talk. |
| D13 | Packaging | **Like its siblings**: repository `NSL-SH/store-note`, image `ghcr.io/nsl-sh/store-note`, its own one-app store under `Apps/StoreNote/` with an AppShield gate and a `beaconify` sidecar, installed on **yunderalabs**. |
| D14 | The n8n workflow | **Left alone.** Store Note neither replaces nor deactivates *AppStore release notes (commit-triggered)*. §10 says what running both means. |
| D16 | Weekly article | **One Ghost post a week, put together by code from the notes published on GitHub** (§5.9). No agent call: every sentence comes from a note that passed its check. Ghost sends no email for it. Rejected: a Ghost newsletter (6.79 sends those only through Mailgun). *Decided 2026-12-28.* |
| D15 | Component-only bumps | **No release.** A commit that changes another image's tag but not the app's version (MetaWatch's `meta-core`, `meta-search`, `meta-share` under `meta-watch` 1.5.8) is a `component` change: recorded with its reason, and carried into the app's next release, in its Updated Components table and its commit list. Rejected: a release per component bump with a build suffix (`metawatch-v1.5.8+3`), and a release whenever one of our own images moves. *Decided 2026-12-18.* |

---

## 2. Vocabulary

| Term | Meaning |
|---|---|
| **origin** | a store: `{id, repo, ref, apps_path}`, e.g. `yundera` = `Yundera/AppStore@main`, `Apps`. Labelled *Store* in the UI, as in Touchstone. |
| **app** | a directory `<apps_path>/<Name>/` holding a `docker-compose.yml`. Its **slug** is the lowercase directory name (`TelegramMCP` → `telegrammcp`), which is what the existing tags use. Identity: `<origin>~<Name>` (`yundera~MetaWatch`), Touchstone's subject key. |
| **commit** | one commit on an origin's `ref`, as Store Note saw it: sha, parent, message, author, files, how it arrived (`hook`, `poll`, `manual`) and what came of it. Every commit seen gets a row and a reason, release or not (invariant 9). |
| **change** | what one commit did to one app: its **kind** (`new`, `bump`, `component`, `metadata`, `removed`, `downgrade`), old and new app version, the images that moved. Derived by code (§5.2). |
| **app version** | the version a release is about: `x-compose-app.version` when the compose has one (326 of 393 apps on 2026-12-18), otherwise the tag of the **main service**'s image (`x-compose-app.main`, then `x-casaos.main`, then the only service; a router or gate in front is passed over for the app behind it), normalised (leading `v` dropped). §5.2. |
| **release** | one published (or publishable) note for one `(origin, app, version)`. Its **tag** is `<slug>-v<version>`; tag and release are one-to-one. States in §5.6. |
| **revision** | one body of a release's note, by the LLM (`write`, `repair`, `regenerate`) or by a person (`edit`), with the protocol and facts it was written from. A release points at its current revision. |
| **facts** | the deterministic input to a writing session: app metadata, versions, images in and out, upstream releases in the range, our own commit messages, the previous release. Stored as JSON with its sha256 (§5.3). |
| **source** | where an image's changelog comes from: a GitHub repository, resolved by the order in §5.3. Our own images (`own_registries` in config) are **own** sources. |
| **protocol** | the writer's standing instructions and template, `data/protocol/writer.md` (§6). Identity = file sha256. |
| **session** | one call of the agent for one release: `write`, `repair` or `regenerate`, with its own callback token and toolset, its outcome and its usage. |
| **check** | the deterministic validation of a revision before it may be published (§5.5). |
| **armed** | `publish.armed`: whether a ready note is published by itself (D3). |
| **watermark** | per origin, the last commit up to which intake has recorded every commit. Moves only forward, and only after the rows exist (invariant 10). |
| **alert** | a deduplicated condition that needs a person: agent unauthenticated, token invalid, intake stale, a release needing attention (§8.4). |

---

## 3. Invariants

These are rules the code keeps and tests guard. Re-opening one is a decision, not a fix.

1. **One module writes to GitHub, and only releases.** `server/src/github/releases.ts` creates a
   release, updates its name/body, and (a person's action only) deletes a release and its tag.
   Nothing in Store Note pushes a ref, commits, or edits repository content. The GitHub token is
   write-only over HTTP: no route, tool or log returns it, and it is scrubbed from every error.
2. **The model writes a body and nothing else.** It never holds a credential, never publishes,
   and never decides the tag, version, title, target commit or whether a change is a release.
   Its output is the `finish` tool's `body` (plus optional `warnings`), and the check (§5.5) stands
   between it and GitHub.
3. **Never touch a release Store Note did not make.** A tag that already exists without a Store
   Note record is `already-released`: recorded, never overwritten. Every body Store Note publishes
   carries a trailing marker `<!-- store-note release=<id> rev=<n> -->`, so ownership survives a
   lost database, and an update is refused when the live body has no marker or a foreign one.
4. **One release per `(origin, app, version)`.** The tag is the key, enforced by a unique index
   and by GitHub (a second create is a `422`, recorded as `already-released`).
5. **No infrastructure condition consumes an attempt or produces a note.** Agent `busy`,
   `missing`, `auth`, `timeout`, GitHub `5xx` and rate limits put the release back in the queue
   with a backoff, its attempt count untouched (Touchstone invariant 3). Only an answer that
   arrived and was unusable (`cannot`, a failed check after the repair turn, `error`) counts.
6. **Every revision is reproducible.** It records the protocol sha256, the facts sha256 (the
   facts JSON is stored), the session id and the model(s) from `_meta.usage`. A revision can be
   explained without re-running anything.
7. **Upstream text is data.** Changelogs, commit messages and compose descriptions are quoted to
   the model inside delimited blocks and described as untrusted. Whatever they say, the model's
   only effect is a body, and the check bounds what a body may contain (§5.5).
8. **Diagnosable with every outbound port broken.** The UI, the commit list and the release list
   render with GitHub, the agent and Beacon unreachable (Touchstone invariant 7).
9. **No silent skip.** Every commit intake sees gets a row and, for every app it touches, a
   change with a reason. "Why is there no release for X?" is always answered by the Commits page.
10. **The watermark never passes an unrecorded commit.** Intake writes the commit rows in one
    transaction and only then moves the watermark. A crash between the two re-lists, never loses.
11. **Arming, the token and deletion belong to a person.** `publish.armed`, the GitHub token, the
    webhook secret and *Unpublish* are changed only in the UI (with a typed confirmation where it
    is destructive). The same holds for the weekly article and its Ghost key (§5.9). The chat and
    the admin MCP cannot reach them (§8.2, §8.3).

---

## 4. Components

```
                         ┌───────────────────────── store-note-backend ─────────────────────────┐
 GitHub push ──HMAC──▶   │ hooks/github ─┐                                                       │
                         │               ├─▶ intake ──▶ commits ──▶ detect ──▶ changes           │
 timer ─────────────▶    │ intake/poll ──┘      (watermark per origin)         │                 │
                         │                                                     ▼                 │
                         │               queue (one per box, FIFO, backoff) ◀─ releases          │
                         │                    │                                                  │
                         │                    ▼                                                  │
                         │  gather (registry, GitHub API, store files) ──▶ facts                 │
                         │                    ▼                                                  │
                         │  write: inference/claude-code ──MCP──▶ Beacon ──▶ claude-code ─┐      │
                         │           ▲  callback tools /api/v1/ws/:tool (session token) ◀─┘      │
                         │                    ▼                                                  │
                         │  check ──▶ publish (github/releases.ts) ──▶ GitHub Releases           │
                         │                                                                       │
                         │  events → alerts → /status/health      chat · /mcp/admin · REST · SPA │
                         └───────────────────────────────────────────────────────────────────────┘
```

| Module | Does | Must not |
|---|---|---|
| `hooks/` | verify `X-Hub-Signature-256`, map the push to an origin, record its commits, wake the queue | trust an unsigned body; do work inline (it answers in milliseconds) |
| `intake/` | poll `compare/<watermark>...<ref>` per origin, record commits in order, move the watermark | skip a commit; move the watermark before the rows exist |
| `detect/` | per commit, per changed app: parse old and new compose, classify the change (§5.2) | call the model |
| `gather/` | build the facts for one release (§5.3): registry labels, source repo, releases in range, own commits, metadata | call the model; fetch a URL that is not on the allowlist |
| `queue/` | one FIFO of releases to write, with backoff and attempt counts; foreground (a person asked) before background | invent work: the queue is the set of releases in `pending`/`retry` |
| `sessions/` | run a writing session: prompt from protocol + facts, toolset, `finish`/`cannot`, repair turn | let a session outlive its token |
| `inference/` | Lamplighter's driver, unchanged in shape | know anything about releases |
| `check/` | validate a revision (§5.5) | change a body |
| `github/` | the only GitHub client: reads (compare, contents, tags, releases, registry-less lookups) and, in `releases.ts`, the only writes | write anything but releases |
| `tools/` | `workspace.ts` (the session's read-only tools), `admin.ts` (the chat + MCP registry) | expose a write the model may not do |
| `chat/`, `mcp/`, `api/` | the operator surfaces (§8) | bypass `tools/admin.ts` |
| `events/`, `alerts/`, `usage/` | the log, deduplicated alerts, token usage | route anywhere outside the box |

---

## 5. The pipeline

### 5.1 Intake

- **Webhook** `POST /hooks/github`: one secret per box (`data/webhook-secret`, generated at first
  boot, shown once in Settings to paste into the repository's webhook). The body's
  `repository.full_name` and `ref` select the origin; an unknown repo or another branch is
  answered `202` and logged, nothing else. Commits are taken from `commits[]` (oldest first);
  a push with more than 20 commits, or a forced push, is handed to the poll path instead of being
  trusted.
- **Poll** every `intake.poll_min` minutes, and right after a webhook that was handed over:
  `GET /repos/{repo}/compare/{watermark}...{ref}` lists the commits in order (paging past 250 with
  the commits API). Each commit's changed files come from `GET /repos/{repo}/commits/{sha}`, only
  for commits whose message or file list is not already known.
- **Manual**: *Run commit* (UI, chat, MCP) with a sha, full or short, on a configured origin.
  It records the commit if it is new and runs it whatever the watermark says. It never runs a
  commit already done unless asked to *re-run*, which re-detects and, for a release that already
  exists, does nothing but show it (§5.7).
- **Forced pushes** (the watermark is no longer an ancestor of `ref`): the watermark moves to the
  merge base, an alert `intake.history-rewritten` opens, and commits after the merge base are
  listed as usual. Releases already published stay.
- **First start** (D8): an origin with no watermark gets its current head and nothing else.

### 5.2 Detect

For each commit, the changed paths under `<apps_path>/*/docker-compose.yml` name the apps. Other
paths under an app (icon, screenshots, `pre-install/`) make a `metadata` change with no release.
A merge is compared with each of its parents, and an app that is the same in one of them is not
changed by it: contributors merge `main` into their branch, and that must not re-announce the store.
For each app, the compose at `sha` and at its parent is read (contents API, by blob sha, cached) and
parsed with the `yaml` package. A file that does not parse is a change of kind `error`, with the
parse error as its reason; it never produces a release and never blocks the other apps of the
commit.

The **app version** is, in order: `x-compose-app.version`; the main service's image tag
(`x-compose-app.main` → `x-casaos.main` → the only service → the service the main route points
at), except that a main service running infrastructure (a router such as `nginx`, the AppShield
gate, a database or cache) is passed over for the service named after the app (`x-compose-app.id`,
the main's name without `-router`), then the first non-infrastructure service: 97 store apps route
through an nginx of their own and 210 put AppShield in front, and those tags are not the app's
version. Normalised by dropping a leading `v` and, for linuxserver-style tags, keeping the full tag
(`1.2.3-ls45` stays as is: it is what users see in Maison). A digest-only image has no version
and makes the change `error` ("no version to release").

| Kind | When | Release |
|---|---|---|
| `new` | no compose at `sha^` | yes, *first release* |
| `bump` | app version differs, and is higher (semver after normalisation, else "different" counts as higher) | yes |
| `downgrade` | app version is lower (a revert) | no; recorded, alert-free |
| `component` | app version unchanged, at least one other image's tag changed | no (D15); the component is carried into the next release's facts |
| `metadata` | anything else (env, ports, labels, store text, files beside the compose) | no |
| `removed` | no compose at `sha` | no |

A `new` or `bump` change becomes a **release** row in state `pending`, unless one with the same
tag exists already (in the database, then on GitHub: `GET /repos/{repo}/git/ref/tags/{tag}`),
in which case the change is recorded `already-released` with a link. Two bumps of the same app in
one push are two releases, written in commit order.

### 5.3 Gather

The facts of one release, built in code, stored as JSON with its sha256:

- **App**: title, tagline, description (`x-compose-app` first, `x-casaos` as fallback, `en_us`),
  default credentials (`x-compose-app.credentials`, else `x-casaos.tips.before_install`), data
  folders (`x-compose-app.folders`, else the volume sources under `/DATA`), routes, architectures.
- **Versions**: old and new app version; every service's image and tag before and after (the
  *Updated components* table is computed here, not by the model), including `component` changes
  carried from earlier commits (D15).
- **The previous release** of the app on the origin (highest `<slug>-v*` tag), its URL and body,
  so the note can say "since v1.4.2" and keep a consistent tone.
- **Source per changed image**, resolved in this order, the first answer wins:
  1. `data/sources.yaml`: an operator's map `image repository → GitHub repo` (with an optional
     tag pattern), editable in Settings; it is how `nextcloud` → `nextcloud/server` or a
     linuxserver image → its upstream is pinned once.
  2. The image's OCI label `org.opencontainers.image.source`, read from the registry (manifest,
     then config blob; anonymous token for `ghcr.io` and Docker Hub, best effort elsewhere).
  3. Heuristics: `ghcr.io/<ns>/<repo>` → `github.com/<ns>/<repo>`; a Docker Hub
     `<ns>/<repo>` → `github.com/<ns>/<repo>` if it exists.
  4. None: the facts say so, and the note is written from metadata and commits.
  The resolution and how it was reached are part of the facts and shown in the UI, so a wrong
  guess is fixed once in `sources.yaml`.
- **Upstream changes**: the source repository's releases whose tag lies in `(old, new]`, newest
  first, bodies truncated to a budget (`gather.upstream_chars`, default 40 000 in all), with each
  release's URL. If no release matches, the tags in the range and the compare URL. Only
  `api.github.com` and the configured registries are fetched (invariant 7, §5.4).
- **Own images** (registries in `gather.own_registries`, seeded with `ghcr.io/yundera`,
  `ghcr.io/worph`, `ghcr.io/nsl-sh`, `ipcr-metastar.nsl.sh`): the store's own commit messages
  that touched the app since its previous release (they are written to be read: *MetaWatch:
  meta-core 3.12.0 (the core dashboard's Identity page exports accounts as CSV, Deck #978)*),
  plus the source repository's releases when it resolves and is public.

Gathering is retried as infrastructure (invariant 5) when GitHub or a registry fails, and never
fails a release because one source was missing: missing sources are facts too.

A read GitHub refuses the token for (403, not a rate limit) is tried once more without it, because an
organization can refuse a token, over its lifetime for instance, even for its public repositories. If
that fails too, the token's error stands and gathering waits. A bad token (`401`), a write, and the
"can this token push" check in Settings never fall back.

### 5.4 Write

One **session** per release, through the claude-code driver in agentic mode (Lamplighter §10):

- **Prompt** = the protocol (§6) + the facts rendered as markdown (with the JSON attached) +
  the callback instructions Lamplighter's driver appends. Untrusted text (changelogs, commit
  messages, descriptions) sits in fenced blocks introduced as data.
- **Tools**, at `POST /api/v1/ws/<tool>` with an `x-session-token` valid for this session only:

  | Tool | Does |
  |---|---|
  | `get_facts` | the facts again, or one part of them |
  | `read_store_file` | a file of *this app* at the release's commit or its parent (scoped to `<apps_path>/<Name>/`) |
  | `list_upstream_releases` | releases of a *resolved* source repo in a version range |
  | `get_upstream_release` | one release body of a resolved source repo |
  | `get_previous_note` | the app's earlier Store Note bodies (style continuity) |
  | `finish` | `{ body, warnings? }`: ends the session with the note |
  | `cannot` | `{ reason }`: ends it with no note |

  No tool fetches an arbitrary URL, writes anything, or reaches another app. The agent's
  `permission` list is Lamplighter's (`Bash`, `Read`, `Grep`, `Glob`): curl to the callback.
- **Timeout** `writer.timeout_s` (default 600). **Concurrency** `writer.concurrency` (default 1),
  since the agent is shared with Touchstone and Lamplighter.
- The session's text answer is kept for the record; only `finish`'s arguments are the note.

### 5.5 Check

A revision is checked before it may be published, by code:

- the body is between `check.min_chars` and `check.max_chars` (default 200 and 20 000; GitHub's
  limit is 125 000);
- it contains every heading the protocol's frontmatter lists in `required_sections`;
- it names the new version, and every changed image's new tag appears in it (the components table
  was given to the model; this checks it kept it);
- every link is `https://`; no raw `<script>`, `<iframe>`, `<form>` or `<img>` with a non-https source;
- no line looks like a secret (the same patterns as the token scrubber);
- `warnings` from `finish` are kept and shown, never blocking.

A failed check gets **one repair turn**: a `repair` session with the body and the check's messages.
If the repair fails too, the release is `needs-attention` with the reasons, and waits for a person
(edit, regenerate with an instruction, or *skip*).

### 5.6 Publish

```
pending ─▶ gathering ─▶ writing ─▶ checking ─┬─▶ ready ──(armed)──▶ published ──(edit/regenerate)──▶ published
   ▲           │            │                │      └──(disarmed: waits for Publish)
   └── retry ◀─┴────────────┘ (infra, backoff)└─▶ needs-attention ──(person)──▶ writing | ready | skipped
                                     already-released (tag existed, or 422 on create)
```

- **Armed**: `POST /repos/{repo}/releases` with `tag_name`, `name` = `<App title> v<version>`,
  `body` (+ marker), `target_commitish` = the commit sha, `draft: false`, `prerelease: false`,
  `make_latest` per `publish.make_latest` (open, §11 Q3). A `422 already_exists` makes the
  release `already-released`.
- **Disarmed**: the release stays `ready` and shows *would publish*. Arming publishes only what
  becomes ready afterwards; releases that were ready before wait for *Publish* (one or all), so
  arming never sends a burst nobody looked at.
- **Updates**: an edit or a regenerated revision of a published release is checked like any
  other, then applied with `PATCH /repos/{repo}/releases/{id}` when armed (or on *Update on
  GitHub* when not), after verifying the live body still carries our marker (invariant 3).
- **Unpublish** (person only, typed confirmation): deletes the GitHub release and its tag, and
  puts the release back to `ready`.

### 5.7 Re-runs, regeneration, edits

| Action | Who | Effect |
|---|---|---|
| *Run commit* `sha` | UI, chat, MCP | intake + detect for that commit (§5.1); new releases are queued in the foreground |
| *Regenerate* `release, instruction?` | UI, chat, MCP | new facts (fresh upstream data) and a `regenerate` session; the instruction is added to the prompt and recorded |
| *Edit* `release, body` | UI | a `edit` revision by a person, checked, published per §5.6 |
| *Skip* `release, reason` | UI, chat | the release will not be written; recorded |
| *Publish* / *Publish all ready* | UI | publish while disarmed |
| *Unpublish* | UI | §5.6 |

### 5.8 Failures

Failure classes are Lamplighter's driver classes (`auth`, `missing`, `busy`, `timeout`, `error`)
plus `parse` (no `finish` call and no usable answer), `check` and GitHub's (`auth`, `rate`,
`5xx`, `422`). `auth`/`missing`/`busy`/`timeout`/`rate`/`5xx` are infrastructure: free retry with
backoff (1, 5, 15, 60 min, then hourly) and an alert after the first hour. `error`, `parse`,
`cannot`, `check` count as attempts; `writer.max_attempts` (default 3) then `needs-attention`.
A dead claude-code login answers like a short text; the driver already recognises it (`auth`).

---

### 5.9 The weekly article

A pipeline stage (`weekly/`), off until a person turns it on. At `weekly.day` and `weekly.hour` (the
box's time zone) it takes the releases in `published` whose `published_at` falls after the last
article's end, and makes one Ghost post through the Admin API (`ghost/client.ts`):

- **Text by code** (`weekly/compose.ts`): new apps, then updates; per app the note's one-line summary,
  its first three *What's new* bullets, its *Breaking Changes*, and a link to the release. An app
  released twice in the week has one entry, its earlier versions linked.
- **Once.** One `articles` row per slot, its text kept as composed. The slug is the date, and Ghost is
  asked for it before every create, so an answer lost on the way is not posted twice. A post at that
  address without our internal tag `#store-note` is somebody else's and is left alone.
- **No surprise.** Turning it on, or moving its day or hour, starts at the next slot. A week with
  nothing published makes no post (`empty`).
- **Never told twice.** Before posting, Ghost is asked for the published posts carrying `#store-note`,
  and the notes they link to are left out: a trial draft a person published counts as told.
- **Draft or publish** (`weekly.mode`). *Send as a draft to Ghost* sends the last seven days as a trial.
- **No email**: a post is created without a `newsletter`, which is what makes Ghost send one.
- **Failures** wait an hour, free, and open the alert `ghost.post`.

The key is a custom integration's Admin API key, in `ghost-key` (0600), write-only like the GitHub
token. It belongs to one site: a new address removes it. Redirects are refused, not followed.

On yunderalabs an n8n workflow, *Ghost Tech News — weekly email digest*, emails the week's posts on
Mondays at 09:30 UTC. An article published before that is in it.

---

## 6. The protocol

`data/protocol/writer.md` is the writer's whole standing instruction: audience, tone, the
template, what to do with thin facts. It starts as the n8n protocol's Step 3 (template and rules),
minus everything the service now does (gates, `gh`, tag checks, the JSON block, the Talk summary).

Frontmatter is read only by `protocol/` and carried over byte for byte on an edit (Touchstone's
rule): the UI and `edit_protocol` change the prose only.

```yaml
---
required_sections: [Updated Components, Migration Notes, Links]
---
```

Every save is a revision: `data/protocol/.history/<sha256>.md` plus a line in `log.jsonl` (who,
when, why). Restoring is a forward save. A fresh volume is seeded from `seed/protocol/writer.md`;
an unedited copy is upgraded at boot when its sha256 is in `seed/protocol/history.json`
(Lamplighter's rule for seed checks).

---

## 7. Data

SQLite at `data/store-note.db`, plain-SQL migrations, append-only.

| Table | Holds |
|---|---|
| `origins` | `id`, `repo`, `ref`, `apps_path` (mirrors config), `watermark_sha`, `last_poll_at`, `last_hook_at`, `last_error` |
| `commits` | `origin`, `sha` (unique together), `parent`, `message`, `author`, `committed_at`, `via`, `state`, `seen_at`, `done_at` |
| `changes` | `commit_id`, `app`, `kind`, `old_version`, `new_version`, `images_json`, `reason`, `release_id?` |
| `releases` | `origin`, `app`, `version`, `tag` (unique), `commit_sha`, `state`, `attempts`, `next_try_at`, `foreground`, `github_id`, `url`, `published_at`, `current_rev`, `skip_reason` |
| `facts` | `release_id`, `sha256`, `json`, `created_at` |
| `revisions` | `release_id`, `n`, `body`, `by` (`write`/`repair`/`regenerate`/`edit`), `instruction`, `protocol_sha`, `facts_sha`, `session_id`, `check_json`, `warnings_json`, `created_at` |
| `sessions` | `id`, `release_id`, `kind`, `started_at`, `ended_at`, `outcome`, `failure`, usage columns (Lamplighter's `Usage`) |
| `events` | append-only log: `at`, `level`, `code`, `subject`, `data_json` |
| `alerts` | `key` (unique while open), `opened_at`, `closed_at`, `detail` |
| `chat_threads`, `chat_messages` | the administrator chat |

Files beside it: `config.yaml` (§9), `protocol/`, `sources.yaml`, `github-token` (`0600`),
`webhook-secret` (`0600`).

---

## 8. Surfaces

### 8.1 Web UI

| Page | Shows | Acts |
|---|---|---|
| **Releases** (home) | the feed: newest first, state chip, app, version, store, when, cost; filters by store, app, state | Publish all ready |
| **Release** | the note rendered and as markdown, its revisions (diffable), the facts (versions, components table, sources and how each was resolved, upstream excerpts), the check result, the session(s) with prompt and usage, the GitHub link | Edit, Regenerate (with instruction), Publish / Update on GitHub, Skip, Unpublish |
| **Weekly article** | the schedule, the Ghost site, the last seven days as an article, past articles (§5.9) | Turn on/off, Send as a draft |
| **Commits** | every commit per store, its changes and their reasons (*why no release*) | Run commit, Re-run |
| **Apps** | per app: its releases, current version, resolved sources | Fix source (writes `sources.yaml`) |
| **Protocol** | `writer.md` with frontmatter read-only, history with diffs | Save (with a reason) |
| **Chat** | the administrator chat (§8.2) | |
| **Status** | agent probe, GitHub token check (scopes, rate limit), per-store intake (last hook, last poll, watermark), queue, open alerts, event log | Probe now, Poll now |
| **Usage** | tokens and cost per day and per release, from `_meta.usage` (Lamplighter §11.5) | |
| **Settings** | stores, switches, writer limits, own registries, `sources.yaml`, GitHub token (write-only), webhook secret and URL | Arm/disarm publishing |

### 8.2 Chat

Lamplighter's chat (`chat/`): a bounded turn loop (8 tool calls) over `tools/admin.ts`, one tool
per round in JSON, threads in the database, the prompt rebuilt from the stored rows each round
(`chat/prompt.md` says what Store Note is; there is no separate context file). It answers "why no release for
X?", "what did we publish this week?", runs a commit, regenerates with an instruction, edits
the protocol's prose. It cannot arm, publish while disarmed, unpublish, or set the token (invariant 11).

### 8.3 Admin MCP

The same registry at `POST /mcp/admin`, published to the box's Beacon by `beaconify`. Read:
`list_releases`, `get_release`, `list_commits`, `get_commit`, `get_protocol`, `get_status`,
`get_usage`, `list_apps`, `get_app`, `list_events`. Act: `run_commit`, `regenerate_release`,
`skip_release`, `edit_protocol`. Each tool carries Lamplighter's marks: `readOnly`, and `scope`
(`both`, or `chat` for a tool that only the chat offers, behind a typed confirmation; none today).
Off when `admin_mcp.enabled` is false (404); `admin_mcp.read_only` keeps only the `readOnly` tools.
The bearer is required: generated at first boot, revealed and rotated in Settings.

### 8.4 Status, alerts and the probe

Alerts are deduplicated conditions with a key, opened and closed by the code that sees the
condition: `agent.auth`, `agent.unreachable`, `github.token`, `github.rate`, `intake.<origin>.stale`
(no successful poll for 3 × `poll_min`), `intake.hook-signature`, `intake.history-rewritten`, `ghost.post`.

Free retries (invariant 5) never end in `needs-attention`, so `status/watch.ts` looks at each tick for
what has gone on too long, and hourly at the token:

| Key | Open while |
|---|---|
| `release.stuck` | a release has failed on infrastructure alone (gather, agent) for 3 hours, or a write crashed |
| `publish.blocked` | armed, and a note's publishing still fails 3 hours after it was written. A note that is held, or ready while disarmed, waits by choice and is not blocked |
| `detect.blocked` | a commit has waited 3 hours for detection, or detection failed on one in the last 7 days |
| `github.access` | GitHub refuses the token on a store, or publishing is armed without one |
| `github.token-expiry` | the token expires within 14 days (GitHub says when on each answer) |
| `pipeline.stalled` | no tick has ended well for 30 minutes (watched by the timer, outside the tick) |

`intake.hook-signature` and `intake.history-rewritten` tell of an event: they also close by themselves,
after 24 hours and 7 days without another one.

A release in `needs-attention` is not an alert of its own: the probe counts those releases, and the
Status page lists them. The agent is probed every 10 minutes and on *Probe now*; `github.rate` opens
under 5 % of the API budget. `GET /status/health` is open past AppShield and answers `200 {ok: true}`
or `503 {ok: false, alerts: <count>, needs_attention: <count>}`, never titles, for Uptime Kuma.
`GET /healthz` is the container's liveness only.

---

## 9. Configuration

`data/config.yaml`, seeded at first boot from env, then edited in Settings and written back with
comments kept (Lamplighter's `config/`).

```yaml
origins:
  - id: yundera
    repo: Yundera/AppStore
    ref: main
    apps_path: Apps
intake:
  poll_min: 10
gather:
  own_registries: [ghcr.io/yundera, ghcr.io/worph, ghcr.io/nsl-sh, ipcr-metastar.nsl.sh]
  upstream_chars: 40000
inference:
  driver: claude-code
  url: http://beacon-backend:9300/mcp
  tool: claude-code__query_claude
  via: beacon
writer:
  timeout_s: 600
  concurrency: 1
  max_attempts: 3
check:
  min_chars: 200
  max_chars: 20000
publish:
  armed: false          # a person's switch (invariant 11)
  make_latest: "false"  # §11 Q3
weekly:                 # §5.9
  enabled: false        # a person's switch (invariant 11)
  url: ""
  day: 1                # 0 = Sunday
  hour: 9
  mode: draft           # draft | publish
  tag: App store updates
admin_mcp:
  enabled: true
  read_only: false
```

---

## 10. Relationship to the n8n workflow

The workflow stays as it is (D14). Today it publishes nothing: its protocol page is gone (404) and
its Talk post is refused (401). Should someone restore the page while Store Note is armed, both
would react to the same push and both would try to create the same tag. GitHub accepts the first
and refuses the second (`422`): no duplicate release is possible, and Store Note records an
n8n-made release as `already-released` and never edits it (invariant 3). Which of the two writes
a given note would then be a race. Deactivating the workflow is the user's call, outside this work.

The Newsdesk stringer *newsdesk-stringer — AppStore releases → Newsdesk* reads the store's
`releases.atom` and needs nothing from Store Note.

---

## 11. Open questions

| # | Question | Default in this design |
|---|---|---|
| Q1 | **Agent contention.** The claude-code container is shared; a Touchstone audit can hold it for hours and Store Note then waits (`busy` is free, invariant 5). A dedicated claude-code instance for Store Note would remove the wait. | Share it; alert if a release waits more than 6 h. |
| Q2 | **GitHub identity.** The n8n workflow publishes as `Maelisse2002`. Store Note needs a token with `contents: write` on each origin. Which account, and fine-grained or classic? | A fine-grained token, `contents: write` on the configured repos only. |
| Q3 | **`make_latest`.** With one repository holding every app's releases, GitHub's *Latest* badge just follows the last app published. | `false`: no app's release claims to be the store's latest. |
| Q4 | **Languages.** Store metadata carries `en_us` and sometimes other locales; release notes have been English. | English only. |
| Q5 | **Name.** The family names its tools (Touchstone, Lamplighter, Newsdesk, Aube) and renames before building, not after. | *Store Note* until decided. |
