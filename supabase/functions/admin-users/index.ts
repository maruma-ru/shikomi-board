// 仕込みボード: 管理者がアプリからユーザを作成・パスワード再設定・削除するための Edge Function（名前: admin-users）
// Supabase の Edge Functions → Deploy a new function → Via Editor で、この内容を貼り付けて公開します。
// 呼び出した人が管理者（public.admins に登録された人）かどうかを、この中で毎回確かめます。
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

// 新しい鍵の形式（SUPABASE_SECRET_KEYS など）と、従来の形式の両方に対応する
function key(names: string[], jsonName: string): string {
  for (const n of names) { const v = Deno.env.get(n); if (v) return v; }
  try { const o = JSON.parse(Deno.env.get(jsonName) || "{}"); return o.default || Object.values(o)[0] || ""; }
  catch { return ""; }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST で呼び出してください" }, 405);
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const anon = key(["SUPABASE_ANON_KEY"], "SUPABASE_PUBLISHABLE_KEYS");
    const secret = key(["SUPABASE_SERVICE_ROLE_KEY"], "SUPABASE_SECRET_KEYS");
    if (!anon || !secret) return json({ error: "Edge Function の鍵が読み込めません" }, 500);

    // 呼び出した人として確認する
    const authHeader = req.headers.get("Authorization") || "";
    const asCaller = createClient(url, anon, { global: { headers: { Authorization: authHeader } }, auth: { persistSession: false } });
    const { data: me } = await asCaller.auth.getUser(authHeader.replace(/^Bearer\s+/i, ""));
    if (!me?.user) return json({ error: "ログインし直してください" }, 401);
    const { data: isAdmin, error: adminErr } = await asCaller.rpc("is_admin");
    if (adminErr || isAdmin !== true) return json({ error: "管理者だけが使えます" }, 403);

    const admin = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
    const b = await req.json().catch(() => ({}));
    const password = typeof b.password === "string" ? b.password : "";

    if (b.action === "create") {
      const email = String(b.email || "").trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "メールアドレスの形が正しくありません" }, 400);
      if (password.length < 8) return json({ error: "パスワードは 8 文字以上にしてください" }, 400);
      const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
      if (error) {
        const msg = /already|registered|exists/i.test(error.message) ? "このメールアドレスはすでに登録されています" : error.message;
        return json({ error: msg }, 400);
      }
      if (b.store_id && (b.role === "staff" || b.role === "manager")) {
        const { error: mErr } = await admin.from("members").insert({ user_id: data.user.id, store_id: b.store_id, role: b.role });
        if (mErr) return json({ id: data.user.id, warning: "ユーザは作成しましたが、店舗への登録に失敗しました: " + mErr.message });
      }
      return json({ id: data.user.id });
    }

    if (b.action === "password") {
      if (!b.user_id) return json({ error: "ユーザが指定されていません" }, 400);
      if (password.length < 8) return json({ error: "パスワードは 8 文字以上にしてください" }, 400);
      const { error } = await admin.auth.admin.updateUserById(b.user_id, { password });
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true });
    }

    if (b.action === "delete") {
      if (!b.user_id) return json({ error: "ユーザが指定されていません" }, 400);
      if (b.user_id === me.user.id) return json({ error: "自分自身は削除できません" }, 400);
      const { error } = await admin.auth.admin.deleteUser(b.user_id);
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true });
    }

    return json({ error: "不明な操作です" }, 400);
  } catch (e) {
    return json({ error: String((e as Error)?.message || e) }, 500);
  }
});
