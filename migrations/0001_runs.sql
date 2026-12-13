-- A beküldött futások. Egy sor = egy seed-token felhasználása.
-- A nonce egyedi: ugyanazzal a tokennel nem lehet kétszer beküldeni (még elutasított futás után sem).
CREATE TABLE runs (
  id            INTEGER PRIMARY KEY,
  nonce         BLOB    NOT NULL UNIQUE,
  user_id       INTEGER,                  -- a III. fázisban: a fiók (most még névtelen)
  seed          INTEGER NOT NULL,
  status        TEXT    NOT NULL,         -- pending | accepted | rejected
  score         INTEGER,
  ticks         INTEGER,
  replay        BLOB,                     -- a felvétel (a teljes ellenőrzéshez és a hibakereséshez)
  reject_reason TEXT,
  issued_at     INTEGER NOT NULL,         -- a token kiadása (ms)
  created_at    INTEGER NOT NULL          -- a beküldés (ms)
);

CREATE INDEX runs_score ON runs (status, score DESC);
