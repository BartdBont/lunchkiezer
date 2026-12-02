CREATE TABLE team_creations (
  operation_id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL UNIQUE REFERENCES teams(id)
);

CREATE TABLE team_credentials (
  team_id TEXT NOT NULL REFERENCES teams(id),
  role TEXT NOT NULL CHECK (role IN ('team', 'admin')),
  token_hash TEXT NOT NULL UNIQUE,
  iv TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  PRIMARY KEY (team_id, role)
);

CREATE TABLE credential_key_check (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  iv TEXT NOT NULL,
  ciphertext TEXT NOT NULL
);
