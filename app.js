/* 值班表前端。身分＝LINE 登入；資料都跟後端要，這裡只負責顯示與送出動作。 */
const APP_VER = 13;                              // 每次改版加 1，並同步改 version.json；開著的舊頁面會自己換成新版
const CFG = window.DUTY_CONFIG || {};
async function checkVersion() {
  try { const r = await fetch("version.json?t=" + Date.now(), { cache: "no-store" }); const j = await r.json();
    if (j.v > APP_VER && !view && sessionStorage.getItem("dutyVerTried") !== String(j.v)) { sessionStorage.setItem("dutyVerTried", String(j.v)); location.replace(location.pathname + "?v=" + j.v) } } catch (e) { }
}
const DEV = !CFG.liffId;                      // 沒填 LIFF 編號＝本機測試模式，用網址 ?u= 當身分
const WD = "日一二三四五六", DAY = 864e5, LIMIT = 3;
let S = null, me = "", ym = "", view = null, filter = "all", busy = false, skew = 0;
const $ = id => document.getElementById(id);
const el = (t, c, txt) => { const e = document.createElement(t); if (c) e.className = c; if (txt != null) e.textContent = txt; if (t === "button") e.type = "button"; return e };
const key = (d, s) => ym + "-" + String(d).padStart(2, "0") + "|" + s;
const parts = k => { const [dt, s] = k.split("|"), a = dt.split("-"); return { y: +a[0], m: +a[1], d: +a[2], s } };
const dateOf = k => { const p = parts(k); return new Date(p.y, p.m - 1, p.d) };
const sName = s => s === "am" ? "早班" : "晚班";
const isSun = k => dateOf(k).getDay() === 0;
const hours = k => { const s = parts(k).s; return isSun(k) ? (s === "am" ? "09:00–14:00" : "14:00–19:00") : (s === "am" ? "09:00–15:00" : "15:00–21:00") };
const wk = k => "週" + WD[dateOf(k).getDay()];
const full = k => { const p = parts(k); return p.m + "/" + p.d + " " + wk(k) + " " + sName(p.s) };
const other = k => { const [d, s] = k.split("|"); return d + "|" + (s === "am" ? "pm" : "am") };
const now = () => Date.now() + skew;
const roster = () => S.roster;
const ALL = () => Object.keys(S.roster).filter(k => k.slice(0, 7) === ym).sort((a, b) => a.slice(0, 10) === b.slice(0, 10) ? (a < b ? -1 : 1) : (a < b ? -1 : 1));
const waiting = k => S.reqs.some(r => r.state === "wait" && (r.a === k || r.b === k)) || S.covers.some(c => c.state === "open" && c.k === k);
const left = x => Math.max(0, Math.ceil((x.at + LIMIT * DAY - now()) / DAY));
const clash = (who, give, take) => { const o = other(take); return o !== give && roster()[o] === who };
const canCover = (who, k) => roster()[k] !== who && !clash(who, k, k);
const dayHours = k => isSun(k) ? 5 : 6;
const ok = (mine, theirs) => mine !== theirs && roster()[theirs] && roster()[theirs] !== me && !waiting(mine) && !waiting(theirs) && !clash(me, mine, theirs) && !clash(roster()[theirs], theirs, mine);
const myKeys = () => ALL().filter(k => roster()[k] === me);
const LABEL = { wait: "等對方回覆", ok: "已換班", no: "對方不方便", cancel: "已撤回", expired: "班表已變更，申請失效", timeout: "超過 3 天沒回覆，已取消", open: "徵代班中", taken: "已有人接手" };

