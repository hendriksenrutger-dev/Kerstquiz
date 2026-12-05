-- =====================================================================
-- Kerstquiz – 029: eigen score op de telefoons + antwoorden beoordelen op de afstandsbediening
--
-- Uitvoeren: Supabase → SQL Editor → dit hele bestand plakken → Run.
-- Mag opnieuw worden uitgevoerd.
--
-- Nieuw:
--  * games.ranking – eindstand (naam, punten, plaats) die de tv bij de uitslag klaarzet,
--                    zodat elke speler op zijn telefoon zijn eigen score en plaats ziet
--  * remote_commands: nieuwe opdracht 'judged' (de afstandsbediening heeft een ingezonden
--                    antwoord goed/fout gezet; de tv werkt het scherm bij)
-- =====================================================================

alter table public.games
  add column if not exists ranking jsonb;

alter table public.remote_commands drop constraint if exists remote_commands_action_check;
alter table public.remote_commands add constraint remote_commands_action_check
  check (action in ('next', 'prev', 'replay', 'egg', 'judged'));
