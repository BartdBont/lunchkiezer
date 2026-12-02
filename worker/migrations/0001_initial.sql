CREATE TABLE teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
);

INSERT INTO teams (id, name) VALUES ('online-concepts', 'Online Concepts');

CREATE TABLE rounds (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams(id),
  date TEXT NOT NULL,
  starter_key_hash TEXT NOT NULL,
  phase TEXT NOT NULL DEFAULT 'open' CHECK (phase IN ('open', 'tie', 'result')),
  winner_id TEXT,
  decided_by_starter INTEGER NOT NULL DEFAULT 0 CHECK (decided_by_starter IN (0, 1)),
  UNIQUE (team_id, date)
);

CREATE TABLE participants (
  round_id TEXT NOT NULL REFERENCES rounds(id),
  key_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (round_id, key_hash)
);

CREATE TABLE places (
  round_id TEXT NOT NULL REFERENCES rounds(id),
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (round_id, id)
);

CREATE TABLE votes (
  round_id TEXT NOT NULL,
  participant_key_hash TEXT NOT NULL,
  place_id TEXT NOT NULL,
  PRIMARY KEY (round_id, participant_key_hash),
  FOREIGN KEY (round_id, participant_key_hash) REFERENCES participants(round_id, key_hash),
  FOREIGN KEY (round_id, place_id) REFERENCES places(round_id, id)
);
