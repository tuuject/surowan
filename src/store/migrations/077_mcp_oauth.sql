CREATE TABLE mcp_oauth_clients (
  id INTEGER PRIMARY KEY,
  client_id TEXT NOT NULL UNIQUE,
  client_name TEXT NOT NULL CHECK (length(client_name) BETWEEN 1 AND 200),
  redirect_uris_json TEXT NOT NULL CHECK (json_valid(redirect_uris_json)),
  token_endpoint_auth_method TEXT NOT NULL CHECK (token_endpoint_auth_method = 'none'),
  registration TEXT NOT NULL CHECK (registration IN ('cimd', 'dcr')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE mcp_oauth_codes (
  id INTEGER PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  client_id TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  resource TEXT NOT NULL,
  scope TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('read', 'read_write', 'read_paid', 'all')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  grant_id INTEGER REFERENCES mcp_oauth_grants(id) ON DELETE CASCADE
) STRICT;
CREATE INDEX mcp_oauth_codes_expiry_idx ON mcp_oauth_codes(expires_at);

CREATE TABLE mcp_oauth_grants (
  id INTEGER PRIMARY KEY,
  client_id TEXT NOT NULL,
  client_name TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('read', 'read_write', 'read_paid', 'all')),
  scope TEXT NOT NULL,
  resource TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
) STRICT;
CREATE INDEX mcp_oauth_grants_client_idx ON mcp_oauth_grants(client_id);

CREATE TABLE mcp_oauth_tokens (
  id INTEGER PRIMARY KEY,
  grant_id INTEGER NOT NULL REFERENCES mcp_oauth_grants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
) STRICT;
CREATE INDEX mcp_oauth_tokens_grant_idx ON mcp_oauth_tokens(grant_id);
CREATE INDEX mcp_oauth_tokens_expiry_idx ON mcp_oauth_tokens(expires_at);
