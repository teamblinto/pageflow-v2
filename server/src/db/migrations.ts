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
  {
    version: 4,
    name: 'roadmap',
    sql: `
CREATE TABLE roadmap_phases (
  id TEXT PRIMARY KEY,
  position INTEGER NOT NULL,
  title TEXT NOT NULL
) STRICT;
CREATE TABLE roadmap_items (
  id TEXT PRIMARY KEY,
  phase_id TEXT NOT NULL REFERENCES roadmap_phases (id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'not_started' CHECK (status IN ('not_started', 'design_preview', 'in_progress', 'in_review', 'complete')),
  -- A day without a time zone. Null: to be confirmed.
  planned_date TEXT
) STRICT;
CREATE INDEX roadmap_items_phase ON roadmap_items (phase_id, position);
CREATE TABLE roadmap_steps (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES roadmap_items (id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  title TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1))
) STRICT;
CREATE INDEX roadmap_steps_item ON roadmap_steps (item_id, position);

-- Where the roadmap starts. From here on the owner edits it in the app.
INSERT INTO roadmap_phases (id, position, title) VALUES
  ('rph_1', 0, 'Phase 1: Redesign, role management and export'),
  ('rph_2', 1, 'Phase 2: AI workflows and WordPress'),
  ('rph_3', 2, 'Phase 3: More integrations');
INSERT INTO roadmap_items (id, phase_id, position, title, description) VALUES
  ('rit_1', 'rph_1', 0, 'App redesign', 'Based on our current app, we will first redesign it. Once the new design is ready, we will develop it, along with the other features in this phase.'),
  ('rit_2', 'rph_1', 1, 'Role management', 'Each person on the team will have a role: Owner, Editor or Viewer. The role decides what they can see and change. You can choose a role when you invite someone and change it later.'),
  ('rit_3', 'rph_1', 2, 'Project management', 'Every project can have a client name, a due date and a person responsible for it. You can quickly find your own projects, all projects for one client, or anything overdue. Finished projects can be archived to keep the dashboard tidy.'),
  ('rit_4', 'rph_1', 3, 'Form emails', 'Your team will get an email when someone fills in a form. You can also choose to send that person a confirmation email.'),
  ('rit_5', 'rph_1', 4, 'HTML export', 'You can download a published page with all its files and images, ready to use on another website host.'),
  ('rit_6', 'rph_2', 0, 'AI-powered workflows', 'When a client fills in a form, Pageflow can create the project and build the page for you, using a template you choose. The person responsible gets an email when the page is ready to review. You can limit how many pages are built each day, and if a build fails, you will see it and can try again.'),
  ('rit_7', 'rph_2', 1, 'WordPress integration', 'You can connect your WordPress site and send pages to it as drafts. If you change a page later, you can send it again to update the same WordPress page. Pageflow will show whether it worked and explain any problem.'),
  ('rit_8', 'rph_3', 0, 'Shopify', 'We will connect Pageflow with Shopify.'),
  ('rit_9', 'rph_3', 1, 'Unbounce', 'We will connect Pageflow with Unbounce.'),
  ('rit_10', 'rph_3', 2, 'Webflow', 'We will connect Pageflow with Webflow.'),
  ('rit_11', 'rph_3', 3, 'HubSpot', 'We will connect Pageflow with HubSpot.'),
  ('rit_12', 'rph_3', 4, 'GoHighLevel', 'We will connect Pageflow with GoHighLevel.');
INSERT INTO roadmap_steps (id, item_id, position, title) VALUES
  ('rst_1_1', 'rit_1', 0, 'Design the new app'),
  ('rst_1_2', 'rit_1', 1, 'Approve the new design'),
  ('rst_1_3', 'rit_1', 2, 'Develop the new design'),
  ('rst_2_1', 'rit_2', 0, 'Add the Owner, Editor and Viewer roles'),
  ('rst_2_2', 'rit_2', 1, 'Limit what each role can see and change'),
  ('rst_2_3', 'rit_2', 2, 'Choose a role when inviting someone, and change it later'),
  ('rst_3_1', 'rit_3', 0, 'Add a client name, due date and person responsible'),
  ('rst_3_2', 'rit_3', 1, 'Find your own projects, one client’s projects and overdue ones'),
  ('rst_3_3', 'rit_3', 2, 'Archive finished projects'),
  ('rst_4_1', 'rit_4', 0, 'Email the team when someone fills in a form'),
  ('rst_4_2', 'rit_4', 1, 'Send an optional confirmation email'),
  ('rst_5_1', 'rit_5', 0, 'Download a published page with its files and images'),
  ('rst_5_2', 'rit_5', 1, 'Check that it works on another website host'),
  ('rst_6_1', 'rit_6', 0, 'Create the project and build the page from a form response'),
  ('rst_6_2', 'rit_6', 1, 'Choose the template to use'),
  ('rst_6_3', 'rit_6', 2, 'Email the person responsible when the page is ready'),
  ('rst_6_4', 'rit_6', 3, 'Limit how many pages are built each day'),
  ('rst_6_5', 'rit_6', 4, 'Show failed builds and try them again'),
  ('rst_7_1', 'rit_7', 0, 'Connect a WordPress site'),
  ('rst_7_2', 'rit_7', 1, 'Send pages as drafts'),
  ('rst_7_3', 'rit_7', 2, 'Update the same WordPress page after a change'),
  ('rst_7_4', 'rit_7', 3, 'Show whether it worked and explain any problem'),
  ('rst_8_1', 'rit_8', 0, 'Agree what the connection should do'),
  ('rst_8_2', 'rit_8', 1, 'Build the connection'),
  ('rst_8_3', 'rit_8', 2, 'Test and release it'),
  ('rst_9_1', 'rit_9', 0, 'Agree what the connection should do'),
  ('rst_9_2', 'rit_9', 1, 'Build the connection'),
  ('rst_9_3', 'rit_9', 2, 'Test and release it'),
  ('rst_10_1', 'rit_10', 0, 'Agree what the connection should do'),
  ('rst_10_2', 'rit_10', 1, 'Build the connection'),
  ('rst_10_3', 'rit_10', 2, 'Test and release it'),
  ('rst_11_1', 'rit_11', 0, 'Agree what the connection should do'),
  ('rst_11_2', 'rit_11', 1, 'Build the connection'),
  ('rst_11_3', 'rit_11', 2, 'Test and release it'),
  ('rst_12_1', 'rit_12', 0, 'Agree what the connection should do'),
  ('rst_12_2', 'rit_12', 1, 'Build the connection'),
  ('rst_12_3', 'rit_12', 2, 'Test and release it');
`,
  },
]
