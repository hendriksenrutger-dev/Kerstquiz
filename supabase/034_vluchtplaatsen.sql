-- Vluchtkaart met namen als antwoorden: per antwoord de plaats (in dezelfde volgorde als de antwoorden).
-- Staat alleen bij het antwoord (question_answers), dus telefoons zien de plaatsen niet.
alter table public.question_answers add column if not exists flight_places text[];
