export const WORKSPACE_SCHEMA = `
CREATE TABLE IF NOT EXISTS workspace_pages (
  id TEXT PRIMARY KEY,
  parent_id TEXT REFERENCES workspace_pages(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('page', 'database', 'row')),
  inline INTEGER NOT NULL DEFAULT 0,
  generation INTEGER NOT NULL DEFAULT 1,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  snapshot BLOB NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS workspace_page_tree ON workspace_pages(parent_id, position, id);
CREATE TABLE IF NOT EXISTS workspace_comments (
  id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL REFERENCES workspace_pages(id) ON DELETE CASCADE,
  thread_id TEXT REFERENCES workspace_comments(id) ON DELETE CASCADE,
  data TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS workspace_comment_page ON workspace_comments(page_id, thread_id);
CREATE TABLE IF NOT EXISTS workspace_databases (
  id TEXT PRIMARY KEY REFERENCES workspace_pages(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 1,
  properties TEXT NOT NULL,
  views TEXT NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS workspace_rows (
  id TEXT PRIMARY KEY REFERENCES workspace_pages(id) ON DELETE CASCADE,
  database_id TEXT NOT NULL REFERENCES workspace_databases(id) ON DELETE CASCADE,
  version INTEGER NOT NULL DEFAULT 1,
  cells TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS workspace_database_rows ON workspace_rows(database_id, id);
CREATE TABLE IF NOT EXISTS workspace_relations (
  source_row_id TEXT NOT NULL REFERENCES workspace_rows(id) ON DELETE CASCADE,
  property_id TEXT NOT NULL,
  target_row_id TEXT NOT NULL REFERENCES workspace_rows(id) ON DELETE CASCADE,
  target_database_id TEXT NOT NULL REFERENCES workspace_databases(id) ON DELETE CASCADE,
  PRIMARY KEY (source_row_id, property_id, target_row_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS workspace_relation_target ON workspace_relations(target_row_id, source_row_id);
CREATE TABLE IF NOT EXISTS workspace_attachments (
  id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL REFERENCES workspace_pages(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  media_type TEXT NOT NULL,
  digest TEXT NOT NULL,
  size INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS workspace_attachment_page ON workspace_attachments(page_id);
CREATE TABLE IF NOT EXISTS workspace_requests (
  id TEXT PRIMARY KEY,
  operation TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result TEXT NOT NULL
) WITHOUT ROWID;
CREATE VIRTUAL TABLE IF NOT EXISTS workspace_search USING fts5(
  page_id UNINDEXED, block_id UNINDEXED, source UNINDEXED, text, tokenize='trigram'
);
`;

// Created the first time a page is deleted (store.mjs), not with the rest: data directories made by beta.1 already
// have the other tables and must not need a data-format change just to get undo.
export const WORKSPACE_TRASH_SCHEMA = `
CREATE TABLE IF NOT EXISTS workspace_trash (
  id TEXT PRIMARY KEY,
  deleted_at TEXT NOT NULL,
  payload TEXT NOT NULL
) WITHOUT ROWID;
`;

// The definition and deletion time of a column removed from a database. The rows keep the values under the column's id
// while a record is here, so undoing the removal puts both back. Created the first time a column is removed, like the trash.
export const WORKSPACE_PROPERTY_TRASH_SCHEMA = `
CREATE TABLE IF NOT EXISTS workspace_property_trash (
  database_id TEXT NOT NULL REFERENCES workspace_databases(id) ON DELETE CASCADE,
  property_id TEXT NOT NULL,
  deleted_at TEXT NOT NULL,
  property TEXT NOT NULL,
  PRIMARY KEY (database_id, property_id)
) WITHOUT ROWID;
`;

// Who made and who last changed a page (the created_by and updated_by columns), created the first time a write names
// its person, for the same reason as the trash: older data directories open without a data-format change.
export const WORKSPACE_PEOPLE_SCHEMA = `
CREATE TABLE IF NOT EXISTS workspace_page_people (
  page_id TEXT PRIMARY KEY REFERENCES workspace_pages(id) ON DELETE CASCADE,
  created_by TEXT,
  updated_by TEXT
) WITHOUT ROWID;
`;

// The record of each move of pages between this PC and Plus, by its request ID: how far it got and what it made, so a
// second run resumes or cleans up instead of making another copy. Created the first time a move runs, like the trash.
export const WORKSPACE_MOVES_SCHEMA = `
CREATE TABLE IF NOT EXISTS workspace_moves (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL
) WITHOUT ROWID;
`;

export function checkWorkspaceSchema(db) {
  const required = ['pages', 'comments', 'databases', 'rows', 'relations', 'attachments', 'requests', 'search'];
  const names = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name));
  const missing = required.filter(name => !names.has('workspace_' + name));
  if (missing.length) throw new Error('Missing workspace tables: ' + missing.join(', '));
}
