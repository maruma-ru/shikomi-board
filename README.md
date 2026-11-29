# 仕込みボード

店舗の iPad で使う仕込みチェックリストのウェブアプリです。

- **10:00 / 17:00**：直前の在庫と閾値を比べ、足りない仕込みを優先度順に表示します。仕込んだらチェックします。
- **15:00 / 21:00**：残っている在庫を入力します。
- 仕込みが必要な食材は、すべて「仕込んだ」か「できなかった（理由つき）」を入力するまで、次の在庫入力に進めません。店長は「仕込み記録」画面で、できなかった食材と理由を日ごとに確認できます。
- 閾値は食材ごとに「平日」と「休日前」の2種類です。休日前は、選んだ曜日（最初は金・土）と、翌日が祝日の日（振替休日・国民の休日を含む）に自動で切り替わります。
- データは Supabase（クラウドのデータベース）に保存します。店舗ごとにデータが分かれ、その店舗に登録されたアカウントだけが読み書きできます。
- 権限は 2 種類です。
  - **スタッフ**（店舗の iPad 用）：今日の仕込みだけ表示。在庫入力と仕込みチェックができます。
  - **店長**：今日の仕込みに加え、仕込み食材マスタと曜日・優先度の変更、仕込み記録の確認ができます。複数店舗を任せることもでき、右上のメニューで店舗を切り替えます。

## ファイル構成

| ファイル | 役割 |
| --- | --- |
| `index.html` / `app.css` / `app.js` | アプリ本体 |
| `config.js` | Supabase の接続先（**手順 1 で書き換える**） |
| `manifest.webmanifest` / `sw.js` / `icons/` | ホーム画面に追加したときのアプリ表示とオフライン用 |
| `supabase/schema.sql` | データベースのテーブル作成（新しく始めるときに 1 回だけ実行） |
| `supabase/migrate-v5-stores-roles.sql` | 旧版（店舗の区別がない版）から移行するとき 1 回だけ実行 |
| `supabase/add-member.sql` | 店舗の追加・アカウントの登録・権限の変更のひな形 |
| `supabase/seed.sql` | 動作確認用の「例」の食材（任意） |

---

## 手順 1. Supabase を用意する（データの保存先）

1. <https://supabase.com> でアカウントを作り、**New project** を作成します。
   - Region は **Need a specific region?** を押して **Northeast Asia (Tokyo)** を選びます。
   - Database Password は控えておきます（アプリでは使いません）。
   - Data access は **Enable Data API** をオンにします。下の 2 つ（Grant API access… / Enable RLS…）はオフのままで構いません（`schema.sql` で必要な設定をします）。
2. 左メニューの **SQL Editor** を開き、`supabase/schema.sql` の中身を貼り付けて **Run** します。
   - 動作確認用の食材を入れたい場合は、続けて `supabase/seed.sql` も実行します。
3. **ログインアカウントを作り、店舗に登録します。**
   - **Authentication → Users → Add user → Create new user** で、店舗 iPad 用（スタッフ）と店長用のアカウントを作ります。**Auto Confirm User** にチェックを入れます。
   - `supabase/add-member.sql` の店舗名とメールアドレスを書き換えて実行し、店舗の追加とアカウントの登録をします。
4. **知らない人が勝手にアカウントを作れないようにします。**
   - **Authentication → Sign In / Providers**（または **Settings**）で **Allow new users to sign up** をオフにします。
5. **Project Settings → API**（または **Data API**）で次の 2 つを控え、`config.js` に書き込みます。
   - **Project URL** → `supabaseUrl`
   - **anon public** キー → `supabaseAnonKey`

```js
window.SHIKOMI_CONFIG = {
  supabaseUrl: "https://xxxxxxxx.supabase.co",
  supabaseAnonKey: "eyJhbGciOi..."
};
```

> anon キーはブラウザに公開される前提のキーです。テーブルには「ログインした人だけ読み書きできる」設定（Row Level Security）を入れてあるので、キーが見えてもログインしなければデータは読めません。**service_role キーは絶対に config.js に書かないでください。**

> 無料プランのプロジェクトは、1 週間まったく使われないと一時停止します。毎日使っていれば止まりません。止まった場合は Supabase の画面から再開できます（データは消えません）。

## 手順 2. GitHub Pages で公開する

1. <https://github.com> で新しいリポジトリを作ります（例：`shikomi-board`）。
   - 無料プランで GitHub Pages を使うには **Public** にする必要があります。公開されるのはアプリのプログラムだけで、在庫などのデータは Supabase 側にありログインしないと読めません。
2. このフォルダのファイルをリポジトリに入れます。どちらかの方法で：
   - **ブラウザで**：リポジトリの **Add file → Upload files** に、このフォルダの中身（`index.html` など全部。`icons` と `supabase` フォルダも）をドラッグして **Commit changes**。
   - **git で**：
     ```
     git init
     git add .
     git commit -m "仕込みボード"
     git branch -M main
     git remote add origin https://github.com/<ユーザー名>/shikomi-board.git
     git push -u origin main
     ```
3. リポジトリの **Settings → Pages** で、**Source** を **Deploy from a branch**、**Branch** を `main` / `/ (root)` にして **Save**。
4. 1〜2 分で `https://<ユーザー名>.github.io/shikomi-board/` で開けるようになります。

## 手順 3. 店舗の iPad に入れる

1. iPad の **Safari** で上の URL を開き、店舗用アカウントでログインします。
2. 共有ボタン（□↑）→ **ホーム画面に追加**。ホーム画面のアイコンから開くと、アプリのように全画面で使えます。
3. 営業中に画面が消えないように、**設定 → 画面表示と明るさ → 自動ロック → なし** にしておくと便利です（アプリ内の「画面を点けたままにする」ボタンも使えます）。

## あとから直したいとき

- ファイルを直して GitHub に入れ直すと、数分で iPad 側にも反映されます。
- 直したら `sw.js` の `CACHE` の番号と、`index.html` の `?v=` の番号を上げてから入れ直してください。古い画面が残らなくなります。

## 優先度と必要量の計算

```
不足率 = 1 − 在庫 ÷ 閾値
スコア = 不足率 × 重み(1〜5)
高     : 在庫 ÷ 閾値 ≦ 0.25  または  スコア ≧ 2.5
中     : スコア ≧ 1.0
低     : それ以外で不足あり
仕込む回数 = (閾値 − 在庫) ÷ 1回の仕込み量 を切り上げ（1回分・2回分…）
必要量     = 閾値 − 在庫（1回の仕込み量を決めていない食材）
```

ランチ仕込み（10:00）は前日 21:00 の在庫、ディナー仕込み（17:00）は当日 15:00 の在庫で計算します。基準値はアプリの「曜日・優先度」画面で変えられます。

## 店舗と権限の管理

- **新しい店舗を始める**：`supabase/add-member.sql` の「新しい店舗を追加する」で店舗を作り、その店舗の iPad 用アカウント（staff）と店長（manager）を登録します。食材マスタは店舗ごとに別々です。
- **店長に複数店舗を任せる**：同じ店長のアカウントを、店舗名を変えて manager で登録します。ログイン後に店舗を選べるようになり、右上のメニューでいつでも切り替えられます。
- **権限を変える・外す**：`add-member.sql` の role を書き換えて実行するか、「登録を外す」を使います。
- **今の登録を確認する**：`add-member.sql` の最後の select を実行します。
- データベース側でも権限を確認しているので、スタッフのアカウントでは画面を操作してもマスタや設定は変更できません。
