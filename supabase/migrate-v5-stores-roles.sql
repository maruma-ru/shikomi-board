-- 仕込みボード v5 への移行: 店舗と権限（スタッフ／店長）を追加します。
-- 旧版（店舗の区別がない版）を使っているデータベースで 1 回だけ実行してください。
-- いまある食材・在庫・仕込みチェック・設定は、下で指定する店舗のデータとしてそのまま残ります。
--
-- ★ 実行する前に、下の 3 行を書き換えてください ★
--   store_name     : この店舗の名前（あとから stores テーブルで変更できます）
--   staff_email    : 店舗の iPad でログインしているアカウント（今日の仕込みだけ見える）
--   manager_email  : 店長のアカウント。先に Authentication → Users → Add user で作っておく
--                    （空欄 '' にすると、店長の登録はあとで add-member.sql で行えます）

do $$
declare
  store_name    text := '本店';
  staff_email   text := 'ここに店舗iPadのメールアドレス';
  manager_email text := 'ここに店長のメールアドレス';
  sid uuid;
  uid uuid;
begin
  -- 1. 店舗と所属のテーブル
  create table if not exists public.stores (
    id          uuid primary key default gen_random_uuid(),
    name        text not null unique,
    created_at  timestamptz not null default now()
  );
  create table if not exists public.members (
    user_id     uuid not null references auth.users(id) on delete cascade,
    store_id    uuid not null references public.stores(id) on delete cascade,
    role        text not null check (role in ('staff', 'manager')),
    created_at  timestamptz not null default now(),
    primary key (user_id, store_id)
  );

  insert into public.stores (name) values (store_name) on conflict (name) do nothing;
  select id into sid from public.stores where name = store_name;

  -- 2. 既存のテーブルに店舗の列を足し、いまのデータをこの店舗のものにする
  alter table public.items    add column if not exists store_id uuid references public.stores(id) on delete cascade;
  alter table public.counts   add column if not exists store_id uuid references public.stores(id) on delete cascade;
  alter table public.prep     add column if not exists store_id uuid references public.stores(id) on delete cascade;
  alter table public.settings add column if not exists store_id uuid references public.stores(id) on delete cascade;
  alter table public.items    add column if not exists memo text not null default '';

  update public.items    set store_id = sid where store_id is null;
  update public.counts   set store_id = sid where store_id is null;
  update public.prep     set store_id = sid where store_id is null;
  update public.settings set store_id = sid where store_id is null;

  alter table public.items    alter column store_id set not null;
  alter table public.counts   alter column store_id set not null;
  alter table public.prep     alter column store_id set not null;
  alter table public.settings alter column store_id set not null;

  -- 3. 在庫・仕込み・設定は「店舗ごとに」日付で 1 行になるよう主キーを変える
  if exists (select 1 from information_schema.key_column_usage
             where table_schema = 'public' and table_name = 'counts' and constraint_name = 'counts_pkey' and column_name = 'store_id') is false then
    alter table public.counts drop constraint if exists counts_pkey;
    alter table public.counts add primary key (store_id, id);
  end if;
  if exists (select 1 from information_schema.key_column_usage
             where table_schema = 'public' and table_name = 'prep' and constraint_name = 'prep_pkey' and column_name = 'store_id') is false then
    alter table public.prep drop constraint if exists prep_pkey;
    alter table public.prep add primary key (store_id, id);
  end if;
  if exists (select 1 from information_schema.key_column_usage
             where table_schema = 'public' and table_name = 'settings' and constraint_name = 'settings_pkey' and column_name = 'store_id') is false then
    alter table public.settings drop constraint if exists settings_pkey;
    alter table public.settings add primary key (store_id, id);
  end if;

  -- 4. アカウントをこの店舗に登録する
  select id into uid from auth.users where lower(email) = lower(staff_email);
  if uid is null then
    raise exception '店舗iPadのアカウント % が見つかりません。staff_email を確認してください', staff_email;
  end if;
  insert into public.members (user_id, store_id, role) values (uid, sid, 'staff')
    on conflict (user_id, store_id) do update set role = 'staff';

  if coalesce(manager_email, '') <> '' then
    select id into uid from auth.users where lower(email) = lower(manager_email);
    if uid is null then
      raise exception '店長のアカウント % が見つかりません。先に Authentication → Users で作成してください', manager_email;
    end if;
    insert into public.members (user_id, store_id, role) values (uid, sid, 'manager')
      on conflict (user_id, store_id) do update set role = 'manager';
  end if;
