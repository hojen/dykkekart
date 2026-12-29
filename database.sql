-- Dykkekart for Ishavsbyen dykkerklubb: databasen i Supabase.
--
-- Kjøres én gang i SQL Editor. Alt lages i én omgang: feiler noe, lages ingenting.
-- I tillegg må «Allow anonymous sign-ins» være slått på under Authentication,
-- fordi medlemmene logger inn med navn og klubbkode i stedet for e-post.


-- ───────── 1. Medlemmer ─────────

-- Alle som har logget inn med klubbkoden får en profil. Uten profil er du ikke medlem.
create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  is_admin boolean not null default false,
  created_at timestamptz not null default now()
);

-- De to neste brukes i reglene under. De kjører med eierens rettigheter, slik at
-- regelen for profiles kan spørre om medlemskap uten å spørre seg selv i ring.
create function public.is_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()))
$$;

create function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()) and is_admin)
$$;


-- ───────── 2. Klubbkodene ─────────

-- Skjemaet «private» er ikke tilgjengelig fra nettsiden, bare fra Supabase.
create schema if not exists private;

-- Én rad med de to kodene: klubbkoden for medlemmer og koden som gir administratorrettigheter.
create table private.club (
  only_row boolean primary key default true check (only_row),
  member_code text not null check (char_length(member_code) >= 6),
  admin_code text not null check (char_length(admin_code) >= 12)
);

-- Tilfeldige startkoder. Se dem med:  select * from private.club;
insert into private.club (member_code, admin_code)
values (
  substr(replace(gen_random_uuid()::text, '-', ''), 1, 8),
  replace(gen_random_uuid()::text, '-', '')
);

