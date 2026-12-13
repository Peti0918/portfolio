-- Fiókrendszer (III. fázis). Az e-mail címet nem tároljuk olvashatóan: titkosítva (email_enc) és
-- vak indexként (email_idx, HMAC). Jelszó helyett Argon2id hash, munkamenet-token helyett annak SHA-256 hashe.

CREATE TABLE users (
  id                  INTEGER PRIMARY KEY,
  email_enc           BLOB    NOT NULL,          -- AES-256-GCM: IV | titkosított cím | címke
  email_idx           BLOB    NOT NULL UNIQUE,   -- HMAC(normalizált cím): ezzel keresünk
  nickname            TEXT    NOT NULL,          -- ahogy a játékos megadta
  nickname_key        TEXT    NOT NULL UNIQUE,   -- NFC + kisbetűs változat (az egyediséghez)
  pw_hash             TEXT    NOT NULL,          -- $argon2id$v=19$m=…,t=…,p=…$só$hash
  flagged             INTEGER NOT NULL DEFAULT 0,
  created_at          INTEGER NOT NULL,          -- ms
  nickname_changed_at INTEGER,
  pw_changed_at       INTEGER NOT NULL
);

CREATE TABLE sessions (
  token_hash  BLOB    PRIMARY KEY,               -- SHA-256(süti értéke): a nyers token csak a böngészőben van
  user_id     INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);

-- Ellenőrző kódok (regisztráció, jelszó-visszaállítás). Címenként és célonként legfeljebb egy él.
CREATE TABLE codes (
  email_idx   BLOB    NOT NULL,
  purpose     TEXT    NOT NULL,                  -- register | reset
  code_hash   BLOB    NOT NULL,                  -- HMAC(pepper, cél:kód)
  email_enc   BLOB,                              -- regisztrációnál: a cím, hogy a fiók létrehozásakor meglegyen
  attempts    INTEGER NOT NULL DEFAULT 0,
  ticket_hash BLOB    UNIQUE,                    -- regisztrációnál: a helyes kód után kiadott jegy hashe
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  PRIMARY KEY (email_idx, purpose)
);

-- Napi levélkeret: egy sor = egy nap (UTC), hány levél ment ki
CREATE TABLE email_budget (
  day   TEXT    PRIMARY KEY,                     -- 2026-12-13
  count INTEGER NOT NULL
);

-- A futások a fiókhoz kötődnek (a runs.user_id az 0001-ben már megvan). A fiók törlésekor a futásait
-- a kód törli, ugyanabban a kötegben (batch), mint a fiókot.
CREATE INDEX runs_user ON runs (user_id);
