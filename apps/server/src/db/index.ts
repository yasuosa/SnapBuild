import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { getDatabasePath } from '../utils/paths.js';

let dbInstance: DatabaseSync | null = null;

const BASE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  frontend_stack TEXT NOT NULL DEFAULT 'react-ts',
  backend_stack TEXT NOT NULL DEFAULT 'none',
  active_version_id TEXT NULL,
  latest_version_number INTEGER NOT NULL DEFAULT 0,
  provider_id TEXT NULL,
  model_name TEXT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_updated_at
  ON sessions(updated_at DESC);

CREATE TABLE IF NOT EXISTS versions (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL,
  parent_version_id TEXT NULL,
  trigger_message_id TEXT NULL,
  source TEXT NOT NULL CHECK(source IN ('ai', 'restore', 'manual')),
  frontend_stack TEXT NOT NULL,
  backend_stack TEXT NOT NULL,
  entry_file TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(session_id, version_number)
);

CREATE INDEX IF NOT EXISTS idx_versions_session_num
  ON versions(session_id, version_number DESC);

CREATE TABLE IF NOT EXISTS version_files (
  id TEXT PRIMARY KEY,
  version_id TEXT NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  content TEXT NOT NULL,
  language TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  UNIQUE(version_id, path)
);

CREATE INDEX IF NOT EXISTS idx_version_files_version
  ON version_files(version_id);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'system')),
  content TEXT NOT NULL,
  base_version_id TEXT NULL,
  result_version_id TEXT NULL,
  status TEXT NOT NULL CHECK(status IN ('streaming', 'completed', 'aborted', 'error')),
  error_message TEXT NULL,
  token_usage TEXT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_session_created
  ON messages(session_id, created_at ASC);