-- Innlogging fra nettsiden: riktig kode gir profil. Svarer true hvis koden stemte.
create function public.join_club(code text, display_name text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  club private.club;
  given text := lower(trim(code));
  as_admin boolean;
begin
  select * into club from private.club;
  if auth.uid() is null or given is null or club is null then
    return false;
  end if;

  as_admin := given = lower(club.admin_code);
  if not as_admin and given <> lower(club.member_code) then
    return false;
  end if;

  insert into public.profiles as existing (id, name, is_admin)
  values (auth.uid(), left(trim(display_name), 80), as_admin)
  on conflict (id) do update
    set name = excluded.name,
        is_admin = existing.is_admin or excluded.is_admin;
  return true;
end $$;

-- Administratorer kan bytte klubbkoden fra nettsiden
create function public.set_club_code(new_code text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Bare administratorer kan bytte klubbkode';
  end if;
  update private.club set member_code = trim(new_code) where only_row;
end $$;


-- ───────── 3. Dykkestedene ─────────

create table public.sites (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 120),
  area text not null default '' check (char_length(area) <= 120),

  -- Posisjon (WGS84) og eventuell parkering
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  parking_lat double precision check (parking_lat between -90 and 90),
  parking_lng double precision check (parking_lng between -180 and 180),
  check ((parking_lat is null) = (parking_lng is null)),

  -- Praktisk
  parking text not null default '' check (char_length(parking) <= 2000),
  walk_m real check (walk_m between 0 and 10000),
  access text not null default '' check (char_length(access) <= 2000),
  entry_types text[] not null default '{}',
  entry text not null default '' check (char_length(entry) <= 2000),
  other text not null default '' check (char_length(other) <= 2000),

  -- Dykket. Nivåer er tall der 0 betyr «ikke oppgitt».
  types text[] not null default '{}',
  difficulty smallint not null default 0 check (difficulty between 0 and 4),
  certification smallint not null default 0 check (certification between 0 and 4),
  depth_min real check (depth_min between 0 and 400),
  depth_max real check (depth_max between 0 and 400),
  depth_plus boolean not null default false, -- «30+ m»: fortsetter dypere enn depth_max
  visibility real check (visibility between 0 and 100),
  description text not null default '' check (char_length(description) <= 5000),

  -- Forhold
  bottom text[] not null default '{}',
  bottom_note text not null default '' check (char_length(bottom_note) <= 500),
  current_strength smallint not null default 0 check (current_strength between 0 and 3),
  current_note text not null default '' check (char_length(current_note) <= 500),
  boat_traffic smallint not null default 0 check (boat_traffic between 0 and 3),
  traffic_note text not null default '' check (char_length(traffic_note) <= 500),

  -- Hvor opplysningene kommer fra, og hvem som la inn og endret (settes av databasen)
  source text check (char_length(source) <= 120),
  created_by uuid constraint sites_created_by_fkey references public.profiles on delete set null,
  created_at timestamptz not null default now(),
  updated_by uuid constraint sites_updated_by_fkey references public.profiles on delete set null,
  updated_at timestamptz
);

-- Hvem og når stemples alltid av databasen, uansett hva nettleseren sender
create function private.stamp_site() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    new.created_at := now();
    new.updated_by := null;
    new.updated_at := null;
  else
    new.id := old.id;
    new.created_by := old.created_by;
    new.created_at := old.created_at;
    new.updated_by := auth.uid();
    new.updated_at := now();
  end if;
  return new;
end $$;

create trigger stamp_site before insert or update on public.sites
  for each row execute function private.stamp_site();


-- ───────── 4. Historikk ─────────

-- Hver endring og sletting tas vare på, så gammel tekst kan hentes fram igjen:
--   select * from private.site_history order by changed_at desc;
create table private.site_history (
  id bigint generated always as identity primary key,
  site_id uuid not null,
  action text not null, -- 'update' eller 'delete'
  old_row jsonb not null,
  changed_by uuid,
  changed_at timestamptz not null default now()
);

create function private.log_site_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into private.site_history (site_id, action, old_row, changed_by)
  values (old.id, lower(tg_op), to_jsonb(old), auth.uid());
  return null;
end $$;

create trigger log_site_change after update or delete on public.sites
  for each row execute function private.log_site_change();


-- ───────── 5. Hvem kan gjøre hva ─────────

alter table public.profiles enable row level security;
alter table public.sites enable row level security;

-- Tabellene i «private» har ingen regler: de nås bare gjennom funksjonene over
alter table private.club enable row level security;
alter table private.site_history enable row level security;

-- Bare medlemmer kan se dykkestedene og navnene på dem som har bidratt.
-- Profiler lages og endres bare gjennom join_club.
create policy "Medlemmer kan se navn" on public.profiles
  for select to authenticated using (public.is_member());

create policy "Medlemmer kan se dykkestedene" on public.sites
  for select to authenticated using (public.is_member());

create policy "Medlemmer kan legge inn" on public.sites
  for insert to authenticated with check (public.is_member());

create policy "Medlemmer kan endre" on public.sites
  for update to authenticated using (public.is_member()) with check (public.is_member());

create policy "Egne steder kan slettes, administratorer kan slette alle" on public.sites
  for delete to authenticated using (created_by = (select auth.uid()) or public.is_admin());

revoke all on public.profiles, public.sites from anon, authenticated;
grant select on public.profiles to authenticated;
grant select, insert, update, delete on public.sites to authenticated;
grant execute on function public.is_member(), public.is_admin() to anon, authenticated;
grant execute on function public.join_club(text, text), public.set_club_code(text) to authenticated;

-- Sanntid: nye og endrede steder dukker opp hos alle uten at siden lastes på nytt
alter publication supabase_realtime add table public.sites;


-- ───────── 6. Stedene fra «The arctic divingmap» ─────────

insert into public.sites
  (name, area, lat, lng, parking_lat, parking_lng, parking, access, entry, other, types, difficulty, certification, depth_min, depth_max, depth_plus, visibility, description, bottom, bottom_note, current_strength, current_note, boat_traffic, traffic_note, source)
values
  ('Bakkan', '', 69.690311, 18.707239, 69.690756, 18.708098, '', 'Adkomst via veien til naustene.', '', 'Man kan dykke etter egen sertifisering, men det kreves sertifisering ned til 40 m for å besøke «leiligheta».', array['Vegg', 'Landdykk'], 1, 1, 5, 40, false, null, 'Vegg og «leiligheta».', array['Stein'], '', 1, '', 1, '', 'The arctic divingmap'),
  ('Blomholmen', '', 69.520953, 19.02708, 69.520559, 19.027096, 'NB! Avklar adkomst med naboer før dere tar turen.', 'Adkomst må avklares med huseierne i området.', '', '', array['Vegg'], 1, 1, 5, 30, false, null, 'Flott vegg rundt hele holmen.', array['Sand'], 'Med vegg', 1, '', 1, '', 'The arctic divingmap'),
  ('Blåmannsvika', '', 69.747638, 18.633385, 69.747371, 18.632633, '', 'Lett tilgjengelig.', '', '', array['Blomsterdykk', 'Landdykk'], 1, 1, null, 30, true, null, 'Svak skråning som går så dypt du måtte ønske. Steinrøys og kampestein som holder på mye liv. Fint blomsterdykk.', array['Sand', 'Stein'], '', 1, '', 1, '', 'The arctic divingmap'),
  ('Brudeskjæret', '', 69.783825, 19.062663, null, null, '', '', '', '', '{}', 0, 0, null, null, false, null, '', '{}', '', 0, '', 0, '', 'The arctic divingmap'),
  ('Gileneset', '', 69.614912, 18.266944, 69.61445, 18.266264, '', '', 'Entry/exit ved parkeringen. Følg fjæra nordover til du ser tauet som er festet i fjæra, og følg tauet.', '', array['Landdykk'], 1, 1, 10, 35, false, null, 'Dumpeplass med mye dyreliv. Litt lenger nord for tauet ligger skrapplassen.', array['Stein', 'Sand'], 'Med vegg', 1, '', 1, '', 'The arctic divingmap'),
  ('Gileneset nord', '', 69.617735, 18.263678, null, null, 'Plass til to biler i kurven av fylkesvei 862.', '', 'Man må klatre ned til vannet.', 'Sertifisering: for alle, så lenge man kommer seg ned til vannet.', array['Vegg', 'Landdykk'], 2, 1, null, 40, false, null, '', array['Sand'], 'Med vegg', 1, '', 1, '', 'The arctic divingmap'),
  ('Hella', '', 69.557097, 18.724075, 69.560664, 18.722316, '', '', '', 'Anbefales å ha med guide eller erfaren dykker som kjenner plassen fra før.', array['Strømdykk', 'Blomsterdykk'], 2, 1, 15, 20, false, null, '', array['Sand', 'Stein'], 'Med tang', 3, 'Kan være kraftig strøm. Vent og følg med på strømmen før du går uti.', 2, '', 'The arctic divingmap'),
  ('Håkjerringholmen', '', 69.785189, 19.058672, null, null, '', '', '', '', array['Strømdykk', 'Båtdykk'], 2, 2, 15, 30, false, null, '', '{}', '', 0, '', 0, '', 'The arctic divingmap'),
  ('Kvitbergan', '', 69.5623, 18.60316, null, null, '', '', '', 'Sertifisering: alle, men anbefales for litt viderekommende.', array['Blomsterdykk'], 2, 1, 5, 40, false, null, 'Dykkeplass for litt viderekommende.', array['Sand', 'Stein'], 'Sand med spredte steinrøyser', 3, 'Kan være utfordrende. Ved fallende sjø står strømmen fra Rystraumen rett på, og det gir ofte uforutsigbare strømmer. Det er betraktelig enklere å dykke på stigende sjø.', 2, '', 'The arctic divingmap'),
  ('Langsund', '', 69.848889, 19.373639, 69.84917, 19.373387, '', '', 'Oppstigning i fritt vann etter line/dregg.', '', array['Vrak'], 2, 2, null, 20, false, null, '', array['Sand', 'Stein'], '', 1, 'Kan være litt strøm, men man er i le av vraket.', 2, '', 'The arctic divingmap'),
  ('Lekteren', '', 69.671013, 18.749708, null, null, '', '', 'Det går tau fra både høyre hjørne på bryggen og fra Torgeirson.', '', array['Vrak', 'Landdykk'], 1, 2, 20, 30, false, null, '', array['Sand', 'Mudder/silt'], '', 1, '', 1, '', 'The arctic divingmap'),
  ('MF Rya', '', 69.663724, 19.010513, 69.661812, 19.011401, 'Røret du skal følge er ved hjørnet av parkeringen.', '', 'Følg et enkeltrør (ca. 50 cm i diameter) fra hjørnet ved parkeringen fram til en line som går sørover på ca. 20 m dybde. Vraket skal ligge ca. 100 m fra røret.', '', array['Vrak', 'Landdykk'], 2, 2, 20, 25, false, null, '', array['Sand'], '', 3, 'Kan være kraftig strøm i området, avhengig av tidevannet.', 1, '', 'The arctic divingmap'),
  ('Russeren', '', 69.664467, 18.978683, null, null, '', 'Mest hensiktsmessig med båt eller DPV.', '', '', array['Vrak', 'Båtdykk'], 2, 2, null, 28, false, null, 'Vrak rett utenfor Kræmerkaia, angivelig en prinsessebåt fra den russiske tsarfamilien. Vraket ligger som et «Donald Duck»-vrak og er delvis rast sammen.
Les mer: https://dykkepedia.com/wiki/Russeren', array['Sand', 'Mudder/silt'], '', 3, 'Avhengig av tidevannet kan det være sterk strøm i sundet.', 3, '', 'The arctic divingmap'),
  ('Susannejord', '', 69.710723, 18.653132, 69.710888, 18.651454, '', 'Enkel adkomst ned til venstre fra parkeringsplassen.', '', '', array['Vegg', 'Tareskog', 'Landdykk'], 1, 1, 2, 35, false, null, 'Fin treningsplass, kjent for de fleste i Tromsø. Skråner rolig nedover mot en liten vegg på rundt 18 m som går ned til ca. 25 m, og flater ut etter veggen. Litt tareskog og vegetasjon rundt veggen.', array['Sand'], '', 1, '', 1, '', 'The arctic divingmap'),
  ('Tirpitz', '', 69.6475, 18.805833, 69.648361, 18.802889, '', '', 'Start fra land der stien ender, og svøm på skrå ut mot øst. Ved fjære sjø kan man se lekteren stikke opp av havet.', 'Det kan være pålandsvind og bårer, som merkes godt siden dykket er grunt.', array['Vrak', 'Landdykk'], 1, 1, 3, 10, false, null, '', array['Sand'], '', 1, '', 1, '', 'The arctic divingmap'),
  ('Torgeirson', '', 69.670629, 18.749618, 69.670913, 18.747525, '', '', 'Følg nedlagt line fra det sørlige bryggehjørnet. Linene er merket med navn til vrakene, og det går en line mellom vrakene, så man kan svømme «runden».', 'Vanskelighetsgrad i det gamle kartet: lett/moderat.', array['Vrak', 'Landdykk'], 2, 1, 15, 35, false, null, '', array['Mudder/silt'], '', 1, '', 1, '', 'The arctic divingmap'),
  ('Tott/Spes & Fides', '', 69.6318, 18.868831, null, null, '', '', '', '', array['Vrak', 'Båtdykk'], 0, 0, null, null, false, null, '', '{}', '', 0, '', 2, '', 'The arctic divingmap'),
  ('Tulleng', '', 69.63077, 18.26124, null, null, 'Veien går langs sjøen. Parker på veiskulderen og la det være plass til forbipasserende biler.', '', '', '', array['Makro', 'Landdykk'], 1, 1, null, 30, false, null, 'Steinrøys som går ned til vel 30 m. Videre er det spredte steinformasjoner på sandbunn. Mye makroliv og en fin plass for fotografering.', array['Stein', 'Sand'], 'Steinrøys ned til sandbunn', 1, '', 1, '', 'The arctic divingmap');
