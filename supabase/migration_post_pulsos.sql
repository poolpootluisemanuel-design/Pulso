-- PULSO · Etapa 5 Comunidad: contador real de «¡Pulso!»
-- Solo crea una tabla nueva. No toca posts ni ninguna tabla existente.
-- Ejecutar una sola vez en el SQL Editor de Supabase, con autorización de Luis.

create table if not exists public.post_pulsos (
  post_id text not null references public.posts(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, profile_id)
);

create index if not exists post_pulsos_post_idx
  on public.post_pulsos (post_id);

alter table public.post_pulsos enable row level security;

drop policy if exists "pulsos visibles" on public.post_pulsos;
create policy "pulsos visibles" on public.post_pulsos
  for select using (true);

drop policy if exists "dar pulso propio" on public.post_pulsos;
create policy "dar pulso propio" on public.post_pulsos
  for insert with check (
    auth.uid() = profile_id
    and exists (
      select 1 from public.posts p
      where p.id = post_id and p.profile_id <> auth.uid()
    )
  );

drop policy if exists "quitar pulso propio" on public.post_pulsos;
create policy "quitar pulso propio" on public.post_pulsos
  for delete using (auth.uid() = profile_id);
