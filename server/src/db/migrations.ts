export interface Migration {
  version: number
  name: string
  sql: string
}

/** Forward only. Never edit a migration that has shipped; add another. JSON columns hold the types in `shared`. */
export const migrations: readonly Migration[] = [
  {
    version: 1,
    name: 'initial schema',
    sql: `
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
  password_hash TEXT,
  google_sub TEXT,
  joined_at TEXT NOT NULL,
  last_active_at TEXT,
  removed_at TEXT
) STRICT;
CREATE UNIQUE INDEX users_email ON users (email) WHERE removed_at IS NULL;
CREATE UNIQUE INDEX users_google ON users (google_sub) WHERE removed_at IS NULL AND google_sub IS NOT NULL;
CREATE UNIQUE INDEX users_one_owner ON users (role) WHERE role = 'owner' AND removed_at IS NULL;

CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  idle_expires_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  reauth_at TEXT,
  user_agent TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE invites (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  invited_by TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  revoked_at TEXT
) STRICT;

-- One-time links: the owner's setup link and password resets.
CREATE TABLE auth_tokens (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('setup', 'reset')),
  user_id TEXT REFERENCES users (id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
) STRICT;

-- Content-addressed files. \`name\` is '<sha256>.<ext>', as in /media/<name>.
CREATE TABLE media (
  name TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  source TEXT NOT NULL CHECK (source IN ('member', 'form', 'template')),
  created_by TEXT REFERENCES users (id),
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE forms (
  id TEXT PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('draft', 'open', 'closed')),
  draft TEXT NOT NULL,
  live_version_id TEXT REFERENCES form_versions (id) DEFERRABLE INITIALLY DEFERRED,
  rev INTEGER NOT NULL,
  created_by TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  deleted_by TEXT REFERENCES users (id)
) STRICT;
CREATE TABLE form_versions (
  id TEXT PRIMARY KEY,
  form_id TEXT NOT NULL REFERENCES forms (id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  schema TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL,
  UNIQUE (form_id, number)
) STRICT;
CREATE TABLE submissions (
  id TEXT PRIMARY KEY,
  form_id TEXT NOT NULL REFERENCES forms (id) ON DELETE CASCADE,
  form_version_id TEXT NOT NULL REFERENCES form_versions (id),
  answers TEXT NOT NULL,
  label TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX submissions_form ON submissions (form_id, created_at);
-- What a visitor uploaded. Rows without a submission are removed after a while.
CREATE TABLE form_uploads (
  id TEXT PRIMARY KEY,
  form_id TEXT NOT NULL REFERENCES forms (id) ON DELETE CASCADE,
  submission_id TEXT REFERENCES submissions (id) ON DELETE CASCADE,
  media_name TEXT NOT NULL REFERENCES media (name),
  file_name TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX form_uploads_media ON form_uploads (media_name);
CREATE INDEX form_uploads_submission ON form_uploads (submission_id);

CREATE TABLE templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  category TEXT NOT NULL,
  draft_files TEXT,
  draft_updated_at TEXT,
  draft_updated_by TEXT REFERENCES users (id),
  draft_rev INTEGER NOT NULL,
  created_by TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  deleted_by TEXT REFERENCES users (id)
) STRICT;
-- Immutable. \`project_id\` marks a version only that project can use.
CREATE TABLE template_versions (
  id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL REFERENCES templates (id),
  number INTEGER NOT NULL,
  notes TEXT NOT NULL,
  files TEXT NOT NULL,
  manifest TEXT NOT NULL,
  sample TEXT NOT NULL,
  skeleton_hash TEXT NOT NULL,
  project_id TEXT REFERENCES projects (id),
  created_by TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX template_versions_number ON template_versions (template_id, number) WHERE project_id IS NULL;
CREATE INDEX template_versions_project ON template_versions (project_id);

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'building', 'ready', 'needs_attention')),
  step TEXT NOT NULL CHECK (step IN ('brief', 'template', 'review')),
  brief TEXT NOT NULL,
  submission_id TEXT REFERENCES submissions (id) ON DELETE SET NULL,
  template_version_id TEXT REFERENCES template_versions (id),
  content TEXT,
  rev INTEGER NOT NULL,
  draft_rev INTEGER NOT NULL,
  checks TEXT NOT NULL,
  -- The last revision Chromium has looked at.
  checked_rev INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL,
  updated_by TEXT NOT NULL REFERENCES users (id),
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  deleted_by TEXT REFERENCES users (id)
) STRICT;
CREATE INDEX projects_submission ON projects (submission_id);
CREATE INDEX projects_version ON projects (template_version_id);
CREATE TABLE project_revisions (
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  rev INTEGER NOT NULL,
  content TEXT NOT NULL,
  template_version_id TEXT NOT NULL REFERENCES template_versions (id),
  summary TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('build', 'request', 'edit', 'restore', 'copy', 'template')),
  user_id TEXT NOT NULL REFERENCES users (id),
  -- Set when the AI wrote it. Not a foreign key: runs can go while revisions stay.
  run_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, rev)
) STRICT, WITHOUT ROWID;

-- Immutable rendered pages. Addresses inside \`html\` start with a placeholder the page hosts replace.
CREATE TABLE publications (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  rev INTEGER NOT NULL,
  title TEXT NOT NULL,
  html TEXT NOT NULL,
  css TEXT NOT NULL,
  js TEXT NOT NULL,
  -- Uploaded images the page shows, as a JSON array of media names.
  media TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX publications_project ON publications (project_id, created_at);
CREATE TABLE page_links (
  project_id TEXT PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
  slug TEXT NOT NULL UNIQUE,
  visibility TEXT NOT NULL CHECK (visibility IN ('public', 'private')),
  noindex INTEGER NOT NULL,
  live_publication_id TEXT REFERENCES publications (id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
-- Earlier links redirect and stay reserved for their project.
CREATE TABLE old_slugs (
  slug TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
) STRICT;
CREATE TABLE share_links (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
) STRICT;
CREATE INDEX share_links_project ON share_links (project_id);

CREATE TABLE threads (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('build', 'chat')),
  project_id TEXT UNIQUE REFERENCES projects (id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES users (id),
  title TEXT NOT NULL,
  provider TEXT,
  provider_session_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((kind = 'build') = (project_id IS NOT NULL))
) STRICT;
CREATE INDEX threads_owner ON threads (owner_id, updated_at) WHERE kind = 'chat';
-- What a chat may change without asking: assets it created or that a member mentioned.
CREATE TABLE thread_refs (
  thread_id TEXT NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('project', 'form', 'template', 'submission')),
  asset_id TEXT NOT NULL,
  relation TEXT NOT NULL CHECK (relation IN ('mentioned', 'created')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (thread_id, kind, asset_id)
) STRICT, WITHOUT ROWID;
CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('build', 'change', 'fix', 'chat')),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'waiting', 'done', 'stopped', 'interrupted', 'failed')),
  model_id TEXT NOT NULL,
  started_by TEXT NOT NULL REFERENCES users (id),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  progress TEXT,
  error TEXT,
  usage TEXT
) STRICT;
CREATE UNIQUE INDEX runs_one_active ON runs (thread_id) WHERE status IN ('queued', 'running', 'waiting');
CREATE INDEX runs_thread ON runs (thread_id, started_at);
CREATE INDEX runs_user ON runs (started_by, started_at);
CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL,
  thread_id TEXT NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
  run_id TEXT,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  author_id TEXT REFERENCES users (id),
  refs TEXT NOT NULL,
  parts TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (thread_id, seq)
) STRICT;
CREATE TABLE run_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX run_events_run ON run_events (run_id, seq);
-- An action that waits for a member. Approval covers exactly \`args\`.
CREATE TABLE confirmations (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  tool TEXT NOT NULL,
  args TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'declined', 'expired')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  decided_by TEXT REFERENCES users (id),
  decided_at TEXT
) STRICT;
CREATE INDEX confirmations_run ON confirmations (run_id);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  -- Null: the system, or the command line.
  actor_id TEXT,
  action TEXT NOT NULL,
  target_kind TEXT,
  target_id TEXT,
  data TEXT NOT NULL
) STRICT;
`,
  },
  {
    version: 2,
    name: 'retried responses',
    sql: `
-- Made up by the visitor's page, so sending an answer twice stores it once.
ALTER TABLE submissions ADD COLUMN request_key TEXT;
CREATE UNIQUE INDEX submissions_request ON submissions (form_id, request_key);
-- Everything a list shows, so it never has to read past the answers.
DROP INDEX submissions_form;
CREATE INDEX submissions_list ON submissions (form_id, created_at, id, form_version_id, label);
`,
  },
  {
    version: 3,
    name: 'models from the providers',
    sql: `
-- The list of models changes. Which subscription a run used doesn't.
ALTER TABLE runs ADD COLUMN provider TEXT;
ALTER TABLE runs ADD COLUMN effort TEXT;
ALTER TABLE runs ADD COLUMN fast INTEGER NOT NULL DEFAULT 0;
UPDATE runs SET provider = CASE WHEN model_id LIKE 'codex%' THEN 'codex' ELSE 'claude' END;
`,
  },
]
