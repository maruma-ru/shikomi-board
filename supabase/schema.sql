-- 仕込みボード（複数店舗・権限対応版）: 新しく Supabase を用意したときに 1 回だけ実行します。
-- すでに旧版を使っているデータベースには migrate-v5-stores-roles.sql を使ってください。
-- 何度実行しても壊れないように書いてあります。

-- 店舗
create table if not exists public.stores (
  id          uuid primary key default gen_random_uuid(),
  name        text not null unique,
  created_at  timestamptz not null default now()
);

-- 誰がどの店舗で何の権限を持つか（staff = 今日の仕込みだけ / manager = マスタと設定も変更できる）
create table if not exists public.members (
  user_id     uuid not null references auth.users(id) on delete cascade,
  store_id    uuid not null references public.stores(id) on delete cascade,
  role        text not null check (role in ('staff', 'manager')),
  created_at  timestamptz not null default now(),
  primary key (user_id, store_id)
);

-- 仕込み食材マスタ
create table if not exists public.items (
  id          text primary key default gen_random_uuid()::text,
  store_id    uuid not null references public.stores(id) on delete cascade,
  name        text    not null default '',
  cat         text    not null default '',          -- 分類
  unit        text    not null default '',          -- 単位
  weight      int     not null default 3 check (weight between 1 and 5),  -- 重み 1〜5
  th_weekday  numeric,                               -- 平日の閾値
  th_pre      numeric,                               -- 休日前の閾値
  batch       numeric,                               -- 1回の仕込み量
  step        numeric,                               -- 在庫入力の ± 1回分
  use_lunch_weekday  numeric,                        -- ランチで使う見込み（平日）
  use_lunch_pre      numeric,                        -- ランチで使う見込み（休日前）
  use_dinner_weekday numeric,                        -- ディナーで使う見込み（平日）
  use_dinner_pre     numeric,                        -- ディナーで使う見込み（休日前）
  memo        text    not null default '',           -- メモ（仕込み画面に表示）
  sort        int     not null default 0,            -- 並び順
  sample      boolean not null default false,        -- 例として入れた食材
  updated_at  timestamptz not null default now()
);

-- 在庫入力（15:00 = lunch、21:00 = dinner）。id は "2026-11-29_lunch" の形で、店舗ごとに 1 つ
create table if not exists public.counts (
  store_id  uuid not null references public.stores(id) on delete cascade,
  id        text not null,
  day       date not null,
  meal      text not null check (meal in ('lunch', 'dinner')),
  vals      jsonb not null default '{}'::jsonb,      -- { 食材id: 在庫量 }
  saved_at  timestamptz not null default now(),
  primary key (store_id, id)
);

-- 仕込み済みチェック（10:00 = lunch、17:00 = dinner）
create table if not exists public.prep (
  store_id    uuid not null references public.stores(id) on delete cascade,
  id          text not null,
  day         date not null,
  meal        text not null check (meal in ('lunch', 'dinner')),
  done        jsonb not null default '{}'::jsonb,    -- { 食材id: { qty, batches, amount, at } }
  updated_at  timestamptz not null default now(),
  primary key (store_id, id)
);

-- 曜日・優先度などの設定（店舗ごとに id = 'main' の 1 行）
create table if not exists public.settings (
  store_id    uuid not null references public.stores(id) on delete cascade,
  id          text not null,
  data        jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now(),
  primary key (store_id, id)
);

-- 古い版で作ったテーブルにも、使う見込みの列を足す
alter table public.items add column if not exists use_lunch_weekday  numeric;
alter table public.items add column if not exists use_lunch_pre      numeric;
alter table public.items add column if not exists use_dinner_weekday numeric;
alter table public.items add column if not exists use_dinner_pre     numeric;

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

-- ===== 管理者（店舗・ユーザ管理）: migrate-v10-admin.sql と同じ内容 =====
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
