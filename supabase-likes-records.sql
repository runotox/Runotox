-- выполнить после supabase-comments.sql
create table public.post_likes (
  post_id text not null, uid text not null,
  primary key (post_id, uid)
);
alter table public.post_likes enable row level security;
grant select, insert, delete on public.post_likes to anon, authenticated;
create policy read_all on public.post_likes for select using (true);
create policy add_own on public.post_likes for insert with check (uid = public.fb_uid());
create policy delete_own on public.post_likes for delete using (uid = public.fb_uid());

create table public.game_records (
  game text not null, uid text not null,
  score numeric not null, name text,
  primary key (game, uid)
);
alter table public.game_records enable row level security;
grant select, insert, update on public.game_records to anon, authenticated;
create policy read_all on public.game_records for select using (true);
create policy add_own on public.game_records for insert with check (uid = public.fb_uid());
create policy update_own on public.game_records for update using (uid = public.fb_uid()) with check (uid = public.fb_uid());

alter publication supabase_realtime add table public.post_likes;
