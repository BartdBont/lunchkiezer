ALTER TABLE rounds ADD COLUMN decided_in_runoff INTEGER NOT NULL DEFAULT 0 CHECK (decided_in_runoff IN (0, 1));

CREATE TABLE lunch_days (
  team_id TEXT NOT NULL REFERENCES teams(id),
  day INTEGER NOT NULL CHECK (day BETWEEN 1 AND 7),
  PRIMARY KEY (team_id, day)
);

CREATE TABLE finalists (
  round_id TEXT NOT NULL,
  place_id TEXT NOT NULL,
  PRIMARY KEY (round_id, place_id),
  FOREIGN KEY (round_id, place_id) REFERENCES places(round_id, id)
);

INSERT INTO finalists (round_id, place_id)
SELECT v.round_id, v.place_id FROM votes v JOIN rounds r ON r.id = v.round_id
WHERE r.phase = 'tie'
GROUP BY v.round_id, v.place_id
HAVING COUNT(*) = (SELECT MAX(n) FROM (SELECT COUNT(*) AS n FROM votes WHERE round_id = v.round_id GROUP BY place_id));

CREATE TRIGGER freeze_finalists AFTER UPDATE OF phase ON rounds
WHEN OLD.phase = 'open' AND NEW.phase = 'tie'
BEGIN
  INSERT INTO finalists (round_id, place_id)
  SELECT round_id, place_id FROM votes WHERE round_id = NEW.id
  GROUP BY round_id, place_id
  HAVING COUNT(*) = (SELECT MAX(n) FROM (SELECT COUNT(*) AS n FROM votes WHERE round_id = NEW.id GROUP BY place_id));
END;
