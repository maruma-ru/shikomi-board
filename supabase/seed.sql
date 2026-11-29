-- 動作確認用の「例」の食材（任意）。下の店舗名を書き換えて実行します。
-- 本番の食材を登録したら、アプリの「仕込み食材マスタ」画面の「「例」の食材をまとめて削除」で消せます。
insert into public.items (id, store_id, name, cat, unit, weight, th_weekday, th_pre, batch, step, sort, sample)
select gen_random_uuid()::text, s.id, v.name, v.cat, v.unit, v.weight, v.th_weekday, v.th_pre, v.batch, v.step, v.sort, true
from public.stores s,
(values
  ('だし',             'ベース', 'L',      5, 6,   9,    3,    0.5, 1),
  ('唐揚げ下味',       '肉',     'kg',     4, 4,   7,    2,    0.5, 2),
  ('煮卵',             '副菜',   '個',     2, 20,  30,   10,   1,   3),
  ('千切りキャベツ',   '野菜',   'kg',     3, 3,   5,    null, 0.5, 4),
  ('タルタルソース',   'ソース', 'g',      3, 800, 1200, 400,  100, 5)
) as v(name, cat, unit, weight, th_weekday, th_pre, batch, step, sort)
where s.name = '本店';
