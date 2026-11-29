-- 店舗の追加・アカウントの登録・権限の変更に使うひな形です。
-- 使う部分だけ書き換えて、SQL Editor で実行してください。
-- アカウント（メールアドレスとパスワード）は、先に Authentication → Users → Add user で作っておきます。

-- ■ 新しい店舗を追加する
insert into public.stores (name) values ('2号店')
on conflict (name) do nothing;

-- ■ アカウントを店舗に登録する（role は 'staff' か 'manager'）
--   staff   : 今日の仕込みだけ見える（店舗の iPad 用）
--   manager : 仕込み食材マスタと曜日・優先度も変更できる
insert into public.members (user_id, store_id, role)
select u.id, s.id, 'staff'
from auth.users u, public.stores s
where lower(u.email) = lower('ここにメールアドレス') and s.name = '2号店'
on conflict (user_id, store_id) do update set role = excluded.role;

-- ■ 1 人の店長に複数店舗を任せる場合は、店舗名を変えて上の登録をもう一度実行します。
--   アプリでは、ログイン後に店舗を選べるようになります。

-- ■ 登録を外す
-- delete from public.members
-- where user_id = (select id from auth.users where lower(email) = lower('ここにメールアドレス'))
--   and store_id = (select id from public.stores where name = '2号店');

-- ■ 今の登録を確認する
select s.name as 店舗, u.email as アカウント, m.role as 権限
from public.members m
join public.stores s on s.id = m.store_id
join auth.users u on u.id = m.user_id
order by s.name, m.role desc, u.email;
