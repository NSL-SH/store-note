# Store Note

**Release notes for an app store, written by an LLM, published by a deterministic service.**
When a commit on a store's `main` changes an app's version, Store Note works out what changed,
collects the facts (old and new versions, every image that moved, the upstream changelogs in
between, the app's credentials and data paths), has the LLM write the note, checks it, and
publishes it as a GitHub release on the store. A web UI shows every commit it saw, why it did or
did not release, every note it wrote, and lets a person edit, regenerate or re-run any of them.

> Status: **installed on yunderalabs since 2026-12-18, publishing since 2026-12-28.** This README is what and why;
> [`docs/architecture.md`](docs/architecture.md) is the model (decisions, vocabulary, invariants,
> pipeline); [`docs/implementation.md`](docs/implementation.md) is how it is built, laid out, run
> and shipped, and what verified each milestone.

---

## Why

Release notes for `Yundera/AppStore` are produced today by an n8n workflow, *AppStore release notes
(commit-triggered)* on yunderalabs (`XJsURBnt7aIUhQVn`). It works in principle and fails in
practice:

- **It has published nothing since 2026-07-17.** The last release on the store is
  `docusaurus-v3.10.1`. Every run since then ends in an error.
- **Its instructions live on a Docmost page the agent fetches at run time** (`inx2aRoofc`). That
  page returns 404, so the agent refuses to work ("Release BLOCKED … couldn't load the release
  protocol"). The only other copy is a June mirror on disk.
- **Its notification leg is dead too**: the Nextcloud Talk post goes through the team Beacon with
  a URL hash that now gets `401 Unauthorized`, which is what marks every execution failed.
- **The agent does all the work**: it runs `gh`, diffs compose files, checks tags, guesses the
  upstream repository and hunts its changelog, then hands back a fenced JSON block that a code
  node parses. Each of those steps is a way to fail, and each failure looks like the others.
- **There is no place to look.** Knowing why a release did not appear means opening n8n
  executions and reading SSE payloads. Re-running a commit means a form buried in the editor.
  Fixing a bad note means editing it on GitHub by hand.

Store Note keeps what was right about the bot (the release-worthy rule, the template, the tag
naming, *the agent writes and a deterministic step publishes*) and moves everything else into a
service built like its siblings.

## What it does

```
  TRIGGERS                         STORE NOTE                                  OUTLET
┌────────────────┐   ┌───────────────────────────────────────────────┐   ┌──────────────────┐
│ GitHub push    │   │ intake      commits per origin, one row each  │   │ GitHub Releases  │
│ webhook (HMAC) │──▶│ detect      compose diff → which apps changed │──▶│ on the store     │
│ poll (fallback)│   │             and is it a release               │   │ <app>-v<version> │
└────────────────┘   │ gather      versions, images, upstream notes, │   └──────────────────┘
                     │             app metadata (no LLM)             │
                     │ write       LLM session → title + body        │   Newsdesk's stringer
                     │ check       template, size, tag, links        │   already reads the
                     │ publish     GitHub API, own token             │   store's releases.atom
                     │ Web UI · admin chat · admin MCP · /status     │
                     └──────────────▲──────────────────┬─────────────┘
                     read-only tools│(session token)   │ claude-code__query_claude
                                    │                  ▼ via the box's Beacon
                     ┌──────────────┴─────────────────────────────────┐
                     │ the shared claude-code container (yunderalabs) │
                     └────────────────────────────────────────────────┘
```

- **One commit in, zero or more releases out.** A commit that touches no app, or changes an app
  without changing its version, is recorded with the reason and produces nothing.
- **The service gathers, the LLM writes.** Everything that can be computed is computed: the
  compose diff, the old and new version, the tag, whether it already exists, the upstream
  repository and its releases in the version range, the app's title, description, default
  credentials and data folders. The LLM receives those facts and returns a title and a body
  through a `finish` tool. It can read more through a few read-only tools; it never holds a
  GitHub token and never publishes.
- **Upstream and our own images.** A third-party app's note is built from the upstream project's
  releases between the two versions. One of our own images (`ghcr.io/yundera/…`, `ghcr.io/worph/…`,
  `ipcr-metastar.nsl.sh/…`) gets a note too, built from the store's own commit messages for that
  app (which are written to be read) and the source repository's releases or tags when it has them.
- **Auto-publish.** A note that passes the checks is published at once. Every note, published or
  not, is in the UI with its facts, its prompt, its usage and its history, and can be edited
  (which updates the GitHub release), regenerated with an instruction, or re-run from its commit.
  Publishing is behind one switch, off on a fresh install, so a new box writes notes and shows
  what it *would* publish until a person arms it.
- **Configured stores.** Stores are *origins* `{repo, ref, apps_path}` in `config.yaml`, seeded
  with `Yundera/AppStore`. Adding a store is configuration.
- **Start fresh.** On first start each origin's watermark is its current head: nothing before
  go-live is processed. Any single commit can still be run on request.

## What it does not do

- It does not judge apps: that is **Touchstone**. It does not maintain repositories: that is
  **Lamplighter**. It does not decide what is news: that is **Newsdesk**, which already files every
  store release through its `github-appstore` stringer.
- It does not write to the store's git history: no commits, no `CHANGELOG.md`. Its only write is
  a GitHub release (and its tag).
- It does not post to chat rooms. Problems show in the UI and on a `/status` probe that Uptime
  Kuma watches.
- It does not replace or switch off the n8n workflow. That stays as it is; see
  [architecture §10](docs/architecture.md#10-relationship-to-the-n8n-workflow) for what running
  both means.

## The family

Store Note is the fourth tool built on the same engine: one Fastify process, a React UI behind
AppShield, an admin chat and an admin MCP over one tool registry, and the **shared claude-code
container** reached as `claude-code__query_claude` through the box's Beacon.

| | Touchstone | Lamplighter | Newsdesk | **Store Note** |
|---|---|---|---|---|
| Subject | an app in a store | a git repository | a story | **a version of an app** |
| The LLM | audits, repairs | reviews, fixes, arbitrates | drafts | **writes the note** |
| Deterministic side | hallmark, gate, PR | push, PR, CI gate | publish after approval | **detect, gather, check, publish** |
| A person | arms switches | approves, admits | approves | **arms publishing, edits** |

The inference driver, failure classes, usage accounting, callback-tool pattern, config file
handling, admin tool registry and store listing are taken from Lamplighter, so habits and code
move between them.

## Deployment

One app on **yunderalabs**, installed from its own one-app store (`Apps/StoreNote/` in this
repository), like Touchstone and Lamplighter: the backend, a `beaconify` sidecar publishing the
admin MCP to the box's Beacon, and an AppShield gate in front. GitHub's push webhook reaches
`/hooks/github` past the gate (HMAC-verified); everything else needs a login. Details in
[implementation §5](docs/implementation.md#5-running-it).

## Documents

- [`docs/architecture.md`](docs/architecture.md): decisions, vocabulary, invariants, the pipeline
  stage by stage, the data model, the surfaces.
- [`docs/implementation.md`](docs/implementation.md): stack, layout, configuration, running it
  locally and on a box, milestones, verification.
