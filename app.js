/* 值班表前端。身分＝LINE 登入；資料都跟後端要，這裡只負責顯示與送出動作。 */
const bootClock = () => typeof performance !== 'undefined' && typeof performance.now === 'function' ? Math.round(performance.now()) : null;
const bootSample = {scriptStart:bootClock(), snapshotPaint:null, liffReady:null, stateResponse:null, latestPaint:null};
const APP_VER = 101;                              // 每次改版加 1，並同步改 version.json；開著的舊頁面會自己換成新版
const CFG = window.DUTY_CONFIG || {};
const WD = "日一二三四五六";
const ssMem = {};   // sessionStorage 被瀏覽器關掉時改記在記憶體，不能因為這個連班表都打不開
const ss = { get(k) { try { return sessionStorage.getItem(k) } catch (e) { return ssMem[k] || null } }, set(k, v) { ssMem[k] = String(v); try { sessionStorage.setItem(k, v) } catch (e) { } }, remove(k) { delete ssMem[k]; try { sessionStorage.removeItem(k) } catch (e) { } } };
// This flag has no account or session information. It keeps old tabs and direct
// visits at the login screen until someone explicitly signs in on this browser.
const logoutFlag = 'rosterManualSignIn';
function savedLogoutPhase() {
  try { return localStorage.getItem(logoutFlag) || '' } catch (_) { return '' }
}
let logoutPhase = savedLogoutPhase();
let logoutRunning = false;
const sharedDestinations = {
  poll: ['community', 'polls', '這個投票'], order: ['community', 'orders', '這份點餐'],
  event: ['board', 'events', '這個活動'], notice: ['board', 'notes', '這則公告'],
  swap: ['roster', 'reqs', '這筆換班申請'], cover:['roster','covers','這筆徵代班'], day: ['roster'],
  result: ['roster', null, '這筆班務紀錄']
};
function validSharedId(id) { return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id) }
function sharedDates(id) {
  if (!validSharedId(id)) return null;
  const days = id.split('_');
  if (days.length > 7 || new Set(days).size !== days.length || days.some(d => d.startsWith('0000-') || !shareDate(d))) return null;
  return days.sort();
}
function sharedTarget(params) {
  const type = params.get('open'), id = params.get('id');
  if (!Object.prototype.hasOwnProperty.call(sharedDestinations, type) || !validSharedId(id)) return null;
  if (type !== 'day') return { type, id };
  const days = sharedDates(id);
  if (!days) return null;
  const shift = params.get('shift');
  return days.length === 1 && ['am','pm'].includes(shift)
    ? { type, id: days[0], shift } : { type, id: days.join('_') };
}
function liffStateQuery(params) {
  const state = params.get('liff.state') || '';
  const start = state.indexOf('?');
  return new URLSearchParams(start < 0 ? '' : state.slice(start + 1).split('#')[0]);
}
const shareFragment = /(?:#|&)duty-open=([a-z]+)\.([a-zA-Z0-9_-]{1,80})(?:\.(am|pm))?$/;
function incomingShare() {
  const params = new URLSearchParams(location.search);
  const fragment = shareFragment.exec(location.hash || '');
  return sharedTarget(params) || sharedTarget(liffStateQuery(params)) ||
    (fragment && sharedTarget(new URLSearchParams({ open: fragment[1], id: fragment[2], shift: fragment[3] || '' })));
}
function targetQuery(target) {
  const params = new URLSearchParams({ open: target.type, id: target.id });
  if (target.shift) params.set('shift', target.shift);
  return params.toString();
}
function rememberShare(target) {
  if (target && !logoutPhase) ss.set('dutyShared', targetQuery(target));
  return target;
}
let linkedShiftKey = null;
function clearSharedAddress() {
  ss.remove('dutyShared');
  const params = new URLSearchParams(location.search);
  const direct = sharedTarget(params), nested = sharedTarget(liffStateQuery(params));
  const hash = location.hash || '';
  if (!direct && !nested && !shareFragment.test(hash)) return;
  if (direct) { params.delete('open'); params.delete('id'); if (direct.type === 'day') params.delete('shift') }
  if (nested) params.delete('liff.state'); // SDK 初始化完成後才清掉已用完的一次性導向參數
  const query = params.toString(), anchor = hash.replace(shareFragment, '');
  const clean = location.pathname + (query ? '?' + query : '') + anchor;
  try {
    const h = window.history || history;
    h.replaceState(h.state, '', clean);
  } catch (e) {
    // 舊版 WebView 不能改歷史紀錄時，換到乾淨網址。編號在片段中只傳一次，
    // 下一頁以同文件片段導航清掉它；即使瀏覽器也禁用儲存，重整仍不會重開。
    const target = direct || nested;
    location.replace(target ? clean + (anchor ? '&' : '#') + 'duty-open=' + target.type + '.' + target.id + (target.shift ? '.' + target.shift : '') : clean + (anchor ? '' : '#'));
  }
}
function sharedRequestTarget() {
  if (pendingShare) return pendingShare;
  if (!view || !view.id) return null;
  const type = view.t === 'orderEdit' ? 'order' : view.t === 'take' && view.fromCard ? 'cover' : view.t;
  return Object.prototype.hasOwnProperty.call(sharedDestinations, type) ? { type, id: view.id } : null;
}
function sharedEventEnded(event) {
  const midnight = Date.parse(event.date + 'T00:00:00+08:00');
  const range = /^(\d{1,2}):([0-5]\d)\s*[-–—~～至到]\s*(\d{1,2}):([0-5]\d)$/.exec((event.time || '').trim());
  let endMinutes = 24 * 60; // 「整天」、只有開始時間等自由輸入，當日仍可看活動。
  if (range) {
    const start = Number(range[1]) * 60 + Number(range[2]);
    const end = Number(range[3]) * 60 + Number(range[4]);
    if (start < 1440 && end <= 1440) endMinutes = end < start ? end + 1440 : end;
  }
  return now() >= midnight + endMinutes * 60000;
}
function followSharedLink() {
  if (!pendingShare) return false;
  const { type, id, shift } = pendingShare;
  const [page, collection, label] = sharedDestinations[type];
  const dates = type === 'day' ? sharedDates(id) : null;
  const item = type === 'result' ? shiftResultById(id) :
    collection && (S[collection] || []).find(record => String(record.id) === id);
  const ownSwap = type === 'swap' && item && (myParty(item, 'from') || myParty(item, 'to'));
  const day = dates?.[0] || (type === 'event' && item?.date) || (type === 'cover' && item?.k.slice(0,10)) ||
    (type === 'result' && item && (item.k || item.a).slice(0,10)) || (ownSwap && item.a.slice(0, 10));
  linkedShiftKey = dates?.length === 1 && shift && hasOpenShifts() ? dates[0]+'|'+shift : null;
  if (day) { ym = day.slice(0, 7); selDay = day }
  if (ownSwap) histOpen = true;
  if (page === 'community' && item?.closed) communityHistory = true;
  setTab(page, true);
  if (day && page === 'roster') revealDayDetail();
  if (dates) {
    if (dates.length > 1) open({t:'sharedDays', days:dates});
    else {
      if (!mobileDay.matches) open({t:'day', ds:dates[0]});
      if (shift) {
        // 第一次從認領卡進來，先讓同事完成接班。「怎麼用」仍可手動開啟。
        if (hasOpenShifts() && S.wishScope) deferredTours.add(S.wishScope);
        revealSharedShift(shift);
      }
    }
  }
  else if (!item) toast(label + '已找不到，請向分享的人確認');
  else if (type === 'swap' && !myParty(item, 'from') && !myParty(item, 'to')) toast('這筆申請只有換班雙方可以開啟');
  else {
    open(type === 'event' ? { t: type, id: item.id, boardOrigin:true } : { t: type, id: item.id });
    if (item.closed) toast(label + '已截止，可以查看結果');
    else if (type === 'event' && sharedEventEnded(item)) toast('這個活動已結束');
    else if (type === 'swap' && item.state !== 'wait') toast('這筆換班申請已結束');
  }
  pendingShare = null;
  clearSharedAddress();
  return true;
}
let versionRead;
function checkVersion() {
  if (!versionRead) versionRead = readVersion().finally(() => { versionRead = null });
  return versionRead;
}
async function readVersion() {
  try { const r = await fetch("version.json?t=" + Date.now(), { cache: "no-store" }); const j = await r.json();
    if (logoutPhase || !(j.v > APP_VER) || ss.get("dutyVerTried") === String(j.v)) return;
    for (let i = 0; i < 100 && busy; i++) await new Promise(r => setTimeout(r, 150));   // 有請求在跑就等它結束再換版（不能直接跳過：背景讀取幾乎每次都同時在跑，跳過就等於永遠不更新）
    if (logoutPhase || busy || view || pendingShare || tour) return;
    ss.set("dutyVerTried", String(j.v)); location.replace(location.pathname + "?v=" + j.v) } catch (e) { }
}
const DEV = !CFG.liffId;                      // 沒填 LIFF 編號＝本機測試模式，用網址 ?u= 當身分
const DAY = 864e5, LIMIT = 3;
let S = null, me = "", ym = "", view = null, busy = false, skew = 0;
let confirmedState = null, requestTail = Promise.resolve(), requestCount = 0;
let waitingForApproval = false, verificationPending = false;
let tour = null, manualTourScope = '';
const pendingQuick = new Set(), quickIssues = new Map();
let rosterRetry = null, batchResult = null;
const $ = id => document.getElementById(id);
const el = (t, c, txt) => { const e = document.createElement(t); if (c) e.className = c; if (txt != null) e.textContent = txt; if (t === "button") e.type = "button"; return e };
const key = (d, s) => ym + "-" + String(d).padStart(2, "0") + "|" + s;
const parts = k => { const [dt, s] = k.split("|"), a = dt.split("-"); return { y: +a[0], m: +a[1], d: +a[2], s } };
const dateOf = k => new Date(k.slice(0, 10) + 'T12:00:00');
const sName = s => s === "am" ? "早班" : "晚班";
const isSun = k => dateOf(k).getDay() === 0;
function systemShiftHours(shift, sunday) {
  return sunday ? (shift === 'am' ? '09:00–14:00' : '14:00–19:00') : (shift === 'am' ? '09:00–15:00' : '15:00–21:00');
}
function fixedHours(k) { return systemShiftHours(parts(k).s, isSun(k)); }
const hours = k => importedIntervals(k).join('、') || fixedHours(k);
const wk = k => "週" + WD[dateOf(k).getDay()];
const full = (k, showYear = false) => { const p = parts(k); return (showYear || k.slice(0, 4) !== todayStr().slice(0, 4) ? p.y + "/" : "") + p.m + "/" + p.d + " " + wk(k) + " " + sName(p.s) };
const other = k => { const [d, s] = k.split("|"); return d + "|" + (s === "am" ? "pm" : "am") };
const now = () => Date.now() + skew;
const roster = () => S.roster;
const rosterKeys = () => Object.keys(roster()).sort();
function isMyShift(k, state = S) {
  return Array.isArray(state?.myShiftKeys) ? state.myShiftKeys.includes(k) : state?.roster?.[k] === me;
}
const myKeys = () => Array.isArray(S.myShiftKeys) ? S.myShiftKeys : rosterKeys().filter(k => isMyShift(k));
const shiftOwner = k => S.activeShiftOwners?.[k] || roster()[k];
// 申請保留當時填的姓名。只有後端能把那一班的舊名連回現在的班主。
const recordOwnerMatches = (k, name) => !!k && (roster()[k] === name || shiftOwner(k) === name);
const myParty = (row, side) => {
  const field = {from:'isFrom', to:'isTo', by:'isBy'}[side];
  return typeof row[field] === 'boolean' ? row[field] : row[side] === me;
};
// 與後端共用門市規則：台北時間到下班整點，班次即結束。
function shiftEnded(k) {
  const end = fixedHours(k).slice(-5);
  return now() >= Date.parse(k.slice(0, 10) + 'T' + end + ':00+08:00');
}
const waiting = (k, exceptId) => (S.busySlots || []).some(slot => slot.k === k && slot.state === "wait") ||
  S.reqs.some(r => r.id !== exceptId && r.state === "wait" && (r.a === k || r.b === k)) ||
  S.covers.some(c => c.state === "open" && c.k === k);
const left = x => Math.max(0, Math.ceil((x.at + LIMIT * DAY - now()) / DAY));
const clash = (who, give, take) => other(take) !== give && !!S.swapIdentityConflicts?.[take]?.includes(who);
const canCover = (who, k) => (who === me ? !isMyShift(k) : shiftOwner(k) !== who) && !clash(who, k, k);
const canRequestCover = k => !!me && isMyShift(k) && !shiftEnded(k) && !waiting(k);
const dayHours = k => isSun(k) ? 5 : 6;
function ok(a, b, exceptId) {
  const from = shiftOwner(a), to = shiftOwner(b);
  return from && to && from !== to && !shiftEnded(a) && !shiftEnded(b) &&
    !S.swapUnconfirmedShifts?.includes(a) && !S.swapUnconfirmedShifts?.includes(b) &&
    !waiting(a, exceptId) && !waiting(b, exceptId) && !clash(from, a, b) && !clash(to, b, a);
}
function swapChoices(r) {
  if (r.state !== "wait" || !myParty(r, 'to') || !recordOwnerMatches(r.a, r.from) || left(r) === 0) return [];
  return myKeys().filter(k => ok(r.a, k, r.id));
}
function noSwapReason(k, choices, owner, exceptId) {
  if (!(owner === me ? isMyShift(k) : recordOwnerMatches(k, owner))) return "這一班已換人或取消，請重新選班。";
  if (shiftEnded(k)) return publishedShiftEnded(k) ? "這一班已結束。" : "這一班已過換班截止時間。";
  if (waiting(k, exceptId)) return "這一班已有換班或代班申請。";
  if (!choices.length) return "已排定的班表裡沒有可選的班。若要跨月換班，請先請排班人員匯入該月班表。";
  if (choices.every(shiftEnded)) return choices.some(k => !publishedShiftEnded(k)) ? '候選班已過換班截止時間。' : "已排定的候選班都已結束。請等新月份班表匯入後再選。";
  return "其餘的班目前無法交換，請確認班主及進行中的申請。若要換其他月份，請先確認該月已排班。";
}
function recipientReason(r) {
  return left(r) === 0 ? "回覆期限已到。" : noSwapReason(r.a, myKeys(), r.from, r.id);
}
function canAcceptFixed(r) {
  return r.state === 'wait' && !!r.b && now() <= r.at + LIMIT * DAY && myParty(r, 'to') &&
    recordOwnerMatches(r.a, r.from) && isMyShift(r.b) && ok(r.a, r.b, r.id);
}
const LABEL = { wait: "等對方回覆", ok: "已換班", no: "對方不方便", cancel: "已撤回", expired: "班表已變更，申請失效", timeout: "超過 3 天沒回覆，已取消", open: "找代班中", taken: "已有人接手" };
const pendingShiftLabel = k => S.covers.some(c => c.state === "open" && c.k === k) ? LABEL.open : "申請中";
function shiftRecordStatus(record) {
  if (record.didDecline && ['no','open'].includes(record.state)) return '你已回覆沒辦法';
  if (record.state === 'no' && record.a && myParty(record,'to')) return '你回覆了不方便';
  if (record.state === 'expired') {
    const closed = [record.a || record.k, record.b].filter(k => k && shiftEnded(k));
    if (closed.length) return closed.some(k => !publishedShiftEnded(k)) ? '已過班務截止時間，申請失效' : '班次已結束，申請失效';
  }
  return LABEL[record.state] || record.state;
}


/* ---------- 連線 ---------- */
let toastT = 0;
function positionToast() {
  const t = $('toast'), panel = $('sheet');
  if (view) {
    if (t.classList.contains('on') && t.parentElement !== panel) $('grab').after(t);
  } else if (t.parentElement === panel) {
    $('pageWriteStatus').after(t);
  }
}
function panelShowsMessage(message) {
  if (!view || !message) return false;
  const normal = text => text.trim().replace(/[。.]$/, '');
  const wanted = normal(message);
  return Array.from($('sheet').querySelectorAll('p,.poll-status,[aria-live],[role="alert"],[role="status"],[data-toast-message]')).some(node =>
    node !== $('toast') && (normal(node.textContent) === wanted || node.dataset.toastMessage === message) &&
    node.getBoundingClientRect().height > 0);
}
function toast(msg, action) {
  toastRevision++;
  const t = $("toast");
  clearTimeout(toastT);
  t.textContent = !action && panelShowsMessage(msg) ? '' : msg;
  t.classList.toggle("actionable", !!action);
  t.classList.toggle('on', !!t.textContent || !!action);
  positionToast();
  if (!t.classList.contains('on')) return;
  if (action) {
    const dismiss = el('button', 'x toast-dismiss');
    dismiss.setAttribute('aria-label', '關閉提示');
    dismiss.append(icon('x', 's'));
    dismiss.onclick = () => toast('');
    t.append(action, dismiss);
  }
  toastT = setTimeout(() => {
    t.classList.remove("on", "actionable");
    if (action) t.textContent = "";
    positionToast();
  }, action ? 8000 : 2600);
}
/* 不具名許願的回條由目前已核准帳號在這個瀏覽器保存，具名願望由後端依本人帳號取回。 */
function wishReceiptRows(scope) {
  if (!scope) return [];
  try {
    const rows = JSON.parse(localStorage.getItem("dutyWishTokens/" + scope) || "[]");
    return Array.isArray(rows) ? rows.filter(row => /^[a-z0-9]{20,40}$/.test(typeof row === 'string' ? row : row?.pending || '')) : [];
  } catch (e) { return [] }
}
const wishReceiptValue = row => typeof row === 'string' ? row : row.pending;
function wishTokens(scope = confirmedState?.wishScope) {
  return wishReceiptRows(scope).map(wishReceiptValue);
}
function reconcileWishReceipts(scope, sent, indices) {
  if (!sent.length || !Array.isArray(indices) || !indices.every(i => Number.isInteger(i) && i >= 0 && i < sent.length)) return;
  const active = new Set(indices.map(i => wishReceiptValue(sent[i])));
  const checked = new Set(sent.filter(row => typeof row === 'string'));
  const rows = wishReceiptRows(scope);
  // 只移除本次有送去核對、而且後端已確認失效的舊回條。別頁正在送的願望保留。
  const next = rows.flatMap(row => {
    const token = wishReceiptValue(row);
    if (active.has(token)) return [token];
    return checked.has(token) ? [] : [row];
  });
  if (rows.length !== next.length || rows.some((row,i) => typeof row !== typeof next[i])) {
    try { localStorage.setItem('dutyWishTokens/' + scope, JSON.stringify(next)) } catch (e) {}
  }
}
function recheckRejectedWish(scope, token) {
  const rows = wishReceiptRows(scope);
  if (!rows.some(row => row?.pending === token)) return;
  // 交給隨後核對的清單判斷。若較早一次其實有送達，仍會保住這張回條。
  try { localStorage.setItem('dutyWishTokens/' + scope, JSON.stringify(rows.map(row => row?.pending === token ? token : row))) } catch (e) {}
}
function newWishToken() {
  const scope = confirmedState?.wishScope;
  if (!scope) return "";
  const t = Array.from(crypto.getRandomValues(new Uint8Array(15)), b => b.toString(36).padStart(2, "0")).join("").slice(0, 28);
  try {
    const key = "dutyWishTokens/" + scope, value = JSON.stringify(wishReceiptRows(scope).concat({pending:t}));
    localStorage.setItem(key, value);
    return localStorage.getItem(key) === value ? t : "";
  } catch (e) { return "" }
}
/* 登入：第一次用 LINE 的憑證換一張 30 天的通行證存在這支裝置，之後不用每小時重登 */
let liffReady = null;
let liffInitFailed = false;
let lineStarting = false;
function initializeLine() {
  liffInitFailed = false;
  lineStarting = !DEV;
  if (DEV) liffReady = Promise.resolve();
  else {
    let timer, script;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('LINE 連線逾時')), 15000) });
    const initializing = Promise.resolve().then(async () => {
      if (typeof liff === 'undefined' || typeof liff.init !== 'function') {
        await new Promise((resolve, reject) => {
          script = document.createElement('script');
          script.src = 'https://static.line-scdn.net/liff/edge/2/sdk.js';
          script.onload = resolve;
          script.onerror = () => reject(Error('LINE 載入失敗'));
          document.head.append(script);
        });
      }
      await liff.init({ liffId: CFG.liffId });
    });
    liffReady = Promise.race([initializing, timeout]).finally(() => {
      clearTimeout(timer);
      if (script) { script.onload = script.onerror = null; script.remove() }
    });
  }
  liffReady.then(() => {
    lineStarting = false;
    if (!DEV) markBoot('liffReady');
  }, () => { lineStarting = false; liffInitFailed = true });
}
// 有值班表通行證的裝置可以先看到班表，等 LINE 就緒才接受分享的那一次點擊。
function waitForLine(button) {
  if (!lineStarting) return;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  const enable = () => { button.disabled = false; button.removeAttribute('aria-busy') };
  liffReady.then(enable, enable);
}
// 通行證與後端確認的帳號一次寫入，同一個瀏覽器開兩個分頁也不會讀到錯配的一半。
let memorySession;
let displayedSession = '';
const sess = {
  get() {
    if (memorySession !== undefined) return memorySession;
    try {
      const raw = localStorage.getItem("dutySession");
      if (!raw) return null;
      if (!raw.startsWith('{')) return { session: raw, subject: '' }; // v38 的通行證
      const entry = JSON.parse(raw);
      if (typeof entry?.session !== 'string' || typeof entry.subject !== 'string') return null;
      return { session: entry.session, subject: entry.subject };
    } catch (e) { return null }
  },
  set(session, subject = '') {
    const entry = session ? { session, subject } : null;
    try {
      const previous = this.get();
      if (previous?.session !== session || previous?.subject !== subject) localStorage.removeItem('dutyPublicPair');
      if (entry) localStorage.setItem("dutySession", JSON.stringify(entry));
      else localStorage.removeItem("dutySession");
      memorySession = undefined;
    } catch (e) { memorySession = entry }
  }
};
// 網址只能提示登入；清除本機資料的依據是這個瀏覽器的登出旗標。
function signInHintFromUrl() {
  const params = new URLSearchParams(location.search);
  const values = params.getAll('signedOut');
  if (!values.length) return false;
  if (values.length === 1 && (values[0] === '1' || values[0] === 'pending') && !sess.get()?.session) return true;
  params.delete('signedOut');
  const query = params.toString();
  try {
    window.history.replaceState(window.history.state, '', location.pathname + (query ? '?' + query : '') + (location.hash || ''));
  } catch (_) {}
  return false;
}
const signInHint = !logoutPhase && signInHintFromUrl();
// LINE 的登入或二次導向可能重寫網址。只暫存這個分頁要開的類型、編號。
let pendingShare = signInHint ? null : rememberShare(incomingShare()) || sharedTarget(new URLSearchParams(ss.get('dutyShared') || ''));
function inExternalLineBrowser() {
  // A normal URL opened in LINE's in-app browser also reports isInClient=false.
  const lineBrowser = /\bLine\/[\d.]+/i.test(window.navigator?.userAgent || '');
  return !DEV && !lineBrowser && !lineStarting && !liffInitFailed && typeof liff !== 'undefined' && liff.isInClient?.() === false;
}
// 刪除途中瀏覽器可能重排順序，先取出全部名稱才不會漏刪。
const storageKeys = storage => Array.from({length:storage.length}, (_,i) => storage.key(i));
function clearDutyStorage(keepSession = false) {
  for (const type of ['localStorage', 'sessionStorage']) {
    try {
      const storage = type === 'localStorage' ? localStorage : sessionStorage;
      for (const key of storageKeys(storage)) {
        if (key?.startsWith('duty') && !(keepSession && type === 'localStorage' && key === 'dutySession')) storage.removeItem(key);
      }
    } catch (_) {}
  }
  for (const key of Object.keys(ssMem)) if (key.startsWith('duty')) delete ssMem[key];
  if (!keepSession) sess.set('');
}
function saveLogoutPhase(phase) {
  logoutPhase = phase;
  try {
    if (phase) localStorage.setItem(logoutFlag, phase);
    else localStorage.removeItem(logoutFlag);
  } catch (_) {}
  try {
    window.history.replaceState(null, '', location.pathname + (phase ? '?signedOut=' + phase : ''));
  } catch (_) {}
}
function showAccountGate(title, detail, label, action) {
  document.body.classList.add('account-locked');
  pendingShare = null;
  if (S || view) clearMemberState();
  const group = el('div', 'btns');
  const button = communityButton(label, action);
  group.append(button);
  gate(title, detail, [group]);
  if (!action) button.disabled = true;
  return button;
}
function showSignedOut() {
  const button = showAccountGate('', 'LINE 可能保留登入。公用電腦請同時關閉所有瀏覽器視窗，或改用無痕視窗。', '用 LINE 登入', async () => {
    if (button.disabled) return;
    button.disabled = true;
    try {
      if (!liffReady || liffInitFailed) initializeLine();
      await liffReady;
      if (liff.isLoggedIn()) liff.logout();
      if (logoutPhase) ss.set('dutyLoginRequested', '1');
      liff.login({redirectUri:location.href.split(/[?#]/)[0] + '?lineReturn=1'});
    } catch (_) { $('gp').textContent = 'LINE 登入未開啟，請檢查網路後再試一次。' }
    finally { button.disabled = false }
  });
}
function showPendingLogout() {
  showAccountGate('登出尚未完成', '這台裝置已隱藏班表。請連上網路，重試登出。', '重試登出', logoutDevice);
}
async function logoutDevice() {
  if (logoutRunning || logoutPhase === '1') return;
  logoutRunning = true;
  const session = sess.get()?.session;
  saveLogoutPhase('pending');
  showAccountGate('正在登出', '正在結束這台裝置的登入。', '登出中…');
  clearDutyStorage(true); // Keep only the session needed to retry a lost server response.
  let timer;
  try {
    if (session) {
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('逾時')), 20000) });
      const result = await Promise.race([timeout, fetch(CFG.api, {
        method:'POST', headers:{'Content-Type':'text/plain;charset=utf-8'},
        body:JSON.stringify({action:'logout', session})
      }).then(r => r.json())]);
      // LOGIN also covers a retry after the original success response was lost.
      if (result.loggedOut !== true && result.error !== 'LOGIN') throw Error('登出未確認');
      sess.set('');
    }
    if (!liffReady || liffInitFailed) initializeLine();
    await liffReady;
    if (liff.isLoggedIn()) liff.logout();
    clearDutyStorage();
    saveLogoutPhase('1');
    showSignedOut();
  } catch (_) { showPendingLogout() }
  finally { clearTimeout(timer); logoutRunning = false }
}
function loginRedirectUri(target = pendingShare) {
  const current = location.href.split('#')[0];
  if (!target) return current;
  const params = new URLSearchParams(location.search);
  params.set('open', target.type);
  params.set('id', target.id);
  if (target.shift) params.set('shift', target.shift);
  else params.delete('shift');
  return current.split('?')[0] + '?' + params.toString();
}
async function creds() {
  if (DEV) {
    const subject = new URLSearchParams(location.search).get("u") || "U1";
    const saved = sess.get();
    return saved?.subject === subject ? saved : {idToken:"dev:" + subject, subject};
  }
  let saved = sess.get();
  // 等 SDK 時其他分頁也可能換了帳號，完成後重新讀出整份通行證。
  if (saved && (typeof liff === 'undefined' || typeof liff.getDecodedIDToken === 'function')) {
    await liffReady.catch(() => {});
    saved = sess.get();
    if (logoutPhase) throw Error('登出中');
    const subject = !liffInitFailed && liff.isLoggedIn() && liff.getDecodedIDToken?.()?.sub;
    if (subject && subject !== saved?.subject) {
      if (saved) sess.set('');
      return { idToken: liff.getIDToken(), subject };
    }
    // 這次 LINE 與已配對的通行證同人，首次讀取就能附本人裝置上的許願回條。
    if (subject && saved) return { ...saved, receiptScope: subject };
  }
  if (saved) return saved;
  await liffReady;
  if (logoutPhase) throw Error('登出中');
  if (!liff.isLoggedIn()) {
    liff.login({ redirectUri: loginRedirectUri() });
    // 正常導向會離開本頁。若系統攔下跳轉，保留讓同事再次登入的入口。
    await new Promise(resolve => setTimeout(resolve, 15000));
    if (!liff.isLoggedIn()) throw Error('登入畫面未開啟');
  }
  return { idToken: liff.getIDToken(), subject: liff.getDecodedIDToken?.()?.sub };
}
function relogin() { try { liff.logout() } catch (e) { } liff.login({ redirectUri: loginRedirectUri() }) }
const pendingWrites = new Set();
// 每次按下都有獨立的本機記錄。同帳號、同一張單的後續修改會連到上一筆收據。
const deliveryChanged = '另一筆修改已生效。這張單在別的地方改過了，請重新確認';
const outboxPrefix = 'dutyOutbox97/';
const deliveryExpired = r => !(Date.now() - r?.at <= 24 * 60 * 60 * 1000);
const knownDeliveries = new Map();
let outboxOwner = '', gatedDeliveryOwner = '', deliveryTimer, deliveryRun;
const outboxTab = Math.random().toString(36).slice(2);
let releaseDeliveryLease;
const deliveryKey = r => outboxPrefix + encodeURIComponent(r.owner) + '/' + r.op;
const sameContent = (a,b) => JSON.stringify(a) === JSON.stringify(b);
function outboxRows(owner) {
  if (!owner) return [];
  const prefix = outboxPrefix + encodeURIComponent(owner) + '/';
  const keys = new Set(knownDeliveries.get(owner) || []);
  try {
    if (!knownDeliveries.has(owner)) for (let i=0; i<localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(prefix)) keys.add(k);
    }
    const rows = [];
    for (const k of keys) {
      const raw = localStorage.getItem(k);
      if (!raw) { keys.delete(k); continue }
      const row = JSON.parse(raw);
      if (deliveryExpired(row)) { discardDelivery(row); continue }
      if (row.owner === owner && deliveryKey(row) === k) rows.push(row);
    }
    knownDeliveries.set(owner,keys);
    return rows.sort((a,b) => a.at-b.at || a.op.localeCompare(b.op));
  } catch (_) { return [] }
}
function saveDelivery(row) {
  const key = deliveryKey(row);
  localStorage.setItem(key,JSON.stringify(row));
  if (!knownDeliveries.has(row.owner)) knownDeliveries.set(row.owner,new Set());
  knownDeliveries.get(row.owner).add(key);
}
function removeDelivery(row) {
  localStorage.removeItem(deliveryKey(row));
  knownDeliveries.get(row.owner)?.delete(deliveryKey(row));
}
// 連同這筆送出時留下的餐點草稿一起刪除；之後另外改過的草稿不動。
function discardDelivery(row) {
  if (row.draftKey) {
    let draft;
    try { draft = JSON.parse(store.get(row.draftKey)) } catch (_) { /* 保留無法辨識的草稿。 */ }
    if (draft?.delivery === row.op) clearOrderDraft(row.draftKey);
  }
  removeDelivery(row);
}
// 刪除過期的待送資料；指定帳號時，其他人的也刪除。回傳這台裝置還剩幾筆。
function sweepOutbox(owner = '') {
  let left = 0;
  try {
    for (const key of storageKeys(localStorage)) {
      if (!key?.startsWith(outboxPrefix)) continue;
      let row;
      try { row = JSON.parse(localStorage.getItem(key)) } catch (_) { /* 無法辨識的資料也不能送出。 */ }
      if (!deliveryExpired(row) && (!owner || row.owner === owner)) { left++; continue }
      if (row) discardDelivery(row);
      localStorage.removeItem(key);
    }
  } catch (_) {}
  return left;
}
function latestDelivery(kind,id) {
  if (!id || !outboxOwner || outboxOwner !== confirmedState?.wishScope) return;
  return outboxRows(outboxOwner).filter(r => !r.error && r.kind === kind && r.payload.id === id).pop();
}
function deliveryOwnerMatches(owner,c,gate = false) {
  if (logoutPhase || savedLogoutPhase() || c.subject !== owner) return false;
  const saved = sess.get(), live = previewLineSubject();
  return (!live || live === owner) && (!c.session || (saved?.session === c.session && saved.subject === owner)) &&
    (gate || (outboxOwner === owner && confirmedState?.wishScope === owner && !tour));
}
function mealValue(line) {
  return line?.quantities.some(Boolean) ? [line.quantities,line.note || '',(line.picks || []).map(copyPortion)] : null;
}
function voteValue(choices,size) {
  return choices?.length ? [[...choices].sort((a,b) => a-b),size || 1] : null;
}
function desiredDelivery(row) {
  return row.kind === 'order' ? mealValue(row.payload) : voteValue(row.payload.choices,row.payload.partySize);
}
function currentDelivery(row,x,name) {
  if (row.kind === 'poll') return voteValue(x.myChoices,x.myPartySize);
  return mealValue(x.ordered ? x.lines.find(l => l.name === name) : null);
}
function enqueueDelivery(v,x,action,payload) {
  const owner = confirmedState?.wishScope, kind = action === 'submitOrder' ? 'order' : 'poll';
  if (!owner || owner !== outboxOwner || tour || verificationPending || logoutPhase || savedLogoutPhase()) {
    toast('請重新讀取本人帳號後再送出'); return;
  }
  if (kind === 'order' && payload.name !== me) return;
  const rows = outboxRows(owner), prev = latestDelivery(kind,x.id);
  const op = opId(), at = Math.max(Date.now(),(rows.at(-1)?.at || 0)+1);
  const rev = prev ? prev.rev + 1 : x.delivery?.rev;
  const row = {owner,op,at,kind,action,payload:{...payload},title:x.title,
    rev, mark:prev ? null : x.delivery?.mark,
    before:prev ? desiredDelivery(prev) : currentDelivery({kind},x,me),
    parent:prev?.op || '', tries:0, next:0,
    definition:kind === 'poll' ? pollDefinition(x) : x.menuRev || 0};
  if (prev && sameContent(desiredDelivery(prev),desiredDelivery(row))) return;
  row.original = kind === 'order' ? (v.cart.cups.map(p => x.items[p.i].name +
    (portionDescription(x,p,'') ? '・'+portionDescription(x,p,'') : '')).join('\n') || '取消自己的點餐') +
    (payload.note ? '\n備註：'+payload.note : '') :
    (payload.choices ? payload.choices.map(i => x.options[i].label).join('、') +
       (payload.partySize ? '・'+payload.partySize+'位' : '') : '刪除自己的投票：'+(prev?.original || (x.myChoices || []).map(i => x.options[i].label).join('、')));
  if (kind === 'order') row.draftKey = orderDraftKey(v,me);
  try { saveDelivery(row) } catch (_) { toast('裝置無法保存待送內容，請保留面板後再試'); return }
  if (kind === 'order') {
    // 未確認前保留原版次及內容。後台退版或拒收時，原面板仍可重新核對。
    store.set(row.draftKey,JSON.stringify({cart:v.cart,serving:null,delivery:op}));
    delete v.cart; v.draftEdited = false; v.cancelAll = false;
  } else { v.sel = null; v.pollConfirm = ''; v.partySize = 1 }
  drawOutboxBanner();
  // 標示與存檔在點擊事件內完成；網路不阻擋面板操作。
  drawSheet();
  return startOutbox();
}
function refreshDeliveryForm() {
  if (view && S && ['order','orderEdit','poll','logout'].includes(view.t)) drawSheet();
  if (S && tab === 'community') renderCommunity();
}
function recheckOutboxAccount() {
  outboxOwner = ''; drawOutboxBanner();
  setTimeout(() => api('state'),0);
}
function failGatedOutbox(owner) {
  gatedDeliveryOwner = owner;
  for (const row of outboxRows(owner)) if (!row.error) { row.error = '這個帳號已無權限'; saveDelivery(row) }
}
function drawOutboxBanner() {
  const box = $('deliveryBanner');
  if (!box) return;
  const owner = outboxOwner || gatedDeliveryOwner;
  const rows = logoutPhase || savedLogoutPhase() ? [] : outboxRows(owner);
  box.hidden = !rows.length;
  box.replaceChildren();
  const pending = rows.filter(r => !r.error);
  if (pending.length) {
    const item = el('div','delivery-row');
    item.append(el('span','',pending.length === 1 ? pending[0].title+'・傳送中' : pending.length+' 筆傳送中'));
    box.append(item);
  }
  for (const r of rows.filter(r => r.error)) {
    const item = el('div','delivery-row');
    item.append(el('span','','你的'+r.title+'沒有送成功：'+r.error));
    const button = textLink('重新打開',() => {
      if (outboxOwner === r.owner && S && $('gate').hidden) open({t:'outboxDetail',row:r});
      else if (gatedDeliveryOwner === r.owner) {
        const original = el('p','delivery-original',r.original+'\n\n已看過這筆未送出的內容？');
        const cancel = textLink('取消',drawOutboxBanner);
        const confirm = textLink('確定',() => {
          if (gatedDeliveryOwner !== r.owner || logoutPhase || savedLogoutPhase()) return;
          removeDelivery(r); drawOutboxBanner();
        });
        const actions = el('div','btns');
        actions.append(cancel,confirm);
        const detail = el('div');
        detail.append(original,actions);
        item.replaceChildren(detail);
        cancel.focus();
      }
    });
    item.append(button); box.append(item);
  }
  if (rows.length) document.body.style.setProperty?.('--delivery-height',box.offsetHeight+'px');
}
function drawFailedDelivery(sb,v,head) {
  const r = v.row;
  if (r.owner !== outboxOwner) return;
  head(r.title,'沒有送成功：'+r.error);
  sb.append(el('p','delivery-original',r.original));
  const x = S[r.kind === 'order' ? 'orders' : 'polls']?.find(x => x.id === r.payload.id);
  if (x && !x.closed) sb.append(communityButton('回到原單核對',() => {
    // 保留失敗通知，直到本人明確處理；變更後的菜單或投票題目需本人重新選擇。
    const next = {t:r.kind,id:x.id};
    if (r.kind === 'poll' && !x.voted && sameContent(r.definition,pollDefinition(x))) {
      next.sel = new Set(r.payload.choices || []); next.partySize = r.payload.partySize || 1;
    } else if (r.kind === 'order' && r.definition === (x.menuRev || 0)) {
      orderCart(x,next,me);
      if (!next.draftEdited) {
        next.cart.cups = orderPortions(x,r.payload); next.cart.note = r.payload.note; next.draftEdited = true; saveOrderDraft(next);
      }
    }
    open(next);
  }));
  sb.append(communityButton('已處理，收起提醒',() => { removeDelivery(r); drawOutboxBanner(); close() },'gray'));
}
function startOutbox(wake = false) {
  if (deliveryRun || !outboxOwner || logoutPhase || savedLogoutPhase() || tour) return deliveryRun;
  const owner = outboxOwner, rows = outboxRows(owner).filter(r => !r.error);
  if (!rows.length) { drawOutboxBanner(); return } // 待送資料可能剛好過期。
  if (wake) for (const r of rows) if (r.next) { r.next = 0; saveDelivery(r) }
  for (const r of rows) if (r.parent && !rows.some(parent => parent.op === r.parent)) {
    r.error = '前一筆收據未能核對，請確認目前內容'; saveDelivery(r); drawOutboxBanner();
  }
  const ready = rows.find(r => !r.error && !r.parent && r.next <= Date.now());
  clearTimeout(deliveryTimer);
  if (!ready) {
    const due = rows.filter(r => !r.parent).map(r => r.next);
    if (due.length) deliveryTimer = setTimeout(startOutbox,Math.max(20,Math.min(...due)-Date.now()));
    return;
  }
  // 和現有 api 共用執行順序，背景傳送不鎖住按鈕。下一筆必須等上一筆的收據。
  const run = requestTail.then(() => lockDelivery(ready));
  deliveryRun = run;
  requestTail = run.catch(() => {});
  return run.catch(() => { if (outboxOwner === owner) toast('裝置未能保存傳送結果，請重新開啟核對') }).finally(() => {
    deliveryRun = null;
    if (outboxOwner === owner) { drawOutboxBanner(); refreshDeliveryForm() }
    deliveryTimer = setTimeout(startOutbox,50);
  });
}
async function lockDelivery(row) {
  const name = 'rosterDelivery/'+row.owner;
  async function run(holds) {
    const fresh = outboxRows(row.owner).find(r => r.op === row.op);
    if (!fresh || fresh.error || fresh.parent || fresh.next > Date.now() || outboxOwner !== row.owner) return;
    const key = deliveryKey(row);
    if (pendingWrites.has(key)) return;
    pendingWrites.add(key);
    try { await deliver(fresh,holds) } finally { pendingWrites.delete(key) }
  }
  if (typeof navigator !== 'undefined' && navigator.locks?.request)
    return navigator.locks.request(name,() => run(() => true));
  // 舊 WebView 用每頁獨立的取號記錄。同時進入的兩頁依票號與頁面識別排序，
  // 不會因為同時讀到「無人傳送」而都獲得同一把鎖。
  const prefix = name+'/turn/', key = prefix+outboxTab;
  function participants() {
    const list = [];
    for (let i=0; i<localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(prefix) && k !== key) {
        const turn = JSON.parse(localStorage.getItem(k) || 'null');
        if (turn?.until > Date.now()) list.push(turn);
      }
    }
    return list;
  }
  let ticket = 0;
  const mark = () => localStorage.setItem(key,JSON.stringify({tab:outboxTab,ticket,until:Date.now()+50000}));
  mark();
  try {
    ticket = 1 + participants().reduce((n,p) => Math.max(n,p.ticket),0);
    mark();
    if (participants().some(p => !p.ticket || p.ticket < ticket || (p.ticket === ticket && p.tab < outboxTab))) {
      localStorage.removeItem(key);
      await new Promise(resolve => setTimeout(resolve,250));
      return;
    }
    releaseDeliveryLease = () => localStorage.removeItem(key);
    await run(() => {
      const turn = JSON.parse(localStorage.getItem(key) || 'null');
      if (!turn || turn.until <= Date.now()) return false;
      mark(); return true;
    });
  } finally { localStorage.removeItem(key); releaseDeliveryLease = null }
}
async function deliver(r,holds) {
  const current = () => outboxOwner === r.owner && !logoutPhase && !savedLogoutPhase() && holds() && !deliveryExpired(r) && !!store.get(deliveryKey(r));
  if (!current()) return;
  let reply, reason = '', retry = false;
  const transport = {...r, checkedOrder:r.kind === 'order', current};
  async function exchange(action,payload) {
    reply = null;
    return request(action,payload,null,(message,again) => {reason=message; retry=again},
      (_,j) => { reply=j },false,transport);
  }
  const item = () => reply?.[r.kind === 'order' ? 'orders' : 'polls']?.find(x => x.id === r.payload.id);
  function compare(x) {
    if (!x) return '這張單已被刪除或已無法查看';
    if (!sameContent(r.definition,r.kind === 'order' ? x.menuRev || 0 : pollDefinition(x))) return '內容已更新，請重新核對';
    if (reply.me !== (r.payload.name || reply.me)) return '姓名已變更，請重新核對';
    return '';
  }
  function persistResult(success) {
    const x = item();
    // 先讓後續草稿取得真實版次，再移除前一筆；中間關頁可安全重核。
    const rows = outboxRows(r.owner);
    if (success) {
      for (const child of rows.filter(c => c.parent === r.op)) {
        if (child.rev !== x.delivery?.rev || x.delivery.op !== r.op) {
          child.error = deliveryChanged; saveDelivery(child); continue;
        }
        child.parent = ''; child.mark = x.delivery.mark;
        if (child.kind === 'order') child.payload.beforeRev = x.lines.find(l => l.name === reply.me)?.rev || null;
        saveDelivery(child);
      }
      discardDelivery(r);
    } else if (retry && !r.lastCheck && (++r.tries < 5 || (r.sent && (r.lastCheck = true)))) {
      r.foreground = true;
      r.next = Date.now()+Math.min(60000,1000 * 2 ** (r.tries-1));
      saveDelivery(r);
    } else {
      r.error = retry ? '重試用盡，'+reason+'；請核對最後紀錄' : reason;
      const chain = new Set([r.op]);
      saveDelivery(r);
      for (const child of rows) if (chain.has(child.parent)) {
        chain.add(child.op); child.error = '前一筆沒有確認，請核對後再送'; saveDelivery(child);
      }
    }
    if (reply && !reply.need && reply.wishScope === outboxOwner) apply(reply);
    drawOutboxBanner(); refreshDeliveryForm();
    if (success && !latestDelivery(r.kind,r.payload.id)) toast(r.kind === 'order' ?
      (desiredDelivery(r) ? '已送出點餐' : '已取消點餐') : (desiredDelivery(r) ? '投票已送出' : '已刪除你的投票'));
  }
  if (!Number.isSafeInteger(r.rev) || !r.mark) {
    reason = '缺少這張單的修訂號，請重新開啟後核對'; persistResult(false);
    return;
  }
  // 點餐有後端的版次核對。投票、舊請求補送則每次先讀本人、題目與目前內容。
  if (r.kind === 'poll' || r.sent || r.tries) {
    const ok = await exchange('state',{});
    if (!current()) return;
    if (!ok) { if (reason) persistResult(false); return }
    const x = item();
    reason = compare(x);
    if (!reason) {
      const value = currentDelivery(r,x,reply.me);
      if (r.sent && x.delivery?.op === r.op && x.delivery.rev === r.rev+1 && sameContent(value,desiredDelivery(r))) { persistResult(true); return }
      if (x.closed) reason = r.kind === 'order' ? '這次點餐已截止' : '這個投票已截止';
      else if (x.delivery?.rev !== r.rev || x.delivery.mark !== r.mark || !sameContent(value,r.before) || (r.kind === 'order' &&
          (x.lines.find(l => l.name === reply.me)?.rev || null) !== r.payload.beforeRev)) reason = deliveryChanged;
    }
    if (reason) { persistResult(false); return }
    if (r.lastCheck) { reason = '重試用盡，核對後仍未寫入'; persistResult(false); return }
  }
  r.sent = true; saveDelivery(r);
  // Older deployments cannot locate a form through the guarded envelope.
  const {id,...fields} = r.payload;
  const ok = await exchange(r.action,{...fields,delivery:{id,op:r.op,rev:r.rev,mark:r.mark}});
  if (!current()) return;
  if (ok) {
    reason = compare(item());
    if (!reason && item().delivery?.op === r.op && item().delivery.rev === r.rev+1 && sameContent(currentDelivery(r,item(),reply.me),desiredDelivery(r))) return persistResult(true);
    reason ||= '回應內容與這次不同，請重新核對';
  }
  if (reason) persistResult(false);
}

let pendingRead;
const perfKey = 'dutyPerfHistory';
let firstStateRendered = false;
// 開頁紀錄不含帳號、網址或班表。分開存在本機資料庫，多分頁也能各留一筆。
const bootKey = String(performanceOrigin()) + '-' + Math.random().toString(36).slice(2);
let bootDatabase, bootRows = [{key:bootKey}];
function performanceOrigin() {
  return typeof performance !== 'undefined' && performance.timeOrigin || Date.now() - (bootSample.scriptStart || 0);
}
function syncBootHistory(save) {
  if (!bootDatabase) return;
  try {
    const store = bootDatabase.transaction('opens', save ? 'readwrite' : 'readonly').objectStore('opens');
    if (save) store.put({key:bootKey, ...bootSample}, bootKey);
    const rows = store.getAll();
    rows.onsuccess = () => {
      if (save) rows.result.slice(0,-20).forEach(row => store.delete(row.key));
      bootRows = rows.result.slice(-20);
    };
  } catch (_) { /* 停用儲存時仍可讀取當頁數字。 */ }
}
function startBootHistory() {
  try {
    const open = window.indexedDB.open('rosterBootTimings', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('opens');
    open.onsuccess = () => {
      bootDatabase = open.result;
      bootDatabase.onversionchange = () => { bootDatabase.close(); bootDatabase = null };
      syncBootHistory(true);
      window.addEventListener('focus', () => syncBootHistory(false));
      document.addEventListener('visibilitychange', () => { if (!document.hidden) syncBootHistory(false) });
    };
  } catch (_) { /* 網頁其餘功能不需要本機量測資料庫。 */ }
}
function markBoot(key) {
  if (bootSample[key] !== null) return;
  bootSample[key] = bootClock();
  syncBootHistory(true);
}
function markRosterFrame() {
  const stale = document.body.classList.contains('stale');
  const key = stale ? 'snapshotPaint' : 'latestPaint';
  if (bootSample[key] !== null || typeof requestAnimationFrame !== 'function') return;
  requestAnimationFrame(() => {
    if (document.hidden || !$('gate').hidden || $('p-roster').hidden || !$('days').childElementCount ||
        document.body.classList.contains('stale') !== stale || (!stale && !firstStateRendered)) return;
    // rAF 在繪圖前執行，下一個任務才記這一幀完成的時間。
    setTimeout(() => markBoot(key), 0);
  });
}
function perfHistory() {
  try {
    const rows = JSON.parse(localStorage.getItem(perfKey) || '[]');
    return Array.isArray(rows) ? rows.slice(-20) : [];
  } catch (_) { return [] }
}
function savePerf(sample) {
  try { localStorage.setItem(perfKey, JSON.stringify([...perfHistory().slice(-19), sample])) } catch (_) { }
}
function perfPhases(phases) {
  if (!phases || typeof phases !== 'object') return;
  const result = {};
  for (const name of ['auth','lock','read','compute','write','publish','other']) {
    const part = phases[name];
    if (Number.isSafeInteger(part?.ms) && part.ms >= 0 && Number.isSafeInteger(part.count) && part.count >= 0)
      result[name] = {ms:part.ms, count:part.count};
  }
  return result;
}
window.dutyPerf = function () {
  const recent = perfHistory();
  const states = recent.filter(s => s && s.action === 'state' && s.outcome === 'ok');
  function median(rows, key) {
    const values = rows.map(s => s[key]).filter(Number.isFinite).sort((a,b) => a-b);
    if (!values.length) return null;
    const middle = Math.floor(values.length / 2);
    return values.length % 2 ? values[middle] : (values[middle-1] + values[middle]) / 2;
  }
  const state = [null, false, true].map(cacheHit => {
    const rows = states.filter(s => s.cacheHit === cacheHit);
    return {cacheHit, count:rows.length, medianRoundTripMs:median(rows,'roundTripMs'),
      medianServerMs:median(rows,'serverMs'), medianSheetReads:median(rows,'sheetReads'),
      medianFirstConfirmedMs:median(rows,'firstConfirmedMs')};
  });
  const boot = bootRows.map(({key, ...times}) => key === bootKey ? {...bootSample} : times);
  return {state, recent, boot};
};
// 點擊來源要在事件捕獲階段記下，因為表單有時會在發送前立即重畫。
let writeSource = null;
const writing = new Set();
let toastRevision = 0;
for (const eventName of ['click','change']) document.addEventListener(eventName, event => {
  const control = event.target.closest?.('button,select,input[type="submit"]');
  if (!control) return;
  const source = {control, label:control.textContent, view};
  writeSource = source;
  setTimeout(() => { if (writeSource === source) writeSource = null }, 0);
}, true);
function markWriteControl(job, control) {
  if (!control || !control.isConnected || control === job.control) return;
  job.control = control;
  job.wasDisabled = control.disabled;
  control.disabled = true;
  if (control.tagName !== 'BUTTON') return;
  job.original = Array.from(control.childNodes || []);
  const marker = el('span', '', '處理中…');
  job.marker = marker;
  control.replaceChildren(marker);
}
function syncWriteFeedback() {
  const current = [...writing].find(job => job.view === view);
  const source = current?.source;
  if (current && source && !current.control?.isConnected && source.view === view) {
    const control = source.control, scope = view ? $('sb') : document;
    let next = control.isConnected ? control : control.id ? $(control.id) : null;
    if (!next && control.classList.contains('queue-submit')) next = scope.querySelector('.queue-submit');
    if (!next && source.label) next = Array.from(scope.querySelectorAll('button')).find(b => b.textContent === source.label);
    markWriteControl(current, next);
  }
  // 匯入及還原會用進度頁取代整個表單，選單也不能放入提示文字。
  const needsLabel = current && (!current.marker?.isConnected || !current.control?.contains(current.marker));
  const sheetLabel = $('sheetWriteStatus'), pageLabel = $('pageWriteStatus');
  if (sheetLabel) sheetLabel.hidden = !needsLabel || !view;
  if (pageLabel) pageLabel.hidden = !needsLabel || !!view;
}
function finishWrite(job, ok) {
  writing.delete(job);
  const control = job.control;
  if (control?.isConnected) {
    if (job.marker && control.contains(job.marker)) control.replaceChildren(...job.original);
    control.disabled = job.wasDisabled;
  }
  syncWriteFeedback();
  if (logoutPhase || (ok && !job.showSuccessToast) || (job.owner && confirmedState?.wishScope && confirmedState.wishScope !== job.owner)) return;
  // 既有回條（含分享按鈕）優先；沒有專屬回條的操作才補上結果。
  const beforeHandlers = toastRevision;
  setTimeout(() => {
    if (logoutPhase || toastRevision !== beforeHandlers || job.replyToast) return;
    const result = job.action === 'request' ? '換班申請已送出' : job.action === 'claim' ? '姓名申請已送出' :
      job.action.startsWith('preview') ? '已完成預覽' : '已處理完成';
    toast(ok ? result : job.reason || '未能確認這次操作，請重新讀取');
  }, 0);
}
function api(action, extra, edit, onFailure, onSuccess, showSuccessToast = true) {
  if (tour || logoutPhase) return Promise.resolve(false); // 示範或已登出時停止背景讀取。
  const write = action !== 'state' && action !== 'log';
  const owner = confirmedState?.wishScope || me;
  const key = write && !['previewDeleteMonth','previewUndoImportRoster','previewRestoreMonthRoster'].includes(action) && !edit && JSON.stringify([owner, action, extra]);
  if (key && pendingWrites.has(key)) return Promise.resolve(false);
  if (key) pendingWrites.add(key);
  // 只有相鄰、沒有個別回呼的同一筆讀取可合併。中間夾了寫入就必須再讀。
  let readKey;
  if (!write && !edit && !onFailure && !onSuccess) {
    const saved = sess.get(), scope = confirmedState?.wishScope || saved?.subject;
    readKey = JSON.stringify([action, extra, owner, saved, sharedRequestTarget(), scope, wishReceiptRows(scope)]);
    if (pendingRead?.key === readKey) return pendingRead.result;
  }
  pendingRead = null;
  const job = write ? {action, view, owner:confirmedState?.wishScope, source:writeSource, showSuccessToast} : null;
  if (job) { writing.add(job); syncWriteFeedback() }
  // 從排進來算到回讀結束；前一筆與下一筆之間也不能換版。
  requestCount++; busy = true; document.body.classList.add("busy");
  syncSwapReplyButtons();
  const result = requestTail.then(() => {
    if (logoutPhase || (write && owner !== (confirmedState?.wishScope || me)) || (edit && !pendingQuick.has(edit))) return false;
    if (!job) return request(action, extra, edit, onFailure, onSuccess);
    return request(action, extra, edit, (reason, retry, detail) => {
      job.reason = reason;
      onFailure?.(reason, retry, detail);
      if (detail?.needsDoubleShiftConfirmation && job.view && view === job.view &&
          ['claimShift','take','accept'].includes(action)) {
        open({...job.view, sending:false, requiredDoubleShift:detail.existingShift, doubleShiftMessage:reason});
      }
    }, (id, state) => {
      job.received = true;
      const before = toastRevision;
      onSuccess?.(id, state);
      job.replyToast = toastRevision !== before;
    });
  }).then(ok => {
    if (job) {
      const message = $('toast')?.textContent || '';
      job.replyToast ||= !ok && !!job.reason && $('toast').classList.contains('on') && message.includes(job.reason);
      finishWrite(job, ok);
    }
    return ok;
  }).finally(() => {
    if (key) pendingWrites.delete(key);
    if (pendingRead?.result === result) pendingRead = null;
    if (--requestCount === 0) { busy = false; document.body.classList.remove("busy"); syncSwapReplyButtons(); scheduleTour() }
  });
  requestTail = result.catch(() => {});
  if (readKey) pendingRead = {key:readKey, result};
  return result;
}
function memberFormTarget(person) {
  return S.memberIdentityChecked ? {checkedMember:{sub:person.sub, stamp:person.bindingStamp}} : {sub:person.sub};
}
function readerMessage(message, fallback) {
  if (typeof message === 'string' && message.includes('每月店務表的 JSON 內容損壞')) return '這個月的店務資料讀不到，請找排班人員核對後再匯入。';
  return typeof message === 'string' && /[\u3400-\u9fff]/.test(message) &&
    !/\b(?:Exception|Error|TypeError|SyntaxError|JSON|stack trace|HTTP\s*\d{3})\b/i.test(message) ? message : fallback;
}
// The server groups adjacent shifts by month only for clients that request it.
// Expand the authorized response before the usual validation, UI and snapshot path.
function unpackRosterWire(reply) {
  if (Array.isArray(reply)) {
    const [tag, payload, numbers] = reply;
    if (tag !== 57 || reply.length !== 3 || !payload || typeof payload !== 'object' || Array.isArray(payload) ||
        !Array.isArray(numbers) || numbers.length !== 16 || numbers[1] > 1 ||
        !numbers.every(n => Number.isSafeInteger(n) && n >= 0)) throw Error('班表格式錯誤');
    const timing = {totalMs:0,sheetReads:numbers[0],cacheHit:!!numbers[1],phases:{}};
    ['auth','lock','read','compute','write','publish','other'].forEach((key,i) => {
      const ms = numbers[2 + i*2];
      timing.phases[key] = {ms,count:numbers[3 + i*2]};
      timing.totalMs += ms;
    });
    payload.timing = timing;
    return payload;
  }
  if (!reply || !Object.prototype.hasOwnProperty.call(reply, 'rosterMonths57')) return reply;
  const groups = reply.rosterMonths57;
  if ('roster' in reply || !Array.isArray(groups)) throw Error('班表格式錯誤');
  const roster = {};
  for (const group of groups) {
    if (!Array.isArray(group) || group.length !== 2 || !/^\d{4}-\d{2}$/.test(group[0]) ||
        !group[1] || typeof group[1] !== 'object' || Array.isArray(group[1])) throw Error('班表格式錯誤');
    for (const [slot, value] of Object.entries(group[1])) {
      if (!/^\d{2}\|(?:am|pm)$/.test(slot)) throw Error('班表格式錯誤');
      const key = group[0] + '-' + slot;
      if (Object.prototype.hasOwnProperty.call(roster, key)) throw Error('班表格式錯誤');
      roster[key] = value;
    }
  }
  reply.roster = roster;
  delete reply.rosterMonths57;
  return reply;
}
function validReply(j) {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return false;
  if (j.error || j.readOnly || j.confirmed === false) return true;
  if (j.need === 'claim') return Array.isArray(j.names);
  if (j.need === 'wait') return typeof j.name === 'string';
  return !j.need && typeof j.me === 'string' && j.me.length > 0 && Number.isFinite(j.now) &&
    j.roster && typeof j.roster === 'object' && !Array.isArray(j.roster) &&
    ['reqs','covers','notes','events'].every(key => Array.isArray(j[key]));
}
async function fetchReply(options, maxAttempts, timeoutMs) {
  const pending = new Set();
  let deadline, next, done = false;
  try {
    return await new Promise((resolve, reject) => {
      let sent = 0, failures = 0, sentAt;
      function schedule(delay) {
        clearTimeout(next);
        if (!done && sent < maxAttempts) next = setTimeout(send, delay);
      }
      async function send() {
        const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        if (ctl) pending.add(ctl);
        sent++; sentAt = Date.now();
        // 沒有回應就隔 5 秒補送。收到標頭後，仍要等到完整班表才能取消其他請求。
        schedule(5000);
        try {
          const res = await fetch(CFG.api, {...options, signal:ctl?.signal});
          const reply = unpackRosterWire(await res.json());
          if (!validReply(reply) || (res.ok === false && !reply.error)) throw Error();
          resolve(reply);
        } catch (error) {
          if (++failures === maxAttempts) reject(error);
          // 送出的都失敗了，不用等滿 5 秒；兩次至少隔 300 毫秒。
          else if (failures === sent) schedule(Math.max(0, sentAt + 300 - Date.now()));
        } finally {
          pending.delete(ctl);
        }
      }
      deadline = setTimeout(() => reject(Object.assign(Error(), {name:'AbortError'})), timeoutMs);
      send();
    });
  } finally {
    done = true;
    clearTimeout(deadline); clearTimeout(next);
    for (const ctl of pending) ctl.abort();
  }
}
async function request(action, extra, edit, onFailure, onSuccess, afterLogin = false, delivery = null) {
  const originalExtra = extra;
  const openingShare = !delivery && action === 'state' && !!pendingShare;
  if (verificationPending && action !== 'state') {
    if (edit) { pendingQuick.delete(edit); projectQuick() }
    if (onFailure) onFailure('班表待核對，請先重新讀取。', false);
    return false;
  }
  let perfSample;
  try {
    const c = await creds();
    if (delivery && !deliveryOwnerMatches(delivery.owner,c)) {
      if (!logoutPhase && !savedLogoutPhase() && outboxOwner === delivery.owner) {
        recheckOutboxAccount();
      }
      return false;
    }
    if (delivery && !delivery.current()) return false;
    // 測試模式用網址身分，會略過不相符的本機通行證。正式 LINE 首登必須仍無通行證。
    const ignoredDevSession = openingShare && DEV && !c.session ? sess.get()?.session : undefined;
    if (logoutPhase || (openingShare && !sameSharedReader(c, ignoredDevSession))) return false;
    if (openingShare && displayedSession && c.session !== displayedSession) gate('確認登入中', '正在讀取目前帳號的資料。');
    const read = action === 'state' || action === 'log';
    if (confirmedState?.wishScope && c.subject && c.subject !== confirmedState.wishScope) {
      clearMemberState(); gate('確認登入中', '正在讀取目前帳號的資料。');
      if (!read) {
        await request('state'); toast('LINE 帳號已切換，請確認後重新操作'); return false;
      }
    }
    if (action === 'editStoreOps' && !hasStoreOps(confirmedState)) {
      const reason = '後台已切換，請重新選擇班表核對。';
      if (edit) { pendingQuick.delete(edit); projectQuick(); render(); }
      if (onFailure) onFailure(reason, false);
      toast(reason); return false;
    }
    if (['confirmUndoImportRoster','confirmRestoreMonthRoster'].includes(action) &&
        !confirmedState?.rosterReversalPreview) {
      const reason = '後台已切換，請重新開啟班表管理。';
      if (onFailure) onFailure(reason, false);
      toast(reason); return false;
    }
    const scope = (afterLogin && c.session ? c.subject : null) || confirmedState?.wishScope ||
      (action === 'state' ? c.receiptScope : undefined);
    const shared = delivery ? {type:delivery.kind,id:delivery.payload.id} : sharedRequestTarget();
    extra = {...extra, storeOpsProtocol:1, orderIdentityProtocol:1, shiftIdentityProtocol:1, boardDeleteProtocol:1, memberIdentityProtocol:1, eventCategoryProtocol:1, swapPairProtocol:1, orderOptionProtocol:1, orderWorkflowProtocol:1};
    if (action === 'state' || /(?:Order|Poll)$/.test(action)) extra.deliveryProtocol = 1;
    extra.shiftHistoryProtocol = 1;
    extra.rosterWire = 1;
    extra.wishProtocol = 1;
    if (['state','accept','take','claimShift'].includes(action) || shared?.type === 'result') extra.shiftResultProtocol = 1;
    if (afterLogin && c.session && c.subject) extra.wishScope = c.subject;
    if ((edit?.checkedOrder || delivery?.checkedOrder) && (action === 'submitOrder' || action === 'proxyOrder')) {
      extra.checkedOrder = {quantities:extra.quantities};
      delete extra.quantities;
    }
    // r60：有選項的點餐，逐份選項與份數放同一個核對信封；沒有選項的單送出內容與 v74 相同。
    if (Array.isArray(extra.picks) && (action === 'submitOrder' || action === 'proxyOrder')) {
      extra.checkedOrder = {quantities:extra.checkedOrder ? extra.checkedOrder.quantities : extra.quantities, picks:extra.picks};
      delete extra.quantities; delete extra.picks;
    }
    if (extra.checkedOrder && Number.isInteger(extra.menuRev)) {
      extra.checkedOrder.menuRev = extra.menuRev;
      extra.checkedOrder.beforeRev = extra.beforeRev;
      delete extra.menuRev;
      delete extra.beforeRev;
    }
    if (extra.delivery) delete extra.id;
    const auth = c.session ? { session: c.session } : { idToken: c.idToken };
    const startMs = Date.now();
    const receipts = wishReceiptRows(scope);
    const body = JSON.stringify(Object.assign({action, wishScope:scope, tokens:receipts.map(wishReceiptValue)}, auth, extra, shared ? {shared} : {}));
    const options = {method:"POST", headers:{"Content-Type":"text/plain;charset=utf-8"}, body};
    // keepalive 上限是同一瀏覽器共用的 64 KiB，以實際 UTF-8 位元組計算。
    if (delivery && !read && !delivery.foreground && typeof Request !== 'undefined' &&
        'keepalive' in Request.prototype && new TextEncoder().encode(body).length <= 60000) options.keepalive = true;
    const j = await fetchReply(options, read && c.session ? 3 : 1, delivery && !read ? 15000 : 45000);
    if (delivery && (!deliveryOwnerMatches(delivery.owner,c) || !delivery.current())) return false;
    if (logoutPhase || (openingShare && !sameSharedReader(c, ignoredDevSession, j))) return false;
    if (openingShare) {
      $('gl').replaceChildren();
      $('gl').hidden = true;
    }
    if (!delivery && action === 'state' && j.need && c.subject && deliveryOwnerMatches(c.subject,c,true)) {
      sweepOutbox(c.subject);
      failGatedOutbox(c.subject);
    }
    if (action === 'state') markBoot('stateResponse');
    const timing = j.timing;
    perfSample = {at:Date.now(), front:APP_VER, action,
      outcome:j.error || j.readOnly || j.confirmed === false ? 'error' : j.need ? 'gate' : 'ok',
      roundTripMs:Math.max(0, Date.now() - startMs), firstConfirmedMs:null,
      serverMs:Number.isFinite(timing?.totalMs) ? timing.totalMs : null,
      sheetReads:Number.isInteger(timing?.sheetReads) ? timing.sheetReads : null,
      phases:perfPhases(timing?.phases),
      cacheHit:typeof timing?.cacheHit === 'boolean' ? timing.cacheHit : null};
    delete j.timing;
    if (delivery) {
      if (j.need) { onFailure('這個帳號已無權限', false); return false }
      // 登入過期時這筆還沒有結果。留著，同一人重新登入後先核對再補送。
      if (j.error === 'LOGIN' || j.retryAfterLogin) { recheckOutboxAccount(); return false }
      if (j.error || j.readOnly || j.confirmed === false) {
        const reason = j.error === '這張單在別的地方改過了，請重新確認' ? deliveryChanged : readerMessage(j.error, '系統忙線，請再試一次');
        if (j.detail?.current) setTimeout(() => api('state'),0);
        onFailure(reason, !!(j.readOnly || j.confirmed === false || /忙線|系統忙/.test(reason)));
        return false;
      }
      if (j.wishScope !== delivery.owner) {
        onFailure('回條的帳號無法核對，請用原帳號重新開啟',false); return false;
      }
      onSuccess(null,j);
      return true;
    }
    if (j.error && j.error !== 'LOGIN') j.error = readerMessage(j.error, '系統忙線，請再試一次');
    const readableDetail = typeof j.detail === 'string' && !/^\s*[\[{]/.test(j.detail) ? readerMessage(j.detail, '') : '';
    if (j.session) sess.set(j.session, j.wishScope || c.subject || '');
    else if (j.wishScope && c.session && !c.subject && sess.get()?.session === c.session) sess.set(c.session, j.wishScope);
    if (j.retryAfterLogin === true && j.session && !read && !afterLogin)
      return await request(action, originalExtra, edit, onFailure, onSuccess, true);
    if (j.error === "LOGIN") {
      if (c.session) {
        if (sess.get()?.session === c.session) sess.set("");
        clearMemberState(); gate('確認登入中', '正在重新讀取帳號資料。');
        if (read) return await request(action, extra, edit, onFailure, onSuccess);
        const message = '登入已過期，請確認最新資料後重新操作';
        if (onFailure) onFailure(message, false);
        await request('state'); toast(message); return false;
      }
      clearMemberState();
      const tried = ss.get("dutyRelogin");
      if (DEV) { gate("登入失敗", "測試身分無效"); return false }
      await liffReady;
      if (tried || liff.isInClient()) { ss.remove("dutyRelogin"); gate("需要重新登入", "請把這個畫面關掉，再點一次連結就可以了。" + (readableDetail ? "（" + readableDetail + "）" : "")); return false }
      ss.set("dutyRelogin", "1"); relogin(); return false }
    ss.remove("dutyRelogin");
    if (j.need && action !== "state" && action !== "claim") { apply(j); return false }          // 身分被解除或還沒核准：這次動作沒有成功，不能當成功
    if (j.readOnly || j.confirmed === false) {
      verificationPending = true;
      if (edit) { pendingQuick.delete(edit); projectQuick() }
      const message = [j.error, readableDetail].filter(Boolean).join(' ') || '班表還在核對，請稍後重新讀取。';
      if (onFailure) onFailure(message, ['confirmUndoImportRoster','confirmRestoreMonthRoster'].includes(action));
      retryGate('班表待核對', message);
      return false;
    }
    if (j.error) {
      if (action === 'state') withholdNewActions();
      if (action === 'addWish' && extra.anon && scope && j.error !== '系統忙線，請再試一次') {
        recheckRejectedWish(scope,extra.token);
        if (view?.tk === extra.token) view.tk = '';
      }
      if (["take", "unpost"].includes(action) && j.error.startsWith("找不到這筆")) j.error = "找不到這筆代班申請";
      if (onFailure) onFailure(j.error, j.error === '系統忙線，請再試一次', j.detail);
      if (edit) return await reconcileQuick(edit, j.error, false);
      if (!S && action === "state") { retryGate("打不開", j.error + (readableDetail ? "（" + readableDetail + "）" : "")); return false }
      toast(j.error);
      if (action !== 'state') {
        const dialog = view;
        const refreshed = await request('state');
        if (refreshed && dialog?.guardedDelete && view === dialog &&
            ['confirmDelNote','confirmDelEvent','confirmDelCategorizedEvent'].includes(action) &&
            /內容已變更|找不到這/.test(j.error)) {
          open({t:action === 'confirmDelNote' ? 'notice' : 'event', id:extra.id, boardOrigin:dialog.boardOrigin});
        }
      }
      return false;
    }
    if (edit) { pendingQuick.delete(edit); quickIssues.delete(edit.key) }
    const createdId = j.createdId;
    delete j.createdId;
    if (scope && j.wishScope === scope) reconcileWishReceipts(scope, receipts, j.activeWishReceipts);
    if (action === "state") document.body.classList.remove("stale");
    apply(j);
    if (action === 'state' && !j.need && !firstStateRendered) {
      firstStateRendered = true;
      if (typeof performance !== 'undefined' && typeof performance.now === 'function')
        perfSample.firstConfirmedMs = Math.round(performance.now());
    }
    // 舊通行證、換帳號或無法核對時，由後端確認歸屬後再取回條。
    if (j.wishScope && j.wishScope !== scope && wishTokens(j.wishScope).length) await request('state');
    if (onSuccess) onSuccess(createdId, j);
    return true;
  } catch (e) {
    if (delivery) {
      onFailure(e?.name === 'AbortError' ? '等太久沒有回應' : '連線失敗', true);
      return false;
    }
    if (logoutPhase || (openingShare && observeSharedLogout())) return false;
    if (e?.message === '登入畫面未開啟') {
      if (edit) { pendingQuick.delete(edit); projectQuick() }
      if (onFailure) onFailure(e.message, false);
      retryGate('需要重新登入', '請點重新登入，再繼續剛才的操作。', '重新登入');
      return false;
    }
    const timedOut = e && e.name === "AbortError";
    if (onFailure) onFailure(timedOut ? '等太久沒有回應' : '連線失敗', true);
    if (edit) return await reconcileQuick(edit, timedOut ? "等太久沒有回應" : "連線失敗", true);
    if (action === 'state' || action === 'claimShift' || action === 'removeShift') withholdNewActions();
    if (S) toast(timedOut ? "等太久沒有回應。請先重新整理，確認剛剛那一步有沒有成功" : "連線失敗，請再試一次");
    else retryGate("連線失敗", "網路恢復後，再試一次就能繼續。");
    return false;
  } finally { if (perfSample && !logoutPhase) savePerf(perfSample) }
}
/* ---------- 小工具 ---------- */
const NS = "http://www.w3.org/2000/svg";
const ICON = {
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  share: '<path d="M12 15V3m-4 4 4-4 4 4M7 10H5v11h14V10h-2"/>',
  poll: '<path d="M5 20V10h4v10M10 20V4h4v16M15 20v-7h4v7M3 20h18"/>',
  meal: '<path d="M5 3v6M8 3v6M11 3v6M5 7h6M8 9v12M19 3c-3 2-4 7-1 9h1M19 3v18"/>',
  cal: '<rect x="3.5" y="5" width="17" height="15.5" rx="3.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  board: '<path d="M5 4.5h14a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 19 16.5h-6l-4.5 4v-4H5A1.5 1.5 0 0 1 3.5 15V6A1.5 1.5 0 0 1 5 4.5z"/><path d="M8 9h8M8 12.5h5"/>',
  wish: '<path d="M12 3.5l2.5 5.4 5.9.7-4.4 4 1.2 5.8L12 16.5l-5.2 2.9L8 13.6l-4.4-4 5.9-.7z"/>',
  admin: '<circle cx="9" cy="8.5" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.900 1.900 6.500 5.500M16 5.200a3.500 3.500 0 0 1 0 6.600M18.500 14.800c1.700.800 2.700 2.500 3 5.200"/>',
  cake: '<path d="M3 20h18M4.5 19v-7h15v7M4.5 14.5q2 2.8 4 0 1.8 2.8 3.5 0 1.8 2.8 3.5 0 2 2.8 4 0M8 12V8m4 4V8m4 4V8M8 5v-1m4 1V3m4 2V4"/>',
  broom: '<path d="m13 9 4.5-6 2.5 2-4.5 6M5 12l5.3-4 6.5 4.7-3.2 7.8L3 16.5zM8.7 15l-1.8 2.7m5-1.5-1.5 2.8"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.600 5.600l1.400 1.400M17 17l1.400 1.400M5.600 18.400L7 17M17 7l1.400-1.400"/>',
  moon: '<path d="M20 14.500A8 8 0 0 1 9.500 4a8 8 0 1 0 10.500 10.500z"/>',
  lantern: '<path d="M8 3h8M8 17h8M12 17v4m-2-1v1m4-1v1M8 5h8c2.6.9 4.1 2.8 4.1 5.3S18.6 14.5 16 15H8c-2.6-.5-4.1-2.3-4.1-4.7S5.4 5.9 8 5Zm2 0c-2 2.5-2 7.5 0 10m4-10c2 2.5 2 7.5 0 10"/>',
  sparkles: '<path d="M9.5 5.7c.8 4.7 2.1 6.1 6.3 7.2-4.2.9-5.5 2.5-6.3 7.1-.8-4.6-2.2-6.2-6.3-7.1 4.1-1.1 5.5-2.5 6.3-7.2ZM17.4 2.8c.4 2.3 1.1 3.1 3.4 3.7-2.3.6-3 1.4-3.4 3.7-.4-2.3-1.2-3.1-3.4-3.7 2.2-.6 3-1.4 3.4-3.7Z"/>',
  lily: '<path d="M12 15.3c-4.2 0-7.8-3.3-9.2-7.3 2.6.2 4.7 1.2 6.3 2.6C8 7.7 8.4 5.1 10.4 2.4c2.5 2.1 4 5 3.9 7.8 1.6-2.1 4-3.3 6.7-3.6-1.1 4.8-4 8.7-9 8.7Zm0 0c.9 2.2.8 4.1.1 6.2m.6-3.2c2.5-.1 4.3-1.1 5.6-2.6"/>',
  sprig: '<path d="M4 20.5c4.1-5.4 7.7-9.1 13.2-13.7M9.5 14.6c-2.7-5.9 2.5-11.2 11-11.1.4 6.8-3.1 12.8-11 11.1Zm-3 3C2.9 17 2 14 2.8 10.8c2.5.9 4.2 3.4 3.7 6.8Z"/>',
  helmet: '<path d="M4.1 15.1v-1.5c0-3.5 2-6.4 5.2-7.6m5.4 0c3.2 1.2 5.2 4.1 5.2 7.6v1.5M9.8 10.5l-.6-6.1a11 11 0 0 1 5.6 0l-.6 6.1M3 15.3h18v3.3H3z"/>',
  zongzi: '<path d="m3.4 16.1 7.2-11.5c.7-1.1 2-1.2 2.8 0l7.2 11.5c.6 1 .1 1.9-.9 2.2l-6.6 2.2a3.4 3.4 0 0 1-2.2 0l-6.6-2.2c-1-.3-1.5-1.2-.9-2.2ZM7.5 9.7l11.8 8.6M16.3 9.4l-11 9.2m6-4.4 1.1 6.3"/>',
  moonCloud: '<path d="M7.4 17.5a7.7 7.7 0 1 1 10.7-3.8M10 20h8.6a3.1 3.1 0 1 0-.4-6.2 4.5 4.5 0 0 0-8.7.6A2.8 2.8 0 0 0 10 20Z"/>',
  book: '<path d="M12 6.2C8.8 4.2 5.3 4 2.8 5.1v13c2.8-1.1 6.4-.8 9.2 1.5 2.8-2.3 6.4-2.6 9.2-1.5v-13C18.7 4 15.2 4.2 12 6.2Zm0 0v13.3"/>',
  flag: '<path d="M4.5 21V3.5m0 1.4c6.1-4.1 9.2 3.8 15 .4V15c-5.8 3.4-8.9-4.5-15-.4"/>',
  star: '<path d="m12 2.8 2.9 5.9 6.5 1-4.7 4.6 1.1 6.5-5.8-3.1-5.8 3.1 1.1-6.5-4.7-4.6 6.5-1z"/>',
  fir: '<path d="m12 2.5 5.2 6.2h-2.5l4.4 5.3h-3.2l4.3 4.8H3.8l4.3-4.8H4.9l4.4-5.3H6.8L12 2.5ZM12 19v2.5"/>',
  chev: '<path d="M9.500 5.500L16 12l-6.500 6.500"/>'
};
function icon(name, cls) { const s = document.createElementNS(NS, "svg"); s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("class", "ic" + (cls ? " " + cls : "")); s.setAttribute("aria-hidden", "true"); s.innerHTML = ICON[name]; return s }
const chev = () => icon("chev", "s chev");
const shiftIcon = s => icon(s === "am" ? "sun" : "moon", s === "am" ? "sun" : "moon");
const HOLIDAY_ICONS = {
  lantern:'燈籠', sparkles:'星芒', lily:'百合', sprig:'嫩葉', helmet:'安全帽',
  zongzi:'粽子', moonCloud:'月與雲', book:'書本', flag:'旗子', star:'星星', fir:'聖誕樹'
};
// v43／v46 公開快取沒有假期編號，原始日期可用來認回內建圖示與插畫。
const LEGACY_HOLIDAY_ICONS = {
  '2026-12-25':'fir','2027-01-01':'sparkles','2027-02-04':'lantern','2027-02-27':'lily',
  '2027-04-03':'sprig','2027-04-30':'helmet','2027-06-09':'zongzi','2027-09-15':'moonCloud','2027-09-28':'book',
  '2027-10-09':'flag','2027-10-23':'star','2027-12-24':'fir','2027-12-31':'sparkles'
};
function holidayIconKey(h) {
  if (Object.prototype.hasOwnProperty.call(HOLIDAY_ICONS, h.icon)) return h.icon;
  return LEGACY_HOLIDAY_ICONS[h.id || h.start] || 'flag';
}
// r21 定案插畫。每一段連假共用一幅線稿，字卡使用同一張原稿的彩色版。
const FESTIVAL_DRAWINGS = (() => {
  function fir(x, y, scale) {
    return `<g transform="translate(${x} ${y}) scale(${scale})">
      <path class="fest-deep" d="M0 0C-2 9-6 14-10 18l7-1c-3 8-9 15-15 19l8-1c-4 8-10 15-17 20l10-2c-4 8-9 14-15 18 10 0 20-3 28-7l-1 10h9L4 65c8 4 18 6 28 6-7-5-12-11-16-18l11 2c-8-6-14-13-17-20l8 1C12 32 7 25 4 17l6 1C5 12 2 6 0 0Z"/>
      <path class="fest-etch" d="M0 8v56M-7 22l7-4 6 3m-17 13 11-6 11 5m-21 7 10-5 8 3m-26 11 18-8 17 8m-30 6 13-6 11 5m-34 10 23-9 22 9m-13-44 3 2M-15 51l-4 3"/>
    </g>`;
  }

  function hangingLantern(x, y, scale) {
    return `<g transform="translate(${x} ${y}) scale(${scale})">
      <path class="fest-fine" d="M0-30v29m-4 0q4-5 8 0"/>
      <path class="fest-accent" d="M-10 1q10-2 20 0l4 5h-28z"/>
      <path class="fest-deep" d="M-14 7c-14 6-19 16-16 26 2 8 9 14 17 18q13 5 26 0c11-5 18-13 18-22 0-10-6-17-17-22Z"/>
      <path class="fest-etch" d="M-14 9c-9 9-10 28-1 39m9-39c-5 12-5 28 0 41M6 9c5 14 5 29 0 41m9-41c9 10 10 28 0 39M-27 21q27-11 55 0m-57 15q29 10 58 0"/>
      <path class="fest-accent" d="M-13 51q13 4 26 0l-3 5h-20Z"/>
      <path class="fest-fine" d="M0 57v6m-5 3q5-8 10 0m-10 1-2 11 4-3 3 4 2-5 4 2-1-10"/>
    </g>`;
  }

  return {
    fir: `
      <path class="fest-haze" d="M-4 91c22-12 42-14 60-7 18 6 29 8 46 4 25-7 41-14 64-12 23 3 40 0 79-9v39H-4Z"/>
      <path class="fest-fine" d="M-6 85c19-10 35-14 51-11m-24 13c18-5 43-4 60-1m60-4c33-14 70-5 101-19m-61 20c17-2 29-5 41-11"/>
      ${fir(163,28,.70)}${fir(135,3,1.22)}${fir(87,46,.53)}
      <path class="fest-accent" d="m80 14 1.7 5.4L87 21l-5.3 1.7L80 28l-1.7-5.3L73 21l5.3-1.6ZM190 20l1.2 3.8L195 25l-3.8 1.1L190 30l-1.1-3.9L185 25l3.9-1.2Z"/>
      <path class="fest-fine" d="m52 46 2 0m144-4h2m-91-26h1M106 94c9 0 15-1 20-3"/>
    `,
    lantern: `
      <path class="fest-fine" d="M-8 3c32-11 66-6 91-2 42 7 73 6 99-1 19-5 41-6 66 0M-5 89c18 1 39-4 48-14m-39 9c12 0 23-2 30-5"/>
      ${hangingLantern(180,6,.65)}${hangingLantern(118,14,1.00)}
      <path class="fest-fine" d="M167 86c18 2 26-2 33-7 6-5 15-7 18-3 3 4-1 6-5 5m-30 11c15-1 24-7 30-9m-10 12 11-5m-149-50h7m-4-4v7"/>
    `,
    lily: `
      <path class="fest-fine" d="M76 115c16-28 34-53 63-72m-31 34c17-6 32-3 49-11m-50 13c-2-11-8-17-11-27"/>
      <path class="fest-deep" d="M79 110c10-26 12-39 2-60-3 19 0 38-2 60Zm18-24c16-13 35-19 57-17-17 2-38 12-57 17Z"/>
      <path class="fest-petal" d="M109 63c9-13 15-27 26-34 1-7 8-16 12-22-1 9 1 14 5 17 6-1 16-8 22-14-2 8-5 17-8 20 7 1 15 0 21-2-4 6-12 12-20 15-2 7-3 14-1 20-8-3-16-9-18-15-10 8-24 9-39 15Z"/>
      <path class="fest-fine" d="M110 62c15-8 27-16 41-30m-8 5c-3-3-6-7-8-9m12 13c6-3 12-7 17-10m-16 17c4-4 8-5 14-7m-6-8c6-8 12-13 19-16m-17 18c7-7 15-10 22-11"/>
      <path class="fest-accent" d="M172 17q5-5 7-3 1 3-5 6Zm6 8q6-3 7-1t-6 4Z"/>
      <path class="fest-petal" d="M94 60c-1-10-7-15-10-21 8 5 15 7 17 15 1 5-3 7-7 6Z"/>
      <path class="fest-fine" d="M96 59c0-7-4-13-8-16M55 103c11-7 20-10 32-9m26-3c14-4 24-5 45-4"/>
    `,
    moonCloud: `
      <circle class="fest-accent" cx="126" cy="47" r="33"/>
      <path class="fest-fine" d="M101 34a29 29 0 0 1 13-13m21-1 4 2m11 8 3 6m-48 18q4 11 13 15"/>
      <path class="fest-petal" d="M28 63h24c4-9 13-13 20-9 4-5 12-7 18-4 4 2 6 5 7 8h20c7 0 10 3 10 7H31"/>
      <path class="fest-fine" d="M21 70h42m12 0h40M53 61h18c3-5 8-7 12-5m86-35h18m5 0h9"/>
      <path class="fest-haze" d="M84 100q28-3 44-13c17-8 19-16 32-17 5-7 15-11 23-7 8 2 11 10 11 14h13q9 0 15 5h20v22Z"/>
      <path class="fest-fine" d="M116 90c26-6 31-21 48-17 3-7 11-11 18-7m-34 18h21c5-8 14-9 21-4h18m-44 9h34m11 0h22m-172-66v6m-3-3h6m125 15v4m-2-2h4"/>
    `,
    book: `
      <path class="fest-haze" d="M47 85c41 2 79 6 102 14 19-10 47-15 72-17l-28-5-48 6-48-7Z"/>
      <path class="fest-deep" d="m62 41 22-18 58 12 40-11 23 52c-20-1-40 2-59 12-26-12-55-16-87-13Z"/>
      <path class="fest-petal" d="M72 33c23-5 48-2 68 9l5 39c-22-12-48-16-77-12Z"/>
      <path class="fest-petal" d="M140 42c9-14 23-24 42-29l17 52c-20 1-38 6-54 16Z"/>
      <path class="fest-fine" d="M67 72c29-3 54 0 77 12m3-1c17-9 31-13 50-15M80 39c16-1 34 2 50 8m-50-1c19 0 33 3 48 8m-50-1c14 0 28 2 39 5m33-15c6-7 17-14 26-16m-24 23c8-7 17-12 26-15m-25 22c6-6 13-10 19-12"/>
      <path class="fest-accent" d="M110 32q6 1 11 4l-2 21-5-5-5 2Z"/>
      <path class="fest-fine" d="M41 81c17-4 38-3 55-1m83 1c19-5 32-5 48-3m-27-54 4-6m-1 11 7-2"/>
    `,
    sparkles: `
      <path class="fest-haze" d="M48 99c19-4 37-4 54-2l28-5 27 2c15-3 36-5 55-3l31-7v19H48Z"/>
      <path class="fest-fine" d="M98 92c14-6 23-21 23-38m-28 36c8-5 14-11 17-18m45 17c8-3 15-8 20-19"/>
      <path class="fest-fine" d="M118 28c-2-10-6-16-14-21m9 27c-8-7-19-10-29-9m27 15c-12 0-19 4-26 10m29-4c-7 5-12 12-14 19m29-38c3-10 8-17 16-22m-10 26c8-6 17-9 27-8m-26 16c10 0 19 4 27 11m-30-5c6 4 10 10 12 16"/>
      <path class="fest-accent" d="M124 19c1 10 4 14 13 17-9 2-12 6-13 16-2-9-5-14-14-16 9-3 12-7 14-17Z"/>
      <path class="fest-deep" d="m183 38 2.5 8.5L194 49l-8.5 2.5L183 60l-2.5-8.5L172 49l8.5-2.5Z"/>
      <path class="fest-fine" d="m175 39-5-6m17 8 5-7m2 14 8-2m-11 10 6 6m-22-8-6 5m-76-46 2 2m47 1 2-3m-68 39 3-1m71 12 2 3m39-39h3m-1.5-1.5v3"/>
    `,
    sprig: `
      <path class="fest-haze" d="M22 99c36-16 57-15 81-7 21 6 43 5 69-2 18-5 44-8 71-8v22H22Z"/>
      <path class="fest-fine" d="M58 102c27-16 52-38 72-62 12-14 23-22 40-32m-71 62c-6-5-12-11-15-17m33-4c4-8 5-15 5-24m17 12c10-2 21-2 30 0"/>
      <path class="fest-deep" d="M99 70C86 71 78 62 72 45c15 4 26 10 27 25Zm18-20c-10-4-12-14-11-27 10 8 15 16 11 27Zm22-23c-2-10 4-17 15-24 1 11-4 20-15 24Z"/>
      <path class="fest-petal" d="M106 64c7-14 19-17 36-16-8 11-20 17-36 16Zm28-30c10-11 22-12 39-8-12 9-23 12-39 8Zm20-17c6-10 16-13 28-14-5 8-16 14-28 14Z"/>
      <path class="fest-etch" d="M78 51c8 5 14 12 19 17m12-38 6 15m29-24 5-10"/>
      <path class="fest-fine" d="m110 62 24-10m6-18 25-6M40 84c13-5 22-6 33-4m81 9c18-7 38-10 55-10M67 13l-4 7m14-2-3 5m117 12-5 8m17-9-4 7"/>
    `,
    helmet: `
      <path class="fest-haze" d="M40 85c19-4 40-5 63-3 20 2 59-5 96-4l23 5c-27 4-66 10-102 10-33 1-58-2-80-8Z"/>
      <path class="fest-petal" d="m149 78 44-22 3 4-44 23-8 1Z"/>
      <path class="fest-fine" d="m148 80 4 3m36-24 2 3"/>
      <path class="fest-deep" d="M74 65c2-23 17-40 38-45 19-6 39 0 51 13 7 8 12 19 14 31l-9 7-81 2Z"/>
      <path class="fest-accent" d="M106 60c1-17 7-31 17-40l12-2 9 2c-12 10-20 25-21 41Z"/>
      <path class="fest-etch" d="M82 59c2-15 9-25 20-31m34 30c3-10 8-20 16-27m-19 27 4-11m13 11 6-12"/>
      <path class="fest-petal" d="M74 61c24 5 62 5 101-2l9 7-5 6c-20 7-78 12-107 4l-5-6Z"/>
      <path class="fest-fine" d="M71 69c35 7 75 4 109-3m-71-12c3-14 8-24 16-31M50 80c5-1 10-2 17-2m108 2 15-4m-7-52 4-5m0 11 7-2"/>
    `,
    zongzi: `
      <path class="fest-haze" d="M57 95c20-5 47-7 65-5 24-5 42-6 65-4l14 4c-35 7-58 9-82 8-26 3-48 2-62-3Z"/>
      <path class="fest-fine" d="M149-4c-4 11-1 16 6 25m-7-18c-6 10-13 16-23 22m25-16c5-5 11-7 15-5-1 7-7 11-14 10"/>
      <path class="fest-petal" d="M153 20q3-4 6 0l20 28q2 4-1 6l-19 10q-3 1-6 0l-21-9q-4-2-2-6Z"/>
      <path class="fest-fine" d="m140 35 30 23m-4-28-26 27m14-11 3 17m-11-30 19 13"/>
      <path class="fest-deep" d="M112 27q4-5 8-1l29 44q3 5-1 8l-27 13q-4 2-8 0L82 77q-4-2-2-7Z"/>
      <path class="fest-etch" d="m94 53 40 29m-39-34 43 30m-47-19 32 25m4-44 16 20m-43 12-11-4"/>
      <path class="fest-accent" d="m95 49 2-3 46 30-3 3Z"/>
      <path class="fest-petal" d="m132 44 2 4-48 31-4-2Z"/>
      <path class="fest-fine" d="m113 63 6 26m-3-27c6 3 10 2 12-1 0-4-7-4-12 1Zm-1 0c-1-6-6-9-9-6-3 3 2 7 9 6Zm1 1c3 7 6 11 11 14m-13-13c-1 5-4 9-7 11m68-1c6-3 13-4 20-3"/>
    `,
    flag: `
      <path class="fest-haze" d="M29 102c20-10 36-12 56-10l26-3c25-1 49 6 70 1 22-6 40-12 61-13v26H29Z"/>
      <path class="fest-deep" d="M88 21c17-10 35-9 51-3 19 7 30 6 48-4l-11 40c-14 11-29 12-46 6-17-6-29-6-47 3Z"/>
      <path class="fest-petal" d="M88 21c15-8 27-9 39-7l-3 23c-16-4-26 0-39 5Z"/>
      <circle class="fest-accent" cx="106" cy="27" r="4.5"/>
      <path class="fest-fine" d="m106 18 0 2m0 14v2m-9-9h2m14 0h2m-16-6 2 2m10 8 2 2m-1-12-2 2m-9 8-2 2"/>
      <path class="fest-etch" d="M86 57c16-8 29-7 46-1 17 5 29 4 41-3m-39-31c6 2 12 5 18 5m7 14c7 0 15-3 20-7"/>
      <path class="fest-accent" d="m87 15 4 1-13 80-5 1Z"/>
      <circle class="fest-petal" cx="90" cy="13" r="4"/>
      <path class="fest-fine" d="M92 19c4 13 2 28-4 41m0-2-4 20m99-44c10-1 16-4 21-8m-23 18c12-2 20-6 25-10M38 88c10-5 18-6 26-5m83 13c16 0 34-4 51-11"/>
    `,
    star: `
      <path class="fest-haze" d="M45 91c20-4 42-5 65-3l41-5c20-1 39 1 57 4-38 8-69 9-101 8-26 1-47-1-62-4Z"/>
      <path class="fest-deep" d="m108 52-15 38 13-6 8 10 13-37Zm20 7 15 33 6-11 14 3-16-36Z"/>
      <path class="fest-etch" d="m113 58-11 25m28-23 12 24m-4-26 10 18"/>
      <circle class="fest-petal" cx="128" cy="39" r="29"/>
      <circle class="fest-fine" cx="128" cy="39" r="25.5"/>
      <path class="fest-accent" d="m128 18 6.4 13.2 14.5 2.1-10.5 10.2 2.5 14.5-12.9-6.9-13 6.9 2.5-14.5-10.4-10.2 14.4-2.1Z"/>
      <path class="fest-fine" d="m128 26 0 14 11-5m-11 5-8 9m8-9 8 10M79 79c-8-8-12-17-12-30m103 31c9-7 15-15 19-27"/>
      <path class="fest-petal" d="M72 67c-10-1-15-6-18-12 8 0 14 4 18 12Zm-4-13c-5-4-7-10-6-17 6 4 8 10 6 17Zm111 17c8 0 15-5 18-11-8 0-14 4-18 11Zm8-14c-1-7 2-13 9-18 0 8-3 14-9 18Z"/>
    `
  };
})();

function festivalArt(holiday, mode) {
  const key = holidayIconKey(holiday);
  const art = el('span', 'fest-art fest-art-' + mode);
  art.setAttribute('aria-hidden', 'true');
  const drawing = usesFestivalDrawing(holiday) && FESTIVAL_DRAWINGS[key];
  const glyph = drawing || `<g transform="translate(88 9) scale(3.6)" class="fest-symbol" stroke-width=".6">${ICON[key]}</g>`;
  art.innerHTML = `<svg viewBox="0 0 240 103" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" focusable="false">${glyph}</svg>`;
  return art;
}

function usesFestivalDrawing(h) {
  if (!FESTIVAL_DRAWINGS[holidayIconKey(h)]) return false;
  if (h.id) return /^\d{4}-\d{2}-\d{2}$/.test(h.id);
  // v46 的公開快取沒有編號；用原有內建日期辨認樣張插畫，其餘照管理頁所選圖示。
  return h.illustrated ?? (LEGACY_HOLIDAY_ICONS[h.start] === holidayIconKey(h));
}

const holidayIcon = h => icon(holidayIconKey(h), 'holiday-icon');
function appendHolidayName(node, holiday) {
  if (!holiday) return;
  const mark = el('span', 'shared-holiday');
  mark.append(holidayIcon(holiday), el('span', '', holiday.name));
  node.append(el('span', '', '・'), mark);
}
const dkey = (d, s) => d + "|" + s;
const todayStr = () => new Date(now() + 8 * 3600000).toISOString().slice(0, 10); // 門市日期採台北時間。
const mdw = date => { const k = date + "|am", p = parts(k); return p.m + " 月 " + p.d + " 日 " + wk(k) };
const store = { get: k => { try { return localStorage.getItem(k) } catch (e) { return null } }, set: (k, v) => { try { localStorage.setItem(k, v) } catch (e) { } } };
let tab = "roster", selDay = "", nextOpen = false, histOpen = false;
let calendarEditor = null;
function syncInteraction() {
  const gated = !$("gate").hidden;
  positionToast();
  $("app").inert = $("navigation").inert = !!tour || gated || !!view || document.body.classList.contains("stale");
  $("sheet").inert = !!tour || gated || !view;
  $("tourLaunch").hidden = !confirmedState?.wishScope || gated || document.body.classList.contains("stale");
  if (!gated && !view && !tour && confirmedState?.wishScope) scheduleTour();
}
function gate(title, text, list) { $("gate").hidden = false; syncInteraction(); $("gt").textContent = title; $("gp").textContent = text || ""; const g = $("gl"), b = $("gb"); g.replaceChildren(); b.replaceChildren(); g.hidden = b.hidden = true;
  (list || []).forEach(x => { if (x.classList.contains("btns")) { b.hidden = false; [...x.children].forEach(c => b.append(c)) } else { g.hidden = false; g.append(x) } }) }
function retryGate(title, detail, label = '重新讀取') {
  const buttons = el('div', 'btns'), retry = el('button', 'btn', label);
  retry.onclick = () => {
    if (busy) return;
    if (liffInitFailed) {
      initializeLine();
    }
    return api('state');
  };
  buttons.append(retry);
  gate(title, detail, [buttons]);
}

/* 換班紀錄、附言、願望、成員、管理資料一律不存；換帳號時 clearMemberState 會清掉。 */
function publicCache(j) {
  const state = { me: j.me, roster: j.roster, notes: j.notes || [], events: j.events || [], reqs: [], covers: [], now: j.now };
  if (Array.isArray(j.holidays)) state.holidays = j.holidays.map(h => {
    const entry = {name:h.name, start:h.start, end:h.end, icon:holidayIconKey(h)};
    // 改過日期的內建假期或與原日期巧合的自訂假期，只留插畫選擇，不留管理編號。
    if (usesFestivalDrawing(h) !== usesFestivalDrawing(entry)) entry.illustrated = usesFestivalDrawing(h);
    return entry;
  });
  return state;
}
function readPublicCache() {
  let raw;
  try {
    localStorage.removeItem("dutyWishTokens"); // 舊版所有人共用同一份回條，無法驗證歸屬。
    raw = localStorage.getItem("dutyState");
    if (!raw) return null;
    const previous = JSON.parse(raw);
    if (!Number.isFinite(previous?.now)) throw Error('班表快取缺少時間');
    // 只留全店都看得到的班表、公告、活動，讓下次打開立刻有畫面（澤君 1129「操作很不順暢」，霸告 1130 定）。
    const clean = publicCache(previous);
    if (typeof previous.previewTag === 'string' && /^[a-z0-9]{24}$/.test(previous.previewTag))
      clean.previewTag = previous.previewTag;
    const compact = JSON.stringify(clean);
    if (raw !== compact) localStorage.setItem("dutyState", compact);
    return clean;
  } catch (e) {
    // 損毀或無法換成公開欄位時，分享連結與離線啟動也要清掉舊內容。
    try { if (raw != null) localStorage.removeItem("dutyState") } catch (_) { }
    return null;
  }
}
function publicPair(subject, create = false) {
  if (!subject) return '';
  try {
    const key = 'dutyPublicPair', stored = JSON.parse(localStorage.getItem(key) || 'null');
    if (stored?.subject === subject && typeof stored.tag === 'string' && /^[a-z0-9]{24}$/.test(stored.tag)) return stored.tag;
    if (create) {
      const tag = opId();
      localStorage.setItem(key, JSON.stringify({subject,tag}));
      return tag;
    }
  } catch (_) { /* 儲存停用時，卡片直接等伺服器。 */ }
  return '';
}
function previewLineSubject() {
  if (DEV) return new URLSearchParams(location.search).get('u') || 'U1';
  return !liffInitFailed && typeof liff !== 'undefined' && liff.isLoggedIn() && liff.getDecodedIDToken?.()?.sub;
}
function observeSharedLogout() {
  const phase = savedLogoutPhase();
  if (!phase) return false;
  logoutPhase = phase;
  clearDutyStorage(phase === 'pending');
  if (phase === 'pending') showPendingLogout(); else showSignedOut();
  return true;
}
function sameSharedReader(credentials, ignoredDevSession, reply) {
  const line = previewLineSubject();
  const saved = sess.get();
  if (observeSharedLogout()) return false;
  const subject = credentials.subject || reply?.wishScope;
  const verifiedLine = credentials.receiptScope || (!credentials.session && credentials.subject);
  const expectedPass = credentials.session || ignoredDevSession;
  const owners = [line, reply?.wishScope, credentials.session && saved?.subject];
  if ((saved?.session || undefined) === expectedPass && (!verifiedLine || line === verifiedLine) &&
      owners.every(owner => !owner || !subject || owner === subject)) return true;
  gate('確認登入中', '正在讀取目前帳號的資料。');
  location.replace(loginRedirectUri());
  return false;
}
function previewPublicShare(cached, openingSession) {
  if (!cached || !pendingShare || logoutPhase || savedLogoutPhase()) return;
  const {type, id} = pendingShare;
  if (type !== 'event' && type !== 'notice') return;
  const collection = cached[sharedDestinations[type][1]];
  const record = Array.isArray(collection) && collection.find(entry => entry?.id === id);
  const line = previewLineSubject();
  const saved = sess.get();
  if (!record || !saved?.session || saved.session !== openingSession || !cached.previewTag ||
      line !== saved.subject || publicPair(saved.subject) !== cached.previewTag || savedLogoutPhase()) return;
  // 卡片的通知摘要已過公開欄位篩選。等待最新權限時，保留原導向且不開放任何操作。
  const card = buildShareCard(type, record);
  if (!card) return;
  displayedSession = saved.session;
  gate('載入中', '正在讀取班表…', [row('', [main(card.altText,
    '上次讀取是 ' + new Date(cached.now).toLocaleString('zh-TW', {timeZone:'Asia/Taipei'}))])]);
}
function wipePrivate() { ["storeBoard", "cleaningAlerts", "sheetWarnings", "title", "sub", "tabs", "mon", "next", "days", "holidayFeature", "sentInvites", "dayh", "dayd", "memberMenu", "notes", "eventFilters", "events", "log", "logToggle", "covers", "openShiftList", "inbox", "wishList", "wishH", "myWish", "pend", "adminPend", "adminLog", "rosterImportMenu", "sb", "communityList", "communityPast", "communityToggle", "communityCreate", "communitySummary"].forEach(id => { const n = $(id); if (n) n.replaceChildren() }) }
function clearMemberState() {
  if (tour) endTour(false);
  manualTourScope = '';
  calendarEditor = null;
  dayPanel.reset();
  expandedStore.clear(); boardMonth = ''; linkedShiftKey = null;
  outboxOwner = ''; gatedDeliveryOwner = ''; drawOutboxBanner();
  S = confirmedState = null; me = ''; ym = ''; selDay = ''; highlightedHoliday = holidayCardSignature = ''; rosterRetry = batchResult = null;
  pendingQuick.clear(); quickIssues.clear();
  close(); wipePrivate();
  $('importantNotice').replaceChildren(); $('importantNotice').hidden = true;
  $("st").textContent = $("ss").textContent = "";
  toast("");
}
// 無法取得可操作的狀態時，班表仍然可讀。重新確認後由 apply() 恢復後端提供的入口。
function withholdNewActions() {
  if (!confirmedState || !['openShifts','storeOps','cleaningReminders'].some(k => k in confirmedState)) return;
  const safe = { ...confirmedState };
  if (hasStoreOps(confirmedState)) safe.storeOpsUnavailable = true;
  for (const k of ['openShifts','openShiftAssignees','openShiftMonths','storeOps','cleaningReminders','cleaningRemindedToday']) delete safe[k];
  confirmedState = safe;
  calendarEditor = null;
  projectQuick();
  if (['claimShift','removeShift','storePrompt','rosterImport'].includes(view?.t) && !view?.batch) close();
  else render();
}
function apply(j, fromCache = false) {
  if (tour) endTour(false); // 確認的新狀態（含權限異動）取代當前示範。
  if (!fromCache) verificationPending = false;
  waitingForApproval = j.need === 'wait';
  const released = !fromCache && j.me === me && Array.isArray(j.openShifts)
    ? j.openShifts.find(slot => confirmedState && isMyShift(slot?.k, confirmedState) && !j.roster?.[slot.k]) : null;
  const identityChanged = j.need || (me && (j.me !== me || j.wishScope !== confirmedState?.wishScope));
  const adminSheet = view && ['members', 'fixname', 'role', 'log', 'addEvent', 'addNote', 'boardManage', 'del'].includes(view.t);
  const lostAccess = view && S && ((S.admin && !j.admin && adminSheet) ||
    (S.wishes && !j.wishes && view.t === 'reply') ||
    (S.holidayEditor && !j.holidayEditor && ['holidays', 'holidayEdit'].includes(view.t)) ||
    (S.editor && !j.editor && ['editday', 'rosterImport', 'rosterUndo', 'rosterDelete', 'rosterRestore', 'dayReminders', 'addPoll', 'addOrder'].includes(view.t)) ||
    (['claimShift','removeShift'].includes(view.t) && (!Array.isArray(j.openShifts) || (view.t === 'removeShift' && !j.editor))) ||
    (view.t === 'orderEdit' && view.proxy && !(j.orders || []).some(x => x.id === view.id && x.manage)));
  if (calendarEditor && Array.isArray(S?.openShifts) !== Array.isArray(j.openShifts)) calendarEditor = null;
  const storeSheetClosed = view && ((view.t === 'rosterImport' && !view.batch && hasStoreOps(S) && !hasStoreOps(j)) ||
    (view.t === 'storePrompt' && (!hasStoreOps(j) || !Array.isArray(j.cleaningReminders))));
  if (calendarEditor && !j.editor) {
    calendarEditor = null;
    if ($("toast").classList.contains("actionable")) toast("");
  }
  const oldOwner = confirmedState?.wishScope;
  if (!identityChanged && j.wishScope && oldOwner === j.wishScope) {
    for (const group of ['orders','polls']) for (const x of j[group] || []) {
      const previous = confirmedState[group]?.find(old=>old.id === x.id);
      if (!x.delivery && previous?.delivery) x.delivery = previous.delivery;
      if (x.manage && !x.proxyDelivery && previous?.proxyDelivery) x.proxyDelivery = previous.proxyDelivery;
    }
  }
  const gateOwner = j.need && gatedDeliveryOwner;
  if (identityChanged) clearMemberState();
  if (gateOwner) { gatedDeliveryOwner = gateOwner; drawOutboxBanner() }
  if (!fromCache && j.wishScope) sweepOutbox(j.wishScope);
  if (identityChanged || !j.editor) rosterRetry = batchResult = null;
  if (!identityChanged && (lostAccess || storeSheetClosed)) {
    S = null; close(); wipePrivate();
    $("st").textContent = $("ss").textContent = "";
    if ($("toast").classList.contains("actionable")) toast("");
  }
  if (j.need) { try { localStorage.removeItem("dutyState"); localStorage.removeItem('dutyPublicPair') } catch (e) { } }
  if (j.need === "claim") {
    if (j.rejected) {
      const actions = el('div','btns'), retry = el('button','btn','重新申請');
      retry.onclick = () => apply({...j, rejected:false, reapplying:true});
      actions.append(retry);
      gate('申請被退回', (j.rejectionReason ? '退回原因：' + j.rejectionReason + '。' : '') + '請重新核對班表上的姓名。', [actions]);
      return;
    }
    const rows = j.names.map(n => { const r = el("button", "row"), m = el("div", "main"); m.append(el("b", null, n)); r.append(m, chev()); r.onclick = () => { const y = el("button", "btn", n.length <= 3 ? "對，我是" + n : "確認名字"), x = el("button", "btn gray", "重選"); y.onclick = () => api("claim", { name: n }); x.onclick = () => apply(j);
        const w = el("div", "btns"); w.append(x, y); gate("你是「" + n + "」？", "選了之後要改，得找澤君處理。", [w]) }; return r });
    gate("你是哪一位？", j.names.length ? (j.reapplying ? "請選自己的名字，重新送出核准申請。" : "第一次使用，請選自己的名字。選完要等核准才能看班表。") : "班表上的名字都有人選了，請找澤君處理。", rows.length ? rows : null); return;
  }
  if (j.need === "wait") { retryGate("等待核准", "你選的是「" + j.name + "」。核准後，這頁會自動更新。", "確認核准進度"); return }
  prepareOrderDisplay(j);
  confirmedState = j; me = j.me; projectQuick();
  displayedSession = sess.get()?.session || '';
  quickIssues.forEach(issue => { issue.uncertain = false });
  skew = fromCache ? 0 : j.now - Date.now(); $("gate").hidden = true; syncInteraction();
  if (!fromCache) {
    try {
      const snapshot = publicCache(j);
      const saved = sess.get();
      if (saved?.session && saved.subject && saved.subject === j.wishScope) {
        const tag = publicPair(saved.subject, true);
        if (tag) snapshot.previewTag = tag;
      }
      localStorage.setItem("dutyState", JSON.stringify(snapshot));
    } catch (e) { }
  }
  if (!ym) {
    const current = todayStr().slice(0, 7);
    const months = scheduledMonths(S.roster);
    ym = months.find(month => month >= current) || months[months.length - 1] || current;
  }
  if (!followSharedLink()) render(fromCache);
  if (released) toast('你原本的 ' + full(released.k) + ' 已開放認領');
  if (!fromCache) {
    gatedDeliveryOwner = ''; outboxOwner = j.wishScope || '';
    drawOutboxBanner();
    startOutbox();
    scheduleTour();
  }
}

/* ---------- 畫面 ---------- */
function row(cls, kids, onTap) { const r = el(onTap ? "button" : "div", "row" + (cls ? " " + cls : "")); kids.forEach(k => k && r.append(k)); if (onTap) r.onclick = onTap; return r }
function main(title, sub) { const m = el("div", "main"); m.append(el("b", null, title)); if (sub) m.append(el("span", null, sub)); return m }
function dateBox(k) { const x = el("div", "date"); x.append(el("b", null, String(parts(k).d)), el("small", null, wk(k))); return x }
function shiftRow(k, right, onTap) { const p = parts(k), who = shiftOwner(k) || "沒排人"; return row("", [dateBox(k), shiftIcon(p.s), main(who + (isMyShift(k) ? "（我）" : ""), full(k, true) + " · " + hours(k)), right], onTap) }
function swapShiftLabel(k, showYear = false) {
  const label = shareShift(k);
  if (!label) return "";
  return (showYear || k.slice(0, 4) !== todayStr().slice(0, 4) ? k.slice(0, 4) + "/" : "") + label;
}
function swapPairText(from, a, to, b) {
  const years = a.slice(0, 4) !== b.slice(0, 4);
  return from + " " + swapShiftLabel(a, years) + " ⇄ " + to + " " + swapShiftLabel(b, years);
}
function pair(r) { return main(swapPairText(r.from, r.a, r.to, r.b)) }
function inboxSwapSummary(r) {
  if (!r.b) return swapSummary(r);
  const years = r.a.slice(0, 4) !== r.b.slice(0, 4);
  return main(r.from + "想用他的 " + swapShiftLabel(r.a, years) + "，換你的 " + swapShiftLabel(r.b, years));
}
function swapSummary(r) {
  if (r.b) return pair(r);
  return main(r.from + " 想用 " + full(r.a) + " 跟" + (myParty(r, 'to') ? "你" : r.to) + "換班",
    r.state === "wait" && myParty(r, 'from') ? "等 " + r.to + " 挑班" : "");
}
function appendSwapNote(parent, r) {
  if (r.note) parent.append(el("p", "swap-note", r.note)); // view 只將附言回給換班雙方與澤君
}
function swapLogKeys(text) {
  return text.replace(/(\d{4}-\d{2}-\d{2}) (早班|晚班)/g, (_, date, shift) => date + (shift === '早班' ? '|am' : '|pm'));
}
function parseSwapRequest(actor, text) {
  const fixed = /^申請用 (\S+) 換 (.+) 的 (\S+)$/.exec(text);
  if (fixed && shareShift(fixed[1]) && shareShift(fixed[3])) return {from:actor, a:fixed[1], to:fixed[2], b:fixed[3]};
  const free = /^用 (\S+) 邀請 (.+) 挑一班交換$/.exec(text);
  if (free && shareShift(free[1])) return {from:actor, a:free[1], to:free[2], b:''};
}
function swapLogText(rows, index) {
  const [stamp, actor, action, raw] = rows[index];
  const text = swapLogKeys(raw);
  let r, verb;
  if (action === 'request') {
    r = parseSwapRequest(actor, text);
    verb = '申請換班';
  } else if (action === 'accept') {
    const match = /^(?:同意用|挑了) (\S+) 和 (.+) 的 (\S+) 換班$/.exec(text);
    if (match) r = {from:match[2], a:match[3], to:actor, b:match[1]};
    verb = '同意換班';
  } else if (action === 'decline' || action === 'withdraw') {
    const decline = action === 'decline';
    const match = /^(?:婉拒 |撤回給 )(.+) 的換班邀請（(\S+?)(?: ⇄ (\S+))?）$/.exec(text);
    if (!match) return;
    const from = decline ? match[1] : actor, to = decline ? actor : match[1], a = match[2];
    r = {from, to, a, b:match[3]};
    verb = decline ? '回覆 ' + from + ' 不方便' : '撤回換班';
    if (!r.b) {
      // v36 的回覆列只有 a。先找同一筆邀請的建立列；超出 80 筆時，僅採用可唯一確認的班次。
      const matches = q => q && q.from === from && q.to === to && q.a === a;
      const prior = rows.slice(index + 1).filter(row => row[2] === 'request' && row[1] === from)
        .map(row => parseSwapRequest(from, swapLogKeys(row[3]))).find(matches);
      const at = Date.parse(String(stamp).replace(' ', 'T') + '+08:00') + 999;
      const choices = prior ? [prior.b] : [...new Set(S.reqs.filter(q => matches(q) && q.at <= at &&
        q.state === (decline ? 'no' : 'cancel')).map(q => q.b || ''))];
      if (choices.length === 1) r.b = choices[0];
    }
  }
  if (!r || !shareShift(r.a)) return;
  const description = r.b && shareShift(r.b) ? swapPairText(r.from, r.a, r.to, r.b) :
    r.from + ' ' + swapShiftLabel(r.a) + (r.b === '' ? ' ⇄ ' + r.to + ' 自選一班' : '，邀請 ' + r.to);
  return verb + ' · ' + description;
}
function act(txt, fn, red) { const b = el("button", "act" + (red ? " red" : ""), txt); b.onclick = e => { e.stopPropagation(); fn() }; return b }
function swapEntry(label, draft) {
  const button = act(label, () => {
    if (!verificationPending && !document.body.classList.contains('stale')) open(draft());
  });
  button.disabled = verificationPending || document.body.classList.contains('stale');
  return button;
}
function ownShiftButtons(k) {
  if (!canRequestCover(k)) return [];
  const cover = act("找代班", () => open({ t: "post", k }));
  cover.classList.add("find-cover");
  return [swapEntry("換班", () => ({ t: "pick", k })), cover];
}
function recordShareButton(type, id) {
  if (!validSharedId(id)) return null;
  const key = sharedDestinations[type][1];
  const eligible = () => {
    if (!S || document.body.classList.contains("stale")) return;
    const record = (S[key] || []).find(x => x.id === id);
    if (!record) return;
    if (type === "notice") return S.me && !S.need && !verificationPending ? record : null;
    if (type === "swap") return myParty(record, 'from') && record.state === "wait" ? record : null;
    const allowed = type === "poll" || type === "order" ? record.manage : S.admin;
    return allowed ? record : null;
  };
  const record = eligible();
  if (!record) return null;
  const button = el("button", "share-action");
  waitForLine(button);
  const label = type === "swap" ? "傳給 " + record.to : "分享到群組";
  button.append(icon("share", "s"), el("span", null, label));
  button.onclick = () => {
    const current = eligible();
    if (current) return shareRecord(type, current);
    toast("目前無法分享這一筆");
  };
  if (type === "swap" && record.toNick) {
    const group = el("div", "swap-share");
    const hint = "他在 LINE 上的名字：" + record.toNick;
    button.setAttribute("aria-description", hint);
    group.append(button, el("small", null, hint));
    return group;
  }
  return button;
}
function noticeStamp(note) {
  const raw = String(note.date || '').trim();
  const parts = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):([0-5]\d)(?::\d{2})?)?$/.exec(raw);
  if (!parts) return raw;
  const date = [parts[1], parts[2].padStart(2, '0'), parts[3].padStart(2, '0')].join('-');
  // Production notice IDs start with their creation timestamp. Hand-entered IDs may have only a date.
  if (/^\d{16}$/.test(note.id)) {
    const local = new Date(Number(String(note.id).slice(0, 13)) + 8 * 3600000).toISOString();
    if (local.startsWith(date + 'T')) return local.slice(0, 16).replace('T', ' ');
  }
  return parts[4] && Number(parts[4]) < 24 ? date + ' ' + parts[4].padStart(2, '0') + ':' + parts[5] : date;
}
function readNotices() {
  const seen = new Map();
  try {
    const entries = JSON.parse(store.get('dutyNoticeRead:' + (S?.wishScope || '')) || '[]');
    for (const entry of entries) {
      if (typeof entry === 'string') seen.set(entry, 0); // 舊版只記公告編號。
      else if (Array.isArray(entry) && typeof entry[0] === 'string' && Number.isSafeInteger(entry[1]))
        seen.set(entry[0], entry[1]);
    }
  } catch (_) {}
  return seen;
}
function noticeWasRead(seen, n) {
  return seen.has(n.id) && seen.get(n.id) >= (n.rev || 0);
}
function markNoticeRead(n) {
  if (!S?.wishScope) return;
  const seen = readNotices();
  if (noticeWasRead(seen, n)) return;
  seen.set(n.id, n.rev || 0);
  store.set('dutyNoticeRead:' + S.wishScope, JSON.stringify([...seen].map(([id,rev]) => rev ? [id,rev] : id)));
}
function noticeRow(n, seen) {
  const button = el('button', 'board-row notice-open'), copy = el('span', 'board-copy');
  const stamp = noticeStamp(n);
  const title = el('span', 'board-title');
  title.append(el('b', '', n.title));
  if (n.pin) title.append(el('small', 'board-important', '重要'));
  if (!noticeWasRead(seen, n)) {
    const dot = el('span', 'board-dot');
    dot.setAttribute('role', 'img');
    dot.setAttribute('aria-label', '未讀');
    title.append(dot);
  }
  copy.append(title);
  if (n.body) copy.append(el('span', 'board-preview', n.body));
  copy.append(el('small', 'board-meta', [stamp.replace(/-/g,'/'), n.by].filter(Boolean).join(' · ')));
  button.append(copy, chev());
  button.onclick = () => open({t:'notice', id:n.id});
  return button;
}
const eventCategoryRules = [
  ['會議', ['會議','例會']],
  ['課程', ['課程','課','講座','訓練']],
  ['公司活動', ['晚會','尾牙','春酒','聚餐','旅遊','菁英會','表揚','慶']]
];
const eventCategories = [...eventCategoryRules.map(([category]) => category), '其他'];
function inferEventCategory(name) {
  return eventCategoryRules.find(([, words]) => words.some(word => name.includes(word)))?.[0] || '其他';
}
function effectiveEventCategory(event) {
  return eventCategories.includes(event.category) ? event.category : inferEventCategory(event.name);
}
function eventCategoryBadge(event) {
  const category = effectiveEventCategory(event);
  const badge = el('small', 'event-category', category);
  badge.dataset.eventCategory = category;
  return badge;
}
function eventRow(e, today) {
  const p = parts(e.date + '|am'), date = el('span', 'agenda-date'), copy = el('span', 'board-copy');
  date.append(el('small', '', p.m + ' 月'), el('b', '', String(p.d)), el('small', '', wk(e.date)));
  const time = el('span', 'agenda-time', e.time || '時間待定');
  if (e.date === today) time.append(el('small', 'agenda-now', '今天'));
  const title = el('b', 'agenda-title', e.name);
  if (S.eventCategoryProtocol === 1) {
    const heading = el('span', 'board-title');
    heading.append(title, eventCategoryBadge(e));
    copy.append(heading);
  } else copy.append(title);
  copy.append(time);
  if (e.place) copy.append(el('span', 'agenda-place', e.place));
  const b = el('button', 'board-row agenda-row' + (e.date === today ? ' agenda-today' : ''));
  b.setAttribute('data-event-id', e.id);
  b.append(date, copy, chev());
  b.onclick = () => open({t:'event', id:e.id, boardOrigin:S.eventCategoryProtocol === 1});
  return b;
}
function boardEmpty(title, description) {
  const message = el('div', 'board-empty');
  message.append(el('b', '', title), el('p', '', description));
  return message;
}
function boardActions(sb, type, record) {
  const share = recordShareButton(type, record.id);
  if (share) sb.append(share);
  if (!S.admin) return;
  const label = type === 'notice' ? '管理公告' : '管理活動';
  sb.append(row('link', [main(label), chev()], () => open({t:'boardManage', type, id:record.id, boardOrigin:view?.boardOrigin})));
}
let boardHistoryOpen = false;
let preferredEventFilter = store.get('dutyEventFilter') || '全部';
// 店務依班表目前選擇的月份顯示。只有後端明示支援時才建立入口。
const checkedStoreData = new WeakMap();
function hasStoreOps(state = S) {
  const months = state?.storeOps;
  if (!state?.me || !state.roster || state.error || state.need || state.readOnly || state.confirmed === false ||
      !months || typeof months !== 'object' || Array.isArray(months)) return false;
  if (checkedStoreData.has(months)) return checkedStoreData.get(months);
  // 月資料是一次回應的唯讀快照。先核對畫面用到的結構，畸形資料不影響班表。
  const list = (values, valid) => values === undefined || (Array.isArray(values) && values.every(valid));
  const text = value => typeof value === 'string';
  const dated = person => text(person?.date) && /^\d{4}-\d{2}-\d{2}$/.test(person.date) && text(person.name);
  const valid = Object.values(months).every(data => {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
    const n = data.notices;
    return list(data.birthdays, dated) && list(data.rotations, dated) &&
      list(data.rules, r => Number.isInteger(r?.number) && text(r.text)) &&
      list(data.cleaning, a => text(a?.id) && text(a.name) &&
        list(a.assignees, p => text(p?.name) && (p.note == null || text(p.note)))) &&
      (n === undefined || (n && typeof n === 'object' && !Array.isArray(n) && list(n.notes, text) &&
        list(n.avoidWeekdays, Number.isInteger) && list(n.hours, h => text(h?.start) && text(h.end) &&
          ['am','pm'].includes(h.shift) && Array.isArray(h.weekdays) && h.weekdays.every(Number.isInteger))));
  });
  checkedStoreData.set(months,valid);
  return valid;
}
function storeMonth(month = ym) { return hasStoreOps() ? S.storeOps[month] || {} : {} }
function hasMonthStoreData(month = ym, state = S) {
  if (!hasStoreOps(state)) return false;
  const data = state.storeOps[month] || {}, n = data.notices || {};
  return ['cleaning','rules','birthdays','rotations'].some(k => data[k]?.length) ||
    n.leaveDays != null || ['hours','notes','avoidWeekdays'].some(k => n[k]?.length);
}
function cleaningAreas(month = ym) { return storeMonth(month).cleaning || [] }
const cleaningCompoundSurnames = new Set((
  '歐陽 司馬 上官 諸葛 夏侯 皇甫 尉遲 公孫 司徒 司空 令狐 慕容 宇文 司寇 東方 南宮 西門 東門 南門 東郭 東野 ' +
  '端木 軒轅 長孫 獨孤 聞人 百里 呼延 澹臺 澹台 濮陽 淳于 仲孫 太史 太叔 公羊 公冶 公良 公西 公伯 公仲 公叔 公乘 ' +
  '宗政 鍾離 鐘離 万俟 萬俟 第五 拓跋 單于 赫連 閭丘 鮮于 巫馬 夾谷 梁丘 左丘 穀梁 谷梁 壤駟 樂正 漆雕 子車 段干 ' +
  '微生 亓官 賀蘭 完顏 耶律 納蘭 羊舌 即墨 宰父 申屠 佟佳 范姜 張簡 張廖 簡余 劉傅 陸費 巫許 ' +
  '愛新覺羅 葉赫那拉 爱新觉罗 叶赫那拉 ' +
  '欧阳 司马 诸葛 尉迟 公孙 东方 南宫 西门 东门 南门 东郭 东野 轩辕 长孙 独孤 闻人 濮阳 仲孙 钟离 单于 赫连 ' +
  '闾丘 鲜于 巫马 夹谷 壤驷 乐正 子车 贺兰 完颜 纳兰 张简 张廖 简余 刘傅 陆费 巫许'
).split(' '));
function cleaningNameParts(name) {
  const chars = Array.from(name);
  const compound = [4, 2].find(size => chars.length >= size && cleaningCompoundSurnames.has(chars.slice(0, size).join('')));
  const given = chars.slice(compound || 1);
  // 紙本只寫末兩字時，長姓名也會撞名；末兩字只用來排除，不能據此認領。
  const han = /^\p{Script=Han}/u.test(name);
  return {compound, given:han && given.length >= 2 ? given.join('') : '',
    lastTwo:han && chars.length > 3 ? chars.slice(-2).join('') : ''};
}
function cleaningDisplayNames() {
  const full = me.trim(), parts = cleaningNameParts(full);
  const members = (S.members || []).filter(m => typeof m?.name === 'string' && m.status !== '已退回');
  const title = /^.?店$|(?:店長|店東|店代|店助|經理|協理|副理|襄理|主任|秘書|助理|美編|主管|組長|課長|總監|會計|財務|行政|總務|人資|特助|業助|業務|專員|經紀人|營業員)$/u;
  const names = new Set();
  if (!full || title.test(full) || members.filter(m => m.name.trim() === full).length > 1) return names;
  names.add(full);
  if (!parts.compound && parts.given && !title.test(parts.given)) names.add(parts.given);

  // 一般成員有班表，有點餐時另有已核准成員；排班者還看得到沒排班的人。
  const visible = new Set([...Object.values(S.roster), ...(S.rosterNames || []), ...(S.names || []),
    ...(S.orderParticipants || []), ...members.map(m => m.name)]);
  for (const value of visible) {
    const other = typeof value === 'string' && value.trim();
    if (!other || other === full || title.test(other)) continue;
    const otherParts = cleaningNameParts(other);
    names.delete(other);
    names.delete(otherParts.given);
    names.delete(otherParts.lastTwo);
  }
  return names;
}
function personalAreas(month = ym) {
  const matches = new Map(), areas = cleaningAreas(month);
  if (!areas.length) return matches;
  const names = cleaningDisplayNames();
  for (const area of areas) {
    const people = (area.assignees || []).filter(p => names.has(p.name.trim()));
    if (!people.length) continue;
    const notes = new Set(people.map(p => p.note?.trim()).filter(Boolean));
    matches.set(area, [area.name, [...notes].join('、')].filter(Boolean).join(' '));
  }
  return matches;
}
function reminderList(month, areaId) {
  return (S.cleaningReminders || []).filter(r => r.month === month && r.areaId === areaId).sort((a,b)=>b.at-a.at);
}
function taipeiDate(at) { return new Date(at + 8*3600000).toISOString().slice(0,10) }
function excelHoursLabel(time) {
  const interval = time.start+'–'+time.end, deadlines = new Map();
  for (const day of time.weekdays) {
    const fixed = systemShiftHours(time.shift, day === 7);
    if (fixed === interval) continue;
    const end = fixed.slice(-5);
    if (!deadlines.has(end)) deadlines.set(end, []);
    deadlines.get(end).push(day);
  }
  if (!deadlines.size) return interval;
  const cutoffs = [...deadlines].map(([end,days]) => (days.length === time.weekdays.length ? '' : weekLabel(days)+' ')+end);
  return 'Excel 值班 '+interval+'，系統換班、代班截止 '+cutoffs.join('、');
}

function importedIntervals(k) {
  const shift = parts(k).s, weekday = dateOf(k).getDay() || 7;
  const items = (storeMonth(k.slice(0,7)).notices?.hours || []).filter(t => t.shift === shift && t.weekdays.includes(weekday));
  return [...new Set(items.map(t => t.start+'–'+t.end))];
}

function publishedShiftEnded(k) {
  const intervals = importedIntervals(k);
  if (!intervals.length) return shiftEnded(k);
  const end = intervals.map(interval => interval.slice(-5)).sort().pop();
  return now() >= Date.parse(k.slice(0,10)+'T'+end+':00+08:00');
}

function dayExcelHours(k) {
  const intervals = importedIntervals(k), fixed = fixedHours(k);
  if (!intervals.some(interval => interval !== fixed)) return '';
  return 'Excel 值班 '+intervals.join('、')+'，系統換班、代班截止 '+fixed.slice(-5);
}

function weekLabel(days = []) {
  if (days.join(',') === '1,2,3,4,5,6') return '週一至週六';
  return days.map(day => '週' + WD[day % 7]).join('、');
}
const storeTitles = {cleaning:'這個月的清潔區域', rules:'值班須知', leave:'排休須知', birthdays:'本月壽星', rotations:'責任秘書'};
let boardMonth = '', expandedStore = new Set();
function revealCleaning() {
  setTab('board', true);
  const section = $('store-cleaning');
  if (!section) return;
  section.open = true; expandedStore.add('cleaning');
  section.querySelector('summary').focus({preventScroll:true});
  section.scrollIntoView({block:'start'});
}
function appendCleaningLine(host) {
  const existing = host.querySelector('.my-cleaning');
  if (!cleaningAreas().length) { existing?.remove(); return }
  const areas = [...personalAreas().values()];
  const label = areas.length ? '我的清潔區' : '清潔分區';
  const assignment = areas.length ? areas.slice(0, 2).join('、') + (areas.length > 2 ? '等 '+areas.length+' 區' : '') : '查看本月分區';
  if (existing) {
    existing.querySelector('span').textContent = label;
    existing.querySelector('b').textContent = assignment;
    return;
  }
  const link = el('a','my-cleaning next-line');
  link.href = '#store-cleaning';
  link.append(icon('broom','s'),el('span','',label),el('b','',assignment),chev());
  link.onclick = e => { e.preventDefault(); revealCleaning() };
  host.append(link);
}
// 「依據」只用來辨認校過的版本。兩個入口顯示的原文一律取自同一個月份的店務資料。
const dutyRuleCopy = {
  1: {basis:'值班遇到臨時帶看，請交代其他同事代值再離開',
    short:'值班臨時帶看，先交代同事代班再離開'},
  2: {basis:'接電話時 *永慶農十六美家您好，敝姓 X 很高興為您服務*',
    short:'接電話說「永慶農十六美家您好，敝姓 X，很高興為您服務」'},
  4: {basis:'見客戶.廠商.友店同仁應第一時間起立問好',
    short:'遇到客戶、廠商或友店同仁，立刻起身問好'},
  5: {basis:'上值班請注意儀容整潔、制服(永慶領帶)，佩掛識別證',
    short:'值班時儀容整潔，穿制服、繫永慶領帶、戴識別證'},
  6: {basis:'多點耐心應對，遇不懂.先跟對方留電話',
    short:'耐心回應，遇到不懂的事先留下對方電話'},
  7: {basis:'電話找同事若遇外出，請問對方要留話',
    short:'來電找的同事外出，問對方要不要留話'},
  8: {basis:'來店找同事若遇外出，請對方先坐，馬上聯絡同仁，若無法聯絡上則問對方是否有何事交辦或轉達',
    short:'來店找的同事外出，先請對方坐、立刻聯絡同事，聯絡不上再問有什麼要代辦或轉達'},
  9: {basis:'值班桌電腦請勿打電動或上業務不相干網站',
    short:'值班桌電腦不玩遊戲，只上業務相關網站'},
  10: {basis:'主動.積極注意周遭人事',
    short:'主動留意周遭的人和事'},
  11: {basis:'更改休假，請於本班表劃休，遇值班請先找同事調班',
    short:'改休要在這張班表劃休，遇到值班先找同事調班'},
  12: {basis:'晚值20:00盤點外借KEY追回',
    short:'晚班 20:00 盤點並追回外借鑰匙'},
  13: {basis:'晚值每天都要倒垃圾，倒垃圾時間兩個時段-16:30、18:00，星期三跟日沒有垃圾車還是要將垃圾打包起來，明日倒掉',
    short:'晚班每天倒垃圾，時段為 16:30、18:00，週三、日無垃圾車，先打包、隔天倒'},
  14: {basis:'晚值下班時請轉接電話一線到自己手機',
    short:'晚班下班時，把一線電話轉到自己的手機'},
  15: {basis:'早上先到公司的同仁開冷氣請兩邊營業廳都開啟，才不會耗電',
    short:'早上先到的人開冷氣，兩邊營業廳都開以省電'},
  16: {basis:'晚值負責開招牌燈、室內扛棒燈，早值再關掉這些燈',
    short:'晚班開招牌燈和室內扛棒燈，早班關掉這兩種燈'},
  17: {basis:'播放音樂，只能播放「英文慢歌、爵士樂或沙發音樂」。',
    short:'音樂只播英文慢歌、爵士樂或沙發音樂'}
};

function dutyRuleSourceKey(text) {
  return text.normalize('NFKC').replace(/[\s*]+/g, '').replace(/[.,!。]+$/, '');
}

function dutyRuleShort({number, text}) {
  const entry = dutyRuleCopy[number];
  return entry && dutyRuleSourceKey(text) === dutyRuleSourceKey(entry.basis) ? entry.short : text;
}

// 點擊與鍵盤由原生 details 處理。長按只展開一次，放開時的 click 不再反轉。
function enableRuleHold(container) {
  let timer, held, start;
  function cancel() { clearTimeout(timer); start = null }
  container.onpointerdown = e => {
    cancel(); held = null;
    const summary = e.target.closest('summary');
    if (!summary || !e.isPrimary || e.button !== 0) return;
    start = {x:e.clientX, y:e.clientY};
    timer = setTimeout(() => { held = summary; summary.parentElement.open = true }, 480);
  };
  container.onpointermove = e => {
    if (start && Math.hypot(e.clientX-start.x, e.clientY-start.y) > 8) cancel();
  };
  container.onpointercancel = container.onpointerup = container.onpointerleave = cancel;
  container.oncontextmenu = e => { if (e.target.closest('summary')) e.preventDefault() };
  container.addEventListener('click', e => {
    if (e.detail && held?.contains(e.target)) e.preventDefault();
    held = null;
  });
}

function buildDutyRuleList(rules, showOriginals = false) {
  const list = el('ol','duty-rule-list');
  list.setAttribute('role','list');
  for (const rule of rules.slice().sort((a,b) => a.number - b.number)) {
    const short = dutyRuleShort(rule), item = el('li');
    item.value = rule.number;
    item.dataset.ruleNumber = rule.number;
    const line = el(short === rule.text ? 'div' : 'summary','duty-rule-line');
    line.append(el('span','duty-number',rule.number), el('span','duty-rule-text',short));
    if (short === rule.text) item.append(line);
    else {
      const details = el('details');
      details.open = showOriginals;
      const original = rule.number === 13 && short === dutyRuleCopy[13].short
        ? rule.text.replace(/[!！](\s*)$/, '。$1') : rule.text;
      details.append(line, el('p','duty-original',original));
      item.append(details);
    }
    list.append(item);
  }
  enableRuleHold(list);
  return list;
}

const dutyOpenKey = 'dutyRulesOpen';
let dutyOpen = store.get(dutyOpenKey) === '1', dutyContentKey = '';
function mountDutyDisclosure(toggle, body) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let fade;
  toggle.setAttribute('aria-controls', body.id);
  toggle.setAttribute('aria-expanded', String(dutyOpen));
  body.hidden = body.inert = !dutyOpen;
  toggle.onclick = () => {
    dutyOpen = !dutyOpen;
    store.set(dutyOpenKey, dutyOpen ? '1' : '0');
    toggle.setAttribute('aria-expanded', String(dutyOpen));
    body.inert = !dutyOpen;
    if (reduced.matches) {
      fade?.cancel();
      fade = null;
      body.hidden = !dutyOpen;
      return;
    }
    body.hidden = false;
    if (fade && fade.playState !== 'finished') {
      fade.reverse();
      return;
    }
    const opacity = dutyOpen ? [0,1] : [1,0];
    fade = body.animate({opacity}, {duration:160, easing:'ease-in-out'});
    fade.onfinish = () => {
      body.hidden = !dutyOpen;
      fade = null;
    };
  };
}

function renderDutyRules(host) {
  const old = $('dutyRulesToggle'), oldBody = $('dutyRulesBody');
  const rules = storeMonth().rules || [];
  if (!rules.length) { old?.remove(); oldBody?.remove(); return }
  const key = JSON.stringify([ym,rules]);
  if (old && dutyContentKey === key) return;
  old?.remove(); oldBody?.remove();
  dutyContentKey = key;
  const toggle = el('button','next-line duty-toggle'), body = el('div','duty-body');
  toggle.id = 'dutyRulesToggle'; body.id = 'dutyRulesBody';
  toggle.append(el('span','','值班須知'), el('b','',rules.length+' 條'), chev());
  const list = buildDutyRuleList(rules);
  if (list.querySelector('summary')) body.append(el('p','duty-hint','點短句可看原文'));
  body.append(list);
  mountDutyDisclosure(toggle, body);
  host.append(toggle,body);
}

function renderCleaningAlerts() {
  const host = $('cleaningAlerts');
  host.replaceChildren(); host.hidden = true;
  if (!hasStoreOps() || !Array.isArray(S.cleaningReminders)) return;
  const groups = new Map();
  for (const r of S.cleaningReminders) {
    if (r.handledAt) continue;
    const area = S.storeOps[r.month]?.cleaning?.find(a => a.id === r.areaId);
    const name = r.areaName || area?.name;
    if (!name || !(r.canResolve ?? (S.editor || personalAreas(r.month).has(area)))) continue;
    const key = JSON.stringify([r.month,r.areaId]);
    if (!groups.has(key)) groups.set(key,{name,month:r.month,areaId:r.areaId,ids:[]});
    groups.get(key).ids.push(r.id);
  }
  for (const {name,month,areaId,ids} of groups.values()) {
    const handled = act('已處理', () => api('resolveCleaning', {month,areaId,ids,op:opId()}, null, null, () => toast('已記下處理時間')));
    host.append(row('cleaning-alert',[icon('broom','s'),main(name+'有人提醒要再整理', month !== ym ? monthTitle(month) : ''),handled]));
  }
  host.hidden = !host.childElementCount;
}
function drawCleaningList(body, matches) {
  const areas = cleaningAreas().slice().sort((a,b) => Number(matches.has(b)) - Number(matches.has(a)));
  if (!areas.length) body.append(el('p','store-empty','本月尚未填寫清潔分配。'));
  for (const area of areas) {
    const section = el('article',matches.has(area) ? 'cleaning-area matched' : 'cleaning-area');
    const title = el('h3','',area.name);
    if (matches.has(area)) title.append(el('small','mine-label','我負責'));
    section.append(title);
    if (area.content) section.append(el('p','area-task',area.content));
    const people = el('p','area-people');
    (area.assignees || []).forEach((person, i, list) => {
      const label = [person.name, person.note].filter(Boolean).join(' ');
      people.append(el('span','area-person',label + (i < list.length - 1 ? '、' : '')));
    });
    if (!people.childElementCount) people.textContent = '尚未分配';
    section.append(people);
    if (Array.isArray(S.cleaningReminders)) {
      const reminders = reminderList(ym, area.id);
      const last = reminders[0], line = el('div','area-followup');
      if (last) {
        const d = taipeiDate(last.at);
        line.append(el('small','',[last.by,Number(d.slice(5,7))+'/'+Number(d.slice(8)),'提醒過'].join(' ') + (last.handledAt ? '・已處理' : '')));
      }
      if (area.canRemind === false || (!S.cleaningRemindedToday && !area.assignees?.length)) {
        line.append(el('small', '', '待排班人員指定已核准的負責人'));
        section.append(line); body.append(section); continue;
      }
      const already = S.cleaningRemindedToday?.[ym]?.includes(area.id) || reminders.some(r=>(r.isMine ?? (r.by === me)) && taipeiDate(r.at) === todayStr());
      const btn = act(already ? '今天已提醒' : '提醒要再整理',()=>open({t:'storePrompt',month:ym,areaId:area.id,rev:storeMonth(ym).rev}));
      btn.disabled = already; btn.setAttribute('aria-label',area.name+'，'+btn.textContent);
      line.append(btn); section.append(line);
    }
    body.append(section);
  }
}
function drawRuleList(body, data) {
  const times = data.notices?.hours || [];
  if (times.length) {
    const group = el('div','store-hours');
    group.append(el('h3','','值班時間'));
    for (const days of new Set(times.map(t=>weekLabel(t.weekdays)))) {
      const shifts = times.filter(t=>weekLabel(t.weekdays)===days);
      group.append(main(days,shifts.map(t=>sName(t.shift)+' '+excelHoursLabel(t)).join('　')));
    }
    body.append(group);
  }
  if (data.rules?.length) body.append(buildDutyRuleList(data.rules, true));
  for (const note of data.notices?.notes || []) body.append(el('p','store-tool',note));
  if (!body.childElementCount) body.append(el('p','store-empty','本月尚未填寫值班須知。'));
}
function renderStoreBoard() {
  const host = $('storeBoard');
  host.replaceChildren(); host.hidden = !hasStoreOps();
  if (host.hidden || boardMonth !== ym) { expandedStore.clear(); boardMonth = ym }
  if (host.hidden) return;
  if (!hasMonthStoreData()) { host.hidden = true; return }
  const data = storeMonth(), own = personalAreas(), notices = data.notices || {};
  const leaveDays = notices.leaveDays != null ? '本月可排休 '+notices.leaveDays+' 天' : '尚未填寫排休天數';
  const summaries = {cleaning:cleaningAreas().length+' 個區域'+(own.size?'｜姓名相符：'+[...own.values()].join('、'):''),
    rules:[(notices.hours || []).length?'早晚班時間':'',(data.rules || []).length+' 條規定'].filter(Boolean).join('・'),
    leave:notices.leaveDays != null ? leaveDays : weekLabel(notices.avoidWeekdays), birthdays:(data.birthdays || []).length+' 位', rotations:(data.rotations || []).length+' 筆'};
  const group = el('div','group store-sections');
  host.append(el('h2','',monthTitle(ym)+'店務'),group);
  for (const [key,title] of Object.entries(storeTitles)) {
    const people = key === 'birthdays' || key === 'rotations';
    if (people && !data[key]?.length) continue;
    if (key === 'cleaning' && !data.cleaning?.length) continue;
    if (key === 'rules' && !data.rules?.length && !notices.hours?.length && !notices.notes?.length) continue;
    if (key === 'leave' && notices.leaveDays == null && !notices.avoidWeekdays?.length) continue;
    const section = el('details','store-section'), summary = el('summary','store-fold');
    section.id='store-'+key; section.open=expandedStore.has(key);
    summary.append(icon({cleaning:'broom',rules:'book',leave:'cal',birthdays:'cake',rotations:'admin'}[key],'s'),main(title,summaries[key]),chev());
    const body = el('div','store-content');
    if (key === 'cleaning') drawCleaningList(body,own);
    if (key === 'rules') drawRuleList(body,data);
    if (key === 'leave') {
      if (notices.leaveDays != null) body.append(main(leaveDays));
      if (notices.avoidWeekdays?.length) body.append(main(weekLabel(notices.avoidWeekdays)+'請不要排休。'));
    }
    if (people) {
      for (const person of [...data[key]].sort((a,b) => a.date.localeCompare(b.date)))
        body.append(main(person.name, mdw(person.date)));
    }
    section.append(summary,body);
    section.ontoggle = () => {
      if (!section.isConnected) return;
      if (section.open) expandedStore.add(key); else expandedStore.delete(key);
    };
    group.append(section);
  }
}
function peopleOnDate(key,date) { return (storeMonth(date.slice(0,7))[key] || []).filter(p=>p.date === date).map(p=>p.name) }
function dayStoreRows(out,date) {
  const secretaries = peopleOnDate('rotations',date), birthdays = peopleOnDate('birthdays',date);
  if (secretaries.length) out.push(row('store-day',[icon('admin','s'), main('責任秘書',secretaries.join('、'))]));
  for (const name of birthdays) out.push(row('store-day birthday-line',[icon('cake','s'),main(name+' 生日')]));
}
function dayEventRow(e) {
  const copy = main(e.name,[e.time,e.place].filter(Boolean).join('・'));
  const category = S.eventCategoryProtocol === 1 ? eventCategoryBadge(e) : null;
  if (hasStoreOps() && e.rosterMonth) {
    const label = [({red:'紅字',blue:'藍字'})[e.color],e.starred ? '★' : ''].filter(Boolean).join(' ');
    if (label) copy.append(el('small','source-mark '+(e.color==='red'?'source-red':''),label));
  }
  return row('link',[icon('board','s'),copy,category,chev()],()=>open({t:'event',id:e.id}));
}
// 表單保留開啟時的版次。背景更新不可用新版本覆蓋別人剛改的文字。
function drawStoreSheet(sb, v, head) {
  if (!hasStoreOps() || v.t !== 'storePrompt') { close(); return }
  if (v.t === 'storePrompt') {
    const area = cleaningAreas(v.month).find(a=>a.id===v.areaId);
    if (!area || !Array.isArray(S.cleaningReminders)) { close(); return }
    if (area.canRemind === false || (!S.cleaningRemindedToday && !area.assignees?.length)) {
      head(area.name+'尚未分配', '請排班人員先指定已核准的負責人。'); return;
    }
    head('提醒要再整理',area.name+'的負責人或排班主管打開班表時會看到這則提醒。');
    const yes = el('button','btn','確認提醒'), cancel = el('button','btn gray','取消');
    yes.onclick = async () => {
      yes.disabled = true;
      await api('remindCleaning',{month:v.month,areaId:area.id,rev:v.rev,op:v.op || (v.op = opId())},null,null,()=>{ if (view === v) close(); toast('已提醒負責人') });
      yes.disabled = false;
    };
    cancel.onclick=close;
    const actions=el('div','btns'); actions.append(cancel,yes); sb.append(actions); return;
  }
}

function draftMessage(reason) {
  let changed;
  if (/找不到|已刪除|已移除/.test(reason)) changed = '這筆資料已經找不到了。';
  else if (/店務資料已變更/.test(reason)) changed = '這個月的店務資料已變更。';
  else if (/剛被.*更新|已經更新|已變更/.test(reason)) changed = '已有同事改過這筆內容。';
  else return reason;
  return changed + '剛填的內容還在。可以先複製文字，再關閉表單查看最新資料。';
}
function renderBoard(today) {
  renderStoreBoard();
  const notes = (S.notes || []).slice().reverse().sort((a,b) => Number(!!b.pin) - Number(!!a.pin) || noticeStamp(b).localeCompare(noticeStamp(a)));
  const nb = $('notes'), seen = readNotices();
  nb.replaceChildren();
  for (const note of notes) nb.append(noticeRow(note, seen));
  if (!notes.length) nb.append(boardEmpty('目前沒有公告', '有新的店務通知時，會顯示在這裡。'));
  renderEventAgenda(today);
  $('addNoteBtn').hidden = $('addEventBtn').hidden = !S.admin;
  $('addNoteBtn').onclick = () => open({t:'addNote'});
  $('addEventBtn').onclick = () => open({t:'addEvent'});
}
function eventHistory(count) {
  const history = el('details', 'agenda-section');
  const summary = el('summary', 'agenda-heading');
  summary.append(el('span', '', '已結束'), el('span', 'agenda-count', String(count)), chev());
  history.append(summary);
  history.open = boardHistoryOpen;
  history.ontoggle = () => { if (history.isConnected) boardHistoryOpen = history.open };
  return history;
}
function renderEventAgenda(today, restoreFocus = document.activeElement?.dataset?.eventFilter) {
  const eb = $('events'), filters = $('eventFilters');
  eb.replaceChildren();
  filters.replaceChildren();
  filters.hidden = S.eventCategoryProtocol !== 1;
  const sorted = (S.events || []).slice().sort((a,b) => a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || '', 'zh-TW', {numeric:true}));
  if (!filters.hidden) {
    const byCategory = new Map(eventCategories.map(category => [category, []]));
    for (const event of sorted) byCategory.get(effectiveEventCategory(event)).push(event);
    const selected = byCategory.get(preferredEventFilter)?.length ? preferredEventFilter : '全部';
    for (const category of ['全部', ...eventCategories]) {
      const count = category === '全部' ? sorted.length : byCategory.get(category).length;
      if (!count && category !== '全部') continue;
      const button = el('button');
      button.type = 'button';
      button.dataset.eventFilter = category;
      button.setAttribute('aria-pressed', String(category === selected));
      button.setAttribute('aria-label', category + '，' + count + ' 場');
      button.append(el('span', '', category), el('small', '', String(count)));
      button.onclick = () => {
        preferredEventFilter = category;
        store.set('dutyEventFilter', category);
        renderEventAgenda(todayStr(), category);
      };
      filters.append(button);
    }
    if (restoreFocus) {
      const button = Array.from(filters.children).find(item => item.dataset.eventFilter === restoreFocus);
      (button || filters.querySelector('[aria-pressed="true"]'))?.focus({preventScroll:true});
    }
    const ended = [];
    let upcoming = 0;
    for (const [category, list] of byCategory) {
      if (selected !== '全部' && selected !== category) continue;
      const active = [], past = [];
      for (const event of list) (sharedEventEnded(event) ? past : active).push(event);
      if (active.length) {
        eb.append(categorySection(category, active, today));
        upcoming += active.length;
      }
      if (past.length) ended.push([category, past.reverse()]);
    }
    if (!upcoming) eb.append(boardEmpty(selected === '全部' ? '近期沒有活動' : selected + '近期沒有場次',
      '新排定的場次會顯示在這裡。'));
    if (ended.length) {
      const history = eventHistory(ended.reduce((sum, [, list]) => sum + list.length, 0));
      for (const [category, list] of ended) history.append(categorySection(category, list, today, true));
      eb.append(history);
    }
    return;
  }
  const weekend = moveCalendarDate(today, (7 - dateOf(today).getDay()) % 7);
  const groups = [[], [], []];
  for (const e of sorted) groups[sharedEventEnded(e) ? 2 : e.date <= weekend ? 0 : 1].push(e);
  if (!groups[0].length && !groups[1].length)
    eb.append(boardEmpty('近期沒有活動', '下次店聚或會議排定後，會列在這裡。'));
  for (const [index, label] of ['這週', '之後', '已結束'].entries()) {
    if (!groups[index].length) continue;
    const past = index === 2, section = past ? eventHistory(groups[index].length) : el('section', 'agenda-section');
    if (!past) section.append(el('h3', 'agenda-heading', label));
    for (const e of past ? groups[index].reverse() : groups[index]) section.append(eventRow(e, today));
    eb.append(section);
  }
}
function categorySection(category, events, today, history = false) {
  const group = el('section', 'agenda-section agenda-category');
  group.dataset.agendaCategory = category;
  group.append(el(history ? 'h4' : 'h3', 'agenda-heading', category));
  for (const event of events) group.append(eventRow(event, today));
  return group;
}
function field(label, node) { const f = el("label", "field"); f.append(el("span", null, label), node); return f }
function input(type, ph, max) { const i = el(type === "area" ? "textarea" : "input"); if (type !== "area") i.type = type; if (ph) i.placeholder = ph; if (max) i.maxLength = max; return i }

function holidayOn(ds, state = S) { return state?.holidays?.find(h => h.start <= ds && ds <= h.end) }
function holidayDates(h) {
  const display = ds => ds.slice(0, 4) + '/' + Number(ds.slice(5, 7)) + '/' + Number(ds.slice(8)) + '（' + WD[dateOf(ds).getDay()] + '）';
  return display(h.start) + (h.start === h.end ? '' : ' 至 ' + display(h.end));
}
function dayEditButton(ds, inCalendar = false) {
  const editing = inCalendar && !!calendarEditor;
  const button = act(editing ? "完成修改" : "修改早晚班", () => {
    if (!inCalendar) { open({ t:"editday", ds }); return }
    if (ds !== selDay || !S?.editor) return;
    calendarEditor = editing ? null : {};
    render();
    if (calendarEditor) $("editPersonAm")?.focus({preventScroll:true});
    else $("dayEdit")?.focus({preventScroll:true});
  });
  if (inCalendar) {
    button.setAttribute("aria-expanded", String(editing));
    button.setAttribute("aria-controls", "dayd");
  }
  button.classList.add("day-edit");
  return button;
}
function hasOpenShifts() {
  return !!S?.me && !S.need && !S.readOnly && S.confirmed !== false && Array.isArray(S.openShifts);
}
function availableShift(k) {
  if (!hasOpenShifts() || S.roster[k] || shiftEnded(k)) return null;
  return S.openShifts.find(slot => slot?.k === k && Number.isSafeInteger(slot.rev) && slot.rev >= 0);
}
function openShiftShare(k) {
  const button = el('button', 'share-action open-shift-share');
  button.append(icon('share','s'), el('span', '', '傳到群組'));
  button.setAttribute('aria-label', '傳到群組，' + full(k));
  waitForLine(button);
  button.onclick = () => {
    if (!availableShift(k)) { toast('這班目前沒有開放認領'); return }
    return shareRecord('day', {id:k.slice(0,10), shift:parts(k).s});
  };
  return button;
}
function revealSharedShift(shift) {
  const body = view?.t === 'day' ? $('sb') : $('dayd');
  const target = body.querySelector('[data-day-shift="' + shift + '"]');
  if (!target) return;
  requestAnimationFrame(() => {
    if (!target.isConnected) return;
    const top = target.getBoundingClientRect().top - body.getBoundingClientRect().top;
    if (body.scrollHeight > body.clientHeight) body.scrollTop += top;
    target.focus({preventScroll:true});
  });
}
function renderOpenShifts() {
  const section = $('openShiftSec'), list = $('openShiftList');
  list.replaceChildren();
  if (hasOpenShifts()) for (const slot of S.openShifts) {
    const k = slot?.k;
    if (!shareShift(k) || !availableShift(k)) continue;
    const link = el('button', 'open-shift-link');
    link.append(shiftIcon(parts(k).s), main(full(k), hours(k)), chev());
    link.onclick = () => {
      calendarEditor = null;
      ym = k.slice(0,7); selDay = k.slice(0,10);
      render(); revealDayDetail(); revealSharedShift(parts(k).s);
    };
    list.append(row('open-shift-entry', [link, openShiftShare(k)]));
  }
  section.hidden = !list.childElementCount;
}
function openShiftRow(k, slot) {
  const uncertainOwner = clash(me, k, k);
  const claim = act('我來值', () => open({t:'claimShift', k, rev:slot.rev}));
  claim.classList.add('claim-shift');
  claim.disabled = uncertainOwner;
  const actions = el('div', 'open-shift-actions');
  actions.append(claim, openShiftShare(k));
  const line = row('open-shift-row', [shiftIcon(parts(k).s),
    main('這一班開放認領', sName(parts(k).s) + ' ' + hours(k)), actions]);
  if (uncertainOwner) line.append(el('small', 'claim-reason', '班主身分待核對'));
  return line;
}
function appendDoubleShiftNotice(sb, k, giving) {
  const existing = other(k);
  if (existing === giving || (!isMyShift(existing) && view?.requiredDoubleShift !== existing)) return;
  const warning = el('p','claim-copy','你當天已排' + sName(parts(existing).s) + '（' + hours(existing) + '），接了就是早晚兩班。');
  if (view?.requiredDoubleShift === existing && view.doubleShiftMessage) warning.dataset.toastMessage = view.doubleShiftMessage;
  sb.append(warning);
  return existing;
}
function drawVacancyConfirm(sb, v, head) {
  const remove = v.t === 'removeShift', {k,rev,before} = v;
  const slot = availableShift(k), owner = roster()[k];
  const changed = remove ? owner !== before || (S.rosterRev?.[k] || 0) !== rev : !slot || slot.rev !== rev;
  if (changed || !hasOpenShifts() || (remove && !S.editor) || shiftEnded(k)) {
    const message = !remove && owner ? '這一班已經有人接走了' : '這一班已經變更，請重新開啟班表';
    head(message, owner ? full(k) + ' 由' + owner + '值班' : full(k));
    return;
  }
  const uncertainOwner = !remove && clash(me, k, k);
  const count = S.reqs.filter(r => r.state === 'wait' && (now() - r.at < LIMIT * DAY || (r.b && now() - r.at === LIMIT * DAY)) && (r.a === k || r.b === k) &&
    !shiftEnded(r.a) && (!r.b || !shiftEnded(r.b))).length +
    S.covers.filter(c => c.state === 'open' && c.k === k && now() - c.at <= LIMIT * DAY).length;
  head(remove ? '把這一班開放認領？' : '接下這一班？', full(k, true) + '・' + hours(k));
  sb.append(el('p', 'claim-copy', remove
    ? before + ' 原本的班會空下來，下次開啟班表可看到更新。進行中的換班或找代班會一併取消 ' + count + ' 筆。'
    : uncertainOwner ? '班主身分待核對，請找排班人員確認。' : '先按先得。確認後，這一班會排在你的名字下。'));
  const doubleShiftConfirmed = !remove && !uncertainOwner ? appendDoubleShiftNotice(sb,k) : undefined;
  const button = communityButton(remove ? '確認開放認領' : '確認我來值', async () => {
    if (v.sending || view !== v) return;
    v.sending = true; button.disabled = true;
    let closed, uncertain = false;
    const op = v.op || (v.op = opId());
    const ok = await api(v.t, remove ? {k,rev,before,op} : {k,rev,op,doubleShiftConfirmed}, null,
      (message, retry) => { uncertain = retry && ['等太久沒有回應','連線失敗'].includes(message) },
      (_, state) => { closed = state.closedCount });
    if (uncertain) await api('state');
    v.sending = false;
    if (view === v && ok && !remove && S.claimResult?.k === k && S.claimResult.by === me) {
      open({t:'result', id:S.claimResult.id});
      return;
    }
    if (view === v) close();
    if (ok) toast(remove ? '已開放認領，同時結束 ' + closed + ' 筆申請' : '已接下 ' + full(k));
  });
  button.disabled = !!v.sending || uncertainOwner;
  sb.append(button);
}
function shiftEditor(ds, v) {
  const fields = el('div', 'shift-editor'), R = roster();
  const doubleNote = el('p', 'foot');
  doubleNote.classList.add('shift-double-note');
  doubleNote.setAttribute('role', 'status');
  const am = dkey(ds, 'am'), pm = dkey(ds, 'pm');
  function showDouble(name) {
    doubleNote.textContent = name ? name + ' 這天早晚都值' : '';
    doubleNote.hidden = !name;
  }
  showDouble(!S.shiftConfirmations?.[am] && !S.shiftConfirmations?.[pm] &&
    shiftOwner(am) === shiftOwner(pm) && shiftOwner(am));
  for (const shift of ['am', 'pm']) {
    const k = dkey(ds, shift), current = R[k] || '';
    const revision = (S.rosterRev || {})[k] || 0;
    const confirmation = S.shiftConfirmations?.[k];
    const names = shiftCandidates(k).slice();
    if (current && !names.includes(current)) names.unshift(current);
    const select = el('select', 'community-select');
    select.id = shift === 'am' ? 'editPersonAm' : 'editPersonPm';
    let release;
    if (!current || confirmation) {
      const placeholder = el('option', '', confirmation ? '請先向當事人核對這一班由誰負責。' : '尚未排班，選擇同事');
      placeholder.value = ''; placeholder.disabled = true;
      select.append(placeholder);
    }
    if (hasOpenShifts() && current && !shiftEnded(k)) {
      release = el('option', '', '空下來，開放認領');
      release.value = '';
      select.append(release);
    }
    for (const name of names) {
      const option = el('option', '', name);
      option.value = name; select.append(option);
    }
    select.value = confirmation ? '' : current;
    select.disabled = !!v.saving;
    select.onchange = async () => {
      if (release && select.selectedOptions[0] === release) {
        select.value = current;
        if (select.isConnected && S?.editor && hasOpenShifts() && !v.saving)
          open({t:'removeShift', k, before:current, rev:revision});
        return;
      }
      const name = select.value;
      if (!select.isConnected || !S?.editor || !name || (name === current && !confirmation) || v.saving) return;
      showDouble(!S.shiftConfirmations?.[other(k)] && shiftOwner(other(k)) === name && name);
      v.saving = true;
      fields.querySelectorAll('select').forEach(control => { control.disabled = true });
      try {
        const samePerson = name === current && confirmation;
        const change = {k, name, before:current, rev:revision};
        if (samePerson) change.confirmIdentity = confirmation;
        if (await api('setShift', change)) toast(samePerson ? '已核對 ' + rosterDate(k) + ' 的班主' : sName(shift) + '已改成 ' + name);
      } finally {
        v.saving = false;
        if (calendarEditor === v || view === v) render();
      }
    };
    fields.append(field(sName(shift) + ' ' + hours(k), select));
  }
  fields.append(doubleNote);
  return fields;
}
function dayRows(ds) { const R = roster(), out = [];
  const holiday = holidayOn(ds);
  if (holiday) out.push(row('holiday-detail', [holidayIcon(holiday), main(festivalName(holiday, true), holidayDates(holiday))]));
  for (const s of ["am", "pm"]) {
    const k = dkey(ds, s);
    if (!R[k]) {
      const slot = availableShift(k);
      if (slot || (hasOpenShifts() && linkedShiftKey === k)) {
        const line = slot ? openShiftRow(k, slot) : row('shiftrow day-shift', [
          shiftIcon(s), main(sName(s) + ' ' + hours(k), shiftEnded(k) ? '已結束' : '目前未排班')
        ]);
        line.dataset.dayShift = s; line.tabIndex = -1; out.push(line);
      }
      continue;
    }
    const mine = isMyShift(k), person = el("div", "shift-person");
    const who = el("div", "who" + (mine ? " me" : ""));
    const importedHours = dayExcelHours(k);
    who.append(el("b", null, shiftOwner(k) + (mine ? "（我）" : "")), el("span", null, sName(s) + " " + (importedHours || hours(k))));
    person.append(shiftIcon(s), who);
    const actions = el("div", "shift-actions");
    if (shiftEnded(k)) actions.append(el("span", "status", importedHours ? "已過換班、代班截止時間" : "已結束"));
    else if (waiting(k)) actions.append(el("span", "status wait", pendingShiftLabel(k)));
    else if (S.swapUnconfirmedShifts?.includes(k) || (!mine && shiftOwner(k) === me)) actions.append(el('span', 'status', '班主待核對'));
    else if (mine) actions.append(...ownShiftButtons(k));
    else actions.append(swapEntry("跟他換", () => ({ t: "offer", k, to: shiftOwner(k) })));
    const line = row("shiftrow day-shift", [person, actions.children.length ? actions : null]);
    line.dataset.dayShift = s; line.tabIndex = -1; out.push(line);
  }
  if (!out.some(line => line.dataset.dayShift)) out.push(el("div", "empty", S.editor
    ? "這天尚未排班。點「修改早晚班」就能安排值班。"
    : "這天尚未排班。可查看其他日期，或找排班同事確認。"));
  dayStoreRows(out,ds);
  (S.events || []).filter(e => e.date === ds).forEach(e => out.push(dayEventRow(e)));
  if (!document.body.classList.contains('stale')) {
    out.push(row('link day-share', [icon('share', 's'), main('分享值班提醒'), chev()], () => {
      if (!S || document.body.classList.contains('stale')) return;
      open({ t: 'shareDays', base: ds, days: [ds], month: ds.slice(0, 7) });
    }));
  }
  return out }
function setTab(t, refreshContent = false) {
  if (t !== 'roster' && calendarEditor) {
    calendarEditor = null;
    refreshContent = true;
  }
  tab = t;
  try { sessionStorage.setItem("dutyTab", t) } catch (e) { }
  window.scrollTo(0, 0);
  if (refreshContent) render();
  else if (S) renderTabs();
}
function renderTabs() {
  const defs = [["roster", "班表", "cal"], ["board", "公布欄", "board"], ["community", "投票・點餐", "poll"], ["wish", "許願池", "wish"]]; if (S.admin || canImportRoster()) defs.push(["admin", "管理", "admin"]);
  if (!defs.some(d => d[0] === tab)) tab = "roster";
  const badge = { roster: S.reqs.filter(r => r.state === "wait" && myParty(r, 'to')).length, admin: (S.pending || []).length };
  const seen = readNotices();
  const unread = S.wishScope ? (S.notes || []).filter(n => n.pin && !noticeWasRead(seen, n)).reverse() : [];
  badge.board = unread.length;
  const reminder = $('importantNotice');
  reminder.replaceChildren();
  reminder.hidden = !unread.length;
  if (unread.length) reminder.append(row('link', [
    main('有 ' + unread.length + ' 則重要公告未讀'), chev()
  ], () => { setTab('board'); open({t:'notice', id:unread[0].id}) }));
  badge.community = (S.polls || []).filter(x => !x.closed && !x.voted).length + (S.orders || []).filter(x => !x.closed && !x.ordered).length;
  const t = $("tabs"); t.replaceChildren();
  defs.forEach(([id, name, ic]) => {
    const b = el("button", tab === id ? "on" : "");
    b.append(icon(ic), el("span", null, name));
    if (badge[id]) {
      const count = el("i");
      count.setAttribute("data-count", String(badge[id]));
      count.setAttribute("aria-hidden", "true");
      b.setAttribute("aria-label", name);
      b.setAttribute("aria-description", badge[id] + (id === "admin" ? " 人待核准" : id === "board" ? " 則重要公告未讀" : " 筆待處理"));
      b.append(count);
    }
    b.setAttribute("aria-current", tab === id ? "page" : "false");
    b.onclick = () => setTab(id); t.append(b); $("p-" + id).hidden = tab !== id;
  });
  if (inExternalLineBrowser() && me && !document.body.classList.contains('stale')) {
    const account = el('button', 'nav-logout');
    account.setAttribute('aria-label', me + '，登出');
    account.setAttribute('aria-haspopup', 'dialog');
    account.append(el('span', 'account-name', me), el('span', '', '登出'));
    account.onclick = () => open({t:'logout'});
    t.append(account);
  }
  ["roster", "board", "community", "wish", "admin"].forEach(id => { if (!defs.some(d => d[0] === id)) $("p-" + id).hidden = true });
  if (tab === 'roster') markRosterFrame();
}

// 桌面將選日明細與紀錄收在固定側欄；手機按實際閱讀和鍵盤順序放在月曆後方。
if (window.matchMedia) {
  const twoColumns = window.matchMedia('(min-width:960px)');
  const positionDayDetails = () => {
    const side = $('rosterSide'), detail = $('dayDetail'), history = $('logSecMine');
    if (twoColumns.matches) side.append(detail, history);
    else if (side.contains(detail)) $('rosterCalendar').after(detail, history);
  };
  positionDayDetails();
  twoColumns.addEventListener?.('change', positionDayDetails);
}

const nameSegments = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh-Hant', {granularity:'grapheme'}) : null;
function shortName(name) {
  return nameCharacters(name).slice(-2).join('');
}
function nameCharacters(name) {
  const text = name || '—';
  return nameSegments ? Array.from(nameSegments.segment(text), part => part.segment) :
    text.match(/\p{Regional_Indicator}{2}|[^\u200d](?:\p{Mark}|\p{Emoji_Modifier})*(?:\u200d[^\u200d](?:\p{Mark}|\p{Emoji_Modifier})*)*/gu);
}
function calendarNames(names) {
  const labels = new Map(), groups = new Map();
  for (const name of new Set(names.filter(Boolean))) {
    const suffix = shortName(name);
    labels.set(name, suffix);
    if (!groups.has(suffix)) groups.set(suffix, []);
    groups.get(suffix).push({name, chars:nameCharacters(name)});
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    for (const {name, chars} of group) {
      let length = 2, label = labels.get(name);
      while (length < chars.length && group.some(peer => peer.name !== name && peer.chars.slice(-length).join('') === label))
        label = chars.slice(-(++length)).join('');
      labels.set(name,label);
    }
  }
  return labels;
}
function festivalName(h, detail = false) {
  if (!usesFestivalDrawing(h)) return h.name;
  if (h.name === '行憲紀念日') return detail ? '聖誕節（行憲紀念日）' : '聖誕節';
  if (h.name === '元旦補假' && !detail) return '元旦';
  return h.name;
}
let highlightedHoliday = '', calendarAsOf = '', holidayCardSignature = '';

function holidayStatus(start, end, today) {
  const until = (Date.parse(start) - Date.parse(today)) / DAY;
  if (until > 0) return '還有 ' + until + ' 天';
  if (until === 0) return '今天開始';
  return today <= end ? '進行中 第 ' + (1 - until) + ' 天' : '已結束';
}

function showHolidayHighlight() {
  for (const card of $('holidayFeature').querySelectorAll('.fest-card')) {
    card.setAttribute('aria-pressed', String(ym + '/' + card.getAttribute('data-start') === highlightedHoliday));
  }
  for (const range of $('days').querySelectorAll('.fest-range')) {
    range.classList.toggle('is-highlighted', ym + '/' + range.getAttribute('data-start') === highlightedHoliday);
  }
}

function renderHolidayCards(holidays, today) {
  const host = $('holidayFeature');
  host.hidden = !holidays.length;
  if (!holidays.length) { holidayCardSignature = ''; host.replaceChildren(); return }
  // 輪詢或點選日格會重畫月曆，同月份的卡片保持原捲動位置與鍵盤焦點。
  const signature = JSON.stringify([ym, today, ...holidays.map(h => [h.start, h.end, h.name, holidayIconKey(h), usesFestivalDrawing(h)])]);
  if (host.children.length && holidayCardSignature === signature) return;
  const previous = host.children[0];
  const sameMonth = host.getAttribute('data-month') === ym;
  const offset = sameMonth && previous ? previous.scrollLeft : 0;
  const focusDate = sameMonth && previous?.contains(document.activeElement) && document.activeElement.getAttribute('data-start');
  const gallery = el('div', 'fest-gallery');
  gallery.setAttribute('data-count', holidays.length);
  let refocus;
  for (const h of holidays) {
    const card = el('button', 'fest-card');
    card.setAttribute('data-festival', holidayIconKey(h));
    card.setAttribute('data-start', h.start);
    card.setAttribute('aria-controls', 'days');
    const copy = el('span', 'fest-copy'), time = el('span', 'fest-time');
    const dates = el('span', 'fest-dates');
    dates.append(el('span', '', shareDate(h.start)));
    if (h.end !== h.start) dates.append(el('span', '', '–' + shareDate(h.end)));
    const duration = (Date.parse(h.end) - Date.parse(h.start)) / DAY + 1;
    dates.append(el('span', '', '・共 ' + duration + ' 天'));
    time.append(dates, el('span', 'fest-count', holidayStatus(h.start, h.end, today)));
    copy.append(el('span', 'fest-name', festivalName(h)), time);
    card.append(festivalArt(h, 'plate'), copy);
    card.onclick = () => {
      highlightedHoliday = ym + '/' + h.start;
      showHolidayHighlight();
      const date = h.start < ym + '-01' ? ym + '-01' : h.start;
      const cell = Array.from($('days').children).find(n => n.getAttribute('data-date') === date);
      if (mobileDay.matches) {
        selDay = date;
        render();
        revealDayDetail();
      } else {
        cell?.focus({preventScroll:true});
        cell?.scrollIntoView({block:'center', inline:'nearest'});
      }
    };
    if (h.start === focusDate) refocus = card;
    gallery.append(card);
  }
  holidayCardSignature = signature;
  host.setAttribute('data-month', ym);
  host.replaceChildren(gallery);
  gallery.scrollLeft = offset;
  refocus?.focus({preventScroll:true});
}

const mobileDay = window.matchMedia('(width < 600px)');
const dayPanel = (() => {
  const panel = $('dayDetail'), header = $('dayh'), body = $('dayd');
  const clip = el('div','day-clip');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const omega = 2 * Math.PI / .32; // response 0.32 秒，臨界阻尼 1.0
  let shown = '', closing = false, y = 0, speed = 0, frame = 0, last = 0;
  let gesture = null, extraRoom = 0, autoScroll = false, openingY = null, returning = false;
  let fadeFrame = 0, layers = [];
  const travel = () => panel.offsetHeight + 20;

  function paint() {
    panel.style.transform = reduced.matches ? 'none' : 'translateY(' + y + 'px)';
    panel.style.opacity = reduced.matches ? String(Math.max(0, 1 - y / travel())) : '';
  }
  function stop() { cancelAnimationFrame(frame); frame = 0 }
  function clearEchoes() {
    cancelAnimationFrame(fadeFrame);
    for (const layer of layers) layer.node.remove();
    layers = [];
    header.style.opacity = body.style.opacity = '';
  }
  function reset() {
    stop(); clearEchoes();
    shown = ''; closing = false; gesture = null; y = speed = 0;
    header.hidden = body.hidden = true;
    header.replaceChildren(); body.replaceChildren();
    panel.style.transform = panel.style.opacity = '';
    openingY = null; returning = false;
    body.inert = false;
  }
  function advance(time) {
    frame = 0;
    const target = closing ? travel() : 0, distance = y - target;
    const dt = Math.max(0, time - last) / 1000, decay = Math.exp(-omega * dt);
    last = time;
    const tail = speed + omega * distance;
    y = target + (distance + tail * dt) * decay;
    speed = (speed - omega * tail * dt) * decay;
    if (distance * (y - target) <= 0 || (Math.abs(y - target) < .2 && Math.abs(speed) < 3)) {
      y = target; speed = 0;
      if (closing) {
        // WebKit 的平順捲動可能提早幾個像素停下，面板完全收起時對齊一次。
        if (returning && tab === 'roster' && !tour) window.scrollTo({top:openingY, behavior:'instant'});
        reset();
      } else paint();
      return;
    }
    paint();
    frame = requestAnimationFrame(advance);
  }
  function spring() {
    stop(); last = performance.now();
    frame = requestAnimationFrame(advance);
  }
  function crossfade() {
    // 只有文字交叉淡入。陰影、材質與殘影共用正在移動的同一張面板。
    const copy = el('div','day-echo');
    copy.inert = true; copy.setAttribute('aria-hidden', 'true');
    copy.style.height = panel.clientHeight + 'px';
    copy.append(header.cloneNode(true), body.cloneNode(true));
    // WebKit 複製 select 時會回到預設人選，保留換日前畫面上實際選中的姓名。
    const originals = body.querySelectorAll('select');
    copy.querySelectorAll('select').forEach((select,i) => { select.selectedIndex = originals[i].selectedIndex });
    copy.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'));
    panel.append(copy);
    copy.querySelector('.day-body').scrollTop = body.scrollTop;
    const start = performance.now();
    layers.push({node:copy,start});
    cancelAnimationFrame(fadeFrame);
    function fade(time) {
      const progress = since => Math.max(0,Math.min(1,(time - since) / 150));
      for (const layer of layers) {
        const t = progress(layer.start);
        layer.node.style.opacity = String(1 - t);
        if (t === 1) layer.node.remove();
      }
      layers = layers.filter(layer => layer.node.isConnected);
      const t = progress(start);
      header.style.opacity = body.style.opacity = t === 1 ? '' : String(t);
      if (layers.length) fadeFrame = requestAnimationFrame(fade);
    }
    fade(start);
  }
  function renderDay(date, draw) {
    if (!mobileDay.matches) {
      if (shown) reset();
      draw();
      return;
    }
    if (!date) {
      if (!shown || closing) return;
      closing = true; body.inert = true; gesture = null;
      header.querySelectorAll('button').forEach(button => { button.disabled = true });
      stopAutoScroll();
      spring();
      return;
    }
    const first = !shown, changed = !first && shown !== date, oldHeight = panel.offsetHeight;
    if (changed) crossfade();
    if (first) openingY = scrollY;
    if (closing) stopAutoScroll();
    if (first || changed) body.scrollTop = 0;
    shown = date;
    body.inert = false;
    draw();
    fit();
    if (!first && !changed && !closing && panel.offsetHeight > oldHeight) revealWeek();
    if (first) { y = travel(); speed = 0; paint() }
    const heightChange = changed && !reduced.matches ? panel.offsetHeight - oldHeight : 0;
    if (heightChange) { y += heightChange; paint() }
    if (first || closing || heightChange) { closing = false; spring() }
  }

  function mount() {
    if (mobileDay.matches) {
      panel.before(clip); clip.append(panel);
    } else {
      if (clip.contains(panel)) clip.before(panel);
      clip.remove();
    }
  }
  function fit() {
    if (!mobileDay.matches || (body.contains(document.activeElement) && document.activeElement.matches('select'))) return;
    const viewport = window.visualViewport;
    if (viewport && viewport.scale !== 1) return;
    const height = viewport?.height || innerHeight;
    const style = document.documentElement.style, visibleBottom = (viewport?.offsetTop || 0) + height;
    // 分頁列的實測高度已包含 iPhone 底部安全區。
    const tabHeight = $('navigation').getBoundingClientRect().height;
    const available = height - tabHeight;
    const weekHeight = $('days').querySelector('.dc.sel')?.offsetHeight || 0;
    const panelChrome = panel.offsetHeight - body.clientHeight;
    // 極長的活動週仍保留 240px 給明細捲動；一般週整列留在面板上方。
    const reserve = Math.max(96, Math.min(weekHeight, available - panelChrome - 240));
    const limit = Math.max(0, Math.floor(Math.min(height * .72, available - reserve)));
    const dock = (visibleBottom - tabHeight) + 'px', max = limit + 'px';
    const changed = style.getPropertyValue('--day-dock-height') !== dock || style.getPropertyValue('--day-max-height') !== max;
    style.setProperty('--day-dock-height', dock);
    style.setProperty('--day-max-height', max);
    style.setProperty('--day-browser-inset', Math.max(0,innerHeight - visibleBottom) + 'px');
    return changed;
  }
  function stopAutoScroll() {
    if (autoScroll || returning) window.scrollTo({top:scrollY, behavior:'instant'});
    autoScroll = returning = false;
  }
  function restoreScroll() {
    if (openingY === null || scrollY === openingY) return;
    returning = true;
    window.scrollTo({top:openingY, behavior:reduced.matches ? 'instant' : 'smooth'});
  }
  function revealWeek(cell = $('days').querySelector('.dc.sel')) {
    if (!cell || !shown || closing || tab !== 'roster' || tour || view) return;
    stopAutoScroll();
    const row = cell.getBoundingClientRect();
    const top = $('navigation').getBoundingClientRect().top - panel.offsetHeight;
    const delta = row.bottom > top ? row.bottom - top : Math.min(0, row.top - (window.visualViewport?.offsetTop || 0));
    if (Math.abs(delta) < 1) return;
    // 最後一週也只捲到剛好露出，頁尾再留 12px。
    const missing = Math.ceil(scrollY + delta + innerHeight + 12 - document.documentElement.scrollHeight);
    if (missing > 0) setRoom(extraRoom + missing);
    autoScroll = true;
    window.scrollBy({top:delta, behavior:reduced.matches ? 'instant' : 'smooth'});
  }
  function setRoom(px) {
    extraRoom = px;
    $('p-roster').style.setProperty('--day-scroll-room', px + 'px');
  }
  window.addEventListener('scroll', () => {
    if (extraRoom && !selDay && document.documentElement.scrollHeight - innerHeight - extraRoom >= scrollY + 1) setRoom(0);
  }, {passive:true});
  window.addEventListener('scrollend', () => { autoScroll = false });
  function refit() { if (fit()) revealWeek() }
  window.addEventListener('resize', refit);
  window.visualViewport?.addEventListener('resize', refit);
  window.visualViewport?.addEventListener('scroll', refit);
  body.addEventListener('focusout', () => requestAnimationFrame(refit));
  mobileDay.addEventListener('change', () => {
    reset(); mount(); setRoom(0); fit(); if (S) render();
  });
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(refit).observe($('navigation'));
  mount(); fit();

  function start(point, time, id) {
    if (!mobileDay.matches || !shown || view || tour || $('app').inert || gesture) return;
    stop();
    gesture = {id, x:point.clientX, start:point.clientY, offset:y, moved:false, history:[[time,point.clientY]]};
  }
  function move(point, time) {
    const delta = point.clientY - gesture.start;
    if (!gesture.moved && Math.abs(delta) < 6) return;
    gesture.moved = true;
    y = Math.max(0, gesture.offset + delta);
    const lastY = gesture.history.at(-1)[1], step = point.clientY - lastY;
    if (Math.abs(step) >= 3) {
      const direction = Math.sign(step);
      if (gesture.direction && direction !== gesture.direction) gesture.history = gesture.history.slice(-1);
      gesture.direction = direction;
    }
    gesture.history.push([time,point.clientY]);
    while (gesture.history.length > 1 && time - gesture.history[0][0] > 85) gesture.history.shift();
    paint();
  }
  function release(point, time, cancelled) {
    const g = gesture; if (!g) return;
    gesture = null;
    if (!g.moved || cancelled) { speed = 0; spring(); return }
    const [then, position] = g.history.find(sample => time - sample[0] <= 85) || [time,point.clientY];
    speed = time > then ? 1000 * (point.clientY - position) / (time - then) : 0;
    const projected = y + speed * .16;
    if (speed >= -60 && projected > panel.offsetHeight / 2) {
      if (selDay) dismissDay(); else spring();
    } else {
      if (!selDay) { selDay = shown; render() }
      closing = false; spring();
    }
  }
  header.addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.target.closest('button')) return;
    start(e, e.timeStamp, e.pointerId);
    if (gesture?.id === e.pointerId && header.hasPointerCapture?.(e.pointerId) === false) {
      try { header.setPointerCapture(e.pointerId) } catch (_) { /* 合成事件沒有系統指標 */ }
    }
  });
  header.addEventListener('pointermove', e => { if (gesture?.id === e.pointerId) move(e,e.timeStamp) });
  for (const type of ['pointerup','pointercancel','lostpointercapture']) {
    header.addEventListener(type, e => { if (gesture?.id === e.pointerId) release(e,e.timeStamp,type !== 'pointerup') });
  }
  // 內容可原生捲動。從頂端往下拉才交給面板，選單和其他表單保留系統手勢。
  body.addEventListener('touchstart', e => {
    if (e.touches.length === 1 && body.scrollTop <= 0 && !e.target.closest('select,input,textarea,label'))
      start(e.touches[0],e.timeStamp,'touch');
  }, {passive:true});
  body.addEventListener('touchmove', e => {
    if (gesture?.id !== 'touch') return;
    const point = e.touches[0], dy = point.clientY - gesture.start;
    if (!gesture.moved && (dy < -5 || Math.abs(point.clientX - gesture.x) > Math.abs(dy) + 5 || e.touches.length !== 1)) {
      release(point,e.timeStamp,true); return;
    }
    if ((dy >= 6 || gesture.moved) && e.cancelable) {
      e.preventDefault(); move(point,e.timeStamp);
    }
  }, {passive:false});
  for (const type of ['touchend','touchcancel']) body.addEventListener(type, e => {
    if (gesture?.id === 'touch') release(e.changedTouches[0],e.timeStamp,type === 'touchcancel');
  });
  return {renderDay, restoreScroll, revealWeek, reset};
})();

function dismissDay() {
  const date = selDay;
  linkedShiftKey = null;
  calendarEditor = null; selDay = ''; render();
  const cell = $('days').querySelector('[data-date="' + date + '"]');
  cell?.focus({preventScroll:true});
  if (mobileDay.matches) dayPanel.restoreScroll();
  else cell?.scrollIntoView({block:innerWidth < 960 ? 'center' : 'nearest'});
}

function renderSelectedDay(today) {
  const header = $('dayh'), body = $('dayd');
  dayPanel.renderDay(selDay, () => {
    header.hidden = body.hidden = !selDay;
    // 輪詢期間保留原生選單的節點、焦點與開啟位置。儲存、切日和撤權仍立即重畫。
    if (selDay && calendarEditor && S.editor && calendarEditor.date === selDay &&
        !calendarEditor.saving && body.contains(document.activeElement) && document.activeElement.matches('select')) return;
    header.replaceChildren(); body.replaceChildren();
    if (!selDay) return;
    const close = el('button', 'x');
    close.setAttribute('aria-label', '收起這一天'); close.append(icon('x','s'));
    close.onclick = dismissDay;
    header.append(el('b', null, mdw(selDay) + (selDay === today ? '・今天' : '')));
    if (S.editor) {
      const edit = dayEditButton(selDay, true); edit.id = 'dayEdit'; header.append(edit);
    }
    header.append(close);
    if (calendarEditor && S.editor) {
      calendarEditor.date = selDay;
      body.append(shiftEditor(selDay, calendarEditor));
    } else body.append(...dayRows(selDay));
  });
}

function revealDayDetail() {
  if (mobileDay.matches) {
    const cell = $('days').querySelector('.dc.sel');
    cell?.focus({preventScroll:true});
    dayPanel.revealWeek(cell);
    return;
  }
  $("dayh").focus({preventScroll:true});
  $("dayh").scrollIntoView({ block: window.innerWidth < 960 ? "start" : "nearest" });
  if (window.innerWidth >= 960) $("dayd").querySelector(".find-cover")?.scrollIntoView({ block: "nearest" });
}
// 手機沿用選樣時確認的簡稱；其餘名稱由格寬截斷，明細與朗讀永遠使用全名。
const calendarEventAliases = new Map([
  ['年度社區服務成果發表', '成果發表'], ['部門聚餐', '聚餐'], ['聖誕晚會', '晚會']
]);
function calendarEventNote(cell, names, past) {
  cell.classList.add('evd');
  cell.classList.toggle('event-past', past);
  const paper = el('span', 'event-paper');
  paper.setAttribute('aria-hidden', 'true');
  const lines = el('span', 'event-lines');
  for (const name of names) {
    const line = el('span', 'event-copy');
    line.title = name;
    line.append(el('span', 'event-wide', name));
    const short = calendarEventAliases.get(name);
    if (short) {
      line.classList.add(name.length > 6 ? 'phone-alias' : 'narrow-alias');
      line.append(el('span', 'event-short', short));
    }
    lines.append(line);
  }
  cell.append(paper, lines);
}

function calendarDay(ds, holiday, labels, today, eventNames) {
  const ka = dkey(ds, 'am'), kp = dkey(ds, 'pm');
  const ma = isMyShift(ka), mp = isMyShift(kp), mine = ma || mp;
  const w = (ma && waiting(ka)) || (mp && waiting(kp));
  const c = el('button', 'dc' + (mine ? ' me' : '') + (ds === today ? ' today' : '') + (ds === selDay ? ' sel' : '') + (dateOf(ka).getDay() === 0 ? ' hol' : ''));
  const month = Number(ds.slice(5, 7)), day = Number(ds.slice(8));
  const number = el('span', 'n', String(day));
  if (ds.slice(0, 7) !== ym) {
    c.classList.add('out-month');
    number.replaceChildren(el('small', 'month-prefix', month + '月'), el('span', '', String(day)));
  }
  c.append(number, el('span', 't' + (w ? ' wait' : ''), mine ? (w ? pendingShiftLabel(ma && waiting(ka) ? ka : kp) : ma && mp ? '早晚' : ma ? '早班' : '晚班') : ''));
  if (holiday) {
    c.classList.add('in-holiday');
    // 補在月曆前後的鄰月日期仍然可點，節名只在日期所屬的月份標一次。
    if (ds.slice(0, 7) === ym && (ds === holiday.start || ds === holiday.end)) {
      const label = el('span', 'fest-endpoint');
      label.setAttribute('data-festival', holidayIconKey(holiday));
      label.append(el('span', 'fest-name', festivalName(holiday)));
      c.append(label);
    }
  }
  const nm = el('span', 'nms');
  for (const [shift, k] of [['am', ka], ['pm', kp]]) {
    const x = el('span', 'nm' + (isMyShift(k) ? ' mine' : ''));
    const vacant = availableShift(k);
    if (vacant) x.classList.add('open-shift-mark');
    const name = shiftOwner(k), short = labels.get(name) || (vacant ? '待認領' : '—');
    x.append(shiftIcon(shift), el('span', 'fn', name || short), el('span', 'sn' + (name && short !== shortName(name) ? ' distinguish' : ''), short));
    if (isMyShift(k) && waiting(k)) x.classList.add('wait');
    nm.append(x);
  }
  c.append(nm);
  if (eventNames?.length) calendarEventNote(c, eventNames, ds < today);
  c.setAttribute('data-date', ds);
  c.setAttribute('aria-label', month + ' 月 ' + day + ' 日，早班 ' + (shiftOwner(ka) || (availableShift(ka) ? '待認領' : '無')) + '，晚班 ' + (shiftOwner(kp) || (availableShift(kp) ? '待認領' : '無')) + (eventNames?.length ? '，活動：' + eventNames.join('、') : '') + (holiday ? '，' + festivalName(holiday, true) : ''));
  const birthdays = peopleOnDate('birthdays',ds);
  if (birthdays.length) {
    number.append(icon('cake','birthday-cake'));
    c.setAttribute('aria-label',c.getAttribute('aria-label')+'，'+birthdays.join('、')+' 生日');
  }
  if (ds === today) c.setAttribute('aria-current', 'date');
  c.setAttribute('aria-pressed', String(ds === selDay));
  c.onclick = () => {
    linkedShiftKey = null;
    highlightedHoliday = '';
    ym = ds.slice(0, 7);
    if (selDay === ds && mobileDay.matches) { dismissDay(); return }
    selDay = selDay === ds ? '' : ds;
    if (!selDay) calendarEditor = null;
    render();
    if (selDay) revealDayDetail();
    else $('days').querySelector('[data-date="' + ds + '"]')?.focus({preventScroll:true});
  };
  return c;
}

function renderHolidayCalendar(days, today, lead, nDays) {
  calendarAsOf = today;
  const first = ym + '-01', last = ym + '-' + nDays;
  const holidays = (S.holidays || []).filter(h => h.start <= last && first <= h.end).sort((a, b) => a.start.localeCompare(b.start));
  const normalLength = Math.ceil((lead + nDays) / 7) * 7;
  // 月底落在星期日時也補上跨月連假的下一週；跨很多月的自訂假期由翻月接續。
  const gridEnd = Date.parse(first) + (normalLength - lead - 1) * DAY;
  const length = normalLength + (holidays.some(h => Date.parse(h.end) > gridEnd) ? 7 : 0);
  const dates = Array.from({length}, (_, i) => moveCalendarDate(first, i - lead));
  const marks = dates.map(ds => holidays.find(h => h.start <= ds && ds <= h.end));
  const eventsByDate = new Map();
  for (const event of S.events || []) {
    if (!eventsByDate.has(event.date)) eventsByDate.set(event.date, []);
    eventsByDate.get(event.date).push(event.name);
  }
  const displayed = dates.filter((ds,i) => ds.slice(0,7) === ym || marks[i]);
  const labels = calendarNames(displayed.flatMap(ds => ['am','pm'].map(shift => shiftOwner(dkey(ds,shift)))));
  const cells = dates.map((ds, i) => {
    if (ds.slice(0, 7) === ym || marks[i]) return calendarDay(ds, marks[i], labels, today, eventsByDate.get(ds));
    const blank = el('div', 'cal-blank');
    blank.setAttribute('aria-hidden', 'true');
    return blank;
  });
  const ranges = [];
  for (let week = 0; week < length; week += 7) {
    if (!marks.slice(week, week + 7).some(Boolean)) continue;
    cells.slice(week, week + 7).forEach(c => c.classList.add('holiday-week'));
    for (let i = week; i < week + 7; i++) {
      const h = marks[i];
      if (!h) continue;
      let end = i + 1;
      while (end < week + 7 && marks[end] === h) end++;
      // 單格插畫沿用 v47 的左右留白，跨格插畫則讓端點名稱用滿當天的寬度。
      if (end === i + 1) cells[i].classList.add('single-fest-cell');
      const range = el('div', 'fest-range');
      range.setAttribute('aria-hidden', 'true');
      range.setAttribute('data-festival', holidayIconKey(h));
      range.setAttribute('data-start', h.start);
      range.setAttribute('data-from', dates[i]);
      range.setAttribute('data-to', dates[end - 1]);
      range.style.gridColumn = (i - week + 1) + ' / ' + (end - week + 1);
      range.style.gridRow = (week / 7 + 1) + ' / ' + (week / 7 + 2);
      range.append(festivalArt(h, 'print'));
      ranges.push(range);
      i = end - 1;
    }
  }
  const focusedDate = document.activeElement.closest?.('#days .dc')?.dataset.date;
  days.replaceChildren(...cells, ...ranges);
  if (focusedDate) days.querySelector('[data-date="' + focusedDate + '"]')?.focus({preventScroll:true});
  renderHolidayCards(holidays, today);
  showHolidayHighlight();
}

function renderMonthNav() {
  const nav = $("mon");
  nav.hidden = false;
  function monthButton(label, offset) {
    const b = el('button', '', offset === 0 ? '本月' : '');
    b.setAttribute('aria-label', label);
    b.title = label;
    if (offset) b.append(icon('chev', offset < 0 ? 's previous' : 's'));
    b.onclick = () => {
      ym = offset ? moveCalendarDate(ym + '-01', 0, offset).slice(0, 7) : todayStr().slice(0, 7);
      selDay = calendarEditor ? (offset ? ym + '-01' : todayStr()) : ''; highlightedHoliday = '';
      render();
      if (!offset) $('days').querySelector('[aria-current=date]')?.focus({preventScroll:true});
    };
    return b;
  }
  if (!nav.children.length) nav.append(monthButton('上個月', -1), monthButton('回到本月', 0), monthButton('下個月', 1));
  nav.children[0].disabled = ym <= '0001-01';
  nav.children[1].hidden = ym === todayStr().slice(0, 7) && !selDay && !highlightedHoliday;
  nav.children[2].disabled = ym >= '9999-12';
}

function shiftDayLink(k, className) {
  const date = k.slice(0, 10), link = el('a', className);
  link.href = '#duty-open=day.' + date;
  link.tabIndex = 0; // WebKit 關閉「Tab 選取連結」時也能逐班移動。
  link.onclick = event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    calendarEditor = null;
    highlightedHoliday = '';
    nextOpen = false;
    ym = date.slice(0, 7);
    selDay = date;
    render();
    const cell = $('days').querySelector('[data-date="' + date + '"]');
    if (mobileDay.matches) revealDayDetail();
    else {
      cell.focus({preventScroll:true});
      cell.scrollIntoView({block:'center', inline:'nearest'});
    }
  };
  return link;
}

function renderNextShift(today) {
  const firstStart = k => (importedIntervals(k).sort()[0] || fixedHours(k)).slice(0, 5);
  const [upcoming, ...rest] = myKeys().filter(k => !publishedShiftEnded(k)).sort((a, b) =>
    a.slice(0, 10).localeCompare(b.slice(0, 10)) || firstStart(a).localeCompare(firstStart(b)) || a.localeCompare(b));
  const host = $('next');
  // 更新班次不重建下方正在閱讀的須知，保留原文、焦點與捲動位置。
  host.querySelector(':scope > details')?.remove();
  function placeCard(card) {
    const previous = host.querySelector('.next');
    if (previous) previous.replaceWith(card); else host.prepend(card);
  }
  const lab = el('div', 'lab', '你的下一班');
  if (!upcoming) {
    const empty = el('div', 'next');
    empty.append(lab, el('div', 'big', '沒有排班'));
    placeCard(empty);
    nextOpen = false;
    return;
  }
  const when = k => {
    const days = (Date.parse(k.slice(0, 10)) - Date.parse(today)) / DAY;
    return days === 0 ? '今天' : days === 1 ? '明天' : days + ' 天後';
  };
  const p = parts(upcoming), card = shiftDayLink(upcoming, 'next');
  const date = (upcoming.slice(0, 4) === ym.slice(0, 4) ? '' : p.y + ' 年 ') + p.m + ' 月 ' + p.d + ' 日';
  card.setAttribute('aria-label', '查看 ' + date + '的班');
  lab.id = 'nextLabel';
  lab.append(el('span', 'when', when(upcoming)));
  const big = el('div', 'big', date), shift = el('div', 'shift');
  big.append(el('small', null, wk(upcoming)));
  shift.id = 'nextHours';
  shift.append(shiftIcon(p.s), el('b', null, sName(p.s)), el('span', null, hours(upcoming)));
  card.setAttribute('aria-describedby', 'nextLabel nextHours');
  card.append(lab, big, shift);
  placeCard(card);
  if (!rest.length) { nextOpen = false; return }

  const details = el('details'), summary = el('summary', 'more');
  const title = el('span'), list = el('div', 'rest');
  if (hasStoreOps()) { summary.classList.add('next-line'); summary.append(icon('cal','s')) }
  summary.append(title, chev());
  details.append(summary, list);
  card.after(details);
  function updateList() {
    nextOpen = details.open;
    title.textContent = nextOpen ? '收起' : '之後還有 ' + rest.length + ' 班';
    if (!nextOpen || list.childElementCount) return;
    for (const k of rest) {
      const q = parts(k), link = shiftDayLink(k, 'rrow'), pending = waiting(k);
      link.append(el('b', null, q.m + '/' + q.d), el('small', null, wk(k)), shiftIcon(q.s),
        el('span', null, sName(q.s) + ' ' + hours(k)), el('i', pending ? 'wait' : '', pending ? pendingShiftLabel(k) : when(k)));
      list.append(link);
    }
  }
  details.open = nextOpen;
  updateList();
  details.ontoggle = () => { if (details.isConnected) updateList() };
}

function render(snapshotOnly = false) {
  if (!S) return;
  renderTabs();
  renderMonthNav();
  const R = roster(), monthKeys = rosterKeys().filter(k => k.slice(0, 7) === ym), mk = monthKeys.filter(k => isMyShift(k)), today = todayStr(), mo = +ym.slice(5), y = +ym.slice(0, 4), firstDay = dateOf(ym + '-01');
  const hasRoster = !!monthKeys.length || (hasOpenShifts() && S.openShifts.some(slot => slot?.k?.startsWith(ym + '-') && availableShift(slot.k)));
  const monthEnd = new Date(firstDay); monthEnd.setMonth(monthEnd.getMonth() + 1, 0);
  const nDays = monthEnd.getDate();
  $("title").textContent = y + " 年 " + mo + " 月"; $("sub").textContent = me + "・這個月 " + mk.length + " 班" + (hasRoster ? "" : "・尚未排班");
  const warnings = $('sheetWarnings');
  warnings.replaceChildren();
  warnings.hidden = !(S.editor && S.sheetWarnings?.length);
  if (!warnings.hidden) rosterNotes(warnings, '班表有幾處需要核對', S.sheetWarnings);
  const emptyImport = $('emptyMonthImport');
  emptyImport.hidden = hasRoster || !canImportRoster();
  emptyImport.textContent = rosterRetry || batchResult ? '查看上次操作結果' : '匯入班表';
  emptyImport.onclick = () => open(rosterRetry || batchResult || { t: 'rosterImport', browsingMonth: ym });
  if (selDay && selDay.slice(0, 7) !== ym) selDay = "";                             // 沒點日期時不顯示當日明細，畫面比較乾淨

  // 等你核准
  const pending = S.admin ? S.pending || [] : [];
  for (const id of ["pend", "adminPend"]) {
    const list = $(id);
    list.replaceChildren();
    $(id + "Sec").hidden = !pending.length;
    for (const p of pending) {
      list.append(row("link", [main(p.name, "LINE 暱稱：" + (p.nick || "沒有")), chev()],
        () => open({ t: "fixname", sub: p.sub, memberCheck:memberFormTarget(p) })));
    }
  }

  // 有人想跟你換班
  const inbox = $("inbox"); inbox.replaceChildren(); const inc = S.reqs.filter(r => r.state === "wait" && myParty(r, 'to')); $("inboxSec").hidden = !inc.length;
  inc.forEach(r => {
    const card = el("div", "card"), buttons = el("div", "btns swap-reply-actions");
    card.append(inboxSwapSummary(r)); appendSwapNote(card, r);
    const available = r.b ? canAcceptFixed(r) : swapChoices(r).length > 0;
    if (!available) card.append(el("span", "meta", r.b && left(r) ? "原定班次已換人、結束或有其他申請。" : recipientReason(r)));
    const decline = communityButton("不方便", () => open({ t: "swap", id: r.id, confirmDecline: true }), "gray");
    decline.dataset.swapId = r.id;
    const reply = communityButton(r.b ? "同意換班" : "挑一班給他", () => open({ t: "swap", id: r.id }));
    if (!available) reply.dataset.unavailable = "true";
    buttons.append(reply, decline);
    card.append(el("span", "meta", "還剩 " + left(r) + " 天可以回覆"), buttons);
    inbox.append(card);
  });

  renderSentInvitations();
  renderNextShift(today);
  appendCleaningLine($('next'));
  renderDutyRules($('next'));
  renderCleaningAlerts();

  // 有人在找代班
  const cv = $("covers"); cv.replaceChildren(); const openC = S.covers.filter(c => c.state === "open" && !c.didDecline && !myParty(c, 'from') && recordOwnerMatches(c.k, c.from) && !shiftEnded(c.k)); $("coverSec").hidden = !openC.length;
  openC.forEach(c => {
    const action = canCover(me, c.k) ? act("我可以", () => open({ t: "take", c })) : el("span", "status", "班主身分待核對");
    const entry = shiftRow(c.k, action);
    if (c.note) entry.querySelector(".main").append(el("span", "cover-note-preview", c.note));
    if (c.targets?.length) entry.append(shiftReplyButton('declineCover',c));
    cv.append(entry);
  });

  renderOpenShifts();

  // 月曆
  const days = $("days");
  const lead = (firstDay.getDay() + 6) % 7;
  renderHolidayCalendar(days, today, lead, nDays);

  renderSelectedDay(today);

  // 換班紀錄
  const log = $("log"); log.replaceChildren(); const inM = k => k.slice(0, 7) === ym;
  const hist = S.reqs.filter(r => (inM(r.a) || (r.b && inM(r.b))) && (S.editor || myParty(r, 'from') || myParty(r, 'to'))).reverse();
  const chist = S.covers.filter(c => inM(c.k) && (S.editor || myParty(c, 'from') || myParty(c, 'by'))).reverse();
  const claims = (S.claimHistory || []).filter(item => inM(item.k)).reverse();
  $("logSecMine").hidden = !hist.length && !chist.length && !claims.length;
  { const n = hist.length + chist.length + claims.length, wn = hist.filter(r => r.state === "wait").length + chist.filter(c => c.state === "open").length, hb = $("logToggle");   // 可收合：預設收起，標題列顯示幾筆、幾筆還在等
    hb.replaceChildren(el("span", null, "換班紀錄"), el("small", null, n + " 筆" + (wn ? "・" + wn + " 筆等待中" : "")), chev()); hb.className = "fold" + (histOpen ? " on" : ""); hb.setAttribute("aria-expanded", histOpen ? "true" : "false");
    hb.onclick = () => { histOpen = !histOpen; render() }; log.hidden = !histOpen }
  claims.forEach(c => log.append(row('claim-history', [main('已認領空班', full(c.k,true) + '・' + c.by),
    c.id ? act('查看認領結果', () => open({t:'result',id:c.id})) : null])));
  chist.forEach(c => {
    const info = main(c.from + ' 找代班', full(c.k) + (c.by ? '，' + c.by + ' 接手' : ''));
    appendCoverDeclines(info,c);
    const entry = row('cover-history', [info]);
    if (S.orderWorkflowProtocol === 1) entry.append(act('查看徵代班', () => open({t:'cover',id:c.id})));
    entry.append(c.state === 'open' && myParty(c,'from') ? shiftReplyButton('unpost',c)
      : el('span','status ' + (c.state === 'taken' ? 'ok' : c.state === 'open' ? 'wait' : 'expired'),shiftRecordStatus(c)));
    log.append(entry);
  });
  hist.forEach(r => {
    const m = el("div", "main"); m.append(swapSummary(r)); appendSwapNote(m, r);
    const pending = r.state === "wait" && myParty(r, 'from');
    const status = el("span", "status " + r.state, shiftRecordStatus(r));
    const result = r.resultId && r.state === 'ok' ? act('查看換班結果', () => open({t:'result', id:r.resultId})) : null;
    log.append(row("swap-history", [m, pending ? recordShareButton("swap", r.id) : result, pending ? shiftReplyButton("withdraw",r) : status]));
  });

  // 快照只能看班表，其餘分頁等收到最新資料再建立。
  if (snapshotOnly) return;
  renderBoard(today);

  // 許願池
  $("wishBtn").onclick = () => open({ t: "addWish" });
  const mine0 = (S.myWishes || []).slice().reverse(), mw = $("myWish"); mw.replaceChildren(); $("myWishSec").hidden = !mine0.length;
  mine0.forEach(w => { const d = el("div", "note"); d.append(el("small", null, w.at + (w.anon ? "・不具名" : "")), el("p", null, w.text));
    if (w.reply) { const r = el("div", "reply"); r.append(el("small", null, "澤君回覆" + (w.rat ? "・" + w.rat : "")), el("p", null, w.reply)); d.append(r) } else d.append(el("small", "pending", "還沒回覆"));
    d.append(act("撤回願望", () => open({t:"withdrawWish", id:w.id}), true)); mw.append(d) });
  $("wishSec").hidden = !S.wishes; $("wishList").replaceChildren();
  if (S.wishes) { const ws = S.wishes.slice().reverse(), wl = $("wishList"); wl.replaceChildren(); $("wishH").textContent = "大家的願望（" + ws.length + "）";
    ws.forEach(w => { const d = el("div", "note"), h = el("div", "nh"); h.append(el("b", null, w.by)); if (!S.wishReadOnly) h.append(act(w.reply ? "改回覆" : "回覆", () => open({ t: "reply", w })), act("刪除", () => open({ t: "del", kind: "delWish", id: w.id, name: w.text.slice(0, 16) }), true));
      d.append(h, el("small", null, w.at), el("p", null, w.text)); if (w.reply) { const r = el("div", "reply"); r.append(el("small", null, (S.wishReadOnly ? "澤君的回覆" : "你的回覆") + (w.rat ? "・" + w.rat : "")), el("p", null, w.reply)); d.append(r) } wl.append(d) });
    if (!ws.length) wl.append(el("div", "empty", "還沒有人許願")) }

  // 管理
  renderRosterMenu();
  $('calendarSetupSec').hidden = !S.admin && !S.holidayEditor && !canEditDayReminders();
  $('holidayManage').hidden = !S.holidayEditor && !S.admin;
  $('holidayDelegate').hidden = !S.admin || S.holidayEditor;
  $('holidayManage').onclick = () => open({ t:'holidays' });
  $('dayReminderEdit').hidden = !canEditDayReminders();
  $('dayReminderEdit').onclick = () => { if (canEditDayReminders()) open({ t: 'dayReminders' }) };
  $("memberSec").hidden = $("adminLogSec").hidden = !S.admin;
  const members = $("memberMenu"); members.replaceChildren();
  const lg = $("adminLog"); lg.replaceChildren();
  if (S.admin) { const bound = (S.members || []).filter(m => m.status === "已核准" || m.status === "管理員").length;
    members.append(row("", [icon("admin"), main("成員名單", "已綁定 " + bound + "／" + memberNames().length + " 人"), chev()], () => open({ t: "members" })));
    lg.append(row("", [icon("board"), main("操作紀錄", "誰在什麼時候做了什麼"), chev()], () => open({ t: "log" }))) }
  renderCommunity();
  if (view && !FORM[view.t]) drawSheet();                                          // 正在填的表單不重畫，免得背景更新把打到一半的字清掉
  syncSwapReplyButtons();
}

function shiftCandidates(k) {
  const names = availableShift(k) && Array.isArray(S.openShiftAssignees)
    ? Array.from(new Set([...(S.names || []), ...S.openShiftAssignees])) : S.names || [];
  const deleted = S.deletionsByMonth?.[k.slice(0, 7)] || S.lastDeletion;
  if (!deleted || deleted.restored || deleted.month !== k.slice(0, 7)) return names;
  return Array.from(new Set(names.concat(deleted.names || [])));
}

function memberNames() {
  const active = (S.members || []).filter(m => m.status !== "已退回").map(m => m.name);
  return Array.from(new Set((S.names || []).concat(active)));
}

function openMemberRole(name) {
  if (!S?.admin) return;
  if (name !== me && (S.members || []).some(m => m.name === name && m.status === "管理員")) {
    $("ss").textContent = name + " 是管理員，無法變更權限。";
    return;
  }
  const staff = (S.staff || []).find(m => m.name === name);
  open({ t: "role", name, cur: staff?.role || "", fresh: !memberNames().includes(name) });
}

function drawSheet() {
  renderSheetBody();
  syncWriteFeedback();
  const t = $('toast');
  if (t.classList.contains('on') && !t.classList.contains('actionable') && panelShowsMessage(t.textContent)) toast('');
}
function renderSheetBody() {
  const sb = $("sb"), v = view, R = roster(), head = (t, s) => { $("st").textContent = t; $("ss").textContent = s || "" };
  if (v.refreshCoverForm && v.coverForm?.parentNode === sb) { v.refreshCoverForm(); return }
  if (v.refreshSwapForm && v.swapForm?.parentNode === sb) { v.refreshSwapForm(); return }
  const active = document.activeElement;
  const saved = v.scrollNode && { top: v.scrollNode.scrollTop };
  if (saved && active && sb.contains(active)) {
    saved.label = active.getAttribute('aria-label');
    saved.submit = active.classList.contains('queue-submit');
    if (active.classList.contains('onote')) saved.selection = [active.selectionStart, active.selectionEnd];
  }
  if (v.composing && v.t === 'order' && S.orders.some(order => order.id === v.id && !order.closed)) return;
  sb.replaceChildren();
  sheet.classList.toggle("order-cover-sheet", isOrderCoverSheet(v));
  sheet.classList.toggle("community-sheet", communityViews.includes(v.t));
  sheet.classList.toggle("detail-sheet", ['poll', 'order', 'orderEdit'].includes(v.t));
  sheet.classList.toggle("board-sheet", ['notice','event','addNote','addEvent'].includes(v.t));
  const rosterSheet = v.t === 'rosterImport' || v.t === 'rosterUndo';
  const monthSheet = v.t === 'rosterDelete' || v.t === 'rosterRestore';
  sheet.classList.toggle("roster-sheet", rosterSheet || monthSheet || ['dayReminders', 'holidays', 'holidayEdit', 'shareDays', 'sharedDays'].includes(v.t));
  sb.classList.toggle("dock-body", ['addPoll', 'addOrder', 'order', 'shareDays'].includes(v.t));
  if (v.t === 'storePrompt') { drawStoreSheet(sb,v,head); return }
  if (v.t === 'outboxDetail') { drawFailedDelivery(sb, v, head); return }
  if (v.t === 'logout') {
    const unsent = sweepOutbox();
    head('要登出這台裝置嗎', unsent ?
      '還有 ' + unsent + ' 筆沒送出，登出就會取消。' : '登出後，這台裝置儲存的班表會一起清除。');
    const actions = el('div', 'btns');
    actions.append(communityButton('取消', close, 'gray'), communityButton('確認登出', logoutDevice));
    sb.append(actions);
    return;
  }
  if (v.t === 'holidays' || v.t === 'holidayEdit') { drawHolidays(sb, v, head); return }
  if (['dayReminders','addNote','addEvent'].includes(v.t) && boardSaves.size) {
    const key = boardDraftKey(v), inFlight = boardSaves.get(key);
    if (inFlight && inFlight !== v) {
      v.waitingBoardKey = key;
      head({dayReminders:'儲存值班提醒',addNote:'儲存公告',addEvent:'儲存活動'}[v.t], '正在等候儲存結果。');
      const status = el('button', 'btn', '處理中…');
      status.disabled = true; sb.append(status);
      return;
    }
  }
  if (v.t === 'dayReminders') { drawDayReminders(sb, v, head); return }
  if (v.t === 'shareDays') { drawShareDates(sb, v, head); return }
  if (v.t === 'shiftReply') { drawShiftReply(sb,v,head); return }
  if (v.t === 'result') { drawShiftResult(sb, v, head); return }
  if (v.t === 'sharedDays') {
    head(sharedDaysCaption(v.days).title);
    for (const ds of v.days) {
      const group = el('section', 'group shared-day');
      const heading = el('h4', '', shareDate(ds));
      appendHolidayName(heading, holidayOn(ds));
      group.append(heading);
      for (const shift of ['am', 'pm']) {
        const k = dkey(ds, shift), person = el('div', 'main');
        person.append(el('span', 'shared-name', R[k] || '尚未排班'), el('span', '', sName(shift) + ' ' + hours(k)));
        group.append(row('shiftrow', [shiftIcon(shift), person]));
      }
      sb.append(group);
    }
    return;
  }
  if (rosterSheet) { drawRosterSheet(sb, v, head); return }
  if (monthSheet) { drawMonthSheet(sb, v, head); return }
  if (!window.__dockGuard && sb.addEventListener) { window.__dockGuard = 1; sb.addEventListener("scroll", () => { if (sb.classList.contains("dock-body") && sb.scrollTop) sb.scrollTop = 0 }) }   // 舊版瀏覽器不支援 clip 時的保險：外層不准被捲，只能捲裡面的清單
  if (communityViews.includes(v.t)) {
    drawCommunity(sb, v, head);
    if (saved && v.scrollNode) {
      if (saved.label || saved.submit) {
        const target = Array.from(sb.querySelectorAll('[aria-label],.queue-submit')).find(n =>
          saved.label ? n.getAttribute('aria-label') === saved.label : n.classList.contains('queue-submit'));
        if (target && !target.disabled) {
          target.focus({ preventScroll: true });
          if (saved.selection) target.setSelectionRange(...saved.selection);
        }
      }
      v.scrollNode.scrollTop = saved.top;
    }
    return;
  }
  if (v.t === 'removeShift' || v.t === 'claimShift') { drawVacancyConfirm(sb,v,head); return }
  if (v.t === "day") { head(mdw(v.ds), v.ds === todayStr() ? "今天" : ""); if (S.editor) sb.append(dayEditButton(v.ds)); const g = el("div", "group"); dayRows(v.ds).forEach(r => g.append(r)); sb.append(g);
  } else if (v.t === "editday") {
    if (!S.editor) { close(); return }
    head(mdw(v.ds) + "・修改早晚班", "選取姓名就會更新班表。");
    sb.append(shiftEditor(v.ds, v));
  } else if (v.t === 'pick' || v.t === 'offer' || v.t === 'confirm') {
    drawSwapForm(sb, v, head);
  } else if (v.t === "swap") {
    drawSwap(sb, v, head);
  } else if (v.t === "post") {
    drawCoverForm(sb,v,head);
  } else if (v.t === 'cover') {
    drawCoverDetail(sb,v,head);
  } else if (v.t === "take") {
    if (!recordOwnerMatches(v.c.k, v.c.from) || shiftEnded(v.c.k) || !canCover(me, v.c.k) || !S.covers.some(c => c.id === v.c.id && c.state === "open")) { head("無法接班", "請確認這筆代班的狀態及班主身分。"); return }
    head("接下這一班", "確定後 " + v.c.from + " 的這班就改成你值");
    const g = el("div", "group"); g.append(shiftRow(v.c.k)); sb.append(g);
    if (v.c.note) sb.append(el('p','cover-message',v.c.note));
    const doubleShiftConfirmed = appendDoubleShiftNotice(sb,v.c.k);
    const b = el("button", "btn", "確定接班");
    b.onclick = () => v.fromCard ? communitySubmit('take', {id:v.c.id, op:v.op ||= opId(), doubleShiftConfirmed}, '已接班', b, {t:'cover', id:v.c.id}) : send("take", {id:v.c.id, doubleShiftConfirmed}, "已接班");
    sb.append(b);
  } else if (v.t === "notice") {
    const n = (S.notes || []).find(x => x.id === v.id);
    if (!n) { head("找不到這則公告", "這則公告已移除。"); return }
    markNoticeRead(n);
    head(n.title, [noticeStamp(n).replace(/-/g, '/'), n.by].filter(Boolean).join(' · '));
    if (n.body) {
      const group = el("div", "group"), content = el("div", "note notice-body");
      content.append(el("p", null, n.body)); group.append(content); sb.append(group);
    }
    boardActions(sb, 'notice', n);
  } else if (v.t === "event") {
    const e = (S.events || []).find(x => x.id === (v.id || v.e?.id));
    if (!e) { head("找不到這個活動", "這個活動已移除。"); return }
    head(e.name, mdw(e.date));
    if (S.eventCategoryProtocol === 1) $('ss').append(' · ', eventCategoryBadge(e));
    const g = el("div", "group"); g.append(row("", [main(e.time || "未填", "時間")]), row("", [main(e.place || "未填", "地點")])); sb.append(g);
    const mapUrl = /^https:\/\//.test(e.map || "") ? e.map : (e.place ? "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(e.place.replace(/[（(]/g, " ").replace(/[）)]/g, " ")) : "");
    if (mapUrl) { const mb = el("a", "btn gray", "開啟 Google 地圖"); mb.href = mapUrl; mb.target = "_blank"; mb.rel = "noopener";
      let inLine = false; try { inLine = !DEV && liff.isInClient() } catch (x) { }
      if (inLine) { mb.removeAttribute("target"); mb.onclick = () => { mb.textContent = "正在開啟地圖" } } sb.append(mb) }
    if (e.desc) { const d = el("div", "group"), n = el("div", "note"); n.append(el("small", null, "活動內容"), el("p", null, e.desc)); d.append(n); sb.append(d) }
    boardActions(sb, 'event', e);
  } else if (v.t === "boardManage") {
    if (!S.admin) { close(); return }
    const note = v.type === 'notice', noun = note ? '公告' : '活動';
    const record = (note ? S.notes : S.events)?.find(item => item.id === v.id);
    if (!record) { head('這筆' + noun + '已移除'); return }
    const title = note ? record.title : record.name;
    head('管理' + noun, title);
    const choices = el('div', 'group');
    choices.append(row('', [main('編輯' + noun), chev()], () => open({t:note ? 'addNote' : 'addEvent', id:v.id, boardOrigin:v.boardOrigin})),
      row('', [main(note ? '刪除這則公告' : '刪除這個活動'), chev()], () => open({
        t:'del', kind:note ? 'delNote' : 'delEvent', id:record.id, name:title, boardOrigin:v.boardOrigin,
        categorizedDelete:!note && S.eventCategoryProtocol === 1,
        guardedDelete:S.boardDeleteChecked === true || S.rosterReversalPreview === true || (!note && S.eventCategoryProtocol === 1),
        rev:Number.isSafeInteger(record.rev) ? record.rev : 0, before:{...record}
      })));
    sb.append(choices);
  } else if (v.t === "addNote") {
    const n = v.id && (S.notes || []).find(note => note.id === v.id);
    if (v.id && !n) { head("找不到這則公告", "這則公告已移除。"); return }
    head(n ? "編輯公告" : "新增公告", "所有同事打開值班表都會看到");
    const ti = input("text", "標題", 40), bo = input("area", "內容，可不填", 600), pin = input("checkbox"), pl = el("label", "check");
    const key = boardDraftKey(v), saved = readBoardDraft(key);
    const original = saved?.before || n;
    ti.value = saved?.title ?? (n?.title || ''); ti.required = true; ti.setAttribute('enterkeyhint','next');
    bo.rows = 5; bo.value = saved?.body ?? (n?.body || ''); pin.checked = saved?.pin ?? !!n?.pin;
    const clear = communityButton('清除草稿', () => {
      clearBoardDraft(key);
      open({t:v.t, id:v.id, boardOrigin:v.boardOrigin});
    }, 'gray');
    clear.hidden = !saved;
    const saveDraft = () => {
      if (key) store.set(key, JSON.stringify({title:ti.value, body:bo.value, pin:pin.checked, before:original}));
      clear.hidden = !key;
    };
    ti.oninput = bo.oninput = pin.onchange = saveDraft;
    if (n && original.rev !== n.rev) $('ss').textContent = '公告已有人更新。你可以先複製草稿，再清除草稿查看最新內容。';
    pl.append(pin, el("span", null, "標為重要公告"));
    const b = el("button", "btn", n ? "儲存修改" : "發布");
    b.onclick = () => {
      if (!ti.value.trim()) { $("ss").textContent = "請填標題"; ti.focus(); return }
      saveDraft();
      v.boardDraft = {key, sent:store.get(key)};
      return saveBoardForm(v, () => send(n ? "editNote" : "addNote", {id:n?.id, before:original || undefined, ...(Number.isInteger(original?.rev) ? {rev:original.rev} : {}), title:ti.value, body:bo.value, pin:pin.checked}, n ? "公告已更新" : "公告已發布"));
    };
    sb.append(field("標題", ti), field("內容", bo), pl, b, clear);
  } else if (v.t === "addEvent") {
    if (!S.admin) { close(); return }
    const e = v.id && (S.events || []).find(event => event.id === v.id);
    if (v.id && !e) { head("找不到這個活動", "這個活動已移除。"); return }
    head(e ? "編輯活動" : "新增活動", "會顯示在活動清單與班表月曆");
    const da = input("date"), tm = input("text", "例：18:30–21:00 或 整天", 20), na = input("text", "活動名稱", 40), pl = input("text", "例：漢來海港 巨蛋店", 80), mp = input("url", "貼上連結，不填會用地點自動搜尋", 300), de = input("area", "要帶什麼、注意事項，可不填", 600); de.rows = 4;
    const today = todayStr();
    da.value = e?.date || selDay || (ym > today.slice(0, 7) ? ym + "-01" : today);
    na.value = e?.name || ''; tm.value = e?.time || ''; pl.value = e?.place || '';
    mp.value = e?.map || ''; de.value = e?.desc || ''; da.required = na.required = true;
    if (da.type !== 'date') da.placeholder = 'YYYY-MM-DD';
    mp.setAttribute('inputmode','url'); mp.setAttribute('autocapitalize','none'); mp.spellcheck = false;
    [na,tm,pl,mp].forEach(item => item.setAttribute('enterkeyhint','next'));
    const categorized = S.eventCategoryProtocol === 1;
    let categorySelect;
    sb.append(field("名稱", na));
    if (categorized) {
      categorySelect = el('select', 'community-select');
      categorySelect.id = 'eventCategorySelect';
      for (const name of eventCategories) {
        const option = el('option', '', name); option.value = name; categorySelect.append(option);
      }
      const suggested = inferEventCategory(na.value);
      categorySelect.value = e ? effectiveEventCategory(e) : suggested;
      let manuallySelected = categorySelect.value !== suggested;
      categorySelect.onchange = () => { manuallySelected = true };
      na.oninput = () => { if (!manuallySelected) categorySelect.value = inferEventCategory(na.value) };
      sb.append(field('分類', categorySelect));
    }
    const b = el("button", "btn", e ? "儲存修改" : "新增");
    b.onclick = () => {
      if (categorized !== (S.eventCategoryProtocol === 1)) {
        $('ss').textContent = '活動版本已更新，請重新開啟表單'; return;
      }
      if (!da.value || !na.value.trim()) { $("ss").textContent = "請選日期並填活動名稱"; (na.value.trim() ? da : na).focus(); return }
      if (mp.value.trim() && (!/^https:\/\//i.test(mp.value.trim()) || (mp.validity && !mp.validity.valid))) {
        $("ss").textContent = "地圖連結請使用 https:// 開頭的完整網址"; mp.focus(); return;
      }
      const action = categorized ? (e ? 'editCategorizedEvent' : 'addCategorizedEvent') : (e ? 'editEvent' : 'addEvent');
      return saveBoardForm(v, () => send(action, {id:e?.id, before:e || undefined, ...(Number.isInteger(e?.rev) ? {rev:e.rev} : {}), date:da.value, time:tm.value, name:na.value, place:pl.value, map:mp.value.trim().replace(/^https:/i, 'https:'), desc:de.value, ...(categorized ? {category:categorySelect.value, ...(!e ? {returnEventId:true} : {})} : {})}, e ? "活動已更新" : "活動已新增"));
    };
    sb.append(field("日期", da), field("時間", tm), field("地點", pl), field("Google 地圖連結", mp), field("活動內容", de), b);
  } else if (v.t === "addWish") { head("我要許願", "只有澤君和店長看得到");
    const tx = input("area", "例：每月一次下午茶、員工旅遊、店裡想要一台咖啡機", 500), an = input("checkbox"), al = el("label", "check"); tx.rows = 5; al.append(an, el("span", null, "不具名，澤君和店長都不會知道是誰（回覆一樣收得到）"));
    const b = el("button", "btn", "送出"); b.onclick = async () => {
      if (v.sending || v.checkingReceipts) return;
      if (!tx.value.trim()) { $("ss").textContent = "請先寫下你想要的福利"; return }
      if (an.checked && !(v.tk ||= newWishToken())) {
        v.checkingReceipts = true;
        const checked = await api('state');
        v.checkingReceipts = false;
        if (view !== v) return;
        if (checked) v.tk = newWishToken();
        if (!v.tk) { toast("這支手機現在存不了資料，不具名的話之後會看不到回覆。請取消不具名，或換個瀏覽器再試"); return }
      }
      return send("addWish", {text:tx.value,anon:an.checked,token:an.checked ? v.tk : ''}, "收到你的願望了");
    };
    sb.append(field("我的願望", tx), al, b);
  } else if (v.t === 'withdrawWish') {
    const wish = (S.myWishes || []).find(w => w.id === v.id);
    if (!wish) { head('這則願望已不在清單'); return }
    head('要撤回這則願望嗎', '撤回後，願望和回覆都會從許願池移除。');
    const preview = el('div','note'), actions = el('div','btns');
    preview.append(el('p','',wish.text));
    actions.append(communityButton('取消',close,'gray'),communityButton('確定撤回',() => send('withdrawWish',{id:wish.id},'願望已撤回')));
    sb.append(preview,actions);
  } else if (v.t === "reply") { head("回覆願望", "只有許願的那個人看得到你的回覆" + (v.w.by === "不具名" ? "。他不具名，你還是不會知道是誰" : "（" + v.w.by + "）"));
    const q = el("div", "group"), n = el("div", "note"); n.append(el("small", null, v.w.by + "・" + v.w.at), el("p", null, v.w.text)); q.append(n);
    const tx = input("area", "例：這個可以，下個月開始；或：預算不夠，先記下來", 500); tx.rows = 4; tx.value = v.draft ?? v.w.reply ?? "";
    tx.oninput = () => { v.draft = tx.value };
    sb.append(q);
    if (v.replyConflict) {
      const latest = v.replyConflict, notice = el('div','note');
      notice.append(el('p',null,'這則回覆剛剛被更新過，請看過最新內容再送'),
        el('small',null,'目前的回覆'),el('p',null,latest.reply || '目前沒有回覆'));
      sb.append(notice,field('你的草稿',tx),communityButton('已看過最新內容',() => {
        v.w = {...v.w,reply:latest.reply,replyRev:latest.replyRev};
        delete v.replyConflict;
        drawSheet();
      },'gray'));
      return;
    }
    const writeReply = (reply,done) => {
      if (!Number.isSafeInteger(v.w.replyRev)) { $('ss').textContent = '請重新載入許願池，再開啟回覆'; return }
      v.draft = tx.value;
      return send('replyWish',{id:v.w.id,reply,beforeReply:v.w.reply,beforeRev:v.w.replyRev},done);
    };
    const withdrawReply = () => writeReply('','回覆已撤回');
    const b = el("button", "btn", "送出回覆"); b.onclick = () => {
      if (tx.value.trim()) return writeReply(tx.value,'已回覆');
      if (v.w.reply) return withdrawReply();
      $("ss").textContent = "請先寫回覆";
    };
    sb.append(field("你的回覆", tx), b);
    if (v.w.reply) sb.append(communityButton('撤回回覆',withdrawReply,'gray'));
  } else if (v.t === "members") { const ms = S.members || [], names = memberNames(); head("成員名單", "名字綁的是哪個 LINE 帳號。綁錯或離職可以解除");
    const g = el("div", "group member-names");
    const staff = S.staff || [], ROLE = { "全權限": "全權限", "排班": "可排班", "一般": "一般同事" };
    names.forEach(n => { const m = ms.find(x => x.name === n && x.status !== "已退回"), st = staff.find(x => x.name === n), boss = m && m.status === "管理員";
      g.append(row("", [main(n + (boss ? "・管理員" : st ? "・" + ROLE[st.role] : ""), m ? "LINE 暱稱：" + (m.nick || "沒有") + (m.status === "待核准" ? "・待核准" : "") : "還沒登入"),
        boss && n !== me ? null : act("權限", () => openMemberRole(n)),
        m && !boss && n !== me ? act("解除", () => open({ t: "del", kind: "unbind", sub: m.sub, memberCheck:memberFormTarget(m), name: n + " 的綁定", word: "解除後他要重新選名字、再由你核准" }), true) : null])) });
    sb.append(g);
    const ni = input("text", "名字，例如店長、秘書的名字"), ab = el("button", "btn gray", "新增這個人"); ab.onclick = () => { const nm = ni.value.trim(); if (!nm) { $("ss").textContent = "請先填名字"; return } if (Array.from(nm).length > 20) { $("ss").textContent = "名字最多 20 個字"; return } openMemberRole(nm) };
    sb.append(field("加入不在班表上的人（店長、秘書、美編、助理）", ni), ab);
  } else if (v.t === "fixname") {
    const p = S.admin && (S.pending || []).find(x => x.sub === v.sub);
    if (!p) { head("這筆申請已處理"); return }
    const target = v.memberCheck || memberFormTarget(p);
    if (target.checkedMember && target.checkedMember.stamp !== p.bindingStamp) {
      head("申請已變更", "請重新開啟核對，並請當事人重新申請。"); return;
    }
    head("核對申請", p.name + "・LINE 暱稱：" + (p.nick || "沒有"));
    const actions = el("div", "btns");
    const approvalName = () => v.correctedName || p.name;
    const reason = input('text', '選填，只有申請人會看到', 120);
    reason.id = 'rejectReason'; reason.value = v.rejectionReason || '';
    reason.oninput = () => { v.rejectionReason = reason.value };
    const submit = async action => {
      if (v.sending) return;
      const name = approvalName();
      const controls = sb.querySelectorAll('button,select,input');
      controls.forEach(control => { control.disabled = true });
      const checked = target.checkedMember ? {checkedMember:{...target.checkedMember, name:p.name}} : target;
      try {
        if (action === 'approve') await send(action, {...checked, name}, '已核准 ' + name);
        else await send(action, {...target, rejectionReason:reason.value.trim()}, '已退回申請');
      } finally {
        if (view === v) drawSheet();
      }
    };
    const approve = communityButton(v.correctedName ? '核准為 ' + approvalName() : '核准', () => submit('approve'));
    actions.append(approve, communityButton("退回", () => submit('reject'), "gray"));
    const taken = new Set((S.members || []).filter(x => x.sub !== p.sub && x.status !== "已退回").map(x => x.name));
    const choices = (S.names || []).filter(n => n !== p.name && !taken.has(n));
    if (v.correctedName && !choices.includes(v.correctedName)) v.targetChanged = true;
    if (v.targetChanged) {
      head('綁定對象已變更', '「' + v.correctedName + '」已不能選擇，請重新開啟核對，並請當事人重新申請。');
      return;
    }
    if (choices.length) {
      sb.append(rosterSelect("核准綁定的姓名", "approveNameChange",
        [["", p.name], ...choices.map(name => [name, name])], v.correctedName || "", name => {
          if (v.sending) return;
          v.correctedName = name;
          approve.textContent = name ? '核准為 ' + name : '核准';
        }));
    }
    sb.append(field('退回原因',reason), actions);
    if (v.sending) sb.querySelectorAll('button,select,input').forEach(control => { control.disabled = true });
  } else if (v.t === "role") { head(v.name + " 的權限", v.fresh ? "選一種，他之後點連結就選得到自己的名字" : "已在成員名單。點其他權限會直接改好。");
    if (v.name === me && S.admin) {
      head(v.name + ' 的權限', '要調整自己的權限請找其他管理員。' + (S.holidayEditor ? '' : '假期如需調整，請找排班人員或澤君代辦。'));
      return;
    }
    const g = el("div", "group");
    const opt = (role, title, sub) => {
      const saved = v.cur === role, inherited = !v.fresh && !v.cur && role === "一般";
      const description = inherited ? sub + "。點選可儲存為一般同事。" : sub;
      const status = saved || inherited ? el("span", "status ok", inherited ? "目前預設" : "✓") : chev();
      g.append(row(saved || inherited ? "cur" : "", [main(title, description), status],
        saved ? null : () => send("addStaff", { name: v.name, role }, "已將 " + v.name + " 設為" + title)));
    };
    opt("全權限", "全權限", "管理成員、核准、改班及發布公告活動。願望由澤君回覆");
    opt("排班", "可排班", "可以直接改班、發起投票和點餐");
    opt("一般", "一般同事", "可以換班、接代班、許願、投票和點餐");
    sb.append(g);
    if (v.cur) { const b = el("button", "btn red", "拿掉他的權限設定"); b.onclick = () => send("delStaff", { name: v.name }, "已拿掉"); sb.append(b) }
  } else if (v.t === "log") { head("操作紀錄", "管理員和全權限成員可查看，最新的在最上面");
    const g = el("div", "group"); sb.append(g);
    if (v.failed) {
      g.append(row("", [main("操作紀錄讀取失敗"), act("重新讀取", () => { v.failed = false; drawSheet() })]));
    } else if (!v.rows) {
      g.append(el("div", "empty", "讀取中"));
      if (!v.req) { v.req = true; api("log").then(ok => {
        v.req = false; v.failed = !ok; if (ok) v.rows = (S && S.log) || [];
        if (view === v) drawSheet();
      }) }
    }
    else {
      const rows = v.rows.filter(r => r[2] !== 'payOrder');
      if (!rows.length) g.append(el("div", "empty", "還沒有紀錄"));
      rows.forEach((r, index) => {
        const message = ["setShift", "post", "take", "unpost", "request", "accept", "decline", "withdraw"].includes(r[2])
          ? r[3].replace(/(\d{4}-\d{2}-\d{2})\|(am|pm)\b/g, (_, day, shift) => day + " " + sName(shift)) : r[3];
        // 後端保存原始紀錄，畫面上的操作名稱跟按鈕一致。
        let label = message;
        if (["post", "unpost"].includes(r[2])) label = message.replace(/^(撤回)?徵/, "$1找");
        if (["request", "accept", "decline", "withdraw"].includes(r[2]))
          label = swapLogText(rows, index) || message.replace(/^婉拒 (.+) 的換班邀請（/, "回覆 $1 不方便（");
        g.append(row("", [main(r[1] + "　" + label, r[0])]));
      });
    }
  } else if (v.t === "del") { const un = v.kind === "unbind"; head(un ? "確定解除？" : "確定刪除？", "「" + v.name + "」" + (v.word || "刪掉後就看不到了"));
    const b = el("button", "btn red", un ? "解除綁定" : "刪除");
    b.onclick = () => {
      const payload = un ? (v.memberCheck || {sub:v.sub}) : {id:v.id};
      let action = v.kind;
      if (v.guardedDelete) {
        Object.assign(payload, {rev:v.rev, before:v.before});
        action = v.kind === 'delNote' ? 'confirmDelNote' : (v.categorizedDelete ? 'confirmDelCategorizedEvent' : 'confirmDelEvent');
      }
      return send(action,payload,un ? "已解除" : "已刪除");
    };
    sb.append(b);
  }
  sb.scrollTop = 0;
}

function canImportRoster() {
  // 舊後端沒有匯入或復原，部署換版期間先維持原有入口。
  return !!(S && S.editor && Array.isArray(S.rosterNames));
}

const everyWeekday = [0, 1, 2, 3, 4, 5, 6];
const reminderShifts = { all: '全部', am: '早值', pm: '晚值' };
function defaultDayReminders() {
  return [
    ['值班時請巡視洗手間衛生', 'all'],
    ['下班前請巡視電源，確認冷氣和窗戶都關好了', 'pm'],
    ['下班時請打開沐瑤座位旁的陽台門', 'pm'],
    ['記得將電話轉接關掉', 'am'],
    ['請看看碎紙機的垃圾是否要倒', 'all'],
    ['16:30、18:00 記得倒垃圾喔', 'pm', [1, 2, 4, 5, 6]],
    ['今天沒有垃圾車，垃圾請先打包，明天再倒', 'pm', [0, 3]],
    ['也記得打開燈箱喔', 'pm']
  ].map(([text, shift, days = everyWeekday]) => ({ text, shift, days: days.slice() }));
}
function dayShareRecord(ds) {
  const state = confirmedState || S;
  const dates = sharedDates(ds);
  if (!dates) return null;
  const shifts = date => ({ id: date, am: state.roster[dkey(date, 'am')], pm: state.roster[dkey(date, 'pm')], holiday: holidayOn(date, state)?.name });
  return dates.length === 1 ? { ...shifts(ds), reminders: state.reminders } :
    { id: dates.join('_'), days: dates.map(shifts), reminders: state.reminders };
}
function sharedDaysCaption(dates) {
  const start = dates[0], end = dates[dates.length - 1], crossYear = start.slice(0, 4) !== end.slice(0, 4);
  const label = ds => (crossYear ? ds.slice(0, 4) + '/' : '') + shareDate(ds);
  const consecutive = moveCalendarDate(start, dates.length - 1) === end;
  return {
    title: consecutive ? label(start) + '–' + label(end) + '值班' : label(start) + '等' + dates.length + '天值班',
    dayLabels: dates.map(ds => consecutive ? WD[dateOf(ds).getDay()] : label(ds))
  };
}
function moveCalendarDate(ds, days, months = 0) {
  const date = new Date(ds + 'T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + months);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
function drawShareDates(sb, v, head) {
  head('選要分享的日期', '點日期加選或取消，最多 7 天。點捷徑會改選那三天。');
  const scroll = el('div', 'share-scroll');
  const today = todayStr(), first = v.month + '-01', base = v.base || v.days[0] || first;
  const redraw = focus => {
    const top = scroll.scrollTop;
    drawSheet();
    Array.from(sb.querySelectorAll('button')).find(b => (b.getAttribute('aria-label') || b.textContent) === focus)?.focus({ preventScroll: true });
    sb.querySelectorAll('.share-scroll')[0].scrollTop = top;
  };
  const shortcuts = el('div', 'share-presets');
  // 以剛剛點的那天為準：那天是五六日就選那個週末，否則選接下來的週末。
  const weekday = dateOf(base).getDay();
  const friday = moveCalendarDate(base, weekday === 0 ? -2 : weekday === 6 ? -1 : 5 - weekday);
  const starts = friday === base ? [friday] : [friday, base];
  for (const start of starts) {
    if (!sharedDates(start)) continue;
    const range = [start, moveCalendarDate(start, 1), moveCalendarDate(start, 2)];
    if (!sharedDates(range.join('_'))) continue;
    const label = start === friday ? '週末 ' + shareDate(start) + '至' + shareDate(range[2])
      : '從 ' + shareDate(base).replace(/（.）$/, '') + ' 起連續三天';
    const b = el('button', '', label);
    b.onclick = () => {
      v.days = range.slice();
      v.month = start.slice(0, 7);
      redraw(label);
    };
    shortcuts.append(b);
  }
  const calendar = el('div', 'share-calendar'), bar = el('div', 'share-month');
  const monthButton = (step, label) => {
    const b = el('button');
    const target = moveCalendarDate(first, 0, step);
    b.setAttribute('aria-label', label); b.append(icon('chev', 's'));
    b.disabled = !sharedDates(target);
    b.onclick = () => { if (!b.disabled) { v.month = target.slice(0, 7); redraw(label) } };
    return b;
  };
  bar.append(monthButton(-1, '上個月'), el('strong', '', v.month.slice(0, 4) + ' 年 ' + Number(v.month.slice(5)) + ' 月'), monthButton(1, '下個月'));
  const grid = el('div', 'share-dates');
  // 跟班表月曆一樣從星期一排起（霸告 1130 真 Chrome 對照時發現兩邊不一致）
  for (const day of '一二三四五六日') grid.append(el('small', '', day));
  for (let i = 0; i < (dateOf(first).getDay() + 6) % 7; i++) grid.append(el('span'));
  for (let ds = first; ds.slice(0, 7) === v.month; ds = moveCalendarDate(ds, 1)) {
    const date = ds, selected = v.days.includes(date), b = el('button', '', Number(date.slice(8)));
    b.setAttribute('aria-label', date);
    b.setAttribute('aria-pressed', String(selected));
    if (date === today) b.setAttribute('aria-current', 'date');
    b.disabled = !selected && v.days.length >= 7;
    b.onclick = () => {
      if (!selected && v.days.length >= 7) return;
      v.days = selected ? v.days.filter(d => d !== date) : v.days.concat(date).sort();
      redraw(date);
    };
    grid.append(b);
  }
  calendar.append(bar, grid);
  const summary = el('div', 'share-selected');
  summary.setAttribute('aria-live', 'polite');
  summary.append(el('b', '', '已選 ' + v.days.length + ' 天'));
  if (v.days.length) {
    const dates = el('span');
    v.days.forEach((ds, i) => {
      const part = el('span', '', (i ? '、' : '') + shareDate(ds));
      appendHolidayName(part, holidayOn(ds));
      dates.append(part);
    });
    summary.append(dates);
  }
  const shareLabel = !v.days.length ? '請先選日期' : v.days.length === 1 ? '分享這天值班' : '分享 ' + v.days.length + ' 天值班';
  const send = communityButton(shareLabel, async () => {
    if (!v.days.length || !S || document.body.classList.contains('stale')) return;
    const selected = v.days.join('_');
    const sent = await shareRecord('day', dayShareRecord(selected));
    if (sent && view === v && v.days.join('_') === selected) close();
  });
  send.disabled = !v.days.length;
  if (!send.disabled) waitForLine(send);
  scroll.append(shortcuts, calendar, summary);
  const footer = el('div', 'share-footer');
  footer.append(send);
  sb.append(scroll, footer);
}
function drawHolidays(sb, v, head) {
  if (!S.holidayEditor && !(v.t === 'holidays' && S.admin)) { close(); return }
  if (v.t === 'holidays') {
    head('行事曆假期', S.holidayEditor ? '' : '假期如需調整，請找排班人員或澤君代辦。');
    if (S.holidayEditor) {
      const add = el('button', 'btn', '新增假期'); add.id = 'holidayAdd';
      add.onclick = () => open({ t:'holidayEdit', id:opId(), rev:0, name:'', start:todayStr(), end:todayStr() });
      sb.append(add);
    }
    let year, list;
    for (const h of S.holidays.slice().sort((a, b) => a.start.localeCompare(b.start))) {
      if (year !== h.start.slice(0, 4)) {
        year = h.start.slice(0, 4); list = el('div', 'group holiday-list');
        sb.append(el('h4', 'community-heading', year + ' 年'), list);
      }
      list.append(row('', [holidayIcon(h), main(h.name, holidayDates(h)), S.holidayEditor && chev()],
        S.holidayEditor ? () => open({ ...h, t:'holidayEdit' }) : null));
    }
    return;
  }
  head(v.rev ? '編輯假期' : '新增假期', '');
  const name = input('text', '例如 過年', 24), start = input('date'), end = input('date');
  name.id = 'holidayName'; start.id = 'holidayStart'; end.id = 'holidayEnd';
  name.value = v.name; start.value = v.start; end.value = v.end;
  const symbol = el('select', 'community-select'), symbolField = field('假期圖示', symbol);
  symbol.id = 'holidayIcon'; symbolField.classList.add('holiday-icon-field');
  for (const [key, label] of Object.entries(HOLIDAY_ICONS)) {
    const option = el('option', '', label); option.value = key; symbol.append(option);
  }
  symbol.value = v.rev ? holidayIconKey(v) : 'flag';
  const preview = el('span', 'holiday-icon-preview');
  const showIcon = () => preview.replaceChildren(holidayIcon({icon:symbol.value}));
  symbol.onchange = showIcon; showIcon(); symbolField.append(preview);
  const message = el('p', 'foot'); message.setAttribute('role','status');
  const save = el('button', 'btn', '儲存假期');
  const back = el('button', 'btn gray', '返回假期清單');
  back.onclick = () => open({t:'holidays'});
  const validate = () => {
    const clash = S.holidays.find(h => h.id !== v.id && start.value <= h.end && end.value >= h.start);
    const error = !name.value.trim() ? '請填寫假期名稱。' :
      !shareDate(start.value) || !shareDate(end.value) || end.value < start.value ? '結束日期須在開始日期當天或之後。' :
      clash ? '日期與「' + clash.name + '」重疊。' : '';
    message.textContent = error; message.hidden = !error; save.disabled = !!error;
  };
  name.oninput = validate; end.oninput = validate;
  start.oninput = () => { if (end.value < start.value) end.value = start.value; end.min = start.value; validate() };
  end.min = start.value;
  save.onclick = async () => {
    if (!S.holidayEditor || view !== v || save.disabled) return;
    for (const control of [name, start, end, symbol, back, save]) control.disabled = true;
    const data = {id:v.id, rev:v.rev, name:name.value.trim(), start:start.value, end:end.value, icon:symbol.value};
    let issue = '', uncertain = false;
    const ok = await api('saveHoliday', data, null, (why, unknown) => { issue = why; uncertain = unknown });
    if (uncertain && view === v) await api('state');
    if (view !== v) return;
    const saved = S.holidays.find(h => h.id === data.id);
    if (ok || (saved && saved.name === data.name && saved.start === data.start && saved.end === data.end && saved.icon === data.icon)) {
      open({t:'holidays'}); toast('已儲存假期'); return;
    }
    for (const control of [name, start, end, symbol, back, save]) control.disabled = false;
    message.textContent = issue || '儲存未確認，請再試一次。'; message.hidden = false;
  };
  sb.append(field('假期名稱', name), symbolField, field('開始日期', start), field('結束日期', end), message, save);
  if (v.rev && !Object.hasOwn(LEGACY_HOLIDAY_ICONS, v.id)) {
    const remove = communityButton('撤下這個假期', () => {
      if (v.sending) return;
      head('撤下自訂假期', '確定從月曆撤下「' + v.name + '」嗎？');
      const cancel = communityButton('取消', () => drawSheet(), 'gray');
      const confirm = communityButton('確定撤下', async () => {
        if (v.sending) return;
        v.sending = true;
        confirm.disabled = cancel.disabled = true;
        let reason;
        const ok = await api('saveHoliday', {id:v.id, rev:v.rev, remove:true}, null, error => { reason = error });
        v.sending = false;
        if (view !== v) return;
        if (ok) { open({t:'holidays'}); toast('已撤下自訂假期'); }
        else { drawSheet(); $('ss').textContent = reason || '撤下結果還沒確認，請重新開啟假期清單。'; }
      });
      confirm.id = 'holidayRemoveConfirm';
      sb.replaceChildren(confirm, cancel);
    }, 'red');
    remove.id = 'holidayRemove';
    sb.append(remove);
  }
  sb.append(back);
  validate();
}
// 同一台裝置的不同帳號與公告各自保留原稿；晚到的回覆只清掉當次送出的內容。
function boardDraftKey(v) {
  return confirmedState?.wishScope
    ? 'dutyBoardDraft/' + JSON.stringify([confirmedState.wishScope, v.t, v.id || ''])
    : '';
}
const boardSaves = new Map();
async function saveBoardForm(v, write) {
  const key = boardDraftKey(v);
  if (!key) return write();
  if (boardSaves.has(key)) return;
  boardSaves.set(key, v);
  try { return await write() }
  finally {
    boardSaves.delete(key);
    if (view?.waitingBoardKey === key) {
      delete view.waitingBoardKey;
      drawSheet();
    }
  }
}
function readBoardDraft(key) {
  try { return key ? JSON.parse(store.get(key)) : null } catch (_) { return null }
}
function clearBoardDraft(key, sent) {
  if (key && (sent === undefined || store.get(key) === sent)) {
    try { localStorage.removeItem(key) } catch (_) { }
  }
}
function canEditDayReminders() { return !!(S?.editor && Number.isInteger(S.reminderRev)) }

function drawDayReminders(sb, v, head) {
  if (!canEditDayReminders()) { close(); return }
  head('編輯提醒清單', '選擇適用的班別和星期，儲存後，下次分享就會用這份清單。');
  const key = boardDraftKey(v);
  if (!v.items) {
    const saved = readBoardDraft(key);
    const valid = saved && Array.isArray(saved.items) && Number.isInteger(saved.revision) &&
      saved.items.every(item => item && typeof item.text === 'string' && Array.isArray(item.days));
    v.items = valid ? saved.items : (S.reminders || defaultDayReminders()).map(item => ({ ...item, days: item.days.slice() }));
    v.revision = valid ? saved.revision : S.reminderRev;
  }
  const stale = S.reminderRev !== v.revision;
  const clear = communityButton(stale ? '捨棄草稿並載入最新清單' : '清除草稿', () => {
    clearBoardDraft(key);
    v.items = null; v.error = ''; drawSheet();
  }, 'gray');
  clear.hidden = !stale && (!key || !store.get(key));
  const saveDraft = () => {
    if (key) store.set(key, JSON.stringify({items:v.items, revision:v.revision}));
    clear.hidden = !stale && !key;
  };
  const redraw = (at, startTyping = false) => {
    const top = sb.scrollTop;
    drawSheet();
    const target = sb.querySelectorAll('textarea')[at];
    if (target && startTyping) target.focus();
    else if (target) target.scrollIntoView({ block: 'nearest' });
    else sb.scrollTop = top;
  };
  v.items.forEach((item, index) => {
    const rule = el('fieldset', 'reminder-rule');
    rule.append(el('legend', '', '第 ' + (index + 1) + ' 條'));
    const note = input('area', '寫下要提醒同事的事');
    note.rows = 2;
    note.value = item.text;
    note.oninput = () => { item.text = note.value; saveDraft() };
    rule.append(field('提醒內容（最多 100 字）', note), rosterSelect('適用班別', 'reminderShift' + index,
      Object.entries(reminderShifts), item.shift, value => { item.shift = value; saveDraft() }));
    const days = el('fieldset', 'reminder-days');
    days.append(el('legend', '', '顯示星期'));
    for (const d of [1, 2, 3, 4, 5, 6, 0]) {
      const label = el('label'), box = input('checkbox');
      box.checked = item.days.includes(d);
      box.setAttribute('aria-label', '星期' + WD[d]);
      box.onchange = () => {
        item.days = item.days.filter(day => day !== d);
        if (box.checked) item.days.push(d);
        item.days.sort((a, b) => a - b); saveDraft();
      };
      label.append(box, el('span', '', WD[d])); days.append(label);
    }
    const controls = el('div', 'reminder-tools');
    const positions = v.items.map((_, i) => [String(i), '第 ' + (i + 1) + ' 條']);
    if (positions.length > 1) controls.append(rosterSelect('順序', 'reminderPosition' + index,
      positions, String(index), value => {
        const to = Number(value);
        v.items.splice(index, 1); v.items.splice(to, 0, item); saveDraft(); redraw(to);
      }));
    const remove = el('button', 'olink red', '刪除');
    remove.onclick = () => { v.items.splice(index, 1); saveDraft(); redraw(Math.min(index, v.items.length - 1)) };
    controls.append(remove); rule.append(days, controls); sb.append(rule);
  });
  if (!v.items.length) sb.append(el('p', 'foot', '清單是空的，卡片只會列出早晚值班。'));
  const add = el('button', 'btn gray', '新增提醒'), save = el('button', 'btn', '儲存清單');
  add.id = 'dayReminderAdd'; save.id = 'dayReminderSave'; add.disabled = v.items.length >= 20;
  if (add.disabled) add.textContent = '已達 20 條上限';
  add.onclick = () => {
    v.items.push({ text: '', shift: 'all', days: everyWeekday.slice() }); saveDraft(); redraw(v.items.length - 1, true);
  };
  save.onclick = () => saveBoardForm(v, async () => {
    if (v.saving || view !== v || !canEditDayReminders()) return;
    const items = v.items.map(item => ({ ...item, text: item.text.trim() }));
    for (const [i, item] of items.entries()) {
      const issue = !item.text ? '請填寫提醒內容' : Array.from(item.text).length > 100 ? '請縮短到 100 字以內' :
        !item.days.length ? '請至少選一天' : !dayReminderText(item.text) ? '請改寫成可分享的值班提醒' : '';
      if (issue) { toast('第 ' + (i + 1) + ' 條' + issue); redraw(i, !item.text); return }
    }
    v.saving = true;
    const sent = store.get(key);
    for (const control of sb.querySelectorAll('button,input,textarea,select')) control.disabled = true;
    let uncertain = false;
    const ok = await api('saveReminders', { reminders: items, reminderRev: v.revision }, null,
      (message, unknown) => { v.error = message; uncertain = unknown });
    if (!ok && uncertain && view === v) await api('state');
    v.saving = false;
    const confirmed = ok || (S?.reminderRev > v.revision && JSON.stringify(items) === JSON.stringify(S.reminders));
    if (confirmed) {
      clearBoardDraft(key, sent);
      if (view === v) { close(); toast('值班提醒已儲存') }
    } else if (view === v) redraw();
  });
  if (stale) {
    sb.append(el('p', 'foot', '清單已有人更新。請先記下要保留的文字，再載入最新清單。'));
    save.disabled = true;
    sb.append(clear);
  } else if (v.error) sb.append(el('p', 'foot', v.error));
  sb.append(add, save);
  if (!stale) sb.append(clear);
}

function lastImportFor(month) {
  if (S.lastImportByMonth) return S.lastImportByMonth[month];
  return S.lastImport?.month === month ? S.lastImport : null;
}
function renderRosterMenu() {
  const section = $('rosterImportSec'), list = $('rosterImportMenu');
  section.hidden = !canImportRoster();
  list.replaceChildren();
  if (section.hidden) return;
  const pending = rosterRetry || batchResult;
  if (pending) {
    const action = {rosterUndo:'還原', rosterImport:'匯入', rosterDelete:'刪除', rosterRestore:'還原'}[pending.t];
    const resume = row('link', [main('查看上次' + action + '結果'), chev()], () => open(pending));
    resume.id = 'rosterRetryOpen';
    list.append(resume);
    if (rosterRetry) return;
  } else {
    const entry = row('link', [icon('cal'), main('選擇班表', '目前查看 ' + ym + '，匯入前可確認月份與班次'), chev()],
      () => open({ t: 'rosterImport', browsingMonth: ym }));
    entry.id = 'rosterImportOpen';
    list.append(entry);
  }
  const last = lastImportFor(ym);
  if (last) {
    const title = '還原上次匯入（' + last.month.slice(0, 4) + ' 年 ' + Number(last.month.slice(5)) + ' 月，改了 ' + last.count + ' 班）';
    const undo = row('', [main(title), chev()], () => openReversal('rosterUndo', last));
    undo.id = 'rosterUndoOpen';
    list.append(undo);
  }
  if (!canManageMonths()) return;
  const months = deletableMonths();
  if (months.length) {
    const remove = row('', [main('刪除某個月的班表'), chev()], () => {
      const v = { t: 'rosterDelete', month: months.includes(ym) ? ym : '' };
      open(v);
      if (v.month) previewMonth(v, v.month);
    });
    remove.id = 'rosterDeleteOpen';
    list.append(remove);
  }
  const deletions = S.deletionsByMonth ? Object.values(S.deletionsByMonth).sort((a,b) => Number(b.id) - Number(a.id)) :
    S.lastDeletion ? [S.lastDeletion] : [];
  for (const [i, deleted] of deletions.entries()) {
    const time = new Date(deleted.at + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
    const detail = monthTitle(deleted.month) + '・' + deleted.count + ' 班・' + deleted.who + ' 於 ' + time + ' 刪除';
    const restore = row('', [main(deleted.restored ? '最近刪除的月份已還原' : '還原剛刪的月份', detail), deleted.restored ? null : chev()],
      deleted.restored ? null : () => openReversal('rosterRestore', deleted));
    restore.id = i ? 'rosterRestoreOpen-' + deleted.month : 'rosterRestoreOpen';
    restore.dataset.month = deleted.month;
    list.append(restore);
  }
}

function canManageMonths() {
  return canImportRoster() && Object.prototype.hasOwnProperty.call(S, 'lastDeletion');
}
function scheduledMonths(source = confirmedState?.roster) {
  const entries = Object.entries(source || {});
  const months = entries.filter(([,name]) => name).map(([k]) => k.slice(0,7));
  if (hasOpenShifts()) for (const slot of S.openShifts) {
    if (shareShift(slot?.k) && availableShift(slot.k)) months.push(slot.k.slice(0,7));
  }
  return Array.from(new Set(months)).sort();
}
function deletableMonths() {
  return Array.from(new Set([...scheduledMonths(tour ? S.roster : undefined), ...(S.openShiftMonths || [])])).sort();
}
function monthTitle(month) { return month.slice(0, 4) + ' 年 ' + Number(month.slice(5)) + ' 月' }

async function previewMonth(v, month, changed = false) {
  if (view !== v || !canManageMonths()) return;
  const requestId = Symbol();
  Object.assign(v, { month, requestId, preview: null, confirming: false, loading: !!month, error: '' });
  rosterRedraw(v);
  if (!month) return;
  let preview, error;
  await api('previewDeleteMonth', { month }, null, reason => { error = reason }, (_, state) => { preview = state.deletePreview });
  if (view !== v || v.requestId !== requestId || !canManageMonths()) return;
  v.loading = false;
  if (preview?.month === month && (preview.count > 0 || preview.store?.confirmStoreStamp)) {
    v.preview = preview;
    if (changed) v.error = '剛才有資料變更，請重新核對班次與店務筆數後再確認刪除。';
  }
  else v.error = error || '這個月已沒有班表，請重新選擇月份。';
  rosterRedraw(v);
}

function openReversal(t, last) {
  const v = {t, last, month:last.month, requiresReversalPreview:S.rosterReversalPreview === true};
  open(v);
  if (v.requiresReversalPreview) readReversal(v);
}

function validReversalPreview(p, v) {
  const count = n => Number.isSafeInteger(n) && n >= 0;
  const strings = a => Array.isArray(a) && a.every(x => typeof x === 'string');
  const counts = o => o && ['added','updated','removed'].every(k => count(o[k]));
  const action = v.t === 'rosterUndo' ? 'undoImportRoster' : 'restoreMonthRoster';
  if (!p || p.id !== v.last.id || p.month !== v.last.month || p.action !== action ||
      typeof p.stamp !== 'string' || !p.stamp || !count(p.count) || !strings(p.skipped)) return false;
  if (!Object.prototype.hasOwnProperty.call(p,'store')) return true;
  const s = p.store;
  return !!s && Array.isArray(s.groups) && s.groups.every(g => g &&
    ['birthdays','rotations','rules','cleaning','notices'].includes(g.key) &&
    count(g.beforeCount) && count(g.afterCount) && counts(g) && count(g.reordered)) && counts(s.events) && counts(s.reminders) && strings(s.skipped);
}

async function readReversal(v) {
  if (view !== v || v.readingReversal || !S.rosterReversalPreview) return;
  v.requiresReversalPreview = v.readingReversal = true;
  v.reversalPreview = null; v.error = '';
  rosterRedraw(v);
  const action = v.t === 'rosterUndo' ? 'previewUndoImportRoster' : 'previewRestoreMonthRoster';
  let preview, reason;
  await api(action, {month:v.last.month,id:v.last.id}, null, message => { reason=message },
    (_,j) => { preview=j.reversalPreview });
  v.readingReversal = false;
  if (view !== v) return;
  if (validReversalPreview(preview,v)) v.reversalPreview = preview;
  else v.error = reason || '無法核對這次還原的影響，請重新預覽。';
  rosterRedraw(v);
}

function drawReversal(sb, v, head) {
  if (!v.requiresReversalPreview && !S.rosterReversalPreview && !S.activeShiftOwners) return false;
  const p = v.reversalPreview;
  head(v.t === 'rosterUndo' ? '還原上次匯入' : '還原刪除的月份', monthTitle(v.last.month));
  if (!S.rosterReversalPreview) {
    sb.append(el('p','foot','目前後台無法提供這筆還原的影響，請核對後台版本後重新開啟。'));
    return true;
  }
  if (v.error) sb.append(el('p','foot',v.error));
  if (!validReversalPreview(p,v)) {
    if (v.readingReversal) sb.append(el('p','foot','正在核對班次與店務…'));
    else sb.append(communityButton('重新預覽還原影響',()=>readReversal(v)));
    return true;
  }
  const lines = ['還原班次 '+p.count+' 班，保留已有變動的班次 '+p.skipped.length+' 班'];
  if (p.store) {
    for (const g of p.store.groups) {
      const order = g.reordered ? '，調整順序 '+g.reordered+' 筆' : '';
      lines.push(storeImportLabels[g.key]+'新增 '+g.added+' 筆，修改 '+g.updated+' 筆，移除 '+g.removed+' 筆'+order);
    }
    for (const [label, group] of [['課程與會議',p.store.events],['清潔提醒',p.store.reminders]])
      lines.push(label+'新增 '+group.added+' 筆，修改 '+group.updated+' 筆，移除 '+group.removed+' 筆');
    lines.push('保留已有變動的店務 '+p.store.skipped.length+' 筆');
    if (p.store.skipped.length) showSkippedStore(sb,{month:p.month,storeSkipped:p.store.skipped});
  } else lines.push('課程、清潔提醒與店務都沒有異動。');
  rosterNotes(sb,'請核對這次還原的影響',lines);
  sb.append(communityButton('確認還原', () => submitRoster(v,{month:p.month,id:p.id,op:opId(),confirmStoreStamp:p.stamp})));
  return true;
}

function drawMonthSheet(sb, v, head) {
  const restore = v.t === 'rosterRestore', action = restore ? '還原' : '刪除';
  if (!canManageMonths()) { head('管理班表', '目前沒有整月班表管理權限。'); return }
  if (v.result) {
    if (rosterRetry === v) rosterRetry = null;
    const result = v.result;
    head('已' + action + monthTitle(result.month) + '班表', '本次' + action + ' ' + result.count + ' 班。');
    showSkippedStore(sb, result);
    rosterNotes(sb, '保留目前安排的班次', result.skipped.map(k => rosterDate(k) + '・' +
      (roster()[k] || '目前未排班')));
    sb.append(communityButton('查看班表', () => showRosterMonth(result.month)));
    return;
  }
  if (v.attempt) {
    head((v.sending ? '正在' + action : '確認上次' + action + '結果') + monthTitle(v.month) + '班表',
      v.sending ? '正在儲存。' : '上次送出後還沒收到結果，請再確認一次。');
    if (!v.sending) sb.append(communityButton('確認上次結果', () => submitRoster(v, v.attempt)));
    return;
  }
  if (restore) {
    if (drawReversal(sb,v,head)) return;
    head('還原' + monthTitle(v.month) + '班表', '只補回空班，已重新排班的時段會保留並列出。換班與找代班申請維持取消。');
    if (v.error) sb.append(el('p', 'foot', v.error));
    const deletion = S.deletionsByMonth?.[v.month] || S.lastDeletion;
    if (deletion?.id === v.last.id && !deletion.restored) {
      sb.append(communityButton('還原 ' + monthTitle(v.month) + '班表', () =>
        submitRoster(v, { month: v.month, id: v.last.id, op: opId() })));
    } else sb.append(el('p', 'foot', '最近的刪除紀錄已變更，請回管理頁查看。'));
    return;
  }
  const preview = v.preview;
  const store = preview?.store;
  // 新版要求核對同一次預覽。資料不齊時請重新預覽，不能送出刪除。
  const countValid = n => Number.isSafeInteger(n) && n >= 0;
  if (store && !(preview.stamp && store.confirmStoreStamp === preview.stamp &&
      [store.eventsRemoved,store.eventsUnlinked,store.cleaningReminders].every(countValid) &&
      store.groupCounts && ['birthdays','rotations','rules','notices','cleaning'].every(k => countValid(store.groupCounts[k])))) {
    head('請重新核對刪除範圍', '這次沒有收到完整的店務筆數。');
    sb.append(communityButton('重新查看刪除影響', () => previewMonth(v, v.month))); return;
  }
  const summary = preview ? '這個月有 ' + preview.count + ' 班，' + preview.pending + ' 筆進行中的換班／找代班會一起取消。' : '';
  if (v.confirming && preview) {
    head('確定刪除' + monthTitle(v.month) + '班表？', summary);
    if (S.activeShiftOwners || store) {
      const counts = Object.entries(store?.groupCounts || {}).filter(([,n]) => n > 0);
      const total = counts.reduce((sum,[,n]) => sum+n, 0);
      rosterNotes(sb, '這次會一起處理', [
        '移除班次 '+preview.count+' 班，取消進行中的換班與找代班 '+preview.pending+' 筆',
        '移除當月店務資料 '+total+' 筆'+(counts.length ? '（'+counts.map(([k,n]) => storeImportLabels[k]+' '+n+' 筆').join('、')+'）' : ''),
        '移除由匯入新增的課程與會議 '+(store?.eventsRemoved || 0)+' 場',
        '保留手動建立的活動、解除匯入來源 '+(store?.eventsUnlinked || 0)+' 場',
        '移除清潔提醒 '+(store?.cleaningReminders || 0)+' 筆'
      ]);
    }
    sb.append(el('p', 'foot', '已完成的紀錄會保留。剛刪除的班次可以從管理頁還原。'),
      communityButton('刪除 ' + monthTitle(v.month) + '班表', () =>
        submitRoster(v, { month: v.month, stamp: preview.stamp, ...(store ? {confirmStoreStamp:store.confirmStoreStamp} : {}), op: opId() }), 'red'),
      textLink('返回選擇月份', () => previewMonth(v, v.month)));
    return;
  }
  head('刪除某個月的班表');
  const months = deletableMonths();
  if (!months.length) { sb.append(el('p', 'foot', v.error || '目前沒有可刪除的班表。')); return }
  const options = months.map(m => [m, monthTitle(m)]);
  if (!months.includes(v.month)) options.unshift(['', '請選擇月份']);
  sb.append(rosterSelect('要刪除的月份', 'rosterDeleteMonth', options, months.includes(v.month) ? v.month : '', m => previewMonth(v, m)));
  if (v.error) sb.append(el('p', 'foot', v.error));
  if (v.loading) sb.append(el('p', 'foot', '正在計算班次與申請筆數…'));
  else if (preview && months.includes(v.month)) {
    sb.append(el('p', 'month-impact', summary), communityButton('繼續刪除', () => {
      v.confirming = true; drawSheet(); $('sx').focus({preventScroll:true});
    }));
  } else if (months.includes(v.month)) sb.append(communityButton('重新查看刪除影響', () => previewMonth(v, v.month)));
}

function showRosterMonth(month) {
  ym = month; selDay = ''; calendarEditor = null; setTab('roster'); close();
}

function rosterDate(k) {
  const p = parts(k);
  return p.m + '/' + p.d + '（' + WD[dateOf(k).getDay()] + '）' + sName(p.s);
}

function rosterSelect(label, id, options, value, change) {
  const select = el('select', 'community-select');
  select.id = id;
  for (const [val, title] of options) {
    const option = el('option', '', title);
    option.value = val;
    select.append(option);
  }
  select.value = value;
  select.onchange = () => change(select.value);
  return field(label, select);
}

function rosterNotes(parent, title, lines) {
  if (!lines.length) return;
  const section = el('section', 'sec'), list = el('ul', 'roster-notes');
  section.append(el('h4', '', title), list);
  for (const line of lines) list.append(el('li', '', line));
  parent.append(section);
}

function showSkippedStore(host, result) {
  if (!result.storeSkipped?.length) return;
  const notices = {leaveDays:'可排休天數',avoidWeekdays:'避排星期',hours:'值班時間',notes:'其他注意事項'};
  const lines = result.storeSkipped.map(item => {
    const [kind,key,...tail] = item.split(':'), id = tail.join(':');
    if (kind === 'event') {
      const e = S.events?.find(e => e.id === key);
      return '課程與會議・'+(e ? e.date+' '+e.name : '編號 '+key);
    }
    if (kind === 'reminder') {
      const reminder = S.cleaningReminders?.find(r => r.id === key);
      return '清潔提醒・'+(reminder ? taipeiDate(reminder.at)+' '+reminder.by : '編號 '+key);
    }
    if (kind !== 'store') return item;
    const label = storeImportLabels[key] || key;
    const area = key === 'cleaning' && cleaningAreas(result.month).find(a => a.id === id);
    return [label, area?.name || (key === 'notices' && notices[id]) || id].filter(Boolean).join('・');
  });
  rosterNotes(host, '以下店務已變更，這次略過', lines);
}

function rosterRedraw(v) {
  if (view !== v) return;
  const sb = $('sb'), pos = ($('rosterPreviewScroll') || sb).scrollTop, id = document.activeElement && document.activeElement.id;
  drawSheet();
  const active = id && $(id);
  if (active && sb.contains(active)) active.focus({ preventScroll: true });
  ($('rosterPreviewScroll') || sb).scrollTop = pos;
}

function rosterMonth(v, month) {
  v.month = month;
  v.parsed = RosterImport.parse(v.rows, month);
  v.storeDraft = hasStoreOps() ? RosterImport.storeDraft(v.storeExtra, v.base, month) : null;
  v.expandedGroups = new Set(); v.expandedReviews = new Set();
  v.aliases = Object.create(null);
  v.winners = Object.create(null);
  v.picks = new Map();
}

let rosterParserLoading;
function loadRosterParser() {
  if (!rosterParserLoading) {
    rosterParserLoading = new Promise((resolve, reject) => {
      const script = document.importNode($('rosterParser').content.firstElementChild, true);
      const failed = () => reject(Error('匯入工具載入失敗，請再試一次。'));
      script.onload = () => typeof RosterImport === 'undefined' ? failed() : resolve();
      script.onerror = failed;
      document.head.append(script);
      if (typeof RosterImport !== 'undefined') resolve();
    }).finally(() => { rosterParserLoading = null });
  }
  return rosterParserLoading;
}
async function readRosterSource(v, file, sheetName) {
  const attempt = Symbol();
  v.reading = attempt;
  v.error = '';
  v.rows = null; v.storeExtra = null; v.storeError = '';
  if (file) { v.workbook = null; v.filename = file.name; v.sheetName = '' }
  drawSheet();
  try {
    if (typeof RosterImport === 'undefined') {
      await loadRosterParser();
      if (view !== v || v.reading !== attempt) return;
    }
    let rows;
    if (v.paste) rows = RosterImport.pasteRows(v.text || '');
    else {
      if (file) {
        if (!/\.xlsx$/i.test(file.name)) throw Error('請選 .xlsx 格式的 Excel 班表，或改用貼上。');
        const book = await RosterImport.readWorkbook(file);
        if (view !== v || v.reading !== attempt) return;
        v.workbook = book;
      }
      v.sheetName = sheetName || v.workbook.sheets[0];
      const selected = v.sheetName;
      rows = await v.workbook.readSheet(selected);
      if (view !== v || v.reading !== attempt) return;
      if (confirmedState?.storeOpsUnavailable) {
        v.storeError = '目前讀不到每月店務資料。本次只可匯入勾選的班次；店務及活動請在資料恢復後重新選檔。';
      } else if (hasStoreOps()) {
        try {
          const extra = await v.workbook.readStoreSheet(selected);
          if (view !== v || v.reading !== attempt) return;
          v.storeExtra = extra;
        } catch (error) {
          if (view !== v || v.reading !== attempt) return;
          v.storeError = '讀不到 Excel 的店務區，勾選的班次仍可送出。店務及活動請重新選檔核對後補匯。' + readerMessage(error.message, '');
        }
      }
    }
    if (view !== v || v.reading !== attempt) return;
    const browsingMonth = v.browsingMonth || ym;
    const detected = RosterImport.detectMonth(rows, v.sheetName || '', dateOf(browsingMonth + '-01'));
    v.rows = rows;
    v.fallback = detected.fallback;
    v.base = confirmedState;
    rosterMonth(v, v.manualMonth || (detected.fallback ? browsingMonth : detected.month));
  } catch (err) {
    if (view !== v || v.reading !== attempt) return;
    v.rows = null;
    v.error = readerMessage(err.message, '讀不到這份班表，請改用貼上。');
  }
  v.reading = null;
  if (view === v) { drawSheet(); $('sb').scrollTop = 0 }
}

function drawRosterSheet(sb, v, head) {
  if (!canImportRoster()) { head('匯入秘書班表', '目前沒有匯入權限。'); return }
  if (v.batch) {
    if (v.partReview) {
      head(v.partReview === 'store' ? '重新核對店務' : '重新核對班次', '只會送出這一項，其他匯入結果會保留。');
      drawRosterPreview(sb, v);
      sb.append(textLink('返回匯入結果', () => { v.partReview = ''; rosterRedraw(v) }));
    } else drawImportPartsResult(sb, v, head);
    return;
  }
  const undo = v.t === 'rosterUndo', action = undo ? '還原' : '匯入';
  if (v.result) {
    const result = v.result;
    if (rosterRetry === v) rosterRetry = null;
    head('已' + action + ' ' + Number(result.month.slice(5)) + ' 月班表', '這次' + action + '了 ' + result.count + ' 班。');
    showSkippedStore(sb, result);
    rosterNotes(sb, '保留現況的班次', (result.skipped || []).map(rosterDate));
    sb.append(communityButton('查看 ' + Number(result.month.slice(5)) + ' 月班表', () => {
      ym = result.month; selDay = ''; setTab('roster'); close();
    }));
    return;
  }
  if (v.attempt) {
    head(v.sending ? '正在' + action + '班表' : '確認' + action + '結果', v.sending ? '正在儲存，請稍候。' : '上次送出後還沒收到結果，可以用同一筆資料再確認。');
    if (!v.sending) sb.append(communityButton('再試一次', () => submitRoster(v, v.attempt)));
    return;
  }
  if (undo) {
    if (drawReversal(sb,v,head)) return;
    head('還原上次匯入', v.last.month.slice(0, 4) + ' 年 ' + Number(v.last.month.slice(5)) + ' 月這次改了 ' + v.last.count + ' 班。');
    sb.append(el('p', '', '還原後會列出保留的班次。匯入後有人改過的班，會維持現在的安排。'));
    if (v.error) sb.append(el('p', 'foot', v.error));
    if (v.last.id === lastImportFor(v.last.month)?.id) {
      sb.append(communityButton('確定還原', () => submitRoster(v, { month: v.last.month, id: v.last.id, op: opId() })));
    } else sb.append(el('p', 'foot', '上次匯入已變更，請回管理頁查看。'));
    return;
  }
  head(v.rows ? '預覽匯入班表' : '匯入秘書班表', v.rows ? (v.paste ? '貼上的班表' : v.filename) : '選擇秘書做好的 Excel 班表，下一步會列出差異。');
  if (v.error) {
    const message = el('p', '', v.error);
    message.setAttribute('role', 'alert');
    sb.append(message);
  }
  if (!v.rows) {
    if (v.paste) {
      const area = input('area', '從 Excel 複製含日期和姓名的儲存格，貼在這裡');
      area.id = 'rosterPaste'; area.rows = 6; area.value = v.text || '';
      const read = communityButton('預覽貼上的班表', () => readRosterSource(v));
      read.id = 'rosterPasteRead'; read.disabled = !area.value.trim();
      area.oninput = () => { v.text = area.value; read.disabled = !v.text.trim() };
      sb.append(field('班表內容', area), read);
    } else {
      const file = input('file');
      file.id = 'rosterFile'; file.accept = '.xlsx';
      file.onchange = () => { if (file.files[0]) readRosterSource(v, file.files[0]) };
      sb.append(field('Excel 檔案（.xlsx）', file));
    }
  }
  drawRosterIdentityReview(sb, v);
  if (v.workbook && v.workbook.sheets.length > 1) {
    sb.append(rosterSelect('工作表', 'rosterTab', v.workbook.sheets.map(n => [n, n]), v.sheetName, n => { v.manualMonth = ''; readRosterSource(v, null, n) }));
  }
  if (v.rows) {
    const month = input('month'); month.id = 'rosterMonth'; month.value = v.month;
    month.onchange = () => { v.error = ''; v.fallback = false; v.manualMonth = month.value; rosterMonth(v, month.value); rosterRedraw(v) };
    sb.append(field('匯入月份', month));
    if (v.fallback && !v.manualMonth) sb.append(el('p', 'foot', '班表未標月份，已帶入目前查看的月份，請確認。'));
    drawRosterPreview(sb, v);
  } else if (v.reading) sb.append(el('p', 'foot', '正在讀取班表…'));
  if (v.rows || !v.paste) {
    const toggle = textLink(v.paste ? '修改貼上的班表' : '改用貼上', () => open({ t: 'rosterImport', browsingMonth: v.browsingMonth || ym, manualMonth: v.manualMonth, paste: true, text: v.text || '' }));
    toggle.id = 'rosterPasteToggle';
    sb.append(toggle);
  }
  if (v.paste || v.rows) sb.append(textLink('重新選擇 Excel 檔案', () => open({ t: 'rosterImport', browsingMonth: v.browsingMonth || ym })));
  const commit = $('rosterCommit');
  if (commit) {
    const scroll = el('div','roster-preview-scroll'), footer = el('div','share-footer');
    scroll.id = 'rosterPreviewScroll';
    footer.append(commit);
    scroll.append(...sb.children);
    sb.classList.add('dock-body');
    sb.append(scroll,footer);
  }
}

// 排班者在既有匯入流程逐班核對。沒有人確認時，原本的班與帳號照舊。
function drawRosterIdentityReview(sb, v) {
  const month = v.month || v.browsingMonth || ym;
  const pending = Object.entries(S.rosterIdentityCorrections || {})
    .filter(([key]) => key.startsWith(month + '-')).sort(([a], [b]) => a.localeCompare(b));
  if (!S.editor || !pending.length) return;
  const section = el('section', 'sec');
  section.id = 'rosterIdentityReview';
  section.append(el('h4', '', '核對同名班主'),
    el('p', 'foot', '請先向當事人核對這一班由誰負責。'));
  for (const [k, stamp] of pending) {
    const name = S.roster[k], revision = S.rosterRev?.[k] || 0;
    const known = S.activeShiftOwners?.[k];
    const group = el('div', 'group');
    const caption = rosterDate(k) + '・班表姓名 ' + name;
    if (!stamp) {
      group.append(row('', [main(caption, '只有舊姓名。向當事人核對後，請在當日改班選定已核准的同事。')]));
      section.append(group);
      continue;
    }
    group.append(row('', [main(caption, known ? '目前班主是 ' + known : '原班主的帳號待核對')]));
    const confirm = communityButton('確認由目前的「' + name + '」值班', async () => {
      confirm.disabled = true;
      const ok = await api('setShift', {k, name, before:name, rev:revision, confirmIdentity:stamp});
      if (view !== v) return;
      if (ok) {
        if (v.base) {
          // 只更新剛核對的一班，保留其他匯入項目預覽時的版次與勾選。
          v.base = {...v.base,
            rosterRev:{...v.base.rosterRev, [k]:S.rosterRev[k]},
            rosterHistory:{...v.base.rosterHistory, [k]:true},
            activeShiftOwners:{...v.base.activeShiftOwners, [k]:S.activeShiftOwners?.[k]}
          };
        }
        toast('已核對 ' + rosterDate(k) + ' 的班主');
      }
      rosterRedraw(v);
    });
    group.append(confirm);
    section.append(group);
  }
  sb.append(section);
}

const storeImportLabels = {events:'每日行程', birthdays:'壽星', rotations:'責任秘書', notices:'注意事項', rules:'值班須知', cleaning:'清潔區域'};

function storeImportCount(key, section) {
  const n = section.items.length;
  if (key === 'cleaning') {
    const names = section.items.flatMap(a => a.assignees.map(p => p.name));
    return n + ' 區・' + new Set(names).size + ' 人';
  }
  if (key === 'rotations') return new Set(section.items.map(p => p.date).filter(Boolean)).size + ' 天';
  return n + ({events:' 場', birthdays:' 位', notices:' 則', rules:' 條'}[key] || ' 筆');
}

function storeImportValue(key, value) {
  if (key === 'rules') return value.map(r => r.number + '. ' + r.text).join('\n');
  if (key === 'cleaning') return value.name + '・' + value.content + '\n' + value.assignees.map(p => p.name + (p.note ? '｜' + p.note : '')).join('、');
  if (key === 'notices') return [
    value.leaveDays != null ? '本月排休 ' + value.leaveDays + ' 日' : '',
    value.avoidWeekdays?.length ? '週' + value.avoidWeekdays.map(d => '一二三四五六日'[d - 1]).join('、') + ' 避免排休' : '',
    ...(value.hours || []).map(h => '週' + h.weekdays.map(d => '一二三四五六日'[d - 1]).join('、') + ' ' + sName(h.shift) + ' ' + excelHoursLabel(h)),
    ...(value.notes || [])
  ].filter(Boolean).join('\n');
  return [value.date, value.name].filter(Boolean).join('　');
}

function drawStoreImportReview(container, v, item, i) {
  const key = item.key, value = item.value;
  const details = el('details', 'store-import-review');
  const summary = el('summary', '', (item.decision === 'skip' ? '已略過' : item.decision === 'use' ? '已核對' : '要核對') + '・' +
    (value.name || storeImportLabels[key]));
  details.append(summary, el('p', 'store-import-reason', item.issues.join(' ')),
    el('small', '', '原表 ' + item.source), el('p', 'store-import-raw', item.raw));
  if (item.prior !== undefined) details.append(el('small', '', '目前公布欄'), el('p', 'store-import-raw', storeImportValue(key, item.prior)));
  if (key === 'notices') {
    for (const t of value.hours || []) {
      const label = excelHoursLabel(t);
      if (label !== t.start+'–'+t.end) details.append(el('p','store-import-reason',weekLabel(t.weekdays)+' '+sName(t.shift)+' '+label));
    }
  }
  details.open = v.expandedReviews.has(i);
  details.ontoggle = () => {
    if (details.open) v.expandedReviews.add(i); else v.expandedReviews.delete(i);
  };
  const editors = {};
  function edit(label, key, initial, type = 'text') {
    const control = input(type);
    control.value = initial || '';
    if (type === 'area') control.rows = 4;
    details.append(field(label, control));
    editors[key] = control;
  }
  if (key === 'rules' || key === 'notices') {
    edit(key === 'rules' ? '原編號與條文（每條另起一行）' : '排休、班別時段與備註', 'text', item.editedText ?? item.raw, 'area');
  } else if (key === 'cleaning') {
    edit('區域名稱', 'name', value.name);
    edit('要做的事', 'content', value.content);
    edit('負責人（每行一人，位置用「｜」隔開）', 'people', value.assignees.map(p => p.name + (p.note ? '｜' + p.note : '')).join('\n'), 'area');
  } else {
    edit('日期', 'date', value.date, 'date');
    edit(key === 'events' ? '行程名稱' : '姓名', 'name', value.name);
  }
  const error = el('p', 'store-import-reason'); error.setAttribute('role','alert');
  const actions = el('div', 'store-import-actions');
  function finish(decision) {
    item.decision = decision; v.expandedReviews.delete(i); rosterRedraw(v);
    const next = $('storeReview' + i);
    if (next) next.focus({preventScroll:true});
  }
  summary.id = 'storeReview' + i;
  actions.append(textLink('採用這筆', () => {
    try {
      if (key === 'rules' || key === 'notices') {
        item.value = RosterImport.editStoreText(key, editors.text.value, item.value);
        item.editedText = editors.text.value;
      } else {
        const name = editors.name.value.trim();
        if (!name) throw Error('請填上名稱，或略過這筆。');
        if (key === 'cleaning') {
          const duplicate = v.storeDraft.current.cleaning?.some(a => a.name === name && a.id !== value.id) ||
            v.storeDraft.rows.some(r => r !== item && r.key === 'cleaning' && r.decision !== 'skip' && r.value.name === name);
          if (duplicate) throw Error('已有同名區域，請為新區填寫可辨認的名稱或略過。');
          const assignees = editors.people.value.split('\n').map(l => l.trim()).filter(Boolean).map(line => {
            const [n, ...note] = line.split(/[|｜]/);
            if (!n.trim()) throw Error('每行請先填負責人的姓名。');
            return {name:n.trim(), note:note.join('｜').trim() || null};
          });
          if (new Set(assignees.map(p => p.name)).size !== assignees.length) throw Error('同一區的負責人只需填一次。');
          item.value = {...value, name, content: editors.content.value.trim(), assignees};
        } else {
          const date = editors.date.value;
          if (!date || !date.startsWith(v.month + '-')) throw Error('請選匯入月份內的日期。');
          if (key === 'events' && Array.from(name).length > 40) throw Error('活動名稱最多 40 個字。');
          item.value = {...value, name, date};
        }
      }
      finish('use');
    } catch (e) { error.textContent = e.message; }
  }), textLink('這次略過', () => finish('skip')));
  details.append(error, actions); container.append(details);
}

function drawStoreImport(sb, v) {
  const draft = v.storeDraft, extra = v.storeExtra;
  const wrap = el('section', 'store-import sec');
  wrap.id = 'storeImport'; wrap.append(el('h4', '', '本月店務'));
  if (v.storeError || (extra && extra.month !== v.month)) {
    wrap.append(el('p', 'foot', v.storeError || '原表為 ' + monthTitle(extra.month) + '。選回該月才能匯入店務。'));
  }
  for (const key of RosterImport.storeGroups) {
    const group = el('div', 'store-import-group');
    group.dataset.group = key;
    const rows = draft.rows.filter(r => r.key === key), review = rows.filter(r => r.decision === 'review').length;
    const info = el(rows.length ? 'summary' : 'div', 'store-import-line'), main = el('span');
    main.append(el('b', '', storeImportLabels[key]));
    if (draft.provided.has(key)) {
      const n = rows.filter(r => r.decision === 'use').length, skipped = rows.filter(r => r.decision === 'skip').length;
      main.append(el('small', '', !rows.length ? '原表留白，保留既有資料' :
        [n ? n + ' 筆將更新' : '', review ? review + ' 筆要核對' : '', skipped ? skipped + ' 筆略過' : ''].filter(Boolean).join('・') || '內容相同'));
      info.append(main, el('span', '', storeImportCount(key, extra[key])));
    } else { info.append(main, el('span', '', '這份沒有提供')); }
    if (rows.length) {
      const details = el('details', 'store-import-list');
      info.setAttribute('aria-label', storeImportLabels[key] + '，' + (review ? '查看 ' + review + ' 筆要核對的項目' : '查看內容'));
      details.open = v.expandedGroups.has(key);
      details.ontoggle = () => { if (details.open) v.expandedGroups.add(key); else v.expandedGroups.delete(key); };
      details.append(info);
      for (const r of rows) {
        if (r.issues.length || (v.partReview === 'store' && r.decision !== 'same')) drawStoreImportReview(details, v, r, draft.rows.indexOf(r));
        else details.append(el('p', 'store-import-raw', storeImportValue(key, r.value)));
      }
      group.append(details);
    } else group.append(info);
    wrap.append(group);
  }
  const waiting = draft.rows.filter(r => r.decision === 'review');
  if (waiting.length) wrap.append(textLink('這次略過剩下 ' + waiting.length + ' 筆待核對項目', () => {
    waiting.forEach(r => { r.decision = 'skip'; }); rosterRedraw(v);
  }));
  sb.append(wrap);
}

function drawRosterPreview(sb, v) {
  if (v.partReview === 'store' && !hasStoreOps(confirmedState)) {
    sb.append(el('p', 'foot', '目前讀不到店務資料，請返回匯入結果，重新讀取後再核對。'));
    return;
  }
  const base = v.base;
  const preview = RosterImport.preview(v.parsed, { roster: base.roster, known: base.rosterNames,
    protectedKeys: Object.keys(base.rosterHistory || {}), aliases: v.aliases, winners: v.winners });
  if (v.partReview === 'store') {
    Object.assign(preview, {total:0, changes:[], unknown:[], duplicates:[], ready:true});
  } else if (v.partReview === 'roster') {
    const keys = new Set(v.batch.steps.find(step => step.kind === 'roster').payload.changes.map(c => c.k));
    preview.changes = preview.changes.filter(c => keys.has(c.key));
    preview.total = preview.changes.length;
  }
  const summary = el('h4');
  summary.id = 'rosterSummary'; summary.setAttribute('aria-live', 'polite'); summary.hidden = !preview.total; sb.append(summary);
  const doubleSummary = el('p', 'foot');
  doubleSummary.id = 'rosterDoubleDays'; doubleSummary.setAttribute('aria-live', 'polite'); sb.append(doubleSummary);
  const storeEnabled = v.partReview !== 'roster' && hasStoreOps() && !!v.storeDraft;
  if (storeEnabled) drawStoreImport(sb, v);
  else if (v.storeError) sb.append(el('p', 'foot', v.storeError));
  rosterNotes(sb, '請檢查班表格式', v.parsed.errors);
  if (preview.unknown.length) {
    const names = el('section', 'sec');
    names.id = 'rosterNames'; names.append(el('h4', '', '確認名單外的名字'));
    preview.unknown.forEach(({ name, suggestions }, i) => {
      if (!suggestions.length) { names.append(el('p', 'foot', name + '：新同事，照 Excel 的名字')); return }
      const options = [['', '請選擇'], ...suggestions.map(n => [n, '當成' + n]), [name, '新同事，照 Excel 的名字']];
      names.append(rosterSelect(name, 'rosterName' + i, options, v.aliases[name] || '', n => { v.aliases[name] = n; rosterRedraw(v) }));
    });
    sb.append(names);
  }
  if (preview.duplicates.length) {
    const conflicts = el('section', 'sec');
    conflicts.id = 'rosterConflicts'; conflicts.append(el('h4', '', '同一班有多個人，請選值班的人'));
    preview.duplicates.forEach(({ key, names }, i) => {
      const options = [['', '請選擇'], ...names.map(n => [n, n])];
      conflicts.append(rosterSelect(rosterDate(key) + '　' + names.join('、'), 'rosterWinner' + i, options, v.winners[key] || '', n => { v.winners[key] = n; rosterRedraw(v) }));
    });
    sb.append(conflicts);
  }
  rosterNotes(sb, '提醒', v.parsed.warnings);
  const selected = new Map(), list = el('div', 'group'), problems = el('div');
  list.id = 'rosterChanges';
  const storePatch = storeEnabled && RosterImport.storePatch(v.storeDraft);
  const pendingReview = storeEnabled && v.storeDraft.rows.some(r => r.decision === 'review');
  const commit = communityButton('確定匯入', () => {
    if (storePatch && !hasStoreOps()) { rosterRedraw(v); return; }
    const payload = {month: v.month, op: opId(), changes: Array.from(selected.values())};
    if (storePatch) payload.storePatch = storePatch;
    if (v.partReview) {
      const kind = v.partReview, step = v.batch.steps.find(s => s.kind === kind);
      if (!payload.changes.length && !storePatch) {
        step.status = 'done'; step.message = '已核對並保留現況，未再送出。';
        v.partReview = ''; rosterRedraw(v); return;
      }
      if (kind === 'store') step.selectedRows = selectedStoreRows(v.storeDraft);
      step.payload = kind === 'store' ? {month:v.month, ...storePatch} : payload;
      step.needsReview = false;
      v.partReview = '';
      runImportParts(v, kind);
    } else submitRoster(v, payload);
  });
  commit.id = 'rosterCommit';
  function count() {
    const n = selected.size, invalid = new Set();
    const unresolved = preview.duplicates.filter(d => !d.resolved).length;
    summary.textContent = '這個月 ' + preview.total + ' 班，會改 ' + n + ' 班、不變 ' + (preview.total - n - unresolved) + ' 班' +
      (unresolved ? '，另有 ' + unresolved + ' 班待選人' : '');
    for (const { k, name } of selected.values()) {
      if (!name || Array.from(name).length > 20) invalid.add(rosterDate(k) + ' 的姓名須為 1 到 20 個字，請修正班表或取消勾選。');
      if (/^[=']|[\u0000-\u001f\u007f]/.test(name)) {
        invalid.add(rosterDate(k) + ' 的姓名含有無法匯入的字元，請移除開頭的等號、單引號或姓名中的控制字元。');
      }
    }
    const ownerAfter = k => selected.get(k)?.name || (!base.shiftConfirmations?.[k] && (base.activeShiftOwners?.[k] || base.roster[k]));
    const morningKeys = new Set([...Object.keys(base.roster), ...selected.keys()].filter(k => k.startsWith(v.month + '-') && k.endsWith('|am')));
    const doubleDays = [...morningKeys].filter(k => ownerAfter(k) && ownerAfter(k) === ownerAfter(other(k))).length;
    doubleSummary.hidden = !preview.total || !doubleDays;
    doubleSummary.textContent = doubleSummary.hidden ? '' : '依目前勾選，本月有 ' + doubleDays + ' 天由同一人值早晚班。';
    problems.replaceChildren();
    rosterNotes(problems, '請確認勾選的班次', Array.from(invalid));
    const keepCurrent = v.partReview && !n && !storePatch;
    if (v.partReview) commit.textContent = keepCurrent ? '保留現況，結束這一項' : '確認只送'+importPartNames[v.partReview];
    commit.disabled = !preview.ready || (!n && !storePatch && !keepCurrent) || pendingReview || !!invalid.size;
  }
  if (preview.changes.length) {
    const section = el('section', 'sec');
    section.append(el('h4', '', '有 ' + preview.changes.length + ' 班和系統不同'));
    if (preview.changes.some(c => c.protected)) section.append(el('p', 'foot', '系統裡換過的班先保留。要照 Excel 排，請勾選該班。'));
    for (const c of preview.changes) {
      const rev = (base.rosterRev || {})[c.key] || 0, change = { k: c.key, name: c.after, before: c.before || '', rev };
      const signature = JSON.stringify(change);
      const label = el('label', 'roster-choice'), check = input('checkbox');
      label.setAttribute('data-key', c.key);
      check.checked = v.picks.has(signature) ? v.picks.get(signature) : !c.protected;
      if (check.checked) selected.set(c.key, change);
      check.onchange = () => {
        v.picks.set(signature, check.checked);
        if (check.checked) selected.set(c.key, change); else selected.delete(c.key);
        count();
      };
      const description = main(rosterDate(c.key), (c.before || '沒排人') + ' → ' + c.after);
      if (c.protected) description.append(el('small', '', '系統裡換過班'));
      label.append(check, description); list.append(label);
    }
    section.append(list); sb.append(section);
  }
  count();
  sb.append(problems);
  if (storePatch) sb.append(el('p', 'foot', '先送班次，再送店務。課程與會議另存為活動。' +
    (!S.admin && storePatch.groups.events?.length ? '新增活動需要全權限，這些場次會列在結果供補匯。' : '')));
  if (!storePatch && !pendingReview && preview.ready && preview.total && !preview.changes.length) sb.append(el('p', 'foot', '這份班表與目前排班相同，可以關閉預覽。'));
  if (preview.changes.length) sb.append(el('p', 'foot', '勾選的班若有換班或找代班申請，匯入後會取消。' +
    '還原只會還原班表。'));
  sb.append(commit);
}

const importPartNames = {roster:'班次', store:'店務', events:'課程與會議'};

function currentImport(v) {
  return batchResult === v && canImportRoster() && v.batch.owner === (confirmedState.wishScope || me);
}

function selectedStoreRows(draft) {
  return new Map(draft.rows.filter(r => r.key !== 'events' && r.decision === 'use')
    .map(r => [JSON.stringify([r.key, r.source, r.raw]), r]));
}

function reviewImportPart(v, step) {
  if (!currentImport(v)) return;
  if (step.kind === 'store' && !hasStoreOps(confirmedState)) {
    toast('目前讀不到店務，請重新讀取班表後再試。'); return;
  }
  v.base = confirmedState;
  if (step.kind === 'store') {
    const live = confirmedState.storeOps[v.batch.month], latest = step.latest;
    if (latest && (!live || latest.rev > live.rev)) {
      v.base = {...confirmedState, storeOps:{...confirmedState.storeOps, [v.batch.month]:latest}};
    }
    const draft = RosterImport.storeDraft(v.storeExtra, v.base, v.batch.month);
    draft.rows = draft.rows.filter(r => step.selectedRows.has(JSON.stringify([r.key, r.source, r.raw])));
    for (const row of draft.rows) {
      const previous = step.selectedRows.get(JSON.stringify([row.key, row.source, row.raw]));
      if (RosterImport.storeSame(row.key, previous.value, previous.original)) continue;
      row.value = row.key === 'cleaning' ? {...previous.value, id:row.value.id} : previous.value;
      row.editedText = previous.editedText;
      row.decision = RosterImport.storeSame(row.key,row.value,row.prior) ? 'same' : 'review';
      if (row.decision === 'review') row.issues.push('已保留剛才填寫的內容，請核對目前資料。');
    }
    draft.provided = new Set(draft.rows.map(r => r.key));
    v.storeDraft = draft;
  } else {
    const keys = new Set(step.payload.changes.map(c => c.k));
    v.picks.clear();
    for (const [k, name] of Object.entries(v.base.roster)) {
      if (!keys.has(k)) continue;
      const before = name || '', rev = v.base.rosterRev?.[k] || 0;
      const change = step.payload.changes.find(c => c.k === k);
      v.picks.set(JSON.stringify({k, name:change.name, before, rev}), true);
    }
  }
  v.partReview = step.kind;
  rosterRedraw(v);
}

function drawImportPartsResult(sb, v, head) {
  const {steps, month} = v.batch;
  const failed = steps.some(s => s.status === 'failed');
  head(monthTitle(month)+'匯入結果', v.sending ? '正在逐項儲存。' : failed || v.storeError ? '請查看下方未完成的項目。' : '已核對本次匯入項目。');
  const list = el('div','group');
  list.id = 'importPartsResult'; list.setAttribute('aria-live','polite');
  for (const kind of ['roster','store','events']) {
    const part = steps.filter(s => s.kind === kind);
    const rows = part.length ? part : [{message:kind !== 'roster' && v.storeError ?
      v.storeError : '沒有變更，未送出'}];
    for (const step of rows) {
      const event = step.payload?.importEvent;
      const title = event ? event.date+' '+event.name : importPartNames[kind];
      list.append(row('', [main(title, step.message || '等候送出')]));
    }
    const remaining = part.filter(s => s.status === 'failed');
    if (remaining.length && !v.sending) {
      if (kind === 'events' && !S.admin) {
        list.append(el('p','foot','以上未完成的場次需由全權限同事補匯。請將這份 Excel 交給對方。'));
        continue;
      }
      const step = remaining[0], review = !!(step.needsReview && v.rows);
      const caption = review ? '重新核對'+importPartNames[kind] : '只重送'+(kind === 'events' ? '未完成的活動' : importPartNames[kind]);
      const retry = communityButton(caption, () => review ? reviewImportPart(v, step) : runImportParts(v,kind));
      retry.dataset.retry = kind;
      list.append(retry);
    }
  }
  sb.append(list);
  if (!v.sending) {
    sb.append(communityButton('查看 '+Number(month.slice(5))+' 月班表', () => { showRosterMonth(month) }));
    if (v.storeError || steps.some(s => s.status === 'failed' && (s.kind !== 'events' || S.admin))) {
      sb.append(textLink('重新選擇 Excel 核對未匯入的資料', () => open({t:'rosterImport', browsingMonth:month})));
    }
    if (failed) sb.append(textLink('結束這次匯入', () => { if (batchResult === v) batchResult = null; close() }));
    else if (batchResult === v) batchResult = null;
  }
}

async function runImportParts(v, onlyKind) {
  if (v.sending || !currentImport(v)) return;
  v.sending = true;
  const batch = v.batch;
  const update = () => { if (view === v) drawSheet() };
  update();
  try {
    for (const step of batch.steps) {
      if ((onlyKind && step.kind !== onlyKind) || step.status === 'done') continue;
      if (!currentImport(v)) return;
      const data = step.payload;
      const state = confirmedState;
      if (step.kind === 'store' && !hasStoreOps(state)) {
        step.status = 'failed'; step.message = '尚未送出。請先重新讀取店務。'; continue;
      }
      if (step.kind === 'events') {
        const {date, name} = data.importEvent;
        if (!state.admin && (state.events || []).some(e => e.date === date && e.name === name)) {
          step.status = 'done'; step.message = '同日已有同名活動，已略過。'; continue;
        }
        if (!state.admin) { step.status = 'failed'; step.message = '尚未匯入。'; continue }
        const reason = Array.from(name).length > 40 ? '活動名稱超過 40 字，請縮短再匯入。' : '';
        if (reason) { step.status = 'failed'; step.message = '尚未新增。'+reason; continue }
      }
      step.status = 'sending'; step.message = '送出中…'; step.needsReview = false; update();
      let reason = '', unknown = true, latest = null, result;
      const ok = await api(step.action, data, null, (message, ambiguous, detail) => {
        reason = message; unknown = ambiguous || /結果待確認/.test(message);
        if (step.kind === 'store' && detail) {
          try {
            const conflict = JSON.parse(detail);
            if (conflict.month === batch.month && Number.isSafeInteger(conflict.latest?.rev)) latest = conflict.latest;
          } catch {}
        }
      }, (_, response) => { result = response }, false); // 各分項的成功回條由整批匯入結果統一顯示。
      if (!currentImport(v)) return;
      const receipt = result?.importResult, eventResult = result?.importEventResult;
      const verified = step.kind === 'roster' ? receipt?.month === batch.month && Number.isInteger(receipt.count) :
        step.kind === 'events' ? ['added','present','processed'].includes(eventResult) : true;
      if (ok && verified) {
        step.status = 'done';
        step.message = step.kind === 'roster' ? '已匯入 '+receipt.count+' 班。' :
          step.kind === 'store' ? '已匯入'+Object.keys(data.groups).map(k => storeImportLabels[k]).join('、')+'。'+
            (result?.store?.cleaningReminders > 0 ? '已歸檔 '+result.store.cleaningReminders+' 筆清潔提醒。' : '') :
          ({added:'已新增活動。',present:'同日已有同名活動，已略過。',processed:'已確認上次送出完成。'})[eventResult];
      } else if (latest && Object.entries(data.groups).every(([k,val]) =>
        RosterImport.storeSame(k === 'rules' ? '' : k, val, latest[k]))) {
        step.status = 'done'; step.message = '已核對最新店務，內容與送出的資料相同。';
      } else {
        step.status = 'failed';
        step.latest = latest;
        step.needsReview = !unknown && (step.kind === 'store' || step.kind === 'roster');
        step.message = (unknown ? '尚未確認是否成功。' : '未匯入。') + (reason || '請重新讀取後確認。');
      }
      update();
    }
  } finally {
    v.sending = false;
    if (currentImport(v)) {
      render(); update();
      const remaining = batch.steps.filter(s => s.status === 'failed');
      const events = remaining.filter(s => s.kind === 'events').length;
      if (events) {
        const roster = batch.steps.find(s => s.kind === 'roster');
        const prefix = roster ? (roster.status === 'done' ? '班表已匯入，' : '班表待補，') : '';
        toast(prefix + events + ' 場活動待補');
      } else if (view !== v) toast('匯入結果已送回，請在管理頁查看。');
      else if (!remaining.length && !v.storeError) toast('已處理完成');
    }
  }
}

async function submitRoster(v, payload) {
  if (view !== v || v.sending || !canImportRoster()) return;
  if (v.t === 'rosterImport' && v.workbook && hasStoreOps(v.base) !== hasStoreOps(confirmedState)) {
    toast('店務狀態已變更，請重新核對這份班表。');
    return readRosterSource(v, null, v.sheetName);
  }
  if (v.t === 'rosterImport' && (payload.storePatch || (v.workbook && (hasStoreOps(confirmedState) || v.storeError)))) {
    if (payload.storePatch && !hasStoreOps(confirmedState)) { toast('請重新讀取班表，再核對店務。'); return }
    const {month, op, changes} = payload, {groups, ...storeVersion} = payload.storePatch || {groups:{}};
    const {events = [], ...store} = groups, steps = [];
    if (changes.length) steps.push({kind:'roster', action:'importRoster', payload:{month, op, changes}});
    if (Object.keys(store).length) {
      const selectedRows = selectedStoreRows(v.storeDraft);
      steps.push({kind:'store', action:'editStoreOps', selectedRows, payload:{month, ...storeVersion, groups:store}});
    }
    for (const {date, name} of events) {
      const action = v.base?.eventCategoryProtocol === 1 ? 'addCategorizedEvent' : 'addEvent';
      steps.push({kind:'events', action, payload:{importEvent:{date,name}, op:opId()}});
    }
    v.batch = {month, owner:confirmedState.wishScope || me, steps};
    batchResult = v;
    return runImportParts(v);
  }
  const previewed = typeof payload.confirmStoreStamp === 'string';
  const action = {
    rosterImport:'importRoster',
    rosterUndo:previewed ? 'confirmUndoImportRoster' : 'undoImportRoster',
    rosterDelete:'deleteMonthRoster',
    rosterRestore:previewed ? 'confirmRestoreMonthRoster' : 'restoreMonthRoster'
  }[v.t];
  const importing = v.t === 'rosterImport', deleting = action === 'deleteMonthRoster';
  if (!action || ((deleting || v.t === 'rosterRestore') && !canManageMonths())) return;
  const checkingPrevious = v.attempt === payload;
  v.attempt = payload; v.sending = true; v.error = ''; rosterRetry = v;
  drawSheet();
  let uncertain = false, result;
  const failure = (reason, unknown) => {
    v.error = reason;
    uncertain = unknown || (checkingPrevious && previewed && /後台已切換|不認得的動作/.test(reason));
  };
  const success = (_, state) => { result = state.importResult };
  // 保留重試的操作編號，畫面在後端確認後才更新。
  const edit = importing ? { action, key: 'roster/' + payload.op, extra: payload } : null;
  if (edit) { pendingQuick.add(edit); projectQuick() }
  render();
  const ok = await api(action, payload, edit, failure, success);
  v.sending = false;
  if (!canImportRoster() || rosterRetry !== v) return;
  if (ok && result) {
    v.result = result;
    if (view === v) rosterRetry = null;
    if (deleting && view === v) {
      showRosterMonth(result.month);
      toast('已刪除 ' + monthTitle(result.month) + '班表，共 ' + result.count + ' 班');
      return;
    }
    // 結果面板已經寫出班數；面板被關掉時才用提示，避免提示壓在面板標題上。
    if (view !== v) toast((deleting ? '已刪除 ' : importing ? '已匯入 ' : '已還原 ') + result.count + ' 班');
  } else if (!uncertain && !ok) {
    // 後端已明確拒絕；用回讀的班表重算，讓排班人員看過最新差異再勾選。
    v.attempt = null; rosterRetry = null;
    if (v.requiresReversalPreview || S.rosterReversalPreview) v.reversalPreview = null;
    if (importing) {
      v.base = confirmedState; v.picks.clear();
      if (v.storeDraft) rosterMonth(v, v.month);
    }
    if (deleting) {
      v.preview = null; v.confirming = false;
      if (view === v && Array.isArray(S.myShiftKeys) && /已變更|重新預覽再確認/.test(v.error)) {
        await previewMonth(v, v.month, true);
        return;
      }
    }
  }
  if (edit) quickIssues.delete(edit.key);
  render();
  if (view === v) { drawSheet(); $('sb').scrollTop = 0 }
}

function swapPairIssue(a, b, to) {
  const detail = k => '（' + (k === a ? '你' : to) + '的 ' + swapShiftLabel(k) + '）';
  const oldName = '這班使用曾解除綁定的舊姓名，請排班人員核對後改班';
  // 與 request 相同次序，先核對兩邊班主，再檢查截止與申請狀態。
  if (a && roster()[a] === me && (S.swapUnconfirmedShifts?.includes(a) || !isMyShift(a))) return oldName + detail(a);
  if (b && roster()[b] !== to) return '這一班已經換人了，請重新選班' + detail(b);
  if (a && (roster()[a] !== me || !isMyShift(a))) return '班表已變更，請重新選班' + detail(a);
  if (b && (to === me || a === b)) return '班表已變更，請重新選班。請選另一位同事的班';
  if (a && b && clash(me, a, b)) return oldName + detail(b);
  if (a && b && clash(to, b, a)) return oldName + detail(a);
  const ended = a && shiftEnded(a) ? a : b && shiftEnded(b) ? b : '';
  if (ended) return '這班已經結束，請重新選班' + detail(ended) + (publishedShiftEnded(ended) ? '' : '（已過系統換班截止時間）');
  const pending = a && waiting(a) ? a : b && waiting(b) ? b : '';
  if (pending) return '這一班正在申請中' + detail(pending);
  // v37 可先指出收件人在 accept 時會遇到的班主核對。
  if (b && S.swapUnconfirmedShifts?.includes(b)) return oldName + detail(b);
  return '';
}

function swapDraftIssue(v, targets) {
  if (verificationPending || document.body.classList.contains('stale')) return '請等班表更新後再換班';
  if (!v.to) return '請先選同事';
  if (!v.a) return '請選你要拿來交換的班';
  if (v.b) return swapPairIssue(v.a, v.b, v.to);
  const mine = swapPairIssue(v.a, '', v.to);
  if (mine) return mine;
  if (!targets.length) return '已排的班表裡，對方沒有可以跟你換的班';
  const upcoming = targets.filter(k => !shiftEnded(k));
  if (!upcoming.length) {
    const last = targets[targets.length - 1];
    return '已排的班表裡，對方沒有可以跟你換的班。' + swapPairIssue('', last, v.to);
  }
  if (upcoming.every(k => swapPairIssue(v.a, k, v.to)))
    return '已排的班表裡，對方沒有可以跟你換的班。' + swapPairIssue(v.a, upcoming[0], v.to);
  return v.free ? '' : '請選對方的班，或讓他自己挑一班';
}

function swapOptions(select, options, value) {
  // 背景讀回相同的班表時保留原有選項，避免打斷手機正在使用的原生選單。
  if (select.options.length !== options.length || options.some(([key, title, blocked], i) => {
    const option = select.options[i];
    return option.value !== key || option.textContent !== title || option.disabled !== !!blocked;
  })) {
    select.replaceChildren(...options.map(([key, title, blocked]) => {
      const option = el('option', '', title); option.value = key; option.disabled = !!blocked; return option;
    }));
  }
  if (select.value !== value) select.value = value;
}

function drawSwapForm(sb, v, head) {
  const fixed = v.t === 'offer' || (v.t === 'confirm' && !!v.b);
  if (v.t === 'pick') v.a ??= v.k;
  if (fixed) { v.b ||= v.k; v.to ||= shiftOwner(v.b) }
  if (v.t === 'confirm' && !v.b) v.free = true;
  head('發起換班');
  const form = el('div', 'swap-form');
  const section = title => {
    const group = el('section', 'swap-step'); group.append(el('h4', '', title)); form.append(group); return group;
  };
  const choose = (group, label, id, change) => {
    const select = el('select', 'community-select'); select.id = id;
    select.onchange = () => { v.error = ''; change(select.value); refresh() };
    group.append(field(label, select)); return select;
  };
  let peer, target, free;
  if (fixed) {
    const summary = el('div', 'swap-fixed');
    summary.append(el('span', '', '你想換的班'), el('b', '', v.to + ' ' + swapShiftLabel(v.b)), el('span', '', hours(v.b)));
    form.append(summary);
  } else {
    const group = section('① 我要換誰的哪一班');
    peer = choose(group, '同事', 'swap-peer', to => { v.to = to; v.b = ''; v.free = false });
    target = choose(group, '對方的班', 'swap-target', key => { v.free = key === 'free'; v.b = v.free ? '' : key });
    free = el('button', 'swap-free', '不指定，讓他自己挑一班'); free.id = 'swap-free';
    free.onclick = () => { v.error = ''; v.free = true; v.b = ''; refresh() };
    group.append(free);
  }
  const ownGroup = section('② 我用哪一班跟他換');
  const own = choose(ownGroup, '我的班', 'swap-own', key => { v.a = key });
  const confirm = section('③ 確認');
  const preview = el('p', 'swap-preview'); preview.id = 'swap-preview'; preview.setAttribute('aria-live', 'polite');
  const reason = el('p', 'swap-reason'); reason.id = 'swap-reason'; reason.setAttribute('role', 'status');
  const note = input('text'); note.id = 'swap-note'; note.value = v.note || '';
  const saveNote = () => { note.value = Array.from(note.value).slice(0, 30).join(''); v.note = note.value };
  note.oninput = e => { if (!e.isComposing) saveNote() }; note.oncompositionend = saveNote;
  const submit = communityButton('送出申請', () => submitSwap(v, note)); submit.id = 'swap-submit';
  submit.setAttribute('aria-describedby', reason.id);
  confirm.append(preview, reason, field('留言（選填，最多 30 字）', note), submit);
  sb.append(form);

  function refresh() {
    const keys = rosterKeys(), targets = keys.filter(k => shiftOwner(k) === v.to);
    const mine = myKeys().slice().sort();
    const selectableMine = mine.filter(k => !swapPairIssue(k, '', v.to));
    const readOnly = verificationPending || document.body.classList.contains('stale');
    const frozen = !!v.attempt || readOnly;
    const describe = k => swapShiftLabel(k) + '　' + hours(k);
    if (peer) {
      const people = new Set(keys.map(shiftOwner).filter(name => name && name !== me));
      if (v.to) people.add(v.to);
      swapOptions(peer, [['', '選擇同事'], ...[...people].map(name => [name, name])], v.to || '');
      const choices = [['', '選擇對方的班']];
      const upcoming = targets.filter(k => !shiftEnded(k) || k === v.b);
      if (v.b && !upcoming.includes(v.b)) upcoming.push(v.b); // 保留剛被改派的班，顯示原因。
      for (const k of upcoming) {
        const compatible = selectableMine.some(a => !swapPairIssue(a, k, v.to));
        const issue = swapPairIssue(v.a || selectableMine[0], k, v.to);
        const hint = compatible ? (issue ? '改選你的班可換' : '') : issue || '目前沒有自己的班可交換';
        choices.push([k, describe(k) + (hint ? ' · ' + hint : ''), !compatible]);
      }
      const canPick = choices.some(([key,,blocked]) => key && !blocked);
      if (v.free) choices.push(['free', '由對方挑班', !canPick]);
      swapOptions(target, choices, v.free ? 'free' : v.b || '');
      peer.disabled = frozen || !people.size;
      target.disabled = frozen || !v.to;
      free.disabled = frozen || !v.to || !canPick;
      free.setAttribute('aria-pressed', String(!!v.free));
    }
    const ownOptions = [['', '選擇我的班']];
    const upcomingMine = mine.filter(k => !shiftEnded(k) || k === v.a);
    if (v.a && !upcomingMine.includes(v.a)) upcomingMine.push(v.a);
    for (const k of upcomingMine) {
      const issue = swapPairIssue(k, v.b, v.to);
      ownOptions.push([k, describe(k) + (issue ? ' · ' + issue : ''), !!issue]);
    }
    swapOptions(own, ownOptions, v.a || '');
    own.disabled = frozen;
    const issue = swapDraftIssue(v, targets);
    let guidance = issue;
    if (!v.a && !selectableMine.length) {
      const k = upcomingMine[0] || mine[mine.length - 1];
      guidance = k ? swapPairIssue(k, v.b, v.to) : '你目前沒有已排定的班可交換';
    } else if (v.b && v.a && issue && selectableMine.some(a => !swapPairIssue(a, v.b, v.to))) {
      guidance += '，請改選你的班';
    } else if (v.free && v.a && issue && !free.disabled) {
      guidance += '，請改選你的班';
    } else if (v.b && !v.a && selectableMine.length && selectableMine.every(a => swapPairIssue(a, v.b, v.to))) {
      guidance = swapPairIssue(selectableMine[0], v.b, v.to);
    } else if (peer && !v.to && peer.options.length < 2) guidance = '班表裡目前沒有其他同事的班';
    preview.textContent = v.a && v.b ? swapPairText('你', v.a, v.to, v.b) :
      v.a && v.free ? '你給出 ' + swapShiftLabel(v.a) + '，由' + v.to + '挑一班跟你換' : '';
    preview.hidden = !preview.textContent;
    reason.textContent = v.error || guidance; reason.hidden = !reason.textContent;
    submit.disabled = readOnly || !!v.sending || (!v.attempt && !!issue);
    submit.textContent = v.sending ? '送出中…' : v.attempt ? '確認上次送出' : '送出申請';
    note.disabled = frozen;
  }
  v.swapForm = form; v.refreshSwapForm = refresh; refresh();
}

async function submitSwap(v, note) {
  if (v.sending || view !== v || verificationPending || document.body.classList.contains('stale')) return;
  if (!v.attempt) {
    const issue = swapDraftIssue(v, rosterKeys().filter(k => shiftOwner(k) === v.to));
    if (issue) { v.error = issue; v.refreshSwapForm(); return }
    const extra = { a: v.a, to: v.to, op: opId() };
    if (v.b) extra.b = v.b;
    if (note.value.trim()) extra.note = Array.from(note.value.trim()).slice(0, 30).join("");
    v.attempt = extra;
  }
  const extra = v.attempt;
  v.sending = true; v.error = ''; v.refreshSwapForm();
  let createdId, uncertain = false, reason;
  const result = await api("request", extra, null, (message, unknown) => { reason = message; uncertain = unknown }, id => { createdId = id });
  v.sending = false;
  if (view !== v) return;
  if (!result) {
    if (!uncertain) v.attempt = null;
    v.error = (reason || '送出結果未確認') + (uncertain ? '，請再確認一次' : '');
    v.refreshSwapForm(); return;
  }
  // 正式後端提供 createdId；舊版回應只帶班表。每班唯一的待回覆申請可精確對回這次送出的兩人與班別。
  if (!createdId) {
    const matches = S.reqs.filter(r => myParty(r, 'from') && r.to === extra.to && r.a === extra.a &&
      (r.b || "") === (extra.b || "") && r.state === "wait");
    if (matches.length === 1) createdId = matches[0].id;
  }
  if (createdId) open({ t: "swap", id: createdId, justSent: true });
  else { histOpen = true; close(); toast("申請已送出，請在換班紀錄查看最新狀態") }
}

function drawCoverForm(sb, v, head) {
  if (!canRequestCover(v.k) && !v.attempt) { head('這班暫時不能找代班', noSwapReason(v.k, [], me)); return }
  head('找代班', '有人接手後，班表就會更新。3 天內沒人接會自動取消。');
  const form = el('section','cover-form'), slot = el('div','group');
  slot.append(shiftRow(v.k)); form.append(slot); sb.append(form);
  const enhanced = S.orderWorkflowProtocol === 1;
  const selected = new Set(), scope = el('div','cover-scope'), targets = el('div','cover-targets');
  const selection = el('p','cover-selection');
  selection.setAttribute('role','status');
  const originalStamps = new Map();
  const reloadTargets = textLink('重新選擇同事', async () => {
    if (v.sending || v.attempt || v.reloading) return;
    v.reloading = true; refresh();
    const ok = await api('state');
    if (view !== v) return;
    v.reloading = false;
    if (ok) { selected.clear(); v.error = ''; fillTargets() }
    else v.error = '名單尚未更新，請再按一次重新選擇同事。';
    refresh();
  });
  let specific = false;
  const note = communityInput('area','徵代班附言',100,''); note.rows = 2;
  const error = el('p','detail-caption'), submit = el('button','btn','送出');
  error.setAttribute('role','status');
  if (enhanced) {
    scope.setAttribute('role','group'); scope.setAttribute('aria-label','詢問對象');
    targets.setAttribute('role','group'); targets.setAttribute('aria-label','指定同事');
    for (const [restricted,label] of [[false,'開放給所有人'],[true,'指定問某幾位']]) {
      const button = el('button','',label);
      button.onclick = () => { specific = restricted; v.error = ''; refresh() }; scope.append(button);
    }
    fillTargets();
    form.append(scope,targets,selection,reloadTargets,field('留一句話（選填）',note));
  }
  // 畫面上每個名字綁定這次開啟名單時的帳號版本。重新載入後必須親自重選。
  function fillTargets() {
    originalStamps.clear(); targets.replaceChildren();
    for (const name of (S.coverCandidates || []).filter(n => n !== me)) {
      const stamp = S.coverCandidateStamps?.[name];
      if (typeof stamp === 'string' && stamp) originalStamps.set(name,stamp);
      const button = el('button','',name);
      button.onclick = () => { if (selected.has(name)) selected.delete(name); else selected.add(name); refresh() };
      button.dataset.name = name; targets.append(button);
    }
  }
  function refresh() {
    const frozen = !!v.attempt || !!v.sending || !!v.reloading, blocked = verificationPending || document.body.classList.contains('stale');
    const changedTargets = specific && [...selected].some(name =>
      !originalStamps.has(name) || originalStamps.get(name) !== S.coverCandidateStamps?.[name] || !S.coverCandidates?.includes(name));
    const needsReselect = specific && (changedTargets || /重新選擇同事/.test(v.error || ''));
    let issue = '';
    if (enhanced !== (S.orderWorkflowProtocol === 1)) issue = '功能版本已更新，請關閉後重新開啟。';
    else if (!v.attempt && !canRequestCover(v.k)) issue = '這班已經換人或正在申請中。';
    else if (specific && !selected.size) issue = '請選至少一位同事。';
    else if (needsReselect && !v.attempt) issue = '受邀同事的綁定已變更，請重新選擇同事。';
    [...scope.children].forEach((b,i) => { b.setAttribute('aria-pressed',String(Boolean(i) === specific)); b.disabled = frozen });
    targets.hidden = !specific;
    selection.hidden = !specific || !selected.size;
    selection.textContent = selection.hidden ? '' : '已選 ' + selected.size + ' 位：' + [...selected].join('、');
    reloadTargets.hidden = !needsReselect || !!v.attempt; reloadTargets.disabled = frozen;
    [...targets.children].forEach(b => { b.setAttribute('aria-pressed',String(selected.has(b.dataset.name))); b.disabled = frozen });
    note.disabled = frozen;
    error.textContent = v.error || issue; error.hidden = !error.textContent;
    submit.disabled = blocked || !!issue || !!v.sending || !!v.reloading;
    submit.textContent = v.sending ? '送出中…' : v.attempt ? '確認上次送出' : '送出';
  }
  submit.onclick = async () => {
    refresh();
    if (submit.disabled || v.sending) return;
    if (!v.attempt) {
      const names = specific ? [...selected] : [];
      const coverRequest = {k:v.k, targets:names, note:note.value.trim()};
      if (names.length) coverRequest.targetStamps = Object.fromEntries(names.map(name => [name,originalStamps.get(name)]));
      const data = enhanced ? {coverRequest} : {k:v.k};
      v.attempt = {...data,op:opId()};
    }
    v.sending = true; v.error = ''; refresh();
    let id, unknown = false;
    const ok = await api('post',v.attempt,null,(reason,uncertain) => { v.error = reason; unknown = uncertain },created => { id = created });
    v.sending = false;
    if (view !== v) return;
    if (!ok) { if (!unknown) v.attempt = null; refresh(); return }
    if (!id) id = S.covers.find(c => c.k === v.k && c.state === 'open' && myParty(c,'from'))?.id;
    if (id && enhanced) open({t:'cover', id, justSent:true});
    else { histOpen = true; close(); toast('已送出徵代班') }
  };
  form.append(error,submit); v.coverForm = form; v.refreshCoverForm = refresh; refresh();
}
function appendCoverDeclines(host, c) {
  if (c.declinedBy?.length) host.append(el('p','cover-message','沒辦法：' + c.declinedBy.join('、')));
}
function shiftReplyButton(action, record, origin) {
  return act(action === 'declineCover' ? '沒辦法' : '撤回',
    () => open({t:'shiftReply',action,id:record.id,origin}), true);
}
function drawShiftReply(sb, v, head) {
  const swap = v.action === 'withdraw', decline = v.action === 'declineCover';
  const record = (swap ? S.reqs : S.covers).find(r => r.id === v.id);
  if (!record || record.state !== (swap ? 'wait' : 'open') ||
      (decline ? !record.targets?.length || record.didDecline || myParty(record,'from') : !myParty(record,'from'))) {
    head('這筆邀請已更新', '請回班表查看最新回覆。'); return;
  }
  head(decline ? '回覆這班沒辦法？' : swap ? '撤回換班申請？' : '撤回徵代班？',
    decline ? record.from + ' 會看到你的回覆。' : '撤回後，這筆邀請就會結束。');
  sb.append(swap ? swapSummary(record) : main(full(record.k,true),hours(record.k)));
  const buttons = el('div','btns');
  buttons.append(communityButton('再想想', () => v.origin ? open(v.origin) : close(), 'gray'),
    communityButton(decline ? '確定回覆' : '確定撤回', () => send(v.action,{id:record.id},decline ? '已回覆沒辦法' : '已撤回')));
  sb.append(buttons);
}
function renderSentInvitations() {
  const host = $('sentInvites');
  host.replaceChildren();
  for (const r of S.reqs.filter(r => r.state === 'wait' && myParty(r,'from'))) {
    const card = row('sent-invite',[swapSummary(r),shiftReplyButton('withdraw',r)]);
    host.append(card);
  }
  for (const c of S.covers.filter(c => c.state === 'open' && myParty(c,'from'))) {
    const info = main('找人代班',full(c.k,true) + '・' + (c.targets?.join('、') || '等同事接班'));
    appendCoverDeclines(info,c);
    host.append(row('sent-invite',[info,shiftReplyButton('unpost',c)]));
  }
  $('sentInviteSec').hidden = !host.childElementCount;
}
function drawCoverDetail(sb, v, head) {
  const c = (S.covers || []).find(row => row.id === v.id);
  if (!c) { head('找不到這筆徵代班','請確認連結與受邀身分。'); return }
  const mine = myParty(c,'from');
  const available = c.state === 'open' && !shiftEnded(c.k) && recordOwnerMatches(c.k,c.from);
  head(v.justSent && available ? '徵代班已送出' : '徵代班', available && !c.didDecline ? '等候同事接班' : c.state === 'taken' ? '已有人代班' : shiftRecordStatus(c));
  const card = el('section','cover-card');
  card.append(el('h3','',full(c.k,true)),el('p','',hours(c.k)),
    el('p','cover-from',c.from + '在找人代班'));
  if (c.note) card.append(el('p','cover-message',c.note));
  if (c.targets?.length) card.append(el('p','cover-audience','指定詢問：' + c.targets.join('、')));
  if (c.state === 'taken') card.append(el('b','cover-result','已有人代班' + (c.by ? '・' + c.by + ' 接手' : '')));
  appendCoverDeclines(card,c);
  if (c.didDecline && c.state !== 'no' && c.state !== 'open') card.append(el('p','cover-message','你已回覆沒辦法'));
  sb.append(card);
  if (c.state === 'taken' && c.resultId) {
    sb.append(communityButton('查看代班結果', () => open({t:'result', id:c.resultId})));
  } else if (available && mine && S.orderWorkflowProtocol === 1) {
    const share = el('div','cover-share');
    for (const [individual,label] of [[false,'分享到群組'],[true,'傳給同事']]) {
      const btn = el('button','share-action',label);
      btn.onclick = () => {
        const current = S.covers.find(row => row.id === c.id && row.state === 'open' && myParty(row,'from'));
        if (current && !verificationPending && !document.body.classList.contains('stale')) return shareRecord('cover',current,individual);
        toast('徵代班狀態已更新，請重新開啟');
      };
      waitForLine(btn); share.append(btn);
    }
    sb.append(share,shiftReplyButton('unpost',c,v));
  } else if (available && !mine && !c.didDecline) {
    const take = communityButton('我來代',() => open({t:'take',id:c.id,c,fromCard:true}));
    take.disabled = !canCover(me,c.k);
    sb.append(take);
    if (c.targets?.length) sb.append(shiftReplyButton('declineCover',c,v));
    if (take.disabled) sb.append(el('p','detail-caption','請先確認這一班的班主身分。'));
  }
}

function shiftResultById(id) {
  if (!validSharedId(id) || !S) return null;
  if (S.shiftResult?.id === id) return S.shiftResult;
  if (S.claimResult?.id === id) return S.claimResult;
  const claim = S.claimHistory?.find(row => row.id === id);
  if (claim) return claim;
  const swap = S.reqs.find(r => r.resultId === id && r.state === 'ok');
  if (swap) return {id, kind:'swap', a:swap.a, b:swap.b, from:swap.from, to:swap.to, doubleShifts:swap.doubleShifts};
  const cover = S.covers.find(c => c.resultId === id && c.state === 'taken');
  if (cover) return {id, kind:'cover', k:cover.k, from:cover.from, by:cover.by, doubleShifts:cover.doubleShifts};
  return null;
}

function completedDoubleShift(action, id) {
  const rows = action === 'accept' ? S.reqs : action === 'take' ? S.covers : [];
  const record = rows.find(row => row.id === id && row.resultId && row.doubleShifts?.length);
  return record && {t:'result', id:record.resultId};
}

// 班主和日期取自成立時的紀錄。之後其中一班再換手，舊卡仍指向當時那一筆。
function shiftResultDetails(record) {
  if (!record) return null;
  const title = {swap:'已換班', cover:'已接手代班', claim:'已認領空班'}[record.kind];
  if (!title) return null;
  const shifts = record.kind === 'swap' ? [{k:record.a, by:record.to}, {k:record.b, by:record.from}] : [{k:record.k, by:record.by}];
  if (Array.isArray(record.doubleShifts)) shifts.push(...record.doubleShifts);
  if (shifts.some(s => !s || !shareShift(s.k) || typeof s.by !== 'string' || !s.by)) return null;
  shifts.sort((a,b) => a.k.localeCompare(b.k));
  return {title, shifts};
}

function drawShiftResult(sb, v, head) {
  const record = shiftResultById(v.id), details = shiftResultDetails(record);
  if (!details) { head('找不到這筆班務紀錄', '請向分享的人確認連結。'); return }
  head(details.title, record.kind === 'cover' ? '原班主：' + record.from : '');
  const list = el('div','group');
  for (const {k,by} of details.shifts) list.append(row('day-shift', [shiftIcon(parts(k).s), main(by, swapShiftLabel(k, true))]));
  const actions = el('div','cover-share');
  for (const [individual, label] of [[false,'分享到群組'], [true,'傳給同事']]) {
    const button = el('button','share-action');
    button.append(icon('share','s'), el('span','',label));
    button.onclick = () => {
      const current = shiftResultById(v.id);
      if (current && !verificationPending && !document.body.classList.contains('stale')) return shareRecord('result', current, individual);
      toast('請重新開啟這筆班務紀錄');
    };
    waitForLine(button); actions.append(button);
  }
  sb.append(list, actions);
}

function syncSwapReplyButtons() {
  const locked = busy || document.body.classList.contains("stale");
  document.querySelectorAll(".swap-reply-actions button").forEach(button => {
    button.disabled = locked || button.dataset.unavailable === 'true';
    if (button.classList.contains("confirm-decline")) button.textContent = busy && view?.sending ? "送出中…" : "確定";
  });
}

function drawSwap(sb, v, head) {
  const r = S.reqs.find(x => x.id === v.id && (myParty(x, 'from') || myParty(x, 'to')));
  if (!r) { head("找不到這筆換班申請", "請回班表查看換班紀錄。"); return }
  const pending = r.state === "wait", recipient = myParty(r, 'to');
  const askDecline = () => {
    v.replyScroll = sb.scrollTop;
    v.confirmDecline = true;
    drawSheet();
    sb.querySelector('button')?.focus({preventScroll:true});
  };
  const cancelDecline = () => {
    if (v.replyScroll === undefined) { close(); return }
    v.confirmDecline = false;
    drawSheet();
    sb.scrollTop = v.replyScroll;
    sb.querySelector('.ask-decline')?.focus({preventScroll:true});
  };
  const decline = () => send("decline", { id: r.id }, "已回覆不方便");
  if (v.confirmDecline && pending && recipient) {
    head("回覆 " + r.from + " 不方便？");
    const buttons = el("div", "btns swap-reply-actions");
    buttons.append(communityButton("再想想", cancelDecline, "gray"), communityButton("確定", decline, "confirm-decline"));
    sb.append(buttons);
    return;
  }
  if (pending && recipient && !r.b) {
    const keys = swapChoices(r);
    if (v.b && keys.includes(v.b)) {
      head("確認換班", "確定後，班表會立即更新。");
      const card = el("div", "card"); card.append(pair({ from: "你", a: v.b, to: r.from, b: r.a }));
      sb.append(card);
      const doubleShiftConfirmed = appendDoubleShiftNotice(sb,r.a,v.b);
      const buttons = el("div", "btns"); buttons.append(
        communityButton("重選", () => open({ t: "swap", id: r.id }), "gray"),
        communityButton("確定換班", () => send("accept", {id:r.id, b:v.b, doubleShiftConfirmed}, "已換班")));
      sb.append(buttons); return;
    }
    head(r.from + "想用 " + full(r.a) + " 跟你換班", keys.length ? "挑你要給他的一班，可跨月選擇。" : recipientReason(r));
    appendSwapNote(sb, r);
    if (keys.length) {
      const list = el("div", "group");
      keys.forEach(k => list.append(row("", [shiftIcon(parts(k).s), main(full(k), hours(k)), chev()], () => open({ t: "swap", id: r.id, b: k }))));
      sb.append(list);
    }
    sb.append(communityButton("不方便", askDecline, "gray ask-decline")); return;
  }
  const title = recipient && pending ? "回覆換班邀請" : v.justSent && pending ? "已送出換班申請" : "換班申請";
  head(title, pending && recipient ? "同意後，兩人的班表會立即更新。" : shiftRecordStatus(r));
  const card = el("div", "card"); card.append(recipient && pending ? inboxSwapSummary(r) : swapSummary(r)); appendSwapNote(card, r); sb.append(card);
  if (!pending) {
    if (r.resultId && r.state === 'ok') sb.append(communityButton('查看換班結果', () => open({t:'result', id:r.resultId})));
    return;
  }
  if (recipient) {
    const buttons = el("div", "btns"); buttons.append(communityButton("不方便", askDecline, "gray ask-decline"));
    if (canAcceptFixed(r)) {
      const doubleShiftConfirmed = appendDoubleShiftNotice(sb,r.a,r.b);
      buttons.append(communityButton(doubleShiftConfirmed ? "確定換班" : "同意換班", () => send("accept", {id:r.id, doubleShiftConfirmed}, "已換班")));
    }
    else sb.append(el("p", "meta", "原定班次已換人、結束或有其他申請。"));
    sb.append(buttons);
  } else {
    const share = recordShareButton("swap", r.id); if (share) sb.append(share);
    sb.append(shiftReplyButton('withdraw',r,v));
  }
}

/* ---------- 投票區 ---------- */
let communityHistory = false;
const communityViews = ['addPoll', 'addOrder', 'poll', 'order', 'orderEdit', 'copyOrder'];
const communityClock = new Intl.DateTimeFormat('en-GB', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Taipei'
});
function communityTime(x) {
  if (x.closed) return '已截止';
  if (!x.until) return '由發起人截止';
  const end = new Date(x.until);
  if (!Number.isFinite(end.getTime())) return '截止時間待確認';
  const {year, month, day, hour, minute} = Object.fromEntries(communityClock.formatToParts(end).map(p => [p.type,p.value]));
  const dateKey = [year, month, day].join('-'), today = todayStr();
  const tomorrow = new Date(now() + DAY + 8 * 3600000).toISOString().slice(0, 10);
  const date = dateKey === today ? '今天' : dateKey === tomorrow ? '明天' :
    (year === today.slice(0, 4) ? '' : year + '/') + Number(month) + '/' + Number(day);
  return date + ' ' + hour + ':' + minute + ' 截止';
}
function communityButton(text, fn, cls) { const b = el('button', 'btn' + (cls ? ' ' + cls : ''), text); b.onclick = fn; return b }

function communityCard({ x, t, done }) {
  const poll = t === 'poll';
  const card = el('button', 'ccard ' + t + (x.closed ? ' ended' : done ? '' : ' todo'));
  card.setAttribute('data-community-key', t + '/' + x.id);
  const kind = el('span', 'ccard-kind');
  kind.append(icon(poll ? 'poll' : 'meal'), el('span', '', poll ? '投票' : '點餐'));
  const top = el('div', 'ccard-top');
  top.append(kind, el('span', 'ccard-time', communityTime(x)));

  let status = poll ? '你還沒投' : '你還沒點';
  if (done && poll) {
    const labels = (x.myChoices || []).map(i => x.options[i]?.label).filter(Boolean);
    status = labels.length ? '你投了 ' + labels.join('、') : '你已投票';
  } else if (done) {
    const line = x.lines.find(l => l.name === me);
    status = line ? '你點了 ' + line.quantities.reduce((sum, q) => sum + q, 0) + ' ' + orderUnit(x) : '你已點餐';
  } else if (x.closed) status = poll ? '你沒有投票' : '你沒有點餐';

  if (latestDelivery(t,x.id)) status = '傳送中';
  const foot = el('div', 'ccard-foot');
  const state = el('span', 'ccard-state ' + (done ? 'done' : x.closed ? '' : 'go'), status);
  const participants = el('span', 'ccard-meta', poll ? x.voters + ' 人已投' : x.lines.length + ' 人已點');
  foot.append(state, participants);
  const title = el('div', 'ccard-heading');
  title.append(el('b', 'ccard-title', x.title), chev());
  card.append(top, title, foot);
  card.onclick = () => open({ t, id: x.id });
  return card;
}
function renderCommunity() {
  const page = $('communityList'); if (!page) return;
  const focused = document.activeElement?.getAttribute('data-community-key');
  const create = $('communityCreate'); create.replaceChildren();
  if (S.editor) {
    for (const [t, label] of [['addPoll','發起投票'], ['addOrder','發起點餐']]) {
      const button = el('button', 'cnew');
      button.setAttribute('data-community-key', t);
      button.append(el('span', '', label)); button.onclick = () => open({ t });
      create.append(button);
    }
  }
  const list = (S.polls || []).map(x => ({ x, t: 'poll', done: x.voted }))
    .concat((S.orders || []).map(x => ({ x, t: 'order', done: x.ordered })));
  const live = list.filter(v => !v.x.closed)
    .sort((a, b) => (a.x.until || Infinity) - (b.x.until || Infinity) || b.x.at - a.x.at);
  const past = list.filter(v => v.x.closed).sort((a, b) => b.x.at - a.x.at);
  $('communitySummary').textContent = live.length ? live.length + ' 筆進行中' : '';
  page.replaceChildren();
  if (!live.length) {
    const empty = el('div', 'community-empty');
    empty.append(el('b', '', '目前沒有進行中的投票或點餐'));
    page.append(empty);
  } else {
    for (const done of [false, true]) {
      const records = live.filter(v => Boolean(v.done) === done);
      const group = el('section', 'community-group' + (records.length ? '' : ' is-empty'));
      const label = el('h2', 'community-heading-list', done ? '你已回覆' : '待你回覆');
      label.append(el('small', '', String(records.length)));
      group.append(label);
      if (records.length) {
        const rows = el('div', 'community-rows');
        for (const record of records) rows.append(communityCard(record));
        group.append(rows);
      } else {
        group.append(el('p', 'community-group-empty', done ? '投完票或送出訂單後，會移到這裡。' : '進行中的投票和點餐，你都回覆了。'));
      }
      page.append(group);
    }
  }
  const history = $('communityPast'), toggle = $('communityToggle');
  history.replaceChildren();
  toggle.hidden = !past.length; toggle.className = 'fold' + (communityHistory ? ' on' : '');
  toggle.setAttribute('aria-expanded', String(communityHistory)); toggle.setAttribute('aria-controls', 'communityPast');
  toggle.replaceChildren(el('span', '', '已結束'), el('small', '', past.length + ' 筆'), chev());
  toggle.onclick = () => {
    communityHistory = !communityHistory;
    toggle.classList.toggle('on', communityHistory);
    toggle.setAttribute('aria-expanded', String(communityHistory));
    history.hidden = !communityHistory;
  };
  history.hidden = !past.length || !communityHistory;
  for (const record of past) history.append(communityCard(record));
  if (focused) focusCommunityCard(focused);
}
function focusCommunityCard(key) {
  const cards = $('p-community').querySelectorAll('[data-community-key]');
  const target = Array.from(cards).find(node => node.getAttribute('data-community-key') === key);
  if (target && !target.closest('[hidden]')) target.focus({preventScroll:true});
}
function communityInput(type, label, max, value) {
  const node = input(type, '', max); if (value != null) node.value = value; node.setAttribute('aria-label', label); return node;
}
function communityError(message) { $('ss').textContent = message; toast(message) }
// 只從菜名、選項顯示文字取下標價。數字必須有明確標記，且整段在括號內或名稱結尾。
const menuNumber = /(?:[0-9０-９]{1,3}(?:[,，][0-9０-９]{3})+|[0-9０-９]+)(?:[.．][0-9０-９]+)?/.source;
const menuRange = menuNumber + '(?:\\s*[-～]\\s*' + menuNumber + ')?';
const menuCurrency = /(?:NT[$＄]?|[$＄])\s*/.source;
const menuUnit = /(?:元|塊錢|圓整)/.source;
const menuPrice = '(?:' + [
  menuCurrency + menuRange + '(?:\\s*' + menuUnit + ')?',
  menuNumber + '\\s*' + menuUnit,
  '(?:加價|加|[＋+])\\s*' + menuNumber + '(?:\\s*元)?',
  '(?:單價|售價|特價|原價|價格|價錢)\\s*[:：]?\\s*(?:' + menuCurrency + ')?' + menuRange + '(?:\\s*' + menuUnit + ')?'
].join('|') + ')';
const menuPriceInParens = new RegExp('\\(\\s*' + menuPrice + '\\s*\\)|（\\s*' + menuPrice + '\\s*）', 'iu');
const menuPriceAtEnd = new RegExp(menuPrice + '[\\s，、,／/；;｜|・-]*$', 'iu');
const menuSeparatorsAtEnd = /[\s，、,／/；;｜|・-]+$/u;
function menuItemName(value) {
  if (typeof value !== 'string') return '';
  let name = value;
  for (let match; (match = menuPriceInParens.exec(name));) {
    let left = name.slice(0,match.index), right = name.slice(match.index + match[0].length);
    // 同時清掉只包著這筆標價的外層括號，保留其他註記和原有空括號。
    while ((/\(\s*$/.test(left) && /^\s*\)/.test(right)) || (/（\s*$/.test(left) && /^\s*）/.test(right))) {
      left = left.replace(/[（(]\s*$/, ''); right = right.replace(/^\s*[）)]/, '');
    }
    name = left + right;
  }
  for (;;) {
    const match = menuPriceAtEnd.exec(name);
    if (!match) break;
    const left = name.slice(0,match.index);
    // 帶分數或不完整數字的片段不能只拿掉末段，例如「1/2元」。
    if (/[0-9０-９][/.．，,～-]\s*$|[（(]\s*$/.test(left)) break;
    // 不能把其他幣別的尾段誤作單獨價格，例如 EUR$50 或 USD10元。
    if (/(?:[A-Z]{2,}|[¥￥€£幣币])$/u.test(left) || /(?:USD|EUR|TWD|HKD|RMB|JPY|NTD)\s*$/iu.test(left)) break;
    name = left.replace(menuSeparatorsAtEnd, '');
  }
  return name === value ? value : name.replace(menuSeparatorsAtEnd, '').trim() || value;
}
// 舊菜單以原始品名及選項對應明細。畫面去掉價錢，編輯既有列時仍用同一個資料值。
const originalMenuValues = new WeakMap();
function mealLabels(raw, clean, fallback, max) {
  const names = raw.map((word,i) => clean(word) || fallback + ' ' + (i + 1));
  const used = new Set(), reserved = new Set(names);
  return names.map(name => {
    let label = name;
    if (used.has(label)) {
      let n = 2;
      do {
        const suffix = '（' + n++ + '）';
        label = Array.from(name).slice(0,max - suffix.length).join('') + suffix;
      } while (used.has(label) || reserved.has(label));
    }
    used.add(label); return label;
  });
}
function displayMealGroups(groups, editing) {
  const names = mealLabels(groups.map(g => g.name), menuItemName, '選項', 20);
  return groups.map((g,i) => {
    const visible = {...g, name:names[i], choices:mealLabels(g.choices, menuItemName, '選項', 20)};
    if (editing) originalMenuValues.set(visible,g);
    return visible;
  });
}
function prepareOrderDisplay(state) {
  for (const order of state.orders || []) {
    const names = mealLabels(order.items.map(item => item.name),menuItemName,'品項',80);
    order.items = order.items.map((item,i) => {
      const visible = {...item,name:names[i]};
      if (order.manage) originalMenuValues.set(visible,item);
      return visible;
    });
    if (Array.isArray(order.groups)) order.groups = displayMealGroups(order.groups,order.manage);
  }
  for (const menu of state.recentMenus || []) {
    menu.items = mealLabels(menu.items,menuItemName,'品項',80);
    if (Array.isArray(menu.groups)) menu.groups = displayMealGroups(menu.groups,false);
  }
}
function parseMenu(text) {
  return text.split(/\r\n?|\n/).map(line => line.trim()
    .replace(/^(?:[•●○▪◦·＊*－-]\s*|[（(][0-9０-９]+[)）]\s*|[0-9０-９]+(?:[、)）]|[.．](?![0-9０-９]))\s*)/, '').trim()).filter(Boolean);
}

function fitMealField(node) {
  if (node.tagName !== 'TEXTAREA') return;
  node.style.height = 'auto';
  if (node.scrollHeight) node.style.height = (node.scrollHeight + 2) + 'px';
}
function composerList(poll, changed, editing) {
  const group = el('div', 'group composer-items'), rows = [], limit = poll ? 12 : 100, noun = poll ? '選項' : '品項';
  const labelOf = r => r.node.value.trim();
  const entries = () => rows.filter(r => labelOf(r));
  const values = () => entries().map(labelOf);
  function sync() {
    if (rows.length < limit && rows[rows.length - 1].node.value.trim()) append('');
    const count = values().length;
    rows.forEach(({ node, remove, number, stock, soldOut }, i) => {
      const label = noun + ' ' + (i + 1);
      number.textContent = String(i + 1);
      node.setAttribute('aria-label', label);
      node.placeholder = poll ? (i < 2 ? '填寫選項' : '新增選項') : i === 0 ? '輸入菜名或貼上菜單' : '新增品項';
      remove.hidden = count <= (poll ? 2 : 1) || !node.value.trim() || node.readOnly;
      remove.setAttribute('aria-label', '移除' + label);
      if (stock) {
        stock.hidden = !node.value.trim();
        stock.textContent = soldOut ? '已賣完' : '可供應';
        stock.setAttribute('aria-pressed',String(soldOut));
        stock.setAttribute('aria-label',(node.value.trim() || label) + (soldOut ? '已賣完，恢復供應' : '可供應，標為賣完'));
      }
      fitMealField(node);
    });
    changed();
  }
  function append(value, item, used) {
    const row = el('div', 'row composer-line'), node = communityInput(poll ? 'text' : 'area', noun, 80, value);
    if (!poll) { node.rows = 1; node.readOnly = !!used }
    const number = el('span', 'composer-number'); number.setAttribute('aria-hidden', 'true');
    const remove = el('button', 'composer-remove', '−'), entry = { row, node, remove, number, item };
    rows.push(entry); row.append(number, node, remove); group.append(row);
    if (poll && item?.count > 0) {
      const note = el('small', 'poll-option-lock', '已有人投，不能改');
      note.id = 'poll-option-lock-' + editing.options.indexOf(item);
      node.readOnly = true; node.setAttribute('aria-describedby', note.id);
      row.append(note);
    }
    if (editing && !poll) {
      entry.soldOut = !!item?.soldOut;
      const stock = el('button','stock-switch');
      stock.onclick = () => { entry.soldOut = !entry.soldOut; sync() };
      entry.stock = stock; row.append(stock);
    }
    node.enterKeyHint = 'next';
    node.oninput = sync;
    node.onkeydown = event => {
      if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
      event.preventDefault(); sync();
      const next = rows[rows.indexOf(entry) + 1];
      if (next) next.node.focus();
    };
    remove.onclick = () => {
      const i = rows.indexOf(entry);
      rows.splice(i, 1); group.replaceChildren(...rows.map(r => r.row)); sync();
      rows[Math.min(i, rows.length - 1)].node.focus();
    };
    if (!poll) node.onpaste = event => {
      if (node.readOnly) { event.preventDefault(); return }
      const text = event.clipboardData && event.clipboardData.getData('text/plain');
      if (!text) return;
      const start = node.selectionStart == null ? 0 : node.selectionStart;
      const end = node.selectionEnd == null ? node.value.length : node.selectionEnd;
      event.preventDefault();
      const index = rows.indexOf(entry), pasted = parseMenu(node.value.slice(0, start) + text + node.value.slice(end));
      if (!pasted.length) return;
      const before = rows.slice(0, index).map(r => r.node.value).filter(s => s.trim());
      const after = rows.slice(index + 1).map(r => r.node.value).filter(s => s.trim());
      const names = [...before, ...pasted, ...after];
      if (names.length > limit) { toast('最多 100 道菜，請分段或減少品項'); return }
      if (pasted.some(s => s.length > 80)) { toast('每道菜名最多 80 個字'); return }
      // 其他列保留原有的識別、售罄狀態及適用選項。
      node.value = pasted[0]; const tail = rows.splice(index + 1);
      pasted.slice(1).forEach(word => append(word)); rows.push(...tail);
      while (rows.length > limit && !rows[rows.length - 1].node.value.trim()) rows.pop();
      group.replaceChildren(...rows.map(r => r.row)); sync(); rows[index + pasted.length - 1].node.focus();
    };
  }
  function replace(list) {
    group.replaceChildren(); rows.length = 0;
    list.forEach((value,i) => append(value,poll ? editing?.options[i] : editing?.items[i],editing?.lines?.some(l => l.quantities[i] > 0)));
    while (rows.length < (poll ? 2 : 1)) append('');
    sync();
  }
  replace([]);
  function items() {
    return entries().map(r => {
      let name = labelOf(r);
      if (r.item?.name === r.node.value) name = originalMenuValues.get(r.item)?.name || name;
      return r.soldOut ? {name,soldOut:true} : {name};
    });
  }
  return {group,replace,values,entries,labelOf,items};
}

// r60：發起點餐時設定「每份要選的項目」。後端沒有回能力旗標時整區不出現。
const ORDER_GROUP_PRESETS = [['甜度', ['標準', '八分糖', '半糖', '微糖', '無糖']], ['冰塊', ['多冰', '標準', '微冰', '去冰']]];
function splitChoices(text) { return text.split(/[、，,;；\n]+/).map(s => s.trim()).filter(Boolean) }
function composerGroups(changed) {
  const section = el('section', 'sec composer-groups'), list = el('div', 'composer-group-list');
  const presets = el('div', 'composer-choices composer-group-quick'), rows = [];
  presets.setAttribute('role', 'group'); presets.setAttribute('aria-label', '帶入常用選項');
  section.append(el('h4', null, '每份要選的（選填）'), el('p', 'foot', '例如飲料的甜度、冰塊。同事每點一份就依序選一次。'), presets, list);
  const values = () => rows.map(r => ({ name: r.name.value.trim(), choices: splitChoices(r.choices.value) }));
  function sync() {
    rows.forEach(r => {
      const label = r.name.value.trim() || '這組';
      r.choices.setAttribute('aria-label', label + '的選項');
      r.remove.setAttribute('aria-label', '刪除' + label);
      r.chips.replaceChildren(...splitChoices(r.choices.value).map(c => el('span', null, c)));
      r.choices.style.height = 'auto'; if (r.choices.scrollHeight) r.choices.style.height = r.choices.scrollHeight + 'px';
    });
    const names = values().map(g => g.name);
    Array.from(presets.children).forEach(b => {
      const used = names.includes(b.dataset.preset);
      if (b.dataset.preset) { b.classList.toggle('on', used); b.setAttribute('aria-pressed', String(used)) }
      b.disabled = (b.dataset.preset ? used : false) || rows.length >= 4;
    });
    changed();
  }
  function add(name, choices, focus) {
    if (rows.length >= 4) { toast('最多 4 組'); return }
    const card = el('div', 'group composer-group');
    const nameInput = communityInput('text', '項目名稱', 20, name); nameInput.placeholder = '項目名稱，例如：甜度';
    // 選項一長串在 320 寬會超出輸入框，改用會自動換行、自動長高的多行欄。
    const choiceInput = document.createElement('textarea');
    choiceInput.className = 'composer-group-choices'; choiceInput.rows = 1; choiceInput.maxLength = 200;
    choiceInput.value = choices.join('、'); choiceInput.placeholder = '選項用頓號分開，例如：半糖、無糖';
    choiceInput.enterKeyHint = 'done';
    choiceInput.onkeydown = event => { if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) event.preventDefault() };
    const chips = el('div', 'composer-group-chips'), remove = el('button', 'composer-group-remove', '刪除');
    chips.setAttribute('aria-hidden', 'true');
    const entry = { card, name: nameInput, choices: choiceInput, chips, remove };
    nameInput.oninput = sync; choiceInput.oninput = sync;
    remove.onclick = () => { rows.splice(rows.indexOf(entry), 1); card.remove(); sync() };
    const top = el('div', 'composer-group-top'); top.append(nameInput, remove);
    card.append(top, choiceInput, chips);
    rows.push(entry); list.append(card); sync();
    if (focus) nameInput.focus();
  }
  for (const [name, choices] of ORDER_GROUP_PRESETS) {
    const b = el('button', '', name); b.dataset.preset = name;
    b.setAttribute('aria-label', '帶入' + name + '：' + choices.join('、'));
    b.onclick = () => add(name, choices);
    presets.append(b);
  }
  const own = el('button', '', '自己加一組'); own.onclick = () => add('', [], true); presets.append(own);
  function error() {
    const groups = values();
    for (const g of groups) {
      if (!g.name) return '請填每份要選的項目名稱';
      if (Array.from(g.name).length > 20) return '項目名稱最多 20 個字';
      if (g.choices.length < 2) return g.name + '至少要兩個選項';
      if (g.choices.length > 8) return g.name + '最多 8 個選項';
      if (g.choices.some(c => Array.from(c).length > 20)) return g.name + '的每個選項最多 20 個字';
      if (new Set(g.choices).size !== g.choices.length) return g.name + '的選項有重複';
    }
    if (new Set(groups.map(g => g.name)).size !== groups.length) return '每份要選的項目名稱有重複';
    return '';
  }
  sync();
  return { section, values, error };
}

// 訂餐單只存索引；編輯中的適用範圍以菜單列辨認，前面插入或移除一列也能保留原本勾選。
function mealGroups(menu, changed, lockedGroups = 0) {
  const section = el('section','sec composer-groups'), cards = el('div','composer-group-list');
  const presets = el('div','composer-choices'), rows = [];
  section.append(el('h4','','每份客製選項'), presets);
  const drink = ORDER_GROUP_PRESETS.map(([name,choices]) => ({name,choices})).concat({name:'加料',choices:['珍珠','椰果','茶凍'],multi:true});
  const lunch = [{name:'大小',choices:['標準','大份']},{name:'客製',choices:['飯少','蔥多','不要香菜'],multi:true}];

  function add(group = {}, locked = false) {
    const card = el('div','group composer-group'), top = el('div','composer-group-top');
    const name = communityInput('area','項目名稱',20,group.name), choices = communityInput('area','選項',200,(group.choices || []).join('、'));
    name.rows = choices.rows = 1; name.placeholder = '例如：蛋的熟度'; name.readOnly = locked;
    choices.placeholder = '選項用頓號分開'; choices.className = 'composer-group-choices';
    const kind = el('select'), optional = el('option','','複選，可不選'), required = el('option','','必選一個');
    required.value = 'one'; optional.value = 'many'; kind.append(required,optional);
    kind.value = group.multi ? 'many' : 'one'; kind.disabled = locked;
    const more = el('details','group-settings'), summary = el('summary','','預設與適用品項');
    const defaultSelect = el('select'), defaultLabel = field('預設值',defaultSelect);
    const scope = el('select'), all = el('option','','全部品項'), some = el('option','','指定品項');
    all.value = 'all'; some.value = 'some'; scope.append(all,some); scope.value = group.items ? 'some' : 'all';
    const scopeItems = el('div','composer-choices');
    const chosen = new Set((group.items || []).map(i => menu.entries()[i]).filter(Boolean));
    const remove = el('button','composer-group-remove','刪除');
    remove.hidden = locked;
    const row = {card, name, choices, kind, defaultSelect, scope, chosen, source:group, original:locked ? group : null};
    rows.push(row);
    function defaults(initial) {
      const words = splitChoices(choices.value);
      const previous = initial === undefined ? defaultSelect.value : words[initial];
      defaultSelect.replaceChildren(el('option','','請同事選擇'));
      defaultSelect.firstChild.value = '';
      for (const word of words) {
        const opt = el('option','',menuItemName(word) || '選項'); opt.value = word; defaultSelect.append(opt);
      }
      defaultSelect.value = words.includes(previous) ? previous : '';
      defaultLabel.hidden = kind.value === 'many';
    }
    row.renderScope = () => {
      if (scope.value !== 'some') { scopeItems.hidden = true; return }
      scopeItems.hidden = false;
      scopeItems.replaceChildren(...menu.entries().map(item => {
        const b = el('button','',menuItemName(menu.labelOf(item)) || '品項');
        function paint() {
          b.setAttribute('aria-pressed',String(chosen.has(item))); b.classList.toggle('on',chosen.has(item));
        }
        paint();
        b.onclick = () => { if (chosen.has(item)) chosen.delete(item); else chosen.add(item); paint(); changed() };
        return b;
      }));
      if (!scopeItems.childElementCount) scopeItems.append(el('p','foot','先填菜名，再勾選適用的品項'));
    };
    function sync() {
      choices.setAttribute('aria-label',(name.value || '這組') + '的選項');
      fitMealField(name); fitMealField(choices); changed();
    }
    name.oninput = sync; choices.oninput = () => { defaults(); sync() };
    kind.onchange = () => { defaults(); changed() }; defaultSelect.onchange = changed;
    scope.onchange = () => { row.renderScope(); changed() };
    remove.onclick = () => { rows.splice(rows.indexOf(row),1); card.remove(); refresh() };
    top.append(name,remove);
    more.append(summary,defaultLabel,field('套用到',scope),scopeItems);
    card.append(top,field('選擇方式',kind),choices,more); cards.append(card);
    defaults(group.default); row.renderScope(); sync();
  }
  function values(forSave = false) {
    const items = menu.entries();
    return rows.map(row => {
      const g = {name:row.name.value.trim(),choices:splitChoices(row.choices.value)};
      if (row.kind.value === 'many') g.multi = true;
      else if (row.defaultSelect.value) g.default = g.choices.indexOf(row.defaultSelect.value);
      if (row.scope.value === 'some') g.items = items.flatMap((item,i) => row.chosen.has(item) ? [i] : []);
      if (forSave) {
        const raw = originalMenuValues.get(row.source);
        if (raw && g.name === row.source.name) g.name = raw.name;
        g.choices = g.choices.map((word,i) => raw && word === row.source.choices[i] ? raw.choices[i] : word);
      }
      return g;
    });
  }
  function refresh() {
    for (const button of presets.children) {
      button.disabled = button === own ? rows.length >= 4 : !!lockedGroups;
    }
    changed();
  }
  function replace(groups = []) {
    cards.replaceChildren(); rows.length = 0;
    groups.forEach((group,i) => add(group,i < lockedGroups)); refresh();
  }
  const conflict = el('div','preset-confirm');
  conflict.hidden = true; section.append(conflict,cards);
  function applyPreset(groups) {
    conflict.hidden = true;
    const existing = values();
    const missing = groups.filter(group => !existing.some(row => row.name === group.name));
    const conflicting = groups.some(group => existing.some(row => row.name === group.name &&
      JSON.stringify(row) !== JSON.stringify(group)));
    if (!conflicting && existing.length + missing.length <= 4) {
      missing.forEach(group => add(group)); refresh(); return;
    }
    conflict.hidden = false;
    const keep = textLink('保留目前選項', () => { conflict.hidden = true; bFocus() });
    const use = textLink('取代為常用組合', () => { replace(groups); conflict.hidden = true; bFocus() });
    function bFocus() { presets.querySelector('button')?.focus({preventScroll:true}) }
    conflict.replaceChildren(el('p','foot','組合與目前選項衝突。取代後會改用這套組合的選項。'), keep, use);
    keep.focus();
  }
  for (const [label,groups] of [['飲料組合',drink],['便當組合',lunch]]) {
    const b = el('button','',label); b.onclick = () => applyPreset(groups); presets.append(b);
  }
  const own = el('button','','自己加一組');
  own.onclick = () => { if (rows.length < 4) { add(); refresh(); rows[rows.length-1].name.focus() } };
  presets.append(own);
  function error() {
    const groups = values();
    for (const [i,g] of groups.entries()) {
      if (!g.name || Array.from(g.name).length > 20) return '請填 1 到 20 字的選項名稱';
      if (g.choices.length < (g.multi ? 1 : 2) || g.choices.length > 8) return g.name + (g.multi ? '需有 1 至 8 個選項' : '需有 2 至 8 個選項');
      if (new Set(g.choices).size !== g.choices.length || g.choices.some(c => Array.from(c).length > 20)) return g.name + '的選項須各自不同，最多 20 字';
      if (g.items && !g.items.length) return '請勾選' + g.name + '適用的品項';
      if (rows[i].original?.choices.some((c,j) => c !== g.choices[j])) return '已有同事點餐，請在原有選項後面新增';
    }
    return new Set(groups.map(g => g.name)).size !== groups.length ? '選項名稱重複' : '';
  }
  return {section,replace,values,error,refreshMenu:() => rows.forEach(row => row.renderScope())};
}

function composerSwitch(label, initial, onChange) {
  const row = el('button', 'row composer-switch'), track = el('i');
  let on = initial;
  row.setAttribute('role', 'switch'); row.setAttribute('aria-label', label); track.setAttribute('aria-hidden', 'true');
  const paint = () => row.setAttribute('aria-checked', String(on));
  row.append(el('span', null, label), track); paint();
  row.onclick = () => { on = !on; paint(); if (onChange) onChange(on) };
  return { row, value: () => on, set(value) { on = value; paint() } };
}

// 用門市時間排截止，即使發起人手機用其他時區也得到同一個時段。
function composerDeadline(changed) {
  const section = el('section', 'sec'), choices = el('div', 'composer-choices');
  const custom = communityInput('datetime-local', '截止時間');
  let selected, presets = [], manual = false;
  const times = () => {
    const stamp = now(), midnight = Date.parse(todayStr() + 'T00:00:00+08:00');
    return [12,15,18,20,36,39,42].map(hour => ({
      hour: hour % 24, time: midnight + hour * 3600000,
      label: (hour >= 24 ? '明天 ' : '今天 ') + hour % 24 + ':00'
    })).filter(slot => slot.time > stamp);
  };
  const value = () => selected === 'custom' ? Date.parse(custom.value + '+08:00') : selected;
  function paint() {
    const slots = times();
    const options = slots.filter(slot => slot.label.startsWith('今天') || slot.hour === 12 || slot.time === selected)
      .map(slot => [slot.label, slot.time]);
    options.push(['自訂時間', 'custom'], ['手動截止', 0]);
    if (options.length !== presets.length || options.some(([label,time], i) => label !== presets[i][0] || time !== presets[i][1])) {
      choices.replaceChildren(...options.map(([label, time]) => {
        const b = el('button', '', label);
        b.onclick = () => {
          selected = time; manual = true; custom.hidden = selected !== 'custom';
          paint(); changed();
          if (!custom.hidden) custom.focus({preventScroll:true});
        };
        return b;
      }));
      presets = options;
    }
    presets.forEach(([, time], i) => {
      const b = choices.children[i];
      b.classList.toggle('on', time === selected);
      b.setAttribute('aria-pressed', String(time === selected));
    });
  }
  const nextSlot = hour => times().find(s => s.hour === hour).time;
  const suggest = time => { if (!manual) { selected = time; paint() } };
  custom.hidden = true; custom.className = 'composer-date'; custom.oninput = changed;
  selected = (times().find(s => s.label === '今天 18:00' || s.label === '今天 20:00') || times()[0]).time;
  paint(); section.append(el('h4', null, '截止時間'), choices, custom);
  return { section, value, paint, nextSlot, suggest };
}

// 外層承接面板給的高度，fieldset 按表單內容長高並保留整組停用能力。
function composerForm(label) {
  const scroll = el('div', 'composer-scroll'), fields = el('fieldset', 'composer-form');
  fields.setAttribute('aria-label', label);
  scroll.append(fields);
  return {scroll, fields};
}

function drawComposer(sb, v, head) {
  if (v.t === 'addPoll' && v.editId) { drawPollEditor(sb,v,head); return }
  if (v.t === 'addOrder' && v.editId) { drawMenuEditor(sb, v, head); return }
  const poll = v.t === 'addPoll', heading = poll ? '發起投票' : '發起點餐';
  const {scroll, fields} = composerForm(heading);
  const edit = el('div', 'composer-page'), settings = el('div', 'composer-page');
  edit.setAttribute('data-compose-step', '1'); settings.setAttribute('data-compose-step', '2');
  fields.append(edit, settings);
  const title = communityInput('area', poll ? '題目' : '標題', 60);
  title.id = 'compose-title'; title.className = 'composer-title'; title.rows = 1; title.enterKeyHint = 'next';
  title.placeholder = poll ? '例如：尾牙想吃哪家？' : '例如：週五午餐';
  const titleLabel = el('label', 'composer-label', poll ? '題目' : '點餐標題'); titleLabel.htmlFor = title.id;
  const intro = el('div', 'composer-intro'); intro.append(titleLabel, title);
  const details = el('div', 'composer-fields'), extra = el('div','composer-extra');
  details.append(intro); edit.append(details);
  const desc = communityInput('area', poll ? '說明' : '給大家的備註', 600);
  desc.hidden = true; desc.rows = 2; desc.placeholder = poll ? '補充題目的背景' : '給大家的點餐提醒';
  const more = textLink(poll ? '加說明' : '加點餐提醒', () => {
    more.hidden = true; desc.hidden = false; more.setAttribute('aria-expanded', 'true'); desc.focus();
  });
  more.setAttribute('aria-expanded', 'false');

  const review = el('div', 'composer-summary'), reviewTitle = el('strong'), reviewCount = el('span');
  review.append(reviewTitle, reviewCount); settings.append(review);
  const hint = el('span', 'foot'), primary = el('button', 'btn obar-btn');
  const back = textLink('上一步', () => showStep(1)), bar = el('div', 'obar composer-bar');
  hint.setAttribute('role', 'status'); bar.append(back, hint, primary);
  let step = 1, list, shop, multi, names, headcount, refreshCountOptions, attempt = null, groups = null;
  const countRows = new Map();
  const deadline = composerDeadline(validate);
  const cleanTitle = () => title.value.trim();
  function validate() {
    if (attempt) { primary.disabled = !!v.sending; return true }
    const entries = list.values(), until = deadline.value();
    let message = '';
    if (!cleanTitle()) message = poll ? '先寫下題目' : '先寫點餐標題';
    else if (entries.length < (poll ? 2 : 1)) message = poll ? (entries.length ? '再加一個選項' : '請填兩個選項') : '先加一道菜';
    else if (new Set(entries).size !== entries.length) message = poll ? '請修改重複的選項' : '請修改重複的菜名';
    else if (groups && groups.error()) message = groups.error();
    else if (poll && step === 2 && headcount.value() && !list.entries().some(row => countRows.get(row))) message = '請勾選至少一個要填人數的選項';
    else if (step === 2 && until !== 0 && (!Number.isFinite(until) || until <= now())) message = '請選未來的截止時間';
    hint.textContent = message || (step === 1 ? entries.length + (poll ? ' 個選項' : ' 道菜') : '');
    primary.disabled = !!message || !!v.sending;
    return !message;
  }
  list = composerList(poll, () => { if (list) { groups?.refreshMenu?.(); validate() } });
  function fitTitle() {
    if (/\n/.test(title.value)) title.value = title.value.replace(/\s*\n+\s*/g, ' ');
    title.style.height = 'auto';
    if (title.scrollHeight) title.style.height = title.scrollHeight + 'px';
  }
  title.oninput = validate;
  title.addEventListener('input', fitTitle);
  title.onkeydown = e => {
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault(); list.group.querySelector('input,textarea').focus();
    }
  };
  if (!poll) {
    const meals = [['午餐', 12], ['下午茶', 15], ['晚餐', 18]], seg = el('div', 'seg');
    seg.setAttribute('role','group'); seg.setAttribute('aria-label','用餐時段');
    const autoTitle = (meal, time) => {
      const d = new Date(time + 8 * 3600000);
      return (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + ' ' + meal;
    };
    let lastSuggested = '';
    function setMeal(meal, hour) {
      const previous = title.value.trimEnd(), time = deadline.nextSlot(hour);
      if (!previous || previous === lastSuggested) title.value = autoTitle(meal, time);
      else {
        const next = /午餐|晚餐|下午茶/.test(previous) ?
          previous.replace(/(午餐|晚餐|下午茶)(?!.*(?:午餐|晚餐|下午茶))/, meal) : previous + ' ' + meal;
        if (next.length > 60) { toast('標題最多 60 個字'); return }
        title.value = next;
      }
      deadline.suggest(time); lastSuggested = autoTitle(meal, time);
      fitTitle(); syncMeals(); validate();
    }
    function syncMeals() {
      const matches = title.value.match(/午餐|晚餐|下午茶/g), current = matches && matches[matches.length - 1];
      meals.forEach(([meal], i) => {
        const b = seg.children[i]; b.classList.toggle('on', meal === current); b.setAttribute('aria-pressed', String(meal === current));
      });
    }
    meals.forEach(([meal, hour]) => {
      const b = el('button', '', meal); b.onclick = () => setMeal(meal, hour); seg.append(b);
    });
    const hour = new Date(now() + 8 * 3600000).getUTCHours();
    const nextMeal = meals.find(([, cutoff]) => cutoff > hour) || meals[0];
    title.oninput = () => { syncMeals(); validate() };
    setMeal(...nextMeal);
    const shopField = el('label', 'composer-shop');
    shop = communityInput('area', '店家', 80); shop.rows = 1; shop.placeholder = '輸入店名';
    shop.oninput = () => fitMealField(shop);
    shopField.append(el('span', 'composer-label', '店家（選填）'), shop);
    details.append(seg); extra.append(shopField);
  }
  const section = el('section', 'sec composer-menu');
  section.append(el('h4', null, poll ? '投票選項' : '菜單'));
  if (!poll && S.recentMenus && S.recentMenus.length) {
    const recent = el('div', 'composer-recent'), buttons = el('div');
    recent.append(el('span', '', '帶入最近菜單'), buttons);
    const menus = S.recentMenus.filter((menu, i, all) => !all.slice(0, i).some(m =>
      (m.shop || m.title) === (menu.shop || menu.title) && JSON.stringify(m.items) === JSON.stringify(menu.items)));
    for (const menu of menus) {
      const sameShop = menus.filter(m => m.shop && m.shop === menu.shop);
      const name = sameShop.length > 1 ? menu.shop + ' · ' + menu.title : menu.shop || menu.title;
      const b = el('button', '', name);
      b.setAttribute('aria-label', '帶入' + name + '的菜單，' + menu.items.length + ' 道菜');
      b.title = menu.items.join('、');
      b.onclick = () => {
        shop.value = menu.shop || ''; fitMealField(shop); list.replace(menu.items);
        groups?.replace?.(menu.groups || []);
        toast('已帶入' + (menu.shop || menu.title) + '的 ' + menu.items.length + ' 道菜');
      };
      buttons.append(b);
    }
    section.append(recent);
  }
  section.append(list.group);
  if (!poll) section.append(el('p', 'foot', '公司請客：菜單上的價錢會自動拿掉'));
  if (!poll && S.orderWorkflowProtocol === 1) groups = mealGroups(list,validate);
  else if (!poll && S.orderOptionProtocol === 1) groups = composerGroups(() => { if (list) validate() });
  extra.append(more, desc); edit.append(section, ...(groups ? [groups.section] : []), extra);
  settings.append(deadline.section);
  if (poll) {
    const options = el('section', 'sec'), switches = el('div', 'group');
    const note = el('p', 'foot composer-privacy', '不公開：所有人都只看得到票數');
    note.hidden = true;
    const countList = el('div', 'poll-count-options');
    refreshCountOptions = () => {
      countList.hidden = !headcount.value();
      countList.replaceChildren();
      if (countList.hidden) return;
      list.entries().forEach((entry, index) => {
        if (!countRows.has(entry)) countRows.set(entry, index === 0);
        const label = el('label', 'poll-count-option'), check = el('input');
        check.type = 'checkbox'; check.checked = countRows.get(entry);
        check.setAttribute('aria-label', list.labelOf(entry) + '：選這項要填人數');
        check.onchange = () => { countRows.set(entry, check.checked); validate() };
        const caption = el('span'); caption.append(el('b', '', list.labelOf(entry)), el('small', '', '選這項要填人數'));
        label.append(check, caption); countList.append(label);
      });
    };
    multi = composerSwitch('可以選好幾個', false, on => {
      if (on) headcount.set(false);
      headcount.row.disabled = on; refreshCountOptions(); validate();
    });
    names = composerSwitch('顯示誰投了什麼', true, on => { note.hidden = on });
    headcount = composerSwitch('要統計人數', false, () => { refreshCountOptions(); validate() });
    switches.append(multi.row, names.row, note, headcount.row, countList);
    options.append(el('h4', null, '投票方式'), switches); settings.append(options);
  }

  function showStep(n, focus = true) {
    step = n; edit.hidden = n !== 1; settings.hidden = n !== 2;
    back.hidden = n === 1;
    head(heading, n === 1 ? (poll ? '1 / 2　題目與選項' : '1 / 2　店家與菜單') :
      (poll ? '2 / 2　確認投票設定' : '2 / 2　確認收單時間'));
    if (n === 2) {
      if (poll) refreshCountOptions();
      reviewTitle.textContent = cleanTitle();
      reviewCount.textContent = (shop && shop.value.trim() ? shop.value.trim() + ' · ' : '') +
        list.values().length + (poll ? ' 個選項' : ' 道菜') +
        (groups && groups.values().length ? ' · 每份選' + groups.values().map(g => menuItemName(g.name)).join('、') : '');
      deadline.paint();
    }
    primary.textContent = n === 1 ? '下一步' : poll ? '開放投票' : '開始收單';
    validate(); scroll.scrollTop = 0;
    if (focus) {
      const target = n === 1 ? edit : settings;
      target.tabIndex = -1; target.focus({preventScroll:true});
      if (n === 1) fitTitle();
    }
  }
  primary.onclick = async () => {
    if (v.sending || !validate()) return;
    if (step === 1) { showStep(2); return }
    if (!attempt) {
      const entries = list.values();
      attempt = { title: cleanTitle(), desc: desc.value.trim(), until: deadline.value() || '', op: opId() };
      if (poll) Object.assign(attempt, { options: entries, multi: multi.value(), publicNames: names.value() });
      else Object.assign(attempt, { title:title.value.trim(), shop:shop.value.trim(), items:list.items() });
      if (poll && headcount.value()) {
        attempt.headcount = true;
        attempt.countOptions = list.entries().flatMap((entry,i) => countRows.get(entry) ? [i] : []);
      }
      if (!poll && groups && groups.values().length) attempt.groups = groups.values();
      if (!poll && S.orderWorkflowProtocol === 1 && attempt.groups?.length) {
        attempt.menu = {items:attempt.items, groups:attempt.groups};
        delete attempt.items; delete attempt.groups;
      }
    }
    fields.disabled = true; back.disabled = true;
    let reason = '', uncertain = false;
    const result = await communitySubmit(v.t, attempt, poll ? '投票已發起' : '點餐已發起', primary, null, (message, unknown) => {
      reason = message; uncertain = unknown;
    });
    if (!result && view === v) {
      $('ss').textContent = reason;
      if (uncertain) { hint.textContent = '用原內容確認'; primary.textContent = '確認上次送出' }
      else { attempt = null; fields.disabled = false; back.disabled = false }
      validate();
    }
  };
  v.refreshDeadline = () => { if (!fields.disabled) deadline.paint(); validate() };
  sb.append(scroll, bar); showStep(1, false); setTimeout(fitTitle, 0);
  if (window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches) title.focus({preventScroll:true});
}
function pollDefinition(x) {
  return {title:x.title,options:x.options.map(o => o.label),countOptions:x.options.flatMap((o,i) => o.countPeople ? [i] : [])};
}
function drawPollEditor(sb,v,head) {
  const x = (confirmedState || S).polls.find(p => p.id === v.editId);
  if (!x?.manage || x.by !== me) { head('只有發起人可以修改這個投票'); return }
  head('修改題目與選項',x.voters ? '可以改題目、修改還沒人投的選項，也可以加新選項。' : '還沒有人投票，可以修改或移除選項。');
  const {scroll,fields} = composerForm('修改投票'), page = el('div','composer-page');
  const title = communityInput('area','題目',60,x.title);
  title.id = 'poll-edit-title'; title.rows = 1; title.className = 'composer-title';
  const intro = el('label','composer-intro'); intro.append(el('span','composer-label','題目'), title);
  const before = pollDefinition(x);
  const counts = new Map(), countList = el('div','poll-count-options'), hint = el('span','foot');
  const save = el('button','btn obar-btn','儲存修改'), bar = el('div','obar composer-bar');
  const destination = {t:'poll',id:x.id,managementOpen:true};
  const back = textLink('返回投票',() => open(destination));
  let list;
  function read() {
    const entries = list.entries();
    return {id:x.id,title:title.value.trim(),before,options:list.values(),
      origins:entries.map(e => e.item ? x.options.indexOf(e.item) : null),
      countOptions:entries.flatMap((e,i) => counts.get(e) ? [i] : [])};
  }
  function validate() {
    const {title,options,countOptions} = read();
    const message = !title ? '請填投票題目' : options.length < 2 ? '請至少留兩個選項' :
      new Set(options).size !== options.length ? '請修改重複的選項' :
      x.headcount && !countOptions.length ? '請勾選至少一個要填人數的選項' : '';
    hint.textContent = message; save.disabled = !!message || !!v.sending;
  }
  function changed() {
    if (!list) return;
    if (x.headcount) {
      countList.replaceChildren();
      for (const e of list.entries()) {
        if (!counts.has(e)) counts.set(e,!!e.item?.countPeople);
        const label = el('label','poll-count-option'), check = input('checkbox');
        check.checked = counts.get(e); check.disabled = e.item?.count > 0;
        check.onchange = () => { counts.set(e,check.checked); validate() };
        label.append(check,el('span','',e.node.value.trim()+'：選這項要填人數')); countList.append(label);
      }
    }
    validate();
  }
  list = composerList(true,changed,x); list.replace(before.options);
  title.oninput = validate;
  page.append(intro,el('h4','','投票選項'),list.group);
  if (x.headcount) page.append(countList);
  fields.append(page); bar.append(back,hint,save); sb.append(scroll,bar);
  save.onclick = async () => {
    validate(); if (save.disabled) return;
    const payload = read(); fields.disabled = true; back.disabled = true;
    const ok = await communitySubmit('editPoll',payload,'投票已更新',save,destination,reason => { $('ss').textContent = reason });
    if (!ok && view === v) { fields.disabled = false; back.disabled = false; save.textContent = '儲存修改'; validate() }
  };
}
function drawMenuEditor(sb,v,head) {
  const x = (confirmedState || S).orders.find(o => o.id === v.editId);
  if (!x?.manage || S.orderWorkflowProtocol !== 1) { head('目前無法修改菜單'); return }
  const hasOrders = x.lines.length > 0;
  head('修改菜單', x.title);
  const {scroll, fields} = composerForm('修改菜單'), bar = el('div','obar composer-bar');
  scroll.classList.add('menu-editor');
  const hint = el('span','foot'), save = el('button','btn obar-btn','儲存菜單');
  let menu, groups, sending = false;
  function validate() {
    if (!groups) return;
    const names = menu.values();
    const message = !names.length ? '請至少留一道菜' : new Set(names).size !== names.length ? '請修改重複的菜名' : groups.error();
    save.disabled = !!message || sending;
    hint.textContent = message;
  }
  menu = composerList(false,() => { groups?.refreshMenu(); validate() },x);
  menu.replace(x.items.map(item => item.name));
  groups = mealGroups(menu,validate,hasOrders ? x.groups?.length || 0 : 0);
  groups.replace(x.groups || []);
  const back = textLink('返回點餐',() => open({t:'order',id:x.id}));
  fields.append(el('h4','','菜單'));
  if (hasOrders) fields.append(el('p','foot','已點的品項可標為賣完。新做法可加在原有選項後面。'));
  fields.append(menu.group,el('p','foot','公司請客：菜單上的價錢會自動拿掉'),groups.section); bar.append(back,hint,save); sb.append(scroll,bar);
  save.onclick = async () => {
    validate(); if (save.disabled) return;
    const payload = {id:x.id,menuRev:x.menuRev || 0,items:menu.items(),groups:groups.values(true)};
    sending = true; fields.disabled = true; back.disabled = true;
    let reason = '';
    const ok = await communitySubmit('editOrder',payload,'菜單已更新',save,{t:'order',id:x.id},msg => { reason = msg });
    if (!ok && view === v) {
      sending = false; fields.disabled = false; back.disabled = false; save.textContent = '儲存菜單';
      validate(); $('ss').textContent = reason || '請再試一次';
    }
  };
  validate(); requestAnimationFrame(() => scroll.querySelectorAll('textarea').forEach(fitMealField));
}
async function communitySubmit(action, extra, success, button, destination, onFailure) {
  const v = view; if (!v || v.sending) return false; v.sending = true;
  if (button) { button.disabled = true; button.textContent = '送出中…' }
  let createdId;
  const result = await api(action, extra, null, onFailure, id => { createdId = id }); v.sending = false;
  if (view !== v) return result;
  if (result) {
    if (action === 'take') destination = completedDoubleShift(action, extra.id) || destination;
    const type = { addPoll: "poll", addOrder: "order" }[action];
    toast(success, createdId && type ? recordShareButton(type, createdId) : null);
    if (destination) { view = destination; drawSheet() } else close();
  } else if (button) { button.disabled = false; button.textContent = '再試一次' }
  return result;
}
function quick(action, extra, done, checkedOrder = false, draft) {
  const list = 'orders', key = list + '/' + extra.id;
  const target = S?.orders?.find(x => x.id === extra.id);
  if (!target) { render(); toast('這筆已不存在'); return }
  if (action === 'proxyOrder' && !target.manage) { render(); toast('目前無法代點'); return }
  if ([...pendingQuick].some(job => job.key === key && job.extra.name === extra.name)) return;
  const proxy = action === 'proxyOrder';
  if (!draft) {
    const origin = {id:extra.id,proxy}, key = orderDraftKey(origin,extra.name);
    draft = {key,value:key && store.get(key),proxyKey:proxy && orderDraftKey(origin,null)};
  }
  const edit = {list, key, action, extra, done, checkedOrder, draft};
  quickIssues.delete(key); pendingQuick.add(edit);
  render();
  if (view?.t === 'orderEdit') drawSheet();
  return api(action, extra, edit).then(ok => {
    if (ok) {
      if (!draft.key || store.get(draft.key) === draft.value) {
        clearOrderDraft(draft.key);
        if (draft.proxyKey && store.get(draft.proxyKey) === extra.name) clearOrderDraft(draft.proxyKey);
        if (view?.id === extra.id && !!view.proxy === proxy && view.cart?.target === extra.name) {
          view.cart = null; view.draftEdited = false; view.cancelAll = false; drawSheet();
        }
      }
      toast(done);
    }
    return ok;
  });
}
function projectQuick() { S = confirmedState }
async function reconcileQuick(edit, reason, canRetry) {
  pendingQuick.delete(edit);
  const issue = { edit, reason, canRetry, uncertain: true };
  quickIssues.set(edit.key, issue);
  projectQuick(); render(); toast(reason);
  const read = await request('state');
  if (S) toast(read ? reason + '。已重新讀取資料' : reason + '。尚未確認，顯示上次的資料');
  return false;
}
function showQuickIssue(sb, issue, x) {
  const { edit, reason, uncertain, canRetry } = issue, { extra, action } = edit;
  const message = el('p', 'foot', reason + (uncertain ? '。尚未確認，顯示上次的資料' : '。已重新讀取資料'));
  message.setAttribute('role', 'status'); sb.append(message);
  if (!canRetry || (edit.draft.key && store.get(edit.draft.key) !== edit.draft.value) || (action === 'proxyOrder' ? !x.manage : x.closed)) return;
  const line = extra.quantities && x.lines.find(l => l.name === extra.name);
  const matches = line ? JSON.stringify(line.quantities) === JSON.stringify(extra.quantities) && line.note === extra.note &&
      (!extra.picks || JSON.stringify(linePicks(line).map(copyPortion)) === JSON.stringify(extra.picks)) : !extra.quantities.some(Boolean);
  if (!matches) sb.append(textLink('再試一次', () => quick(action, extra, edit.done, edit.checkedOrder, edit.draft)));
}
function orderApply(x, who, quantities, note, picks) {
  x.lines = x.lines.filter(l => l.name !== who);
  if (quantities.some(q => q > 0)) x.lines.push(Object.assign({ name: who, quantities: quantities.slice(), note }, picks ? { picks: picks.map(copyPortion) } : {}));
  x.items.forEach((it, i) => it.count = x.lines.reduce((n, l) => n + (l.quantities[i] || 0), 0));
  x.count = x.items.reduce((n, it) => n + it.count, 0);
  if (who === me) x.ordered = x.lines.some(l => l.name === me);
  x.missing = S.orderParticipants ? S.orderParticipants.filter(n => !x.lines.some(line => line.name === n))
    : (x.missing || []).filter(n => n !== who);
}

function textLink(text, fn, cls) { const b = el('button', 'olink' + (cls ? ' ' + cls : ''), text); b.onclick = fn; return b }
function communityManagement(parent, v, x, poll) {
  if (!x.manage) return;
  const box = el('details', 'detail-management'), noun = poll ? '投票' : '點餐';
  const summary = el('summary', null, noun + '管理');
  summary.append(chev()); box.open = !!v.managementOpen;
  box.ontoggle = () => { if (box.isConnected) v.managementOpen = box.open };
  const actions = el('div', 'olinks'), suffix = poll ? 'Poll' : 'Order';
  const share = recordShareButton(poll ? 'poll' : 'order', x.id);
  box.append(summary);
  if (share) box.append(share);
  if (poll && x.by === me) actions.append(textLink('修改題目與選項',() => open({t:'addPoll',editId:x.id})));
  if (!poll && S.orderWorkflowProtocol === 1) actions.append(textLink('修改菜單', () => open({ t:'addOrder', editId:x.id })));
  if (poll && x.headcount && (S.admin || x.by === me)) actions.append(textLink('複製結果', () => copyPollResults(x)));
  const changeDeadline = () => communitySubmit((x.closed ? 'reopen' : 'close') + suffix, { id: x.id },
    x.closed ? '已重新開放，改為手動截止' : '已截止', null, { t: poll ? 'poll' : 'order', id: x.id, managementOpen: true });
  actions.append(textLink(x.closed ? '重新開放' : poll ? '截止投票' : '截止收單', () => {
    if (poll && confirmPollDeparture(changeDeadline)) return;
    return changeDeadline();
  }));
  actions.append(textLink('刪除', () => open({ t: 'del', kind: 'del' + suffix, id: x.id, name: x.title }), 'red'));
  box.append(actions);
  if (poll && x.publicNames) box.append(el('p', 'detail-caption', x.missing.length ? '還沒投：' + x.missing.join('、') : '大家都投了'));
  parent.append(box);
}
function detailHeading(parent, title, count) {
  const header = el('div', 'detail-heading');
  header.append(el('h4', null, title));
  if (count) header.append(el('span', null, count));
  parent.append(header);
}
function pollNames(option) {
  return (option.names || []).map((name, i) => option.partySizes?.[i] > 1 ? name + '×' + option.partySizes[i] + '位' : name);
}
async function copyPollResults(x) {
  const lines = [x.title, '共' + x.totalPeople + '位'];
  for (const option of x.options) {
    const counts = option.count + '人回覆' + (option.countPeople ? '・共' + option.people + '位' : '');
    const names = x.publicNames ? pollNames(option) : [];
    lines.push(option.label + '：' + (names.length ? names.join('、') : counts));
  }
  const text = lines.join('\n');
  try { await navigator.clipboard.writeText(text); toast('已複製投票結果') }
  catch (e) { open({t:'copyOrder', title:'投票結果', text, pollResult:true}) }
}
function sendPollVote(v, x, action, payload) {
  if (view !== v) return;
  if (!x || x.closed) return;
  if (!confirmedState.wishScope || (!x.delivery && confirmedState.orderWorkflowProtocol !== 1)) return sendLegacyPollVote(v,action,payload);
  return enqueueDelivery(v, x, action, payload);
}
async function sendLegacyPollVote(v, action, payload) {
  if (view !== v || v.sending) return;
  v.sending = true;
  v.pollConfirm = '';
  drawSheet();
  let uncertain = false;
  const ok = await api(action, payload, null, (reason, unknown) => { uncertain = unknown });
  if (!ok && uncertain && view === v) await api('state');
  v.sending = false;
  if (view !== v) return;
  if (ok) {
    v.sel = null; v.partySize = 1;
    toast(action === 'unvotePoll' ? '已刪除你的投票' : '投票已送出');
  }
  drawSheet();
}
function pollPartyStepper(v, disabled) {
  const row = el('div', 'poll-stepper'), value = el('b', '', String(v.partySize));
  value.setAttribute('aria-live', 'polite');
  function step(label, sign, delta) {
    const b = el('button', '', sign);
    b.setAttribute('aria-label', label);
    const next = v.partySize + delta;
    b.disabled = disabled || next < 1 || next > 9;
    b.onclick = () => { if (!b.disabled) { v.partySize = next; drawSheet() } };
    return b;
  }
  row.append(el('span', '', '幾位（含自己）'), step('減少人數', '−', -1), value, step('增加人數', '＋', 1));
  return row;
}
function pollFooter(footer, v, x, selected, mine) {
  footer.classList.add('poll-bar');
  const status = el('b', 'poll-status');
  status.setAttribute('role', 'status');
  footer.append(status);
  if (v.pollConfirm) {
    const leave = v.pollConfirm === 'leave';
    status.textContent = leave ? '還沒送出，要離開嗎' : '確定刪除你的投票嗎？';
    const cancel = communityButton(leave ? '繼續填寫' : '保留投票', () => { v.pollConfirm = ''; v.afterLeave = null; drawSheet() }, 'gray');
    const confirm = communityButton(leave ? '離開' : '確定刪除', () => {
      if (view !== v || !v.pollConfirm || v.sending) return;
      if (!leave) return sendPollVote(v, x, 'unvotePoll', {id:x.id});
      const next = v.afterLeave;
      v.sel = null; v.pollConfirm = ''; v.afterLeave = null; return next();
    });
    const buttons = el('div', 'poll-confirm-actions'); buttons.append(cancel, confirm); footer.append(buttons);
    return;
  }
  const choices = [...selected].sort((a,b) => a-b);
  footer.classList.toggle('long-choice', !x.multi && choices.length > 0 && Array.from(x.options[choices[0]].label).length > 20);
  const queued = latestDelivery('poll',x.id);
  if (queued) status.textContent = '傳送中';
  else if (v.sending) status.textContent = '處理中…';
  else if (x.voted) status.textContent = x.multi ? '已送出：' + choices.length + ' 項' : '已送出：' + mine +
    (x.options[choices[0]]?.countPeople ? '・' + x.myPartySize + '位' : '');
  else if (!choices.length) status.textContent = '還沒投';
  else status.textContent = x.multi ? '已選 ' + choices.length + ' 項，尚未送出' : '已選「' + x.options[choices[0]].label + '」尚未送出';
  const submit = communityButton(queued && x.voted ? '傳送中' : v.sending ? '處理中…' : x.voted ? '已送出' : '送出投票', () => {
    if (submit.disabled) return;
    const before = pollDefinition(x);
    const payload = {id:x.id, choices, beforeTitle:before.title, beforeOptions:before.options,
      beforeCountOptions:before.countOptions, pollVoteProtocol:1};
    if (x.options[choices[0]].countPeople) payload.partySize = v.partySize;
    return sendPollVote(v, x, 'votePoll', payload);
  }, 'obar-btn queue-submit');
  submit.disabled = v.sending || x.voted || !choices.length;
  footer.append(submit);
  if (x.voted) {
    const remove = textLink('刪除我的投票', () => { v.pollConfirm = 'remove'; drawSheet(); footerConfirmFocus() }, 'poll-withdraw');
    remove.disabled = !!v.sending;
    footer.append(remove);
  }
}
function footerConfirmFocus() {
  $('sb').querySelector('.poll-confirm-actions')?.querySelector('button')?.focus({preventScroll:true});
}
function confirmPollDeparture(next) {
  if (view?.t !== 'poll' || !S?.polls?.some(x => x.id === view.id && !x.closed)) return false;
  if (view.sending) { sheet.style.transform = ''; return true }
  if (!view.sel?.size) return false;
  view.afterLeave = next; view.pollConfirm = 'leave'; sheet.style.transform = '';
  drawSheet(); footerConfirmFocus(); return true;
}
function drawPollDetail(parent, footer, v, x) {
  const version = JSON.stringify(pollDefinition(x));
  if (v.optionVersion && v.optionVersion !== version && v.sel?.size) {
    v.sel = null; v.partySize = 1; v.pollConfirm = ''; v.afterLeave = null;
    toast('投票已更新，請重新選擇');
  }
  v.optionVersion = version;
  const recorded = x.myChoices || [];
  const pending = latestDelivery('poll', x.id);
  if (pending && !x.closed) {
    const choices = pending.payload.choices || [];
    x = {...x, voted:!!choices.length, myChoices:choices, myPartySize:pending.payload.partySize || 1};
  }
  const confirmed = x.myChoices || [];
  if (x.closed || x.voted) { v.sel = null; v.partySize = 1; if (x.closed || v.pollConfirm === 'leave') { v.pollConfirm = ''; v.afterLeave = null } }
  else if (v.pollConfirm === 'remove') v.pollConfirm = '';
  const mine = confirmed.map(i => x.options[i]?.label).filter(Boolean).join('、');
  const heading = el('section', 'detail-section');
  detailHeading(heading, x.closed ? '投票結果' : x.multi ? '複選投票' : '單選投票', x.voters + ' 人已投');
  const hint = x.closed ? (mine ? '你投了 ' + mine : '你沒有投票') : '選好後按送出，截止前可以改';
  heading.append(el('p', 'detail-caption', hint + (x.publicNames ? '' : '・不公開名字')));
  const selected = x.voted || x.closed ? new Set(confirmed) : (v.sel ||= new Set());
  const list = el('div', 'popts');
  v.partySize ||= 1;
  x.options.forEach((option, i) => {
    const on = selected.has(i), button = el('button', 'popt' + (on ? ' on' : '') + (x.multi ? ' multi' : ''));
    button.disabled = x.closed || x.voted || !!v.sending || !!v.pollConfirm;
    button.setAttribute('aria-pressed', String(on));
    button.setAttribute('aria-label', option.label);
    button.setAttribute('aria-description', option.count + ' 票，' + option.percent + '%' + (recorded.includes(i) ? '，你投的選項' : ''));
    const track = el('span', 'popt-track'), fill = el('i', 'popt-fill');
    fill.style.width = option.percent + '%'; track.append(fill);
    const num = el('span', 'popt-num');
    num.append(el('b', null, option.percent + '%'), el('small', null, option.count + ' 票'));
    button.append(el('span', 'popt-mark'), el('span', 'popt-label', option.label), num, track);
    button.onclick = () => {
      if (button.disabled) return;
      if (x.multi) on ? selected.delete(i) : selected.add(i);
      else if (!on) { selected.clear(); selected.add(i); v.partySize = 1 }
      drawSheet();
    };
    const wrap = el('div', 'popt-wrap'); wrap.append(button);
    if (option.countPeople) {
      if (on && !x.voted && !x.closed) wrap.append(pollPartyStepper(v, button.disabled));
      wrap.append(el('p', 'popt-names poll-option-total', option.count + '人回覆・共' + option.people + '位'));
    }
    if (x.publicNames && option.names?.length) wrap.append(el('p', 'popt-names', pollNames(option).join('、')));
    list.append(wrap);
  });
  heading.append(list); parent.append(heading);
  if (footer) pollFooter(footer, v, x, selected, mine);
}
function orderOptionsOn(x) { return !!x?.groups?.length }
function orderUnit(x) { return (x.groups || []).some(g => /甜度|冰塊|冰量|糖/.test(g.name)) ? '杯' : '份' }
function linePicks(line) { return Array.isArray(line?.picks) ? line.picks : [] }
function picksQuantities(x, picks) {
  const counts = x.items.map(() => 0);
  for (const p of picks) if (counts[p.i] !== undefined) counts[p.i]++;
  return counts;
}
function copyPortion(p) {
  const copy = {i:p.i, o:p.o.map(c => Array.isArray(c) ? c.slice() : c)};
  if (p.note) copy.note = p.note;
  return copy;
}
function groupApplies(group, i) { return !group.items || group.items.includes(i) }
function orderPortions(x, line) {
  if (!line) return [];
  const counts = x.items.map(() => 0), portions = [];
  for (const p of linePicks(line)) {
    if (!Number.isInteger(p?.i) || !Array.isArray(p.o) || !x.items[p.i] || counts[p.i] >= (line.quantities[p.i] || 0)) continue;
    portions.push(copyPortion(p)); counts[p.i]++;
  }
  x.items.forEach((item, i) => {
    for (let n = counts[i]; n < (line.quantities[i] || 0); n++) portions.push({i, o:[]});
  });
  return portions;
}
function portionChoices(x, p) {
  return (x.groups || []).flatMap((group, g) => {
    if (!groupApplies(group, p.i)) return [];
    const selected = p.o[g], options = Array.isArray(selected) ? selected : [selected];
    if (!group.multi && (!Number.isInteger(selected) || !group.choices[selected])) return [group.name + '未選'];
    return options.filter(c => Number.isInteger(c) && group.choices[c]).map(c => {
      const value = group.choices[c];
      return x.groups.some((other, h) => h !== g && other.choices.includes(value)) ? group.name + value : value;
    });
  });
}
function portionDescription(x, p, note, separator = '、') {
  return [...portionChoices(x, p), p.note, note].filter(Boolean).join(separator);
}
function pickLabel(x, p) {
  return [x.items[p.i]?.name, portionDescription(x, p, '', '・')].filter(Boolean).join('・');
}
function orderDigest(x) {
  const unit = orderUnit(x), items = x.items.map((item, index) => ({name:item.name, index, unit, total:0, ways:new Map()}));
  for (const line of x.lines) {
    for (const p of orderPortions(x, line)) {
      const item = items[p.i], choices = portionChoices(x, p);
      const notes = [p.note, line.note].filter(Boolean).join('、');
      const key = JSON.stringify([choices, notes]);
      const way = item.ways.get(key) || {label:[...choices, notes].filter(Boolean).join('、'), count:0, key};
      item.total++; way.count++; item.ways.set(key, way);
    }
  }
  return items.filter(item => item.total).sort((a,b) => b.total-a.total || a.index-b.index).map(item => ({
    ...item, ways:[...item.ways.values()].sort((a,b) => b.count-a.count || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  }));
}
function digestWay(w) { return '・' + (w.label ? w.label + ' ' : '') + '×' + w.count }
function orderPeople(x) {
  const names = S?.orderParticipants || x.names || [];
  const rank = new Map(names.map((name, i) => [name, i]));
  // 已離開名單的訂餐人排在最後，相同順位保留後端明細順序。
  return x.lines.slice().sort((a, b) => (rank.get(a.name) ?? names.length) - (rank.get(b.name) ?? names.length));
}
function personItems(x, line) {
  const rows = [];
  for (const p of orderPortions(x, line)) {
    const key = JSON.stringify([p.i, p.o, p.note || '']);
    const previous = rows[rows.length - 1];
    if (previous && previous.key === key) previous.count++;
    else rows.push({key, i:p.i, description:portionDescription(x, p, line.note), count:1});
  }
  return rows.map(r => x.items[r.i].name + (r.description ? '｜' + r.description : '') + ' ×' + r.count);
}
function orderText(x) {
  const items = orderDigest(x);
  if (!items.length) return '0 ' + orderUnit(x);
  return items.map(item => [
    item.name + ' ' + item.total + ' ' + item.unit,
    ...item.ways.map(digestWay)
  ].join('\n')).join('\n\n');
}
// 每個帳號、點餐單、代點對象分開存；草稿保留開填時的版次，重開仍要核對。
function orderDraftKey(v, target) {
  return S?.wishScope && 'dutyMealDraft/' + JSON.stringify([S.wishScope,me,v.id,!!v.proxy,target]);
}
function clearOrderDraft(key) {
  if (key) try { localStorage.removeItem(key) } catch (_) {}
}
function saveOrderDraft(v) {
  if (!v.cart) return;
  const key = orderDraftKey(v,v.cart.target);
  if (!key) return;
  if (!v.serving && !cartChanged(v.cart)) { clearOrderDraft(key); return }
  store.set(key,JSON.stringify({cart:v.cart,serving:v.serving || null}));
  if (v.proxy) store.set(orderDraftKey(v,null),v.cart.target);
}
function restoreOrderDraft(v,target,queued) {
  const key = orderDraftKey(v,target);
  if (!key) return;
  try {
    const saved = JSON.parse(store.get(key));
    if (queued && saved?.delivery === queued.op) return;
    if (saved?.cart?.target === target && Array.isArray(saved.cart.cups)) {
      v.cart = saved.cart; v.draftEdited = true;
      if (saved.serving) v.serving = saved.serving;
    }
  } catch (_) {}
}
function orderCart(x, v, target) {
  const queued = !v.proxy && latestDelivery('order',x.id);
  const line = queued ? (queued.payload.quantities.some(Boolean) ? queued.payload : null) : x.lines.find(line => line.name === target);
  if (!v.cart && (!x.closed || v.proxy)) restoreOrderDraft(v,target,queued);
  const cups = orderPortions(x, line), note = line?.note || '';
  const base = JSON.stringify([cups, note, x.menuRev || 0]);
  const beforeRev = queued ? 'local/' + queued.op : line?.rev || null;
  const workflow = S.orderWorkflowProtocol === 1, checked = S.orderIdentityChecked === true;
  const stamp = v.proxy ? x.proxyStamps?.[target] : undefined;
  const context = JSON.stringify([me,S.wishScope,stamp,workflow,checked,x.items.map(i => [i.name,!!i.soldOut]),x.groups || []]);
  const delivery = v.proxy ? x.proxyDelivery?.[target] : x.delivery;
  const current = {target, cups, note, base, delivery, rev:x.menuRev || 0, beforeRev, stamp, context, workflow, checked};
  // 本機上一筆取得收據時，只替相同內容的後續草稿接上真實版次。
  if (!queued && v.cart?.beforeRev?.startsWith('local/') && v.cart.base === base && v.cart.context === context) v.cart.beforeRev = beforeRev;
  const stale = !!v.cart && ((!queued && delivery && v.cart.delivery?.rev !== delivery.rev) || base !== v.cart.base || beforeRev !== v.cart.beforeRev || context !== v.cart.context);
  if (!v.cart || v.cart.target !== target || (stale && !v.draftEdited && !v.serving)) {
    v.cart = current;
  }
  return {cart:v.cart, current, stale:stale && v.cart !== current, ordered:!!line};
}
function cartChanged(cart) {
  return JSON.stringify([cart.cups, cart.note, cart.rev]) !== cart.base;
}
function orderRedraw(v, scroll, selector) {
  v.scrollNode = null;
  drawSheet();
  if (v.scrollNode && scroll != null) v.scrollNode.scrollTop = scroll;
  if (selector) $('sb').querySelector(selector)?.focus({preventScroll:true});
}
function leaveServing(v) {
  const saved = v.serving;
  delete v.serving; v.composing = false; saveOrderDraft(v);
  if (!S.orders.some(order => order.id === v.id)) {
    close(); toast('這張點餐單已經結束'); return;
  }
  orderRedraw(v, saved.returnScroll, saved.index < 0 ? '[data-item="' + saved.i + '"]' : '[data-edit="' + saved.index + '"]');
}
function servingChoices(x, old, i) {
  return (x.groups || []).map((g, k) => {
    if (!groupApplies(g, i)) return null;
    if (g.multi) return Array.isArray(old?.o[k]) ? old.o[k].slice() : [];
    return old?.o[k] ?? g.default ?? null;
  });
}
function requestLeaveServing(v) {
  const s = v.serving;
  if (s.edited === false) { leaveServing(v); return }
  s.confirmLeave = true;
  sheet.style.transform = '';
  orderRedraw(v, v.scrollNode?.scrollTop); footerConfirmFocus();
}
function openServing(x, v, cart, i, index = -1) {
  const old = cart.cups[index], o = servingChoices(x, old, i);
  v.serving = {i, index, o, note:old?.note || '', quantity:1, edited:false, returnScroll:v.scrollNode?.scrollTop || 0};
  saveOrderDraft(v); orderRedraw(v, 0, '.ochoice, .ostep-b:enabled');
}
function drawServing(sb, footer, v, x, cart, head) {
  const s = v.serving, item = x.items[s.i], groups = x.groups || [], unit = orderUnit(x);
  // 舊草稿未記錄是否改過。重新開啟時先與原單比對，之後原單被刪也能正確處理關閉。
  if (s.edited === undefined) {
    const old = cart.cups[s.index];
    s.edited = s.quantity !== 1 || s.note !== (old?.note || '') ||
      JSON.stringify(s.o) !== JSON.stringify(servingChoices(x, old, s.i));
  }
  head(item.name, s.index < 0 ? '選一' + unit : '修改這一' + unit);
  const limit = item.soldOut ? 1 : 9 - cart.cups.filter(p => p.i === s.i).length + (s.index < 0 ? 0 : 1);
  const panel = el('section', 'ochooser serving-options');
  const hint = el('span', 'serving-hint');
  hint.setAttribute('role','status');
  hint.id = 'serving-hint';
  const cancel = textLink('返回點餐', () => requestLeaveServing(v));
  const apply = communityButton(s.index < 0 ? '加入' : '儲存修改', () => {
    const p = {i:s.i, o:s.o};
    if (s.note) p.note = s.note;
    const insert = Array.from({length:s.quantity}, () => copyPortion(p));
    if (s.index < 0) cart.cups.push(...insert);
    else cart.cups.splice(s.index, 1, ...insert);
    v.draftEdited = true; leaveServing(v);
  }, 'obar-btn serving-apply');
  function update() {
    const missing = groups.filter((g, k) => groupApplies(g, s.i) && !g.multi && !Number.isInteger(s.o[k]));
    const message = missing.length ? '還要選：' + missing.map(g => g.name).join('、') : '';
    if (hint.textContent !== message) hint.textContent = message;
    hint.hidden = !message;
    apply.disabled = limit < s.quantity || !!message;
  }
  function edited() { s.edited = true; saveOrderDraft(v) }
  groups.forEach((group, k) => {
    if (!groupApplies(group, s.i)) return;
    const section = el('div', 'serving-group'), title = el('div', 'ochooser-head');
    section.setAttribute('role','group'); section.setAttribute('aria-label',group.name);
    title.append(el('b', '', group.name), el('span', '', group.multi ? '可複選・選填' : '必選一項'));
    const choices = el('div', 'ochoices');
    const paint = () => {
      Array.from(choices.children).forEach((btn, c) => btn.setAttribute('aria-pressed', String(group.multi ? s.o[k].includes(c) : s.o[k] === c)));
      update();
    };
    group.choices.forEach((choice, c) => {
      const btn = el('button', 'ochoice', choice);
      btn.onclick = () => {
        if (!group.multi) s.o[k] = c;
        else s.o[k] = s.o[k].includes(c) ? s.o[k].filter(n => n !== c) : [...s.o[k], c].sort((a,b) => a-b);
        edited(); paint();
      };
      choices.append(btn);
    });
    paint(); section.append(title, choices); panel.append(section);
  });
  if (S.orderWorkflowProtocol === 1) {
    const note = communityInput('area', '這一' + unit + '的備註', 200, s.note);
    note.rows = 2; note.classList.add('portion-note');
    note.oninput = () => { s.note = note.value; edited() };
    note.oncompositionstart = () => { v.composing = true };
    note.oncompositionend = () => { v.composing = false; note.oninput() };
    panel.append(field('這一' + unit + '的備註（選填）', note));
  }
  const qty = el('div', 'serving-qty'), step = el('div', 'ostep on'), value = el('output');
  const minus = el('button', 'ostep-b', '−'), plus = el('button', 'ostep-b', '+');
  minus.setAttribute('aria-label','減少數量'); plus.setAttribute('aria-label','增加數量');
  function paintQty() {
    value.textContent = String(s.quantity);
    minus.disabled = s.quantity <= 1; plus.disabled = s.quantity >= limit; update();
  }
  minus.onclick = () => { s.quantity--; edited(); paintQty() }; plus.onclick = () => { s.quantity++; edited(); paintQty() };
  step.append(minus, value, plus); qty.append(el('b', '', '數量'), step); panel.append(qty); paintQty();
  apply.setAttribute('aria-describedby',hint.id);
  sb.append(panel);
  if (s.confirmLeave) {
    panel.inert = true;
    footer.classList.add('poll-bar');
    const status = el('b', 'poll-status', s.index < 0 ? '這份還沒加入，要離開嗎' : '這份修改還沒儲存，要離開嗎');
    status.setAttribute('role','status');
    const actions = el('div','poll-confirm-actions');
    actions.append(communityButton('繼續填寫', () => {
      delete s.confirmLeave; orderRedraw(v, v.scrollNode?.scrollTop, '.ochoice, .portion-note, .ostep-b:enabled');
    }, 'gray'), communityButton('離開', () => leaveServing(v)));
    footer.append(status, actions);
  } else {
    footer.classList.add('serving-footer'); footer.append(hint, cancel, apply);
  }
}
// 單杯面板開著時原單被另一台裝置移除：離開確認照樣可按，選離開就關掉面板。
function drawGoneServing(sb, v, head) {
  const s = v.serving;
  head('這筆已不存在', '這張點餐單已經結束，這一份沒辦法再加入');
  sb.classList.add('dock-body');
  if (!s.confirmLeave) return;
  const footer = el('div', 'obar poll-bar');
  const status = el('b', 'poll-status', s.index < 0 ? '這份還沒加入，要離開嗎' : '這份修改還沒儲存，要離開嗎');
  status.setAttribute('role','status');
  const actions = el('div','poll-confirm-actions');
  actions.append(communityButton('留在這裡', () => { delete s.confirmLeave; drawSheet() }, 'gray'),
    communityButton('離開', () => leaveServing(v)));
  footer.append(status, actions); sb.append(footer);
}
function drawOrderCart(x, v, cart, ordered, editable, submitOrder) {
  const mine = el('section', 'detail-section order-mine'), unit = orderUnit(x);
  const title = cart.target === me ? '我點的' : cart.target + '點的';
  mine.setAttribute('aria-label', title);
  detailHeading(mine, title, cart.cups.length + ' ' + unit);
  if (!cart.cups.length) mine.append(el('p', 'detail-caption', ordered ? '清單已清空' : '還沒選餐點'));
  else {
    const list = el('div', 'group omine');
    cart.cups.forEach((p, k) => {
      const label = pickLabel(x,p), parts = [main(x.items[p.i].name, portionDescription(x,p,''))];
      if (editable) {
        const edit = el('button', 'omine-edit', '修改'), del = el('button', 'omine-del', '刪除');
        edit.dataset.edit = String(k); edit.setAttribute('aria-label','修改 ' + label); del.setAttribute('aria-label','刪除 ' + label);
        edit.onclick = () => openServing(x,v,cart,p.i,k);
        del.onclick = () => { cart.cups.splice(k,1); v.draftEdited = true; v.cancelAll = false; saveOrderDraft(v); drawSheet() };
        const actions = el('div', 'portion-actions');
        if (!x.items[p.i].soldOut) actions.append(edit);
        else actions.append(el('span','detail-caption','賣完'));
        actions.append(del); parts.push(actions);
      }
      list.append(row('omine-row', parts));
    });
    mine.append(list);
  }
  if (!editable && cart.note) mine.append(el('p', 'detail-caption', '整筆備註：' + cart.note));
  if (editable && cart.cups.length) {
    const actions = el('div','olinks order-mine-actions');
    if (v.cancelAll) {
      actions.append(el('p','detail-caption','確定取消這張單裡' + (cart.target === me ? '自己' : cart.target) + '的每一' + unit + '？'),
        textLink('保留點餐', () => { v.cancelAll = false; drawSheet() }),
        textLink('確認全部取消', () => {
          v.cancelAll = false; cart.cups = []; cart.note = ''; v.draftEdited = true; saveOrderDraft(v);
          if (ordered) submitOrder(); else drawSheet();
        }, 'red'));
    } else actions.append(textLink('全部取消', () => { v.cancelAll = true; drawSheet() }, 'red'));
    mine.append(actions);
  }
  return mine;
}
function drawOrderEditor(x, v, cart, sync) {
  const editor = el('section', 'detail-section order-editor'), menu = el('div','group omenu');
  const counts = picksQuantities(x, cart.cups), unit = orderUnit(x);
  detailHeading(editor, '選餐點', x.items.length + ' 個品項');
  x.items.forEach((item, i) => {
    const right = el('span', 'menu-affordance', item.soldOut ? '賣完' : counts[i] >= 9 ? '已選 9 ' + unit : '＋');
    const btn = row('oitem' + (counts[i] ? ' picked' : ''), [main(item.name), right], () => openServing(x, v, cart, i));
    btn.dataset.item = String(i); btn.setAttribute('aria-label', item.name + (item.soldOut ? ' 賣完' : ' 加一' + unit));
    btn.disabled = !!item.soldOut || counts[i] >= 9;
    menu.append(btn);
  });
  const note = communityInput('area', '點餐備註', 200, cart.note);
  note.rows = 2; note.classList.add('onote'); note.placeholder = '適用這張單的每一' + unit;
  note.oninput = () => { cart.note = note.value; v.draftEdited = true; saveOrderDraft(v); sync() };
  note.oncompositionstart = () => { v.composing = true };
  note.oncompositionend = () => { v.composing = false; note.oninput() };
  editor.append(menu, field('整筆備註（選填）', note));
  return editor;
}
function orderSummarySection(parent, orderId, kind, title, count) {
  const section = el('section', 'order-summary-section'), heading = el('h5');
  const toggle = el('button', 'order-summary-toggle'), body = el('div', 'order-summary-body');
  body.id = 'order-summary-' + kind;
  toggle.setAttribute('aria-controls', body.id);
  toggle.append(el('span', '', title), el('span', 'order-summary-count', count), chev());
  const key = 'dutyOrderSummary/' + orderId + '/' + kind;
  function setExpanded(expanded) {
    toggle.setAttribute('aria-expanded', String(expanded));
    body.hidden = !expanded;
  }
  const saved = store.get(key);
  setExpanded(saved === '1' || (saved !== '0' && kind === 'items'));
  toggle.onclick = () => {
    const expand = body.hidden;
    setExpanded(expand);
    store.set(key, expand ? '1' : '0');
  };
  heading.append(toggle);
  section.append(heading, body);
  parent.append(section);
  return body;
}
function drawOrderSummary(x) {
  const summary = el('section', 'detail-section order-summary'); summary.tabIndex = -1;
  const items = orderDigest(x), count = x.count + ' ' + orderUnit(x), peopleCount = x.lines.length + ' 人';
  detailHeading(summary, '訂單彙總', peopleCount + '・' + count);
  const itemsBody = orderSummarySection(summary, x.id, 'items', '品項總結', items.length + ' 項・共 ' + count);
  const peopleBody = orderSummarySection(summary, x.id, 'people', '誰點什麼', peopleCount);
  if (items.length) {
    const totals = el('div', 'osum osum-list');
    for (const item of items) {
      const box = el('div', 'osum-item'), heading = el('div', 'osum-head');
      heading.append(el('span','',item.name), el('b','',item.total + ' ' + item.unit)); box.append(heading);
      for (const w of item.ways) box.append(el('p','osum-sub',digestWay(w)));
      totals.append(box);
    }
    itemsBody.append(totals);
  } else itemsBody.append(el('p', 'detail-caption', '0 ' + orderUnit(x)));
  if (x.lines.length) {
    const people = el('div', 'group opeople');
    for (const line of orderPeople(x)) {
      const person = el('div', 'operson');
      person.append(el('b', '', line.name));
      for (const text of personItems(x, line)) person.append(el('p', '', text));
      people.append(person);
    }
    peopleBody.append(people);
  } else peopleBody.append(el('p', 'detail-caption', '還沒有人點餐'));
  if (x.manage) {
    const tools = el('div','order-tools');
    tools.append(textLink('複製訂單給店家', () => copyOrderText(x)),
      textLink('幫別人點', () => open({t:'orderEdit',id:x.id,proxy:true})));
    summary.append(tools);
  }
  const missing = x.missing || [];
  summary.append(el('p','detail-caption',missing.length ? '還沒點：' + missing.join('、') : '大家都點了'));
  if (x.manage && !x.closed && missing.length) {
    const tools = el('div','order-tools');
    tools.append(textLink('複製未點名單', async () => {
      const text = x.title + '\n還沒點：' + missing.join('、');
      try { await navigator.clipboard.writeText(text); toast('已複製未點名單') }
      catch (e) { open({t:'copyOrder',title:'未點名單',text}) }
    }));
    summary.append(tools);
  }
  return summary;
}
async function copyOrderText(x) {
  const text = orderText(x);
  try { await navigator.clipboard.writeText(text); toast('已複製') }
  catch (e) { open({ t: 'copyOrder', text, title: '給店家的訂單文字' }) }
}
function drawCommunity(sb, v, head) {
  if (v.t === 'copyOrder' && v.lineLogin) {
    head(v.title, '這台電腦要先用 LINE 登入一次，之後按分享就會直接跳出 LINE 選人，傳出去是卡片。');
    sb.append(communityButton('用 LINE 登入', () => { try { liff.login({ redirectUri: loginRedirectUri(v.target) }) } catch (e) { toast('LINE 登入沒有開啟，請改用下方連結') } }));
    const text = communityInput('area', '分享連結', null, v.text); text.readOnly = true; text.rows = 3; text.onclick = () => text.select();
    sb.append(field('先不登入：複製這個連結貼到 LINE（不會有卡片）', text)); return;
  }
  if (v.t === 'copyOrder') {
    head(v.title, v.reason ? v.reason + '。請選取下方連結並手動複製' : '複製沒有成功，請長按下方文字選取並複製');
    const text = communityInput('area', v.shareLink ? '分享連結' : v.pollResult ? '投票結果' : '訂單文字', null, v.text); text.readOnly = true; text.rows = v.shareLink ? 3 : 12; text.onclick = () => text.select(); sb.append(field('可長按選取', text)); return;
  }
  if (v.t === 'addPoll' || v.t === 'addOrder') { drawComposer(sb, v, head); return }
  const poll = v.t === 'poll', x = (poll ? S.polls || [] : S.orders || []).find(x => x.id === v.id);
  if (!x && v.t === 'order' && v.serving) { drawGoneServing(sb, v, head); return }
  if (!x) { sb.classList.remove('dock-body'); head('這筆已不存在', '請關閉面板，重新選擇'); return }
  let footer;
  const dock = (!x.closed && (v.t === 'order' || poll)) ||
    (v.t === 'orderEdit' && (v.proxy ? x.manage : !x.closed));
  sb.classList.toggle('dock-body', dock);
  if (dock) {
    const content = el('div', 'order-scroll');
    footer = el('div', 'obar'); sb.append(content, footer); sb = content;
  }
  v.scrollNode = sb;
  head(x.title);
  const kind = poll ? '投票' : x.shop && !x.title.includes(x.shop) ? x.shop : '點餐';
  const meta = $('ss');
  [kind, communityTime(x), x.by + ' 發起'].forEach((text, i) => {
    meta.append(el('span', 'detail-meta', (i ? '・' : '') + text));
  });
  const issue = quickIssues.get((poll ? 'polls' : 'orders') + '/' + x.id);
  if (poll) {
    if (x.headcount) sb.append(el('p', 'poll-total', '目前共' + x.totalPeople + '位參加'));
    communityManagement(sb, v, x, true);
    if (x.desc) sb.append(el('p', 'community-description', x.desc));
    drawPollDetail(sb, footer, v, x);
    if (!x.publicNames && Array.isArray(x.missing)) sb.append(el('p','detail-caption',x.missing.length ? '還沒投：' + x.missing.join('、') : '大家都投了'));
    return;
  }
  const proxy = v.t === 'orderEdit' && !!v.proxy;
  if (v.t === 'orderEdit' && !dock) { sb.append(el('p','foot','目前不能修改，請關閉並重新整理')); return }
  if (proxy && v.name === undefined) {
    const last = store.get(orderDraftKey(v,null));
    if (last && x.names?.includes(last) && store.get(orderDraftKey(v,last))) v.name = last;
  }
  if (proxy && !v.serving) {
    head('幫別人點', x.title + '・' + communityTime(x));
    const select = el('select','community-select'); select.setAttribute('aria-label','代點姓名');
    const placeholder = el('option','','請先選同事'); placeholder.value = ''; select.append(placeholder);
    for (const name of x.names || []) { const opt = el('option','',name); opt.value = name; select.append(opt) }
    select.value = v.name || '';
    select.onchange = () => { v.name = select.value; v.cart = null; v.cancelAll = false; v.draftEdited = false; drawSheet() };
    sb.append(field('幫誰點餐', select));
  }
  const target = proxy ? v.name : me;
  if (!target) { if (footer) footer.hidden = true; return }
  if (!proxy && x.closed) {
    if (v.draftEdited || v.serving) toast('已截止，顯示最後送出的點餐');
    delete v.serving; delete v.cart; v.draftEdited = false; v.cancelAll = false; v.composing = false;
  }
  const {cart, current, stale, ordered} = orderCart(x,v,target);
  const pending = [...pendingQuick].some(edit => edit.list === 'orders' && edit.extra.id === x.id && edit.extra.name === target);
  const editable = !!footer && !stale && !pending;
  if (v.serving && editable) { drawServing(sb, footer, v, x, cart, head); return }
  if (v.serving) { delete v.serving; v.composing = false }
  if (v.t === 'order' && x.manage) {
    const jump = textLink('跳到彙總', () => {
      const summary = sb.querySelector('.order-summary');
      if (summary) { summary.focus({preventScroll:true}); summary.scrollIntoView({block:'start'}) }
    });
    jump.classList.add('order-summary-jump'); sb.append(jump);
  }
  const submitOrder = async () => {
    const live = S.orders.find(order => order.id === x.id);
    if (view !== v) return;
    if (!live || (proxy ? !live.manage : live.closed) || orderCart(live,v,target).stale) {
      drawSheet(); return;
    }
    const payload = {id:x.id, name:target, quantities:picksQuantities(x,cart.cups), note:cart.note};
    if (orderOptionsOn(x) || cart.cups.some(p => p.note)) payload.picks = cart.cups.map(copyPortion);
    if (cart.workflow) { payload.menuRev = cart.rev; payload.beforeRev = cart.beforeRev }
    if (proxy && cart.stamp) payload.proxyStamp = cart.stamp;
    if (proxy && cart.workflow && confirmedState?.wishScope && !cart.delivery) {
      toast('缺少代點修訂號，請重新讀取原單後核對'); api('state'); return;
    }
    if (proxy && cart.delivery) payload.delivery = {...cart.delivery,id:x.id,op:opId()};
    if (!proxy && cart.workflow && confirmedState?.wishScope) return enqueueDelivery(v,x,'submitOrder',payload);
    const ok = await quick(proxy ? 'proxyOrder' : 'submitOrder', payload,
      cart.cups.length ? proxy ? '已幫 ' + target + ' 送出點餐' : '已送出點餐' : '已取消點餐', cart.workflow || cart.checked);
    if (ok && proxy && view === v && v.name === target) { open({t:'order',id:x.id}); return }
    if (view?.id === v.id) drawSheet();
  };
  sb.append(drawOrderCart(x,v,stale ? current : cart,ordered,editable,submitOrder));
  if (!pending && v.draftEdited && (stale || cartChanged(cart))) {
    sb.append(textLink('清除未送出草稿', () => {
      clearOrderDraft(orderDraftKey(v,target));
      delete v.cart; delete v.serving; v.draftEdited = false; v.cancelAll = false; drawSheet();
    }));
  }
  if (!proxy) {
    if (issue) showQuickIssue(sb, issue, x);
    communityManagement(sb,v,x,false);
    if (x.desc) sb.append(el('p','community-description',x.desc));
  }
  const layout = el('div','order-layout');
  if (stale) {
    sb.append(el('p','detail-caption','菜單或這筆點餐已更新，請重新核對後再改。'),
      textLink('重新讀取這筆點餐', () => { clearOrderDraft(orderDraftKey(v,target)); delete v.cart; v.draftEdited = false; v.cancelAll = false; drawSheet() }));
  }
  if (footer) {
    const status = el('b','order-status'), submit = communityButton('送出點餐',submitOrder,'obar-btn queue-submit');
    status.setAttribute('aria-live','polite');
    function sync() {
      const changed = cartChanged(cart);
      const queued = !proxy && latestDelivery('order',x.id);
      status.textContent = queued ? (changed ? '傳送中・有改動未送出' : '傳送中') : pending ? '處理中' : stale ? '請重新核對' : ordered ? changed ? '有改動未送出' : '已送出 ' + cart.cups.length + ' ' + orderUnit(x) : '還沒送出';
      submit.textContent = queued && !changed ? '傳送中' : pending ? '處理中' : ordered ? changed ? '送出修改' : '已送出' : '送出點餐';
      submit.disabled = !editable || !changed || (!ordered && !cart.cups.length);
      footer.classList.toggle('idle',submit.disabled);
    }
    if (editable) layout.append(drawOrderEditor(x,v,cart,sync));
    footer.append(status,submit); sync();
  }
  if (!proxy) layout.append(drawOrderSummary(x));
  sb.append(layout);
}

const FORM = { confirm: 1, addPoll: 1, addOrder: 1, orderEdit: 1, copyOrder: 1, addNote: 1, addEvent: 1, addWish: 1, members: 1, reply: 1, rosterImport: 1, rosterUndo: 1, rosterDelete: 1, rosterRestore: 1, holidayEdit: 1, dayReminders: 1 };   // 這幾個面板裡有輸入框，背景更新時不重畫
const retryableWrites = new Set(["addNote", "addEvent", "addCategorizedEvent", "editCategorizedEvent", "confirmDelCategorizedEvent", "addWish", "post", "take", "accept", "decline"]);
function opId() { return Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(36).padStart(2, "0")).join("").slice(0, 24) }
async function send(action, extra, done) {
  const current = view;
  if (current?.sending) return;
  if (current) current.sending = true;
  if (current && retryableWrites.has(action)) {
    current.op = current.op || opId();
    extra = Object.assign({}, extra, { op: current.op });
  }
  const retainAttempt = current && ['addNote','editNote','addEvent','editEvent','addWish','addCategorizedEvent','editCategorizedEvent','confirmDelCategorizedEvent'].includes(action);
  let fields, submit;
  if (retainAttempt) {
    extra = current.attempt ||= extra;
    fields = Array.from($('sb').querySelectorAll('input,textarea,select,button')).filter(control => !control.disabled);
    fields.forEach(field => { field.disabled = true });
    submit = $('sb').querySelectorAll('button')[0];
    if (submit) {
      current.submitLabel ||= submit.textContent;
      submit.disabled = true; submit.textContent = '送出中…';
    }
  }
  let uncertain = false;
  const ok = await api(action, extra, null, (reason, unknown, detail) => {
    uncertain = unknown;
    if (current && view === current && action === 'replyWish' && detail?.wishReplyChanged) {
      current.replyConflict = detail;
      drawSheet();
    }
    if (view === current && (action === 'editCategorizedEvent' || (Number.isInteger(extra.rev) && (action === 'editNote' || action === 'editEvent'))))
      $('ss').textContent = draftMessage(reason);
  }, id => {
    if (!id || !current || view !== current || action !== 'addCategorizedEvent' || tab !== 'board') return;
    const event = (S.events || []).find(item => item.id === id);
    if (!event) return;
    preferredEventFilter = effectiveEventCategory(event);
    store.set('dutyEventFilter', preferredEventFilter);
    if (sharedEventEnded(event)) boardHistoryOpen = true;
    current.boardOrigin = true;
    current.id = id;
  });
  if (current) current.sending = false;
  if (ok && current?.boardDraft) clearBoardDraft(current.boardDraft.key, current.boardDraft.sent);
  if (retainAttempt && !ok && view === current) {
    if (uncertain) $('ss').textContent = '送出結果還沒確認，請用原稿再確認一次。';
    else {
      current.attempt = null; current.op = '';
      fields.forEach(field => { field.disabled = false });
    }
    if (submit) { submit.disabled = false; submit.textContent = uncertain ? '確認上次送出' : current.submitLabel }
  }
  const keep = current && (FORM[current.t] || current.t === "swap" || current.t === "fixname" || (uncertain && retryableWrites.has(action)));
  if (ok && view === current && (action === 'accept' || action === 'take')) {
    const resultView = completedDoubleShift(action, extra.id);
    if (resultView) { open(resultView); return }
  }
  if (view === current && (ok || !keep)) close();
  if (ok) toast(done);
}
const sheet = $("sheet"), scrim = $("scrim");
// LINE 與 Safari 在鍵盤出現時會縮小可視區，版面高度有時維持原值。
if (window.visualViewport) {
  const viewport = window.visualViewport;
  const fitSheet = () => {
    if (viewport.scale !== 1) return;
    sheet.style.setProperty('--visible-height', viewport.height + 'px');
    sheet.style.setProperty('--covered-bottom', Math.max(0, window.innerHeight - viewport.offsetTop - viewport.height) + 'px');
  };
  viewport.addEventListener('resize', fitSheet);
  viewport.addEventListener('scroll', fitSheet);
  fitSheet();
}
function open(v) {
  resetSheetDrag();
  if (confirmPollDeparture(() => open(v))) return;
  view = v; syncInteraction(); drawSheet(); sheet.style.transform = "";
  sheet.classList.add("on"); scrim.classList.add("on");
  if (!sheet.contains(document.activeElement)) $("sx").focus({preventScroll:true});
}
function close() {
  resetSheetDrag();
  const pending = view && [...writing].some(job => job.view === view && !job.received);
  if (!pending && confirmPollDeparture(close)) return;
  if (pending || (view && latestDelivery(view.t,view.id))) toast('還在送出，結果會在首頁顯示');
  if (S && view?.serving) { sheet.style.transform = ''; requestLeaveServing(view); return }
  const swapId = view?.confirmDecline && view.id;
  const communityOrigin = S && tab === 'community' && view && (
    ['poll','order','orderEdit'].includes(view.t) ? (view.t === 'orderEdit' ? 'order' : view.t) + '/' + view.id :
    ['addPoll','addOrder'].includes(view.t) ? view.t : null);
  const returnToShare = view?.t === 'shareDays' && view.base === selDay && tab === 'roster';
  const cardId = view?.boardOrigin && S && tab === 'board' && view.id;
  const fromCard = cardId && (S.events || []).find(e => e.id === cardId);
  const filter = cardId && $('eventFilters').querySelector('[aria-pressed="true"]')?.dataset.eventFilter;
  if (fromCard && sharedEventEnded(fromCard) && (!filter || filter === '全部' || filter === effectiveEventCategory(fromCard)))
    boardHistoryOpen = true;
  view = null; syncInteraction(); syncWriteFeedback(); sheet.style.transform = ""; sheet.classList.remove("on"); scrim.classList.remove("on"); render();
  if (cardId) {
    const source = Array.from($('events').querySelectorAll('button')).find(b => b.getAttribute('data-event-id') === cardId);
    const target = source || $('eventFilters').querySelector('[aria-pressed="true"]');
    target?.scrollIntoView({block:source ? 'center' : 'nearest'}); target?.focus({preventScroll:true});
  }
  if (communityOrigin) focusCommunityCard(communityOrigin);
  if (swapId) Array.from($("inbox").querySelectorAll("[data-swap-id]")).find(button => button.dataset.swapId === String(swapId))?.focus({preventScroll:true});
  if (returnToShare) $('dayd').querySelectorAll('.day-share')[0]?.focus({preventScroll:true});
}
scrim.onclick = close; $("sx").onclick = close;
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented && view && !sheet.inert) {
    event.preventDefault();
    close();
  } else if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented && mobileDay.matches &&
      selDay && tab === 'roster' && !view && !$('app').inert) {
    event.preventDefault();
    dismissDay();
  }
});
try { tab = sessionStorage.getItem("dutyTab") || "roster" } catch (e) { }

function isOrderCoverSheet(v) {
  return ['addOrder','order','orderEdit','post','cover','take'].includes(v.t) ||
    (v.t === 'copyOrder' && (['order','cover'].includes(v.shareType || v.target?.type) || (!v.shareLink && !v.lineLogin)));
}

/* 點餐與徵代班用放手的速度接回面板。中途再抓時，從畫面上的當前位置續拖。 */
const resetSheetDrag = (() => {
  const g = $("grab"), reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let pointer = null, y0 = 0, offset = 0, hist = [], frame = 0, active = false;
  const rubber = (o, dim) => (o * dim * .55) / (dim + .55 * Math.abs(o));
  const translate = y => { sheet.style.transform = 'translateY(' + y + 'px)' };
  function reset() {
    if (!active) return;
    active = false;
    if (frame) cancelAnimationFrame(frame);
    pointer = null; frame = 0; hist = []; sheet.classList.remove('drag'); sheet.style.transform = '';
  }
  function settle(position, speed, dismiss) {
    const original = view, target = dismiss ? sheet.offsetHeight * 1.05 : 0;
    const start = performance.now(), distance = position - target, omega = 2 * Math.PI / .32;
    // 與班表日期面板相同的臨界阻尼解；速度以 px/s 計算。
    function advance(time) {
      if (original !== view || window.innerWidth >= 960) { reset(); return }
      const t = Math.max(0,time - start) / 1000, decay = Math.exp(-omega * t);
      const y = target + (distance + (speed + omega * distance) * t) * decay;
      if (reduced.matches || Math.abs(y - target) < .3 || distance * (y - target) < 0) {
        if (dismiss) close(); else reset();
        return;
      }
      translate(y); frame = requestAnimationFrame(advance);
    }
    frame = requestAnimationFrame(advance);
  }
  g.addEventListener('pointerdown', e => {
    const title = e.target.closest('.shead>div');
    if (!view || !isOrderCoverSheet(view) || pointer !== null || e.button !== 0 || window.innerWidth >= 960 || e.target.closest('button') ||
        (title && title.scrollHeight > title.clientHeight)) return;
    active = true;
    const matrix = !reduced.matches ? getComputedStyle(sheet).transform : 'none';
    const y = matrix === 'none' ? 0 : new DOMMatrixReadOnly(matrix).m42;
    if (frame) cancelAnimationFrame(frame);
    frame = 0; pointer = e.pointerId; y0 = e.clientY; hist = [[e.timeStamp, y0]];
    offset = y >= 0 ? y : y * sheet.offsetHeight / (.55 * (sheet.offsetHeight + y));
    sheet.classList.add('drag');
    if (!reduced.matches) translate(y);
    try { g.setPointerCapture(pointer) } catch (_) { /* WebView 已失去該指標 */ }
  });
  g.addEventListener('pointermove', e => {
    if (pointer !== e.pointerId) return;
    const dy = offset + e.clientY - y0;
    hist.push([e.timeStamp,e.clientY]);
    if (hist.length > 5) hist.shift();
    if (!reduced.matches) translate(dy >= 0 ? dy : rubber(dy,sheet.offsetHeight));
  });
  function end(e) {
    if (pointer !== e.pointerId) return;
    pointer = null;
    const dy = offset + e.clientY - y0;
    const [time, first] = hist.find(p => e.timeStamp - p[0] <= 100) || [e.timeStamp,e.clientY];
    const speed = e.type === 'pointerup' && e.timeStamp > time ? 1000 * (e.clientY - first) / (e.timeStamp - time) : 0;
    const dismiss = e.type === 'pointerup' && (speed > 600 || (speed >= 0 && dy + speed * .12475 > sheet.offsetHeight / 2));
    if (!reduced.matches) settle(dy >= 0 ? dy : rubber(dy,sheet.offsetHeight),speed,dismiss);
    else if (dismiss) close(); else reset();
  }
  for (const event of ['pointerup','pointercancel','lostpointercapture']) g.addEventListener(event,end);
  return reset;
})();

/* 面板可以往下拖：跟著手指走，放手時看速度與位置決定關閉或彈回；往上拉有阻力 */
(() => { const g = $("grab"); let y0 = 0, hist = [], on = false;
  const rubber = (o, dim) => (o * dim * .55) / (dim + .55 * Math.abs(o));
  g.addEventListener("pointerdown", e => { if ((view && isOrderCoverSheet(view)) || window.innerWidth >= 960) return; const title = e.target.closest(".shead>div"); if (e.target.closest("button") || (title && title.scrollHeight > title.clientHeight)) return; on = true; y0 = e.clientY; hist = [[e.timeStamp, e.clientY]]; g.setPointerCapture(e.pointerId); sheet.classList.add("drag") });
  g.addEventListener("pointermove", e => { if (!on) return; const dy = e.clientY - y0; hist.push([e.timeStamp, e.clientY]); if (hist.length > 5) hist.shift(); sheet.style.transform = "translateY(" + (dy >= 0 ? dy : rubber(dy, sheet.offsetHeight)) + "px)" });
  const end = e => { if (!on) return; on = false; sheet.classList.remove("drag"); const dy = e.clientY - y0, sm = [...hist, [e.timeStamp, e.clientY]].filter(h => h[0] >= e.timeStamp - 100), a = sm[0], b = sm[sm.length - 1];
    const v = b[0] > a[0] ? (b[1] - a[1]) / (b[0] - a[0]) * 1000 : 0, projected = dy + (v / 1000) * .998 / (1 - .998) * .25;
    if (v > 600 || (v >= 0 && projected > sheet.offsetHeight * .5)) close(); else sheet.style.transform = "" };
  g.addEventListener("pointerup", end); g.addEventListener("pointercancel", () => { on = false; hist = []; sheet.classList.remove("drag"); sheet.style.transform = "" });
})();

/* ---------- 分享到 LINE ---------- */
// 自由輸入欄也可能夾帶聯絡資料。遇到這類內容就只在登入後的詳細頁顯示。
function shareText(value, fallback = '') {
  if (typeof value !== 'string' || value.length > 4096 || !value.trim()) return fallback;
  const check = value.normalize('NFKC');
  const privateText = /(?:客戶|屋主|買方|賣方|租客|房東|身[分份]證|住址|門牌|帳密|密碼|金鑰|電話|手機號碼|聯絡人)|(?:line\s*(?:id|帳號|[:=@])|(?:token|session|cookie|api[-_ ]?key|password)\s*[:=]|bearer\s+)|https?:\/\/|www\.|@[\w.-]+|\b[A-Z][12]\d{8}\b|[a-z\d_+/.=-]{28,}/i;
  const phone = /(?:\+?886[\s().-]*[2-9]|0[\s().-]*[2-9])(?:[\s().-]*\d){6,9}|\b\d{3,4}[- ]\d{4}\b/;
  if (privateText.test(check) || phone.test(check)) return fallback;
  return value.trim().replace(/\s+/g, ' ') || fallback;
}

const shareStyles = {
  poll:   { tag: '店內投票', color: '#7043B5', button: '去投票' },
  order:  { tag: '店內點餐', color: '#AC4708', button: '我要點餐' },
  event:  { tag: '店內活動', color: '#217447', button: '看活動' },
  notice: { tag: '店內公告', color: '#B63843', button: '看完整公告' },
  swap:   { tag: '換班邀請', color: '#205FB5', button: '挑一班換給他' },
  cover:  { tag: '徵代班', color: '#14605C', button: '我來代' },
  result: { tag: '值班異動', color: '#205FB5', button: '查看這筆紀錄' },
  day:    { tag: '值班提醒', color: '#0062CC', button: '看當天班表' }   // 實際版型在 buildDayCard（Apple 風）
};

// 同時限制通知長度與 Flex 資料量。保留完整字元，在支援的 LINE 版本也保留整組 emoji。
function shareClip(text, limit) {
  if (text.length <= limit) return text;
  const parts = typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('zh-Hant', { granularity: 'grapheme' }).segment(text) : text;
  let kept = '';
  for (const part of parts) {
    const glyph = typeof part === 'string' ? part : part.segment;
    if (kept.length + glyph.length >= limit) break;
    kept += glyph;
  }
  return kept.trimEnd() + '…';
}

const shareAmount = new RegExp([
  /(?:(加價|單價|售價|價格|價錢|加收|加|換購價?)(?:\s*[:：])?\s*)?/.source,
  /([+＋]\s*)?/.source,
  /((?:NTD|NT(?:\s*[$＄])?|TWD|USD|HKD|RMB|新[臺台]幣|[$＄¥￥€£])\s*)?/.source,
  /(?:(?:[0-9０-９]{1,3}(?:[,，][0-9０-９]{3})+(?![0-9０-９])|[0-9０-９]+)(?:[.．][0-9０-９]+)?|[〇零一二兩三四五六七八九十百千萬]+)/.source,
  /(?:\s*(元(?!氣|寶)|圓(?=\s*(?:$|[\p{P}\p{S}]))|塊錢|塊(?=\s*(?:$|[\p{P}\p{S}]))))?/u.source
].join(''), 'giu');
function shareHasMarkedAmount(value) {
  for (const match of value.matchAll(shareAmount)) {
    const [part, label, plus, currency, unit] = match;
    // 「圓」只在阿拉伯數字後面才算金額，三圓、湯圓、芋圓照原文保留。
    const end = match.index + part.length;
    const moneyUnit = unit && (unit !== '圓' || /[0-9０-９]\s*圓$/.test(part));
    const marked = plus || currency || ['加價','單價','售價','價格','價錢'].includes(label);
    if (moneyUnit || (marked && !/^\s*[顆雙份杯個片包匙球支條塊次倍分成]/.test(value.slice(end))))
      return true;
  }
  return false;
}
function shareHasPrice(text) {
  if (shareHasMarkedAmount(text)) return true;
  const money = /價格|價錢|定價|單價|售價|總價|特價|金額|餐費|費用|預算|[台臺]幣|美[金元]|港[幣元]|日[幣圓]|人民幣|[¥￥$€£]|\b(?:NTD|TWD|USD|HKD|JPY|RMB)\b/i;
  const payment = /(?:收現|收費|報名費|車資|獎金|訂金|押金|現金|付現|付款|實收|補貼|補助|折抵)\D{0,8}[\d零一二兩三四五六七八九十百千萬壹貳參肆伍陸柒捌玖拾佰仟]/;
  if (money.test(text) || payment.test(text) || /\d\s*\/\s*[份杯碗盒客人位]|\d\s*塊(?:含|起|整|就|左右)/.test(text)) return true;
  // 「每份 120 附湯」的數字後面可以接任意備註；另辨認日期、時間和明確的數量單位。
  const quoted = /(?:[每一][份杯碗盒客人位]|便當|套餐|午餐|餐點|咖啡|紅茶|飲料)(?:\s*(?:收|付|約|只要|要價))?(?:\s*:)?\s*(?:\d+(?:[.,]\d+)*|[零一二兩三四五六七八九]*[十百千萬][零一二兩三四五六七八九十百千萬]*)/g;
  const quantityOrTime = /^\s*(?:[份杯碗盒票個人種道顆張組樓號點時刻分秒年月日週天]|[/:.-]\d)/;
  for (const match of text.matchAll(quoted)) {
    if (!quantityOrTime.test(text.slice(match.index + match[0].length))) return true;
  }
  return false;
}

// Match on a normalized copy and remove only the matched spans in the original.
// The source indices also cover full-width digits, combining forms and invisible separators.
const boardRoadAddress = /(?:[\p{Script=Han}]{2,4}[市縣])?(?:[\p{Script=Han}]{1,5}[鄉鎮市區])?(?:[\p{Script=Han}]{1,5}[里村])?[\p{Script=Han}一二三四五六七八九十0-9]{1,9}(?:路|街|大道)(?:[一二三四五六七八九十0-9]+段)?(?:\d+巷)?(?:\d+弄)?[0-9一二三四五六七八九十百]+(?:[-之]\d+)?號(?:之\d+)?(?:[0-9一二三四五六七八九十地下]+[樓F](?:之\d+)?)?/giu;
const boardVillageAddress = /[\p{Script=Han}]{2,4}[市縣][\p{Script=Han}]{1,5}[鄉鎮市區][\p{Script=Han}]{1,5}[村里](?:[0-9一二三四五六七八九十]+鄰)?[\p{Script=Han}]{0,8}\d+(?:[-之]\d+)?號(?:之\d+)?(?:[0-9一二三四五六七八九十地下]+樓(?:之\d+)?)?/gu;
const boardInvisible = /[\p{Cf}\u034F\uFE00-\uFE0F]/gu;
const boardPrivateWord = /帳密|帳號|賬密|账密|密[碼码]|口令|金鑰|密鑰|權杖|令牌|驗證碼|验证码|token|session|cookie|apikey|passw(?:or)?d|passcode|secret|bearer|ㄇㄧ[ˋˊˇ˙]?ㄇㄚ|客戶|屋主|買方|賣方|租客|房東|聯絡人/i;
// 每次只正規化一小段。帶上前段末尾，分隔再遠、跨欄或超出卡面長度也要攔住。
function boardWithholdsText(fields) {
  let tail = '';
  for (const field of fields) {
    if (typeof field !== 'string') continue;
    for (let start = 0; start < field.length;) {
      let end = Math.min(start + 1024, field.length);
      if (end < field.length && field.charCodeAt(end-1) >= 0xD800 && field.charCodeAt(end-1) <= 0xDBFF) end++;
      const text = tail + field.slice(start,end).normalize('NFKC').replace(/[\p{Cf}\u034F\uFE00-\uFE0F\s\p{P}\p{S}]/gu,'');
      if (boardPrivateWord.test(text)) return true;
      tail = text.slice(-8); // 最長字樣 password / passcode 各八字。
      start = end;
    }
  }
  return false;
}
// 有通訊協定時也接受內網主機與 IPv6。裸網域和相鄰的中文指示詞分開處理。
const boardLinkHead = /(?:(?:https?:\/\/|www\.)[^\s/?#,;!()<>「」『』【】。，、"'“”]+|(?:(?:[\p{Script=Latin}\d_-]{1,63}\.){1,127}|(?:[\p{L}\d-]{0,62}(?!\p{Script=Latin})\p{L}\.){1,127})(?:xn--[a-z\d-]+|[a-z]{2,}|\p{L}{2,63}))(?::\d+)?/giu;
function boardLinkSpans(check, value, starts, ends) {
  const spans = [];
  const firstMark = check.search(/\.|:\/\//);
  if (firstMark < 0) return spans;
  // 首個點或協定前，網域標籤最多 63 個 Unicode 字元（126 個 UTF-16 單位）。
  const start = Math.max(0,firstMark-126);
  let covered = 0;
  for (const match of check.slice(start).matchAll(boardLinkHead)) {
    const index = start+match.index;
    if (index < covered) continue;
    let end = index + match[0].length;
    if (/[/?#]/.test(check.charAt(end))) {
      let depth = 0;
      for (; end < check.length; end++) {
        const ch = check[end], original = value[starts[end]];
        if (/[\s<>"“”「」『』【】《》。、，；！]/u.test(original)) break;
        if (ch === '(') depth++;
        if (ch === ')') {
          if (!depth) break;
          depth--;
        }
        if (/[,;!]/.test(ch) && /^(?:\p{Script=Han}|https?:\/\/|www\.)/iu.test(check.slice(end+1))) break;
      }
    }
    // 保留句尾標點及包住網址的引號。
    while (end > index && /[.,;!'’]/.test(check[end-1])) end--;
    spans.push([starts[index],ends[end-1]]);
    covered = end;
  }
  return spans;
}
const boardPrivatePatterns = [
  /[a-z\d_+/#$@!%&*^~=.-]{28,}/gi,
  /(?:^|[^\w.!#$%&'*+/=?^_`{|}~-])([\w.!#$%&'*+/=?^_`{|}~-]+@[\w-]+(?:\.[\w-]+)+)/gi,
  /(?:^|[^a-z0-9])([a-z](?:[1289]\d{8}|[a-d]\d{8}))(?![a-z0-9])/gi,
  /(?:^|[^\d(])((?:\+?886[ .()-]*(?:\(0\)[ .-]*)?|\(?0[ .()-]*)(?:9(?:[ .()-]*\d){8}|[2-8](?:[ .()-]*\d){7,8})(?!\d)(?:[ \t]*(?:分機|ext\.?|#)[ \t]*\d+)?)/gi,
  /(?:^|\D)(\d{3,4}-\d{4})(?!\d)/g,
  /(?:市話|電話|聯絡電話)\s*[:=]\s*(\d{7,8})(?!\d)/g,
  boardRoadAddress, boardVillageAddress,
  /(?:LINE\s*(?:ID|帳號|帳戶)(?:\s*[:=是]\s*|\s+)|LINE\s*[:=]\s*|LINE\s+(?=@))(@?[a-z\d_.-]{2,})/gi,
  /(?:聯絡人|聯絡姓名)\s*[:：]\s*([^\s，。；、！？]+)/g,
  /(?:^|[^\w-])((?:sk-[a-z\d_-]{16,}|AIza[\w-]{35}))(?![\w-])/gi,
  /(?:^|[^\w.])(@[a-z\d_.-]{2,})/gi
];
// 正常表單最多 600 字。超長舊資料仍逐句處理，句號不屬於任何待遮的值。
const boardMaskLimit = 32768;
function boardShareText(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  if (value.length <= boardMaskLimit) return boardMaskPart(value)?.trim() || '';
  const parts = value.split('。').map(part => part.length > boardMaskLimit ? '…' : boardMaskPart(part));
  return parts.includes(null) ? '' : parts.join('。').trim();
}
function boardMaskPart(value) {
  let check = '', offset = 0;
  const starts = [], ends = [];
  for (const ch of value) {
    const part = ch.normalize('NFKC').replace(boardInvisible,'');
    for (let i=0;i<part.length;i++) { starts.push(offset); ends.push(offset+ch.length); }
    check += part;
    offset += ch.length;
  }
  const spans = boardLinkSpans(check,value,starts,ends);
  for (const pattern of boardPrivatePatterns) {
    if ((pattern === boardRoadAddress || pattern === boardVillageAddress) && !check.includes('號')) continue;
    for (const match of check.matchAll(pattern)) {
      const end = match.index+match[0].length;
      let first = end-(match[1] || match[0]).length;
      // 地址前的指示詞不是住址。例如「請至台北市…號集合」要保留「請至」與「集合」。
      if (pattern === boardRoadAddress || pattern === boardVillageAddress) {
        const lead = /^(?:.*?(?:請(?:前往|移駕|到|至|在)|集合於|地點為|地址為|位於|前往|送至|寄至|請送到))/.exec(match[0]);
        if (lead) first += lead[0].length;
      }
      spans.push([starts[first],ends[end-1]]);
    }
  }
  const invalid = /undefined|null|NaN/;
  if (!spans.length) return invalid.test(check) ? null : value;
  let text = '', from = 0;
  for (const [start,end] of spans.sort((a,b)=>a[0]-b[0] || b[1]-a[1])) {
    if (end <= from) continue;
    if (!from || start >= from) text += value.slice(from,start)+'…';
    from = end;
  }
  text += value.slice(from);
  return invalid.test(text.normalize('NFKC').replace(boardInvisible,'')) ? null : text;
}
function boardShareClip(line, limit) {
  if (line.length <= limit) return line;
  const boundaries = /[。；、！？!?;]|[.,，](?![0-9０-９])|\s+/g;
  let end = 0;
  for (const cut of line.slice(0,limit).matchAll(boundaries)) {
    const boundary = cut.index+cut[0].length;
    if (boundary >= limit) break;
    end = boundary;
  }
  if (end) return line.slice(0,end).trimEnd()+'…';
  // A single uninterrupted identifier or long clause cannot be clipped safely.
  // A subsequent complete clause can still supply an original-text excerpt.
  for (const clause of line.split(/[。；！？!?;]/).slice(1)) {
    const text = clause.trim();
    if (text && text.length < limit) return text;
  }
  return '';
}
function boardOnlyMask(text) {
  return text.includes('…') && !/[\p{L}\p{N}\p{S}]/u.test(text);
}
function boardPublicLines(value, redacted = false) {
  const lines = typeof value === 'string' ? value.split(/[\r\n\u2028\u2029]+/).map(s=>s.trim())
    .filter(s=>s.normalize('NFKC').replace(boardInvisible,'').trim()) : [];
  const visible = [];
  if (lines.some(s=>/^LINEID[:=]$/i.test(s.normalize('NFKC').replace(boardInvisible,'').replace(/\s+/gu,'')))) {
    return {visible,redacted:true,count:lines.length,withheld:true};
  }
  for (const [index,raw] of lines.entries()) {
    const safe = boardShareText(raw);
    if (safe && safe !== raw) {
      redacted = true;
      if (boardOnlyMask(safe)) continue;
    }
    if (/^(?:聯絡人|聯絡姓名)\s*[:：]\s*[^\s，。；、！？]+$/.test(raw)) { redacted = true; continue; }
    if (safe) visible.push({raw,safe,index});
  }
  return {visible,redacted,count:lines.length};
}
function boardDetail(value) {
  const {visible,redacted} = boardPublicLines(value);
  const text = visible.map(line=>line.safe).join(' ').replace(/\s+/g,' ');
  return {text:boardShareClip(text,180), redacted};
}
function boardExcerpt({visible,redacted,count}) {
  const candidates = [];
  for (const {raw,safe,index} of visible) {
    if (/^(?:【[^【】]+】|(?:注意(?:事項)?|說明|溫馨提醒)(?:\s*[:：])?|(?:各位(?:同事|夥伴|伙伴|同仁)?|大家)(?:大家)?(?:好|早安|午安|晚安|辛苦了)|各位(?:同事|同仁|夥伴)?早|哈囉(?:大家|各位)?|您好|早安|午安|晚安)[，,！!。\s]*$/.test(raw)) continue;
    if (/^(?:以下(?:為|是)?(?:通知|說明|注意事項)|請(?:大家)?(?:留意|注意|參考以下(?:說明)?|詳見(?:下方|以下))|感謝(?:大家|各位)(?:協助|配合)?)[。！!：:\s]*$/.test(raw)) continue;
    const line = boardShareClip(safe,60);
    if (!line || /^[…\s]+$/.test(line)) continue;
    const date = /(?:\d{1,2}[月/:：]\d{1,2}|[週周星期][一二三四五六日天]|\d\s*[時點日]|今天|明天|中午|截止|最晚|期限|月底)/.test(line);
    const action = /請|務必|記得|交給|交回|繳|報到|報名|回報|回覆|確認|攜帶|集合|填寫|領取|發票|禮物|贊助|獎金/.test(line);
    const place = /地點|集合處|會議室|櫃台|[一二三四五六七八九\d]樓|會場/.test(line);
    candidates.push({line,index,score:Number(date)*4+Number(action)*2+Number(place)});
  }
  if (!candidates.length && redacted) return '點開看內容';
  // A complete lead already carrying three useful facts retains its original priority.
  const lead = candidates.slice(0,3);
  const keepLead = lead.length===3 && lead.every((c,i)=>c.index===i && c.score);
  const selected = keepLead ? lead : candidates.sort((a,b)=>b.score-a.score || a.index-b.index).slice(0,3).sort((a,b)=>a.index-b.index);
  const contiguous = selected.length===3 && selected.every((c,i)=>c.index===i);
  const excerpt = selected.map(c=>c.line).join('\n');
  return contiguous && count>3 && !excerpt.endsWith('…') ? excerpt+'…' : excerpt;
}
function boardCardCopy(rawTitle, body, fallback, ...details) {
  const generic = /^(?:一般|重要|系統|店內|門市|交班|交接|班務|資料|會議|活動)?(?:公告|通知|提醒|交接|安排|更新|說明|活動)$/;
  const withheld = () => ({title:typeof rawTitle === 'string' && generic.test(rawTitle.trim()) ? rawTitle.trim() : fallback,
    excerpt:'點開看內容',withheld:true});
  if (boardWithholdsText([rawTitle,body,...details])) return withheld();
  const safe = boardShareText(rawTitle).replace(/\s+/g,' ').trim();
  const masked = boardOnlyMask(safe) && safe !== rawTitle.trim();
  const lines = boardPublicLines(body,masked);
  if (lines.withheld) return withheld();
  return {title:(!masked && boardShareClip(safe,180)) || fallback,excerpt:boardExcerpt(lines)};
}
function shareField(value, fallback, type = '') {
  const safe = shareText(value);
  if (!safe) return fallback;
  const check = safe.normalize('NFKC').replace(/[\u200B-\u200F\u2060\uFEFF]/g, '');
  const audience = /結果|票數|誰投|投給|票選名單|投票紀錄|投票明細/;
  const visibility = /能看|可以看|可看|看[得不見到出]|可見|查[看閱詢]|可查|開[放啟]|閱覽|公開|顯示|僅|只有|只限|只供/;
  // 先檢查完整欄位，敏感資訊在摘要末端時也得換掉整段。
  const checkPrice = type !== 'order';
  if (!shareText(check) || (checkPrice && shareHasPrice(check)) ||
      /匿名|undefined|null|NaN/.test(check) || (audience.test(check) && visibility.test(check))) return fallback;
  if (type === 'order') return value;
  return shareClip(safe.replace(/[!！]+/g, ' ').trim() || fallback, 180);
}

function shareDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const date = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) return '';
  return (date.getUTCMonth() + 1) + '/' + date.getUTCDate() + '（' + WD[date.getUTCDay()] + '）';
}

function shareShift(key) {
  if (typeof key !== 'string') return '';
  const match = /^(\d{4}-\d{2}-\d{2})\|(am|pm)$/.exec(key);
  const date = match && shareDate(match[1]);
  return date ? date + sName(match[2]) : '';
}

function shareDeadline(until) {
  if (!Number.isSafeInteger(until) || until <= 0) return '';
  const date = new Date(until);
  if (!Number.isFinite(date.getTime())) return '';
  return date.toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).replace(/\s+/g, ' ');
}

function shareLine(text, maxLines = 1, color = '#292929') {
  return { type: 'text', text, size: 'sm', color, wrap: true, maxLines };
}
function shareRow(label, value, lines = 1) {
  return { type: 'box', layout: 'horizontal', spacing: 'md', contents: [
    { ...shareLine(label, 1, '#626262'), flex: 0 },
    { ...shareLine(value, lines), flex: 1 }
  ] };
}
function sharePanel(contents) {
  return { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: 'lg',
    backgroundColor: '#F5F5F5', cornerRadius: 'md', contents };
}

function dayReminderText(value) {
  if (typeof value !== 'string' || value.length > 4096) return '';
  const text = value.replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\uFE0F\u200D\u20E3]/gu, '')
    .replace(/[!！]+/g, '').trim().replace(/\s+/g, ' ');
  // 秘書的「電話轉接」是設備操作。只放行這個詞，號碼與其他欄位仍照原卡片規則檢查。
  return shareField(text.replace(/電話轉接/g, '轉接'), '') ? text : '';
}

/* 值班提醒卡（澤君 1130 12:36「沒有太陽月亮…設計還是很醜 給我用上蘋果設計」）：
   照 iOS 的 inset grouped list：白底、系統灰分組、太陽月亮用 app 同一組圖示與系統色，層次靠字級與灰階，名字一般字重全名。 */
const DAY_ICON = 'https://00sta751-dot.github.io/duty/icons/';   // 卡片在對方的 LINE 裡顯示，圖示一律用正式站的固定網址
const dayCardText = (t, o = {}) => ({ type: 'text', text: t, size: 'sm', color: '#1C1C1E', wrap: true, ...o });
function dayCardShift(icon, label, time, name) {
  const L2 = '#636366';
  return { type: 'box', layout: 'horizontal', paddingAll: 'md', contents: [
    { type: 'box', layout: 'vertical', width: '26px', justifyContent: 'center', contents: [{ type: 'image', url: DAY_ICON + icon + '.png', size: 'full', aspectRatio: '1:1' }] },
    { type: 'box', layout: 'vertical', paddingStart: 'md', flex: 0, justifyContent: 'center', contents: [dayCardText(label, { weight: 'bold' }), dayCardText(time, { size: 'xs', color: L2 })] },
    dayCardText(name, { size: 'md', align: 'end', gravity: 'center', flex: 1, color: name === '尚未排班' ? L2 : '#1C1C1E' })] };
}
function buildOpenShiftCard(id, shift, uri) {
  const k = dkey(id,shift), color = '#086A62';
  const date = Number(id.slice(5,7)) + '月' + Number(id.slice(8)) + '日 ' + wk(k);
  return {type:'flex', altText:date + ' ' + sName(shift) + '開放認領，先按先得', contents:{
    type:'bubble', size:'mega',
    body:{type:'box', layout:'vertical', paddingAll:'xl', spacing:'lg', backgroundColor:'#FFFFFF', contents:[
      dayCardText('空班認領', {size:'sm', weight:'bold', color}),
      dayCardText(date, {size:'xxl', weight:'bold'}),
      sharePanel([shareRow('班別',sName(shift)), shareRow('時間',hours(k))]),
      dayCardText('先按先得，點開班表確認接班。', {color:'#56565B'})
    ]},
    footer:{type:'box', layout:'vertical', paddingAll:'xl', paddingTop:'none', contents:[
      {type:'button',style:'primary',height:'sm',color,action:{type:'uri', label:'我來值',uri}}]}
  }};
}
function buildDayCard(record, uri) {
  const date = shareDate(record.id);
  if (!date) return null;
  const d = dateOf(record.id), weekday = d.getDay();
  const am = shareField(record.am, '尚未排班'), pm = shareField(record.pm, '尚未排班');
  const L2 = '#636366', L3 = '#3A3A3C', FILL = '#F2F2F7', SEP = '#E5E5EA', BLUE = shareStyles.day.color;
  const text = dayCardText, shift = dayCardShift;
  const rules = Array.isArray(record.reminders) ? record.reminders : defaultDayReminders();
  const groups = { all: [], am: [], pm: [] };
  for (const rule of rules) {
    if (!rule?.days?.includes(weekday)) continue;
    const t = dayReminderText(rule.text);
    if (t && groups[rule.shift]) groups[rule.shift].push(t);
  }
  const list = [];
  for (const [key, label, icon] of [['all', '全天', ''], ['am', '早值', 'sun'], ['pm', '晚值', 'moon']]) {
    if (!groups[key].length) continue;
    if (list.length) list.push({ type: 'separator', color: SEP });
    list.push({ type: 'box', layout: 'vertical', paddingAll: 'md', spacing: 'xs', contents: [
      { type: 'box', layout: 'baseline', spacing: 'sm', contents: [...(icon ? [{ type: 'icon', url: DAY_ICON + icon + '.png', size: 'sm' }] : []), text(label, { size: 'xs', weight: 'bold', color: L2, flex: 0 })] },
      ...groups[key].map(t => ({ type: 'box', layout: 'horizontal', spacing: 'sm', contents: [text('•', { flex: 0, color: L2 }), text(t, { flex: 1, color: L3 })] }))] });
  }
  const body = [
    { type: 'box', layout: 'horizontal', contents: [text('值班提醒', { size: 'xs', weight: 'bold', color: BLUE, flex: 0 }), text('農十六美家', { size: 'xs', color: L2, align: 'end', flex: 1 })] },
    text((d.getMonth() + 1) + '月' + d.getDate() + '日 週' + WD[weekday], { size: 'xxl', weight: 'bold' }),
    ...(shareField(record.holiday, '') ? [text(shareField(record.holiday, ''), { color: '#794353', size:'sm' })] : []),
    { type: 'box', layout: 'vertical', backgroundColor: FILL, cornerRadius: 'lg', contents: [
      shift('sun', '早值', hours(dkey(record.id, 'am')), am), { type: 'separator', color: SEP }, shift('moon', '晚值', hours(dkey(record.id, 'pm')), pm)] }];
  if (list.length) body.push(text('請同事注意', { size: 'xs', weight: 'bold', color: L2 }), { type: 'box', layout: 'vertical', backgroundColor: FILL, cornerRadius: 'lg', contents: list });
  return { type: 'flex', altText: shareClip(date + '值班提醒：早值 ' + am + '、晚值 ' + pm, 100), contents: {
    type: 'bubble', size: 'mega',
    body: { type: 'box', layout: 'vertical', paddingAll: 'xl', spacing: 'lg', backgroundColor: '#FFFFFF', contents: body },
    footer: { type: 'box', layout: 'vertical', paddingAll: 'xl', paddingTop: 'none', contents: [
      { type: 'button', style: 'primary', height: 'sm', color: BLUE, action: { type: 'uri', label: '看當天班表', uri } }] }
  } };
}

function buildSharedDaysCard(record, dates, uri) {
  if (!Array.isArray(record.days) || record.days.length !== dates.length) return null;
  const days = dates.map(id => record.days.find(day => day?.id === id));
  if (days.some(day => !day)) return null;
  const { title, dayLabels } = sharedDaysCaption(dates);
  const names = days.map(day => [shareField(day.am, '尚未排班'), shareField(day.pm, '尚未排班')]);
  const summaries = dayLabels.map((label, i) => label + ' ' + names[i].join('／'));
  let altText = title + '：' + summaries.join('、');
  if (altText.length > 100) {
    // 以整天為單位收尾，保留完整人名及早晚配對。
    let preview = title;
    for (let i = 0; i < days.length; i++) {
      const part = preview + (i ? '、' : '：') + summaries[i];
      const rest = '，另有 ' + (days.length - i) + ' 天';
      if (part.length + rest.length > 100) { altText = i ? preview + rest : title + '，點開查看早晚值班同事'; break }
      preview = part;
    }
  }
  // 澤君 1130：版面跟單日卡一致（Apple 分組、太陽月亮、不再每行重複「晚值 ·」）。
  const L2 = '#636366', L3 = '#3A3A3C', SEP = '#E5E5EA', BLUE = shareStyles.day.color;
  const icons = { all: '', am: 'sun', pm: 'moon' }, labels = { all: '全天', am: '早值', pm: '晚值' };
  const rules = (Array.isArray(record.reminders) ? record.reminders : defaultDayReminders())
    .filter(r => r && Object.hasOwn(labels, r.shift) && Array.isArray(r.days))
    .map(r => ({ text: dayReminderText(r.text), shift: r.shift, on: dates.filter(ds => r.days.includes(dateOf(ds).getDay())) }))
    .filter(r => r.text && r.on.length);
  // 全部選的日子都適用＝共同；過半適用＝共同但註明哪幾天除外；其餘只放在適用的那天。
  const short = ds => Number(ds.slice(5, 7)) + '/' + Number(ds.slice(8));
  const common = rules.filter(r => r.on.length === dates.length || r.on.length * 2 > dates.length)
    .map(r => ({ ...r, line: r.on.length === dates.length ? r.text : r.text + '（' + dates.filter(d => !r.on.includes(d)).map(short).join('、') + ' 除外）' }));
  const specific = rules.filter(r => !common.some(c => c.text === r.text && c.shift === r.shift));
  const group = contents => ({ type: 'box', layout: 'vertical', backgroundColor: '#F2F2F7', cornerRadius: 'lg', contents });
  const divider = { type: 'separator', color: SEP };
  const bullet = t => ({ type: 'box', layout: 'horizontal', spacing: 'sm', contents: [dayCardText('•', { flex: 0, color: L2 }), dayCardText(t, { flex: 1, color: L3 })] });
  const shiftHead = key => ({ type: 'box', layout: 'baseline', spacing: 'sm', contents: [...(icons[key] ? [{ type: 'icon', url: DAY_ICON + icons[key] + '.png', size: 'sm' }] : []), dayCardText(labels[key], { size: 'xs', weight: 'bold', color: L2, flex: 0 })] });
  const groupedList = items => {
    const out = [];
    for (const key of ['all', 'am', 'pm']) {
      const lines = items.filter(r => r.shift === key);
      if (!lines.length) continue;
      if (out.length) out.push(divider);
      out.push({ type: 'box', layout: 'vertical', paddingAll: 'md', spacing: 'xs', contents: [shiftHead(key), ...lines.map(r => bullet(r.line || r.text))] });
    }
    return out;
  };
  const first = dateOf(dates[0]), last = dateOf(dates[dates.length - 1]);
  const md = (d, withMonth) => (withMonth ? (d.getMonth() + 1) + '月' : '') + d.getDate() + '日';
  const contiguous = dates.every((ds, i) => !i || moveCalendarDate(dates[i - 1], 1) === ds);
  const heading = contiguous ? md(first, true) + '–' + md(last, first.getMonth() !== last.getMonth() || first.getFullYear() !== last.getFullYear())
    : md(first, true) + ' 等 ' + dates.length + ' 天';
  const subline = contiguous ? '週' + WD[first.getDay()] + '至週' + WD[last.getDay()] + '・' + dates.length + ' 天' : dates.map(short).join('、');
  function bubble(numbered) {
    const body = [
      { type: 'box', layout: 'horizontal', contents: [dayCardText('值班提醒', { size: 'xs', weight: 'bold', color: BLUE, flex: 0 }), dayCardText('農十六美家', { size: 'xs', color: L2, align: 'end', flex: 1 })] },
      { type: 'box', layout: 'vertical', contents: [dayCardText(heading, { size: 'xxl', weight: 'bold' }), dayCardText(subline, { size: 'sm', color: L2 })] }];
    for (const [i, day] of days.entries()) {
      const [am, pm] = names[i];
      const contents = [{ type: 'box', layout: 'vertical', paddingAll: 'md', paddingBottom: 'sm', contents: [dayCardText([shareDate(day.id), shareField(day.holiday, '')].filter(Boolean).join('・'), { size: 'sm', weight: 'bold', color: L2 })] },
        dayCardShift('sun', '早值', hours(dkey(day.id, 'am')), am), divider,
        dayCardShift('moon', '晚值', hours(dkey(day.id, 'pm')), pm)];
      const applies = specific.filter(r => r.on.includes(day.id));
      if (applies.length) {
        contents.push(divider, numbered
          ? { type: 'box', layout: 'vertical', paddingAll: 'md', contents: [dayCardText('當日提醒 ' + applies.map(r => specific.indexOf(r) + 1).join('、'), { color: L3 })] }
          : { type: 'box', layout: 'vertical', paddingAll: 'md', spacing: 'xs', contents: applies.map(r => ({ type: 'box', layout: 'baseline', spacing: 'sm', contents: [...(icons[r.shift] ? [{ type: 'icon', url: DAY_ICON + icons[r.shift] + '.png', size: 'sm' }] : []), dayCardText(r.text, { flex: 1, color: L3 })] })) });
      }
      body.push(group(contents));
    }
    if (common.length) body.push(dayCardText('請同事注意', { size: 'xs', weight: 'bold', color: L2 }), group(groupedList(common)));
    if (numbered && specific.length) body.push(dayCardText('當日提醒', { size: 'xs', weight: 'bold', color: L2 }), group([{ type: 'box', layout: 'vertical', paddingAll: 'md', spacing: 'xs', contents: specific.map((r, i) => bullet((i + 1) + '. ' + labels[r.shift] + '・' + r.text)) }]));
    return { type: 'bubble', size: 'mega', body: { type: 'box', layout: 'vertical', paddingAll: 'xl', spacing: 'lg', backgroundColor: '#FFFFFF', contents: body },
      footer: { type: 'box', layout: 'vertical', paddingAll: 'xl', paddingTop: 'none', contents: [
        { type: 'button', style: 'primary', height: 'sm', color: BLUE, action: { type: 'uri', label: '看這幾天班表', uri } }] } };
  }
  let contents = bubble(false);
  // 長篇且多天重複適用時，改在各日標註序號，完整條文只印一次。以 UTF-8 位元組計算 LINE 的 30 KB 上限。
  const byteLength = value => encodeURIComponent(JSON.stringify(value)).replace(/%[0-9A-F]{2}/g, 'x').length;
  if (byteLength(contents) >= 30000) {
    contents = bubble(true);
    if (byteLength(contents) >= 30000) return null;
  }
  return { type: 'flex', altText, contents };
}

function buildShareCard(type, record) {
  if (!Object.prototype.hasOwnProperty.call(shareStyles, type) || !record || !validSharedId(record.id) ||
      (CFG.liffId || '').length > 1000 || !/^[\w-]+$/.test(CFG.liffId || '')) return null;
  const uri = 'https://liff.line.me/' + CFG.liffId + '?open=' + type + '&id=' + encodeURIComponent(record.id);
  if (uri.length > 1000) return null;

  const style = shareStyles[type];
  const details = [];
  const divider = { type: 'separator', color: '#E0E0E0' };
  let title, previewAction, previewSubject, previewEnd = '', headerNote = '', tag = style.tag, button = style.button;
  if (type === 'poll' || type === 'order') {
    const poll = type === 'poll';
    title = shareField(record.title, poll ? '請選出你的偏好' : '一起訂餐', type);
    const deadline = shareDeadline(record.until);
    const deadlineRow = shareRow('截止', record.closed ? '已截止，可點開查看' : deadline || '由發起人截止');
    previewAction = record.closed ? (poll ? '查看已截止的投票' : '查看已截止的點餐') : (poll ? '請投票' : '請點餐');
    if (deadline && !record.closed) previewEnd = '（' + deadline + ' 截止）';
    if (poll) {
      headerNote = [record.multi ? '可複選' : '單選', record.publicNames === false ? '不公開名字' : ''].filter(Boolean).join('・');
      const options = Array.isArray(record.options) ? record.options : [];
      const list = options.slice(0, 3).map((option, i) => shareRow(String(i + 1),
        shareField(typeof option === 'string' ? option : option?.label, '選項 ' + (i + 1))));
      if (options.length > 3) list.push(shareLine('…等 ' + options.length + ' 個選項', 1, '#626262'));
      if (!list.length) list.push(shareLine('點開投票看選項'));
      details.push(sharePanel([shareLine('選項', 1, '#626262'), ...list]), deadlineRow);
    } else {
      const count = Array.isArray(record.items) ? record.items.length : 0;
      details.push(shareRow('店家', shareField(record.shop, '請見點餐頁', type), 2),
        shareRow('菜單', count ? '可選 ' + count + ' 種' : '點開查看餐點'),
        ...(Array.isArray(record.groups) && record.groups.length ? [shareRow('每份選', shareField(record.groups.map(g => g.name).join('、'), '點開查看', type), 2)] : []),
        divider, deadlineRow);
      if (record.manage && Array.isArray(record.missing) && record.missing.length)
        details.push(shareLine('還沒點：' + record.missing.map(name => shareField(name,'同事')).join('、'),0));
    }
  } else if (type === 'result') {
    const result = shiftResultDetails(record);
    if (!result) return null;
    title = result.title;
    previewAction = title;
    const shifts = result.shifts.map(({k,by}) => [swapShiftLabel(k, true), shareField(by, '同事')]);
    previewSubject = shifts.map(([label,name]) => label + ' ' + name).join('、');
    details.push(sharePanel(shifts.map(([label,name]) => shareRow(label,name,2))));
    if (record.kind === 'cover') details.push(shareRow('原班主', shareField(record.from,'同事')));
  } else if (type === 'cover') {
    const shift = shareShift(record.k);
    if (!shift) return null;
    const name = shareField(record.from,'同事');
    title = name + '在找人代班';
    previewAction = '徵代班'; previewEnd = '・' + shift;
    details.push(sharePanel([shareRow('班次',shift),shareRow('發起人',name)]));
    if (record.note && !record.targets?.length) details.push(shareRow('附言',shareField(record.note,'請見徵代班頁'),3));
  } else if (type === 'day') {
    const dates = sharedDates(record.id);
    if (!dates) return null;
    if (dates.length === 1 && ['am','pm'].includes(record.shift)) return buildOpenShiftCard(record.id, record.shift, uri + '&shift=' + record.shift);
    return dates.length === 1 ? buildDayCard(record, uri) : buildSharedDaysCard(record, dates, uri);
  } else if (type === 'event') {
    const copy = boardCardCopy(record.name,record.desc,'店裡的活動安排',record.time,record.place,record.date);
    title = copy.title;
    const date = shareDate(record.date);
    const detail = (value, format) => copy.withheld
      ? {text:typeof value === 'string' && format.test(value.trim()) ? value.trim() : ''} : boardDetail(value);
    const time = detail(record.time,/^(?:[01]?\d|2[0-3]):[0-5]\d$/);
    const place = detail(record.place,/^(?:[一二三四五六七八九十\d]{1,3}樓)?(?:門市|櫃台|會議室|接待區)$/);
    details.push(sharePanel([shareRow('日期', date || '日期待確認'),
      shareRow('時間', time.text || '時間待確認', 2)]),
      shareRow('地點', place.text || '請見活動頁', 2));
    const hiddenDetails = !date && !time.text && !place.text && (time.redacted || place.redacted);
    const excerpt = copy.excerpt || (hiddenDetails ? '點開看內容' : '');
    if (excerpt) { details.push(shareLine(excerpt,4)); previewSubject = title + '｜' + excerpt.replace(/\n/g,' '); }
    previewAction = '看活動';
    if (date) previewEnd = '（' + date.replace(/（.）$/, '') + '）';
  } else if (type === 'notice') {
    const copy = boardCardCopy(record.title,record.body,'給同事的提醒');
    title = copy.title;
    const excerpt = copy.excerpt;
    if (excerpt) details.push(shareLine(excerpt, 4));
    if (record.pin) tag = '重要公告';
    previewAction = tag;
    previewSubject = excerpt ? title + '｜' + excerpt.replace(/\n/g, ' ') : title;
  } else {
    const name = shareField(record.from, '同事');
    const acrossYears = typeof record.a === 'string' && typeof record.b === 'string' && !!record.b &&
      record.a.slice(0, 4) !== record.b.slice(0, 4);
    const offered = swapShiftLabel(record.a, acrossYears);
    title = name + '想跟你換班';
    previewAction = '';
    previewSubject = name;
    previewEnd = offered ? '想用 ' + offered + '跟你換班' : '想跟你換班';
    if (record.b) {
      button = '回覆換班';
      const to = shareField(record.to, '你');
      const requested = swapShiftLabel(record.b, acrossYears);
      const sides = (offered || '班次待確認') + ' ⇄ ' + to + ' ' + (requested || '班次待確認');
      details.push(sharePanel([shareLine(name + ' ' + sides, 6)]));
      if (offered && requested) {
        previewSubject = shareClip(name, 18) + ' ' + offered + ' ⇄ ' + shareClip(to, 18) + ' ' + requested;
        previewEnd = '，請回覆換班';
      }
    } else {
      details.push(sharePanel([shareRow('他的班', offered || '班次待確認')]));
      previewEnd += '，請挑一班或回覆「不方便」';
    }
    if (typeof record.note === 'string' && record.note.trim()) details.push(shareRow('附言', shareField(record.note, '請見換班頁'), 2));
    details.push(shareLine(record.b ? '確認這兩班能不能對調，再選「同意換班」或「不方便」。' :
      '從自己的班裡挑一班跟他換，也可以回覆「不方便」。', 3, '#525252'));
  }

  const prefix = previewAction ? previewAction + '：' : '';
  const limit = 100-prefix.length-previewEnd.length, subject = previewSubject || title;
  const preview = type === 'notice' || type === 'event' ? boardShareClip(subject,limit) || boardShareClip(title,limit) : shareClip(subject,limit);
  const altText = prefix + preview + previewEnd;
  const header = [{ type: 'text', text: tag, size: 'xs', weight: 'bold', color: style.tagColor || '#FFFFFF', flex: 0 }];
  if (headerNote || style.note) header.push({ type: 'text', text: headerNote || style.note, size: 'xs', color: style.note && !headerNote ? '#BDBDBD' : '#FFFFFF', align: 'end', flex: 1 });
  const action = { type: 'uri', label: button, uri };
  return { type: 'flex', altText, contents: {
    type: 'bubble', size: 'mega',
    ...(type === 'notice' ? { action } : {}),
    header: { type: 'box', layout: 'horizontal', paddingAll: 'lg', paddingTop: 'md', paddingBottom: 'md',
      spacing: 'sm', backgroundColor: style.color, contents: header },
    body: { type: 'box', layout: 'vertical', backgroundColor: '#FFFFFF', paddingAll: 'lg', spacing: 'lg', contents: [
      { ...shareLine(title, 3), size: 'xl', weight: 'bold' }, ...details
    ] },
    footer: { type: 'box', layout: 'vertical', backgroundColor: '#FFFFFF', paddingAll: 'lg', paddingTop: '0px', contents: [
      { type: 'button', style: 'primary', height: type === 'notice' ? 'md' : 'sm', color: style.color, action }
    ] }
  } };
}

async function copyShareLink(uri, type, reason = '') {
  let copied = false;
  try {
    await navigator.clipboard.writeText(uri);
    copied = true;
  } catch (e) {
    // 舊版 WebView 沒有 Clipboard API，仍可試系統複製指令。
    if (typeof document.execCommand === 'function') {
      const field = el('textarea'), previous = document.activeElement;
      field.value = uri; field.readOnly = true;
      field.style.cssText = 'position:fixed;top:0;left:-9999px;font-size:16px';
      document.body.append(field);
      try { field.select(); field.setSelectionRange(0, uri.length); copied = document.execCommand('copy') }
      catch (ignored) { /* 留給下方的手動複製 */ }
      finally { field.remove(); if (previous && previous.focus) previous.focus({ preventScroll: true }) }
    }
  }
  if (copied) toast(reason ? reason + '，已複製連結' : type === 'cover' ? '已複製徵代班連結，可貼給同事或群組' : type === 'swap' ? '已複製連結，貼給對方就可以' : '已複製連結，貼到群組就可以');
  else open({ t: 'copyOrder', title: '複製分享連結', text: uri, shareLink: true, shareType:type, reason });
}

let sharingRecord = false;
async function shareRecord(type, record, individual = false) {
  if (sharingRecord) return;
  if (lineStarting) { toast('正在連接 LINE，請稍後再點分享'); return }
  if (DEV && Object.prototype.hasOwnProperty.call(shareStyles, type) && validSharedId(record?.id) &&
      (type !== 'day' || sharedDates(record.id)) && /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(location.origin)) {
    const localLink = location.origin + location.pathname + '?' + targetQuery({type, id:record.id, shift:type === 'day' && ['am','pm'].includes(record.shift) ? record.shift : ''});
    return copyShareLink(localLink, type);
  }
  const message = buildShareCard(type, record);
  if (!message) { toast('這筆資料暫時無法分享'); return }
  sharingRecord = true;
  try {
    if (type === 'cover' && (typeof liff === 'undefined' || !liff.isInClient?.())) {
      return await copyShareLink(message.contents.footer.contents[0].action.uri, type);
    }
    let pickerAttempted = false;
    try {
      if (!liffInitFailed && typeof liff !== 'undefined' && typeof liff.isLoggedIn === 'function' && liff.isLoggedIn() &&
          typeof liff.isApiAvailable === 'function' && liff.isApiAvailable('shareTargetPicker') && typeof liff.shareTargetPicker === 'function') {
        // 保留原本的點擊手勢，開啟選擇器前不等待任何非同步動作。
        pickerAttempted = true;
        const result = await liff.shareTargetPicker([message], { isMultiple: type !== 'swap' && !individual });
        if (result && result.status === 'success') { toast('已分享到 LINE'); return true }
        return; // undefined 代表關閉選擇器
      }
    } catch (e) {
      if (e && (e.name === 'AbortError' || /cancel(?:led|ed)?|user abort/i.test(e.code || e.message || ''))) return;
    }
    // 電腦瀏覽器只是還沒用 LINE 登入過：先給登入（一次就好），登入後再按分享就會跳 LINE 選人、傳卡片。
    if (!pickerAttempted && !liffInitFailed && typeof liff !== 'undefined' && typeof liff.isInClient === 'function' && !liff.isInClient() &&
        typeof liff.isLoggedIn === 'function' && !liff.isLoggedIn() && typeof liff.login === 'function') {
      open({ t: 'copyOrder', title: '用 LINE 傳卡片', text: message.contents.footer.contents[0].action.uri, shareLink: true, lineLogin: true, target: { type, id: record.id, shift: type === 'day' ? record.shift : undefined } });
      return;
    }
    const browser = window.matchMedia?.('(pointer: coarse)').matches ? '這個瀏覽器' : '這台電腦的瀏覽器';
    await copyShareLink(message.contents.footer.contents[0].action.uri, type,
      pickerAttempted ? 'LINE 選人畫面沒能開啟' : browser + '不能直接傳卡片');
  } finally { sharingRecord = false }
}

/* ---------- 使用教學 ---------- */
// 各步的條件與正式功能使用同一份後端權限。since 留給只介紹新版功能的播放清單。
function tourSteps(state) {
  if (!state?.me || state.need) return [];
  const steps = [];
  function add(id, tab, title, body, selector, ripple = false, since = 1) {
    steps.push({id, tab, title, body, selector, ripple, since});
  }
  add('welcome', 'roster', '從 LINE 群組開值班表', '不用註冊。第一次點連結或卡片，選自己的名字等澤君核准。', '#title');
  add('next', 'roster', '你的下一班', '點這張卡片，可在月曆選取那一天，查看早晚班。', '#next .next');
  if (hasStoreOps(state) && state.storeOps[ym]?.rules?.length) add('dutyRules', 'roster', '值班須知', '點開可看這個月的全部條文，再點一次就能收起。', '#dutyRulesToggle', false, 2);
  add('calendar', 'roster', '在月曆找自己的班', hasStoreOps(state) ? '藍色是你的班。摺角寫當天的行程，日期旁的小蛋糕表示有同事生日。' : '太陽是早班，月亮是晚班。藍色的是你的班。', '#days .dc.me');
  add('day', 'roster', '點日期，看誰值班', '早晚班人名都在這。點「分享值班提醒」就能選日期傳到群組。', '#dayd', true);
  add('swap', 'roster', '先選你想換的班', '在自己的班按「換班」，先選同事，再選你想值的那一班。', '#swap-peer', true);
  add('swapOffer', 'roster', '選你拿來交換的班', '這裡會帶入你剛點的班，也可以改選。如果從同事的班按「跟他換」，就從這一步開始。', '#swap-own', true);
  add('swapConfirm', 'roster', '核對這兩班', '送出前看清楚兩人的日期和班別。對方按「同意換班」後，班表才會更新，也可以回覆「不方便」。', '#swap-preview');
  add('postCover', 'roster', '臨時有事找代班', '在自己的班按「找代班」，有空的同事就能接手。', '#dayd .find-cover', true);
  add('cover', 'roster', '有人在找代班', '有人找代班時，班表上方會列出來。有空就按「我可以」再確認。', '#covers .row', true);
  add('holiday', 'roster', '看看哪幾天放假', '月曆上方的卡片寫了假期日期，點一下，月曆會標出那幾天。', '#holidayFeature .fest-card', true);
  add('months', 'roster', '看上個月或下個月', '左右箭頭切換月份。看其他月份時，按「本月」就能回來。', '#mon');
  add('board', 'board', '公布欄', '在這裡看店裡的公告、活動時間和地點。', '#p-board h1');
  if (hasStoreOps(state) && state.storeOps[ym]?.cleaning?.length) add('storeOps', 'board', '查看本月分工', '展開清潔區域，查看班表登記的人員與工作內容。', '#store-cleaning summary');
  if (Array.isArray(state.openShifts)) add('claimShift', 'roster', '空班可以認領', '從清單點進日期，按「我來值」再確認。', '#openShiftList .open-shift-link');
  add('community', 'community', '投票・點餐', '沒投的票、還沒點的餐，都在「待你回覆」。點進去就能選。', '#communityList .community-heading-list');
  add('wish', 'wish', '想跟澤君說什麼', '點「我要許願」寫下來，只有澤君和店長看得到。回覆也在這一頁。', '#wishBtn');

  if (state.editor) {
    add('edit', 'roster', '修改早班或晚班', '點日期，按「修改早晚班」選人。要接著改別天，直接點月曆日期，改好按「完成修改」。', '#dayEdit', true);
    if (Array.isArray(state.rosterNames)) {
      add('import', 'admin', '從 Excel 匯入班表', hasStoreOps(state) ? '選擇班表後，先核對班次和店務資料。原表缺少的資料會保留原狀。' : '點「選擇班表」，先預覽再確認。匯入後可以還原。', '#rosterImportOpen');
      if (Object.prototype.hasOwnProperty.call(state, 'lastDeletion')) {
        add('deleteMonth', 'admin', '刪掉整個月的班表', '先選月份，看清楚會刪幾班，再確認。剛刪的月份可以還原。', '#rosterDeleteOpen');
      }
    }
    if (Number.isInteger(state.reminderRev)) {
      add('reminders', 'admin', '改值班提醒的內容', '點「編輯提醒清單」，改好後儲存。下次分享就用新內容。', '#dayReminderEdit');
    }
    if (state.holidayEditor) {
      add('manageHolidays', 'admin', '新增或修改假期', '點「管理假期」加新的假期，或點已有的假期改日期。', '#holidayManage');
    }
    add('create', 'community', '請大家投票或點餐', '點「發起投票」列選項，或點「發起點餐」填菜單。', '#communityCreate');
  }
  if (state.admin) {
    add('approve', 'admin', '核准新同事', '點待核准的名字，核對 LINE 暱稱，再按「核准」。', '#adminPend .row');
    add('members', 'admin', '查看同事的權限', '點「成員名單」找到同事，按名字旁的「權限」就能改。', '#memberMenu .row');
    add('log', 'admin', '查誰改過班表', '點「操作紀錄」看誰在什麼時候改了班，最新一筆在最上面。', '#adminLog .row:last-child');
    if (Array.isArray(state.wishes) && !state.wishReadOnly) {
      add('reply', 'wish', '回覆同事的願望', '點願望旁的「回覆」，對方會在「我許的願」看到。', '#wishList .note .act');
    }
  }
  add('howto', 'roster', '想再看一次教學', '回到班表，點標題旁的「怎麼用」，就能再走一次。', '#tourLaunch');
  return steps;
}

// 所有範例只供這一次同步繪圖。只用實際的畫面元件，不呼叫業務動作或儲存頁籤。
function showTourStep(step, session) {
  if (!session.tourOrigin) {
    session.tourOrigin = {tab, ym, selDay, nextOpen, calendarEditor, highlightedHoliday,
      scrollX: window.scrollX, scrollY: window.scrollY,
      holidayScroll: $('holidayFeature').firstElementChild?.scrollLeft || 0, account: S.wishScope};
  }
  const origin = session.tourOrigin;
  if (session.demoView && view === session.demoView) {
    view = null;
    sheet.classList.remove('on');
    scrim.classList.remove('on');
    syncInteraction();
  }
  session.demoView = null;
  const previous = document.querySelector('[data-tour-step-target]');
  previous?.removeAttribute('data-tour-step-target');
  session.sample = false;
  const live = S, previousRetry = rosterRetry, previousBatch = batchResult;
  const preview = {...live};
  tab = step.tab;
  ym = origin.ym;
  selDay = '';
  nextOpen = false; calendarEditor = null;
  highlightedHoliday = '';
  let keyToShow = '';
  let holidayStart = '';
  const sampleName = me === '示範同事' ? '示範夥伴' : '示範同事';
  const swapStep = ['swap', 'swapOffer', 'swapConfirm'].includes(step.id);
  try {
    S = preview;
    if (step.id === 'edit') selDay = ym + '-01';
    // 日期明細與換班選人優先用本人未結束的班。尚未排班也能看到操作的位置。
    if (swapStep || ['next', 'calendar', 'day', 'postCover'].includes(step.id)) {
      const future = myKeys().filter(k => !shiftEnded(k));
      const available = swapStep || step.id === 'postCover' ? future.filter(canRequestCover) : future;
      keyToShow = available.find(k => k.startsWith(ym + '-')) || available[0];
      if (!keyToShow || (swapStep && !rosterKeys().some(k => ok(keyToShow, k)))) {
        const first = moveCalendarDate(todayStr(), 1);
        keyToShow = first + '|am';
        preview.roster = {
          [keyToShow]: me, [first + '|pm']: sampleName,
          [moveCalendarDate(first, 2) + '|am']: sampleName
        };
        if (Array.isArray(preview.myShiftKeys)) preview.myShiftKeys = [keyToShow];
        preview.activeShiftOwners = {};
        preview.swapIdentityConflicts = {}; preview.swapUnconfirmedShifts = [];
        preview.reqs = []; preview.covers = []; preview.busySlots = [];
        session.sample = true;
      }
      if (step.id === 'day' && !session.sample) {
        // 優先示範同月份早晚班都有人的平日，兩班人名與分享入口可放在一起讀。
        const month = keyToShow.slice(0,7);
        const eventDays = new Set((preview.events || []).map(event => event.date));
        const plainDay = available.find(k => k.startsWith(month) && roster()[other(k)] &&
          !holidayOn(k.slice(0,10)) && !eventDays.has(k.slice(0,10)));
        if (plainDay) keyToShow = plainDay;
      }
      if (step.id !== 'next') ym = keyToShow.slice(0, 7);
      if (swapStep || ['day','postCover'].includes(step.id)) selDay = keyToShow.slice(0, 10);
    }
    if (step.id === 'claimShift' && !(preview.openShifts || []).some(slot=>availableShift(slot.k))) {
      const sampleKey=moveCalendarDate(todayStr(),2)+'|pm';
      preview.roster={...preview.roster};
      delete preview.roster[sampleKey];
      preview.openShifts=[{k:sampleKey,rev:0}];
      session.sample=true;
    }
    if (step.id === 'cover') {
      const entry = preview.covers.find(c => c.state === 'open' && !myParty(c, 'from') &&
        recordOwnerMatches(c.k, c.from) && !shiftEnded(c.k) && canCover(me, c.k));
      if (!entry) {
        const date = moveCalendarDate(todayStr(), 2);
        const coverKey = date + '|am';
        preview.roster = {...preview.roster, [coverKey]: sampleName, [date + '|pm']: ''};
        if (Array.isArray(preview.myShiftKeys)) preview.myShiftKeys = preview.myShiftKeys.filter(k => k.slice(0,10) !== date);
        preview.activeShiftOwners = {...preview.activeShiftOwners};
        delete preview.activeShiftOwners[coverKey];
        preview.covers = [{id:'tour-cover', k:coverKey, from:sampleName, state:'open'}];
        session.sample = true;
      }
    }
    if (step.id === 'holiday') {
      const sorted = (preview.holidays || []).slice().sort((a,b) => a.start.localeCompare(b.start));
      const holiday = sorted.find(h => h.start.slice(0,7) <= ym && ym <= h.end.slice(0,7)) ||
        sorted.find(h => h.start.slice(0,7) > ym) || sorted[sorted.length - 1];
      if (holiday) {
        if (ym < holiday.start.slice(0,7) || ym > holiday.end.slice(0,7)) ym = holiday.start.slice(0,7);
        holidayStart = holiday.start;
      } else {
        holidayStart = ym + '-12';
        preview.holidays = [{name:'示範連假', start:holidayStart, end:ym + '-14', icon:'flag'}];
        session.sample = true;
      }
      highlightedHoliday = ym + '/' + holidayStart;
    }
    if (step.id === 'community' && !(preview.polls || []).some(x => !x.closed && !x.voted) &&
        !(preview.orders || []).some(x => !x.closed && !x.ordered)) {
      preview.polls = [...(preview.polls || []),
        {id:'tour-poll', title:'店聚哪天方便？（示範）', at:now(), until:0, voters:0, voted:false}];
      session.sample = true;
    }
    if (step.id === 'approve' && !preview.pending?.length) {
      preview.pending = [{name:sampleName, nick:'新同事', sub:'tour-member'}];
      session.sample = true;
    }
    if (step.id === 'reply') {
      // 投影畫面時也不會把同事原本的私密願望放進示範。
      preview.wishes = [{id:'tour-wish', by:sampleName, at:'', text:'想在茶水間放一個杯架。'}];
      session.sample = true;
    }
    // 用管理頁原有的按鈕示範；未確認的真實操作留到教學結束再處理。
    if (step.id === 'import' || step.id === 'deleteMonth') {
      if (rosterRetry || batchResult) { rosterRetry = batchResult = null; session.sample = true }
      if (step.id === 'deleteMonth' && !scheduledMonths().length) {
        preview.roster = {...live.roster, [ym + '-01|am']: sampleName};
        session.sample = true;
      }
    }
    render();
    if (swapStep) {
      session.demoView = {t:'pick', k:keyToShow};
      if (step.id !== 'swap') {
        const target = rosterKeys().find(k => ok(keyToShow, k));
        Object.assign(session.demoView, {b:target, to:shiftOwner(target)});
      }
      open(session.demoView);
    }
    let target = document.querySelector(step.selector);
    if (step.id === 'calendar') {
      target = $('days').querySelector('[data-date="' + keyToShow.slice(0,10) + '"]');
    } else if (step.id === 'cover') {
      target = Array.from($('covers').children).find(node => node.querySelector('button'));
    } else if (step.id === 'holiday') {
      target = $('holidayFeature').querySelector('[data-start="' + holidayStart + '"]');
    } else if (step.id === 'day' && target.offsetHeight > Math.min(225, window.innerHeight * .4)) {
      target = target.querySelector('.day-share');
    }
    target.dataset.tourStepTarget = step.id;
    return target;
  } finally {
    S = live; rosterRetry = previousRetry; batchResult = previousBatch;
  }
}

function clearTourStep(session) {
  const origin = session.tourOrigin;
  if (!origin) return;
  session.tourOrigin = null;
  document.querySelector('[data-tour-step-target]')?.removeAttribute('data-tour-step-target');
  if (session.demoView && view === session.demoView) {
    view = null;
    sheet.classList.remove('on');
    scrim.classList.remove('on');
    $('sb').replaceChildren();
    $('st').textContent = $('ss').textContent = '';
  }
  session.demoView = null;
  if (S && S.wishScope === origin.account) {
    tab = origin.tab; ym = origin.ym; selDay = origin.selDay;
    nextOpen = origin.nextOpen; calendarEditor = origin.calendarEditor; highlightedHoliday = origin.highlightedHoliday;
    render();
    const gallery = $('holidayFeature').firstElementChild;
    if (gallery) gallery.scrollLeft = origin.holidayScroll;
    window.scrollTo(origin.scrollX, origin.scrollY);
  }
  syncInteraction();
}

/* 教學的外框和氣泡共用同一個位置狀態。切步只改目的地，保留正在畫的位置和速度。 */
const tourPresentation = (() => {
  const layer = $('tourLayer'), bubble = $('tourBubble'), tip = layer.querySelector('.tour-tip');
  const hole = $('tourHole'), ring = $('tourRing'), spot = $('tourSpot'), edge = $('tourEdge');
  const ripple = $('tourRipple'), motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const gap = 14, omega = 2 * Math.PI / .37; // 臨界阻尼，response 0.37 秒
  let target = null, dimensions, pose = null, velocity = [], baseWidth, baseHeight;
  let frame = 0, lastTime = 0, trackUntil = 0, closeTimer = 0, feedback, copyFade, pulsePending = false;
  let pendingStep = null, swapTimer = 0;
  const clamp = (value, min, max) => Math.max(min, Math.min(value, Math.max(min, max)));
  const place = (x, y) => 'translate(' + x + 'px,' + y + 'px)';

  function measureRoom() {
    const viewport = window.visualViewport;
    const css = getComputedStyle(layer);
    const x = viewport?.offsetLeft || 0, y = viewport?.offsetTop || 0;
    const left = x + parseFloat(css.paddingLeft), top = y + parseFloat(css.paddingTop);
    const right = x + (viewport?.width || innerWidth) - parseFloat(css.paddingRight);
    const bottom = y + (viewport?.height || innerHeight) - parseFloat(css.paddingBottom);
    bubble.style.maxWidth = Math.max(1, right - left) + 'px';
    dimensions = {left, top, right, bottom, w:bubble.offsetWidth, h:bubble.offsetHeight};
  }

  function scrollToTarget() {
    const behavior = motion.matches ? 'instant' : 'smooth';
    // 面板能上下捲，假期字卡能左右捲。只移動擋住這個元件的那一層。
    for (let p = target.parentElement; p && p !== document.body; p = p.parentElement) {
      const css = getComputedStyle(p);
      const canY = p.scrollHeight > p.clientHeight + 1 && /(auto|scroll)/.test(css.overflowY);
      const canX = p.scrollWidth > p.clientWidth + 1 && /(auto|scroll)/.test(css.overflowX);
      if (!canX && !canY) continue;
      const r = target.getBoundingClientRect(), container = p.getBoundingClientRect();
      const top = canY && (r.top < container.top || r.bottom > container.bottom)
        ? r.top - container.top - (p.clientHeight - r.height) / 2 : 0;
      const left = canX && (r.left < container.left || r.right > container.right)
        ? r.left - container.left - (p.clientWidth - r.width) / 2 : 0;
      if (top || left) p.scrollBy({top, left, behavior});
    }
    if (target.closest('#navigation,#sheet') || (mobileDay.matches && target.closest('#dayDetail'))) return;
    const r = target.getBoundingClientRect(), d = dimensions;
    const top = d.top + 5;
    const bottom = innerWidth < 960 ? Math.min(d.bottom, $('navigation').getBoundingClientRect().top - 5) : d.bottom;
    const roomBelow = r.bottom + gap + d.h <= d.bottom;
    const roomAbove = r.top - gap - d.h >= d.top;
    const roomSide = Math.max(r.left - d.left, d.right - r.right) >= gap + d.w;
    if (r.top >= top && r.bottom <= bottom && (roomBelow || roomAbove || roomSide)) return;
    const room = bottom - top - r.height;
    let idealTop = top + Math.max(0, room / 2);
    if (!roomSide && room >= d.h + gap) {
      idealTop = top + (room - d.h - gap) / 2;
      if (r.top > (top + bottom - r.height) / 2) idealTop += d.h + gap;
    }
    window.scrollBy({top:r.top - idealTop, behavior});
  }

  function destination() {
    const r = target.getBoundingClientRect(), d = dimensions;
    const x = r.left - 3, y = r.top - 3, w = r.width + 6, h = r.height + 6;
    const middleX = x + w / 2, middleY = y + h / 2;
    const horizontal = clamp(middleX - d.w / 2, d.left, d.right - d.w);
    const vertical = clamp(middleY - d.h / 2, d.top, d.bottom - d.h);
    // 選一側能整張放下的空間。桌面優先用左右，保留下方月曆。
    const sides = {
      right:[x + w + gap, vertical, d.right - (x + w + gap + d.w)],
      left:[x - gap - d.w, vertical, x - gap - d.w - d.left],
      below:[horizontal, y + h + gap, d.bottom - (y + h + gap + d.h)],
      above:[horizontal, y - gap - d.h, y - gap - d.h - d.top]
    };
    if (mobileDay.matches && target.closest('#dayDetail')) {
      const abovePanel = $('dayDetail').getBoundingClientRect().top - gap - d.h;
      return [x, y, w, h, horizontal, clamp(abovePanel, d.top, d.bottom - d.h)];
    }
    const order = innerWidth >= 960 ? ['right','left','below','above'] : ['below','above','right','left'];
    const choice = order.find(side => sides[side][2] >= 0) ||
      order.reduce((best, side) => sides[side][2] > sides[best][2] ? side : best);
    const [bx, by] = sides[choice];
    return [x, y, w, h, clamp(bx, d.left, d.right - d.w), clamp(by, d.top, d.bottom - d.h)];
  }

  function draw() {
    const [x, y, w, h, bx, by] = pose;
    const transform = place(x,y) + ' scale(' + w / baseWidth + ',' + h / baseHeight + ')';
    hole.style.transform = ring.style.transform = transform;
    bubble.style.transform = place(bx,by);
    const midX = x + w / 2, midY = y + h / 2;
    const d = dimensions;
    let tx = clamp(midX - bx, 16, d.w - 16), ty = clamp(midY - by, 16, d.h - 16);
    let showTip = true;
    if (y + h <= by) ty = 0;
    else if (by + d.h <= y) ty = d.h;
    else if (x + w <= bx) tx = 0;
    else if (bx + d.w <= x) tx = d.w;
    else showTip = false;
    tip.style.opacity = showTip ? '1' : '0';
    tip.style.transform = place(bx + tx - 6, by + ty - 6) + ' rotate(45deg)';
    ripple.style.transform = place(midX - 18, midY - 18);
  }

  function refresh(now) {
    frame = 0;
    if (!target?.isConnected) return;
    const goal = destination();
    const dt = Math.max(0, (now - lastTime) / 1000), decay = Math.exp(-omega * dt);
    lastTime = now;
    let moving = false;
    if (!pose || motion.matches) {
      pose = goal;
      velocity = goal.map(() => 0);
    } else {
      for (let i = 0; i < goal.length; i++) {
        const distance = pose[i] - goal[i], tail = velocity[i] + omega * distance;
        const remaining = (distance + tail * dt) * decay;
        const speed = (velocity[i] - omega * tail * dt) * decay;
        if (remaining * distance < 0 || (Math.abs(remaining) < .15 && Math.abs(speed) < 2)) {
          pose[i] = goal[i]; velocity[i] = 0;
        } else {
          pose[i] = goal[i] + remaining; velocity[i] = speed; moving = true;
        }
      }
    }
    draw();
    if (pulsePending && pose.every((value,i) => Math.abs(value - goal[i]) < 2) && now >= trackUntil - 180) {
      pulsePending = false;
      const frames = motion.matches ? [{opacity:.48},{opacity:0}] :
        [{opacity:0,transform:'scale(.55)'},{opacity:.58,offset:.2},{opacity:0,transform:'scale(1.35)'}];
      feedback = ripple.firstElementChild.animate(frames,{duration:motion.matches ? 120 : 330,easing:'ease-out'});
    }
    if (moving || now < trackUntil) schedule();
  }

  function schedule() {
    if (frame || !target || pendingStep) return;
    // 從靜止重新開動時，上一幀可以是很久以前，速度要從現在開始算。
    if (performance.now() - lastTime > 90) lastTime = performance.now();
    frame = requestAnimationFrame(refresh);
  }
  function resize() {
    if (!target) return;
    measureRoom(); scrollToTarget(); schedule();
  }
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    if (target) { measureRoom(); schedule(); }
  }) : null;
  window.addEventListener('resize', resize);
  document.addEventListener('scroll', schedule, true);
  window.visualViewport?.addEventListener('resize', resize);
  window.visualViewport?.addEventListener('scroll', resize);
  motion.addEventListener('change', resize);

  function stopScrolling() {
    if (!target) return;
    window.scrollTo({left:window.scrollX,top:window.scrollY,behavior:'instant'});
    for (let p = target.parentElement; p && p !== document.body; p = p.parentElement) {
      if (p.scrollTop || p.scrollLeft) p.scrollTo({top:p.scrollTop,left:p.scrollLeft,behavior:'instant'});
    }
  }

  function display(element, step, index, count) {
    clearTimeout(closeTimer); cancelAnimationFrame(frame); frame = 0;
    copyFade?.cancel(); feedback?.cancel(); observer?.disconnect();
    stopScrolling(); target = element;
    const first = !pose;
    layer.hidden = false; layer.classList.remove('tour-closing');
    $('tourProgress').textContent = (index + 1) + '／' + count;
    $('tourSample').hidden = !step.sample;
    $('tourTitle').textContent = step.title; $('tourBody').textContent = step.body;
    $('tourBack').disabled = index === 0; $('tourNext').textContent = index === count - 1 ? '看完了' : '下一步';
    measureRoom();
    const rect = target.getBoundingClientRect();
    baseWidth = Math.max(1, rect.width + 6); baseHeight = Math.max(1, rect.height + 6);
    const radius = getComputedStyle(target).borderTopLeftRadius;
    const round = clamp((parseFloat(radius) || 0) * (radius.endsWith('%') ? Math.min(rect.width,rect.height) / 100 : 1) + 3, 5, Math.min(baseWidth,baseHeight) / 2);
    for (const shape of [hole, spot, edge]) {
      shape.setAttribute('width',baseWidth); shape.setAttribute('height',baseHeight); shape.setAttribute('rx',round);
    }
    scrollToTarget();
    pulsePending = !!step.ripple;
    lastTime = performance.now(); trackUntil = lastTime + 480;
    refresh(lastTime);
    if (first) layer.getBoundingClientRect(); // 先呈現起點，讓整片遮罩只在進入時淡入。
    layer.classList.add('tour-visible');
    if (!first && !motion.matches) copyFade = $('tourCopy').animate([{opacity:.15},{opacity:1}],{duration:145,easing:'ease-out'});
    observer?.observe(target); observer?.observe(bubble);
  }

  function show(element, step, index, count) {
    if (pose && motion.matches) {
      // 保留舊位置淡出。連按期間只保留最後一個步驟，不排隊播放。
      $('tourBack').disabled = index === 0;
      pendingStep = [element, step, index, count];
      cancelAnimationFrame(frame); frame = 0;
      observer?.disconnect();
      layer.classList.add('tour-soften');
      if (!swapTimer) swapTimer = setTimeout(() => {
        const next = pendingStep;
        swapTimer = 0; pendingStep = null;
        if (next) display(...next);
        layer.classList.remove('tour-soften');
      }, 75);
      return;
    }
    clearTimeout(swapTimer); swapTimer = 0; pendingStep = null;
    layer.classList.remove('tour-soften');
    display(element, step, index, count);
  }

  function hide(afterHide, immediate) {
    clearTimeout(closeTimer);
    clearTimeout(swapTimer); swapTimer = 0; pendingStep = null;
    stopScrolling(); observer?.disconnect();
    cancelAnimationFrame(frame); frame = 0; target = null; pose = null; pulsePending = false;
    feedback?.cancel(); copyFade?.cancel();
    layer.classList.add('tour-closing'); layer.classList.remove('tour-visible');
    const finish = () => {
      if (target) return;
      layer.hidden = true;
      layer.classList.remove('tour-soften');
      afterHide();
    };
    if (immediate) finish();
    else closeTimer = setTimeout(finish, 165);
  }
  return {show, hide};
})();

// 每個新功能步驟標註 since，再調高這個版本；看過舊版的人只走新增的步驟。
const TOUR_RELEASE = 2;
const seenTours = new Map(); // 瀏覽器停用本機儲存時，至少這次開頁不會重播。
const deferredTours = new Set();
let tourScheduled = false;

function seenTourRelease(scope) {
  const key = 'dutyTour/' + scope;
  return Math.max(seenTours.get(scope) || 0, Number(store.get(key)) || 0, Number(ss.get(key)) || 0);
}

function rememberTourRelease(scope, steps) {
  const key = 'dutyTour/' + scope;
  // 舊後端只有第 1 版步驟；等店務啟用後再介紹第 2 版。
  const release = Math.max(seenTourRelease(scope), ...steps.map(step => step.since));
  seenTours.set(scope, release);
  store.set(key, String(release));
  ss.set(key, String(release));
}

function scheduleTour() {
  if (tour || tourScheduled) return;
  tourScheduled = true;
  Promise.resolve().then(() => {
    tourScheduled = false;
    const scope = confirmedState?.wishScope;
    if (!scope || tour || busy || view || pendingShare || document.hidden ||
        !$('gate').hidden || document.body.classList.contains('stale')) return;
    const replay = manualTourScope === scope;
    manualTourScope = '';
    const seen = seenTourRelease(scope);
    if (!replay && seen >= TOUR_RELEASE) {
      // 沿用 v51/v52 的裝置紀錄；同一分頁日後讀不到其中一份時仍記得。
      const key = 'dutyTour/' + scope;
      if (Number(ss.get(key)) < seen) ss.set(key, String(seen));
      if (Number(store.get(key)) < seen) store.set(key, String(seen));
      return;
    }
    if (!replay && deferredTours.has(scope)) return;
    const steps = tourSteps(confirmedState).filter(step => step.since <= TOUR_RELEASE && (replay || step.since > seen));
    if (!steps.length) return;
    // 無法保存首次教學進度的瀏覽器，改由本人點「怎麼用」，免得每次開頁都打擾。
    if (!replay && !seen) {
      const key = 'dutyTour/' + scope;
      store.set(key, '0');
      if (store.get(key) !== '0') return;
    }
    tour = {scope, steps, index: 0, origin: document.activeElement};
    syncInteraction();
    displayTourStep(0);
    if (tour && !tour.closing) {
      // 在第一個打亮目標顯示後就記下。更新或關閉分頁時，不會再從頭自動播。
      rememberTourRelease(scope, steps);
      $('tourNext').focus({preventScroll: true});
    }
  });
}

function displayTourStep(index) {
  if (!tour || tour.closing || index < 0) return;
  if (index >= tour.steps.length) { endTour(true); return }
  const step = tour.steps[index];
  tour.target?.removeAttribute('data-tour-current');
  try {
    const target = showTourStep(step, tour);
    if (!target?.isConnected) throw Error('找不到教學位置');
    tour.index = index;
    tour.target = target;
    target.setAttribute('data-tour-current', '');
    $('tourLayer').dataset.step = step.id;
    tourPresentation.show(target, {...step, sample: !!tour.sample}, index, tour.steps.length);
    if (!$('tourLayer').contains(document.activeElement)) $('tourNext').focus({preventScroll:true});
  } catch (err) {
    deferredTours.add(tour.scope);
    endTour(false);
    toast('這一步暫時打不開。回班表點「怎麼用」可以再看一次。');
    console.error('教學步驟', step.id, err);
  }
}

function endTour(remember) {
  const session = tour;
  if (!session || (remember && session.closing)) return;
  session.closing = true;
  if (remember) rememberTourRelease(session.scope, session.steps);
  // 框還看得見時，底下的日期或面板也要留在原位。若登入失效則立即收起。
  tourPresentation.hide(() => {
    if (tour !== session) return;
    session.target?.removeAttribute('data-tour-current');
    delete $('tourLayer').dataset.step;
    try { clearTourStep(session) }
    finally {
      tour = null;
      syncInteraction();
      if (remember) {
        const origin = session.origin;
        const focus = origin !== document.body && origin?.isConnected && origin.getClientRects().length
          ? origin : tab === 'roster' ? $('tourLaunch') : $('tabs').querySelector('[aria-current="page"]');
        focus?.focus({preventScroll: true});
      }
    }
  }, !remember);
}

$('tourLaunch').onclick = () => {
  manualTourScope = confirmedState?.wishScope || '';
  scheduleTour();
};
$('tourNext').onclick = () => { if (tour) displayTourStep(tour.index + 1) };
$('tourBack').onclick = () => { if (tour) displayTourStep(tour.index - 1) };
$('tourSkip').onclick = () => endTour(true);

document.addEventListener('click', event => {
  if (tour && !$('tourLayer').contains(event.target)) {
    event.preventDefault(); event.stopImmediatePropagation();
  }
}, true);
document.addEventListener('keydown', event => {
  if (!tour || event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
  if (event.key === 'Escape') {
    event.preventDefault(); event.stopImmediatePropagation(); endTour(true);
  } else if (event.key === 'Enter') {
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.repeat) return;
    if (event.target === $('tourSkip')) endTour(true);
    else displayTourStep(tour.index + (event.target === $('tourBack') ? -1 : 1));
  } else if (event.key === 'Tab') {
    const buttons = [...$('tourBubble').querySelectorAll('button:enabled')];
    const at = buttons.indexOf(document.activeElement);
    if (at < 0 || (event.shiftKey ? at === 0 : at === buttons.length - 1)) {
      event.preventDefault();
      buttons[event.shiftKey ? buttons.length - 1 : 0]?.focus({preventScroll:true});
    }
  }
}, true);

/* ---------- 啟動 ---------- */
(async () => {
  try {
    setTimeout(startBootHistory, 0);
    sweepOutbox();
    // A suspended page can miss storage events while in the back/forward cache.
    // Hide its old frame before caching, then recheck the shared sign-out flag.
    function checkRestoredAccount() {
      const sharedPhase = savedLogoutPhase();
      const current = sess.get()?.session || '';
      if (!sharedPhase && current && (logoutPhase || signInHint || (displayedSession && displayedSession !== current))) {
        // A different login completed while this tab was frozen. Leave its
        // storage intact and let a clean document render the current account.
        document.body.classList.add('account-suspended');
        location.replace(location.pathname);
        return;
      }
      const phase = sharedPhase || logoutPhase;
      if (phase && !logoutRunning) {
        logoutPhase = phase;
        if (sharedPhase) clearDutyStorage(phase === 'pending');
        if (phase === 'pending') showPendingLogout();
        else showSignedOut();
      }
      document.body.classList.remove('account-suspended');
    }
    let ready, wasOffline = window.navigator?.onLine === false;
    async function readState() { ready = await api("state") }
    window.addEventListener?.('offline', () => { wasOffline = true });
    window.addEventListener?.('online', () => {
      if (outboxOwner) startOutbox(true);
      else if (ready !== undefined && (wasOffline || !ready) && !logoutPhase && !busy) readState();
      wasOffline = false;
    });
    window.addEventListener?.('storage', e => {
      if (e.key?.startsWith(outboxPrefix)) {
        knownDeliveries.clear();
        if (outboxOwner) { drawOutboxBanner(); refreshDeliveryForm(); startOutbox() }
      }
      if ((e.key === logoutFlag && e.newValue) || (e.key === 'dutySession' && e.newValue && (displayedSession || logoutPhase || signInHint))) checkRestoredAccount();
    });
    window.addEventListener?.('pagehide', () => {
      releaseDeliveryLease?.();
      if (!DEV) document.body.classList.add('account-suspended');
    });
    window.addEventListener?.('pageshow', e => { if (e.persisted) { knownDeliveries.clear(); checkRestoredAccount(); drawOutboxBanner(); startOutbox() } });
    window.addEventListener?.('popstate', checkRestoredAccount);
    if (logoutPhase) {
      const params = new URLSearchParams(location.search);
      const returning = ss.get('dutyLoginRequested') === '1' &&
        (params.get('lineReturn') === '1' || liffStateQuery(params).get('lineReturn') === '1');
      if (returning) {
        initializeLine();
        await liffReady.catch(() => {});
        if (!liffInitFailed && liff.isLoggedIn()) saveLogoutPhase('');
      }
      if (logoutPhase) { checkRestoredAccount(); return }
      ss.remove('dutyLoginRequested');
    }
    if (signInHint) { showSignedOut(); return }
    const startedHidden = document.hidden;
    let wasHidden = startedHidden, visits = startedHidden ? 0 : 1;
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) { wasHidden = true; return }
      if (wasHidden) visits++;
      const returned = wasHidden && visits > 1;
      wasHidden = false;
      if (ready !== undefined && (returned || !ready)) refreshVisible(true);
    });
    checkVersion();
    if (!liffReady) initializeLine();
    const cached = readPublicCache();
    const openingSession = pendingShare && sess.get()?.session;
    // 有通行證才先顯示上次的班表（灰階、不能按），伺服器回來後立刻換成最新。
    if (!pendingShare && cached && cached.me && cached.roster && typeof cached.roster === "object" && (sess.get() || DEV)) {
      const previousTab = tab;
      try {
        tab = "roster";
        document.body.classList.add("stale");
        apply(cached, true);
        $("sub").textContent += "・正在更新班表";
      } catch (e) { document.body.classList.remove("stale") }
      finally { tab = previousTab }
    }
    if (!DEV && (pendingShare || new URLSearchParams(location.search).has('liff.state'))) {
      // 初次導向時 SDK 需要完整網址；等它完成後才讀取資料並清除分享參數。
      await liffReady.catch(() => {});
      if (logoutPhase || observeSharedLogout()) return;
      pendingShare = rememberShare(incomingShare()) || pendingShare;
    }
    $("gp").textContent = sess.get() ? "正在讀取班表…" : "正在連接 LINE…";
    if (pendingShare) previewPublicShare(cached, openingSession);
    await readState();
    if (!ready && S && document.body.classList.contains("stale")) {
      $("sub").textContent = "目前顯示上次的班表。連線後請重新整理。";
    }
    if (!ready && !S && cached && $("gt").textContent === "連線失敗") {
      $("gp").textContent = "上次讀取是 " + new Date(cached.now).toLocaleString("zh-TW", { timeZone: "Asia/Taipei" }) + "。網路恢復後，請再試一次。";
    }
    function refreshVisible(retryGate) {
      if (document.hidden || tour || logoutPhase) return;
      if (S && calendarAsOf !== todayStr()) render();
      if (view && view.refreshDeadline) view.refreshDeadline();
      if (!busy && (S || retryGate || waitingForApproval)) {
        if (!view) checkVersion();
        readState();
      }
    }
    // 首讀期間已切回前景，待該筆結束再刷新；首次顯示只在首讀失敗時補讀。
    if (visits > 1 || (startedHidden && visits === 1 && !ready)) refreshVisible(true);
    setInterval(refreshVisible, 60000);
  } catch (e) { retryGate("打不開", "請重新讀取班表。") }
})();
