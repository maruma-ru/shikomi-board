(function(){
"use strict";

/* ---------- constants ---------- */
const STEPS = [
  // time = when the step starts, end = when it should be finished (shown as a range so nobody thinks "by 17:00")
  {key:"prep-lunch",  time:"10:00", end:"14:30", label:"ランチ仕込み",         kind:"prep",  meal:"lunch"},
  {key:"count-lunch", time:"14:30", end:"15:00", label:"ランチ後の在庫チェック", kind:"count", meal:"lunch"},
  {key:"prep-dinner", time:"16:30", end:"21:00", label:"ディナー仕込み",       kind:"prep",  meal:"dinner"},
  {key:"count-dinner",time:"21:00", end:"22:00", label:"ディナー後の在庫チェック",kind:"count", meal:"dinner"}
];
const WD = ["日","月","火","水","木","金","土"];
const LV = {
  high:{t:"高",s:"すぐ仕込む",rank:0}, mid:{t:"中",s:"早めに",rank:1}, low:{t:"低",s:"余裕あり",rank:2},
  unk:{t:"?",s:"在庫不明",rank:3}, ok:{t:"足",s:"足りている",rank:4}
};
const DEFAULT_SETTINGS = {preWeekdays:[5,6], holidayEve:true, overrides:{}, hiScore:2.5, midScore:1.0, emptyRatio:0.25};
const APP_VERSION = "17（名前を DANDORI に変更）";
const ITEM_COLS = {name:"name", cat:"cat", unit:"unit", weight:"weight", thWeekday:"th_weekday", thPre:"th_pre", batch:"batch", step:"step", memo:"memo",
  useLunchWd:"use_lunch_weekday", useLunchPre:"use_lunch_pre", useDinnerWd:"use_dinner_weekday", useDinnerPre:"use_dinner_pre"};
const USE_KEYS = [
  {k:"useLunchWd",  meal:"lunch",  type:"weekday", label:"ランチ 平日"},
  {k:"useLunchPre", meal:"lunch",  type:"pre",     label:"ランチ 休日前"},
  {k:"useDinnerWd", meal:"dinner", type:"weekday", label:"ディナー 平日"},
  {k:"useDinnerPre",meal:"dinner", type:"pre",     label:"ディナー 休日前"}
];
function useKey(meal, type){ return USE_KEYS.find(u=>u.meal===meal && u.type===type).k; }

/* ---------- state ---------- */
const cfg = window.SHIKOMI_CONFIG || {};
let sb = null;              // Supabase client
let session = null;
let authChecked = false;
let items = [];             // sorted by order
let itemsLoaded = false;
let settings = Object.assign({}, DEFAULT_SETTINGS);
const docs = {};            // "counts/<id>" | "prep/<id>" -> data | null (missing) ; undefined = loading
const drafts = {};          // count path -> {itemId: string}
const prepQty = {};         // prep path -> {itemId: string}
let view = {tab:"today", date: ymd(new Date()), step: null};
let pendingDelete = null;
let pendingLogout = false;
let connWarn = false;
let loginError = "";
let renderQueued = false;
let channel = null;
let dayToken = 0;
let stores = [];            // stores this account belongs to: [{id, name, role}]
let store = null;           // the store being worked on
let membershipLoaded = false;
let acctOpen = false;
let noticeEdit = false;      // id of the 店長コメント being written ("new" for a new one), or false
let noticeDraft = null;      // {text, img, span, from, until, err, busy} while editing
let noticeZoom = false;      // id of the notice whose image is shown full screen, or false
const ROLE_LABEL = {staff:"スタッフ", manager:"店長"};
function isManager(){ return !!(store && store.role==="manager"); }
function sid(){ return store ? store.id : null; }

/* ---------- utils ---------- */
function ymd(d){return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0")}
function parseYmd(s){const p=s.split("-").map(Number);return new Date(p[0],p[1]-1,p[2])}
function addDays(s,n){const d=parseYmd(s);d.setDate(d.getDate()+n);return ymd(d)}
function md(s){const d=parseYmd(s);return (d.getMonth()+1)+"/"+d.getDate()+"("+WD[d.getDay()]+")"}
function esc(v){return String(v==null?"":v).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
function num(v){if(v==null||v==="")return null;const n=parseFloat(String(v).replace(/[^\d.\-]/g,""));return isFinite(n)?n:null}
function fmt(n){if(n==null)return "—";const r=Math.round(n*100)/100;return String(r)}
function nz(n,d){n=typeof n==="string"?num(n):n;return typeof n==="number"&&isFinite(n)?n:d}
function countPath(date,meal){return "counts/"+date+"_"+meal}
function prepPath(date,meal){return "prep/"+date+"_"+meal}
function idOf(path){return path.split("/")[1]}
function toast(msg){const t=document.getElementById("toast");t.textContent=msg;t.hidden=false;clearTimeout(toast._t);toast._t=setTimeout(()=>{t.hidden=true},2800)}
function lsGet(k){try{return JSON.parse(localStorage.getItem(k))}catch(e){return null}}
function lsSet(k,v){try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}}
function configured(){ return !!(cfg.supabaseUrl && cfg.supabaseAnonKey) && !/YOUR_/.test(cfg.supabaseUrl+cfg.supabaseAnonKey); }
function ready(){ return !!(sb && session); }
function must(res){ if(res && res.error) throw res.error; return res; }

/* ---------- Japanese public holidays (祝日法, 2020年以降のルール) ---------- */
const holCache = {};
function nthMonday(y, m, n){ const d=new Date(y,m-1,1); const first=(8-d.getDay())%7+1; return first+(n-1)*7; }
function equinox(y, base){ return Math.floor(base + 0.242194*(y-1980) - Math.floor((y-1980)/4)); }
function holidaysOf(y){
  if(holCache[y]) return holCache[y];
  const h = {};
  const put=(m,d,name)=>{ h[ymd(new Date(y,m-1,d))]=name; };
  put(1,1,"元日"); put(1,nthMonday(y,1,2),"成人の日"); put(2,11,"建国記念の日"); put(2,23,"天皇誕生日");
  put(3,equinox(y,20.8431),"春分の日"); put(4,29,"昭和の日"); put(5,3,"憲法記念日"); put(5,4,"みどりの日"); put(5,5,"こどもの日");
  put(7,nthMonday(y,7,3),"海の日"); put(8,11,"山の日"); put(9,nthMonday(y,9,3),"敬老の日"); put(9,equinox(y,23.2488),"秋分の日");
  put(10,nthMonday(y,10,2),"スポーツの日"); put(11,3,"文化の日"); put(11,23,"勤労感謝の日");
  Object.keys(h).forEach(k=>{ const mid=addDays(k,1), nx=addDays(k,2);
    if(h[nx] && !h[mid] && parseYmd(mid).getDay()!==0) h[mid]="国民の休日"; });
  Object.keys(h).sort().forEach(k=>{ if(parseYmd(k).getDay()===0){ let d=addDays(k,1); while(h[d]) d=addDays(d,1); h[d]="振替休日"; } });
  return holCache[y]=h;
}
function holidayName(date){ const y=+date.slice(0,4); return holidaysOf(y)[date] || holidaysOf(y-1)[date] || null; }

function dayType(date){
  const ov = settings.overrides && settings.overrides[date];
  if(ov==="pre"||ov==="weekday") return {type:ov, manual:true, why:"手動"};
  const wd = parseYmd(date).getDay();
  if((settings.preWeekdays||[]).includes(wd)) return {type:"pre", manual:false, why:WD[wd]+"曜"};
  const next = holidayName(addDays(date,1));
  if(settings.holidayEve!==false && next) return {type:"pre", manual:false, why:"明日は"+next};
  return {type:"weekday", manual:false, why:"自動"};
}

/* the priority + quantity engine */
// need = threshold + what the coming service is expected to use − stock
function judge(item, stock, type, meal){
  const th = nz(type==="pre"?item.thPre:item.thWeekday, 0);
  const use = meal ? Math.max(0, nz(item[useKey(meal, type)], 0)) : 0;
  const target = th + use;
  if(stock==null) return {th, use, target, stock:null, level:"unk", need:null, score:0, ratio:null};
  const short = Math.max(0, target - stock);
  let need = short;
  const batch = nz(item.batch,0);
  if(short>0 && batch>0) need = Math.ceil(short/batch - 1e-9)*batch;
  const ratio = target>0 ? stock/target : 1;
  const weight = Math.min(5, Math.max(1, nz(item.weight,3)));
  const score = target>0 ? Math.max(0,1-ratio)*weight : 0;
  let level;
  if(short<=0) level="ok";
  else if(ratio<=settings.emptyRatio || score>=settings.hiScore) level="high";
  else if(score>=settings.midScore) level="mid";
  else level="low";
  return {th, use, target, stock, level, need, score, ratio, short};
}

/* ---------- writes: one at a time per record ---------- */
const chains = {};
function write(key, fn){
  const p = (chains[key]||Promise.resolve()).then(fn).then(must).catch(onWriteErr);
  chains[key] = p.catch(()=>{});
  return p;
}
function onWriteErr(e){
  const status = e && (e.status || e.code);
  if(!navigator.onLine) toast("オフラインのため保存できませんでした。通信が戻ったらもう一度");
  else if(status===401 || status==="PGRST301" || status==="42501") toast("ログインの期限が切れました。もう一度ログインしてください");
  else if(status==="42703" || status==="PGRST204") toast("データベースの更新が必要です。Supabase で migrate-v9-usage.sql を実行してください");
  else toast("保存に失敗しました（"+(e && e.message ? e.message : "通信エラー")+"）");
  refreshAll();
  throw e;
}

/* ---------- reads ---------- */
function rowToItem(r){
  return {id:r.id, name:r.name, cat:r.cat, unit:r.unit, weight:r.weight, thWeekday:r.th_weekday, thPre:r.th_pre,
          batch:r.batch, step:r.step, memo:r.memo||"", order:r.sort, sample:r.sample,
          useLunchWd:r.use_lunch_weekday, useLunchPre:r.use_lunch_pre, useDinnerWd:r.use_dinner_weekday, useDinnerPre:r.use_dinner_pre};
}
async function loadMemberships(){
  const {data, error} = await sb.from("members").select("role, store_id, stores(id, name)").eq("user_id", session.user.id);
  if(error) throw error;
  const list = (data||[]).filter(r=>r.stores).map(r=>({id:r.store_id, name:r.stores.name, role:r.role}));
  if(isAdminUser){   // admins can work in every store as a manager
    const all = await sb.from("stores").select("id, name");
    if(!all.error) (all.data||[]).forEach(s=>{ const m = list.find(x=>x.id===s.id); if(m) m.role = "manager"; else list.push({id:s.id, name:s.name, role:"manager"}); });
  }
  stores = list.sort((a,b)=>a.name.localeCompare(b.name, "ja"));
}
async function loadItems(){
  const {data, error} = await sb.from("items").select("*").eq("store_id", sid()).order("sort", {ascending:true});
  if(error) throw error;
  items = (data||[]).map(rowToItem).sort((a,b)=>nz(a.order,0)-nz(b.order,0));
}
async function loadSettings(){
  const {data, error} = await sb.from("settings").select("data").eq("store_id", sid()).eq("id","main").maybeSingle();
  if(error) throw error;
  settings = Object.assign({}, DEFAULT_SETTINGS, data && data.data ? data.data : {});
}
async function loadDay(){
  const token = ++dayToken;
  const d = view.date, prev = addDays(d,-1);
  const cIds = [prev+"_dinner", d+"_lunch", d+"_dinner"];
  const pIds = [d+"_lunch", d+"_dinner"];
  const [c, p] = await Promise.all([
    sb.from("counts").select("*").eq("store_id", sid()).in("id", cIds),
    sb.from("prep").select("*").eq("store_id", sid()).in("id", pIds)
  ]);
  if(c.error) throw c.error;
  if(p.error) throw p.error;
  if(token!==dayToken) return;          // the day changed while loading
  cIds.forEach(id=>{ const r=(c.data||[]).find(x=>x.id===id); docs["counts/"+id] = r ? {date:r.day, meal:r.meal, values:r.vals||{}, savedAt:r.saved_at} : null; });
  pIds.forEach(id=>{ const r=(p.data||[]).find(x=>x.id===id); docs["prep/"+id] = r ? {date:r.day, meal:r.meal, done:r.done||{}} : null; });
}
async function guarded(fn){
  try{ await fn(); connWarn=false; }
  catch(e){ connWarn=true; if(e && (e.status===401 || e.code==="PGRST301")) await sb.auth.refreshSession().catch(()=>{}); }
}
let refreshTimer = null;
function refreshSoon(which){
  refreshSoon.pending = Object.assign(refreshSoon.pending||{}, {[which]:true});
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async ()=>{
    const p = refreshSoon.pending; refreshSoon.pending = {};
    if(!ready() || !store) return;
    await guarded(async ()=>{
      const jobs=[];
      if(p.items) jobs.push(loadItems());
      if(p.settings) jobs.push(loadSettings());
      if(p.day) jobs.push(loadDay());
      await Promise.all(jobs);
    });
    queueRender();
  }, 250);
}
function refreshAll(){ refreshSoon("items"); refreshSoon("settings"); refreshSoon("day"); }

async function startData(){
  membershipLoaded = false; itemsLoaded = false; store = null; render();
  await guarded(async()=>{ await checkAdmin(); await loadMemberships(); });
  membershipLoaded = true;
  if(view.tab==="admin") loadAdmin();
  const saved = lsGet("shikomi:store");
  const pick = stores.find(s=>s.id===saved) || (stores.length===1 ? stores[0] : null);
  if(pick) await openStore(pick); else render();
}
async function openStore(s){
  if(channel && sb) sb.removeChannel(channel);
  channel = null;
  store = s; lsSet("shikomi:store", s.id);
  items = []; itemsLoaded = false; settings = Object.assign({}, DEFAULT_SETTINGS);
  Object.keys(docs).forEach(k=>delete docs[k]);
  if(!isManager() || view.tab==="admin") view.tab = "today";
  view.step = null; acctOpen = false; logRows = null; usageRows = null;
  render();
  await guarded(()=>Promise.all([loadItems(), loadSettings(), loadDay()]));
  if(store!==s) return;                 // switched again while loading
  itemsLoaded = true;
  if(view.tab==="items") loadUsage();
  queueRender(true);
  const f = {filter:"store_id=eq."+s.id};
  channel = sb.channel("shikomi-"+s.id)
    .on("postgres_changes", Object.assign({event:"*", schema:"public", table:"items"}, f),    ()=>refreshSoon("items"))
    .on("postgres_changes", Object.assign({event:"*", schema:"public", table:"settings"}, f), ()=>refreshSoon("settings"))
    .on("postgres_changes", Object.assign({event:"*", schema:"public", table:"counts"}, f),   ()=>refreshSoon("day"))
    .on("postgres_changes", Object.assign({event:"*", schema:"public", table:"prep"}, f),     ()=>refreshSoon("day"))
    .subscribe();
}
function stopData(){
  if(channel && sb) sb.removeChannel(channel);
  channel = null; items = []; itemsLoaded = false; stores = []; store = null; membershipLoaded = false; acctOpen = false;
  isAdminUser = false; adm = {stores:null, members:[], users:[], loading:false, err:""}; admArm = null; admCreated = null;
  if(view.tab==="admin") view.tab = "today";
  Object.keys(docs).forEach(k=>delete docs[k]);
}

async function boot(){
  if(!configured() || !window.supabase){ authChecked = true; render(); return; }
  sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {auth:{persistSession:true, autoRefreshToken:true}});
  const {data} = await sb.auth.getSession();
  session = data ? data.session : null;
  authChecked = true;
  sb.auth.onAuthStateChange((_ev, s)=>{
    const was = !!session; session = s;
    if(!!s !== was){ if(s) startData(); else { stopData(); render(); } }
  });
  if(session) startData(); else render();
}

function changeDay(){
  if(!ready() || !store) return;
  render();
  guarded(loadDay).then(()=>queueRender(true));
}

function saveSettings(patch){
  settings = Object.assign({}, settings, patch);
  queueRender(true);
  if(!ready() || !isManager()) return;
  const body = {preWeekdays:settings.preWeekdays, holidayEve:settings.holidayEve!==false, overrides:settings.overrides,
                hiScore:settings.hiScore, midScore:settings.midScore, emptyRatio:settings.emptyRatio, notices:noticeList()};
  write("settings", ()=>sb.from("settings").upsert({store_id:sid(), id:"main", data:body, updated_at:new Date().toISOString()}, {onConflict:"store_id,id"})).catch(()=>{});
}

/* ---------- step helpers ---------- */
function autoStep(){
  const now = new Date(), m = now.getHours()*60+now.getMinutes();
  let i = m < 14*60+30 ? 0 : m < 16*60+30 ? 1 : m < 21*60 ? 2 : 3;
  const s = STEPS[i];
  if(s.kind==="count" && countComplete(docs[countPath(view.date,s.meal)]) && i<3) i++;
  return STEPS[i].key;
}
function stepInfo(key){ return STEPS.find(s=>s.key===key) || STEPS[0]; }
function spanOf(s){ return s.time+"〜"+s.end; }
function stockSource(step){
  // lunch prep uses last night's 21:00 count, dinner prep uses today's 15:00 count
  if(step.meal==="lunch") return {path:countPath(addDays(view.date,-1),"dinner"), date:addDays(view.date,-1), step:"count-dinner", label:"前日のディナー後の在庫チェック"};
  return {path:countPath(view.date,"lunch"), date:view.date, step:"count-lunch", label:"本日のランチ後の在庫チェック"};
}
// a prep entry is "done" (仕込んだ) or "skipped" (仕込めなかった); entries saved before v7 have no status and count as done
function entryStatus(e){ return e ? (e.status==="skipped" ? "skipped" : "done") : null; }
const SKIP_REASONS = ["材料がない", "時間が足りない", "機材が使えない", "その他"];
// a stock count is finished only when every item has a number (0 counts as a number)
function countMissing(doc){ return items.filter(it=>num(doc && doc.values ? doc.values[it.id] : null)==null); }
function countComplete(doc){ return !!doc && !countMissing(doc).length; }
// steps are locked in order for today onwards; past days stay open so a forgotten count can always be filled in
function inOrder(){ return view.date >= ymd(new Date()); }
// for one meal of the viewed day: which items had to be prepped, and which of them still have no entry
function prepProgress(meal){
  const step = STEPS.find(s=>s.kind==="prep" && s.meal===meal);
  const src = docs[stockSource(step).path];
  if(src===undefined) return {loading:true, required:[], pending:[], skipped:0};
  if(!countComplete(src)) return {waiting:true, missing:countMissing(src).length, required:[], pending:[], skipped:0};   // stock unknown for some items: cannot tell what is required
  const dt = dayType(view.date).type;
  const required = items.filter(it=>{ const l=judge(it, num(src.values&&src.values[it.id]), dt, meal).level; return l==="high"||l==="mid"||l==="low"; });
  const done = (docs[prepPath(view.date,meal)]||{}).done||{};
  return {required, pending: required.filter(it=>!done[it.id]), skipped: required.filter(it=>entryStatus(done[it.id])==="skipped").length};
}
// the stock count after a service stays closed until that service's prep has an entry for every required item
function countLock(meal){
  if(!inOrder() || docs[countPath(view.date,meal)]) return null;   // already saved once: keep it editable
  const p = prepProgress(meal);
  if(p.loading) return {loading:true};
  return p.waiting || p.pending.length ? p : null;
}
function stepStatus(step){
  if(step.kind==="count"){
    const doc = docs[countPath(view.date,step.meal)];
    if(doc) return countComplete(doc) ? {t:"入力済",c:"done"} : {t:"入力途中・残り"+countMissing(doc).length,c:"lock"};
    const lock = countLock(step.meal);
    return lock && !lock.loading ? {t:"仕込み入力待ち",c:"lock"} : {t:"未入力",c:""};
  }
  const p = prepProgress(step.meal);
  if(p.loading || p.waiting) return {t:"在庫待ち",c:""};
  if(!p.required.length) return {t:"仕込み不要",c:"done"};
  if(p.pending.length) return {t:(p.required.length-p.pending.length)+"/"+p.required.length,c:""};
  return {t: p.skipped ? "完了・できず"+p.skipped : "完了", c:"done"};
}

/* ---------- render ---------- */
function editingInMain(){
  const a = document.activeElement;
  return a && a.closest && a.closest("#main") && (a.tagName==="INPUT"||a.tagName==="SELECT"||a.tagName==="TEXTAREA");
}
function queueRender(force){
  if(renderQueued && !force) return;
  if(!force && editingInMain()){ renderQueued=true; return; } // finish on focusout
  render();
}
document.addEventListener("focusout", ()=>{ setTimeout(()=>{ if(renderQueued && !editingInMain()){ renderQueued=false; render(); } }, 0); });

function render(){
  renderQueued=false;
  const main = document.getElementById("main");
  const tabs = document.getElementById("tabs");
  if(!authChecked){ return; }
  renderAccount();
  tabs.hidden = true;
  if(!configured() || !window.supabase){ main.innerHTML = renderSetup(); return; }
  if(!session){ main.innerHTML = renderLogin(); return; }
  const warn = connWarn ? `<div class="banner warn"><b>データを読み込めませんでした</b><span>Wi-Fiを確認してください。</span><button class="btn" data-act="reload">もう一度読み込む</button></div>` : "";
  if(!membershipLoaded){ main.innerHTML = warn + `<div class="empty-state"><b>読み込み中…</b>店舗の情報を確認しています。</div>`; return; }
  document.getElementById("tab-admin").hidden = !isAdminUser;
  if(view.tab==="admin" && isAdminUser){
    tabs.hidden = false;
    document.querySelectorAll(".tabs button").forEach(b=>b.setAttribute("aria-selected", String(b.dataset.tab==="admin")));
    main.innerHTML = warn + renderAdmin(); return;
  }
  if(!stores.length){ main.innerHTML = warn + renderNoStore(); return; }
  if(!store){ main.innerHTML = warn + renderStorePicker(); return; }
  if(!isManager()) view.tab = "today";
  tabs.hidden = !isManager() && !isAdminUser;   // staff see only today's prep
  document.querySelectorAll(".tabs button").forEach(b=>b.setAttribute("aria-selected", String(b.dataset.tab===view.tab)));
  let h = warn;
  if(!itemsLoaded){ main.innerHTML = h + `<div class="empty-state"><b>読み込み中…</b>仕込み食材と在庫を読み込んでいます。</div>`; return; }
  if(view.tab==="today") h += renderToday();
  else if(view.tab==="items") h += renderItems();
  else if(view.tab==="log") h += renderLog();
  else h += renderRules();
  main.innerHTML = h;
  main.querySelectorAll(".mf-memo textarea").forEach(fitTextarea);
}

function renderAccount(){
  const btn = document.getElementById("acct"), menu = document.getElementById("acctmenu");
  if(!session){ btn.hidden = true; menu.hidden = true; return; }
  btn.hidden = false;
  btn.innerHTML = store ? `<b>${esc(store.name)}</b><span class="role role-${store.role}">${ROLE_LABEL[store.role]||""}</span>` : `<b>アカウント</b>`;
  btn.setAttribute("aria-expanded", String(acctOpen));
  menu.hidden = !acctOpen;
  if(!acctOpen) return;
  menu.innerHTML = `<div class="am-who">${esc(session.user ? session.user.email : "")}${isAdminUser?`<span class="role role-admin">管理者</span>`:""}</div>
    ${isAdminUser?`<button class="am-item" data-act="tab" data-tab="admin">店舗・ユーザ管理</button>`:""}
    ${stores.length>1 ? `<div class="am-sec">店舗を切り替える</div>${stores.map(s=>`<button class="am-item ${store&&s.id===store.id?"cur":""}" data-act="pickStore" data-id="${esc(s.id)}">${esc(s.name)}<span class="role role-${s.role}">${ROLE_LABEL[s.role]||""}</span></button>`).join("")}` : ""}
    <button class="am-item am-logout ${pendingLogout?"arm":""}" data-act="logout">${pendingLogout?"本当にログアウトする":"ログアウト"}</button>
    <div class="am-ver">バージョン ${esc(APP_VERSION)}</div>`;
}
function renderNoStore(){
  return `<div class="gate"><h2>店舗が登録されていません</h2>
    <p class="help">このアカウント（${esc(session.user ? session.user.email : "")}）は、まだどの店舗にも登録されていません。${isAdminUser?"「店舗・ユーザ管理」で店舗を追加してください。":"管理者に、店舗への登録を依頼してください。"}</p>
    ${isAdminUser?`<div><button class="btn primary" data-act="tab" data-tab="admin">店舗・ユーザ管理を開く</button></div>`:""}
    <div><button class="btn" data-act="logout">${pendingLogout?"本当にログアウトする":"ログアウト"}</button></div></div>`;
}
function renderStorePicker(){
  return `<div class="gate"><h2>店舗を選んでください</h2>
    <p class="help">このアカウントは複数の店舗に登録されています。あとから右上のメニューで切り替えられます。</p>
    <div class="picker">${stores.map(s=>`<button class="btn picker-item" data-act="pickStore" data-id="${esc(s.id)}"><b>${esc(s.name)}</b><span class="role role-${s.role}">${ROLE_LABEL[s.role]||""}</span></button>`).join("")}</div></div>`;
}

function renderSetup(){
  const noLib = configured() && !window.supabase;
  return `<div class="gate">
    <h2>${noLib?"接続ライブラリを読み込めませんでした":"初期設定が必要です"}</h2>
    ${noLib?`<p class="help">インターネットに接続してから、ページを再読み込みしてください。</p>`:
    `<p class="help">データの保存先（Supabase）がまだ設定されていません。管理者の方は README の手順で設定してください。</p>
    <ol class="help"><li>Supabase でプロジェクトを作り、<code>supabase/schema.sql</code> を実行する</li>
    <li><code>config.js</code> に Project URL と anon key を書く</li><li>GitHub に置き直して、このページを再読み込みする</li></ol>`}
  </div>`;
}
function renderLogin(){
  const saved = lsGet("shikomi:lastEmail") || "";
  return `<div class="gate">
    <p class="hello"><img src="icons/logo-mark.svg" alt="" width="64" height="64"><span>DANDORI<small>仕込み・在庫チェック</small></span></p>
    <h2>ログイン</h2>
    <p class="help">店舗の iPad は店舗用のアカウント、店長は自分のアカウントでログインします。一度ログインすると、その端末ではログインしたままになります。</p>
    <form id="login" autocomplete="on">
      <label for="login-email">メールアドレス<input id="login-email" name="email" type="email" autocomplete="username" required value="${esc(saved)}"></label>
      <label for="login-pass">パスワード<input id="login-pass" name="password" type="password" autocomplete="current-password" required></label>
      ${loginError?`<p class="err">${esc(loginError)}</p>`:""}
      <button class="btn primary" type="submit" id="login-btn">ログイン</button>
    </form>
  </div>`;
}

function renderToday(){
  if(!view.step) view.step = autoStep();
  const today = ymd(new Date());
  const dt = dayType(view.date);
  let h = renderNotice() + `<div class="daybar">
    <button class="btn" data-act="day" data-n="-1" aria-label="前の日">‹ 前日</button>
    <span class="date num">${esc(md(view.date))}${holidayName(view.date)?`<span class="holname">${esc(holidayName(view.date))}</span>`:""}</span>
    <button class="btn" data-act="day" data-n="1" aria-label="次の日">翌日 ›</button>
    ${view.date!==today?`<button class="btn" data-act="today">今日に戻る</button>`:""}
    ${isManager()
      ? `<button class="daytype ${dt.type==="pre"?"pre":""}" data-act="toggleDay" title="タップで平日／休日前を切り替え">${dt.type==="pre"?"休日前":"平日"}の閾値<small>${esc(dt.why)}</small></button>`
      : `<span class="daytype ro ${dt.type==="pre"?"pre":""}">${dt.type==="pre"?"休日前":"平日"}の閾値<small>${esc(dt.why)}</small></span>`}
  </div>`;
  const autoKey = view.date===today ? autoStep() : null;
  h += `<div class="rail" role="tablist" aria-label="今日のタイミング">`;
  STEPS.forEach(s=>{
    const st = stepStatus(s);
    const isNow = s.key===autoKey;
    h += `<button class="ticket kind-${s.kind}" role="tab" data-act="step" data-key="${s.key}" aria-current="${s.key===view.step}">
      <span class="st ${isNow&&st.c!=="done"?"now":st.c}">${isNow&&st.c!=="done"?"いま":esc(st.t)}</span>
      <span class="t num">${s.time}<small>〜${s.end}</small></span><span class="l">${esc(s.label)}</span>
      <span class="s">${s.kind==="prep"?"足りない分を仕込む":"残っている量を入力"}${isNow&&st.c!=="done"?" ・ "+esc(st.t):""}</span>
    </button>`;
  });
  h += `</div>`;
  if(!items.length){
    return h + `<div class="empty-state"><b>仕込み食材がまだ登録されていません</b>「仕込み食材マスタ」で食材ごとに平日・休日前の閾値と重みを登録すると、ここに必要な仕込み量と優先度が出ます。${isManager()?`<button class="btn primary" data-act="tab" data-tab="items">食材を登録する</button>`:`店長に登録を依頼してください。`}</div>`;
  }
  const step = stepInfo(view.step);
  return h + (step.kind==="prep" ? renderPrep(step, dt.type) : renderCount(step, dt.type));
}

/* ---------- 店長コメント (up to NOTICE_MAX notices per store, shown at the top for everyone) ---------- */
// settings.notices = [{id, text, img (data:image URL or ""), from ("YYYY-MM-DD" or null), until (same or null), at}], newest first
// (v11–v14 kept a single settings.notice; it is read as a one-item list until the next save)
const NOTICE_MAX = 5;
function noticeState(n){
  if(!n || (!n.text && !n.img)) return null;
  const t = ymd(new Date());
  if(n.until && t > n.until) return "expired";
  if(n.from && t < n.from) return "future";
  return "active";
}
function noticeList(){
  const raw = Array.isArray(settings.notices) ? settings.notices : settings.notice ? [Object.assign({id:"n0"}, settings.notice)] : [];
  return raw.filter(n=>n && typeof n==="object" && typeof n.id==="string" && noticeState(n));
}
function safeImg(u){ return typeof u==="string" && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(u) ? u : ""; }
const NOTICE_SPANS = [["today","今日だけ"],["tomorrow","明日まで"],["range","日付を指定"],["none","消すまで"]];
function noticeSpanOf(n){
  const t = ymd(new Date());
  if(!n) return "today";
  if(!n.until) return "none";
  if(n.from && n.from!==t) return "range";
  return n.until===t ? "today" : n.until===addDays(t,1) ? "tomorrow" : "range";
}
function noticeSpanLabel(n){
  const t = ymd(new Date());
  if(!n.until) return "";
  if(n.from && n.from>t) return md(n.from)+"〜"+md(n.until);
  return n.until===t ? "今日だけ" : md(n.until)+"まで";
}
function noticeForm(n){
  const d = noticeDraft, img = safeImg(d.img);
  return `<form class="notice-ed" id="noticeForm">
      <label class="ne-h" for="notice-text">${n ? "店長コメントを直す" : "店長コメントを追加"}<small>この店舗の全員の画面のいちばん上に出ます</small></label>
      <textarea id="notice-text" data-act="noticeText" rows="2" maxlength="300" placeholder="例：LINE クーポン実施中です！ 味玉が多めに出そうです">${esc(d.text)}</textarea>
      <div class="ne-row ne-img">
        ${img ? `<img src="${img}" alt="添付した画像">` : ""}
        <label class="btn" for="notice-file">${d.busy ? "画像を読み込み中…" : img ? "画像を変える" : "画像をつける"}</label>
        <input id="notice-file" type="file" accept="image/*" data-act="noticeFile" hidden>
        ${img ? `<button type="button" class="btn" data-act="noticeImgOff">画像を外す</button>` : `<span class="ne-l">クーポンやチラシの画像（任意）</span>`}
      </div>
      <div class="ne-row"><span class="ne-l">表示する期間</span>${NOTICE_SPANS.map(([k,l])=>`<button type="button" class="nchip" data-act="noticeSpan" data-k="${k}" aria-pressed="${d.span===k}">${l}</button>`).join("")}</div>
      ${d.span==="range" ? `<div class="ne-row"><label class="ne-date" for="notice-from">開始<input id="notice-from" type="date" data-act="noticeFrom" value="${esc(d.from)}"></label><span>〜</span><label class="ne-date" for="notice-until">終了<input id="notice-until" type="date" data-act="noticeUntil" value="${esc(d.until)}"></label></div>` : ""}
      ${d.err ? `<p class="err">${esc(d.err)}</p>` : ""}
      <div class="ne-row"><button type="submit" class="btn primary" ${d.busy?"disabled":""}>表示する</button><button type="button" class="btn" data-act="noticeCancel">やめる</button>${n?`<button type="button" class="btn ne-clear" data-act="noticeClear">このコメントを消す</button>`:""}</div>
    </form>`;
}
function noticeCard(n, mgr){
  const span = noticeSpanLabel(n), img = safeImg(n.img);
  return `<section class="notice ${img?"has-img":""}" aria-label="店長コメント">
      <span class="nt-l">店長から</span>
      <p class="nt-t">${esc(n.text||"")}</p>
      <span class="nt-side">${span?`<span class="nt-m">${esc(span)}</span>`:""}${mgr?`<button class="btn nt-e" data-act="noticeEdit" data-id="${esc(n.id)}">編集</button>`:""}</span>
      ${img ? `<button class="nt-img" data-act="zoomNotice" data-id="${esc(n.id)}" aria-label="画像を大きく表示"><img src="${img}" alt="店長コメントの画像"><span>タップで大きく表示</span></button>` : ""}
    </section>`;
}
function renderNotice(){
  const mgr = isManager(), list = noticeList(), editing = mgr && noticeEdit && noticeDraft ? noticeEdit : null;
  const active = list.filter(n=>noticeState(n)==="active");
  const future = mgr ? list.filter(n=>noticeState(n)==="future") : [];
  let h = editing==="new" ? noticeForm(null) : "";
  for(const n of active) h += editing===n.id ? noticeForm(n) : noticeCard(n, mgr);
  for(const n of future) h += editing===n.id ? noticeForm(n)
    : `<div class="notice-plan"><span><b>予約中の店長コメント</b>${esc(md(n.from))}から表示されます：${esc((n.text||"画像のみ").slice(0,40))}</span><button class="btn" data-act="noticeEdit" data-id="${esc(n.id)}">編集</button></div>`;
  if(mgr && editing!=="new"){
    const live = active.length + future.length;
    if(!live) h += `<button class="notice-add" data-act="noticeEdit" data-id="new">＋ 店長コメントを書く<small>クーポンや今日の注意など。画像もつけられます。全員の画面の上に目立つように出ます</small></button>`;
    else if(live < NOTICE_MAX) h += `<button class="notice-add mini" data-act="noticeEdit" data-id="new">＋ 店長コメントを追加<small>あと ${NOTICE_MAX-live} 件まで</small></button>`;
    else h += `<p class="notice-max">店長コメントは ${NOTICE_MAX} 件までです。追加するときは、どれかを消してください。</p>`;
  }
  const z = noticeZoom ? active.find(n=>n.id===noticeZoom) : null, zi = z ? safeImg(z.img) : "";
  if(zi) h += `<div class="lightbox" data-act="zoomClose" role="dialog" aria-label="画像を拡大表示"><img src="${zi}" alt="店長コメントの画像"><span>タップで閉じる</span></div>`;
  return h ? `<div class="notices">${h}</div>` : "";
}
// shrink a photo so several fit comfortably in the settings row (long edge 1400px, about 220KB or less)
function readNoticeImage(file){
  return new Promise((resolve, reject)=>{
    const url = URL.createObjectURL(file), im = new Image();
    im.onload = ()=>{
      URL.revokeObjectURL(url);
      const scale = Math.min(1, 1400/Math.max(im.naturalWidth, im.naturalHeight));
      const c = document.createElement("canvas");
      c.width = Math.round(im.naturalWidth*scale); c.height = Math.round(im.naturalHeight*scale);
      const g = c.getContext("2d"); g.fillStyle="#fff"; g.fillRect(0,0,c.width,c.height); g.drawImage(im,0,0,c.width,c.height);
      let q = 0.85, out = c.toDataURL("image/jpeg", q);
      while(out.length > 300000 && q > 0.45){ q -= 0.1; out = c.toDataURL("image/jpeg", q); }
      resolve(out);
    };
    im.onerror = ()=>{ URL.revokeObjectURL(url); reject(new Error("画像を読み込めませんでした（JPEG・PNG・WebP の画像を選んでください）")); };
    im.src = url;
  });
}
function saveNoticeList(list){ saveSettings({notices:list, notice:null}); }
function saveNotice(){
  if(!isManager() || !noticeDraft || noticeDraft.busy) return;
  const d = noticeDraft, text = d.text.trim(), img = safeImg(d.img), isNew = noticeEdit==="new";
  if(!text && !img){
    if(isNew){ d.err = "文章か画像を入れてください"; render(); return; }
    clearNotice(); return;
  }
  const today = ymd(new Date());
  let from = null, until = null;
  if(d.span==="today") until = today;
  else if(d.span==="tomorrow") until = addDays(today,1);
  else if(d.span==="range"){
    if(!d.from || !d.until){ d.err = "開始日と終了日を選んでください"; render(); return; }
    if(d.until < d.from){ d.err = "終了日は開始日より後にしてください"; render(); return; }
    if(d.until < today){ d.err = "終了日が過ぎています"; render(); return; }
    from = d.from; until = d.until;
  }
  let list = noticeList().filter(n=>noticeState(n)!=="expired");
  const rec = {id: isNew ? Date.now().toString(36)+Math.random().toString(36).slice(2,6) : noticeEdit, text, img, from, until, at:new Date().toISOString()};
  if(!isNew && list.some(n=>n.id===rec.id)) list = list.map(n=>n.id===rec.id ? rec : n);
  else {
    if(list.length >= NOTICE_MAX){ d.err = `店長コメントは ${NOTICE_MAX} 件までです。どれかを消してから追加してください`; render(); return; }
    list = [rec].concat(list);
  }
  noticeEdit = false; noticeDraft = null;
  saveNoticeList(list);
  toast(from && from > today ? md(from)+"から表示します" : "店長コメントを表示しました");
}
function clearNotice(){
  const id = noticeEdit;
  noticeEdit = false; noticeDraft = null;
  saveNoticeList(noticeList().filter(n=>n.id!==id && noticeState(n)!=="expired"));
  toast("店長コメントを消しました");
}

function renderPrep(step, type){
  const src = stockSource(step);
  const srcDoc = docs[src.path];
  const pPath = prepPath(view.date, step.meal);
  const done = ((docs[pPath]||{}).done)||{};
  const qtyDraft = prepQty[pPath]||{};
  const rows = items.map(it=>{
    const stock = srcDoc && srcDoc.values ? num(srcDoc.values[it.id]) : null;
    return {it, j:judge(it, stock, type, step.meal)};
  });
  rows.sort((a,b)=>LV[a.j.level].rank-LV[b.j.level].rank || b.j.score-a.j.score || nz(a.it.order,0)-nz(b.it.order,0));
  const active = rows.filter(r=>r.j.level!=="ok");
  const ok = rows.filter(r=>r.j.level==="ok");
  const cnt = k=>rows.filter(r=>r.j.level===k).length;
  const required = active.filter(r=>r.j.level!=="unk");
  const doneN = required.filter(r=>entryStatus(done[r.it.id])==="done").length;
  const skipN = required.filter(r=>entryStatus(done[r.it.id])==="skipped").length;
  const leftN = required.length - doneN - skipN;
  const countStep = STEPS.find(s=>s.kind==="count" && s.meal===step.meal);

  let h = `<section class="sec-head"><h2>${esc(step.label)} <span class="num">${spanOf(step)}</span></h2>
    <span class="sub">在庫は ${esc(src.label)} の入力値 ・ ${type==="pre"?"休日前":"平日"}の閾値＋使う見込みで計算</span></section>`;
  if(srcDoc===undefined) return h + `<div class="banner">在庫を読み込み中…</div>`;
  if(!countComplete(srcDoc) && inOrder()) return h + waitingForCount(step);
  if(srcDoc && !countComplete(srcDoc)) h += `<div class="banner warn"><b>${esc(md(src.date))} の${esc(stepInfo(src.step).label)}が途中です（残り ${countMissing(srcDoc).length} 件）</b><button class="btn primary" data-act="goto" data-date="${src.date}" data-key="${src.step}">続きを入力する</button></div>`;
  else if(!srcDoc) h += `<div class="banner warn"><b>${esc(md(src.date))} の${esc(stepInfo(src.step).label)}が未入力です</b><span>在庫が分からないため必要量を出せません。閾値を目安に仕込むか、先に在庫を入力してください。</span><button class="btn primary" data-act="goto" data-date="${src.date}" data-key="${src.step}">在庫を入力する</button></div>`;
  h += `<div class="summary">
    <span class="pill lv-high">高 ${cnt("high")}</span><span class="pill lv-mid">中 ${cnt("mid")}</span><span class="pill lv-low">低 ${cnt("low")}</span>
    ${cnt("unk")?`<span class="pill lv-unk">在庫不明 ${cnt("unk")}</span>`:""}<span class="pill lv-ok">足りている ${ok.length}</span>
    <span class="pill lv-done">仕込んだ ${doneN}</span>${skipN?`<span class="pill lv-skip">できなかった ${skipN}</span>`:""}
    ${required.length?(leftN?`<span class="pill lv-left">未入力 ${leftN}</span>`:`<span class="pill lv-done">入力完了</span>`):""}</div>`;
  if(required.length && leftN)
    h += `<p class="lockhint">すべての食材を「仕込んだ」か「できなかった」にすると、${esc(countStep.label)}に進めます。</p>`;
  else if(required.length)
    h += `<div class="banner okb"><b>仕込みの入力が終わりました</b><span>${esc(countStep.label)}（${spanOf(countStep)}）に進めます。</span><button class="btn" data-act="step" data-key="${countStep.key}">${esc(countStep.label)}へ</button></div>`;
  if(active.length){
    h += `<div class="list">` + active.map(r=>prepRow(r, done, qtyDraft, pPath)).join("") + `</div>`;
  } else if(srcDoc){
    h += `<div class="empty-state"><b>すべて閾値を満たしています</b>この回は追加の仕込みは不要です。</div>`;
  }
  if(ok.length){
    h += `<details class="okgrp"><summary>足りている食材 ${ok.length}件</summary><div class="list">` + ok.map(r=>prepRow(r, done, qtyDraft, pPath)).join("") + `</div></details>`;
  }
  return h;
}

// shown instead of a step whose starting stock is not fully counted yet
function waitingForCount(prepStep){
  const src = stockSource(prepStep), doc = docs[src.path], miss = countMissing(doc);
  return `<div class="locked">
    <b>先に${esc(src.label)}を終わらせてください</b>
    <p>${doc ? `${esc(md(src.date))} の在庫が、まだ ${miss.length} 件入力されていません。` : `${esc(md(src.date))} の在庫がまだ入力されていません。`}全部入力すると、${esc(prepStep.label)}に進めます。${prepStep.meal==="lunch" ? "昨日の入力を忘れたときは、いま残っている量を入れてください。" : ""}</p>
    ${doc ? `<ul>${miss.slice(0,8).map(it=>`<li>${esc(it.name||"(名前なし)")}</li>`).join("")}${miss.length>8?`<li>ほか ${miss.length-8} 件</li>`:""}</ul>` : ""}
    <button class="btn primary" data-act="goto" data-date="${src.date}" data-key="${src.step}">${doc?"続きを入力する":"在庫を入力する"}</button>
  </div>`;
}

function prepRow(r, done, qtyDraft, pPath){
  const it=r.it, j=r.j, lv=LV[j.level], d=done[it.id], st=entryStatus(d);
  const unit = esc(it.unit||"");
  const pct = j.stock==null||!j.target ? 0 : Math.min(100, Math.round(j.stock/j.target*100));
  const batch = nz(it.batch,0), byBatch = batch>0, step = nz(it.step,0) || 1;
  // amount to prep, in the item's own unit; for fixed-batch items it is a whole number of batches
  const amount = j.need!=null ? j.need : (byBatch ? Math.ceil(nz(j.target,0)/batch - 1e-9)*batch : nz(j.target,0));
  const nBatch = byBatch ? Math.round(amount/batch) : null;
  const suggested = amount>0 ? fmt(amount) : "";
  const savedAmt = st==="done" ? (d.amount!=null ? fmt(num(d.amount)) : (d.qty||"")) : null;
  const defQty = st==="done" ? savedAmt : (it.id in qtyDraft ? qtyDraft[it.id] : suggested);
  const needHtml = `<span class="need num"><span class="lbl">${j.need==null?"目安":"仕込む量"}</span>${fmt(amount)}<small>${unit}</small>`
    + `<span class="sub">${byBatch ? (nBatch>0 ? `${nBatch}回分（1回 ${fmt(batch)}${unit}）` : `1回 ${fmt(batch)}${unit}`) : "足りない量"}</span></span>`;
  const input = `<input class="qty num" id="pq-${esc(it.id)}" inputmode="decimal" aria-label="${esc(it.name)}の仕込んだ量（${unit}）" data-act="pqty" data-id="${esc(it.id)}" data-path="${esc(pPath)}" value="${esc(defQty)}" placeholder="量">`;
  const ctrl = `<span class="pstep"><button data-act="pinc" data-id="${esc(it.id)}" data-path="${esc(pPath)}" data-n="-1" aria-label="${fmt(step)}${unit}減らす">−</button>${input}<button data-act="pinc" data-id="${esc(it.id)}" data-path="${esc(pPath)}" data-n="1" aria-label="${fmt(step)}${unit}増やす">＋</button><span class="u">${unit}</span></span>`;
  const reasons = st==="skipped"
    ? `<div class="reasons"><span class="rlbl">できなかった理由</span>${SKIP_REASONS.map(x=>`<button class="rchip" data-act="reason" data-id="${esc(it.id)}" data-path="${esc(pPath)}" data-r="${esc(x)}" aria-pressed="${d.reason===x}">${esc(x)}</button>`).join("")}</div>`
    : "";
  return `<div class="row b-${j.level} ${st==="done"?"is-done":""} ${st==="skipped"?"is-skipped":""}">
    <div class="lvchip lv-${j.level}" title="優先度スコア ${fmt(j.score)}">${lv.t}<small>${lv.s}</small></div>
    <div class="nm">${esc(it.name||"(名前なし)")}${it.sample?`<span class="tag">例</span>`:""}<span class="cat">${esc(it.cat||"")}${it.cat?" ・ ":""}重み ${nz(it.weight,3)}</span>${it.memo?`<span class="memo">${esc(it.memo)}</span>`:""}</div>
    <div class="gauge"><span class="nums num">在庫 <b>${j.stock==null?"未入力":fmt(j.stock)}</b> / ${j.use>0?"必要":"閾値"} ${fmt(j.target)} ${unit}</span><span class="bar"><i style="width:${pct}%"></i></span>${j.use>0?`<span class="usebd num">閾値 ${fmt(j.th)} ＋ 営業で使う見込み ${fmt(j.use)}</span>`:""}</div>
    <div class="needc">${needHtml}</div>
    <div class="act">
      ${st==="skipped" ? "" : ctrl}
      <button class="check" data-act="done" data-id="${esc(it.id)}" data-path="${esc(pPath)}" aria-pressed="${st==="done"}">${st==="done"?"✓ 仕込んだ":"仕込んだ"}</button>
      <button class="skip" data-act="skip" data-id="${esc(it.id)}" data-path="${esc(pPath)}" aria-pressed="${st==="skipped"}">${st==="skipped"?"✕ できなかった":"できなかった"}</button>
    </div>
    ${reasons}
  </div>`;
}

function renderCount(step, type){
  const path = countPath(view.date, step.meal);
  const saved = docs[path];
  const draft = drafts[draftKey(path)];
  const vals = it => draft && it.id in draft ? draft[it.id] : (saved && saved.values && saved.values[it.id]!=null ? fmt(num(saved.values[it.id])) : "");
  const groups = {};
  items.forEach(it=>{ const c=it.cat||"その他"; (groups[c]=groups[c]||[]).push(it); });
  const missing = items.filter(it=>vals(it)==="").length;
  const next = step.meal==="lunch" ? "本日のディナー仕込み（16:30〜）" : "翌日のランチ仕込み（10:00〜）";
  let h = `<section class="sec-head"><h2>${esc(step.label)} <span class="num">${spanOf(step)}</span></h2>
    <span class="sub">いま残っている量を入力 ・ この値が${next}の在庫になります</span></section>`;
  const lock = countLock(step.meal);
  if(lock && lock.loading) return h + `<div class="banner">仕込みの記録を読み込み中…</div>`;
  if(lock){
    const ps = STEPS.find(s=>s.kind==="prep" && s.meal===step.meal);
    if(lock.waiting) return h + waitingForCount(ps);
    return h + `<div class="locked">
      <b>先に${esc(ps.label)}の入力を済ませてください</b>
      <p>仕込みが必要な食材が、まだ ${lock.pending.length} 件「仕込んだ」か「できなかった」になっていません。全部入力すると、在庫を入力できます。</p>
      <ul>${lock.pending.slice(0,8).map(it=>`<li>${esc(it.name||"(名前なし)")}</li>`).join("")}${lock.pending.length>8?`<li>ほか ${lock.pending.length-8} 件</li>`:""}</ul>
      <button class="btn primary" data-act="step" data-key="${ps.key}">${esc(ps.label)}へ</button>
    </div>`;
  }
  if(saved && !countComplete(saved)) h += `<div class="banner warn"><b>入力途中です（残り ${countMissing(saved).length} 件）</b><span>黄色の食材を全部入力して保存すると、次に進めます。残っていないものは「0」を入れてください。</span></div>`;
  else if(saved && step.meal==="dinner" && !inOrder()) h += `<div class="banner okb"><b>在庫チェックが終わっています</b><button class="btn" data-act="goto" data-date="${addDays(view.date,1)}" data-key="prep-lunch">${esc(md(addDays(view.date,1)))} のランチ仕込みへ</button></div>`;
  if(saved && saved.savedAt) h += `<div class="banner"><span>保存済み：${esc(new Date(saved.savedAt).toLocaleTimeString("ja-JP",{hour:"2-digit",minute:"2-digit"}))}。直して「保存」すると上書きします。</span></div>`;
  Object.keys(groups).forEach(c=>{
    h += `<div class="cgroup"><h3>${esc(c)}</h3><div class="list">` + groups[c].map(it=>{
      const v = vals(it);
      const th = type==="pre"?it.thPre:it.thWeekday;
      return `<div class="crow ${v===""?"empty":""}">
        <div><div class="nm">${esc(it.name||"(名前なし)")}${it.sample?`<span class="tag">例</span>`:""}</div>${it.memo?`<div class="memo">${esc(it.memo)}</div>`:""}<div class="ref num">閾値 ${fmt(nz(th,0))} ${esc(it.unit||"")}（${type==="pre"?"休日前":"平日"}）</div></div>
        <div class="stepper">
          <button data-act="inc" data-id="${esc(it.id)}" data-path="${esc(path)}" data-n="-1" aria-label="${esc(it.name)}を減らす">−</button>
          <input class="num" id="cv-${esc(it.id)}" inputmode="decimal" data-act="cval" data-id="${esc(it.id)}" data-path="${esc(path)}" value="${esc(v)}" placeholder="—" aria-label="${esc(it.name)}の在庫">
          <button data-act="inc" data-id="${esc(it.id)}" data-path="${esc(path)}" data-n="1" aria-label="${esc(it.name)}を増やす">＋</button>
          <span class="u">${esc(it.unit||"")}</span>
        </div></div>`;
    }).join("") + `</div></div>`;
  });
  const dirty = !!draft && Object.keys(draft).length>0;
  h += `<div class="savebar"><span class="msg" id="savemsg">${dirty?"<b>未保存の入力があります</b>":(saved?"保存済み":"まだ保存していません")} ・ 未入力 ${missing}件</span>
    <button class="btn primary" data-act="saveCount" data-path="${esc(path)}" data-meal="${step.meal}">在庫を保存</button></div>`;
  return h;
}

function renderItems(){
  let h = `<section class="sec-head"><h2>仕込み食材マスタ</h2><span class="sub">変更は入力欄から離れた時点で保存されます</span></section>
  <details class="help-d"><summary>各項目の意味</summary><dl class="help-dl">
    <dt>平日 閾値 / 休日前 閾値</dt><dd>その営業の前に用意しておきたい量（単位の数）。「使う見込み」を入れた食材では、営業が終わっても残しておきたい量。</dd>
    <dt>営業中に使う見込み</dt><dd>その営業の間に減る量。入れると、仕込む量 ＝ 閾値 ＋ 使う見込み − 在庫 で計算します（例：味玉がランチで 30 個減るなら、ランチ 平日に 30）。空欄なら 0 として計算します。下の「実績」は、直近 4 週間の記録から出した 1 回あたりの平均（前の在庫 ＋ 仕込んだ量 − 営業後の在庫）です。</dd>
    <dt>重み</dt><dd>1〜5。5 が欠けると一番困る食材。優先度の計算に使います。</dd>
    <dt>1回の量</dt><dd>1回の仕込みで作る量。入れると、仕込む量をその倍数に切り上げ、「2回分」のように添えて表示します（例：1回で 2kg 作るなら 2）。空欄なら足りない量をそのまま表示します。</dd>
    <dt>刻み</dt><dd>在庫入力と仕込んだ量の ＋／− ボタン 1回で増減する量。</dd>
  </dl></details>`;
  if(!items.length) h += `<div class="empty-state"><b>まだ食材がありません</b>下の「食材を追加」から登録してください。</div>`;
  else {
    h += `<div class="mcards">`;
    items.forEach((it,i)=>{
      const id = esc(it.id);
      const f=(k,label,cls,extra)=>`<label class="mf mf-${k}" for="ed-${id}-${k}"><span>${label}</span><input id="ed-${id}-${k}" class="${cls||""}" data-act="edit" data-id="${id}" data-k="${k}" value="${esc(it[k]==null?"":it[k])}" ${extra||""}></label>`;
      h += `<div class="mcard">
        <div class="mc-row">
          <div class="ord"><button data-act="move" data-i="${i}" data-n="-1" aria-label="${esc(it.name)}を上へ" ${i===0?"disabled":""}>↑</button><button data-act="move" data-i="${i}" data-n="1" aria-label="${esc(it.name)}を下へ" ${i===items.length-1?"disabled":""}>↓</button></div>
          ${f("name","食材名"+(it.sample?" <em class=\"tag\">例</em>":""))}
          <div class="mc-fields">
          ${f("cat","分類","",'placeholder="スープ"')}
          ${f("unit","単位","",'placeholder="L"')}
          <label class="mf mf-weight" for="ed-${id}-weight"><span>重み</span><select id="ed-${id}-weight" data-act="edit" data-id="${id}" data-k="weight">${[1,2,3,4,5].map(w=>`<option value="${w}" ${nz(it.weight,3)===w?"selected":""}>${w}</option>`).join("")}</select></label>
          ${f("thWeekday","平日 閾値","num",'inputmode="decimal"')}
          ${f("thPre","休日前 閾値","num",'inputmode="decimal"')}
          ${f("batch","1回の量","num",'inputmode="decimal" placeholder="—"')}
          ${f("step","刻み","num",'inputmode="decimal" placeholder="1"')}
          </div>
          <button class="del ${pendingDelete===it.id?"arm":""}" data-act="del" data-id="${id}" aria-label="${esc(it.name)}を削除">${pendingDelete===it.id?"削除する":"✕"}</button>
        </div>
        <div class="mc-use"><span class="mu-h">営業中に使う見込み</span>
          ${USE_KEYS.map(u=>{ const a = usageAvg(it.id, u.meal, u.type);
            return `<label class="mf mf-use" for="ed-${id}-${u.k}"><span>${u.label}</span><input id="ed-${id}-${u.k}" class="num" data-act="edit" data-id="${id}" data-k="${u.k}" value="${esc(it[u.k]==null?"":it[u.k])}" inputmode="decimal" placeholder="0"><small class="actual num">${usageRows===null?"実績 読込中":a?`実績 ${fmt(a.avg)}（${a.n}回）`:"実績 なし"}</small></label>`; }).join("")}
        </div>
        <label class="mf mf-memo" for="ed-${id}-memo"><span>メモ</span><textarea id="ed-${id}-memo" data-act="edit" data-id="${id}" data-k="memo" rows="1" placeholder="仕込み画面に表示（例：前日に解凍する）">${esc(it.memo||"")}</textarea></label>
      </div>`;
    });
    h += `</div>`;
  }
  h += `<div class="daybar"><button class="btn primary" data-act="addItem">＋ 食材を追加</button>
    ${items.some(i=>i.sample)?`<button class="btn" data-act="delSamples">「例」の食材をまとめて削除</button>`:""}</div>`;
  return h;
}

/* ---------- 店舗・ユーザ管理 (admins only) ---------- */
let isAdminUser = false;
let adm = {stores:null, members:[], users:[], loading:false, err:""};
let admArm = null;          // "store:<id>" | "pw:<uid>" | "del:<uid>" : a destructive or extra step waiting for its second tap
let admCreated = null;      // {email, password} of the account just created, shown once so it can be passed on
const ADM_ACTS = new Set(["aReload","aStoreDel","aStoreDelGo","aCancel","aHideCreated","aAdmin","aPwArm","aUserDel"]);
async function checkAdmin(){
  const {data, error} = await sb.rpc("is_admin");
  isAdminUser = !error && data === true;
}
async function loadAdmin(){
  if(!ready() || !isAdminUser) return;
  adm.loading = true; adm.err = ""; render();
  const [s, m, u] = await Promise.all([
    sb.from("stores").select("id, name"),
    sb.from("members").select("user_id, store_id, role"),
    sb.rpc("admin_list_users")
  ]);
  adm.loading = false;
  const err = s.error || m.error || u.error;
  if(err){ adm.err = err.message || "読み込めませんでした"; if(!adm.stores) adm.stores = []; }
  else {
    adm.stores = (s.data||[]).slice().sort((a,b)=>a.name.localeCompare(b.name, "ja"));
    adm.members = m.data||[];
    adm.users = u.data||[];
  }
  queueRender(true);
}
// own store list (account menu, picker) after a store was added, renamed or removed
async function refreshMyStores(){
  try{ await loadMemberships(); }catch(e){ return; }
  if(store){
    const n = stores.find(x=>x.id===store.id);
    if(!n){ if(channel && sb) sb.removeChannel(channel); channel=null; store=null; itemsLoaded=false; }
    else { store.name = n.name; store.role = n.role; }
  }
  queueRender(true);
}
function admErr(e){
  const c = e && e.code;
  if(c==="23505") return "同じ名前の店舗がすでにあります";
  if(c==="42501") return "管理者の権限がありません";
  return "できませんでした（"+(e && e.message ? e.message : "通信エラー")+"）";
}
async function admDo(fn, okMsg){
  if(!ready() || !isAdminUser) return;
  try{
    const r = await fn();
    if(r && r.error) throw r.error;
    if(r && r.data && r.data.warning) toast(r.data.warning); else if(okMsg) toast(okMsg);
  }catch(e){ toast(admErr(e)); }
  admArm = null;
  await Promise.all([loadAdmin(), refreshMyStores()]);
}
// user creation, password reset and deletion need the admin-users Edge Function (it holds the secret key)
async function adminFn(body){
  const {data, error} = await sb.functions.invoke("admin-users", {body});
  if(error){
    let msg = error.message || "";
    try{ const j = await error.context.json(); if(j && j.error) msg = j.error; }catch(e){}
    if(/Failed to send|fetch|not found|404/i.test(msg) && !/[ぁ-ん]/.test(msg)) msg = "Edge Function（admin-users）に接続できません。README の手順で公開してください";
    throw new Error(msg);
  }
  if(data && data.error) throw new Error(data.error);
  return {data};
}
function fmtDT(s){ const d = new Date(s); return isNaN(d) ? "" : (d.getMonth()+1)+"/"+d.getDate()+" "+String(d.getHours()).padStart(2,"0")+":"+String(d.getMinutes()).padStart(2,"0"); }

function renderAdmin(){
  let h = `<section class="sec-head"><h2>店舗・ユーザ管理</h2><span class="sub">管理者だけが見られる画面です</span></section>`;
  if(adm.stores===null) return h + `<div class="banner">読み込み中…</div>`;
  if(adm.err) h += `<div class="banner warn"><b>読み込めませんでした</b><span>${esc(adm.err)}</span><button class="btn" data-act="aReload">もう一度読み込む</button></div>`;
  const me = session && session.user ? session.user.id : null;
  const nOf = id=>adm.members.filter(m=>m.store_id===id).length;

  h += `<h3 class="adm-h">店舗 <small>${adm.stores.length}</small></h3><div class="mcards">`;
  adm.stores.forEach(s=>{
    const id = esc(s.id), arm = admArm==="store:"+s.id;
    h += `<div class="mcard"><div class="mc-row">
      <label class="mf mf-name" for="as-${id}"><span>店舗名</span><input id="as-${id}" data-act="aStoreName" data-id="${id}" value="${esc(s.name)}" autocomplete="off"></label>
      <span class="adm-n num">${nOf(s.id)}人</span>
      <button class="del ${arm?"arm":""}" data-act="aStoreDel" data-id="${id}" aria-label="${esc(s.name)}を削除">${arm?"削除の確認中":"✕"}</button></div>
      ${arm?`<div class="adm-danger"><p><b>${esc(s.name)}</b> を削除すると、この店舗の仕込み食材・在庫・仕込み記録もすべて消え、元に戻せません。続けるには店舗名を入力してください。</p>
        <div class="adm-line"><input id="as-confirm" placeholder="${esc(s.name)}" autocomplete="off"><button class="btn danger" data-act="aStoreDelGo" data-id="${id}">完全に削除する</button><button class="btn" data-act="aCancel">やめる</button></div></div>`:""}
    </div>`;
  });
  h += `</div><form class="adm-line adm-add" id="aNewStore"><input id="as-new" placeholder="新しい店舗名（例：3号店）" required autocomplete="off"><button class="btn primary" type="submit">＋ 店舗を追加</button></form>`;

  h += `<h3 class="adm-h">ユーザ <small>${adm.users.length}</small></h3>`;
  if(admCreated) h += `<div class="banner okb"><b>${esc(admCreated.email)} を作成しました</b><span>パスワード：<b class="num">${esc(admCreated.password)}</b>　この表示は閉じると二度と出ません。本人に伝えてから閉じてください。</span><button class="btn" data-act="aHideCreated">伝えたので閉じる</button></div>`;
  h += `<form class="mcard adm-new" id="aNewUser"><b class="adm-ft">ユーザを作成</b><div class="mc-row">
      <label class="mf mf-email" for="au-email"><span>メールアドレス</span><input id="au-email" type="email" required autocomplete="off" placeholder="staff-3@example.com"></label>
      <label class="mf mf-pw" for="au-pw"><span>パスワード（8文字以上）</span><input id="au-pw" type="text" minlength="8" required autocomplete="new-password"></label>
      <label class="mf mf-st" for="au-store"><span>店舗</span><select id="au-store"><option value="">あとで決める</option>${adm.stores.map(s=>`<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("")}</select></label>
      <label class="mf mf-rl" for="au-role"><span>権限</span><select id="au-role"><option value="staff">スタッフ</option><option value="manager">店長</option></select></label>
      <button class="btn primary" type="submit" id="au-btn">作成</button></div>
      <p class="adm-note">スタッフ＝今日の仕込みだけ ／ 店長＝仕込み食材マスタ・仕込み記録・曜日と優先度も使える。店舗の iPad 用には、店舗ごとにスタッフのアカウントを 1 つ作るのがおすすめです。</p></form>`;
  h += `<div class="mcards">`;
  adm.users.forEach(u=>{
    const uid = esc(u.uid), isMe = u.uid===me;
    const roles = adm.stores.map(s=>{
      const m = adm.members.find(x=>x.user_id===u.uid && x.store_id===s.id), r = m ? m.role : "";
      return `<label class="mf mf-role"><span>${esc(s.name)}</span><select data-act="aRole" data-uid="${uid}" data-sid="${esc(s.id)}" aria-label="${esc(u.email)} の ${esc(s.name)} での権限">
        <option value="" ${!r?"selected":""}>—</option><option value="staff" ${r==="staff"?"selected":""}>スタッフ</option><option value="manager" ${r==="manager"?"selected":""}>店長</option></select></label>`;
    }).join("");
    h += `<div class="mcard adm-user">
      <div class="adm-uh"><b>${esc(u.email)}</b>${u.admin?`<span class="role role-admin">管理者</span>`:""}${isMe?`<span class="tag">自分</span>`:""}
        <span class="adm-last">最終ログイン ${u.last_sign_in?esc(fmtDT(u.last_sign_in)):"なし"}</span></div>
      <div class="adm-roles">${roles || `<span class="adm-note">店舗がありません</span>`}</div>
      <div class="adm-acts">
        <button class="toggle" data-act="aAdmin" data-uid="${uid}" aria-pressed="${!!u.admin}" ${isMe?"disabled title=\"自分の管理者権限は外せません\"":""}><span class="box">${u.admin?"✓":""}</span>管理者</button>
        <button class="btn" data-act="aPwArm" data-uid="${uid}">パスワード再設定</button>
        ${isMe?"":`<button class="btn ${admArm==="del:"+u.uid?"danger":""}" data-act="aUserDel" data-uid="${uid}">${admArm==="del:"+u.uid?"本当に削除する":"ユーザを削除"}</button>`}
      </div>
      ${admArm==="pw:"+u.uid?`<form class="adm-line" id="aPw" data-uid="${uid}"><input id="ap-pw" type="text" minlength="8" required placeholder="新しいパスワード（8文字以上）" autocomplete="new-password" aria-label="新しいパスワード"><button class="btn primary" type="submit">設定する</button><button class="btn" type="button" data-act="aCancel">やめる</button></form>`:""}
    </div>`;
  });
  h += `</div>`;
  return h;
}
function adminClick(b, act){
  if(!isAdminUser) return;
  const uid = b.dataset.uid, id = b.dataset.id;
  if(act==="aReload") return loadAdmin();
  if(act==="aCancel"){ admArm = null; render(); return; }
  if(act==="aHideCreated"){ admCreated = null; render(); return; }
  if(act==="aStoreDel"){ admArm = admArm==="store:"+id ? null : "store:"+id; render(); const c=document.getElementById("as-confirm"); if(c) c.focus(); return; }
  if(act==="aStoreDelGo"){
    const s = adm.stores.find(x=>x.id===id), typed = (document.getElementById("as-confirm")||{}).value || "";
    if(!s || typed.trim()!==s.name){ toast("店舗名が一致しません"); return; }
    return admDo(()=>sb.from("stores").delete().eq("id", id), s.name+" を削除しました");
  }
  if(act==="aAdmin"){
    const u = adm.users.find(x=>x.uid===uid); if(!u || u.uid===session.user.id) return;
    return admDo(()=> u.admin ? sb.from("admins").delete().eq("user_id", uid) : sb.from("admins").insert({user_id:uid}),
      u.admin ? "管理者から外しました" : "管理者にしました");
  }
  if(act==="aPwArm"){ admArm = admArm==="pw:"+uid ? null : "pw:"+uid; render(); const p=document.getElementById("ap-pw"); if(p) p.focus(); return; }
  if(act==="aUserDel"){
    if(admArm!=="del:"+uid){ admArm = "del:"+uid; render(); return; }
    const u = adm.users.find(x=>x.uid===uid);
    return admDo(()=>adminFn({action:"delete", user_id:uid}), (u?u.email:"ユーザ")+" を削除しました");
  }
}
function adminChange(t){
  if(!isAdminUser) return;
  if(t.dataset.act==="aStoreName"){
    const name = t.value.trim(), s = adm.stores.find(x=>x.id===t.dataset.id);
    if(!s || name===s.name) return;
    if(!name){ t.value = s.name; toast("店舗名を入力してください"); return; }
    return admDo(()=>sb.from("stores").update({name}).eq("id", s.id), "店舗名を変更しました");
  }
  if(t.dataset.act==="aRole"){
    const uid = t.dataset.uid, sidv = t.dataset.sid, r = t.value;
    return admDo(()=> r ? sb.from("members").upsert({user_id:uid, store_id:sidv, role:r}, {onConflict:"user_id,store_id"})
                        : sb.from("members").delete().eq("user_id", uid).eq("store_id", sidv), "権限を変更しました");
  }
}
async function adminSubmit(f){
  if(!isAdminUser) return;
  if(f.id==="aNewStore"){
    const name = document.getElementById("as-new").value.trim(); if(!name) return;
    return admDo(()=>sb.from("stores").insert({name}), name+" を追加しました");
  }
  if(f.id==="aNewUser"){
    const email = document.getElementById("au-email").value.trim(), password = document.getElementById("au-pw").value;
    const store_id = document.getElementById("au-store").value || null, role = document.getElementById("au-role").value;
    const btn = document.getElementById("au-btn"); btn.disabled = true; btn.textContent = "作成中…";
    let ok = false;
    await admDo(async()=>{ const r = await adminFn({action:"create", email, password, store_id, role}); ok = true; return r; });
    if(ok) admCreated = {email, password};
    render();
    return;
  }
  if(f.id==="aPw"){
    const uid = f.dataset.uid, password = document.getElementById("ap-pw").value;
    const u = adm.users.find(x=>x.uid===uid);
    return admDo(()=>adminFn({action:"password", user_id:uid, password}), (u?u.email:"")+" のパスワードを変更しました");
  }
}
document.addEventListener("submit", e=>{
  if(e.target.id==="noticeForm"){ e.preventDefault(); saveNotice(); return; }
  if(!["aNewStore","aNewUser","aPw"].includes(e.target.id)) return;
  e.preventDefault();
  adminSubmit(e.target);
});

/* ---------- actual usage per service, from the records (managers, master screen) ---------- */
// usage of one service = stock before it + amount prepped for it − stock after it
let usageRows = null;
async function loadUsage(){
  if(!ready() || !store) return;
  const s = store, today = ymd(new Date()), from = addDays(today, -28);
  const [c, p] = await Promise.all([
    sb.from("counts").select("id, day, meal, vals").eq("store_id", sid()).gte("day", addDays(from,-1)),
    sb.from("prep").select("id, day, meal, done").eq("store_id", sid()).gte("day", from)
  ]);
  if(store!==s) return;
  if(c.error || p.error){ usageRows = {}; queueRender(true); return; }
  const cnt = {}, prp = {};
  (c.data||[]).forEach(r=>{ cnt[r.id] = r.vals||{}; });
  (p.data||[]).forEach(r=>{ prp[r.id] = r.done||{}; });
  const prepped = (done, id)=>{
    const e = done && done[id];
    if(!e || entryStatus(e)!=="done") return 0;
    const a = num(e.amount); if(a!=null) return a;
    const q = num(e.qty); if(q!=null) return q;
    return 0;
  };
  const acc = {};   // itemId -> {"lunch|weekday": [sum, n], ...}
  for(let d = from; d <= today; d = addDays(d,1)){
    const type = dayType(d).type;
    [["lunch", addDays(d,-1)+"_dinner", d+"_lunch"], ["dinner", d+"_lunch", d+"_dinner"]].forEach(([meal, bId, aId])=>{
      const before = cnt[bId], after = cnt[aId];
      if(!before || !after) return;
      items.forEach(it=>{
        const b = num(before[it.id]), a = num(after[it.id]);
        if(b==null || a==null) return;
        const used = b + prepped(prp[d+"_"+meal], it.id) - a;
        if(used < 0) return;                       // the numbers don't add up (miscount): leave it out
        const k = meal+"|"+type, m = acc[it.id] = acc[it.id] || {};
        m[k] = m[k] || [0,0]; m[k][0] += used; m[k][1]++;
      });
    });
  }
  usageRows = acc;
  queueRender(true);
}
function usageAvg(id, meal, type){
  const m = usageRows && usageRows[id] && usageRows[id][meal+"|"+type];
  return m && m[1] ? {avg: m[0]/m[1], n: m[1]} : null;
}

/* ---------- 仕込み記録 (managers): what was prepped and what was missed ---------- */
let logRows = null, logDays = 14, logOnlySkipped = false, logLoading = false;
async function loadLog(){
  if(!ready() || !store) return;
  logLoading = true; render();
  const from = addDays(ymd(new Date()), -(logDays-1));
  const {data, error} = await sb.from("prep").select("id, day, meal, done").eq("store_id", sid()).gte("day", from)
    .order("day", {ascending:false});
  logLoading = false;
  if(error){ logRows = []; toast("記録を読み込めませんでした"); }
  else logRows = (data||[]).sort((a,b)=> a.day===b.day ? (a.meal==="dinner"?-1:1) : (a.day<b.day?1:-1));
  queueRender(true);
}
function renderLog(){
  let h = `<section class="sec-head"><h2>仕込み記録</h2><span class="sub">スタッフが入力した「仕込んだ／できなかった」の記録</span></section>
    <div class="daybar">
      ${[7,14,30].map(n=>`<button class="btn ${logDays===n?"primary":""}" data-act="logDays" data-n="${n}">${n}日間</button>`).join("")}
      <button class="toggle" data-act="logOnly" aria-pressed="${logOnlySkipped}"><span class="box">${logOnlySkipped?"✓":""}</span>できなかった回だけ表示</button>
    </div>`;
  if(logLoading || logRows===null) return h + `<div class="banner">読み込み中…</div>`;
  const nameOf = (id,e)=> e.name || itemName(id) || "(削除された食材)";
  let doneN=0, skipN=0; const byReason={}, byItem={};
  logRows.forEach(r=>Object.entries(r.done||{}).forEach(([id,e])=>{
    if(entryStatus(e)==="skipped"){ skipN++; const rs=e.reason||"理由なし"; byReason[rs]=(byReason[rs]||0)+1; const n=nameOf(id,e); byItem[n]=(byItem[n]||0)+1; }
    else doneN++;
  }));
  const rate = doneN+skipN ? Math.round(doneN/(doneN+skipN)*100) : null;
  h += `<div class="logsum">
    <div class="stat"><span>仕込んだ</span><b class="num">${doneN}</b></div>
    <div class="stat bad"><span>できなかった</span><b class="num">${skipN}</b></div>
    <div class="stat"><span>実施率</span><b class="num">${rate==null?"—":rate+"%"}</b></div>
  </div>`;
  if(skipN){
    const top = Object.entries(byItem).sort((a,b)=>b[1]-a[1]).slice(0,6);
    h += `<div class="card"><h3>できなかった内訳</h3>
      <div class="kv"><span class="k">理由別</span><span>${Object.entries(byReason).sort((a,b)=>b[1]-a[1]).map(([k,v])=>`<span class="pill lv-skip">${esc(k)} ${v}</span>`).join(" ")}</span></div>
      <div class="kv"><span class="k">多い食材</span><span>${top.map(([k,v])=>`<span class="pill lv-ok">${esc(k)} ${v}回</span>`).join(" ")}</span></div>
    </div>`;
  }
  const rows = logRows.filter(r=>!logOnlySkipped || Object.values(r.done||{}).some(e=>entryStatus(e)==="skipped"));
  if(!rows.length) return h + `<div class="empty-state"><b>${logOnlySkipped?"できなかった記録はありません":"この期間の記録はありません"}</b>今日の仕込みで「仕込んだ」「できなかった」を入力すると、ここに残ります。</div>`;
  h += `<div class="list">` + rows.map(r=>{
    const ents = Object.entries(r.done||{});
    const sk = ents.filter(([,e])=>entryStatus(e)==="skipped"), dn = ents.filter(([,e])=>entryStatus(e)==="done");
    const st = STEPS.find(s=>s.kind==="prep" && s.meal===r.meal);
    return `<div class="logrow ${sk.length?"has-skip":""}">
      <div class="lg-when"><b class="num">${esc(md(r.day))}</b><span>${st?st.time+" "+esc(st.label):esc(r.meal)}</span></div>
      <div class="lg-body">
        ${sk.length?`<div class="lg-skip">${sk.map(([id,e])=>`<span class="skipitem"><b>${esc(nameOf(id,e))}</b><em>${esc(e.reason||"理由なし")}</em></span>`).join("")}</div>`:`<div class="lg-ok">すべて仕込みました</div>`}
        ${dn.length?`<div class="lg-done">仕込んだ：${dn.map(([id,e])=>esc(nameOf(id,e))+(e.amount!=null&&e.amount!==""?` ${esc(fmt(num(e.amount)))}${esc(e.unit||(items.find(x=>x.id===id)||{}).unit||"")}`:"")).join("、")}</div>`:""}
      </div>
    </div>`;
  }).join("") + `</div>`;
  return h;
}

function renderRules(){
  const pre = settings.preWeekdays||[];
  const ov = Object.keys(settings.overrides||{}).filter(d=>d>=addDays(ymd(new Date()),-7)).sort();
  let h = `<section class="sec-head"><h2>曜日・優先度</h2></section>
  <div class="card"><h3>「休日前」として扱う曜日</h3>
    <p class="help">選んだ曜日は休日前の閾値で計算します。祝日の前日は下の設定で自動判定します。臨時休業の前日や年末年始などは、「今日の仕込み」画面の「平日／休日前」ボタンで日ごとに切り替えられます。</p>
    <div class="wkchips">${WD.map((w,i)=>`<button data-act="wk" data-i="${i}" aria-pressed="${pre.includes(i)}">${w}</button>`).join("")}</div>
    <button class="toggle" data-act="holEve" aria-pressed="${settings.holidayEve!==false}"><span class="box">${settings.holidayEve!==false?"✓":""}</span>翌日が祝日（振替休日・国民の休日を含む）の日も休日前にする</button>
    ${settings.holidayEve!==false?(()=>{ const t=ymd(new Date()); const list=[]; for(let i=1;i<=120&&list.length<8;i++){ const d=addDays(t,i), n=holidayName(d); if(n) list.push([d,n]); }
      return `<h3>これからの祝日と休日前になる日</h3><ul class="hollist">${list.map(([d,n])=>`<li><span class="num">${esc(md(d))}</span><b>${esc(n)}</b><span class="eve num">前日 ${esc(md(addDays(d,-1)))}</span></li>`).join("")}</ul>`; })():""}
    ${ov.length?`<h3>日ごとの手動設定</h3><div class="ovlist">${ov.map(d=>`<div><span class="num">${esc(md(d))}</span><span class="pill ${settings.overrides[d]==="pre"?"lv-mid":"lv-ok"}">${settings.overrides[d]==="pre"?"休日前":"平日"}</span><button class="btn" data-act="clearOv" data-date="${d}">自動に戻す</button></div>`).join("")}</div>`:""}
  </div>
  <div class="card"><h3>優先度の決め方</h3>
    <p class="help">残り具合（在庫÷閾値）と食材の重みからスコアを出し、高・中・低に分けます。在庫が閾値以上なら「足りている」です。</p>
    <div class="formula">不足率   = 1 − 在庫 ÷ 閾値
スコア   = 不足率 × 重み(1〜5)
高       : 在庫 ÷ 閾値 ≦ ${fmt(settings.emptyRatio)}  または  スコア ≧ ${fmt(settings.hiScore)}
中       : スコア ≧ ${fmt(settings.midScore)}
低       : それ以外で不足あり
仕込む回数 = (閾値 − 在庫) ÷ 1回の仕込み量 を切り上げ
            （1回の仕込み量がない食材は 必要量 = 閾値 − 在庫）</div>
    <div class="fields">
      <label>高：残りがこの割合以下 <input class="num" id="r-empty" inputmode="decimal" data-act="rule" data-k="emptyRatio" value="${fmt(settings.emptyRatio)}"></label>
      <label>高：スコアがこれ以上 <input class="num" id="r-hi" inputmode="decimal" data-act="rule" data-k="hiScore" value="${fmt(settings.hiScore)}"></label>
      <label>中：スコアがこれ以上 <input class="num" id="r-mid" inputmode="decimal" data-act="rule" data-k="midScore" value="${fmt(settings.midScore)}"></label>
    </div>
    <p class="help">例：重み5で在庫が閾値の60% → 不足率0.4 × 5 = 2.0 →「中」。重み1でも在庫が閾値の25%以下なら「高」。</p>
  </div>`;
  return h;
}

/* ---------- events ---------- */
document.addEventListener("submit", async e=>{
  if(e.target.id!=="login") return;
  e.preventDefault();
  const email = document.getElementById("login-email").value.trim();
  const password = document.getElementById("login-pass").value;
  const btn = document.getElementById("login-btn");
  btn.disabled = true; btn.textContent = "ログイン中…";
  const {error} = await sb.auth.signInWithPassword({email, password});
  if(error){
    loginError = /invalid/i.test(error.message) ? "メールアドレスかパスワードが違います" : (navigator.onLine ? "ログインできませんでした（"+error.message+"）" : "オフラインです。通信を確認してください");
    render();
  } else { loginError = ""; lsSet("shikomi:lastEmail", email); }
});

document.addEventListener("keydown", e=>{ if(e.key==="Escape" && noticeZoom){ noticeZoom=false; render(); } });
document.addEventListener("click", e=>{
  if(e.target.closest("#acct")){ acctOpen=!acctOpen; pendingLogout=false; renderAccount(); return; }
  if(acctOpen && !e.target.closest("#acctmenu")){ acctOpen=false; pendingLogout=false; renderAccount(); }
  const b = e.target.closest("[data-act],[data-tab]");
  if(!b || b.closest("#login")) return;
  const act = b.dataset.act;
  if(ADM_ACTS.has(act)) return adminClick(b, act);
  if(b.closest(".tabs") || act==="tab"){
    const t = b.dataset.tab;
    view.tab = t==="admin" ? (isAdminUser ? "admin" : "today") : (isManager() ? t : "today");
    pendingDelete=null; pendingLogout=false; acctOpen=false; admArm=null; render(); window.scrollTo(0,0);
    if(view.tab==="admin") loadAdmin();
    if(view.tab==="log") loadLog();
    if(view.tab==="items") loadUsage();
    return;
  }
  if(act==="zoomNotice"){ noticeZoom=b.dataset.id||false; render(); return; }
  if(act==="zoomClose"){ noticeZoom=false; render(); return; }
  if(act && act.startsWith("notice")){
    if(!isManager()) return;
    if(act==="noticeEdit"){
      const id = b.dataset.id || "new", n = id==="new" ? null : noticeList().find(x=>x.id===id) || null, td = ymd(new Date());
      noticeEdit = n ? id : "new";
      noticeDraft = {text: n ? (n.text||"") : "", img: n ? safeImg(n.img) : "", span: noticeSpanOf(n),
                     from: n && n.from ? n.from : td, until: n && n.until ? n.until : addDays(td,3), err:"", busy:false};
      render(); const t=document.getElementById("notice-text"); if(t){ t.focus(); t.setSelectionRange(t.value.length,t.value.length); }
      return;
    }
    if(act==="noticeSpan"){ if(noticeDraft){ noticeDraft.span=b.dataset.k; noticeDraft.err=""; render(); } return; }
    if(act==="noticeImgOff"){ if(noticeDraft){ noticeDraft.img=""; render(); } return; }
    if(act==="noticeCancel"){ noticeEdit=false; noticeDraft=null; render(); return; }
    if(act==="noticeClear") return clearNotice();
    return;
  }
  if(act==="logDays"){ logDays = +b.dataset.n; loadLog(); return; }
  if(act==="logOnly"){ logOnlySkipped = !logOnlySkipped; render(); return; }
  if(act==="pickStore"){ const s=stores.find(x=>x.id===b.dataset.id); if(s && (!store || s.id!==store.id)) openStore(s); else { acctOpen=false; render(); } return; }
  if(act==="reload"){ refreshAll(); return; }
  if(act==="day"){ view.date=addDays(view.date, +b.dataset.n); view.step=null; changeDay(); return; }
  if(act==="today"){ view.date=ymd(new Date()); view.step=null; changeDay(); return; }
  if(act==="goto"){ view.date=b.dataset.date; view.step=b.dataset.key; changeDay(); window.scrollTo(0,0); return; }
  if(act==="step"){ view.step=b.dataset.key; render(); return; }
  if(act==="toggleDay"){
    const cur = dayType(view.date), ovs = Object.assign({}, settings.overrides||{});
    if(cur.manual) delete ovs[view.date]; else ovs[view.date] = cur.type==="pre"?"weekday":"pre";
    saveSettings({overrides:ovs}); return;
  }
  if(act==="holEve"){ saveSettings({holidayEve: settings.holidayEve===false}); return; }
  if(act==="clearOv"){ const ovs=Object.assign({},settings.overrides); delete ovs[b.dataset.date]; saveSettings({overrides:ovs}); return; }
  if(act==="wk"){ const i=+b.dataset.i; let p=(settings.preWeekdays||[]).slice(); p = p.includes(i)?p.filter(x=>x!==i):p.concat(i).sort(); saveSettings({preWeekdays:p}); return; }
  if(act==="logout"){
    if(!pendingLogout){ pendingLogout=true; if(acctOpen) renderAccount(); else render(); return; }
    pendingLogout=false; acctOpen=false; try{localStorage.removeItem("shikomi:store")}catch(x){} sb.auth.signOut(); return;
  }
  // everything below changes the master or settings: managers only
  if(["toggleDay","holEve","clearOv","wk","addItem","move","del","delSamples"].includes(act) && !isManager()) return;
  if(act==="done") return togglePrep(b.dataset.path, b.dataset.id);
  if(act==="skip") return toggleSkip(b.dataset.path, b.dataset.id);
  if(act==="reason") return setReason(b.dataset.path, b.dataset.id, b.dataset.r);
  if(act==="pinc"){
    const inp = document.getElementById("pq-"+b.dataset.id);
    const it = items.find(x=>x.id===b.dataset.id);
    const step = nz(it&&it.step,0) || 1;                       // ± moves by the item's 刻み, in its unit
    inp.value = fmt(Math.max(0, (num(inp.value)||0) + step*(+b.dataset.n)));
    inp.dispatchEvent(new Event("input", {bubbles:true}));
    inp.dispatchEvent(new Event("change", {bubbles:true}));
    return;
  }
  if(act==="inc"){
    const it = items.find(x=>x.id===b.dataset.id); const path=b.dataset.path;
    const inp = document.getElementById("cv-"+b.dataset.id);
    const step = nz(it&&it.step,0) || 1;
    const v = Math.max(0, (num(inp.value)||0) + step*(+b.dataset.n));
    inp.value = fmt(v); setDraft(path, b.dataset.id, inp.value); return;
  }
  if(act==="saveCount") return saveCount(b.dataset.path, b.dataset.meal);
  if(act==="addItem") return addItem();
  if(act==="move") return moveItem(+b.dataset.i, +b.dataset.n);
  if(act==="del"){
    if(pendingDelete!==b.dataset.id){ pendingDelete=b.dataset.id; render(); return; }
    pendingDelete=null; const id=b.dataset.id;
    items = items.filter(x=>x.id!==id); render();
    write("items/"+id, ()=>sb.from("items").delete().eq("store_id", sid()).eq("id", id)).then(()=>toast("削除しました")).catch(()=>{});
    return;
  }
  if(act==="delSamples"){
    if(!b.classList.contains("danger")){ b.classList.add("danger"); b.textContent="本当に「例」をすべて削除する"; return; }
    items = items.filter(x=>!x.sample); render();
    write("items/samples", ()=>sb.from("items").delete().eq("store_id", sid()).eq("sample", true)).then(()=>toast("例の食材を削除しました")).catch(()=>{});
    return;
  }
});

function fitTextarea(t){ t.style.height="auto"; t.style.height=(t.scrollHeight+2)+"px"; }
document.addEventListener("input", e=>{
  const t = e.target;
  if(t.matches && t.matches(".mf-memo textarea")) fitTextarea(t);
  if(t.dataset.act==="cval") setDraft(t.dataset.path, t.dataset.id, t.value);
  if(t.dataset.act==="noticeText" && noticeDraft) noticeDraft.text = t.value;
  if(t.dataset.act==="noticeFrom" && noticeDraft){ noticeDraft.from = t.value; noticeDraft.err = ""; }
  if(t.dataset.act==="noticeUntil" && noticeDraft){ noticeDraft.until = t.value; noticeDraft.err = ""; }
  if(t.dataset.act==="pqty"){ (prepQty[t.dataset.path]=prepQty[t.dataset.path]||{})[t.dataset.id]=t.value; }
});
document.addEventListener("change", e=>{
  const t = e.target;
  if(t.dataset.act==="aStoreName" || t.dataset.act==="aRole") return adminChange(t);
  if(t.dataset.act==="noticeFile"){
    const f = t.files && t.files[0];
    if(!f || !noticeDraft || !isManager()) return;
    noticeDraft.busy = true; noticeDraft.err = ""; render();
    readNoticeImage(f).then(u=>{ if(noticeDraft){ noticeDraft.img = u; } })
      .catch(err=>{ if(noticeDraft) noticeDraft.err = err.message; })
      .finally(()=>{ if(noticeDraft){ noticeDraft.busy = false; render(); } });
    return;
  }
  if((t.dataset.act==="edit" || t.dataset.act==="rule") && !isManager()) return;
  if(t.dataset.act==="edit") return editItem(t.dataset.id, t.dataset.k, t.value);
  if(t.dataset.act==="rule"){ const v=num(t.value); if(v!=null&&v>=0) saveSettings({[t.dataset.k]:v}); return; }
  if(t.dataset.act==="pqty"){
    const path=t.dataset.path, id=t.dataset.id, cur=((docs[path]||{}).done)||{};
    if(entryStatus(cur[id])==="done"){ const done=Object.assign({},cur); done[id]=Object.assign({},cur[id],prepRecord(id, t.value)); writePrep(path, done); }
  }
});

// unsaved count input, kept per store so two stores on one device never mix
function draftKey(path){ return sid()+"|"+path; }
function setDraft(path, id, v){
  const k = draftKey(path);
  (drafts[k]=drafts[k]||{})[id]=v;
  lsSet("draft:"+k, drafts[k]);
  const m = document.getElementById("savemsg");
  if(m){ const left = items.filter(it=>{const x=document.getElementById("cv-"+it.id);return x&&x.value==="";}).length; m.innerHTML = "<b>未保存の入力があります</b> ・ 未入力 "+left+"件"; }
  const row = document.getElementById("cv-"+id); if(row) row.closest(".crow").classList.toggle("empty", v==="");
}
function saveCount(path, meal){
  if(!ready() || !store) return;
  const saved = docs[path], draft = drafts[draftKey(path)]||{};
  const values = {};
  items.forEach(it=>{
    const raw = it.id in draft ? draft[it.id] : (saved&&saved.values ? saved.values[it.id] : null);
    const v = num(raw); if(v!=null) values[it.id]=Math.max(0,v);
  });
  const id = idOf(path), date = id.split("_")[0], savedAt = new Date().toISOString();
  const dk = draftKey(path);
  write(path, ()=>sb.from("counts").upsert({store_id:sid(), id, day:date, meal, vals:values, saved_at:savedAt}, {onConflict:"store_id,id"})).then(()=>{
    docs[path] = {date, meal, values, savedAt};
    delete drafts[dk]; try{localStorage.removeItem("draft:"+dk)}catch(e){}
    const left = countMissing(docs[path]).length;
    if(left){                                   // partly filled: keep it, but stay here until every item has a number
      toast("途中まで保存しました。残り "+left+" 件を入力してください");
      render();
      const el = document.querySelector("#main .crow.empty"); if(el) el.scrollIntoView({block:"center"});
      return;
    }
    toast("在庫を保存しました");
    const idx = STEPS.findIndex(s=>s.key===view.step);
    if(idx>=0 && idx<3){ view.step = STEPS[idx+1].key; }
    render(); window.scrollTo(0,0);
  }).catch(()=>{});
}
function writePrep(path, done){
  docs[path] = Object.assign({}, docs[path]||{}, {done});
  queueRender(true);
  if(!ready() || !store) return;
  const parts = idOf(path).split("_");
  write(path, ()=>sb.from("prep").upsert({store_id:sid(), id:idOf(path), day:parts[0], meal:parts[1], done, updated_at:new Date().toISOString()}, {onConflict:"store_id,id"})).catch(()=>{});
}
function togglePrep(path, id){
  const cur = Object.assign({}, ((docs[path]||{}).done)||{});
  if(entryStatus(cur[id])==="done") delete cur[id];
  else { const inp=document.getElementById("pq-"+id); cur[id]=Object.assign(prepRecord(id, inp?inp.value:""), {status:"done", at:new Date().toISOString()}); }
  writePrep(path, cur);
}
function toggleSkip(path, id){
  const cur = Object.assign({}, ((docs[path]||{}).done)||{});
  if(entryStatus(cur[id])==="skipped") delete cur[id];
  else cur[id] = {status:"skipped", reason:"", name:itemName(id), at:new Date().toISOString()};
  writePrep(path, cur);
}
function setReason(path, id, reason){
  const cur = Object.assign({}, ((docs[path]||{}).done)||{});
  if(entryStatus(cur[id])!=="skipped") return;
  cur[id] = Object.assign({}, cur[id], {reason: cur[id].reason===reason ? "" : reason});
  writePrep(path, cur);
}
function itemName(id){ const it = items.find(x=>x.id===id); return it ? it.name : ""; }
// what was prepped: rounds (for fixed-batch items) and the resulting amount; the name is kept for the record screen
function prepRecord(id, raw){
  const it = items.find(x=>x.id===id) || {};
  const batch = nz(it.batch,0), v = num(raw);
  // the input is now an amount in the item's unit; batches is derived for reference
  return {qty:raw, amount:v, batches: batch>0 && v!=null ? Math.round(v/batch*100)/100 : null,
          name:it.name||"", unit:it.unit||"", batch: batch>0 ? batch : null};
}
function addItem(){
  if(!ready() || !isManager()) return;
  const order = items.reduce((m,i)=>Math.max(m,nz(i.order,0)),0)+1;
  write("items/new", ()=>sb.from("items").insert({store_id:sid(), name:"新しい食材", cat:"", unit:"個", weight:3, th_weekday:10, th_pre:15, batch:null, step:1, memo:"", sort:order}))
    .then(()=>{ toast("追加しました。名前と閾値を入力してください"); refreshSoon("items"); }).catch(()=>{});
}
function editItem(id, k, raw){
  if(!ready() || !isManager() || !ITEM_COLS[k]) return;
  let v = raw;
  if(["weight","thWeekday","thPre","batch","step","useLunchWd","useLunchPre","useDinnerWd","useDinnerPre"].includes(k)){ v = num(raw); if(v!=null&&v<0) v=0; }
  if(k==="weight") v = Math.min(5, Math.max(1, Math.round(v||3)));
  if(k==="memo") v = String(raw).trim();
  const it = items.find(x=>x.id===id); if(it){ it[k]=v; it.sample=false; }
  write("items/"+id, ()=>sb.from("items").update({[ITEM_COLS[k]]:v, sample:false, updated_at:new Date().toISOString()}).eq("id", id)).catch(()=>{});
}
function moveItem(i, n){
  const a=items[i], b=items[i+n]; if(!a||!b||!ready()||!isManager()) return;
  const oa=nz(a.order,i), ob=nz(b.order,i+n), na = oa===ob? ob+n : ob, nb = oa;
  a.order=na; b.order=nb; items.sort((x,y)=>nz(x.order,0)-nz(y.order,0)); render();
  write("items/"+a.id, ()=>sb.from("items").update({sort:na}).eq("id", a.id)).catch(()=>{});
  write("items/"+b.id, ()=>sb.from("items").update({sort:nb}).eq("id", b.id)).catch(()=>{});
}

/* ---------- clock, wake lock, online state ---------- */
function tick(){ const d=new Date(); document.getElementById("clock").textContent=String(d.getHours()).padStart(2,"0")+":"+String(d.getMinutes()).padStart(2,"0"); }
tick(); setInterval(tick, 20000);
// roll over to the new day when the iPad is left open overnight
let lastDay = ymd(new Date());
setInterval(()=>{ const t=ymd(new Date()); if(t!==lastDay){ if(view.date===lastDay){ view.date=t; view.step=null; changeDay(); } lastDay=t; } }, 60000);

let wakeOn=false, wakeLock=null;
async function reqWake(){ try{ wakeLock = await navigator.wakeLock.request("screen"); return true; }catch(e){ return false; } }
document.getElementById("wake").addEventListener("click", async e=>{
  const b=e.currentTarget;
  if(wakeOn){ wakeOn=false; try{wakeLock&&wakeLock.release()}catch(x){} b.setAttribute("aria-pressed","false"); b.textContent="画面を点けたままにする"; return; }
  if(navigator.wakeLock && await reqWake()){ wakeOn=true; b.setAttribute("aria-pressed","true"); b.textContent="画面を点けたまま：オン"; }
  else toast("この端末では使えません。iPadの「自動ロック」を「なし」にしてください");
});
document.addEventListener("visibilitychange", ()=>{
  if(document.visibilityState!=="visible") return;
  if(wakeOn) reqWake();
  if(ready()) refreshAll();
});
function onlineState(){ document.getElementById("offline").hidden = navigator.onLine; }
window.addEventListener("online", ()=>{ onlineState(); if(ready()) refreshAll(); });
window.addEventListener("offline", onlineState);
onlineState();

/* restore unsaved count drafts */
try{ for(let i=0;i<localStorage.length;i++){ const k=localStorage.key(i); if(k&&k.indexOf("draft:")===0){ const v=lsGet(k); if(v) drafts[k.slice(6)]=v; } } }catch(e){}

/* offline shell */
if("serviceWorker" in navigator && location.protocol==="https:"){
  window.addEventListener("load", ()=>{
    navigator.serviceWorker.register("sw.js", {updateViaCache:"none"}).then(reg=>{
      // look for a new version whenever the app comes back to the front
      document.addEventListener("visibilitychange", ()=>{ if(document.visibilityState==="visible") reg.update().catch(()=>{}); });
    }).catch(()=>{});
  });
  // a new version took over: reload once so the screen uses the new files
  let hadController = !!navigator.serviceWorker.controller, reloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", ()=>{
    if(hadController && !reloaded && !editingInMain()){ reloaded = true; location.reload(); }
    hadController = true;
  });
}

boot();
})();
