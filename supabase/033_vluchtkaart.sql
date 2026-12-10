-- =====================================================================
-- Kerstquiz – 033: "Vlucht over de kaart" bij het antwoord
--
-- Uitvoeren: Supabase → SQL Editor → dit hele bestand plakken → Run.
-- Mag opnieuw worden uitgevoerd.
--
-- Nieuw:
--  * question_answers.answer_reveal_effect mag nu ook 'vlucht' zijn: bij het antwoord
--    vliegt een vliegtuigje vanaf Den Haag langs de antwoorden (plaatsen), met de afstand
--    tot Den Haag bij elke plaats. Werkt bij meerkeuzevragen waarvan de antwoorden plaatsen zijn.
-- =====================================================================

alter table public.question_answers drop constraint if exists question_answers_reveal_check;
alter table public.question_answers drop constraint if exists question_answers_answer_reveal_effect_check;
alter table public.question_answers add constraint question_answers_reveal_check
  check (answer_reveal_effect is null or answer_reveal_effect in ('vervagen', 'inzoomen', 'puzzel', 'vlucht'));
