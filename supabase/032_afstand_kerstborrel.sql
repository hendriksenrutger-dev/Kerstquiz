-- =====================================================================
-- Kerstquiz – 032: knop op de afstandsbediening naar het eerste scherm (B&S Kerstborrel)
--
-- Uitvoeren: Supabase → SQL Editor → dit hele bestand plakken → Run.
-- Mag opnieuw worden uitgevoerd.
--
-- Nieuw:
--  * remote_commands: nieuwe opdracht 'home' (de tv toont het Kerstborrel-scherm;
--                    met ▶ gaat de tv terug naar waar de quiz was)
-- =====================================================================

alter table public.remote_commands drop constraint if exists remote_commands_action_check;
alter table public.remote_commands add constraint remote_commands_action_check
  check (action in ('next', 'prev', 'replay', 'egg', 'judged', 'home'));
