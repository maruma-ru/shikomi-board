-- 仕込みボード: Supabase の SQL Editor に貼り付けて 1 回だけ実行してください。
-- 何度実行しても壊れないように書いてあります。

-- 仕込み食材（閾値・重み）
create table if not exists public.items (
  id          text primary key default gen_random_uuid()::text,
  name        text    not null default '',
  cat         text    not null default '',          -- 分類（肉・野菜・副菜…）
  unit        text    not null default '',          -- 単位（kg・L・個…）
  weight      int     not null default 3 check (weight between 1 and 5),  -- 重み 1〜5
  th_weekday  numeric,                               -- 平日の閾値
  th_pre      numeric,                               -- 休日前の閾値
  batch       numeric,                               -- 1回の仕込み量（閾値を下回ったら何回分仕込むかで表示）
  step        numeric,                               -- 在庫入力の ± 1回分
  memo        text    not null default '',          -- メモ（仕込み画面に表示）
  sort        int     not null default 0,            -- 並び順
  sample      boolean not null default false,        -- 例として入れた食材
  updated_at  timestamptz not null default now()
);

-- 在庫入力（15:00 = lunch、21:00 = dinner）。id は "2026-11-29_lunch" の形
create table if not exists public.counts (
  id        text primary key,
  day       date not null,
  meal      text not null check (meal in ('lunch', 'dinner')),
  vals      jsonb not null default '{}'::jsonb,      -- { 食材id: 在庫量 }
  saved_at  timestamptz not null default now()
);

-- 仕込み済みチェック（10:00 = lunch、17:00 = dinner）
create table if not exists public.prep (
  id          text primary key,
  day         date not null,
  meal        text not null check (meal in ('lunch', 'dinner')),
  done        jsonb not null default '{}'::jsonb,    -- { 食材id: { qty, at } }
  updated_at  timestamptz not null default now()
);

-- 曜日・優先度などの設定（id = 'main' の 1 行だけ）
create table if not exists public.settings (
  id          text primary key,
  data        jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now()
);

-- 先にテーブルを作ってある場合にメモ欄を足す
alter table public.items add column if not exists memo text not null default '';

create index if not exists counts_day_idx on public.counts (day);
create index if not exists prep_day_idx   on public.prep (day);

-- ログインした店舗アカウントだけが読み書きできるようにする
alter table public.items    enable row level security;
alter table public.counts   enable row level security;
alter table public.prep     enable row level security;
alter table public.settings enable row level security;

drop policy if exists "store account" on public.items;
drop policy if exists "store account" on public.counts;
drop policy if exists "store account" on public.prep;
drop policy if exists "store account" on public.settings;
create policy "store account" on public.items    for all to authenticated using (true) with check (true);
create policy "store account" on public.counts   for all to authenticated using (true) with check (true);
create policy "store account" on public.prep     for all to authenticated using (true) with check (true);
create policy "store account" on public.settings for all to authenticated using (true) with check (true);

-- Data API からテーブルを使えるようにする（ログインした店舗アカウントだけ）。
-- プロジェクト作成時に「Grant API access to new tables automatically」をオフにしていても動くように明示する。
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.items, public.counts, public.prep, public.settings to authenticated;
revoke all on public.items, public.counts, public.prep, public.settings from anon;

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
