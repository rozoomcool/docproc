-- Optional integration for a dedicated Supabase project.
-- Disable "Allow public access" for Realtime in the dashboard.
begin;
create table if not exists public.docproc_channels (
  project text not null check (project ~ '^[0-9a-f]{32}$'),
  member uuid not null references auth.users(id) on delete cascade,
  primary key (project, member)
);
alter table public.docproc_channels enable row level security;
revoke all on public.docproc_channels from anon, authenticated, public;
grant select on public.docproc_channels to authenticated;
grant select,insert,delete on public.docproc_channels to service_role;
drop policy if exists docproc_own_grants on public.docproc_channels;
create policy docproc_own_grants on public.docproc_channels for select
to authenticated using (member=(select auth.uid()));
drop policy if exists docproc_listen on realtime.messages;
create policy docproc_listen on realtime.messages for select to authenticated
using (extension='broadcast' and exists (
  select 1 from public.docproc_channels c
  where c.member=(select auth.uid()) and 'docproc:'||c.project=(select realtime.topic())
));
drop policy if exists docproc_send on realtime.messages;
create policy docproc_send on realtime.messages for insert to authenticated
with check (extension='broadcast' and exists (
  select 1 from public.docproc_channels c
  where c.member=(select auth.uid()) and 'docproc:'||c.project=(select realtime.topic())
));
commit;
