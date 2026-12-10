# Kerstquiz B&S

Eigen pubquiz-app voor de kerst. Zie [SPEC.md](SPEC.md) voor de volledige specificatie.

- `#tv` – beginscherm van de quizmaster (start quiz, verder met spel, linkje naar beheer) en het grote scherm (iPad)
- `#speler` – telefoon van de spelers (standaard)
- `#beheer` – vragen beheren, spel starten (iPad of iPhone)
- `#beheer?scherm=boom` – snel een kerstboom toevoegen (iPhone)
- `#beheer?scherm=nummer` – snel een nummer (Spotify-link) toevoegen

## Opzet

1. Supabase → SQL Editor: voer `supabase/schema.sql` uit, daarna `supabase/002_beheer.sql`, `supabase/003_muziek.sql`, `supabase/004_extra.sql`, `supabase/005_muziek_start_einde.sql`, `supabase/006_antwoordfoto.sql`, `supabase/007_gif.sql`, `supabase/008_antwoordnummer.sql`, `supabase/009_schrik.sql`, `supabase/010_schrikvraag.sql`, `supabase/011_filmpje.sql`, `supabase/012_schrikvraag_tekst.sql`, `supabase/013_antwoord_alleen_foto.sql`, `supabase/014_alleen_geluid.sql`, `supabase/015_onthullen_intro.sql`, `supabase/016_snelsten.sql`, `supabase/017_antwoordfoto_onthullen.sql`, `supabase/018_geluid_achterstevoren.sql`, `supabase/019_aftellen.sql`, `supabase/020_afstandsbediening.sql`, `supabase/021_afstand_herhalen.sql`, `supabase/022_beginpunt.sql`, `supabase/023_aftellen_bpm.sql`, `supabase/024_vraag_aan_uit.sql`, `supabase/025_filmpje_uitfaden.sql`, `supabase/026_slotfilmpje.sql`, `supabase/027_grap.sql`, `supabase/028_kerstbol_geheim.sql`, `supabase/029_score_en_beoordelen.sql`, `supabase/030_pauzemuziek.sql`, `supabase/031_pauzefoto.sql`, `supabase/032_afstand_kerstborrel.sql`, `supabase/033_vluchtkaart.sql` en `supabase/034_vluchtplaatsen.sql`.
2. Voor testen: voer `supabase/test_vragen.sql` uit (5 meerkeuzevragen) en eventueel
   `supabase/test_vragen_open_schatting.sql` (een open vraag en een schatting).
3. Supabase → Authentication → Users → *Add user*: maak het beheerdersaccount aan
   (e-mail + wachtwoord, "Auto Confirm User" aan). Zet onder Authentication →
   Sign In / Providers "Allow new users to sign up" uit.
4. De Supabase-URL en publishable key staan in `config.js`.

Geen build-stap: GitHub Pages serveert de bestanden direct.
Foto's van kerstbomen komen alleen in de privé Supabase-bucket `fotos`, nooit in deze repo.

## Tests

De puntentelling (`js/scoring.js`) heeft tests: `node tests/scoring.test.mjs`.

## Testquiz

In beheer start de knop **Test** een apart spel met 30 testspelers die zelf willekeurig antwoorden.
Gebruik voor de echte avond "Start quiz op dit scherm" of "Start nieuwe quiz".

## Nieuwe versie uitbrengen

Verhoog het versienummer op vier plekken, zodat browsers meteen de nieuwe bestanden laden:
`version.txt`, `APP_VERSION` in `js/common.js`, de `?v=…` in `index.html` en de `?v=…` in alle `import`-regels in `js/`.
De app vergelijkt bij het laden zijn eigen versie met `version.txt` en herlaadt zichzelf als er een nieuwere online staat.

Staat een nieuwe versie na het mergen niet online? Kijk bij **Actions** of er een nieuwe run van
"pages build and deployment" is gestart. Zo niet, dan start een volgende merge naar `main` het opnieuw.
