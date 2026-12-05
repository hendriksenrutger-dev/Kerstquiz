-- =====================================================================
-- Kerstquiz – 031: foto op het pauzescherm "De antwoorden"
--
-- Uitvoeren: Supabase → SQL Editor → dit hele bestand plakken → Run.
-- Mag opnieuw worden uitgevoerd.
--
-- Nieuw:
--  * settings.pause_photo_path – foto (in de bucket 'fotos') op het tussenscherm "De antwoorden"
-- =====================================================================

alter table public.settings
  add column if not exists pause_photo_path text;
