# Mijn Loopschema

Persoonlijke hardloopschema-webapp, gemaakt als goedkoper en persoonlijker alternatief voor Runna.
Werkt op laptop en telefoon (installeerbaar als app), en stuurt trainingen naar je Garmin via intervals.icu.

## Wat het doet
- **Schema op maat** op basis van leeftijd, lengte, ervaring, huidig niveau (recente tijd of rustig tempo),
  weekvolume, doel (5 km t/m marathon, of "fitter worden"), wedstrijddatum of aantal weken en je loopdagen.
- **Tempo's volgens de VDOT-methode** (Jack Daniels): rustig, duurloop, marathon, drempel, interval, snelheid, plus je doel-wedstrijdtempo.
  Tempo's schuiven mee met je verwachte vooruitgang.
- **Gat tussen rustig en snel** instelbaar met een schuifbalk (bij Tempo's), voor lopers met een kleiner of groter tempobereik.
- **Periodisering**: basis → opbouw → specifiek → taper, met herstelweken (elke 3e week vanaf 40 jaar of voor beginners, anders elke 4e).
- **Afwezige weken** (bijv. oefening): vooraf in te plannen. Geen trainingen in die periode; daarna een terugkeerweek met minder volume,
  geen zware trainingen en iets rustigere tempo's afhankelijk van hoe lang je weg was. Ook "beperkte" weken (een paar losse loopjes) kunnen.
- **Garmin**: met één klik gaan trainingen als gestructureerde workouts (met tempodoelen) naar intervals.icu → Garmin Connect → je horloge.
  Gelopen runs komen automatisch terug en worden aan de geplande training gekoppeld.
- **Bijstellen**: pas de komende weken aan op wat je echt gelopen hebt.
- **Automatisch meegroeien**: loop je steeds sneller dan het schema zonder dat het te zwaar is, dan gaan je tempo's vanzelf omhoog (uit te zetten bij Tempo's).
- **Coach**: per training geef je aan hoe het voelde (makkelijk/goed/te zwaar + RPE). De app signaleert te snelle rustige lopen,
  gemiste trainingen, onverwachte pauzes en te veel kilometers, en stelt na een snelle wedstrijd of parkrun voor je tempo's aan te passen.
- **Statistieken**: kilometers gepland vs. gelopen, VDOT-verloop, tempo van rustige lopen, intensiteitsverdeling (80/20), logboek.
- **Kracht & mobiliteit**: 0–3 krachttrainingen per week (per fase anders), mobiliteit na de duurloop, circuit zonder materiaal tijdens afwezigheid.
- **Oefenwedstrijden** in het schema, met lichtere trainingen eromheen.
- **Wedstrijdplan** met doorkomsttijden per kilometer (negatieve split of gelijkmatig).
- **Voorkeuren**: ambitieniveau, maximaal aantal km per week, maximale duurloop, aantal zware trainingen, herstelweekritme.
- **Niet fit?** Maak een training met één klik lichter, of wissel trainingen binnen de week.
- **Garmin-opties**: rustige lopen op hartslag (zone 2) of op tempo; krachttrainingen optioneel ook naar Garmin; export naar je agenda (.ics).
- **Verplaatsen, overslaan, notities, afvinken** per training.
- **Laptop ↔ telefoon**: instellingen worden als notitie in je intervals.icu-agenda bewaard, zodat je ze op een ander apparaat kunt ophalen.

## Garmin-koppeling instellen
1. Gratis account op https://intervals.icu.
2. Settings → Connections → Garmin Connect koppelen en **Upload planned workouts** aanzetten.
3. Settings → helemaal onderaan **Developer Settings**: Athlete ID kopiëren en een API key maken.
4. In de app: tabblad **Garmin**, invullen, testen, en **Drempeltempo instellen** klikken
   (zonder drempeltempo komen tempodoelen niet goed op het horloge).

Krijg je een verbindingsfout (CORS)? Zet dan de gratis proxy in `worker/proxy.js` op Cloudflare Workers en vul de URL in onder *Geavanceerd*.

## Delen met anderen
Stuur nieuwe gebruikers de link naar `welkom.html`: https://tomvandoorn613.github.io/hardloop-app/welkom.html.
Die pagina legt uit hoe je de app installeert, een schema maakt en je Garmin koppelt.

## Techniek
- Statische site, geen build-stap: HTML + CSS + JavaScript-modules. Hosting via GitHub Pages.
- Gegevens staan in `localStorage` van je browser. De API key gaat alleen naar intervals.icu (of je eigen proxy).
- `js/vdot.js`: VDOT-formules en tempozones · `js/plan.js`: schema-generator · `js/workouts.js`: trainingsvormen ·
  `js/intervals.js`: intervals.icu-API en workouttekst · `js/app.js`: interface.
- `js/feedback.js`: feedback na een gelopen run (tempo per blok, hartslag, opbouw, vooruitgang).
- `js/adapt.js`: coach en statistieken · `js/extras.js`: kracht- en mobiliteitsoefeningen.
- Tests: `npm test` (o.a. 3.000 willekeurige profielen die op veiligheidsregels worden gecontroleerd).

## Lokaal draaien
```
python3 -m http.server 8080
```
en open http://localhost:8080.

## Disclaimer
Dit is geen medisch advies. Bouw rustig op en stop bij pijn.

## Ontwerp

Kleur betekent inspanning: alleen trainingen hebben kleur (`--z-*` voor balkjes en stippen, `--f-*` voor vlakken met tekst, in `css/style.css`). Knoppen, lijnen en grafieken blijven neutraal. Lettertypen: Sofia Sans en Sofia Sans Extra Condensed (OFL, in `fonts/`).
