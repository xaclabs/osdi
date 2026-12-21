-- OSDI initial D1 schema: 12 core tables + optional events table + 2 FTS5 trigram virtual tables.
-- All timestamps are Unix epoch milliseconds (INTEGER). All identifiers are normalized lowercase by ingest code.

-- 5.1 System configuration, secrets, GitHub App installations
CREATE TABLE system_kv (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  is_secret  INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE github_installations (
  github_org      TEXT PRIMARY KEY,
  installation_id INTEGER NOT NULL UNIQUE,
  account_id      INTEGER NOT NULL,
  suspended_at    INTEGER,
  installed_at    INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

-- 5.2 Federated configuration and external ingest sources
CREATE TABLE org_configs (
  github_org   TEXT PRIMARY KEY,
  commit_sha   TEXT NOT NULL,
  ir_json      TEXT NOT NULL,
  members_json TEXT NOT NULL,
  pushed_at    INTEGER NOT NULL
);

CREATE TABLE ingest_sources (
  provider          TEXT NOT NULL,
  space_id          TEXT NOT NULL,
  channel_id        TEXT NOT NULL,
  github_org        TEXT NOT NULL,
  name              TEXT NOT NULL,
  kind              TEXT NOT NULL,
  group_key         TEXT,
  runtime_meta_json TEXT NOT NULL DEFAULT '{}',
  updated_at        INTEGER NOT NULL,
  PRIMARY KEY (provider, space_id, channel_id)
);
CREATE INDEX idx_ingest_sources_org ON ingest_sources(github_org);

-- 5.3 Unified collaboration knowledge graph
CREATE TABLE threads (
  uri                 TEXT PRIMARY KEY,
  kind                TEXT NOT NULL,
  github_org          TEXT NOT NULL,
  repo_full_name      TEXT,
  channel_id          TEXT,
  external_id         TEXT NOT NULL,
  number              INTEGER,
  title               TEXT NOT NULL,
  body                TEXT NOT NULL DEFAULT '',
  state               TEXT NOT NULL,
  author_handle       TEXT NOT NULL,
  author_github_login TEXT,
  is_bot              INTEGER NOT NULL DEFAULT 0,
  labels_json         TEXT NOT NULL DEFAULT '[]',
  comment_count       INTEGER NOT NULL DEFAULT 0,
  url                 TEXT NOT NULL,
  meta_json           TEXT,
  content_hash        TEXT NOT NULL,
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL,
  closed_at           INTEGER
);
CREATE INDEX idx_threads_org_kind_updated ON threads(github_org, kind, updated_at DESC);
CREATE INDEX idx_threads_repo_state ON threads(repo_full_name, kind, state, updated_at DESC);
CREATE INDEX idx_threads_author_gh ON threads(author_github_login, kind, created_at DESC) WHERE author_github_login IS NOT NULL;
CREATE INDEX idx_threads_channel ON threads(channel_id, updated_at DESC) WHERE channel_id IS NOT NULL;

CREATE TABLE pr_details (
  thread_uri        TEXT PRIMARY KEY REFERENCES threads(uri) ON DELETE CASCADE,
  github_org        TEXT NOT NULL,
  repo_full_name    TEXT NOT NULL,
  author_login      TEXT NOT NULL,
  is_draft          INTEGER NOT NULL DEFAULT 0,
  merged            INTEGER NOT NULL DEFAULT 0,
  merged_at         INTEGER,
  merged_by         TEXT,
  additions         INTEGER NOT NULL DEFAULT 0,
  deletions         INTEGER NOT NULL DEFAULT 0,
  changed_files     INTEGER NOT NULL DEFAULT 0,
  review_count      INTEGER NOT NULL DEFAULT 0,
  first_response_ms INTEGER,
  head_ref          TEXT,
  base_ref          TEXT
);
CREATE INDEX idx_pr_details_merged ON pr_details(github_org, merged, merged_at DESC);
CREATE INDEX idx_pr_details_author ON pr_details(author_login, merged, merged_at DESC);

CREATE TABLE thread_comments (
  id                  TEXT PRIMARY KEY,
  thread_uri          TEXT NOT NULL REFERENCES threads(uri) ON DELETE CASCADE,
  kind                TEXT NOT NULL,
  author_handle       TEXT NOT NULL,
  author_github_login TEXT,
  is_bot              INTEGER NOT NULL DEFAULT 0,
  body                TEXT NOT NULL DEFAULT '',
  review_state        TEXT,
  is_answer           INTEGER NOT NULL DEFAULT 0,
  url                 TEXT,
  content_hash        TEXT NOT NULL,
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL
);
CREATE INDEX idx_comments_thread ON thread_comments(thread_uri, created_at ASC);
CREATE INDEX idx_comments_author_gh ON thread_comments(author_github_login, kind, created_at DESC) WHERE author_github_login IS NOT NULL;

CREATE TABLE thread_links (
  from_uri    TEXT NOT NULL,
  to_uri      TEXT NOT NULL,
  relation    TEXT NOT NULL,
  detected_at INTEGER NOT NULL,
  PRIMARY KEY (from_uri, to_uri, relation)
);
CREATE INDEX idx_thread_links_to ON thread_links(to_uri);

CREATE TABLE releases (
  id             TEXT PRIMARY KEY,
  github_org     TEXT NOT NULL,
  repo_full_name TEXT NOT NULL,
  tag_name       TEXT NOT NULL,
  name           TEXT,
  body           TEXT,
  author_login   TEXT,
  is_prerelease  INTEGER NOT NULL DEFAULT 0,
  url            TEXT NOT NULL,
  published_at   INTEGER NOT NULL
);
CREATE INDEX idx_releases_org_pub ON releases(github_org, published_at DESC);

-- External content FTS5 trigram virtual tables + O(1) synchronization triggers
CREATE VIRTUAL TABLE threads_fts USING fts5(
  title,
  body,
  content = 'threads',
  content_rowid = 'rowid',
  tokenize = 'trigram'
);

CREATE TRIGGER trg_threads_fts_ai AFTER INSERT ON threads BEGIN
  INSERT INTO threads_fts(rowid, title, body) VALUES (new.rowid, new.title, new.body);
END;
CREATE TRIGGER trg_threads_fts_ad AFTER DELETE ON threads BEGIN
  INSERT INTO threads_fts(threads_fts, rowid, title, body) VALUES ('delete', old.rowid, old.title, old.body);
END;
CREATE TRIGGER trg_threads_fts_au AFTER UPDATE OF title, body ON threads
WHEN old.title IS NOT new.title OR old.body IS NOT new.body BEGIN
  INSERT INTO threads_fts(threads_fts, rowid, title, body) VALUES ('delete', old.rowid, old.title, old.body);
  INSERT INTO threads_fts(rowid, title, body) VALUES (new.rowid, new.title, new.body);
END;

CREATE VIRTUAL TABLE comments_fts USING fts5(
  body,
  content = 'thread_comments',
  content_rowid = 'rowid',
  tokenize = 'trigram'
);

CREATE TRIGGER trg_comments_fts_ai AFTER INSERT ON thread_comments BEGIN
  INSERT INTO comments_fts(rowid, body) VALUES (new.rowid, new.body);
END;
CREATE TRIGGER trg_comments_fts_ad AFTER DELETE ON thread_comments BEGIN
  INSERT INTO comments_fts(comments_fts, rowid, body) VALUES ('delete', old.rowid, old.body);
END;
CREATE TRIGGER trg_comments_fts_au AFTER UPDATE OF body ON thread_comments
WHEN old.body IS NOT new.body BEGIN
  INSERT INTO comments_fts(comments_fts, rowid, body) VALUES ('delete', old.rowid, old.body);
  INSERT INTO comments_fts(rowid, body) VALUES (new.rowid, new.body);
END;

-- 5.4 Optional event audit component (governance default / all / off)
CREATE TABLE events (
  id             TEXT PRIMARY KEY,
  source         TEXT NOT NULL,
  github_org     TEXT NOT NULL,
  event_type     TEXT NOT NULL,
  repo_full_name TEXT,
  actor          TEXT,
  target_uri     TEXT,
  summary        TEXT NOT NULL,
  payload_json   TEXT,
  occurred_at    INTEGER NOT NULL
);
CREATE INDEX idx_events_org_time ON events(github_org, occurred_at DESC);
CREATE INDEX idx_events_type_time ON events(event_type, occurred_at DESC);
CREATE INDEX idx_events_occurred ON events(occurred_at);

CREATE TABLE contributor_stats (
  github_login         TEXT NOT NULL,
  github_org           TEXT NOT NULL,
  is_bot               INTEGER NOT NULL DEFAULT 0,
  avatar_url           TEXT,
  prs_opened           INTEGER NOT NULL DEFAULT 0,
  prs_merged           INTEGER NOT NULL DEFAULT 0,
  prs_reviewed         INTEGER NOT NULL DEFAULT 0,
  issues_opened        INTEGER NOT NULL DEFAULT 0,
  discussions_opened   INTEGER NOT NULL DEFAULT 0,
  discussions_answered INTEGER NOT NULL DEFAULT 0,
  total_additions      INTEGER NOT NULL DEFAULT 0,
  total_deletions      INTEGER NOT NULL DEFAULT 0,
  first_seen_at        INTEGER NOT NULL,
  last_active_at       INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL,
  PRIMARY KEY (github_login, github_org)
);
CREATE INDEX idx_contributor_stats_org_rank ON contributor_stats(github_org, is_bot, prs_merged DESC);

CREATE TABLE activity_rollups (
  day             TEXT NOT NULL,
  github_org      TEXT NOT NULL,
  repo_full_name  TEXT NOT NULL DEFAULT '',
  prs_opened      INTEGER NOT NULL DEFAULT 0,
  prs_merged      INTEGER NOT NULL DEFAULT 0,
  pr_reviews      INTEGER NOT NULL DEFAULT 0,
  issues_opened   INTEGER NOT NULL DEFAULT 0,
  issues_closed   INTEGER NOT NULL DEFAULT 0,
  discussions     INTEGER NOT NULL DEFAULT 0,
  community_posts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, github_org, repo_full_name)
);

-- 5.5 Free-tier budgeted sync tasks
CREATE TABLE sync_tasks (
  task_key     TEXT PRIMARY KEY,
  priority     INTEGER NOT NULL,
  github_org   TEXT NOT NULL,
  cursor       TEXT,
  etag         TEXT,
  status       TEXT NOT NULL DEFAULT 'idle',
  lease_until  INTEGER NOT NULL DEFAULT 0,
  next_run_at  INTEGER NOT NULL,
  last_run_at  INTEGER,
  error_count  INTEGER NOT NULL DEFAULT 0,
  last_error   TEXT
);
CREATE INDEX idx_sync_tasks_sched ON sync_tasks(priority ASC, next_run_at ASC);
