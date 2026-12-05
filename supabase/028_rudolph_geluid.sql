-- =====================================================================
-- Kerstquiz – 028: eigen geluid bij Rudolph (de vlucht recht op de kijker af)
--
-- Uitvoeren: Supabase → SQL Editor → dit hele bestand plakken → Run.
-- Mag opnieuw worden uitgevoerd.
--
-- Nieuw:
--  * settings.zoom_sound_path  – geluid (of filmpje, alleen het geluid telt) dat klinkt als Rudolph op je af komt
--  * settings.zoom_sound_start – beginpunt in het bestand (seconden)
--  * settings.zoom_sound_end   – eindpunt in het bestand (seconden); leeg = tot het einde
-- =====================================================================

alter table public.settings
  add column if not exists zoom_sound_path text;

alter table public.settings
  add column if not exists zoom_sound_start integer check (zoom_sound_start is null or zoom_sound_start >= 0);

alter table public.settings
  add column if not exists zoom_sound_end integer check (zoom_sound_end is null or zoom_sound_end > 0);