/* ---------- 連線 ---------- */
let toastT = 0;
function toast(msg) { const t = $("toast"); t.textContent = msg; t.classList.add("on"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("on"), 2600) }
function gate(title, text, list) { $("gate").hidden = false; $("gt").textContent = title; $("gp").textContent = text || ""; const g = $("gl"); g.replaceChildren(); g.hidden = !list; if (list) list.forEach(x => g.append(x)) }
/* 登入：第一次用 LINE 的憑證換一張 30 天的通行證存在這支裝置，之後不用每小時重登 */
let liffReady = null;
const sess = { get: () => { try { return localStorage.getItem("dutySession") || "" } catch (e) { return "" } }, set: v => { try { v ? localStorage.setItem("dutySession", v) : localStorage.removeItem("dutySession") } catch (e) { } } };
async function creds() {
  if (DEV) return { idToken: "dev:" + (new URLSearchParams(location.search).get("u") || "U1") };
  const s = sess.get(); if (s) return { session: s };
  await liffReady;
  if (!liff.isLoggedIn()) { liff.login({ redirectUri: location.href.split("#")[0] }); return new Promise(() => { }) }
  return { idToken: liff.getIDToken() };
}
function relogin() { try { liff.logout() } catch (e) { } liff.login({ redirectUri: location.href.split("#")[0] }) }
async function api(action, extra) {
  while (busy) await new Promise(r => setTimeout(r, 150));   // 背景更新中就排隊等，不把使用者的點擊丟掉
  busy = true; document.body.classList.add("busy");
  try {
    const c = await creds();
    const res = await fetch(CFG.api, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(Object.assign({ action }, c, extra || {})) });
    const j = await res.json();
    if (j.session) sess.set(j.session);
    if (j.error === "LOGIN") {
      if (c.session) { sess.set(""); busy = false; return await api(action, extra) }          // 通行證過期：改用 LINE 憑證再試一次
      const tried = sessionStorage.getItem("dutyRelogin");
      if (DEV) { gate("登入失敗", "測試身分無效"); return false }
      await liffReady;
      if (tried || liff.isInClient()) { sessionStorage.removeItem("dutyRelogin"); gate("需要重新登入", "請把這個畫面關掉，再點一次連結就可以了。" + (j.detail ? "（" + j.detail + "）" : "")); return false }
      sessionStorage.setItem("dutyRelogin", "1"); relogin(); return false }
    sessionStorage.removeItem("dutyRelogin");
    if (j.error) { if (!S && action === "state") { gate("打不開", j.error + (j.detail ? "（" + j.detail + "）" : "")); return false } toast(j.error); busy = false; if (action !== "state") await api("state"); return false }
    apply(j); return true;
  } catch (e) { if (S) toast("連線失敗，請再試一次"); else gate("連線失敗", "請關掉重新點一次連結。（" + (e && e.message || e) + "）"); return false }
  finally { busy = false; document.body.classList.remove("busy") }
}
function apply(j) {
  if (j.need) { try { localStorage.removeItem("dutyState") } catch (e) { } S = null }
  if (j.need === "claim") {
    const rows = j.names.map(n => { const r = el("button", "row"), m = el("div", "main"); m.append(el("b", null, n)); r.append(m, el("span", "chev", "›")); r.onclick = () => { const y = el("button", "btn", "對，我是" + n), x = el("button", "btn red", "選錯了，重選"); y.onclick = () => api("claim", { name: n }); x.onclick = () => apply(j);
        const w = el("div", "btns"); w.append(x, y); gate("確定你是「" + n + "」？", "選了之後要改，得找澤君處理。", [w]) }; return r });
    gate("你是哪一位？", j.names.length ? "第一次使用，請選自己的名字。選完要等核准才能看班表。" : "班表上的名字都有人選了，請找澤君處理。", rows.length ? rows : null); return;
  }
  if (j.need === "wait") { gate("等待核准", "你選的是「" + j.name + "」。澤君核准後，重新打開這個連結就能使用。"); return }
  S = j; me = j.me; skew = j.now - Date.now(); $("gate").hidden = true;
  try { localStorage.setItem("dutyState", JSON.stringify(j)) } catch (e) { }
  const months = Array.from(new Set(Object.keys(S.roster).map(k => k.slice(0, 7)))).sort();
  if (!months.includes(ym)) { const t = new Date(now()), cur = t.getFullYear() + "-" + String(t.getMonth() + 1).padStart(2, "0"); ym = months.includes(cur) ? cur : (months.find(m => m > cur) || months[months.length - 1] || cur) }
  const mon = $("mon"); mon.replaceChildren(); mon.hidden = months.length < 2;
  months.forEach(m => { const b = el("button", m === ym ? "on" : "", +m.slice(5) + " 月"); b.onclick = () => { ym = m; close() }; mon.append(b) });
  render();
}