end $$;

-- 5. 権限のルール（スタッフは在庫と仕込みチェックだけ、店長はマスタと設定も）
create index if not exists items_store_idx  on public.items (store_id, sort);
create index if not exists counts_day_idx   on public.counts (store_id, day);
create index if not exists prep_day_idx     on public.prep (store_id, day);
create index if not exists members_user_idx on public.members (user_id);

-- ログイン中の人のその店舗での権限（所属していなければ null）
create or replace function public.my_role(s uuid) returns text
language sql stable security definer set search_path = public as $$
  select role from public.members where user_id = auth.uid() and store_id = s
$$;
revoke all on function public.my_role(uuid) from public, anon;
grant execute on function public.my_role(uuid) to authenticated;

alter table public.stores   enable row level security;
alter table public.members  enable row level security;
alter table public.items    enable row level security;
alter table public.counts   enable row level security;
alter table public.prep     enable row level security;
alter table public.settings enable row level security;

-- 旧版の「ログインしていれば全部OK」のルールを消す
drop policy if exists "store account" on public.items;
drop policy if exists "store account" on public.counts;
drop policy if exists "store account" on public.prep;
drop policy if exists "store account" on public.settings;

-- 店舗: 自分が所属している店舗だけ見える
drop policy if exists "member reads store" on public.stores;
create policy "member reads store" on public.stores for select to authenticated
  using (public.my_role(id) is not null);

-- 所属: 自分の所属だけ見える（追加・変更は Supabase の SQL Editor で行う）
drop policy if exists "read own membership" on public.members;
create policy "read own membership" on public.members for select to authenticated
  using (user_id = auth.uid());

-- 仕込み食材マスタと設定: 所属していれば読める / 店長だけ変更できる
drop policy if exists "member reads" on public.items;
drop policy if exists "manager writes" on public.items;
create policy "member reads"   on public.items for select to authenticated using (public.my_role(store_id) is not null);
create policy "manager writes" on public.items for all    to authenticated
  using (public.my_role(store_id) = 'manager') with check (public.my_role(store_id) = 'manager');

drop policy if exists "member reads" on public.settings;
drop policy if exists "manager writes" on public.settings;
create policy "member reads"   on public.settings for select to authenticated using (public.my_role(store_id) is not null);
create policy "manager writes" on public.settings for all    to authenticated
  using (public.my_role(store_id) = 'manager') with check (public.my_role(store_id) = 'manager');

-- 在庫と仕込みチェック: 所属していれば誰でも入力できる（削除は店長だけ）
drop policy if exists "member reads" on public.counts;
drop policy if exists "member inserts" on public.counts;
drop policy if exists "member updates" on public.counts;
drop policy if exists "manager deletes" on public.counts;
create policy "member reads"    on public.counts for select to authenticated using (public.my_role(store_id) is not null);
create policy "member inserts"  on public.counts for insert to authenticated with check (public.my_role(store_id) is not null);
create policy "member updates"  on public.counts for update to authenticated
  using (public.my_role(store_id) is not null) with check (public.my_role(store_id) is not null);
create policy "manager deletes" on public.counts for delete to authenticated using (public.my_role(store_id) = 'manager');

drop policy if exists "member reads" on public.prep;
drop policy if exists "member inserts" on public.prep;
drop policy if exists "member updates" on public.prep;
drop policy if exists "manager deletes" on public.prep;
create policy "member reads"    on public.prep for select to authenticated using (public.my_role(store_id) is not null);
create policy "member inserts"  on public.prep for insert to authenticated with check (public.my_role(store_id) is not null);
create policy "member updates"  on public.prep for update to authenticated
  using (public.my_role(store_id) is not null) with check (public.my_role(store_id) is not null);
create policy "manager deletes" on public.prep for delete to authenticated using (public.my_role(store_id) = 'manager');

-- Data API からはログインした人だけ（中身のルールは上の通り）
grant usage on schema public to authenticated;
grant select on public.stores, public.members to authenticated;
grant select, insert, update, delete on public.items, public.counts, public.prep, public.settings to authenticated;
revoke all on public.stores, public.members, public.items, public.counts, public.prep, public.settings from anon;

-- 別の端末で入力した内容がすぐ反映されるように（リアルタイム配信）
do $$
declare t text;
begin
  foreach t in array array['items', 'counts', 'prep', 'settings'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
