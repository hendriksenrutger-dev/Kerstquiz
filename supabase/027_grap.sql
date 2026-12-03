-- =====================================================================
-- Kerstquiz – 027: grap bij de uitslag (nep-betaling op de telefoon)
-- Uitvoeren: Supabase → SQL Editor → dit hele bestand plakken → Run.
-- Mag opnieuw worden uitgevoerd.
-- Nieuw: schakelaar in Beheer (settings.prank_enabled). De tv zet bij de
-- uitslag games.prank, zodat de telefoons weten of de grap aan staat.
-- =====================================================================
alter table public.settings add column if not exists prank_enabled boolean not null default false;
alter table public.games add column if not exists prank boolean not null default false;