/* ---------- 畫面 ---------- */
function dateBox(k) { const x = el("div", "date"); x.append(el("b", null, String(parts(k).d)), el("small", null, wk(k))); return x }
function shiftRow(k, right, onTap) {
  const p = parts(k), r = el(onTap ? "button" : "div", "row"), m = el("div", "main"), who = roster()[k] || "—";
  m.append(el("b", null, who + (who === me ? "（我）" : "")), el("span", null, hours(k)));
  r.append(dateBox(k), el("span", "pill " + p.s, sName(p.s)), m); if (right) r.append(right); if (onTap) r.onclick = onTap; return r
}
function eventRow(e) { const k = e.date + "|am", p = parts(k), r = el("button", "row"), m = el("div", "main"), x = el("div", "date");
  x.append(el("b", null, p.m + "/" + p.d), el("small", null, wk(k))); m.append(el("b", null, e.name), el("span", null, [e.time, e.place].filter(Boolean).join("・") || "點進去看內容"));
  r.append(x, m, el("span", "chev", "›")); r.onclick = () => open({ t: "event", e }); return r }
function field(label, node) { const f = el("label", "field"); f.append(el("span", null, label), node); return f }
function input(type, ph, max) { const i = el(type === "area" ? "textarea" : "input"); if (type !== "area") i.type = type; if (ph) i.placeholder = ph; if (max) i.maxLength = max; return i }
function pair(r) { const g = el("div", "pair"), side = (n, k) => { const x = el("div"); x.append(el("b", null, n), el("span", null, full(k))); return x }; g.append(side(r.from, r.a), el("i", null, "⇄"), side(r.to, r.b)); return g }

