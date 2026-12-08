---
title: "Műholdas kvantumkommunikációs szimulátor"
summary: "Python szimulátor műholdas kvantumkulcs-szétosztó (QKD) hálózatokhoz: pályaszámítás, időben változó hálózati gráf és végpontok közötti kulcskapacitás."
tags: ["Python", "Skyfield", "NetworkX", "Matplotlib"]
status: "kész"
github: "https://github.com/Peti0918/SatelliteCommunication"
order: 1
---

## Miről szól?

A kvantumkulcs-szétosztás (QKD) segítségével két fél úgy tud közös titkos kulcsot létrehozni, hogy egy lehallgatás fizikailag észrevehető. Földi optikai szálon ez csak néhány száz kilométeren működik, ezért nagy távolságra **műholdakon keresztül** kell továbbítani.

Ez a program egy ilyen **műholdas QKD hálózatot szimulál**: kiszámolja, mikor melyik műhold látja egymást és a földi állomásokat, mekkora kulcsráta érhető el az egyes kapcsolatokon, és hogy ebből mekkora kulcsmennyiséget lehet két város (pl. Bécs és Peking) között végpontról végpontra eljuttatni.

## Funkciók

- **Pályaszámítás** valódi műholdadatokból (TLE, CelesTrak) a Skyfield könyvtárral
- **Láthatóság** a műholdak és a földi állomások között, **nappal/éjszaka modellel** (a QKD lefelé irányuló kapcsolata alapból csak éjszaka működik)
- **Vektorizált** műhold–műhold (ISL) rálátás-számítás
- Egyszerűsített **optikai kapcsolatmodell** és összefonódáson alapuló **kulcsráta-modell** (QBER, SKR, ESKR, μ-optimalizálás)
- **Időben változó hálózati gráfok** (NetworkX), az élek táblázata konfiguráció szerinti **cache-sel**
- **Végponttól végpontig tartó kapacitás:** max-flow / min-cut párokra, és **többtermékes folyam** (lineáris programozás) a teljes hálózatra
- **Interaktív felület** Matplotlibbel: 2D térkép, hálózati topológia, elevációs és kulcsráta-görbék

## Felépítés

A kód modulokra van bontva, minden modulnak egy feladata van:

```text
qkdsim/
  orbit.py       pályák, időrács, geometria
  sun.py         a Nap magassága (nappal / éjszaka)
  isl.py         műhold–műhold rálátás és távolság
  link.py        optikai kapcsolatmodell
  keyrate.py     kulcsráta-modell
  network.py     éltáblázat, cache, gráf-pillanatképek
  routing.py     max-flow, többtermékes folyam, útkeresés
  simulation.py  run_simulation(config) -> SimulationResult
  ui/            Matplotlib alkalmazás
```

A szimuláció paramétereit (konstelláció, műholdak száma, időablak, földi állomások, modellparaméterek) egyetlen konfigurációs fájlban lehet megadni.



## Mi volt a legnehezebb?

Bár csak egy nap volt a szimulációm időtartama, így is rengeteg adatot kellett feldolgozni.
Gondoljunk csak bele egy 50 műholdas konstelláció 6 földi állomással kommunikál.
Ez percenként 50*6=300 műhold-földi állomás kapcsolat és 50*50/2 műhold-műhold kapcsolatot jelent.
Egyetlen napra ez közel 2,2 millió kapcsolatvizsgálatot jelent.
Ezekből az adatokból időben változó hálózati gráfot építettem. Például Budapest és N’Djamena között is meg tudtam vizsgálni, mikor áll rendelkezésre műholdas útvonal, és melyik szakasz korlátozza a kulcsmegosztás sebességét.

## Amit tanultam

Ez volt az első nagyobb projektem pythonban.
A nyelvi nehézségeken túl megismerkedtem számos python könyvtárral,
mint a Skyfield ami a műholdas adatok feldolgozásához kellett és a NetworkX,
ami segített feldolgozni az egyes kapcsolatokat és a gráfos megjelenítéshez is hozzájárult.
