---
title: "Snake Game"
summary: "A klasszikus Snake Java Swinggel, egyjátékos és helyi 1v1 móddal. Az objektumorientált felépítésben a közös játéklogika egy absztrakt ősosztályban van."
tags: ["Java", "Swing"]
status: "kész"
github: "https://github.com/Peti0918/SnakeGame"
order: 3
---

## Miről szól?

Egyetemi projekt 2024 őszéről, a Programozás 3 tárgyhoz: a jól ismert Snake játék asztali alkalmazásként. A kígyót a billentyűzettel irányítod, minden megevett étellel egy elemmel hosszabb lesz, és a játék akkor ér véget, ha falnak vagy egy kígyónak ütközöl.

## Funkciók

- **Menü:** egyjátékos mód, ranglista, 1v1 mód, kilépés
- **Egyjátékos mód** névvel és pontszámmal
- **1v1 mód egy gépen:** az egyik játékos a **WASD**, a másik a **nyilak** segítségével irányít. A játék végén a hosszabb kígyó nyer, egyenlő hossznál döntetlen.
- **Ranglista** megjelenítése a menüből

## Hogyan épül fel?

```text
BaseSnakeGame   (absztrakt ősosztály: pálya, étel, játékciklus, rajzolás váza)
├── SoloGame        egy kígyó, pontszám
└── TwoPlayerGame   két kígyó (belső Snake osztály), győztes kiválasztása
Menu            menüablak és ranglista
```

- **Öröklődés:** a két játékmódban közös részeket (rács, étel elhelyezése, ütközésvizsgálat, a 100 ms-os `Timer` játékciklus) a `BaseSnakeGame` absztrakt osztály tartalmazza. A játékmódoknak csak a saját részüket kell megírniuk.
- **Sablonfüggvény (template method):** a `paintComponent` mindig ugyanabban a sorrendben rajzol: rács, étel, majd a `drawGame()`. Ez utóbbi absztrakt, és minden játékmód a maga módján valósítja meg.
- **Mozgás:** minden lépésnél a test minden eleme az előtte lévő helyére lép, a fej pedig a sebességvektorral mozdul, így „húzza” maga után a testet. A kígyó nem fordulhat közvetlenül visszafelé.
- **Laza csatolás a menüben:** a `Menu` nem tudja, hogyan indul egy játék. Kívülről kap egy `ActionListener`-t (`setSoloGameListener`, `setTwoPlayerGameListener`), és gombnyomáskor ezt hívja meg.

## Amit ma másképp csinálnék

Két év távlatából már látom a kód gyenge pontjait. Ezekkel kezdődik majd a továbbfejlesztés:

- **A ranglista csak olvas:** a menü megjeleníti a `leaderboard.txt` tartalmát, de a játék végén az eredmény nem kerül bele a fájlba. Ráadásul ez egy egyszerű szöveges fájl. Ma strukturált formátumot (JSON) vagy adatbázist használnék.
- **1v1 módban a kígyók átmennek egymás testén:** a program csak a saját test és a két fej ütközését vizsgálja. A győztest is csak a hossz dönti el, az nem, hogy ki ütközött.
- **Gyors gombnyomásnál a kígyó megfordulhat önmagába:** ha egy lépésen belül két irányt is lenyomsz, a visszafordulás tilalmát ki lehet játszani. A megoldás: lépésenként csak egy irányváltás.
- **Az étel a kígyó testén is megjelenhet**, mert a helye teljesen véletlenszerű.

## Továbbfejlesztési terv

- A fenti hibák javítása
- **Online ranglista:** a helyi fájl helyett ugyanazt a ranglista API-t használná, mint a böngészős Torony játékom, így a két játék egy közös backendet kapna