function render() {
  if (!S) return;
  $("who").textContent = me; $("title").textContent = +ym.slice(5) + " 月值班";
  const pend = $("pend"); pend.replaceChildren(); const pl = S.pending || []; $("pendSec").hidden = !pl.length;
  pl.forEach(p => { const c = el("div", "row"), m = el("div", "main"), y = el("button", "act", "核准"), n = el("button", "act", "退回"); n.style.color = "var(--red)";
    m.append(el("b", null, p.name), el("span", null, "LINE 暱稱：" + (p.nick || "（沒有）"))); y.onclick = () => api("approve", { sub: p.sub }); n.onclick = () => api("reject", { sub: p.sub }); c.append(m, n, y); pend.append(c) });

  // 公告與活動
  const adminRow = (txt, v) => { const r = el("button", "row"), m = el("div", "main"); m.append(el("b", null, txt)); m.firstChild.style.color = "var(--blue)"; r.append(m); r.onclick = () => open(v); return r };
  const nb = $("notes"); nb.replaceChildren(); const notes = (S.notes || []).slice().sort((a, b) => (b.pin ? 1 : 0) - (a.pin ? 1 : 0) || (+b.id) - (+a.id));
  $("noteSec").hidden = !notes.length && !S.admin;
  notes.forEach(n => { const d = el("div", "note"), h = el("div", "nh"); h.append(el("b", null, n.title)); if (n.pin) h.append(el("span", "pill am", "置頂"));
    if (S.admin) { const x = el("button", "act", "刪除"); x.style.color = "var(--red)"; x.onclick = () => open({ t: "del", kind: "delNote", id: n.id, name: n.title }); h.append(x) }
    d.append(h, el("small", null, n.date + "・" + n.by)); if (n.body) d.append(el("p", null, n.body)); nb.append(d) });
  if (S.admin) nb.append(adminRow("＋ 新增公告", { t: "addNote" }));
  const eb = $("events"); eb.replaceChildren(); const t0 = new Date(now()), today = t0.getFullYear() + "-" + String(t0.getMonth() + 1).padStart(2, "0") + "-" + String(t0.getDate()).padStart(2, "0");
  const evs = (S.events || []).filter(e => e.date >= today).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0).slice(0, 12);
  $("evSec").hidden = !evs.length && !S.admin;
  evs.forEach(e => eb.append(eventRow(e)));
  if (S.admin) eb.append(adminRow("＋ 新增活動", { t: "addEvent" }));

  const wp = $("wish"); wp.replaceChildren(); wp.append(adminRow("＋ 我要許願", { t: "addWish" }));
  if (S.admin) wp.append(adminRow("看大家許了什麼（" + (S.wishes || []).length + "）", { t: "wishes" }));
  const lg = $("adminLog"); lg.replaceChildren(); $("logSec").hidden = !S.admin;
  if (S.admin) { const bound = (S.members || []).filter(m => m.status === "已核准" || m.status === "管理員").length;
    lg.append(adminRow("成員名單（已綁定 " + bound + "／" + (S.names || []).length + "）", { t: "members" }), adminRow("查看操作紀錄", { t: "log" })) }

  const inbox = $("inbox"); inbox.replaceChildren();
  const inc = S.reqs.filter(r => r.state === "wait" && r.to === me); $("inboxSec").hidden = !inc.length;
  inc.forEach(r => { const c = el("div", "group reqcard"), b = el("div", "btns"), n = el("button", "btn red", "不方便"), y = el("button", "btn", "同意換班");
    y.onclick = () => api("accept", { id: r.id }).then(k => k && toast("已換班")); n.onclick = () => api("decline", { id: r.id });
    b.append(n, y); c.append(pair(r), el("span", "status wait", "還剩 " + left(r) + " 天可以回覆"), b); inbox.append(c) });

  const cv = $("covers"); cv.replaceChildren();
  const openC = S.covers.filter(c => c.state === "open" && c.from !== me); $("coverSec").hidden = !openC.length;
  openC.forEach(c => { const can = canCover(me, c.k); cv.append(shiftRow(c.k, el("span", can ? "act" : "status", can ? "接這班" : "同天已有班"), can ? () => open({ t: "take", c }) : null)) });

  const mine = $("mine"); mine.replaceChildren(); const mk = myKeys();
  if (!mk.length) mine.append(el("div", "empty", "這個月沒有排到值班。"));
  mk.forEach(k => { const w = waiting(k), oc = S.covers.some(c => c.state === "open" && c.k === k); mine.append(shiftRow(k, el("span", w ? "status wait" : "act", oc ? "徵代班中" : w ? "申請中" : "換班"), w ? null : () => open({ t: "pick", k }))) });

  const days = $("days"); days.replaceChildren(); const y = +ym.slice(0, 4), mo = +ym.slice(5), n = new Date(y, mo, 0).getDate();
  const lead = (new Date(y, mo - 1, 1).getDay() + 6) % 7; for (let i = 0; i < lead; i++) days.append(el("div"));
  for (let d = 1; d <= n; d++) { const ka = key(d, "am"), c = el("button", "dc" + (isSun(ka) ? " sun" : "")); c.append(el("span", "n", String(d)));
    if ((S.events || []).some(e => e.date === ka.slice(0, 10))) c.classList.add("has");
    ["am", "pm"].forEach(s => { const k = key(d, s), who = roster()[k] || ""; c.append(el("span", "nm " + (who === me ? "me" : s) + (waiting(k) ? " wait" : ""), who ? who.slice(-2) : "—")) });
    c.setAttribute("aria-label", mo + " 月 " + d + " 日，早班 " + (roster()[ka] || "無") + "，晚班 " + (roster()[key(d, "pm")] || "無")); c.onclick = () => open({ t: "day", d }); days.append(c) }

  const log = $("log"); log.replaceChildren(); const inMonth = k => k.slice(0, 7) === ym;
  const hist = S.reqs.filter(r => inMonth(r.a) && r.state !== "cancel" && (r.from === me || r.to === me || r.state === "ok")).slice().reverse();
  const chist = S.covers.filter(c => inMonth(c.k) && c.state !== "cancel" && (c.from === me || c.by === me || c.state === "taken")).slice().reverse();
  if (!hist.length && !chist.length) log.append(el("div", "empty", "還沒有紀錄。"));
  chist.forEach(c => { const r = el("div", "row"), m = el("div", "main"); m.append(el("b", null, c.from + " 徵代班"), el("span", null, full(c.k) + (c.by ? "，" + c.by + " 接手" : ""))); r.append(m);
    if (c.state === "open" && c.from === me) { const x = el("button", "act", "撤回"); x.onclick = () => api("unpost", { id: c.id }); r.append(x) }
    else r.append(el("span", "status " + (c.state === "taken" ? "ok" : c.state === "open" ? "wait" : "expired"), LABEL[c.state] || c.state)); log.append(r) });
  hist.forEach(r => { const c = el("div", "row"), m = el("div", "main"); m.append(pair(r)); c.append(m);
    if (r.state === "wait" && r.from === me) { const x = el("button", "act", "撤回"); x.onclick = () => api("withdraw", { id: r.id }); c.append(x) }
    else c.append(el("span", "status " + r.state, LABEL[r.state] || r.state)); log.append(c) });
  if (view) drawSheet();
}

