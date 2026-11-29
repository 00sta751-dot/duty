/* 值班表前端。身分＝LINE 登入；資料都跟後端要，這裡只負責顯示與送出動作。 */
const CFG = window.DUTY_CONFIG || {};
const DEV = !CFG.liffId;                      // 沒填 LIFF 編號＝本機測試模式，用網址 ?u= 當身分
const WD = "日一二三四五六", DAY = 864e5, LIMIT = 3;
let S = null, me = "", ym = "", view = null, filter = "all", busy = false, skew = 0, idToken = "";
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
async function token() {
  if (DEV) return "dev:" + (new URLSearchParams(location.search).get("u") || "U1");
  if (!idToken) idToken = liff.getIDToken();
  return idToken;
}
function relogin() { idToken = ""; try { liff.logout() } catch (e) { } liff.login({ redirectUri: location.href.split("#")[0] }) }
async function api(action, extra) {
  if (busy) return false; busy = true; document.body.classList.add("busy");
  try {
    const res = await fetch(CFG.api, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(Object.assign({ action, idToken: await token() }, extra || {})) });
    const j = await res.json();
    if (j.error === "LOGIN") {
      const tried = sessionStorage.getItem("dutyRelogin");
      if (DEV || tried || liff.isInClient()) { sessionStorage.removeItem("dutyRelogin"); gate("登入驗證沒過", "請截圖這個畫面給澤君。原因：" + (j.detail || "不明")); return false }
      sessionStorage.setItem("dutyRelogin", "1"); relogin(); return false }
    sessionStorage.removeItem("dutyRelogin");
    if (j.error) { if (!S && action === "state") { gate("打不開", j.error + (j.detail ? "（" + j.detail + "）" : "")); return false } toast(j.error); busy = false; if (action !== "state") await api("state"); return false }
    apply(j); return true;
  } catch (e) { if (S) toast("連線失敗，請再試一次"); else gate("連線失敗", "請關掉重新點一次連結。（" + (e && e.message || e) + "）"); return false }
  finally { busy = false; document.body.classList.remove("busy") }
}
function apply(j) {
  if (j.need === "claim") {
    const rows = j.names.map(n => { const r = el("button", "row"), m = el("div", "main"); m.append(el("b", null, n)); r.append(m, el("span", "chev", "›")); r.onclick = () => { const y = el("button", "btn", "對，我是" + n), x = el("button", "btn red", "選錯了，重選"); y.onclick = () => api("claim", { name: n }); x.onclick = () => apply(j);
        const w = el("div", "btns"); w.append(x, y); gate("確定你是「" + n + "」？", "選了之後要改，得找澤君處理。", [w]) }; return r });
    gate("你是哪一位？", j.names.length ? "第一次使用，請選自己的名字。選完要等核准才能看班表。" : "班表上的名字都有人選了，請找澤君處理。", rows.length ? rows : null); return;
  }
  if (j.need === "wait") { gate("等待核准", "你選的是「" + j.name + "」。澤君核准後，重新打開這個連結就能使用。"); return }
  S = j; me = j.me; skew = j.now - Date.now(); $("gate").hidden = true;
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
function pair(r) { const g = el("div", "pair"), side = (n, k) => { const x = el("div"); x.append(el("b", null, n), el("span", null, full(k))); return x }; g.append(side(r.from, r.a), el("i", null, "⇄"), side(r.to, r.b)); return g }

function render() {
  if (!S) return;
  $("who").textContent = me; $("title").textContent = +ym.slice(5) + " 月值班";
  const pend = $("pend"); pend.replaceChildren(); const pl = S.pending || []; $("pendSec").hidden = !pl.length;
  pl.forEach(p => { const c = el("div", "row"), m = el("div", "main"), y = el("button", "act", "核准"), n = el("button", "act", "退回"); n.style.color = "var(--red)";
    m.append(el("b", null, p.name), el("span", null, "LINE 暱稱：" + (p.nick || "（沒有）"))); y.onclick = () => api("approve", { sub: p.sub }); n.onclick = () => api("reject", { sub: p.sub }); c.append(m, n, y); pend.append(c) });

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

  const st = $("stats"); st.replaceChildren(); const all = ALL(), people = Array.from(new Set(all.map(k => roster()[k])));
  people.map(p => { const ks = all.filter(k => roster()[k] === p); return { p, am: ks.filter(k => parts(k).s === "am").length, pm: ks.filter(k => parts(k).s === "pm").length, sun: ks.filter(isSun).length, n: ks.length, h: ks.reduce((a, k) => a + dayHours(k), 0) } })
    .sort((a, b) => b.h - a.h).forEach(t => { const r = el("div", "row" + (t.p === me ? " me" : "")), m = el("div", "main"), x = el("div", "num");
      m.append(el("b", null, t.p + (t.p === me ? "（我）" : "")), el("span", null, "早 " + t.am + "・晚 " + t.pm + "・週日 " + t.sun));
      x.append(el("b", null, t.n + " 班"), el("small", null, t.h + " 小時")); r.append(m, x); st.append(r) });

  const days = $("days"); days.replaceChildren(); const y = +ym.slice(0, 4), mo = +ym.slice(5), n = new Date(y, mo, 0).getDate();
  const lead = (new Date(y, mo - 1, 1).getDay() + 6) % 7; for (let i = 0; i < lead; i++) days.append(el("div"));
  for (let d = 1; d <= n; d++) { const ka = key(d, "am"), c = el("button", "dc" + (isSun(ka) ? " sun" : "")); c.append(el("span", "n", String(d)));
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
    if (!g.children.length) g.append(el("div", "empty", "這天沒有排班。")); sb.append(g);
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
    if (!DEV) { $("gp").textContent = "正在連接 LINE…"; await liff.init({ liffId: CFG.liffId }); if (!liff.isLoggedIn()) { liff.login({ redirectUri: location.href.split("#")[0] }); return } }
    $("gp").textContent = "正在讀取班表…";
    await api("state");
    document.addEventListener("visibilitychange", () => { if (!document.hidden && !view) api("state") });
    setInterval(() => { if (!document.hidden && !view && S) api("state") }, 60000);
  } catch (e) { gate("打不開", "請關掉重新點一次連結。" + (e && e.message ? "（" + e.message + "）" : "")) }
})();
