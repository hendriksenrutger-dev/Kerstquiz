-- =====================================================================
-- Kerstquiz – 026: slotfilmpje vóór de uitslag
--
-- Uitvoeren: Supabase → SQL Editor → dit hele bestand plakken → Run.
-- Mag opnieuw worden uitgevoerd.
--
-- Nieuw:
--  * settings.end_video_path – filmpje dat schermvullend speelt na het laatste antwoord, vóór de eindstand
--  * settings.end_video_end  – het slotfilmpje faadt uit en stopt hier (seconden)
-- =====================================================================

alter table public.settings
  add column if not exists end_video_path text;

alter table public.settings
  add column if not exists end_video_end integer check (end_video_end is null or end_video_end > 0);