function drawSheet() {
  const sb = $("sb"); sb.replaceChildren(); const v = view, R = roster();
  if (v.t === "day") { const ka = key(v.d, "am"); $("st").textContent = +ym.slice(5) + " 月 " + v.d + " 日 " + wk(ka); $("ss").textContent = "點別人的班，可以拿自己的班跟他換";
    const g = el("div", "group");
    ["am", "pm"].forEach(s => { const k = key(v.d, s); if (!R[k]) return;
      if (R[k] === me) g.append(shiftRow(k, el("span", waiting(k) ? "status wait" : "act", waiting(k) ? "申請中" : "換班"), waiting(k) ? null : () => open({ t: "pick", k })));
      else { const can = myKeys().some(m => ok(m, k)); g.append(shiftRow(k, el("span", can ? "act" : "status", can ? "跟他換" : waiting(k) ? "申請中" : ""), can ? () => open({ t: "offer", k }) : null)) } });
    if (!g.children.length) g.append(el("div", "empty", "這天沒有排班。"));
    const de = (S.events || []).filter(e => e.date === ka.slice(0, 10)); if (de.length) { const eg = el("div", "group"); de.forEach(e => eg.append(eventRow(e))); sb.append(eg) }
    sb.append(g);
  } else if (v.t === "pick") { $("st").textContent = "想換到哪一班"; $("ss").textContent = "換掉 " + full(v.k);
    const seg = el("div", "seg"); [["all", "全部"], ["am", "早班"], ["pm", "晚班"]].forEach(([f, n]) => { const b = el("button", filter === f ? "on" : "", n); b.onclick = () => { filter = f; drawSheet() }; seg.append(b) }); sb.append(seg);
    const cg = el("div", "group"), cr = el("button", "row"), cm = el("div", "main"); cm.append(el("b", null, "找人代班"), el("span", null, "不指定對象，把這班丟出來，誰有空誰接"));
    cr.append(cm, el("span", "chev", "›")); cr.onclick = () => open({ t: "post", k: v.k }); cg.append(cr); sb.append(cg);
    const list = ALL().filter(k => ok(v.k, k) && (filter === "all" || parts(k).s === filter)), g = el("div", "group");
    if (!list.length) g.append(el("div", "empty", "沒有可以換的班。"));
    list.forEach(k => g.append(shiftRow(k, el("span", "chev", "›"), () => open({ t: "confirm", a: v.k, b: k })))); sb.append(g);
  } else if (v.t === "offer") { $("st").textContent = "拿哪一班跟他換"; $("ss").textContent = "想要 " + R[v.k] + " 的 " + full(v.k);
    const g = el("div", "group"), list = myKeys().filter(m => ok(m, v.k)); if (!list.length) g.append(el("div", "empty", "沒有可以拿來換的班。"));
    list.forEach(m => g.append(shiftRow(m, el("span", "chev", "›"), () => open({ t: "confirm", a: m, b: v.k })))); sb.append(g);
  } else if (v.t === "confirm") { $("st").textContent = "送出換班申請"; $("ss").textContent = R[v.b] + " 同意後，班表會自動更新";
    const g = el("div", "group reqcard"); g.append(pair({ from: me, a: v.a, to: R[v.b], b: v.b })); sb.append(g);
    const b = el("button", "btn", "送出申請"); b.onclick = () => send("request", { a: v.a, b: v.b }, "已送出，等 " + R[v.b] + " 回覆"); sb.append(b);
  } else if (v.t === "post") { $("st").textContent = "找人代班"; $("ss").textContent = "有人接手後班表會自動更新，3 天沒人接自動取消";
    const g = el("div", "group"); g.append(shiftRow(v.k)); sb.append(g);
    const b = el("button", "btn", "送出徵求"); b.onclick = () => send("post", { k: v.k }, "已送出徵求"); sb.append(b);
  } else if (v.t === "log") { $("st").textContent = "操作紀錄"; $("ss").textContent = "最新的在最上面，只有你看得到";
    const g = el("div", "group"); sb.append(g);
    if (!v.rows) { g.append(el("div", "empty", "讀取中…")); if (!v.req) { v.req = true; api("log").then(() => { v.rows = (S && S.log) || []; if (view === v) drawSheet() }) } }
    else if (!v.rows.length) g.append(el("div", "empty", "還沒有紀錄。"));
    else v.rows.forEach(r => { const row = el("div", "row"), m = el("div", "main"); m.append(el("b", null, r[1] + "　" + r[3]), el("span", null, r[0])); row.append(m); g.append(row) });
  } else if (v.t === "addWish") { $("st").textContent = "許願池"; $("ss").textContent = "想要什麼福利、活動、設備都可以寫。只有澤君看得到";
    const tx = input("area", "例：想要每月一次下午茶、想辦員工旅遊、店裡想要一台咖啡機…", 500), an = input("checkbox"), al = el("label", "check"); tx.rows = 5; al.append(an, el("span", null, "不具名（連澤君也不會知道是誰寫的）"));
    const b = el("button", "btn", "送出願望"); b.onclick = () => { if (!tx.value.trim()) { $("ss").textContent = "請先寫下你想要的福利"; return } send("addWish", { text: tx.value, anon: an.checked }, "收到你的願望了") };
    sb.append(field("我的願望", tx), al, b);
  } else if (v.t === "wishes") { const ws = (S.wishes || []).slice().reverse(); $("st").textContent = "大家的願望"; $("ss").textContent = "共 " + ws.length + " 則，只有你看得到";
    const g = el("div", "group"); if (!ws.length) g.append(el("div", "empty", "還沒有人許願。"));
    ws.forEach(w => { const d = el("div", "note"), h = el("div", "nh"); h.append(el("b", null, w.by)); const x = el("button", "act", "刪除"); x.style.color = "var(--red)"; x.onclick = () => open({ t: "del", kind: "delWish", id: w.id, name: w.text.slice(0, 16) }); h.append(x);
      d.append(h, el("small", null, w.at), el("p", null, w.text)); g.append(d) }); sb.append(g);
  } else if (v.t === "members") { const ms = S.members || [], names = S.names || []; $("st").textContent = "成員名單"; $("ss").textContent = "名字對應的是哪個 LINE 帳號。綁錯或離職可以解除";
    const g = el("div", "group");
    names.forEach(n => { const m = ms.find(x => x.name === n && x.status !== "已退回"), r = el("div", "row"), mm = el("div", "main");
      mm.append(el("b", null, n), el("span", null, m ? "LINE 暱稱：" + (m.nick || "（沒有）") + "・" + m.status : "還沒登入")); r.append(mm);
      if (m && m.status !== "管理員") { const x = el("button", "act", "解除"); x.style.color = "var(--red)"; x.onclick = () => open({ t: "del", kind: "unbind", sub: m.sub, name: n + " 的綁定", word: "解除後他要重新選名字、再由你核准" }); r.append(x) }
      else if (!m) r.lastChild.lastChild.style.color = "var(--label3)";
      g.append(r) }); sb.append(g);
  } else if (v.t === "addNote") { $("st").textContent = "新增公告"; $("ss").textContent = "所有同事打開值班表都會看到";
    const ti = input("text", "標題", 40), bo = input("area", "內容（可不填）", 600), pin = input("checkbox"), pl = el("label", "check"); bo.rows = 5; pl.append(pin, el("span", null, "置頂"));
    const b = el("button", "btn", "發布公告"); b.onclick = () => { if (!ti.value.trim()) { $("ss").textContent = "請填標題"; return } send("addNote", { title: ti.value, body: bo.value, pin: pin.checked }, "公告已發布") };
    sb.append(field("標題", ti), field("內容", bo), pl, b);
  } else if (v.t === "event") { const e = v.e, k = e.date + "|am", p = parts(k); $("st").textContent = e.name; $("ss").textContent = p.y + " 年 " + p.m + " 月 " + p.d + " 日 " + wk(k);
    const g = el("div", "group"), line = (lab, val) => { const r = el("div", "row"), m = el("div", "main"); m.append(el("span", null, lab), el("b", null, val || "未填")); r.append(m); g.append(r) };
    line("時間", e.time); line("地點", e.place); sb.append(g);
    const mapUrl = /^https:\/\//.test(e.map || "") ? e.map : (e.place ? "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(e.place.replace(/[（(]/g, " ").replace(/[）)]/g, " ")) : "");
    if (mapUrl) { const mb = el("a", "btn", "開啟 Google 地圖"); mb.href = mapUrl; mb.target = "_blank"; mb.rel = "noopener"; mb.style.textAlign = "center"; mb.style.textDecoration = "none"; mb.style.display = "block";
      // 電腦：開新分頁。LINE 裡：LINE 的「用外部瀏覽器開」在不同版本行為不一，改成直接在這個畫面開地圖，按左上角返回就回值班表
      let inLine = false; try { inLine = !DEV && liff.isInClient() } catch (x) { }
      if (inLine) { mb.removeAttribute("target"); mb.onclick = () => { mb.textContent = "正在開啟地圖…" } }
      sb.append(mb) }
    if (e.desc) { const d = el("div", "group note"); d.append(el("small", null, "活動內容"), el("p", null, e.desc)); sb.append(d) }
    if (S.admin) { const b = el("button", "btn red", "刪除這個活動"); b.onclick = () => open({ t: "del", kind: "delEvent", id: e.id, name: e.name }); sb.append(b) }
  } else if (v.t === "addEvent") { $("st").textContent = "新增活動"; $("ss").textContent = "會出現在近期活動和月曆上";
    const da = input("date"), tm = input("text", "例：18:30–21:00 或 整天", 20), na = input("text", "活動名稱", 40), pl = input("text", "例：漢來海港 巨蛋店", 80), mp = input("url", "貼 Google 地圖連結（不填會自動用地點搜尋）", 300), de = input("area", "活動內容、要帶什麼、注意事項（可不填）", 600); de.rows = 4;
    const b = el("button", "btn", "新增活動"); b.onclick = () => { if (!da.value || !na.value.trim()) { $("ss").textContent = "請選日期並填活動名稱"; return } send("addEvent", { date: da.value, time: tm.value, name: na.value, place: pl.value, map: mp.value.trim(), desc: de.value }, "活動已新增") };
    sb.append(field("名稱", na), field("日期", da), field("時間", tm), field("地點", pl), field("Google 地圖連結", mp), field("活動內容", de), b);
  } else if (v.t === "del") { const un = v.kind === "unbind"; $("st").textContent = un ? "確定解除？" : "確定刪除？"; $("ss").textContent = "「" + v.name + "」" + (v.word || "刪掉後就看不到了");
    const b = el("button", "btn red", un ? "解除綁定" : "刪除"); b.onclick = () => send(v.kind, un ? { sub: v.sub } : { id: v.id }, un ? "已解除" : "已刪除"); sb.append(b);
  } else if (v.t === "take") { $("st").textContent = "接下這一班"; $("ss").textContent = "確定後 " + v.c.from + " 的這班就改成你值";
    const g = el("div", "group"); g.append(shiftRow(v.c.k)); sb.append(g);
    const b = el("button", "btn", "確定接班"); b.onclick = () => send("take", { id: v.c.id }, "已接班"); sb.append(b);
  }
  sb.scrollTop = 0;
}
async function send(action, extra, done) { const okk = await api(action, extra); close(); if (okk) toast(done) }
const sheet = $("sheet"), scrim = $("scrim");
function open(v) { view = v; if (v.t === "pick") filter = "all"; drawSheet(); sheet.style.transform = ""; sheet.classList.add("on"); scrim.classList.add("on") }
function close() { view = null; sheet.style.transform = ""; sheet.classList.remove("on"); scrim.classList.remove("on"); render() }
scrim.onclick = close; $("sx").onclick = close;

