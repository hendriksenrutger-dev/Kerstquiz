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
--  * games.tv_screen          – welk welkomstscherm de tv toont ('borrel' of 'quiz'), voor de afstandsbediening
--  * remote_commands: nieuwe opdracht 'egg' (het geheim starten of stoppen vanaf de afstandsbediening)
-- =====================================================================

alter table public.settings
  add column if not exists egg_photo_path text;

alter table public.settings
  add column if not exists egg_sound_path text;

alter table public.settings
  add column if not exists egg_sound_start integer check (egg_sound_start is null or egg_sound_start >= 0);

alter table public.settings
  add column if not exists egg_sound_end integer check (egg_sound_end is null or egg_sound_end > 0);

alter table public.games
  add column if not exists tv_screen text check (tv_screen is null or tv_screen in ('borrel', 'quiz'));

alter table public.remote_commands drop constraint if exists remote_commands_action_check;
alter table public.remote_commands add constraint remote_commands_action_check
  check (action in ('next', 'prev', 'replay', 'egg'));
