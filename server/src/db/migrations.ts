/**
 * Ordered, append-only (architecture §7). A migration is never edited once shipped: add the next one.
 */
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE origins (
    id TEXT PRIMARY KEY,
    repo TEXT NOT NULL,
    ref TEXT NOT NULL,
    apps_path TEXT NOT NULL,
    watermark_sha TEXT,
    last_poll_at TEXT,
    last_hook_at TEXT,
    last_error TEXT
  );

  -- Every commit intake saw (invariant 9). state: new | done | error
  CREATE TABLE commits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    origin TEXT NOT NULL,
    sha TEXT NOT NULL,
    parent TEXT,
    message TEXT NOT NULL DEFAULT '',
    author TEXT NOT NULL DEFAULT '',
    committed_at TEXT,
    files TEXT,
    via TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'new',
    reason TEXT,
    seen_at TEXT NOT NULL,
    done_at TEXT,
    UNIQUE (origin, sha)
  );
  CREATE INDEX commits_state ON commits (state);

  -- What one commit did to one app. kind: new | bump | downgrade | component | metadata | removed | error
  CREATE TABLE changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    commit_id INTEGER NOT NULL REFERENCES commits (id) ON DELETE CASCADE,
    app TEXT NOT NULL,
    kind TEXT NOT NULL,
    old_version TEXT,
    new_version TEXT,
    images_json TEXT NOT NULL DEFAULT '[]',
    reason TEXT NOT NULL,
    release_id INTEGER REFERENCES releases (id)
  );
  CREATE INDEX changes_app ON changes (app);

  CREATE TABLE releases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    origin TEXT NOT NULL,
    app TEXT NOT NULL,
    version TEXT NOT NULL,
    old_version TEXT,
    tag TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    kind TEXT NOT NULL,
    state TEXT NOT NULL,
    reason TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_try_at TEXT,
    foreground INTEGER NOT NULL DEFAULT 0,
    github_id INTEGER,
    url TEXT,
    published_at TEXT,
    current_rev INTEGER,
    instruction TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (origin, tag)
  );
  CREATE INDEX releases_state ON releases (state);

  CREATE TABLE facts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    release_id INTEGER NOT NULL REFERENCES releases (id) ON DELETE CASCADE,
    sha256 TEXT NOT NULL,
    json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE revisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    release_id INTEGER NOT NULL REFERENCES releases (id) ON DELETE CASCADE,
    n INTEGER NOT NULL,
    body TEXT NOT NULL,
    by TEXT NOT NULL,
    instruction TEXT,
    protocol_sha TEXT,
    facts_sha TEXT,
    session_id TEXT,
    check_json TEXT,
    warnings_json TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (release_id, n)
  );

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    release_id INTEGER REFERENCES releases (id) ON DELETE SET NULL,
    kind TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    outcome TEXT,
    failure TEXT,
    detail TEXT,
    calls INTEGER NOT NULL DEFAULT 0
  );

  -- Token usage per model call (Lamplighter §11.5). kind: write | repair | regenerate | chat
  CREATE TABLE usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    kind TEXT NOT NULL,
    release_id INTEGER,
    session_id TEXT,
    tokens_in INTEGER,
    tokens_out INTEGER,
    cache_read INTEGER,
    cache_write INTEGER,
    cost_usd REAL,
    turns INTEGER,
    models TEXT,
    wall_ms INTEGER NOT NULL
  );
  CREATE INDEX usage_at ON usage (at);

  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    level TEXT NOT NULL,
    code TEXT NOT NULL,
    subject TEXT,
    message TEXT NOT NULL,
    detail TEXT
  );
  CREATE INDEX events_at ON events (at);

  -- Deduplicated conditions (§8.4): one open row per key.
  CREATE TABLE alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key TEXT NOT NULL,
    title TEXT NOT NULL,
    detail TEXT,
    opened_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    closed_at TEXT,
    resolution TEXT
  );
  CREATE UNIQUE INDEX alerts_open ON alerts (key) WHERE closed_at IS NULL;

  CREATE TABLE chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    tool TEXT,
    pending TEXT,
    at TEXT NOT NULL
  );
  CREATE INDEX chat_thread ON chat_messages (thread_id, id);
  `,

  // 1 — source resolutions (architecture §5.3), kept a week so a gather does not re-read every
  // registry; sources.yaml entries are never cached, they are read on every resolve.
  `
  CREATE TABLE source_cache (
    image TEXT PRIMARY KEY,
    repo TEXT,
    via TEXT NOT NULL,
    detail TEXT,
    checked_at TEXT NOT NULL
  );
  `,

  // 2 — publishing (architecture §5.6). `hold`: a ready release that must not publish by itself
  // when armed — it was ready before arming, or a person unpublished it; *Publish* clears it.
  `
  ALTER TABLE releases ADD COLUMN hold INTEGER NOT NULL DEFAULT 0;
  `,

  // 3 — the weekly article (architecture §5.9): one row per slot, its text kept as composed so a
  // retry posts the same thing.
  `
  CREATE TABLE articles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slot TEXT NOT NULL UNIQUE,
    since TEXT NOT NULL,
    until TEXT NOT NULL,
    slug TEXT NOT NULL,
    title TEXT,
    excerpt TEXT,
    markdown TEXT,
    html TEXT,
    release_ids TEXT NOT NULL,
    state TEXT NOT NULL,
    reason TEXT,
    next_try_at TEXT,
    ghost_id TEXT,
    url TEXT,
    created_at TEXT NOT NULL,
    posted_at TEXT
  );
  `,
]