/* 面板可以往下拖：跟著手指走，放手時看速度與位置決定關閉或彈回；往上拉有阻力 */
(() => { const g = $("grab"); let y0 = 0, hist = [], on = false;
  const rubber = (o, dim) => (o * dim * .55) / (dim + .55 * Math.abs(o));
  g.addEventListener("pointerdown", e => { if (e.target.closest("button")) return; on = true; y0 = e.clientY; hist = [[e.timeStamp, e.clientY]]; g.setPointerCapture(e.pointerId); sheet.classList.add("drag") });
  g.addEventListener("pointermove", e => { if (!on) return; const dy = e.clientY - y0; hist.push([e.timeStamp, e.clientY]); if (hist.length > 5) hist.shift(); sheet.style.transform = "translateY(" + (dy >= 0 ? dy : rubber(dy, sheet.offsetHeight)) + "px)" });
  const end = e => { if (!on) return; on = false; sheet.classList.remove("drag"); const dy = e.clientY - y0, sm = [...hist, [e.timeStamp, e.clientY]].filter(h => h[0] >= e.timeStamp - 100), a = sm[0], b = sm[sm.length - 1];
    const v = b[0] > a[0] ? (b[1] - a[1]) / (b[0] - a[0]) * 1000 : 0, projected = dy + (v / 1000) * .998 / (1 - .998) * .25;
    if (v > 600 || (v >= 0 && projected > sheet.offsetHeight * .5)) close(); else sheet.style.transform = "" };
  g.addEventListener("pointerup", end); g.addEventListener("pointercancel", () => { on = false; hist = []; sheet.classList.remove("drag"); sheet.style.transform = "" });
})();

/* ---------- 啟動 ---------- */
(async () => {
  try {
    let cached = null; try { cached = JSON.parse(localStorage.getItem("dutyState") || "null") } catch (e) { }
    if (cached && cached.me && cached.roster) { apply(cached); document.body.classList.add("stale") }
    checkVersion();
    liffReady = DEV ? Promise.resolve() : liff.init({ liffId: CFG.liffId });
    liffReady.catch(e => { if (!S) gate("打不開", "請關掉重新點一次連結。（" + (e && e.message || e) + "）") });
    $("gp").textContent = sess.get() ? "正在讀取班表…" : "正在連接 LINE…";
    await api("state"); document.body.classList.remove("stale");
    document.addEventListener("visibilitychange", () => { if (!document.hidden && !view) { checkVersion(); api("state") } });
    setInterval(() => { if (!document.hidden && !view && S) { checkVersion(); api("state") } }, 60000);
  } catch (e) { gate("打不開", "請關掉重新點一次連結。" + (e && e.message ? "（" + e.message + "）" : "")) }
})();
