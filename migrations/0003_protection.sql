-- IV. fázis: védelem.

-- Sikertelen belépések címenként (a vak index szerint, akár létezik a fiók, akár nem: így ez sem
-- árulja el, kinek van fiókja). 3 hiba után Turnstile kell, 10 után egyre hosszabb várakozás.
CREATE TABLE login_failures (
  email_idx      BLOB    PRIMARY KEY,
  failures       INTEGER NOT NULL,
  last_failed_at INTEGER NOT NULL
);

-- Heurisztikák: a gyanús futást megjelöljük, de nem utasítjuk el (lásd worker/heuristics.ts)
ALTER TABLE runs ADD COLUMN flags TEXT;  -- vesszővel elválasztott jelzések, pl. "faster_than_real_time"
ALTER TABLE runs ADD COLUMN stats TEXT;  -- JSON: a bemenet statisztikái (a küszöbök hangolásához)
