-- =====================================================================
-- Kerstquiz – 030: muziek bij de pauze (scherm "De antwoorden", na de laatste vraag)
--
-- Uitvoeren: Supabase → SQL Editor → dit hele bestand plakken → Run.
-- Mag opnieuw worden uitgevoerd.
--
-- Nieuw:
--  * settings.pause_music – Spotify-link die speelt op het tussenscherm "De antwoorden"
--    (tijd voor de wc en een drankje), en stopt zodra het eerste antwoord verschijnt
-- =====================================================================

alter table public.settings
  add column if not exists pause_music text;

alter table public.settings drop constraint if exists settings_pause_music_check;
alter table public.settings add constraint settings_pause_music_check
  check (pause_music is null or pause_music ~ '^https://open\.spotify\.com/');
