-- v9: 営業中に使う見込み量（ランチ・ディナー × 平日・休日前）を仕込み食材マスタに追加します。
-- SQL Editor で 1 回実行してください。何度実行しても壊れません。
alter table public.items add column if not exists use_lunch_weekday  numeric;  -- ランチで使う見込み（平日）
alter table public.items add column if not exists use_lunch_pre      numeric;  -- ランチで使う見込み（休日前）
alter table public.items add column if not exists use_dinner_weekday numeric;  -- ディナーで使う見込み（平日）
alter table public.items add column if not exists use_dinner_pre     numeric;  -- ディナーで使う見込み（休日前）