CREATE TABLE IF NOT EXISTS provider_configs (
  provider_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  is_active INTEGER NOT NULL DEFAULT 0,
  config_json TEXT NOT NULL DEFAULT '{}',
  encrypted_secrets TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
`;

const MIGRATION_2_NEW_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS generation_runs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  message_id TEXT NULL,
  base_version_id TEXT NULL,
  result_version_id TEXT NULL,
  mode TEXT NOT NULL DEFAULT 'agent' CHECK(mode IN ('agent', 'fast')),
  provider_id TEXT NOT NULL,
  model_name TEXT NOT NULL,
  active_skills_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK(status IN ('running', 'completed', 'aborted', 'error')),
  step_count INTEGER NOT NULL DEFAULT 0,
  tool_call_count INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  error_code TEXT NULL,
  error_message TEXT NULL,
  created_at INTEGER NOT NULL,
  finished_at INTEGER NULL
);

CREATE INDEX IF NOT EXISTS idx_runs_session_created
  ON generation_runs(session_id, created_at DESC);

CREATE TABLE IF NOT EXISTS generation_steps (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES generation_runs(id) ON DELETE CASCADE,
  step_index INTEGER NOT NULL,
  call_id TEXT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('tool_call', 'verify', 'fallback')),
  tool_name TEXT NOT NULL,
  tool_source TEXT NOT NULL DEFAULT 'builtin' CHECK(tool_source IN ('builtin', 'skill')),
  args_preview_json TEXT NOT NULL DEFAULT '{}',
  result_summary TEXT NOT NULL DEFAULT '',
  is_error INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_steps_run_order
  ON generation_steps(run_id, step_index ASC, created_at ASC);

CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  trigger_hint TEXT NOT NULL DEFAULT '',
  content_md TEXT NOT NULL,
  stacks_json TEXT NOT NULL DEFAULT '[]',
  tags_json TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL CHECK(source IN ('builtin', 'custom')),
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_skills_enabled_source
  ON skills(enabled, source, updated_at DESC);

CREATE TABLE IF NOT EXISTS shared_artifacts (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  owner_id TEXT NULL,
  source_session_id TEXT NULL REFERENCES sessions(id) ON DELETE SET NULL,
  source_version_id TEXT NULL,
  version_number INTEGER NOT NULL DEFAULT 1,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  frontend_stack TEXT NOT NULL,
  backend_stack TEXT NOT NULL,
  entry_file TEXT NOT NULL,
  snapshot_files_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'disabled', 'reported', 'deleted')),
  allow_code_view INTEGER NOT NULL DEFAULT 1,
  allow_fork INTEGER NOT NULL DEFAULT 1,
  password_hash TEXT NULL,
  view_count INTEGER NOT NULL DEFAULT 0,
  fork_count INTEGER NOT NULL DEFAULT 0,
  report_count INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_shares_session_status
  ON shared_artifacts(source_session_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_shares_owner_status
  ON shared_artifacts(owner_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS share_events (
  id TEXT PRIMARY KEY,
  share_id TEXT NOT NULL REFERENCES shared_artifacts(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK(event_type IN ('view', 'fork', 'report')),
  viewer_hash TEXT NOT NULL,
  reason TEXT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_share_events_dedup
  ON share_events(share_id, event_type, viewer_hash, created_at DESC);
`;

const MIGRATION_3_NEW_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  transport TEXT NOT NULL CHECK(transport IN ('streamable-http', 'sse', 'stdio')),
  endpoint_url TEXT NULL,
  command TEXT NULL,
  args_json TEXT NOT NULL DEFAULT '[]',
  headers_json TEXT NOT NULL DEFAULT '{}',
  encrypted_secrets TEXT NOT NULL DEFAULT '',
  approval_policy TEXT NOT NULL DEFAULT 'write_only' CHECK(approval_policy IN ('always', 'write_only', 'never')),
  enabled INTEGER NOT NULL DEFAULT 1,
  cached_tools_json TEXT NOT NULL DEFAULT '[]',
  last_status TEXT NOT NULL DEFAULT 'unknown' CHECK(last_status IN ('unknown', 'connected', 'error')),
  last_error TEXT NULL,
  last_checked_at INTEGER NULL,
  plugin_id TEXT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mcp_servers_enabled
  ON mcp_servers(enabled, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_mcp_servers_plugin
  ON mcp_servers(plugin_id);

CREATE TABLE IF NOT EXISTS installed_plugins (
  plugin_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('provider', 'tool', 'mcp', 'skill', 'template')),
  source_type TEXT NOT NULL CHECK(source_type IN ('builtin_catalog', 'remote_registry', 'uploaded_code')),
  version TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  manifest_json TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  encrypted_secrets TEXT NOT NULL DEFAULT '',
  code_path TEXT NULL,
  code_sha256 TEXT NULL,
  code_approved INTEGER NOT NULL DEFAULT 0,
  permissions_json TEXT NOT NULL DEFAULT '[]',
  installed_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_installed_plugins_kind_enabled
  ON installed_plugins(kind, enabled, updated_at DESC);

CREATE TABLE IF NOT EXISTS custom_templates (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  plugin_id TEXT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  prompt TEXT NOT NULL,
  frontend_stack TEXT NOT NULL DEFAULT 'react-ts',
  backend_stack TEXT NOT NULL DEFAULT 'none',
  tags_json TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_custom_templates_enabled
  ON custom_templates(enabled, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_custom_templates_plugin
  ON custom_templates(plugin_id);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

const MIGRATION_3_REBUILD_STEPS_SQL = `
DROP TABLE IF EXISTS generation_steps_v3;

CREATE TABLE generation_steps_v3 (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES generation_runs(id) ON DELETE CASCADE,
  step_index INTEGER NOT NULL,
  call_id TEXT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('tool_call', 'verify', 'fallback', 'approval')),
  tool_name TEXT NOT NULL,
  tool_source TEXT NOT NULL DEFAULT 'builtin' CHECK(tool_source IN ('builtin', 'skill', 'mcp', 'plugin')),
  args_preview_json TEXT NOT NULL DEFAULT '{}',
  result_summary TEXT NOT NULL DEFAULT '',
  is_error INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

INSERT INTO generation_steps_v3 (
  id, run_id, step_index, call_id, kind, tool_name, tool_source,
  args_preview_json, result_summary, is_error, duration_ms, created_at
)
SELECT
  id, run_id, step_index, call_id, kind, tool_name, tool_source,
  args_preview_json, result_summary, is_error, duration_ms, created_at
FROM generation_steps;

DROP TABLE generation_steps;
ALTER TABLE generation_steps_v3 RENAME TO generation_steps;

CREATE INDEX IF NOT EXISTS idx_steps_run_order
  ON generation_steps(run_id, step_index ASC, created_at ASC);
`;

const MIGRATION_4_NEW_TABLES_SQL = `
CREATE INDEX IF NOT EXISTS idx_shares_status_featured
  ON shared_artifacts(status, featured DESC, updated_at DESC);

CREATE TABLE IF NOT EXISTS message_attachments (
  id TEXT PRIMARY KEY,
  owner_id TEXT NULL,
  session_id TEXT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  message_id TEXT NULL REFERENCES messages(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('image', 'text')),
  name TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  storage_path TEXT NULL,
  content_text TEXT NULL,
  width INTEGER NULL,
  height INTEGER NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_attachments_message
  ON message_attachments(message_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_attachments_session
  ON message_attachments(session_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_attachments_orphan
  ON message_attachments(created_at ASC) WHERE message_id IS NULL;

CREATE TABLE IF NOT EXISTS admin_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  ip_hash TEXT NOT NULL,
  user_agent TEXT NOT NULL DEFAULT '',
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires
  ON admin_sessions(expires_at);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  actor_type TEXT NOT NULL CHECK(actor_type IN ('admin', 'system', 'user')),
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NULL,
  target_id TEXT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  ip_hash TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created
  ON audit_logs(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_action_created
  ON audit_logs(action, created_at DESC);
`;

const MIGRATION_5_NEW_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NULL UNIQUE,
  email_verified INTEGER NOT NULL DEFAULT 0,
  email_verified_at INTEGER NULL,
  username TEXT NULL UNIQUE,
  display_name TEXT NOT NULL,
  bio TEXT NOT NULL DEFAULT '',
  avatar_path TEXT NULL,
  avatar_url TEXT NULL,
  password_hash TEXT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user', 'admin')),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'banned')),
  ban_reason TEXT NULL,
  banned_at INTEGER NULL,
  last_login_at INTEGER NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_status_created
  ON users(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_users_role_created
  ON users(role, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_users_created
  ON users(created_at DESC);

CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  ip_hash TEXT NOT NULL DEFAULT '',
  ip_preview TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  device_label TEXT NOT NULL DEFAULT '',
  last_active_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_user_active
  ON user_sessions(user_id, last_active_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_sessions_expires
  ON user_sessions(expires_at);

CREATE TABLE IF NOT EXISTS user_oauth_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK(provider IN ('github', 'google')),
  provider_user_id TEXT NOT NULL,
  provider_email TEXT NULL,
  provider_username TEXT NULL,
  provider_avatar_url TEXT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(provider, provider_user_id),
  UNIQUE(user_id, provider)
);

CREATE INDEX IF NOT EXISTS idx_user_oauth_user
  ON user_oauth_accounts(user_id);

CREATE TABLE IF NOT EXISTS email_verification_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK(purpose IN ('verify_email', 'reset_password')),
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  ip_hash TEXT NOT NULL DEFAULT '',
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_email_codes_lookup
  ON email_verification_codes(email, purpose, consumed_at, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_email_codes_expires
  ON email_verification_codes(expires_at);

CREATE INDEX IF NOT EXISTS idx_attachments_owner_created
  ON message_attachments(owner_id, created_at DESC);
`;

const MIGRATION_6_NEW_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS user_quotas (
  user_id TEXT PRIMARY KEY,
  daily_run_limit INTEGER NULL,
  daily_token_limit INTEGER NULL,
  note TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_daily_usage (
  owner_id TEXT NOT NULL,
  ymd TEXT NOT NULL,
  run_count INTEGER NOT NULL DEFAULT 0,
  byok_run_count INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, ymd)
);

CREATE INDEX IF NOT EXISTS idx_user_daily_usage_ymd
  ON user_daily_usage(ymd);

CREATE TABLE IF NOT EXISTS user_provider_configs (
  owner_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 0,
  config_json TEXT NOT NULL DEFAULT '{}',
  encrypted_secrets TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, provider_id)
);

CREATE INDEX IF NOT EXISTS idx_user_provider_configs_owner
  ON user_provider_configs(owner_id, is_active DESC, updated_at DESC);

CREATE TABLE IF NOT EXISTS user_byok_prefs (
  owner_id TEXT PRIMARY KEY,
  use_personal_key INTEGER NOT NULL DEFAULT 0,
  active_provider_id TEXT NULL,
  updated_at INTEGER NOT NULL
);
`;

const MIGRATION_7_NEW_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS share_likes (
  share_id TEXT NOT NULL REFERENCES shared_artifacts(id) ON DELETE CASCADE,
  actor_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (share_id, actor_key)
);

CREATE INDEX IF NOT EXISTS idx_share_likes_share
  ON share_likes(share_id);
`;

const MIGRATION_7_REBUILD_RUNS_SQL = `
DROP TABLE IF EXISTS generation_runs_v7;

CREATE TABLE generation_runs_v7 (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  message_id TEXT NULL,
  base_version_id TEXT NULL,
  result_version_id TEXT NULL,
  mode TEXT NOT NULL DEFAULT 'agent' CHECK(mode IN ('agent', 'fast', 'plan')),
  provider_id TEXT NOT NULL,
  model_name TEXT NOT NULL,
  active_skills_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK(status IN ('running', 'completed', 'aborted', 'error')),
  step_count INTEGER NOT NULL DEFAULT 0,
  tool_call_count INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cached_input_tokens INTEGER NOT NULL DEFAULT 0,
  is_byok INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  error_code TEXT NULL,
  error_message TEXT NULL,
  created_at INTEGER NOT NULL,
  finished_at INTEGER NULL
);

INSERT INTO generation_runs_v7 (
  id, session_id, message_id, base_version_id, result_version_id,
  mode, provider_id, model_name, active_skills_json, status,
  step_count, tool_call_count, input_tokens, output_tokens,
  cached_input_tokens, is_byok, duration_ms, error_code, error_message,
  created_at, finished_at
)
SELECT
  id, session_id, message_id, base_version_id, result_version_id,
  mode, provider_id, model_name, active_skills_json, status,
  step_count, tool_call_count, input_tokens, output_tokens,
  cached_input_tokens, is_byok, duration_ms, error_code, error_message,
  created_at, finished_at
FROM generation_runs;

DROP TABLE generation_runs;
ALTER TABLE generation_runs_v7 RENAME TO generation_runs;

CREATE INDEX IF NOT EXISTS idx_runs_session_created
  ON generation_runs(session_id, created_at DESC);
`;

const MIGRATION_10_REBUILD_SQL = `
DROP TABLE IF EXISTS skills_v10;

CREATE TABLE skills_v10 (
  id TEXT PRIMARY KEY,
  owner_id TEXT NULL,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  trigger_hint TEXT NOT NULL DEFAULT '',
  content_md TEXT NOT NULL,
  stacks_json TEXT NOT NULL DEFAULT '[]',
  tags_json TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL CHECK(source IN ('builtin', 'custom')),
  enabled INTEGER NOT NULL DEFAULT 1,
  files_json TEXT NOT NULL DEFAULT '[]',
  has_scripts INTEGER NOT NULL DEFAULT 0,
  storage_dir TEXT NULL,
  plugin_id TEXT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

INSERT INTO skills_v10 (
  id, owner_id, slug, name, description, trigger_hint, content_md,
  stacks_json, tags_json, source, enabled,
  files_json, has_scripts, storage_dir, plugin_id,
  created_at, updated_at
)
SELECT
  id, NULL, slug, name, description, trigger_hint, content_md,
  stacks_json, tags_json, source, enabled,
  files_json, has_scripts, storage_dir, plugin_id,
  created_at, updated_at
FROM skills;

DROP TABLE skills;
ALTER TABLE skills_v10 RENAME TO skills;

CREATE UNIQUE INDEX IF NOT EXISTS idx_skills_owner_slug
  ON skills(COALESCE(owner_id, ''), slug);
CREATE INDEX IF NOT EXISTS idx_skills_owner_enabled
  ON skills(owner_id, enabled, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_skills_enabled_source
  ON skills(enabled, source, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_skills_plugin
  ON skills(plugin_id);

DROP TABLE IF EXISTS mcp_servers_v10;

CREATE TABLE mcp_servers_v10 (
  id TEXT PRIMARY KEY,
  owner_id TEXT NULL,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  transport TEXT NOT NULL CHECK(transport IN ('streamable-http', 'sse', 'stdio')),
  endpoint_url TEXT NULL,
  command TEXT NULL,
  args_json TEXT NOT NULL DEFAULT '[]',
  headers_json TEXT NOT NULL DEFAULT '{}',
  encrypted_secrets TEXT NOT NULL DEFAULT '',
  approval_policy TEXT NOT NULL DEFAULT 'write_only' CHECK(approval_policy IN ('always', 'write_only', 'never')),
  enabled INTEGER NOT NULL DEFAULT 1,
  cached_tools_json TEXT NOT NULL DEFAULT '[]',
  last_status TEXT NOT NULL DEFAULT 'unknown' CHECK(last_status IN ('unknown', 'connected', 'error')),
  last_error TEXT NULL,
  last_checked_at INTEGER NULL,
  plugin_id TEXT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

INSERT INTO mcp_servers_v10 (
  id, owner_id, slug, name, description, transport, endpoint_url, command,
  args_json, headers_json, encrypted_secrets, approval_policy,
  enabled, cached_tools_json, last_status, last_error, last_checked_at,
  plugin_id, created_at, updated_at
)
SELECT
  id, NULL, slug, name, description, transport, endpoint_url, command,
  args_json, headers_json, encrypted_secrets, approval_policy,
  enabled, cached_tools_json, last_status, last_error, last_checked_at,
  plugin_id, created_at, updated_at
FROM mcp_servers;

DROP TABLE mcp_servers;
ALTER TABLE mcp_servers_v10 RENAME TO mcp_servers;

CREATE UNIQUE INDEX IF NOT EXISTS idx_mcp_owner_slug
  ON mcp_servers(COALESCE(owner_id, ''), slug);
CREATE INDEX IF NOT EXISTS idx_mcp_owner_enabled
  ON mcp_servers(owner_id, enabled, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_mcp_servers_enabled
  ON mcp_servers(enabled, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_mcp_servers_plugin
  ON mcp_servers(plugin_id);

DROP TABLE IF EXISTS generation_steps_v10;

CREATE TABLE generation_steps_v10 (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES generation_runs(id) ON DELETE CASCADE,
  step_index INTEGER NOT NULL,
  call_id TEXT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('tool_call', 'verify', 'fallback', 'approval', 'question')),
  tool_name TEXT NOT NULL,
  tool_source TEXT NOT NULL DEFAULT 'builtin' CHECK(tool_source IN ('builtin', 'skill', 'mcp', 'plugin')),
  args_preview_json TEXT NOT NULL DEFAULT '{}',
  result_summary TEXT NOT NULL DEFAULT '',
  is_error INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

INSERT INTO generation_steps_v10 (
  id, run_id, step_index, call_id, kind, tool_name, tool_source,
  args_preview_json, result_summary, is_error, duration_ms, created_at
)
SELECT
  id, run_id, step_index, call_id, kind, tool_name, tool_source,
  args_preview_json, result_summary, is_error, duration_ms, created_at
FROM generation_steps;

DROP TABLE generation_steps;
ALTER TABLE generation_steps_v10 RENAME TO generation_steps;

CREATE INDEX IF NOT EXISTS idx_steps_run_order
  ON generation_steps(run_id, step_index ASC, created_at ASC);
`;

function getTableColumns(db: DatabaseSync, tableName: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name?: unknown }>;
  const cols = new Set<string>();
  for (const row of rows) {
    if (typeof row.name === 'string') {
      cols.add(row.name);
    }
  }
  return cols;
}

function runMigrations(db: DatabaseSync): void {
  const existingRows = db
    .prepare('SELECT version FROM schema_migrations')
    .all() as Array<{ version?: unknown }>;
  const applied = new Set<number>(existingRows.map((r) => Number(r.version)));

  if (!applied.has(1)) {
    db.prepare(
      `INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (1, '001_m1_initial', ?)`,
    ).run(Date.now());
    applied.add(1);
  }

  if (!applied.has(2)) {
    withTransaction(db, () => {
      const sessionCols = getTableColumns(db, 'sessions');
      if (!sessionCols.has('owner_id')) {
        db.exec('ALTER TABLE sessions ADD COLUMN owner_id TEXT NULL;');
      }
      if (!sessionCols.has('forked_from_share_id')) {
        db.exec('ALTER TABLE sessions ADD COLUMN forked_from_share_id TEXT NULL;');
      }
      db.exec(
        'CREATE INDEX IF NOT EXISTS idx_sessions_owner_updated ON sessions(owner_id, updated_at DESC);',
      );

      const messageCols = getTableColumns(db, 'messages');
      if (!messageCols.has('run_id')) {
        db.exec('ALTER TABLE messages ADD COLUMN run_id TEXT NULL;');
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_messages_run ON messages(run_id);');

      db.exec(MIGRATION_2_NEW_TABLES_SQL);

      db.prepare(
        `INSERT INTO schema_migrations (version, name, applied_at) VALUES (2, '002_m2_1_agent_skills_shares', ?)`,
      ).run(Date.now());
    });
  }

  if (!applied.has(3)) {
    withTransaction(db, () => {
      const skillCols = getTableColumns(db, 'skills');
      if (!skillCols.has('files_json')) {
        db.exec("ALTER TABLE skills ADD COLUMN files_json TEXT NOT NULL DEFAULT '[]';");
      }
      if (!skillCols.has('has_scripts')) {
        db.exec('ALTER TABLE skills ADD COLUMN has_scripts INTEGER NOT NULL DEFAULT 0;');
      }
      if (!skillCols.has('storage_dir')) {
        db.exec('ALTER TABLE skills ADD COLUMN storage_dir TEXT NULL;');
      }
      if (!skillCols.has('plugin_id')) {
        db.exec('ALTER TABLE skills ADD COLUMN plugin_id TEXT NULL;');
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_skills_plugin ON skills(plugin_id);');

      db.exec(MIGRATION_3_REBUILD_STEPS_SQL);
      db.exec(MIGRATION_3_NEW_TABLES_SQL);

      db.prepare(
        `INSERT INTO schema_migrations (version, name, applied_at) VALUES (3, '003_m2_2_skill_bundles_mcp_marketplace', ?)`,
      ).run(Date.now());
    });
  }

  if (!applied.has(4)) {
    withTransaction(db, () => {
      const shareCols = getTableColumns(db, 'shared_artifacts');
      if (!shareCols.has('disable_reason')) {
        db.exec('ALTER TABLE shared_artifacts ADD COLUMN disable_reason TEXT NULL;');
      }
      if (!shareCols.has('featured')) {
        db.exec('ALTER TABLE shared_artifacts ADD COLUMN featured INTEGER NOT NULL DEFAULT 0;');
      }

      db.exec(MIGRATION_4_NEW_TABLES_SQL);

      db.prepare(
        `INSERT INTO schema_migrations (version, name, applied_at) VALUES (4, '004_m2_3_attachments_and_admin', ?)`,
      ).run(Date.now());
    });
  }

  if (!applied.has(5)) {
    withTransaction(db, () => {
      db.exec(MIGRATION_5_NEW_TABLES_SQL);

      db.prepare(
        `INSERT INTO schema_migrations (version, name, applied_at) VALUES (5, '005_m3_user_auth_and_oauth', ?)`,
      ).run(Date.now());
    });
  }

  if (!applied.has(6)) {
    withTransaction(db, () => {
      db.exec(MIGRATION_6_NEW_TABLES_SQL);

      const runCols = getTableColumns(db, 'generation_runs');
      if (!runCols.has('cached_input_tokens')) {
        db.exec('ALTER TABLE generation_runs ADD COLUMN cached_input_tokens INTEGER NOT NULL DEFAULT 0;');
      }
      if (!runCols.has('is_byok')) {
        db.exec('ALTER TABLE generation_runs ADD COLUMN is_byok INTEGER NOT NULL DEFAULT 0;');
      }

      db.prepare(
        `INSERT INTO schema_migrations (version, name, applied_at) VALUES (6, '006_m41_quotas_byok_and_ops', ?)`,
      ).run(Date.now());
    });
  }

  if (!applied.has(7)) {
    // SQLite 仅在事务外允许切换 foreign_keys；重建 generation_runs 扩展 mode 支持 'plan' 时避免级联误删 generation_steps
    db.exec('PRAGMA foreign_keys = OFF;');
    try {
      withTransaction(db, () => {
        const sessionCols = getTableColumns(db, 'sessions');
        if (!sessionCols.has('context_summary')) {
          db.exec("ALTER TABLE sessions ADD COLUMN context_summary TEXT NOT NULL DEFAULT '';");
        }
        if (!sessionCols.has('context_compacted_count')) {
          db.exec('ALTER TABLE sessions ADD COLUMN context_compacted_count INTEGER NOT NULL DEFAULT 0;');
        }
        if (!sessionCols.has('context_summary_updated_at')) {
          db.exec('ALTER TABLE sessions ADD COLUMN context_summary_updated_at INTEGER NULL;');
        }

        const shareCols = getTableColumns(db, 'shared_artifacts');
        if (!shareCols.has('explore_status')) {
          db.exec("ALTER TABLE shared_artifacts ADD COLUMN explore_status TEXT NOT NULL DEFAULT 'none';");
        }
        if (!shareCols.has('explore_category')) {
          db.exec("ALTER TABLE shared_artifacts ADD COLUMN explore_category TEXT NOT NULL DEFAULT 'other';");
        }
        if (!shareCols.has('explore_tags_json')) {
          db.exec("ALTER TABLE shared_artifacts ADD COLUMN explore_tags_json TEXT NOT NULL DEFAULT '[]';");
        }
        if (!shareCols.has('explore_reject_reason')) {
          db.exec('ALTER TABLE shared_artifacts ADD COLUMN explore_reject_reason TEXT NULL;');
        }
        if (!shareCols.has('like_count')) {
          db.exec('ALTER TABLE shared_artifacts ADD COLUMN like_count INTEGER NOT NULL DEFAULT 0;');
        }

        db.exec(
          'CREATE INDEX IF NOT EXISTS idx_shared_artifacts_explore ON shared_artifacts(explore_status, featured DESC, status, updated_at DESC);',
        );
        db.exec(MIGRATION_7_NEW_TABLES_SQL);
        db.exec(MIGRATION_7_REBUILD_RUNS_SQL);

        db.prepare(
          `INSERT INTO schema_migrations (version, name, applied_at) VALUES (7, '007_m42_plan_context_and_explore', ?)`,
        ).run(Date.now());
      });
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  if (!applied.has(8)) {
    withTransaction(db, () => {
      const runCols = getTableColumns(db, 'generation_runs');
      if (!runCols.has('stop_reason')) {
        db.exec('ALTER TABLE generation_runs ADD COLUMN stop_reason TEXT NULL;');
      }
      if (!runCols.has('continuation_count')) {
        db.exec(
          'ALTER TABLE generation_runs ADD COLUMN continuation_count INTEGER NOT NULL DEFAULT 0;',
        );
      }
      if (!runCols.has('parent_run_id')) {
        db.exec('ALTER TABLE generation_runs ADD COLUMN parent_run_id TEXT NULL;');
      }
      if (!runCols.has('checkpoint_json')) {
        db.exec('ALTER TABLE generation_runs ADD COLUMN checkpoint_json TEXT NULL;');
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_runs_parent ON generation_runs(parent_run_id);');

      db.prepare(
        `INSERT INTO schema_migrations (version, name, applied_at) VALUES (8, '008_m43_agent_continuation', ?)`,
      ).run(Date.now());
    });
  }

  if (!applied.has(9)) {
    withTransaction(db, () => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS file_blobs (
          content_hash TEXT PRIMARY KEY,
          content TEXT NOT NULL,
          byte_size INTEGER NOT NULL,
          created_at INTEGER NOT NULL
        );
      `);

      const vfCols = getTableColumns(db, 'version_files');
      if (!vfCols.has('blob_hash')) {
        db.exec(
          'ALTER TABLE version_files ADD COLUMN blob_hash TEXT NULL REFERENCES file_blobs(content_hash);',
        );
      }
      db.exec(
        'CREATE INDEX IF NOT EXISTS idx_version_files_blob_hash ON version_files(blob_hash);',
      );

      // 按 500 行分批将历史 version_files 内容按 SHA-256 原子去重迁移至 file_blobs，避免大库启动内存峰值
      const now = Date.now();
      const selectBatchStmt = db.prepare(
        'SELECT id, content FROM version_files WHERE blob_hash IS NULL LIMIT 500',
      );
      const insertBlobStmt = db.prepare(
        `INSERT OR IGNORE INTO file_blobs (content_hash, content, byte_size, created_at)
         VALUES (?, ?, ?, ?)`,
      );
      const linkRowStmt = db.prepare(
        `UPDATE version_files
         SET content = '', content_hash = ?, blob_hash = ?
         WHERE id = ?`,
      );
      while (true) {
        const legacyRows = selectBatchStmt.all() as Array<{ id: string; content: string }>;
        if (legacyRows.length === 0) {
          break;
        }
        for (const row of legacyRows) {
          const content = typeof row.content === 'string' ? row.content : String(row.content ?? '');
          const hash = crypto.createHash('sha256').update(content, 'utf8').digest('hex');
          const byteSize = Buffer.byteLength(content, 'utf8');
          insertBlobStmt.run(hash, content, byteSize, now);
          linkRowStmt.run(hash, hash, row.id);
        }
      }

      db.prepare(
        `INSERT INTO schema_migrations (version, name, applied_at) VALUES (9, '009_m44_file_blobs_dedup', ?)`,
      ).run(Date.now());
    });
  }

  if (!applied.has(10)) {
    // SQLite 仅在事务外允许切换 foreign_keys；重建 skills / mcp_servers / generation_steps 避免重建期间误触发外键检查
    db.exec('PRAGMA foreign_keys = OFF;');
    try {
      withTransaction(db, () => {
        db.exec(MIGRATION_10_REBUILD_SQL);
        db.prepare(
          `INSERT INTO schema_migrations (version, name, applied_at) VALUES (10, '010_v090_personal_capabilities_and_question_steps', ?)`,
        ).run(Date.now());
      });
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  if (!applied.has(11)) {
    withTransaction(db, () => {
      const providerCols = getTableColumns(db, 'provider_configs');
      if (!providerCols.has('is_custom')) {
        db.exec('ALTER TABLE provider_configs ADD COLUMN is_custom INTEGER NOT NULL DEFAULT 0;');
      }
      if (!providerCols.has('api_format')) {
        db.exec('ALTER TABLE provider_configs ADD COLUMN api_format TEXT NULL;');
      }
      if (!providerCols.has('display_name')) {
        db.exec('ALTER TABLE provider_configs ADD COLUMN display_name TEXT NULL;');
      }
      if (!providerCols.has('description')) {
        db.exec('ALTER TABLE provider_configs ADD COLUMN description TEXT NULL;');
      }
      db.prepare(
        `INSERT INTO schema_migrations (version, name, applied_at) VALUES (11, '011_v091_custom_platform_providers', ?)`,
      ).run(Date.now());
    });
  }

  if (!applied.has(12)) {
    withTransaction(db, () => {
      const providerCols = getTableColumns(db, 'provider_configs');
      if (!providerCols.has('enabled')) {
        db.exec('ALTER TABLE provider_configs ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;');
      }
      db.prepare(
        `INSERT INTO schema_migrations (version, name, applied_at) VALUES (12, '012_v021_provider_enabled', ?)`,
      ).run(Date.now());
    });
  }

  if (!applied.has(13)) {
    withTransaction(db, () => {
      db.prepare(
        `UPDATE skills
         SET enabled = 1, updated_at = ?
         WHERE source = 'builtin'
           AND owner_id IS NULL
           AND slug IN ('landing-narrative-blueprints', 'section-craft-patterns')`,
      ).run(Date.now());
      db.prepare(
        `INSERT INTO schema_migrations (version, name, applied_at) VALUES (13, '013_v022_enable_narrative_skills', ?)`,
      ).run(Date.now());
    });
  }

  if (!applied.has(14)) {
    withTransaction(db, () => {
      db.prepare(
        `UPDATE skills
         SET enabled = 1, updated_at = ?
         WHERE source = 'builtin'
           AND owner_id IS NULL
           AND slug = 'interactive-3d-and-canvas'`,
      ).run(Date.now());
      db.prepare(
        `INSERT INTO schema_migrations (version, name, applied_at) VALUES (14, '014_v024_enable_3d_canvas_skill', ?)`,
      ).run(Date.now());
    });
  }
}

export function initDatabase(customPath?: string): DatabaseSync {
  if (dbInstance && !customPath) {
    return dbInstance;
  }

  const dbPath = customPath ?? getDatabasePath();
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(BASE_SCHEMA_SQL);
  runMigrations(db);

  if (!customPath) {
    dbInstance = db;
  }
  return db;
}

export function getDb(): DatabaseSync {
  if (!dbInstance) {
    return initDatabase();
  }
  return dbInstance;
}

/**
 * 在单个 SQLite 写事务内原子执行回调，任何异常均自动回滚。
 */
export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // 忽略已回滚状态下的二次错误
    }
    throw error;
  }
}
