-- v10: 管理者（全店舗の店舗管理・ユーザ管理ができる人）を追加します。
-- SQL Editor で 1 回実行してください。何度実行しても壊れません。
-- 最後の「最初の管理者を登録する」のメールアドレスだけ書き換えてから実行します。

-- 管理者の一覧
create table if not exists public.admins (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  created_at  timestamptz not null default now()
);
alter table public.admins enable row level security;

-- ログイン中の人が管理者かどうか
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid())
$$;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

-- 管理者は、すべての店舗で店長と同じことができる
create or replace function public.my_role(s uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select role from public.members where user_id = auth.uid() and store_id = s),
    case when public.is_admin() then 'manager' end
  )
$$;
revoke all on function public.my_role(uuid) from public, anon;
grant execute on function public.my_role(uuid) to authenticated;

-- 管理者の一覧: 自分の行は誰でも見える / 管理者は全員分を見て追加・削除できる（自分自身は外せない）
drop policy if exists "read admins" on public.admins;
drop policy if exists "admin adds admin" on public.admins;
drop policy if exists "admin removes admin" on public.admins;
create policy "read admins" on public.admins for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
create policy "admin adds admin" on public.admins for insert to authenticated
  with check (public.is_admin());
create policy "admin removes admin" on public.admins for delete to authenticated
  using (public.is_admin() and user_id <> auth.uid());

-- 店舗と所属: 管理者は追加・変更・削除できる
drop policy if exists "admin manages stores" on public.stores;
create policy "admin manages stores" on public.stores for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists "admin manages members" on public.members;
create policy "admin manages members" on public.members for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

grant select, insert, update, delete on public.stores, public.members to authenticated;
grant select, insert, delete on public.admins to authenticated;
revoke all on public.admins from anon;

-- ユーザの一覧（管理者だけ）。メールアドレスと最終ログインを返す
create or replace function public.admin_list_users()
returns table (uid uuid, email text, created timestamptz, last_sign_in timestamptz, admin boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception '管理者だけが使えます' using errcode = '42501';
  end if;
  return query
    select u.id, u.email::text, u.created_at, u.last_sign_in_at,
           exists (select 1 from public.admins a where a.user_id = u.id)
    from auth.users u
    order by u.email;
end $$;
revoke all on function public.admin_list_users() from public, anon;
grant execute on function public.admin_list_users() to authenticated;

-- ■ 最初の管理者を登録する（自分のメールアドレスに書き換えてください）
insert into public.admins (user_id)
select id from auth.users where lower(email) = lower('ここに管理者のメールアドレス')
on conflict (user_id) do nothing;

-- 登録できたか確認する（管理者のメールアドレスが出れば OK）
select u.email as 管理者 from public.admins a join auth.users u on u.id = a.user_id;
