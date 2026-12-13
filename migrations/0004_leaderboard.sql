-- 11. lépés és V. fázis: ranglista.

-- Fiókonként a legjobb elfogadott futás. Ebből olvas a ranglista (gyors: egy index, nem kell
-- a runs táblán csoportosítani). Beküldéskor egyetlen UPSERT frissíti, csak ha az új pont nagyobb.
CREATE TABLE best_scores (
  user_id     INTEGER PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  run_id      INTEGER NOT NULL,
  score       INTEGER NOT NULL,
  achieved_at INTEGER NOT NULL                -- ms; azonos pontnál az előbb elért áll elöl
);
CREATE INDEX best_scores_rank ON best_scores (score DESC, achieved_at ASC);

-- "Szerintem ez hiba": a játékos jelezheti, ha szerinte tévesen utasítottuk el a futását (D8)
ALTER TABLE runs ADD COLUMN reported_at INTEGER;
