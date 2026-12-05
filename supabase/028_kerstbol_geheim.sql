-- =====================================================================
-- Kerstquiz – 028: geheim in de kerstbol (welkomstscherm)
--
-- Uitvoeren: Supabase → SQL Editor → dit hele bestand plakken → Run.
-- Mag opnieuw worden uitgevoerd.
--
-- Nieuw:
--  * settings.egg_photo_path  – foto die in de kerstbol verschijnt als je 1 seconde op de bol drukt
--  * settings.egg_sound_path  – geluid (of filmpje, alleen het geluid telt) dat daarbij speelt
--  * settings.egg_sound_start – beginpunt in het geluid (seconden)
--  * settings.egg_sound_end   – eindpunt in het geluid (seconden); leeg = tot het einde
-- =====================================================================

alter table public.settings
  add column if not exists egg_photo_path text;

alter table public.settings
  add column if not exists egg_sound_path text;

alter table public.settings
  add column if not exists egg_sound_start integer check (egg_sound_start is null or egg_sound_start >= 0);

alter table public.settings
  add column if not exists egg_sound_end integer check (egg_sound_end is null or egg_sound_end > 0);
