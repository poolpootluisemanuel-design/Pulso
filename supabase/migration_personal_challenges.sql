-- PULSO · Etapa 4 Retos: reto personal privado
-- Solo crea una tabla nueva. No toca challenges, challenge_joins ni ninguna tabla existente.
-- Ejecutar una sola vez en el SQL Editor de Supabase, con autorización de Luis.

create table if not exists public.personal_challenges (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  target_km numeric not null check (target_km >= 5 and target_km <= 100),
  days int not null check (days >= 3 and days <= 30),
  start_date date not null,
  created_at timestamptz not null default now()
);

create index if not exists personal_challenges_profile_idx
  on public.personal_challenges (profile_id, created_at desc);

alter table public.personal_challenges enable row level security;

drop policy if exists "reto personal propio" on public.personal_challenges;
create policy "reto personal propio" on public.personal_challenges
  for all
  using (auth.uid() = profile_id)
  with check (auth.uid() = profile_id);
