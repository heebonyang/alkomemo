import {
  MODE, LOCAL_USERS, collection, docIn, docAt, watch, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc,
  arrayAdd, arrayRemove, onUser, logOut, signInLocal, signInGoogle,
} from "./store.js";

const $ = (s) => document.querySelector(s);
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) {
    if (c == null || c === false) continue;
    e.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return e;
}
const parseYmd = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const DOW = ["일", "월", "화", "수", "목", "금", "토"];
const fmtStamp = new Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
const fmtFull = new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "long", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit" });
const fmtClock = new Intl.DateTimeFormat("ko-KR", { hour: "numeric", minute: "2-digit" });
const EMAIL_RE = /^[^\s@]+@[^\s@]+$/;

// 탭(S.tab)과 범위(scope)는 노트북(spaces) id 또는 "private"(기본 노트북 '노트')
// ?note=노트북/노트 로 열면: 그 노트 하나만 보여 주는 창 (사진 모아보기의 '노트 열기')
const SOLO = (() => { const v = new URLSearchParams(location.search).get("note"); const i = v ? v.lastIndexOf("/") : -1; return i > 0 ? { tab: v.slice(0, i), note: v.slice(i + 1) } : null; })();
if (SOLO) document.documentElement.classList.add("solo");
const S = {
  tab: null, uid: null, email: null, myName: "", names: {},
  spaces: [], spacesLoaded: false, nextTab: null, migrated: false,
  notes: {}, trash: {}, projects: {}, pending: {}, loaded: {}, memberInfo: {}, myNick: "",
  notices: {}, seen: {}, seenLoaded: false, draft: null, retries: {}, loadFailed: {}, photoView: false, searchView: false, gq: "",
  activity: [], activityIds: new Set(), knownMembers: {}, bellOpenedFrom: 0,
  trashView: false, swiped: null, swipeEnd: 0, purged: {},
  invites: [], spaceSubs: {},
  open: null, dirty: false, autoTitle: true, composing: false, restore: null, restoreReady: false, writes: 0, chain: Promise.resolve(), saveTimer: null,
  panel: null, editProject: null, tabChosen: false, unsubs: [],
  tabOrder: [], hidePrivate: false, drag: null, select: null, board: false,
};

/* ---------- data ---------- */
const isSpace = (t) => t && t !== "private";
const spaceById = (id) => S.spaces.find((s) => s.id === id);
const spaceName = (id) => (spaceById(id) || {}).name || "노트북";
const notesCol = (scope) => (scope === "private" ? collection("users", S.uid, "notes") : collection("spaces", scope, "notes"));
const projectsCol = (sid) => collection("spaces", sid, "projects");
const spaceRef = (sid) => docAt("spaces", sid);
const inviteRef = (sid, email) => docAt("invites", `${sid}__${email}`);

function errText(e, what) {
  const c = e && e.code;
  if (c === "permission-denied") return `${what} 권한이 없어요.`;
  if (c === "unavailable") return `인터넷 연결이 끊겼어요. 연결되면 자동으로 다시 시도해요.`;
  if (c === "resource-exhausted") return `사용량 한도를 넘었어요. 잠시 후 다시 해 주세요.`;
  return `${what} 실패했어요. (${c || "알 수 없는 오류"})`;
}
function setBanner(text) { const b = $("#banner"); b.textContent = text; b.hidden = !text; }
function setStatus(text) { $("#status").textContent = text; }
// 제목이 비어 있으면 본문 첫 줄을 제목으로 (앞의 # - * > 는 빼고 40자까지)
const isDivider = (l) => /^─{3,}$/.test(l.trim());
const firstLines = (body) => (body || "").split("\n").map((l) => l.trim()).filter((l) => l && !isDivider(l));
function autoTitleFrom(body) {
  const t = (firstLines(body)[0] || "").replace(/^[#>*•\-\s]+/, "").trim();
  return t.length > 40 ? t.slice(0, 40).trim() + "…" : t;
}
const titleOf = (n) => (n.title || "").trim() || autoTitleFrom(n.body);
// 목록 미리보기(두 줄까지): 첫 줄이 제목으로 쓰였으면 그다음 줄부터
function snippetOf(n) {
  const lines = firstLines(n.body);
  const from = lines[0] && autoTitleFrom(lines[0]) === titleOf(n) ? 1 : 0;
  return lines.slice(from, from + 2).join("\n");
}

// 보여 줄 이름: 닉네임이 있으면 닉네임, 없으면 구글 이름
const nameOf = (id) => (S.names[id] && (S.names[id].nick || S.names[id].name)) || "";
const myLabel = () => S.myNick || S.myName;
const who = (id) => (id && id === S.uid ? "나" : nameOf(id) || "상대방");
const docs = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));

/* ---------- 계정 ---------- */
// 프로필 사진이 없으면 이름 첫 글자로
function avatar(size) {
  if (S.photo) return el("img", { class: "avatar", src: S.photo, alt: "", referrerpolicy: "no-referrer", width: size, height: size });
  return el("span", { class: "avatar initial", style: `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.45)}px`, text: (myLabel() || "?").trim().charAt(0).toUpperCase() });
}
// 윗줄에서 여는 창(계정·알림·새 노트북)은 모두 화면 오른쪽 줄(머리글 오른쪽 여백 안쪽)에 오른쪽 끝을 맞춤
function placeRight(menu, anchor, gap = 8) {
  if (menu.hidden || !anchor) return;
  const top = $(".top"), tr = top.getBoundingClientRect();
  const line = S.headLine || tr.right - parseFloat(getComputedStyle(top).paddingRight);
  menu.style.top = anchor.getBoundingClientRect().bottom + gap + "px";
  menu.style.left = Math.max(16, line - menu.offsetWidth) + "px";
}
function placeAcctMenu() { placeRight($("#acctMenu"), $("#acctBtn")); }
function toggleAcctMenu(force) {
  const menu = $("#acctMenu"), btn = $("#acctBtn");
  const open = force !== undefined ? force : menu.hidden;
  menu.hidden = !open;
  if (btn) btn.setAttribute("aria-expanded", String(open));
  if (!open) return;
  toggleBell(false);
  const how = MODE === "firebase" ? "Google 계정으로 로그인됨" : MODE === "local" ? "개발 모드 · 이 브라우저에만 저장" : "claude.ai 계정으로 로그인됨";
  const books = orderedTabs().length, shared = S.spaces.filter((sp) => isShared(sp.id)).length;
  menu.replaceChildren(...[
    el("div", { class: "acct-head" }, avatar(44),
      el("div", { class: "acct-who" },
        el("strong", { text: myLabel() }),
        S.email && el("span", { class: "acct-email", text: S.email }))),
    MODE !== "claude" && nickForm(),
    el("div", { class: "acct-status" }, el("span", { class: "acct-on" }), how),
    el("div", { class: "acct-meta", text: `노트북 ${books}개` + (shared ? ` · 공유 ${shared}개` : "") }),
    el("div", { class: "acct-meta", title: "내가 볼 수 있는 노트북 기준 (휴지통 포함)", text: usageText() }),
    el("div", { class: "menu-sep" }),
    el("button", { type: "button", class: "menu-item", role: "menuitem", onclick: () => { toggleAcctMenu(false); openPhotos(true); } },
      svg('<rect x="3" y="4" width="14" height="12" rx="2"/><circle cx="7.5" cy="8.5" r="1.5"/><path d="m4 15 4.5-4.5 3 3 2-2 3.5 3.5"/>'), "사진 모아보기", allPhotos().length ? el("small", { text: `${allPhotos().length}장` }) : null),
    el("button", { type: "button", class: "menu-item", role: "menuitem", onclick: () => { toggleAcctMenu(false); openTrash(true); } },
      svg('<path d="M4 6h12M8 6V4.5h4V6M6 6l.7 10h6.6L14 6"/>'), "휴지통", trashedNotes().length ? el("small", { text: `${trashedNotes().length}개` }) : null),
    MODE !== "claude" && el("button", { type: "button", class: "menu-item", role: "menuitem",
      onclick: async () => { toggleAcctMenu(false); flushSave(); await S.chain; logOut(); } }, MODE === "local" ? "사용자 바꾸기" : "로그아웃"),
  ].filter(Boolean));
  placeAcctMenu();
}
document.addEventListener("click", (e) => { if (!$("#acctMenu").hidden && !e.target.closest("#acctMenu")) toggleAcctMenu(false); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#acctMenu").hidden) { toggleAcctMenu(false); $("#acctBtn") && $("#acctBtn").focus(); } });
window.addEventListener("resize", placeAcctMenu);

// 닉네임: 2~16자, 한글·영문·숫자·_ . -  (대소문자만 다른 닉네임도 같은 것으로 봄)
const NICK_RE = /^[가-힣a-zA-Z0-9_][가-힣a-zA-Z0-9_.-]{1,15}$/;
function nickForm() {
  const input = el("input", { class: "field", id: "nickIn", type: "text", maxlength: "16", autocomplete: "off", placeholder: "닉네임 (2~16자)", value: S.myNick, "aria-label": "닉네임" });
  const save = el("button", { class: "btn", type: "submit", text: "저장" });
  const msg = el("p", { class: "fld-msg", id: "nickMsg", role: "status" });
  const form = el("form", { class: "acct-nick" },
    el("label", { class: "fld-label", for: "nickIn", text: "닉네임" }),
    el("div", { class: "fld-row" }, input, save), msg);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    save.disabled = true;
    const r = await setNickname(input.value);
    save.disabled = false;
    if (r.ok) { $("#acctBtn").replaceChildren(avatar(32)); toggleAcctMenu(true); } // 창 안의 이름·아이콘도 새로
    const m = $("#nickMsg"); m.textContent = r.text; m.classList.toggle("bad", !r.ok);
  });
  return form;
}
async function setNickname(raw) {
  const nick = raw.trim();
  const old = S.myNick, oldKey = old.toLowerCase(), key = nick.toLowerCase();
  if (nick === old) return { ok: true, text: nick ? "지금 쓰는 닉네임이에요." : "" };
  if (nick && (!NICK_RE.test(nick) || nick.startsWith("__"))) return { ok: false, text: "2~16자의 한글, 영문, 숫자, _ . - 만 쓸 수 있어요." };
  try {
    if (nick && key !== oldKey) {
      const cur = await getDoc(docAt("nicknames", key));
      if (cur.exists && cur.data.uid !== S.uid) return { ok: false, text: "이미 다른 사람이 쓰는 닉네임이에요." };
      // 자리 잡기: 이미 누가 잡았으면 서버가 거절함 (동시에 같은 닉네임을 정해도 한 사람만 성공)
      if (!cur.exists) {
        try { await setDoc(docAt("nicknames", key), { uid: S.uid }); }
        catch (e) { return { ok: false, text: e.code === "permission-denied" ? "이미 다른 사람이 쓰는 닉네임이에요." : errText(e, "닉네임 저장에") }; }
      }
    }
    await setDoc(docAt("profiles", S.uid), { name: S.myName, nick }, { merge: true });
    S.myNick = nick;
    if (old && oldKey !== key) deleteDoc(docAt("nicknames", oldKey)).catch(() => {});
    renderAll();
    return { ok: true, text: nick ? "닉네임을 저장했어요." : "닉네임을 지웠어요. 구글 이름으로 보여요." };
  } catch (e) { return { ok: false, text: errText(e, "닉네임 저장에") }; }
}

/* ---------- auth gate ---------- */
function showGate(mode) {
  $("#gate").hidden = false;
  $("#shell").hidden = true;
  document.querySelectorAll(".gate-card").forEach((c) => { c.hidden = c.dataset.gate !== mode; });
  if (mode === "login" && INAPP) {
    showInappHelp();
    // 카카오톡·라인은 바로 바깥 브라우저로 넘길 수 있음 (한 번만)
    if (/KAKAOTALK|\bLine\//i.test(UA) && !sessionStorageGet("alko.extTried")) { sessionStorageSet("alko.extTried", "1"); location.href = externalUrl(); }
  }
}
function sessionStorageGet(k) { try { return sessionStorage.getItem(k); } catch { return null; } }
function sessionStorageSet(k, v) { try { sessionStorage.setItem(k, v); } catch {} }

// 카카오톡·인스타그램 등 앱 안의 브라우저에서는 구글이 로그인을 막거나, 로그인 창이 닫히면서 앱 화면까지 닫혀 버림.
// 그래서 로그인 대신 바깥 브라우저로 열도록 안내함
const UA = navigator.userAgent;
const INAPP = /KAKAOTALK|NAVER\(inapp|Instagram|FBAN|FBAV|FB_IAB|\bLine\/|everytimeApp|DaumApps|BAND\/|; wv\)/i.test(UA);
const IOS = /iPhone|iPad|iPod/i.test(UA);
function externalUrl() {
  const url = location.href;
  if (/KAKAOTALK/i.test(UA)) return "kakaotalk://web/openExternal?url=" + encodeURIComponent(url);
  if (/\bLine\//i.test(UA)) return url + (url.includes("?") ? "&" : "?") + "openExternalBrowser=1";
  if (!IOS) return "intent://" + location.host + location.pathname + location.search + "#Intent;scheme=https;package=com.android.chrome;end";
  return null; // 아이폰의 다른 앱은 직접 열 방법이 없어서 주소 복사로 안내
}
function showInappHelp() {
  $("#loginBtn").hidden = true;
  $("#gateInapp").hidden = false;
  $("#openExtBtn").hidden = !externalUrl();
  if (IOS && !externalUrl()) $("#inappHint").textContent = "오른쪽 아래(또는 위) ⋯ 메뉴에서 'Safari로 열기'를 눌러도 돼요.";
}
$("#openExtBtn").addEventListener("click", () => { const u = externalUrl(); if (u) location.href = u; });
$("#copyUrlBtn").addEventListener("click", async (e) => {
  try { await navigator.clipboard.writeText(location.href); e.currentTarget.textContent = "복사했어요. 브라우저 주소창에 붙여 넣으세요"; }
  catch { e.currentTarget.textContent = location.href; }
});

async function login() {
  $("#gateMsg").textContent = "";
  if (INAPP) { showInappHelp(); return; }
  try {
    await signInGoogle();
  } catch (e) {
    if (e.code !== "auth/popup-closed-by-user" && e.code !== "auth/cancelled-popup-request") {
      $("#gateMsg").textContent = e.code === "auth/unauthorized-domain"
        ? "이 주소가 Firebase 인증에 등록되지 않았어요. 콘솔 > Authentication > 설정 > 승인된 도메인에 추가해 주세요."
        : "로그인하지 못했어요. (" + e.code + ")";
    }
  }
}

function teardown() {
  toggleAcctMenu(false);
  toggleBell(false);
  S.unsubs.forEach((u) => u());
  Object.values(S.spaceSubs).forEach((list) => list.forEach((u) => u()));
  Object.assign(S, {
    unsubs: [], spaceSubs: {}, uid: null, email: null, names: {}, spaces: [], spacesLoaded: false, tab: null, nextTab: null,
    notes: {}, trash: {}, projects: {}, pending: {}, loaded: {}, memberInfo: {}, myNick: "", notices: {}, seen: {}, seenLoaded: false, draft: null, retries: {}, loadFailed: {}, photoView: false, searchView: false, gq: "", activity: [], activityIds: new Set(), knownMembers: {}, invites: [], open: null, dirty: false, trashView: false, swiped: null, purged: {},
    panel: null, editProject: null, migrated: false, tabChosen: false, tabOrder: [], hidePrivate: false, drag: null, restore: null, restoreReady: false, composing: false,
  });
}

function start(u) {
  S.uid = u.uid;
  S.email = (u.email || "").toLowerCase() || null;
  S.myName = u.displayName || u.email || "나";
  S.myNick = "";
  try { S.restore = JSON.parse(localStorage.getItem(`alko.last.${u.uid}`)); } catch { S.restore = null; }
  if (SOLO) { S.restore = { ...SOLO }; $("#emptyText").textContent = "노트를 찾을 수 없어요."; }
  $("#gate").hidden = true;
  $("#shell").hidden = false;
  requestAnimationFrame(syncHeaderEdge);
  S.photo = u.photoURL || "";
  // 오른쪽 위: 계정 아이콘 하나. 누르면 로그인 상태 창
  $("#me").replaceChildren(
    el("button", { class: "icon-btn bell-btn", id: "bellBtn", "aria-label": "알림", title: "알림", "aria-haspopup": "dialog", "aria-expanded": "false",
      onclick: (e) => { e.stopPropagation(); toggleBell(); } },
      svg('<path d="M5 8a5 5 0 0 1 10 0c0 4 1.5 5.5 1.5 5.5h-13S5 12 5 8z"/><path d="M8.5 16.5a1.6 1.6 0 0 0 3 0"/>'),
      el("span", { class: "bell-badge", id: "bellBadge", hidden: true })),
    el("button", { class: "acct-btn", id: "acctBtn", "aria-label": `계정: ${S.myName}`, title: S.myName, "aria-haspopup": "dialog", "aria-expanded": "false",
    onclick: (e) => { e.stopPropagation(); toggleAcctMenu(); } }, avatar(32)));
  setDoc(docAt("profiles", u.uid), { name: S.myName }, { merge: true }).catch(() => {});

  const onErr = (e) => setBanner(errText(e, "불러오기에"));
  S.notes.private = [];
  S.unsubs.push(
    // 탭 순서는 사람마다 따로 저장 (users/<나>/prefs/tabs)
    watch(collection("users", S.uid, "prefs"), {}, (s) => {
      const seenDoc = s.docs.find((x) => x.id === "seen");
      S.seen = (seenDoc && seenDoc.data()) || {}; S.seenLoaded = true; renderNotices(); renderBell();
      const d = s.docs.find((x) => x.id === "tabs");
      S.tabOrder = (d && d.data().order) || [];
      S.hidePrivate = !!(d && d.data().hidePrivate);
      // 지운 '노트' 노트북을 보고 있었다면 다른 노트북으로
      if (S.tab === "private" && !orderedTabs().some((t) => t.id === "private")) { S.tab = firstTab(); S.open = null; renderAll(); if (isSpace(S.tab)) renderProjects(); return; }
      // 처음 열 때는 내가 정한 순서의 첫 탭을 보여 줌
      if (!S.tabChosen && !S.open && !S.panel && S.spacesLoaded) { S.tab = firstTab(); renderAll(); if (isSpace(S.tab)) renderProjects(); }
      else renderTabs();
    }, () => {}),
    watch(collection("profiles"), {}, (s) => {
      S.names = Object.fromEntries(s.docs.map((d) => [d.id, d.data()]));
      const mine = S.names[S.uid];
      if (mine && MODE !== "claude" && (mine.nick || "") !== S.myNick) { S.myNick = mine.nick || ""; if ($("#acctBtn")) $("#acctBtn").replaceChildren(avatar(32)); }
      renderRail();
      if (S.panel) renderPanelLists();
      if (S.open) { const n = (S.notes[S.open.scope] || []).find((x) => x.id === S.open.id); if (n) renderMeta(S.open.scope, n); }
    }, onErr),
    watch(collection("spaces"), { where: ["members", "array-contains", S.uid], metadata: true }, (s) => onSpaces(s.docs.map((d) => ({
      id: d.id, ...d.data(), pendingServer: !!(d.metadata && d.metadata.hasPendingWrites && !S.spaceSubs[d.id]),
    }))), onErr),
    watch(notesCol("private"), { byUpdated: true }, (s) => onNotes("private", docs(s), s), onErr),
  );
  S.unsubs.push(watch(collection("users", S.uid, "activity"), {}, (s) => {
    S.activity = docs(s).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    S.activity.forEach((a) => S.activityIds.add(a.id));
    renderBell();
  }, () => {}));
  if (S.email) S.unsubs.push(watch(collection("invites"), { where: ["email", "==", S.email] }, (s) => { S.invites = docs(s); renderInvites(); },
    (e) => setBanner(e && e.code === "permission-denied" ? `받은 초대장을 불러오지 못했어요. (${S.email}) 다시 로그인해 보세요.` : errText(e, "초대장 불러오기에"))));
  renderAll();
}

// 노트북을 불러오다 거절되면(초대를 막 수락해서 서버가 아직 멤버로 알기 전 등) 잠시 뒤 다시 구독.
// 몇 번 해도 안 되면 '불러오는 중…'에 멈춰 있지 않고 다시 시도 버튼을 보여 줌
function spaceLoadFailed(sid) {
  return (e) => {
    if (!S.spaceSubs[sid]) return;
    S.spaceSubs[sid].forEach((u) => u());
    delete S.spaceSubs[sid];
    S.retries[sid] = (S.retries[sid] || 0) + 1;
    if (S.retries[sid] <= 4) { setTimeout(() => { if (S.uid && S.spaces.some((sp) => sp.id === sid)) onSpaces(S.spaces); }, 700 * S.retries[sid]); return; }
    S.loadFailed[sid] = e && e.code ? e.code : "unknown";
    if (S.tab === sid) renderRail();
  };
}
function retrySpace(sid) {
  S.retries[sid] = 0; S.loadFailed[sid] = false;
  if (S.spaceSubs[sid]) { S.spaceSubs[sid].forEach((u) => u()); delete S.spaceSubs[sid]; }
  renderRail(); onSpaces(S.spaces);
}

// 내가 속한 노트북 목록이 바뀌면 노트북마다 노트·프로젝트·초대·알림·멤버 구독을 맞춤
function onSpaces(list) {
  S.spaces = list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  // 내 노트북에 누가 새로 들어오면 기록 (앱을 켜 둔 동안 본 것)
  for (const sp of list) {
    const known = S.knownMembers[sp.id];
    if (known) for (const id of sp.members || []) if (!known.includes(id) && id !== S.uid)
      logActivity(`join_${sp.id}_${id}`, { type: "joined", uid: id, name: nameOf(id), email: (S.memberInfo[sp.id] && S.memberInfo[sp.id][id] && S.memberInfo[sp.id][id].email) || "", spaceName: sp.name || "", createdAt: Date.now() });
    S.knownMembers[sp.id] = [...(sp.members || [])];
    // 2명 이상이 되면 공유 성사로 표시하고, 다른 멤버가 다 나가 나만 남으면 다시 나만 쓰는 노트북으로 되돌림
    const many = (sp.members || []).length > 1;
    if (!sp.pendingServer && many && sp.confirmed !== true)
      updateDoc(spaceRef(sp.id), { confirmed: true, shared: true }).catch(() => {});
    if (!sp.pendingServer && !many && sp.confirmed === true && (sp.members || [])[0] === S.uid)
      updateDoc(spaceRef(sp.id), { confirmed: false, shared: false, updatedAt: Date.now() }).catch(() => {});
  }
  const ids = new Set(list.map((s) => s.id));
  for (const sid of Object.keys(S.spaceSubs)) {
    if (!ids.has(sid)) {
      S.spaceSubs[sid].forEach((u) => u());
      delete S.spaceSubs[sid]; delete S.notes[sid]; delete S.trash[sid]; delete S.memberInfo[sid]; delete S.notices[sid]; delete S.projects[sid]; delete S.pending[sid]; delete S.loaded[sid];
      if (S.open && S.open.scope === sid) { S.open = null; S.dirty = false; }
      if (S.panel === sid) S.panel = null;
    }
  }
  const onErr = (e) => setBanner(errText(e, "불러오기에"));
  for (const sid of ids) {
    // 방금 만든 공유 노트는 서버가 확인한 뒤에 구독 (먼저 구독하면 권한 없음으로 끊김)
    if (S.spaceSubs[sid] || list.find((s) => s.id === sid).pendingServer) continue;
    S.notes[sid] = []; S.projects[sid] = []; S.pending[sid] = [];
    const fail = spaceLoadFailed(sid);
    S.spaceSubs[sid] = [
      watch(notesCol(sid), { byUpdated: true }, (s) => { S.retries[sid] = 0; S.loadFailed[sid] = false; onNotes(sid, docs(s), s); }, fail),
      watch(projectsCol(sid), {}, (s) => { S.projects[sid] = docs(s); S.loaded["p:" + sid] = true; if (S.tab === sid) { renderProjects(); renderRail(); } }, fail),
      watch(collection("invites"), { where: ["spaceId", "==", sid] }, (s) => {
        S.pending[sid] = docs(s);
        renderTabs(); if (S.tab === sid) { renderView(); renderRail(); } // 초대가 생기거나 없어지면 색이 바뀜
        // 지금까지 내가 보낸 (아직 수락 전인) 초대도 기록에 남김
        for (const inv of S.pending[sid]) if (inv.invitedBy === S.uid) logActivity(`sent_${inv.id}_${inv.createdAt || 0}`, { type: "sent", email: inv.email, spaceName: inv.spaceName || "", createdAt: inv.createdAt || Date.now() });
        if (S.panel === sid) renderPanelLists();
      }, () => {}),
      watch(collection("spaces", sid, "notices"), {}, (s) => { S.notices[sid] = docs(s); renderNotices(); }, () => {}),
      // 멤버 이메일 (멤버끼리만 보임). 내 것이 없으면 적어 둠
      watch(collection("spaces", sid, "members"), {}, (s) => {
        S.memberInfo[sid] = Object.fromEntries(docs(s).map((d) => [d.id, d]));
        if (!s.metadata.fromCache && S.email && !S.memberInfo[sid][S.uid]) setDoc(docAt("spaces", sid, "members", S.uid), { email: S.email }).catch(() => {});
        if (S.panel === sid) renderPanelLists();
      }, () => {}),
    ];
  }
  if (!S.spacesLoaded) {
    S.spacesLoaded = true; migrateLegacy();
    // 처음 불러왔을 때: 지난번에 보던 노트북이 아직 있으면 그걸로
    const r = S.restore;
    if (r && !S.tabChosen && (r.tab === "private" ? orderedTabs().some((t) => t.id === "private") : ids.has(r.tab))) { S.tab = r.tab; S.tabChosen = true; }
    else S.restore = null;
    S.restoreReady = true;
  }
  if (S.nextTab && ids.has(S.nextTab)) { S.tab = S.nextTab; S.nextTab = null; }
  // 사용자가 직접 탭을 고르기 전이면 첫 공유 노트를 보여 줌
  const autoPick = !S.tabChosen && S.tab === "private" && !S.open && list.length;
  const privateGone = S.tab === "private" && S.hidePrivate && list.length;
  if (isSpace(S.tab) && !ids.has(S.tab) && S.tabChosen) { moveOffTab(S.tab); if (S.panel && S.panel !== "new") renderPanelLists(); return; }
  if (!S.tab || autoPick || privateGone || (isSpace(S.tab) && !ids.has(S.tab))) S.tab = S.tabChosen ? (list.length ? list[0].id : firstTab()) : firstTab();
  renderAll();
  if (S.panel && S.panel !== "new") renderPanelLists();
  reopenLast();
}

// 휴지통: 지운 노트는 deletedAt 을 달아 두고 목록에서만 뺌. 30일이 지나면 완전히 지움
const TRASH_DAYS = 30;
// 새로고침해도 보던 노트북(과 열어 둔 노트)을 그대로: 이 브라우저에 사람별로 기억
const lastKey = () => `alko.last.${S.uid}`;
function saveLast() {
  if (SOLO || !S.restoreReady || !S.uid || !S.tab) return;
  const note = S.open && S.open.scope === S.tab && !(S.draft && S.draft.id === S.open.id) ? S.open.id : null;
  try { localStorage.setItem(lastKey(), JSON.stringify({ tab: S.tab, note })); } catch {}
}
function reopenLast() {
  const r = S.restore;
  if (!r || !r.note || r.tab !== S.tab || !S.loaded[r.tab] || S.open) return;
  S.restore = null;
  const n = (S.notes[r.tab] || []).find((x) => x.id === r.note);
  if (n) { openNote(r.tab, r.note); if (SOLO) document.title = `${titleOf(n) || "제목 없음"} · 알코 노트`; }
}

function onNotes(scope, list, snap) {
  if (S.draft && S.draft.scope === scope && !list.some((n) => n.id === S.draft.id)) list = [S.draft.note, ...list];
  S.notes[scope] = list.filter((n) => !n.deletedAt);
  S.trash[scope] = list.filter((n) => n.deletedAt).sort((a, b) => b.deletedAt - a.deletedAt);
  if (!snap.metadata.fromCache && !S.purged[scope]) {
    S.purged[scope] = true;
    const old = S.trash[scope].filter((n) => Date.now() - n.deletedAt > TRASH_DAYS * 86400000);
    old.forEach((n) => { deleteImagesOf(scope, n); queue(() => deleteDoc(docIn(notesCol(scope), n.id)).catch(() => {})); });
  }
  S.loaded[scope] = true;
  if (S.open && S.open.scope === scope) {
    const n = list.find((x) => x.id === S.open.id);
    if (!n && !snap.metadata.fromCache && !S.writes) closeEditor();
    else if (n && !S.dirty && !S.writes && !S.composing) syncEditor(n);
  }
  if (S.tab === scope || special()) renderRail();
  reopenLast();
}

// 아주 초기 버전(공유 노트가 하나뿐이던 때)의 데이터를 "공유 노트북"으로 옮김.
// 그 데이터는 로컬 개발 모드·미리보기에만 있을 수 있음 (실제 사이트는 규칙상 읽을 수 없어 건너뜀)
async function migrateLegacy() {
  if (S.migrated || MODE === "firebase") return;
  S.migrated = true;
  try {
    const [notes, projects, events] = await Promise.all(["notes", "projects", "events"].map((c) => getDocs(collection(c))));
    if (!notes.length && !projects.length && !events.length) return;
    const ref = spaceRef("legacy");
    const cur = await getDoc(ref);
    if (!cur.exists) {
      const now = Date.now();
      await setDoc(ref, { name: "공유 노트북", owner: S.uid, members: [S.uid], memberEmails: S.email ? [S.email] : [], createdAt: now, updatedAt: now });
      for (const [list, col] of [[notes, "notes"], [projects, "projects"], [events, "events"]]) {
        for (const { id, ...v } of list) await setDoc(docIn(collection("spaces", "legacy", col), id), v);
      }
    } else if (!(cur.data.members || []).includes(S.uid)) {
      await arrayAdd(ref, S.email ? { members: S.uid, memberEmails: S.email } : { members: S.uid });
    }
  } catch { /* 예전 데이터가 없거나 읽을 수 없으면 건너뜀 */ }
}

/* ---------- 받은 초대 ---------- */
// 받은 초대장은 종 알림에 보이고, 기록에도 남김
function renderInvites() {
  for (const inv of S.invites) logActivity(`recv_${inv.id}_${inv.createdAt || 0}`, {
    type: "received", uid: inv.invitedBy || "", name: inv.invitedByName || "", email: inv.invitedByEmail || "", spaceName: inv.spaceName || "", createdAt: inv.createdAt || Date.now() });
  renderBell();
}

async function acceptInvite(inv) {
  try {
    await arrayAdd(spaceRef(inv.spaceId), { members: S.uid, memberEmails: S.email });
    S.nextTab = inv.spaceId;
    await deleteDoc(docAt("invites", inv.id));
    logActivity(`acc_${inv.id}_${Date.now()}`, { type: "accepted", uid: inv.invitedBy || "", name: inv.invitedByName || "", email: inv.invitedByEmail || "", spaceName: inv.spaceName || "", createdAt: Date.now() });
  } catch (e) { setBanner(errText(e, "초대 수락에")); }
}
function declineInvite(inv) {
  deleteDoc(docAt("invites", inv.id)).catch((e) => setBanner(errText(e, "초대 거절에")));
  logActivity(`dec_${inv.id}_${Date.now()}`, { type: "declined", uid: inv.invitedBy || "", name: inv.invitedByName || "", email: inv.invitedByEmail || "", spaceName: inv.spaceName || "", createdAt: Date.now() });
}

/* ---------- 알림 (종): 받은 초대 + 기록 ---------- */
// 기록은 사람마다 users/<나>/activity 에 남김. 같은 일은 같은 id 라서 여러 번 적어도 하나만 남음
function logActivity(id, entry) {
  if (!S.uid || S.activityIds.has(id)) return;
  S.activityIds.add(id);
  setDoc(docAt("users", S.uid, "activity", id), entry).catch(() => S.activityIds.delete(id));
}
// 알림 지우기: 문서를 없애지 않고 deleted 표시만 남김 (아직 대기 중인 초대 기록이 다시 생기지 않도록)
function deleteActivity(list) {
  const ids = new Set(list.map((a) => a.id));
  S.activity = S.activity.map((a) => (ids.has(a.id) ? { ...a, deleted: true } : a));
  renderBell();
  for (const a of list) setDoc(docAt("users", S.uid, "activity", a.id), { deleted: true, createdAt: a.createdAt || 0 }).catch(() => {});
}
const INCOMING = new Set(["received", "joined", "left"]);
// 알림 문구 규칙: 사람은 굵은 닉네임 + 흐린 (이메일), 노트북은 굵은 ‘이름’, '님'은 띄어 씀
function personBits(name, email) {
  return [el("strong", { text: name || email || "누군가" }), name && email ? el("span", { class: "bell-mail", text: ` (${email})` }) : ""];
}
const bookBits = (name) => el("strong", { text: `‘${name || "노트북"}’` });
function activityText(a) {
  const who = personBits((a.uid && a.uid !== S.uid && nameOf(a.uid)) || a.name || "", a.email || "");
  const book = bookBits(a.spaceName);
  switch (a.type) {
    case "sent": return [...personBits("", a.email), " 님을 ", book, " 노트북에 초대했어요"];
    case "received": return [...who, " 님이 ", book, " 노트북에 초대했어요"];
    case "accepted": return [...who, " 님의 ", book, " 노트북 초대를 수락했어요"];
    case "declined": return [...who, " 님의 ", book, " 노트북 초대를 거절했어요"];
    case "joined": return [...who, " 님이 ", book, " 노트북에 들어왔어요"];
    case "left": return [...who, " 님이 ", book, " 노트북에서 나갔어요"];
    default: return [""];
  }
}
function renderBell() {
  const btn = $("#bellBtn");
  if (!btn) return;
  const lastSeen = S.seen._bell || 0;
  const unread = S.activity.filter((a) => !a.deleted && (a.type === "joined" || a.type === "left") && a.createdAt > lastSeen).length;
  const count = S.invites.length + unread;
  const badge = $("#bellBadge");
  badge.hidden = !count; badge.textContent = count > 9 ? "9+" : String(count);
  btn.setAttribute("aria-label", count ? `알림 ${count}개` : "알림");
  if (!$("#bellMenu").hidden) fillBell();
}
function fillBell() {
  const lastSeen = S.bellOpenedFrom || 0;
  const invites = S.invites.map((inv) => el("div", { class: "bell-invite" },
    el("div", { class: "bell-text" }, ...personBits(inv.invitedByName || "", inv.invitedByEmail || ""), " 님이 ", bookBits(inv.spaceName), " 노트북에 초대했어요"),
    el("div", { class: "bell-actions" },
      el("button", { class: "link", text: "거절", onclick: () => declineInvite(inv) }),
      el("button", { class: "btn primary", text: "수락", onclick: () => { acceptInvite(inv); toggleBell(false); } }))));
  const shown = S.activity.filter((a) => !a.deleted);
  const log = shown.slice(0, 50).map((a) => el("div", { class: "bell-item" + (INCOMING.has(a.type) && a.createdAt > lastSeen ? " unread" : "") },
    el("span", { class: "bell-dot " + a.type }),
    el("div", { class: "bell-body" }, el("div", { class: "bell-text" }, ...activityText(a)), el("div", { class: "bell-time", text: fmtStamp.format(a.createdAt) })),
    el("button", { class: "icon-btn bell-del", "aria-label": "이 알림 지우기", title: "지우기", onclick: (e) => { e.stopPropagation(); deleteActivity([a]); } },
      svg('<path d="M6 6l8 8M14 6l-8 8"/>'))));
  $("#bellMenu").replaceChildren(...[
    el("div", { class: "menu-label bell-title", text: "알림" }),
    invites.length && el("div", { class: "bell-sec" }, el("div", { class: "menu-label", text: "받은 초대" }), ...invites),
    el("div", { class: "bell-sec" },
      el("div", { class: "menu-label bell-head" }, el("span", { text: "기록" }),
        shown.length ? el("button", { class: "link", text: "모두 지우기", onclick: (e) => { e.stopPropagation(); deleteActivity(shown); } }) : null),
      ...(log.length ? log : [el("p", { class: "hint tight bell-empty", text: "아직 기록이 없어요." })])),
  ].filter(Boolean));
  placeBell();
}
function placeBell() { placeRight($("#bellMenu"), $("#bellBtn")); }
function toggleBell(force) {
  const menu = $("#bellMenu"), btn = $("#bellBtn");
  const open = force !== undefined ? force : menu.hidden;
  menu.hidden = !open;
  if (btn) btn.setAttribute("aria-expanded", String(open));
  if (!open) return;
  toggleAcctMenu(false);
  // 열어 보면 읽은 것으로 (이번에 열었을 때는 새 기록을 강조해서 보여 줌)
  S.bellOpenedFrom = S.seen._bell || 0;
  fillBell();
  if (S.uid) { S.seen = { ...S.seen, _bell: Date.now() }; setDoc(docAt("users", S.uid, "prefs", "seen"), S.seen).catch(() => {}); renderBell(); }
}
document.addEventListener("click", (e) => { if (!$("#bellMenu").hidden && !e.target.closest("#bellMenu")) toggleBell(false); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#bellMenu").hidden) { toggleBell(false); $("#bellBtn") && $("#bellBtn").focus(); } });
window.addEventListener("resize", placeBell);

/* ---------- tabs & views ---------- */
// 톱니바퀴 (24 격자로 그려서 동그랗게)
function gearIcon() {
  const g = svg('<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>', "1.7");
  g.setAttribute("viewBox", "0 0 24 24");
  return g;
}
const svg = (d, w = "1.8") => {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 20 20"); s.setAttribute("fill", "none"); s.setAttribute("stroke", "currentColor");
  s.setAttribute("stroke-width", w); s.setAttribute("stroke-linecap", "round"); s.setAttribute("aria-hidden", "true");
  s.innerHTML = d;
  return s;
};

function renderAll() { renderTabs(); renderView(); renderRail(); }

// 저장된 순서대로. 순서에 없는 탭(새로 만들었거나 초대받은 탭)은 뒤에 붙음
function orderedTabs() {
  const tabs = S.spaces.map((s) => ({ id: s.id, name: s.name || "노트북" }));
  // '노트' 노트북은 지웠으면 숨김 (노트북이 하나도 없을 수도 있음)
  if (!S.hidePrivate) tabs.push({ id: "private", name: "노트" });
  const rank = (id) => { const i = S.tabOrder.indexOf(id); return i < 0 ? Infinity : i; };
  return tabs.map((t, i) => ({ ...t, i })).sort((a, b) => rank(a.id) - rank(b.id) || a.i - b.i);
}

// 첫 노트북 id. 노트북이 하나도 없으면 null
const firstTab = () => (orderedTabs()[0] || {}).id || null;
// 지우거나 나간 노트북 대신 보여 줄 노트북: 바로 왼쪽, 없으면 오른쪽 (노트북이 없으면 null)
function neighborTab(id) {
  const ids = (S.shownTabIds || orderedTabs().map((t) => t.id));
  const now = new Set(orderedTabs().map((t) => t.id).filter((x) => x !== id));
  const i = ids.indexOf(id);
  if (i >= 0) {
    for (let j = i - 1; j >= 0; j--) if (now.has(ids[j])) return ids[j];
    for (let j = i + 1; j < ids.length; j++) if (now.has(ids[j])) return ids[j];
  }
  return [...now][0] || null;
}
// 노트북을 지우거나 나간 뒤: 왼쪽 노트북 목록 화면으로 바로 이동 (빈 화면이 남지 않게)
function moveOffTab(id) {
  // 사라질 노트북의 노트는 저장하지 않음 (지운 뒤에 다시 생기지 않게)
  if (S.open && S.open.scope === id) { clearTimeout(S.saveTimer); S.dirty = false; S.open = null; }
  flushSave();
  S.tab = neighborTab(id);
  S.panel = null; S.open = null; S.board = false; S.trashView = false; S.photoView = false; S.searchView = false; S.editProject = null; S.tabChosen = true;
  closeSearch(); endSelect();
  $("#app").dataset.view = "list";
  renderAll(); if (isSpace(S.tab)) renderProjects();
}

function renderTabs() {
  if (S.drag && S.drag.active) { S.drag.stale = true; return; } // 끌고 있는 중엔 다시 그리지 않음
  S.shownTabIds = orderedTabs().map((t) => t.id);
  $("#tabs").replaceChildren(
    ...orderedTabs().map((t) => el("button", { class: "tab " + scopeClass(t.id), role: "tab", "data-id": t.id, "aria-selected": String(t.id === S.tab && !special()),
      title: "끌어서 순서 바꾸기 (Alt + ←/→)",
      onclick: (e) => { if (S.drag && S.drag.justDropped) { e.preventDefault(); return; } switchTab(t.id); },
      onpointerdown: (e) => dragStart(e, t.id),
      onkeydown: (e) => { if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) { e.preventDefault(); moveTab(t.id, e.key === "ArrowLeft" ? -1 : 1); } } },
      el("span", { class: "dot" }), t.name)));
  // 고른 노트북이 바뀌면 그 탭이 보이도록 탭 줄을 넘겨 줌 (휴대폰처럼 좁을 때)
  const picked = $("#tabs .tab[aria-selected='true']");
  if (picked && S.shownTab !== S.tab) { S.shownTab = S.tab; picked.scrollIntoView({ block: "nearest", inline: "nearest" }); }
  updateTabHints();
  // 노트북 줄 오른쪽 끝에 고정: [+ 새 노트북] [⚙ 노트북 설정]  (휴지통은 계정 창 안에)
  const gearName = S.tab === "private" ? "노트" : spaceName(S.tab);
  $("#tabFixed").replaceChildren(...[
    el("button", { class: "icon-btn tab-add", id: "tabAdd", "aria-label": "새 노트북 만들기", title: "새 노트북 만들기", "aria-haspopup": "dialog", "aria-expanded": String(!$("#newMenu").hidden), "aria-controls": "newMenu",
      onclick: (e) => { e.stopPropagation(); toggleNewMenu(); } }, svg('<path d="M10 4v12M4 10h12"/>')),
    S.tab && el("button", { class: "icon-btn nb-gear", "aria-label": `‘${gearName}’ 노트북 설정`, title: "노트북 설정", "aria-expanded": String(!special() && S.panel === S.tab),
      onclick: () => { if (special()) { S.trashView = false; S.photoView = false; S.searchView = false; } else if (S.panel === S.tab) return closePanel(); openPanel(S.tab); } }, gearIcon()),
  ].filter(Boolean));
}


// 노트북 탭이 넘쳐 가려진 쪽이 있으면 표시 (흐림 + 화살표)
function updateTabHints() {
  const t = $("#tabs"), w = $("#tabsWrap");
  w.classList.toggle("more-l", t.scrollLeft > 2);
  w.classList.toggle("more-r", t.scrollLeft + t.clientWidth < t.scrollWidth - 2);
}
$("#tabs").addEventListener("scroll", updateTabHints, { passive: true });
window.addEventListener("resize", updateTabHints);
$("#tabsLeft").addEventListener("click", () => $("#tabs").scrollBy({ left: -$("#tabs").clientWidth * 0.7, behavior: "smooth" }));
$("#tabsRight").addEventListener("click", () => $("#tabs").scrollBy({ left: $("#tabs").clientWidth * 0.7, behavior: "smooth" }));
// PC: 마우스 휠(위아래)로도 탭 줄을 옆으로 넘김
$("#tabs").addEventListener("wheel", (e) => {
  const t = e.currentTarget;
  if (t.scrollWidth <= t.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
  t.scrollLeft += e.deltaY; e.preventDefault();
}, { passive: false });

/* ---------- 노트북 순서 바꾸기 (끌어서 놓기) ---------- */
// 마우스는 조금 움직이면 바로, 터치는 꾹 누른 뒤(0.35초) 끌기 시작. 그냥 밀면 탭 줄이 스크롤됨
function dragStart(e, id) {
  if (e.button !== 0) return;
  const tab = e.currentTarget;
  const d = S.drag = { id, tab, x: e.clientX, y: e.clientY, active: false, touch: e.pointerType !== "mouse" };
  if (d.touch) d.timer = setTimeout(() => activate(d), 350);
  window.addEventListener("pointermove", dragMove);
  window.addEventListener("pointerup", dragEnd);
  window.addEventListener("pointercancel", dragEnd);
}
function activate(d) {
  if (S.drag !== d) return;
  d.active = true;
  d.tab.classList.add("dragging");
  $("#tabs").classList.add("reordering");
  if (navigator.vibrate) try { navigator.vibrate(10); } catch {}
}
function dragMove(e) {
  const d = S.drag;
  if (!d || !d.tab) return;
  if (!d.active) {
    const moved = Math.hypot(e.clientX - d.x, e.clientY - d.y);
    if (d.touch) { if (moved > 8) cleanupDrag(); return; } // 꾹 누르기 전에 움직이면 스크롤로 봄
    if (moved < 5) return;
    activate(d);
  }
  // 손가락/마우스가 지나간 탭 자리로 옮김
  const others = [...$("#tabs").querySelectorAll(".tab:not(.dragging)")];
  const after = others.find((t) => { const r = t.getBoundingClientRect(); return e.clientX < r.left + r.width / 2; });
  if (after) $("#tabs").insertBefore(d.tab, after); else $("#tabs").append(d.tab);
}
function dragEnd() {
  const d = S.drag;
  if (!d) return;
  const wasActive = d.active;
  cleanupDrag();
  if (!wasActive) return;
  S.drag = { justDropped: true };
  setTimeout(() => { if (S.drag && S.drag.justDropped) S.drag = null; }, 0);
  saveTabOrder([...$("#tabs").querySelectorAll(".tab")].map((t) => t.dataset.id));
}
function cleanupDrag() {
  const d = S.drag;
  if (!d || !d.tab) return;
  clearTimeout(d.timer);
  window.removeEventListener("pointermove", dragMove);
  window.removeEventListener("pointerup", dragEnd);
  window.removeEventListener("pointercancel", dragEnd);
  d.tab.classList.remove("dragging");
  $("#tabs").classList.remove("reordering");
  const stale = d.stale;
  S.drag = null;
  if (stale) renderTabs();
}
function moveTab(id, delta) {
  const ids = orderedTabs().map((t) => t.id);
  const i = ids.indexOf(id), j = i + delta;
  if (i < 0 || j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  saveTabOrder(ids);
  const t = $(`#tabs .tab[data-id="${id}"]`);
  if (t) t.focus();
}
function saveTabOrder(ids) {
  S.tabOrder = ids;
  renderTabs();
  savePrefs();
}
function savePrefs() {
  setDoc(docAt("users", S.uid, "prefs", "tabs"), { order: S.tabOrder, hidePrivate: S.hidePrivate, updatedAt: Date.now() })
    .catch((e) => setBanner(errText(e, "노트북 설정 저장에")));
}
// '노트' 노트북 삭제: 안의 노트를 지우고 노트북 줄에서 숨김
async function removePrivate() {
  if (S.open && S.open.scope === "private") { clearTimeout(S.saveTimer); S.open = null; S.dirty = false; }
  S.hidePrivate = true;
  moveOffTab("private");
  savePrefs();
  try {
    for (const n of [...(S.notes.private || []), ...(S.trash.private || [])]) { deleteImagesOf("private", n); await deleteDoc(docIn(notesCol("private"), n.id)); }
  } catch (e) { setBanner(errText(e, "노트 삭제에")); }
}
// 끄는 중 화면이 밀리지 않게 (터치)
$("#tabs").addEventListener("touchmove", (e) => { if (S.drag && S.drag.active) e.preventDefault(); }, { passive: false });

// 색 구분: 공유 노트북 = 파랑, 보낸 초대가 수락을 기다리는 중 = 파랑 빈 점, 나만 쓰는 노트북 = 호박색
// ('공유'에 체크만 하고 초대를 아직 안 보냈으면 호박색)
const isShared = (scope) => {
  if (scope === "private") return false;
  const sp = spaceById(scope);
  return !sp || sp.shared !== false || (sp.members || []).length > 1;
};
// 공유가 성사됐는지: 지금 2명 이상이 함께 쓰는 노트북. 그동안은 일반 노트북으로 되돌릴 수 없음
const isConfirmed = (sp) => !sp || (sp.members || []).length > 1;
const scopeKind = (scope) => {
  if (!isShared(scope)) return "private";
  if (isConfirmed(spaceById(scope))) return "shared";
  return (S.pending[scope] || []).length ? "pending" : "private";
};
const scopeClass = (scope) => "scope-" + scopeKind(scope);

function renderView() {
  saveLast();
  $("#app").dataset.scope = scopeKind(S.tab);
  const panel = !!S.panel;
  const hasOpen = !panel && S.open && S.open.scope === S.tab;
  $("#spaceView").hidden = !panel;
  $("#editorView").hidden = !hasOpen;
  const board = projectsOn(S.tab) && S.board;
  $("#projView").hidden = panel || hasOpen || !board;
  $("#emptyView").hidden = panel || hasOpen || board;
  $("#newBtnEmpty").hidden = special() || !S.tab; // 휴지통·사진 모아보기 · 노트북이 없을 때는 새 노트 없음
  $("#emptyText").textContent = S.trashView ? "지운 노트는 휴지통에서 되살리거나 완전히 지울 수 있어요."
    : S.photoView ? "사진을 누르면 크게 보고, 그 사진이 있는 노트로 갈 수 있어요."
    : S.searchView ? "검색 결과를 누르면 그 노트가 열려요."
    : !S.tab ? "" : "목록에서 노트를 열거나 + 로 새 노트를 만드세요.";

}

function switchTab(tab) {
  if (tab === S.tab && !S.panel && !special()) return;
  flushSave();
  endSelect();
  S.tab = tab; S.panel = null; S.editProject = null; S.tabChosen = true; S.board = false; S.trashView = false; S.photoView = false; S.searchView = false; S.swiped = null;
  closeSearch();
  $("#app").dataset.view = "list";
  renderTabs(); renderView(); renderRail();
  if (isSpace(tab)) renderProjects();
}

function renderRail() {
  const pane = $("#list");
  // 노트북이 하나도 없으면 새로 만들어 보라는 안내
  $("#app").dataset.empty = S.tab ? "" : "1";
  if (!S.tab) {
    $("#listTools").hidden = true; $("#trashBar").hidden = !special();
    if (S.trashView) { renderTrash(); return; }
    if (S.photoView) { renderPhotos(); return; }
    if (S.searchView) { renderSearch(); return; }
    pane.replaceChildren(noBooksHint());
    return;
  }
  const scope = S.tab;
  if (!S.loaded[scope]) {
    $("#nbLabel").replaceChildren();
    pane.replaceChildren(...(S.loadFailed[scope]
      ? [el("div", { class: "hint", text: `이 노트북을 불러오지 못했어요. (${S.loadFailed[scope]})` }),
         el("button", { class: "btn", text: "다시 시도", onclick: () => retrySpace(scope) })]
      : [el("div", { class: "hint", text: "불러오는 중…" })]));
    return;
  }
  $("#listTools").hidden = special() || !!S.select;
  $("#trashBar").hidden = !special();
  if (S.trashView) { renderTrash(); return; }
  if (S.photoView) { renderPhotos(); return; }
  if (S.searchView) { renderSearch(); return; }
  dropDraft();
  const all = sortNotes(S.notes[scope] || []);
  const items = all;
  const entry = projectsOn(scope) && !S.select ? projectEntry() : null;
  $("#selectBtn").hidden = !all.length;
  const count = all.filter((n) => !(S.draft && S.draft.id === n.id)).length; // 아직 저장 안 된 새 노트는 빼고
  renderNbLabel(scope, count);
  $("#sortBtn").hidden = count < 2; // 두 개 이상일 때만 정렬이 의미 있음
  $("#sortBtn").title = `정렬: ${SORTS[S.sort]}`;
  if (S.select) renderSelectBar(items);

  if (!all.length) {
    pane.replaceChildren(...[entry, el("div", { class: "hint", text: "아직 노트가 없어요. + 를 눌러 시작해 보세요." })].filter(Boolean));
    return;
  }

  pane.replaceChildren(...[entry].filter(Boolean), ...items.map((n) => {
    const on = !S.panel && S.open && S.open.scope === scope && S.open.id === n.id;
    const parts = [
      el("span", { class: "item-title" + (titleOf(n) ? "" : " untitled") },
        n.pinned ? el("span", { class: "pin", title: "상단 고정", "aria-label": "상단 고정" }, svg(PIN_ICON)) : null, titleOf(n) || "제목 없음"),
      el("span", { class: "item-snip", text: [(n.images || []).length ? `사진 ${n.images.length}장` : "", snippetOf(n)].filter(Boolean).join(" · ") }),
    ];
    if (S.select) {
      const picked = S.select.has(n.id);
      return el("button", { class: "item selecting" + (picked ? " picked" : ""), role: "checkbox", "aria-checked": String(picked), onclick: () => togglePick(n.id) },
        el("span", { class: "sel-box" }), el("span", { class: "item-body" }, parts));
    }
    const item = el("button", { class: "item" + (on ? " on" : ""), onclick: () => {
      if (Date.now() - S.swipeEnd < 400) return; // 밀고 손을 뗄 때 생기는 클릭은 무시
      if (S.swiped) { closeSwipe(); return; }
      openNote(scope, n.id);
    } }, parts);
    const row = el("div", { class: "swipe" + (S.swiped === n.id ? " open" : "") },
      el("button", { class: "swipe-del", tabindex: "-1", text: "삭제", onclick: () => trashNotes(scope, [n.id]) }), item);
    swipeable(row, item, n.id);
    return row;
  }));
}

function noBooksHint() {
  return el("div", { class: "no-books" },
    el("p", { text: "노트북이 하나도 없어요." }),
    el("p", { class: "hint tight", text: "맨 윗줄 + 를 눌러 새 노트북을 만들어 보세요." }),
    el("button", { class: "btn primary", text: "새 노트북 만들기", onclick: (e) => { e.stopPropagation(); toggleNewMenu(true); } }));
}

// 휴지통 화면: 되살리기 / 완전히 지우기 / 비우기 (모든 노트북)
function renderTrash() {
  const list = trashedNotes();
  const empty = el("button", { class: "link danger", text: "비우기", disabled: !list.length });
  empty.addEventListener("click", () => arm(empty, "한 번 더 누르면 모두 지움", () => {
    for (const scope of new Set(list.map((n) => n.scope))) purgeNotes(scope, list.filter((n) => n.scope === scope).map((n) => n.id));
  }));
  $("#trashBar").replaceChildren(
    el("span", { class: "trash-title", text: "휴지통" }),
    el("span", { class: "trash-count", text: list.length ? `${list.length}개` : "" }),
    el("span", { class: "grow" }), empty,
    el("button", { class: "link", text: "닫기", onclick: () => openTrash(false) }));
  const hint = el("div", { class: "hint", text: list.length ? `지운 노트는 ${TRASH_DAYS}일 뒤 완전히 지워져요.` : "휴지통이 비어 있어요." });
  $("#list").replaceChildren(hint, ...list.map((n) => {
    const purge = el("button", { class: "link danger", text: "완전히 삭제" });
    purge.addEventListener("click", () => arm(purge, "한 번 더", () => purgeNotes(n.scope, [n.id])));
    const book = n.scope === "private" ? "노트" : spaceName(n.scope);
    return el("div", { class: "item trashed " + scopeClass(n.scope) },
      el("span", { class: "item-title" + (titleOf(n) ? "" : " untitled"), text: titleOf(n) || "제목 없음" }),
      el("span", { class: "item-snip", text: (n.body || "").split("\n").find((l) => l.trim()) || "" }),
      el("span", { class: "item-meta" }, el("span", { class: "dot" }), ` ${book} · ` + (isSpace(n.scope) ? who(n.deletedBy) + " · " : "") + fmtStamp.format(n.deletedAt) + " 삭제"),
      el("span", { class: "trash-actions" },
        el("button", { class: "link", text: "되살리기", onclick: () => restoreNote(n.scope, n.id) }), purge));
  }));
}

// 휴대폰: 노트를 왼쪽으로 밀면 빨간 삭제 버튼이 나옴
const SWIPE_W = 80;
// 다른 곳을 누르면 열린 삭제 버튼을 닫음
document.addEventListener("pointerdown", (e) => { if (S.swiped && !e.target.closest(".swipe.open")) closeSwipe(); });
function closeSwipe() {
  S.swiped = null;
  document.querySelectorAll(".swipe.open").forEach((r) => { r.classList.remove("open"); r.lastChild.style.transform = ""; });
}
function swipeable(row, item, id) {
  let x0 = 0, y0 = 0, dx = 0, mode = null, base = 0;
  item.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse") return;
    x0 = e.clientX; y0 = e.clientY; dx = 0; mode = "wait";
    base = row.classList.contains("open") ? -SWIPE_W : 0;
  });
  item.addEventListener("pointermove", (e) => {
    if (!mode) return;
    const mx = e.clientX - x0, my = e.clientY - y0;
    if (mode === "wait") {
      if (Math.abs(mx) < 8 && Math.abs(my) < 8) return;
      if (Math.abs(my) > Math.abs(mx)) { mode = null; return; } // 세로로 움직이면 스크롤
      mode = "drag";
      if (S.swiped && S.swiped !== id) closeSwipe();
      item.setPointerCapture(e.pointerId);
      row.classList.add("dragging");
    }
    dx = Math.max(-SWIPE_W - 24, Math.min(0, base + mx));
    item.style.transform = `translateX(${dx}px)`;
  });
  const end = () => {
    if (mode === "drag") {
      row.classList.remove("dragging");
      const open = dx < -SWIPE_W / 2;
      item.style.transform = open ? `translateX(${-SWIPE_W}px)` : "";
      row.classList.toggle("open", open);
      S.swiped = open ? id : null;
      S.swipeEnd = Date.now();
    }
    mode = null;
  };
  item.addEventListener("pointerup", end);
  item.addEventListener("pointercancel", end);
  if (S.swiped === id) item.style.transform = `translateX(${-SWIPE_W}px)`;
}

/* ---------- 노트 정렬: 최근 수정순 / 만든 날짜순 (이 브라우저에 기억) ---------- */
const SORTS = { updated: "최근 수정순", created: "만든 날짜순" };
S.sort = (() => { try { return SORTS[localStorage.getItem("alko.sort")] ? localStorage.getItem("alko.sort") : "updated"; } catch { return "updated"; } })();
// 상단 고정한 노트가 늘 맨 위 (고정한 것끼리도 같은 정렬 기준)
function sortNotes(list) {
  const key = S.sort === "created" ? "createdAt" : "updatedAt";
  return [...list].sort((a, b) => (!!b.pinned - !!a.pinned) || (b[key] || 0) - (a[key] || 0));
}
const PIN_ICON = '<path d="M7.5 3.5h5l-.6 4.2 2.6 2.8H5.5l2.6-2.8z"/><path d="M10 10.5v6"/>';
// 상단 고정 / 해제: 노트에 pinned 만 바꿈 (수정 시각은 그대로라 '최근 수정순'이 흔들리지 않음)
function togglePin() {
  const n = openNoteData();
  if (!n) return;
  const { scope, id } = S.open;
  n.pinned = !n.pinned;
  renderRail();
  showToast(n.pinned ? "맨 위에 고정했어요" : "고정을 풀었어요");
  if (S.draft && S.draft.id === id) return; // 아직 저장 전인 새 노트는 처음 저장할 때 같이 저장됨
  queue(() => updateDoc(docIn(notesCol(scope), id), { pinned: n.pinned }).catch((e) => setBanner(errText(e, "고정에"))));
}
function toggleSortMenu(force) {
  const menu = $("#sortMenu"), btn = $("#sortBtn");
  const open = force !== undefined ? force : menu.hidden;
  menu.hidden = !open; btn.setAttribute("aria-expanded", String(open));
  if (!open) return;
  const count = (S.notes[S.tab] || []).filter((n) => !(S.draft && S.draft.id === n.id)).length;
  menu.replaceChildren(
    el("div", { class: "menu-label", text: `노트 ${count}개 · 정렬` }),
    ...Object.entries(SORTS).map(([k, label]) => el("button", { type: "button", class: "menu-item", role: "menuitemradio", "aria-checked": String(S.sort === k),
      onclick: () => { S.sort = k; try { localStorage.setItem("alko.sort", k); } catch {} toggleSortMenu(false); renderRail(); } },
      el("span", { text: label }), S.sort === k ? svg('<path d="M4.5 10.5 8 14l7.5-8"/>', "2") : null)));
  const r = btn.getBoundingClientRect();
  menu.style.top = r.bottom + 6 + "px";
  menu.style.left = Math.max(16, Math.min(r.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 16)) + "px";
}
$("#sortBtn").addEventListener("click", (e) => { e.stopPropagation(); toggleSortMenu(); });
document.addEventListener("click", (e) => { if (!$("#sortMenu").hidden && !e.target.closest("#sortMenu")) toggleSortMenu(false); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#sortMenu").hidden) { toggleSortMenu(false); $("#sortBtn").focus(); } });
window.addEventListener("resize", () => toggleSortMenu(false));

/* ---------- 목록 위 줄: 노트북 이름 · 노트 개수 · (공유면) 멤버 이니셜 ---------- */
function initialAvatar(name) {
  return el("span", { class: "avatar initial", style: "width:20px;height:20px;font-size:10px", text: (name || "?").trim().charAt(0).toUpperCase() });
}
function renderNbLabel(scope, count) {
  const name = scope === "private" ? "노트" : spaceName(scope);
  const sp = spaceById(scope);
  const members = sp && (sp.members || []).length > 1 ? sp.members : [];
  const names = members.map((id) => (id === S.uid ? myLabel() : nameOf(id) || "멤버"));
  $("#nbLabel").replaceChildren(...[
    el("span", { class: "nb-name", text: name }),
    el("span", { class: "nb-count", text: `${count}개` }),
    members.length && el("button", { type: "button", class: "nb-people " + scopeClass(scope), title: "함께 쓰는 사람: " + names.join(", "), "aria-label": `멤버 ${members.length}명 보기`, onclick: () => openPanel(scope) },
      ...names.slice(0, 3).map(initialAvatar), members.length > 3 ? el("span", { class: "more", text: `+${members.length - 3}` }) : null),
  ].filter(Boolean));
}

/* ---------- 노트 골라서 지우기 ---------- */
const visibleNotes = () => sortNotes(S.notes[S.tab] || []);
function startSelect() {
  S.select = new Set();
  $("#listTools").hidden = true;
  $("#selectBar").hidden = false;
  renderRail();
  $("#selAll").focus();
}
function endSelect() {
  if (!S.select) return;
  S.select = null;
  $("#selectBar").hidden = true;
  $("#listTools").hidden = false;
  disarm($("#selDelete"), "삭제");
  renderRail();
}
function togglePick(id) {
  S.select.has(id) ? S.select.delete(id) : S.select.add(id);
  disarm($("#selDelete"), "삭제");
  renderRail();
}
function renderSelectBar(items) {
  // 지워졌거나 검색에서 빠진 노트는 선택에서도 뺌
  const ids = new Set(items.map((n) => n.id));
  for (const id of [...S.select]) if (!ids.has(id)) S.select.delete(id);
  const n = S.select.size;
  const all = $("#selAll");
  all.checked = n > 0 && n === items.length;
  all.indeterminate = n > 0 && n < items.length;
  $("#selCount").textContent = n ? `${n}개 선택` : "전체 선택";
  const del = $("#selDelete");
  del.disabled = !n;
  if (!del.classList.contains("armed")) del.textContent = n ? `${n}개 삭제` : "삭제";
}
async function deletePicked() {
  const scope = S.tab;
  const ids = [...S.select];
  if (!ids.length) return;
  endSelect();
  trashNotes(scope, ids);
}

// 돋보기 아이콘을 누르면 검색창이 펼쳐지고, 닫으면 검색어도 지움
/* ---------- 전체 검색: 모든 노트북의 노트에서 (맨 윗줄 '알코 노트' 옆 돋보기, ⌘/Ctrl+K) ---------- */
function openSearch() {
  flushSave(); endSelect();
  S.searchView = true; S.trashView = false; S.photoView = false; S.panel = null; S.board = false;
  $("#app").dataset.view = "list";
  const input = el("input", { class: "search", id: "gSearch", type: "search", placeholder: "모든 노트에서 검색", "aria-label": "모든 노트에서 검색", autocomplete: "off", value: S.gq });
  input.addEventListener("input", () => { S.gq = input.value; renderSearch(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); closeSearch(); renderAll(); }
    if (e.key === "Enter" && !composing(e)) { const first = searchResults()[0]; if (first) openSearchResult(first); }
  });
  // 검색창은 한 번만 만들고, 글자를 칠 때는 아래 결과만 다시 그림 (입력 중 커서가 튀지 않게)
  $("#trashBar").replaceChildren(
    el("div", { class: "search-box" }, svg('<circle cx="9" cy="9" r="5.5"/><path d="M13 13l4 4"/>'), input),
    el("button", { class: "link", text: "닫기", onclick: () => { closeSearch(); renderAll(); } }));
  renderAll();
  input.focus(); input.select(); // 지난 검색어는 선택해 두어 바로 새로 칠 수 있게
}
// 다른 화면으로 갈 때 검색을 닫음 (그리기는 부르는 쪽에서)
function closeSearch() { S.searchView = false; }
function searchResults() {
  const q = S.gq.trim().toLowerCase();
  if (!q) return [];
  return orderedTabs().flatMap((t) => (S.notes[t.id] || [])
    .filter((n) => !(S.draft && S.draft.id === n.id) && ((n.title || "") + "\n" + (n.body || "")).toLowerCase().includes(q))
    .map((n) => ({ n, scope: t.id }))).sort((a, b) => (b.n.updatedAt || 0) - (a.n.updatedAt || 0));
}
function openSearchResult({ n, scope }) {
  S.tab = scope; S.tabChosen = true;
  openNote(scope, n.id);
}
// 찾은 글자 앞뒤를 조금 보여 주고, 찾은 부분은 표시
function matchSnippet(text, q) {
  const flat = (text || "").replace(/\s+/g, " ");
  const i = flat.toLowerCase().indexOf(q);
  if (i < 0) return null;
  const from = Math.max(0, i - 24), to = Math.min(flat.length, i + q.length + 40);
  return el("span", { class: "item-snip" }, from > 0 ? "…" : "", flat.slice(from, i), el("mark", { text: flat.slice(i, i + q.length) }), flat.slice(i + q.length, to), to < flat.length ? "…" : "");
}
function renderSearch() {
  const q = S.gq.trim().toLowerCase(), pane = $("#list");
  if (!q) { pane.replaceChildren(el("div", { class: "hint", text: "모든 노트북의 노트에서 찾아요. 검색어를 입력하세요." })); return; }
  const list = searchResults();
  if (!list.length) { pane.replaceChildren(el("div", { class: "hint", text: `‘${S.gq.trim()}’ 검색 결과가 없어요.` })); return; }
  pane.replaceChildren(el("div", { class: "hint tight search-count", text: `${list.length}개 찾음` }), ...list.map((r) => {
    const { n, scope } = r;
    const on = S.open && S.open.scope === scope && S.open.id === n.id;
    return el("button", { class: "item search-item " + scopeClass(scope) + (on ? " on" : ""), onclick: () => openSearchResult(r) },
      el("span", { class: "item-title" + (titleOf(n) ? "" : " untitled"), text: titleOf(n) || "제목 없음" }),
      matchSnippet(n.body, q) || el("span", { class: "item-snip", text: snippetOf(n) }),
      el("span", { class: "item-meta" }, el("span", { class: "dot" }), " " + (scope === "private" ? "노트" : spaceName(scope))));
  }));
}

// 목록 맨 위의 프로젝트 카드: 진행 중 개수 + 가까운 마감 두 개
function projectEntry() {
  const active = activeProjects(S.tab);
  const on = S.board && !S.panel && !(S.open && S.open.scope === S.tab);
  // 진행 중인 프로젝트는 개수 제한 없이 모두 (마감 가까운 순, 마감 없는 건 뒤에 '—')
  const preview = !S.loaded["p:" + S.tab] ? [el("span", { text: "불러오는 중…" })]
    : !active.length ? [el("span", { text: "눌러서 프로젝트를 추가해 보세요" })]
    : active.map((p) => { const d = dday(p.deadline); return el("span", { class: "pc-item" }, el("b", { class: "dday " + d.cls, text: d.text }), " ", p.title); });
  return el("button", { class: "proj-card" + (on ? " on" : ""), "aria-pressed": String(on), onclick: openProjects },
    el("span", { class: "pc-head" },
      svg('<rect x="3" y="3.5" width="14" height="13" rx="2"/><path d="M7 8h6M7 11.5h4"/>'),
      el("span", { class: "pc-title", text: "프로젝트" }),
      active.length ? el("span", { class: "pc-count", text: active.length }) : null),
    el("span", { class: "pc-preview" }, preview));
}

/* ---------- 노트북 만들기 / 설정 ---------- */
function openPanel(which) {
  flushSave();
  S.panel = which;
  if (which !== "new") S.tab = which;
  renderTabs(); renderView(); renderRail();
  buildPanel();
  $("#app").dataset.view = "detail";
  // 새 노트북 만들 때만 이름 칸에 바로 커서. 설정은 창만 띄움 (휴대폰에서 키보드가 올라오지 않게)
  if (which === "new" && $("#spName")) $("#spName").focus();
}
function closePanel() {
  S.panel = null;
  renderTabs(); renderView(); renderRail();
  if (!S.open) $("#app").dataset.view = "list";
}

function field(label, input, extra) {
  return el("label", { class: "fld" }, el("span", { class: "fld-label", text: label }), el("div", { class: "fld-row" }, input, extra));
}
// 이메일 초대가 되는지: claude.ai 미리보기처럼 내 이메일을 알 수 없으면 참여 코드로 대신함
const canEmailInvite = () => !!S.email;
const parseEmails = (s) => [...new Set(s.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean))];

function buildPanel() {
  const box = $("#spaceBody");
  const isNew = S.panel === "new";
  const sp = !isNew && spaceById(S.panel);
  const name = el("input", { class: "field", id: "spName", type: "text", placeholder: "예: 우리 집, 여행 준비", autocomplete: "off", maxlength: "40", value: sp ? sp.name || "" : "" });
  const inviteIn = el("input", { class: "field", id: "spInvite", type: "text", inputmode: "email", autocomplete: "off", placeholder: "구글 이메일 (여러 명은 쉼표로)" });
  const msg = el("p", { class: "fld-msg", id: "spMsg", role: "status" });
  const email = canEmailInvite();
  const help = el("p", { class: "fld-help", text: email
    ? "초대받은 사람이 알코 노트에 그 구글 계정으로 로그인하면 화면 위쪽에 초대장이 보이고, 수락하면 함께 쓸 수 있어요."
    : "이 미리보기에서는 이메일 초대 대신 참여 코드를 써요. 함께할 사람에게 코드를 보내면, 그 사람이 + 를 눌러 ‘코드로 참여하기’에 입력하면 돼요." + (MODE === "claude" ? " 페이지 Share 메뉴에서 그 사람에게 참여자(Contributor) 권한도 주세요." : "") });

  if (isNew) {
    const create = el("button", { class: "btn primary", type: "submit", text: "만들기" });
    const form = el("form", { class: "panel-sec" },
      field("이름", name),
      email && field("함께할 사람", inviteIn),
      email && help, msg,
      el("div", { class: "panel-actions" }, el("button", { type: "button", class: "link", text: "취소", onclick: closePanel }), create));
    form.addEventListener("submit", (e) => { e.preventDefault(); createSpace(name.value, email ? inviteIn.value : "", create); });
    const code = el("input", { class: "field", id: "spCode", type: "text", autocomplete: "off", placeholder: "받은 참여 코드" });
    const joinBtn = el("button", { class: "btn", type: "submit", text: "참여" });
    const join = el("form", { class: "panel-sec end" }, field("코드로 참여하기", code, joinBtn));
    join.addEventListener("submit", (e) => { e.preventDefault(); joinByCode(code.value, joinBtn); });
    box.replaceChildren(el("div", { class: "panel" }, form, email ? null : join));
    return;
  }
  // 기본 노트북 '노트': 이름·공유 설정 없이 삭제만
  if (S.panel === "private") {
    box.replaceChildren(el("div", { class: "panel" },
      el("p", { class: "fld-help", text: "‘노트’는 나만 보는 기본 노트북이에요." }),
      deleteSection({ id: "private", name: "노트", owner: S.uid })));
    return;
  }

  const saveName = el("button", { class: "btn", type: "submit", text: "이름 저장" });
  const nameForm = el("form", { class: "panel-sec" }, field("이름", name, saveName));
  nameForm.addEventListener("submit", (e) => { e.preventDefault(); renameSpace(sp.id, name.value); });
  const sendBtn = el("button", { class: "btn primary", type: "submit", text: "초대 보내기" });
  const codeOut = el("input", { class: "field", id: "spCodeOut", type: "text", readonly: true, value: sp.id, "aria-label": "참여 코드" });
  const copy = el("button", { class: "btn", type: "button", text: "복사" });
  copy.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(sp.id); setMsg("참여 코드를 복사했어요."); }
    catch { codeOut.select(); setMsg("코드를 선택해 뒀어요. 직접 복사해 주세요."); }
  });
  const inviteForm = email
    ? el("form", { class: "panel-sec" }, field("초대하기", inviteIn, sendBtn), help, msg)
    : el("div", { class: "panel-sec" }, field("참여 코드", codeOut, copy), help, msg);
  inviteForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    sendBtn.disabled = true;
    const ok = await sendInvites(sp.id, inviteIn.value);
    sendBtn.disabled = false;
    if (ok) inviteIn.value = "";
  });
  const isOwner = sp.owner === S.uid;
  const confirmed = isConfirmed(sp);
  // 공유 노트북 여부: 체크하면 멤버·초대(참여 코드) 칸이 보이고, 끄면 숨김. 만든 사람만 바꿀 수 있음.
  // 초대 수락으로 공유가 성사된 뒤에는 체크박스 대신 안내만 보여 줌 (공유를 끌 수 없고, 나가기만 가능)
  const shareBox = el("input", { type: "checkbox", id: "spShared", checked: isShared(sp.id), disabled: !isOwner });
  const shareSecs = el("div", { class: "panel-group", id: "spShareSecs", hidden: !isShared(sp.id) },
    el("div", { class: "panel-sec" }, el("span", { class: "fld-label", text: "멤버" }), el("div", { class: "people", id: "spMembers" })),
    inviteForm,
    email && el("div", { class: "panel-sec" }, el("span", { class: "fld-label", text: "보낸 초대" }), el("div", { class: "people", id: "spPending" })));
  const confirmRow = el("div", { class: "share-confirm", hidden: true });
  const shareSec = confirmed
    ? el("div", { class: "panel-sec" },
      el("div", { class: "share-state scope-shared" }, el("span", { class: "dot" }), el("strong", { text: "공유 노트북" })),
      el("p", { class: "fld-help", text: "초대를 수락한 멤버와 함께 쓰는 공유 노트북이에요. 함께 쓰는 동안에는 공유를 끌 수 없어요. 그만 쓰려면 맨 아래 ‘노트북에서 나가기’를 눌러 주세요. 다른 멤버가 모두 나가면 다시 나만 쓰는 노트북이 돼요." }))
    : el("div", { class: "panel-sec" },
      el("label", { class: "check-row share-row" }, shareBox, el("span", { text: "공유 노트북" })),
      el("p", { class: "fld-help", text: isOwner
        ? "체크하면 다른 사람을 초대할 수 있어요. 초대를 보내면 수락할 때까지 빈 파랑 점(○), 수락하면 파랑 점(●)으로 보여요. 함께 쓰는 동안에는 공유를 끌 수 없어요."
        : "공유 여부는 노트북을 만든 사람만 바꿀 수 있어요." }),
      confirmRow);
  shareBox.addEventListener("change", () => {
    confirmRow.hidden = true;
    if (shareBox.checked) { setShared(sp, true); shareSecs.hidden = false; return; }
    // 보낸 초대가 있으면 한 번 더 확인 (아직 수락한 사람이 없을 때만 끌 수 있음)
    const pend = (S.pending[sp.id] || []).length;
    if (!pend) { setShared(sp, false); shareSecs.hidden = true; return; }
    shareBox.checked = true;
    confirmRow.replaceChildren(
      el("span", { text: `공유를 끄면 보낸 초대 ${pend}개가 취소되고, 나만 볼 수 있게 돼요.` }),
      el("span", { class: "grow" }),
      el("button", { type: "button", class: "link", text: "취소", onclick: () => { confirmRow.hidden = true; } }),
      el("button", { type: "button", class: "btn danger-btn", text: "공유 끄기", onclick: () => { confirmRow.hidden = true; shareBox.checked = false; shareSecs.hidden = true; setShared(sp, false); } }));
    confirmRow.hidden = false;
  });
  // 프로젝트 보이기 · 숨기기 (노트북마다, 함께 쓰는 멤버 모두에게 같이 적용). 숨겨도 만든 프로젝트는 그대로 둠
  const projBox = el("input", { type: "checkbox", id: "spProjects", checked: projectsOn(sp.id) });
  projBox.addEventListener("change", () => setProjectsOn(sp.id, projBox.checked));
  const projSec = el("div", { class: "panel-sec" },
    el("label", { class: "check-row share-row" }, projBox, el("span", { text: "프로젝트 보이기" })),
    el("p", { class: "fld-help", text: "목록 맨 위에 프로젝트(마감일 · D-day)를 보여 줘요. 숨겨도 만든 프로젝트는 그대로 남아 있어서, 다시 보이게 하면 돌아와요." }));
  box.replaceChildren(
    el("div", { class: "panel" },
      nameForm,
      projSec,
      shareSec,
      shareSecs,
      deleteSection(sp)));
  renderPanelLists();
}

// 설정창 맨 아래: 노트북 삭제(만든 사람) 또는 나가기(멤버). 누르면 경고를 보여 주고 한 번 더 확인
// 다른 멤버와 함께 쓰는 중이면 (만든 사람이어도) '나가기'만 있고, 노트는 남은 사람들에게 그대로 남음.
// 혼자 쓰는 노트북일 때만 '삭제'
function deleteSection(sp) {
  const others = () => ((spaceById(sp.id) || sp).members || []).filter((id) => id !== S.uid);
  const leave = sp.id !== "private" && (others().length > 0 || sp.owner !== S.uid);
  const warn = el("div", { class: "share-confirm delete-confirm", role: "alert", hidden: true });
  const btn = el("button", { type: "button", class: "link danger strong", text: leave ? "노트북에서 나가기" : "노트북 삭제" });
  btn.addEventListener("click", () => {
    const n = (S.notes[sp.id] || []).length + (S.trash[sp.id] || []).length;
    const p = (S.projects[sp.id] || []).length;
    const text = leave
      ? "나가면 이 노트북을 더 볼 수 없어요. 노트는 지워지지 않고 남은 멤버들이 계속 쓸 수 있어요. 다시 들어오려면 초대를 받아야 해요. 그래도 나갈까요?"
      : `이 노트북을 지우면 안에 있는 모든 노트(${n}개)${p ? `와 프로젝트(${p}개)` : ""}도 함께 지워지고, 되살릴 수 없어요. 그래도 삭제할까요?`;
    warn.replaceChildren(
      el("span", { text }),
      el("span", { class: "grow" }),
      el("button", { type: "button", class: "link", text: "취소", onclick: () => { warn.hidden = true; btn.hidden = false; } }),
      el("button", { type: "button", class: "btn danger-btn", text: leave ? "나가기" : "삭제",
        onclick: () => (sp.id === "private" ? removePrivate() : leave ? leaveSpace(spaceById(sp.id) || sp) : removeSpace(spaceById(sp.id) || sp)) }));
    warn.hidden = false; btn.hidden = true;
  });
  return el("div", { class: "panel-sec end" }, btn, warn);
}

function renderPanelLists() {
  const sp = spaceById(S.panel);
  if (!sp || !$("#spMembers")) return;
  const info = S.memberInfo[sp.id] || {};
  $("#spMembers").replaceChildren(...(sp.members || []).map((id) => el("div", { class: "person" },
    el("span", { class: "person-id" },
      el("span", { class: "person-name", text: id === S.uid ? `${myLabel()} (나)` : nameOf(id) || "멤버" }),
      el("span", { class: "person-email", text: id === S.uid ? S.email || "" : (info[id] && info[id].email) || "" })),
    el("span", { class: "person-meta", text: id === sp.owner ? "만든 사람" : "" }))));
  const pend = S.pending[sp.id] || [];
  if (!$("#spPending")) return;
  $("#spPending").replaceChildren(...(pend.length ? pend.map((inv) => el("div", { class: "person" },
    el("span", { class: "person-name", text: inv.email }),
    el("span", { class: "person-meta", text: "수락 대기 중" }),
    el("button", { class: "link", text: "취소", onclick: (e) => { e.stopPropagation(); cancelInvite(sp, inv); } })))
    : [el("span", { class: "hint tight", text: "대기 중인 초대가 없어요." })]));
}

// 설정 화면이 닫혀 있으면 실패만 위쪽 알림으로 보여 줌
function setMsg(text, bad) {
  const m = $("#newMenu:not([hidden]) .fld-msg") || $("#spMsg");
  if (m) { m.textContent = text; m.classList.toggle("bad", !!bad); } else if (bad) setBanner(text);
}

// 만든 노트북 id 를 돌려줌 (실패하면 null)
async function createSpace(nameRaw, emailsRaw, btn, shared = true) {
  const name = nameRaw.trim();
  if (!name) { setMsg("이름을 입력해 주세요.", true); return null; }
  const emails = parseEmails(emailsRaw);
  const bad = emails.find((e) => !EMAIL_RE.test(e));
  if (bad) { setMsg(`‘${bad}’는 이메일 형식이 아니에요.`, true); return null; }
  btn.disabled = true;
  const ref = docIn(collection("spaces"));
  const now = Date.now();
  try {
    S.nextTab = ref.id;
    const data = { name, shared, owner: S.uid, members: [S.uid], memberEmails: S.email ? [S.email] : [], createdAt: now, updatedAt: now };
    // 서버 확인 전에도 탭과 제목에 입력한 이름이 바로 보이게 (확인되면 구독 값으로 바뀜)
    if (!spaceById(ref.id)) S.spaces = [...S.spaces, { id: ref.id, ...data, pendingServer: true }];
    await setDoc(ref, data);
    // 만들자마자 그 탭으로 이동하고, 초대는 그다음에 보냄 (보내는 동안 쓰기 시작한 노트를 건드리지 않게)
    // (서버 확인 전에 탭이 먼저 열려 이미 그 안에서 작업 중이면 그대로 둠)
    if (S.panel || S.tab !== ref.id) {
      flushSave();
      S.panel = null; S.open = null; S.tab = ref.id; S.board = false;
      closeSearch();
      renderAll();
      $("#app").dataset.view = "list";
    }
    S.tabChosen = true;
    if (!S.open) $("#app").dataset.view = "list";
    if (emails.length) await sendInvites(ref.id, emails.join(","), name);
    return ref.id;
  } catch (e) { setMsg(errText(e, "노트북 만들기에"), true); btn.disabled = false; return null; }
}

async function joinByCode(raw, btn) {
  const code = raw.trim();
  if (!code || /[^A-Za-z0-9_-]/.test(code)) { setMsg("참여 코드를 확인해 주세요.", true); return; }
  btn.disabled = true;
  try {
    const cur = await getDoc(spaceRef(code));
    if (!cur.exists) { setMsg("이 코드의 노트북을 찾을 수 없어요.", true); return; }
    S.nextTab = code;
    if (!(cur.data.members || []).includes(S.uid)) await arrayAdd(spaceRef(code), { members: S.uid });
    S.panel = null; S.tab = code; S.tabChosen = true;
    renderAll(); renderProjects();
  } catch (e) { setMsg(errText(e, "참여에"), true); }
  finally { btn.disabled = false; }
}

async function sendInvites(sid, raw, nameOverride) {
  const emails = parseEmails(raw);
  if (!emails.length) { if (!nameOverride) setMsg("초대할 이메일을 입력해 주세요.", true); return false; }
  const bad = emails.find((e) => !EMAIL_RE.test(e));
  if (bad) { setMsg(`‘${bad}’는 이메일 형식이 아니에요.`, true); return false; }
  const sp = spaceById(sid) || {};
  const skip = emails.filter((e) => e === S.email || (sp.memberEmails || []).includes(e));
  const todo = emails.filter((e) => !skip.includes(e));
  try {
    if (todo.length && sp.shared === false) await updateDoc(spaceRef(sid), { shared: true });
    for (const email of todo) {
      const inv = {
        spaceId: sid, spaceName: nameOverride || sp.name || "공유 노트북", email,
        invitedBy: S.uid, invitedByName: myLabel(), invitedByEmail: S.email || "", createdAt: Date.now(),
      };
      await setDoc(inviteRef(sid, email), inv);
      logActivity(`sent_${sid}__${email}_${inv.createdAt}`, { type: "sent", email, spaceName: inv.spaceName, createdAt: inv.createdAt });
    }
    setMsg(todo.length ? `${todo.join(", ")} 님에게 초대장을 보냈어요.` + (skip.length ? ` (${skip.join(", ")}는 이미 멤버예요)` : "") : "이미 멤버인 사람이에요.", !todo.length);
    return true;
  } catch (e) { setMsg(errText(e, "초대 보내기에"), true); return false; }
}

// 프로젝트 보이기: 노트북 문서의 projects 가 false 일 때만 숨김 (예전 노트북은 그대로 보임)
const projectsOn = (sid) => isSpace(sid) && (spaceById(sid) || {}).projects !== false;
function setProjectsOn(sid, on) {
  const sp = spaceById(sid);
  if (sp) sp.projects = on; // 바로 화면에 반영 (서버 확인은 구독으로 따라옴)
  if (!on) S.board = false;
  renderAll();
  if (on) renderProjects();
  updateDoc(spaceRef(sid), { projects: on, updatedAt: Date.now() }).catch((e) => setBanner(errText(e, "설정 저장에")));
}

async function renameSpace(sid, raw) {
  const name = raw.trim();
  if (!name) { setMsg("이름을 입력해 주세요.", true); return; }
  try {
    await updateDoc(spaceRef(sid), { name, updatedAt: Date.now() });
    for (const inv of S.pending[sid] || []) await updateDoc(docAt("invites", inv.id), { spaceName: name });
    setMsg("이름을 바꿨어요.");
  } catch (e) { setMsg(errText(e, "이름 저장에"), true); }
}

// 보낸 초대 취소. 마지막 초대를 취소했고 아직 아무도 수락하지 않았으면 다시 일반 노트북(호박색)으로
async function cancelInvite(sp, inv) {
  try {
    await deleteDoc(docAt("invites", inv.id));
    S.pending[sp.id] = (S.pending[sp.id] || []).filter((x) => x.id !== inv.id);
    const cur = spaceById(sp.id) || sp;
    if (!S.pending[sp.id].length && !isConfirmed(cur)) {
      await setShared(cur, false);
      if (S.panel === sp.id) buildPanel();
    }
  } catch (e) { setBanner(errText(e, "초대 취소에")); }
}

// 공유 켜기/끄기. 끄기는 아직 아무도 초대를 수락하지 않았을 때만 (보낸 초대만 취소, 멤버는 건드리지 않음)
async function setShared(sp, on) {
  try {
    if (on) { await updateDoc(spaceRef(sp.id), { shared: true, updatedAt: Date.now() }); return; }
    if (isConfirmed(spaceById(sp.id) || sp)) return;
    for (const inv of S.pending[sp.id] || []) await deleteDoc(docAt("invites", inv.id));
    await updateDoc(spaceRef(sp.id), { shared: false, updatedAt: Date.now() });
  } catch (e) { setBanner(errText(e, "공유 설정 저장에")); }
}

// 나가기: 남은 멤버에게 알림을 남기고, 만든 사람이 나가면 관리 권한을 남은 멤버에게 넘김. 노트는 그대로 둠
async function leaveSpace(sp) {
  try {
    const fields = { members: S.uid };
    if (S.email) fields.memberEmails = S.email;
    moveOffTab(sp.id);
    const rest = (sp.members || []).filter((id) => id !== S.uid);
    await addDoc(collection("spaces", sp.id, "notices"), { type: "left", uid: S.uid, name: myLabel(), email: S.email || "", createdAt: Date.now() }).catch(() => {});
    if (sp.owner === S.uid && rest.length) await updateDoc(spaceRef(sp.id), { owner: rest[0], updatedAt: Date.now() });
    await deleteDoc(docAt("spaces", sp.id, "members", S.uid)).catch(() => {});
    await arrayRemove(spaceRef(sp.id), fields);
  } catch (e) { setBanner(errText(e, "나가기에")); }
}

/* ---------- 알림: 누가 공유 노트북에서 나갔는지 ---------- */
// 노트북마다 '여기까지 봤음' 시각을 사람별로 저장 (users/<나>/prefs/seen). 처음 보는 노트북은 지금부터 셈
function renderNotices() {
  if (!S.seenLoaded) return;
  for (const sp of S.spaces) {
    const seen = S.seen[sp.id];
    if (seen === undefined) { markSeen(sp.id, Date.now()); continue; }
    let last = seen;
    for (const n of S.notices[sp.id] || []) {
      if (n.createdAt > seen && n.uid !== S.uid) logActivity(`left_${sp.id}_${n.id}`, { type: "left", uid: n.uid, name: n.name || "", email: n.email || "", spaceName: sp.name || "", createdAt: n.createdAt });
      last = Math.max(last, n.createdAt || 0);
    }
    if (last > seen) markSeen(sp.id, last);
  }
}
function markSeen(sid, ts) {
  if (!S.uid) return;
  S.seen = { ...S.seen, [sid]: Math.max(ts, S.seen[sid] || 0) };
  setDoc(docAt("users", S.uid, "prefs", "seen"), S.seen).catch(() => {});
}
// 노트북 삭제: 안의 노트·프로젝트·보낸 초대도 함께 지움 (만든 사람만)
async function removeSpace(sp) {
  try {
    moveOffTab(sp.id);
    const sid = sp.id;
    const notes = [...(S.notes[sid] || []), ...(S.trash[sid] || [])], projects = [...(S.projects[sid] || [])], invites = [...(S.pending[sid] || [])];
    for (const n of notes) { deleteImagesOf(sid, n); await deleteDoc(docIn(notesCol(sid), n.id)); }
    for (const pj of projects) await deleteDoc(docIn(projectsCol(sid), pj.id));
    for (const inv of invites) await deleteDoc(docAt("invites", inv.id));
    for (const mid of Object.keys(S.memberInfo[sid] || {})) await deleteDoc(docAt("spaces", sid, "members", mid));
    await deleteDoc(spaceRef(sid));
  } catch (e) { setBanner(errText(e, "노트북 삭제에")); }
}

/* ---------- editor ---------- */
function openProjects() {
  flushSave();
  S.open = null; S.dirty = false; S.panel = null; S.board = true;
  renderView(); renderProjects();
  $("#app").dataset.view = "detail";
  renderRail();
}

function openNote(scope, id) {
  flushSave();
  const n = (S.notes[scope] || []).find((x) => x.id === id);
  if (!n) return;
  S.open = { scope, id }; S.dirty = false; S.panel = null;
  fillEditor(scope, n);
  setStatus(n.updatedAt ? "저장됨" : "");
  renderView();
  $("#app").dataset.view = "detail";
  renderRail();
}

// 자동 제목: 제목을 직접 쓰기 전까지는 본문 첫 줄을 따라감. 제목을 직접 쓰면 멈추고, 지우면 다시 따라감
function fillEditor(scope, n) {
  S.autoTitle = n.autoTitle !== undefined ? !!n.autoTitle : !(n.title || "").trim();
  $("#noteTitle").value = n.title || (S.autoTitle ? autoTitleFrom(n.body) : "");
  $("#noteBody").value = n.body || "";
  setBodyMode(false);
  toggleNoteMenu(false);
  renderImages(scope, n);
  renderMeta(scope, n);
}

function renderMeta(scope, n) {
  const box = $("#edMeta");
  if (!n.updatedAt) { box.textContent = "새 노트"; return; }
  if (scope === "private") { box.textContent = "마지막 수정 " + fmtStamp.format(n.updatedAt); return; }
  box.textContent = `작성 ${who(n.createdBy)} · 마지막 수정 ${who(n.updatedBy)}, ${fmtStamp.format(n.updatedAt)}`;
}

function syncEditor(n) {
  const t = $("#noteTitle"), b = $("#noteBody");
  if (n.autoTitle !== undefined) S.autoTitle = !!n.autoTitle;
  const title = n.title || (S.autoTitle ? autoTitleFrom(n.body) : "");
  if (t.value !== title) t.value = title;
  if (b.value !== (n.body || "")) { b.value = n.body || ""; if (document.activeElement !== b) setBodyMode(false); }
  if ((n.images || []).join() !== $("#noteImages").dataset.ids) renderImages(S.open.scope, n); // 다른 사람이 사진을 더하거나 지웠을 때만
  renderMeta(S.open.scope, n);
}

function closeEditor() {
  S.open = null; S.dirty = false;
  renderView();
  $("#app").dataset.view = "list";
  renderRail();
}

// 저장할 제목: 자동이면 본문 첫 줄 (제목 칸을 지우는 중이면 칸은 건드리지 않음)
function currentTitle() {
  const t = $("#noteTitle");
  let title = t.value;
  if (S.autoTitle && !title.trim()) { title = autoTitleFrom($("#noteBody").value); if (document.activeElement !== t) t.value = title; }
  return { title, autoTitle: !!S.autoTitle };
}

function onEdit() {
  if (!S.open) return;
  S.dirty = true;
  setStatus("입력 중…");
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(flushSave, 800);
}

// 쓰기를 한 줄로 세워서 같은 문서에 저장이 겹치지 않게 함
function queue(fn) {
  S.writes++;
  S.chain = S.chain.then(fn).finally(() => { S.writes--; });
  return S.chain;
}

function flushSave() {
  clearTimeout(S.saveTimer);
  if (!S.open || !S.dirty) return S.chain;
  S.dirty = false;
  const { scope, id } = S.open;
  const ref = docIn(notesCol(scope), id);
  const data = { ...currentTitle(), body: $("#noteBody").value, updatedAt: Date.now(), updatedBy: S.uid };
  const draft = S.draft && S.draft.id === id ? S.draft : null;
  if (draft) {
    if (!data.title.trim() && !data.body.trim() && !(draft.note.images || []).length) { setStatus(""); return S.chain; } // 아직 빈 노트: 저장 안 함
    S.draft = null;
    const first = { ...draft.note, ...data };
    setStatus("저장 중…");
    return queue(async () => {
      try {
        await setDoc(ref, first);
        if (S.open && S.open.id === id && !S.dirty) setStatus("저장됨 · " + fmtClock.format(Date.now()));
        saveLast(); // 처음 저장된 새 노트도 새로고침하면 다시 열리게
      } catch (e) {
        if (S.open && S.open.id === id) { S.dirty = true; S.draft = draft; }
        setStatus(errText(e, "노트 만들기에"));
      }
    });
  }
  setStatus("저장 중…");
  return queue(async () => {
    try {
      await updateDoc(ref, data);
      if (S.open && S.open.id === id && !S.dirty) setStatus("저장됨 · " + fmtClock.format(Date.now()));
    } catch (e) {
      if (S.open && S.open.id === id) S.dirty = true;
      setStatus(errText(e, "저장에"));
    }
  });
}

// 맨 윗줄 + 를 누르면 새 탭 창: 이름을 정하고, "초대해서 공유 노트로 만들기"를 체크하면 공유 탭(초대 수락 전 빈 파랑 점, 수락 후 파랑), 아니면 혼자 쓰는 탭(호박색)
// 맨 윗줄 + 바로 아래, 오른쪽 줄에 맞춰 띄움
function placeNewMenu() { placeRight($("#newMenu"), $("#tabAdd"), 6); }

function toggleNewMenu(force) {
  const menu = $("#newMenu");
  const open = force !== undefined ? force : menu.hidden;
  menu.hidden = !open;
  const anchor = $("#tabAdd");
  if (anchor) anchor.setAttribute("aria-expanded", String(open));
  if (!open) return;
  placeNewMenu();
  const email = canEmailInvite();
  const nameIn = el("input", { class: "field", id: "nnName", type: "text", placeholder: "노트북 이름 (예: 회사, 여행)", autocomplete: "off", maxlength: "40", "aria-label": "노트북 이름" });
  const share = el("input", { type: "checkbox", id: "nnShare" });
  const emailIn = el("input", { class: "field", id: "nnInvite", type: "text", inputmode: "email", autocomplete: "off", placeholder: "초대할 구글 이메일 (여러 명은 쉼표로)", "aria-label": "초대할 사람" });
  const fields = el("div", { class: "nn-fields", hidden: true },
    email ? emailIn : el("p", { class: "fld-help", text: "만든 뒤 사람 아이콘에서 참여 코드를 복사해 보내 주세요." }),
    // 초대받는 사람에게 내가 어떻게 보이는지 (닉네임 + 구글 메일)
    email && el("p", { class: "fld-help nn-me" }, "받는 사람에게는 ", el("strong", { text: myLabel() }), S.email ? ` (${S.email})` : "", " 님의 초대로 보여요."));
  const msg = el("p", { class: "fld-msg", role: "status" });
  const submit = el("button", { class: "btn primary", type: "submit", text: "만들기" });
  const form = el("form", { class: "nn scope-private" },
    nameIn,
    el("label", { class: "check-row" }, share, el("span", { text: "다른 사람을 초대해서 공유 노트북으로 만들기" })),
    fields, msg,
    el("div", { class: "panel-actions" },
      el("button", { type: "button", class: "link", text: "취소", onclick: () => toggleNewMenu(false) }), submit));
  // 초대할 메일을 적었을 때만 파랑(대기), 아니면 호박색
  const paintForm = () => { form.className = "nn " + (share.checked && emailIn.value.trim() ? "scope-pending" : "scope-private"); };
  emailIn.addEventListener("input", paintForm);
  share.addEventListener("change", () => {
    fields.hidden = !share.checked;
    paintForm();
    msg.textContent = "";
    if (share.checked && email) emailIn.focus();
  });
  // 만들기: 새 노트북이 생기고 기본 화면이 열림 (체크하면 초대장도 보냄)
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    submit.disabled = true;
    const sid = await createSpace(nameIn.value, share.checked && email ? emailIn.value : "", submit, share.checked);
    submit.disabled = false;
    if (!sid) return;
    toggleNewMenu(false);
  });
  // 이메일 초대가 안 되는 곳(claude.ai 미리보기)에서는 받은 참여 코드로 들어가는 길을 둠
  const join = !email && el("button", { type: "button", class: "nn-join", text: "참여 코드를 받았나요? 코드로 참여하기",
    onclick: () => { toggleNewMenu(false); openPanel("new"); } });
  menu.replaceChildren(...[form, join].filter(Boolean));
  nameIn.focus();
}

function createNote(target) {
  const scope = target || S.tab;
  if (!S.uid) return;
  flushSave();
  if (scope !== S.tab) { S.tab = scope; S.tabChosen = true; S.panel = null; closeSearch(); renderTabs(); if (isSpace(scope)) renderProjects(); }
  dropDraft();
  const ref = docIn(notesCol(scope));
  const now = Date.now();
  const data = { title: "", body: "", createdBy: S.uid, updatedBy: S.uid, createdAt: now, updatedAt: now };
  // 새 노트는 아직 저장하지 않음: 제목이나 내용을 한 글자라도 쓰면 그때 처음 저장 (빈 노트가 쌓이지 않게)
  S.draft = { scope, id: ref.id, note: { id: ref.id, ...data } };
  S.notes[scope] = [S.draft.note, ...(S.notes[scope] || [])];
  S.open = { scope, id: ref.id }; S.dirty = false; S.panel = null;
  fillEditor(scope, { ...data, updatedAt: 0 });
  setStatus("");
  renderView();
  $("#app").dataset.view = "detail";
  renderRail();
  $("#noteTitle").focus();
}

// 아무것도 안 쓰고 떠난 새 노트는 목록에서 없앰 (저장된 적이 없으니 지울 것도 없음)
function dropDraft() {
  const d = S.draft;
  if (!d || (S.open && S.open.id === d.id)) return;
  S.draft = null;
  S.notes[d.scope] = (S.notes[d.scope] || []).filter((n) => n.id !== d.id);
}

function arm(btn, label, action) {
  if (btn.classList.contains("armed")) { action(); return; }
  btn.classList.add("armed");
  const orig = btn.textContent;
  btn.textContent = label;
  btn._t = setTimeout(() => disarm(btn, orig), 3000);
}
function disarm(btn, label) { clearTimeout(btn._t); btn.classList.remove("armed"); btn.textContent = label; }

function deleteOpen() {
  if (!S.open) return;
  const { scope, id } = S.open;
  clearTimeout(S.saveTimer);
  S.dirty = false;
  if (S.draft && S.draft.id === id) { S.draft = null; S.notes[scope] = (S.notes[scope] || []).filter((n) => n.id !== id); closeEditor(); return; } // 저장 전 새 노트는 그냥 버림
  closeEditor();
  trashNotes(scope, [id]);
}

// 휴지통으로 보내기 / 되살리기 / 완전히 지우기
function trashNotes(scope, ids) {
  if (S.draft && ids.includes(S.draft.id)) {
    const d = S.draft; S.draft = null;
    S.notes[d.scope] = (S.notes[d.scope] || []).filter((n) => n.id !== d.id);
    ids = ids.filter((id) => id !== d.id);
    if (S.open && S.open.id === d.id) { S.open = null; S.dirty = false; renderView(); $("#app").dataset.view = "list"; }
    if (!ids.length) { renderRail(); return; }
  }
  if (S.open && S.open.scope === scope && ids.includes(S.open.id)) { clearTimeout(S.saveTimer); S.dirty = false; S.open = null; renderView(); $("#app").dataset.view = "list"; }
  const now = Date.now();
  const moved = (S.notes[scope] || []).filter((n) => ids.includes(n.id)).map((n) => ({ ...n, deletedAt: now, deletedBy: S.uid }));
  S.notes[scope] = (S.notes[scope] || []).filter((n) => !ids.includes(n.id));
  S.trash[scope] = [...moved, ...(S.trash[scope] || [])];
  S.swiped = null;
  renderRail();
  // 서버에 이미 없는 노트(다른 기기·다른 멤버가 먼저 지움)는 지우려던 결과와 같으니 실패로 알리지 않음
  for (const id of ids) queue(() => updateDoc(docIn(notesCol(scope), id), { deletedAt: now, deletedBy: S.uid })
    .catch((e) => { if (e && e.code !== "not-found") setBanner(errText(e, "삭제에")); }));
  showToast(ids.length > 1 ? `노트 ${ids.length}개를 휴지통으로 옮겼어요` : "휴지통으로 옮겼어요", "되돌리기", () => ids.forEach((id) => restoreNote(scope, id)));
}

// 화면 아래 잠깐 뜨는 알림 (되돌리기 버튼 하나)
function showToast(text, label, action) {
  const t = $("#toast");
  clearTimeout(t._timer);
  t.replaceChildren(...[el("span", { text }), label && el("button", { type: "button", text: label, onclick: () => { t.hidden = true; action(); } })].filter(Boolean));
  t.hidden = false;
  t._timer = setTimeout(() => { t.hidden = true; }, 5000);
}
function restoreNote(scope, id) {
  const n = (S.trash[scope] || []).find((x) => x.id === id);
  if (!n) return;
  S.trash[scope] = S.trash[scope].filter((x) => x.id !== id);
  S.notes[scope] = [{ ...n, deletedAt: 0 }, ...(S.notes[scope] || [])].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  renderRail();
  queue(() => updateDoc(docIn(notesCol(scope), id), { deletedAt: 0, deletedBy: null })
    .catch((e) => setBanner(e && e.code === "not-found" ? "이 노트는 이미 완전히 지워져서 되살릴 수 없어요." : errText(e, "되살리기에"))));
}
function purgeNotes(scope, ids) {
  (S.trash[scope] || []).filter((n) => ids.includes(n.id)).forEach((n) => deleteImagesOf(scope, n));
  S.trash[scope] = (S.trash[scope] || []).filter((n) => !ids.includes(n.id));
  renderRail();
  for (const id of ids) queue(() => deleteDoc(docIn(notesCol(scope), id)).catch((e) => setBanner(errText(e, "완전히 지우기에"))));
}
// 휴지통·사진 모아보기처럼 노트북 목록 대신 보이는 화면
const special = () => S.trashView || S.photoView || S.searchView;
function openTrash(on) {
  if (on) { flushSave(); endSelect(); closeSearch(); S.open = null; S.dirty = false; S.panel = null; S.board = false; }
  S.trashView = on; S.photoView = false; S.searchView = false; S.swiped = null;
  $("#app").dataset.view = "list";
  renderAll();
}
/* ---------- 사진 모아보기: 모든 노트북의 사진을 한곳에 (최근 고친 노트 먼저) ---------- */
function openPhotos(on) {
  if (on) { flushSave(); endSelect(); closeSearch(); S.open = null; S.dirty = false; S.panel = null; S.board = false; }
  S.photoView = on; S.trashView = false; S.searchView = false; S.swiped = null;
  $("#app").dataset.view = "list";
  renderAll();
}
function allPhotos() {
  return orderedTabs().flatMap((t) => (S.notes[t.id] || []).filter((n) => (n.images || []).length && !(S.draft && S.draft.id === n.id)).map((n) => ({ n, scope: t.id })))
    .sort((a, b) => (b.n.updatedAt || 0) - (a.n.updatedAt || 0))
    .flatMap(({ n, scope }) => n.images.map((iid) => ({ n, scope, iid })));
}
// 화면에 들어온 사진만 불러옴 (사진이 많아도 읽기 횟수를 아낌)
const photoObserver = "IntersectionObserver" in window ? new IntersectionObserver((entries) => {
  for (const en of entries) if (en.isIntersecting) { photoObserver.unobserve(en.target); en.target._load(); }
}, { rootMargin: "200px" }) : null;
function renderPhotos() {
  const list = allPhotos();
  $("#trashBar").replaceChildren(
    el("span", { class: "trash-title", text: "사진" }),
    el("span", { class: "trash-count", text: list.length ? `${list.length}장` : "" }),
    el("span", { class: "grow" }),
    el("button", { class: "link", text: "닫기", onclick: () => openPhotos(false) }));
  if (!list.length) { $("#list").replaceChildren(el("div", { class: "hint", text: "아직 첨부한 사진이 없어요." })); return; }
  $("#list").replaceChildren(el("div", { class: "photo-grid" }, ...list.map(({ n, scope, iid }) => {
    const btn = el("button", { type: "button", class: "photo-cell", "aria-label": `${titleOf(n) || "제목 없음"}의 사진`, title: titleOf(n) || "제목 없음", onclick: () => openLightbox(scope, n.id, iid) });
    const show = (src) => btn.replaceChildren(el("img", { src, alt: "", loading: "lazy" }));
    btn._load = () => getDoc(docIn(imagesCol(scope, n.id), iid)).then((d) => { if (d.exists) { imgCache.set(iid, d.data.data); show(d.data.data); } else btn.remove(); }).catch(() => {});
    if (imgCache.has(iid)) show(imgCache.get(iid)); else if (photoObserver) photoObserver.observe(btn); else btn._load();
    return btn;
  })));
}

// 휴지통에 보일 노트: 지금 있는 노트북들의 지운 노트, 최근에 지운 순
function trashedNotes() {
  return orderedTabs().flatMap((t) => (S.trash[t.id] || []).map((n) => ({ ...n, scope: t.id })))
    .sort((a, b) => b.deletedAt - a.deletedAt);
}

// ⋯ 버튼 아래, 오른쪽 끝을 맞춰서 띄움 (화면 밖으로 나가지 않게)
function placeNoteMenu() {
  const menu = $("#noteMenu");
  if (menu.hidden) return;
  const r = $("#moreBtn").getBoundingClientRect();
  menu.style.top = r.bottom + 6 + "px";
  menu.style.left = Math.max(16, Math.min(r.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 16)) + "px";
}

// 열린 노트를 .txt 로 내려받기: 제목 + 빈 줄 + 본문 (아직 저장 전인 입력까지). 파일 이름은 제목
function exportOpenNote() {
  if (!S.open) return;
  flushSave();
  const title = ($("#noteTitle").value || "").trim() || autoTitleFrom($("#noteBody").value);
  const body = $("#noteBody").value;
  const text = (title ? title + "\n\n" : "") + body;
  const name = (title || "제목 없음").replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "노트";
  // 앞의 \uFEFF 는 윈도우 메모장 등에서 한글이 깨지지 않게 (UTF-8 표시)
  const url = URL.createObjectURL(new Blob(["\uFEFF" + text.replace(/\n/g, "\r\n")], { type: "text/plain;charset=utf-8" }));
  const a = el("a", { href: url, download: name + ".txt" });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  showToast(`‘${name}.txt’ 로 내보냈어요`);
}

// 노트 화면 오른쪽 위 ⋯ 메뉴: 다른 노트북으로 옮기기 · 삭제
function toggleNoteMenu(force, page = "main") {
  const menu = $("#noteMenu"), btn = $("#moreBtn");
  const open = force !== undefined ? force : menu.hidden;
  menu.hidden = !open;
  btn.setAttribute("aria-expanded", String(open));
  if (!open || !S.open) { menu.hidden = true; return; }
  const item = (props, ...kids) => el("button", { type: "button", class: "menu-item", role: "menuitem", ...props }, ...kids);
  if (page === "info") {
    // 노트 정보: 처음 만든 때와 마지막으로 고친 때 (누가 했는지도), 노트북, 글자 수, 사진 수
    const n = openNoteData() || {};
    const draft = S.draft && S.draft.id === S.open.id;
    const shared = S.open.scope !== "private";
    const by = (uid) => (shared && uid ? ` · ${who(uid)}` : "");
    const row = (label, value) => el("div", { class: "info-row" }, el("span", { class: "info-label", text: label }), el("span", { class: "info-value", text: value }));
    menu.replaceChildren(
      el("div", { class: "menu-label", text: "노트 정보" }),
      el("div", { class: "note-info" },
        row("처음 만든 날", draft || !n.createdAt ? "아직 저장 전" : fmtFull.format(n.createdAt) + by(n.createdBy)),
        row("마지막 수정", draft || !n.updatedAt ? "아직 저장 전" : fmtFull.format(n.updatedAt) + by(n.updatedBy)),
        row("노트북", S.open.scope === "private" ? "노트" : spaceName(S.open.scope)),
        row("글자 수", `${[...$("#noteBody").value.replace(/\s/g, "")].length.toLocaleString()}자 (공백 빼고)`),
        (n.images || []).length ? row("사진", `${n.images.length}장`) : null),
      el("div", { class: "menu-sep" }),
      item({ onclick: (e) => { e.stopPropagation(); toggleNoteMenu(true); } }, "← 뒤로"));
  } else if (page === "move") {
    const targets = orderedTabs().filter((t) => t.id !== S.open.scope);
    menu.replaceChildren(
      el("div", { class: "menu-label", text: "어느 노트북으로 옮길까요?" }),
      ...targets.map((t) => item({ class: "menu-item " + scopeClass(t.id), onclick: () => { toggleNoteMenu(false); moveOpen(t.id); } },
        el("span", { class: "dot" }), el("span", { class: "grow", text: t.name }))),
      ...(targets.length ? [] : [el("div", { class: "menu-label", text: "옮길 다른 노트북이 없어요." })]),
      el("div", { class: "menu-sep" }),
      item({ onclick: (e) => { e.stopPropagation(); toggleNoteMenu(true); } }, "← 뒤로"));
  } else {
    const del = item({ class: "menu-item danger", text: "삭제",
      onclick: (e) => { e.stopPropagation(); toggleNoteMenu(false); deleteOpen(); } }); // 휴지통으로 가고 '되돌리기'가 뜸
    menu.replaceChildren(
      // 가장 자주 쓰는 '옮기기'는 맨 위에 아이콘과 함께 (다른 항목은 글자만)
      item({ class: "menu-item menu-main", onclick: (e) => { e.stopPropagation(); toggleNoteMenu(true, "move"); } },
        svg('<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h3l1.5 1.5h6.5A1.5 1.5 0 0 1 17 8v6.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 14.5z"/><path d="M8 11h5M11 9l2 2-2 2"/>'), el("span", { text: "다른 노트북으로 옮기기" })),
      el("div", { class: "menu-sep" }),
      item({ onclick: (e) => { e.stopPropagation(); toggleNoteMenu(true, "info"); } }, "노트 정보"),
      item({ onclick: () => { toggleNoteMenu(false); togglePin(); } }, (openNoteData() || {}).pinned ? "고정 해제" : "상단 고정"),
      item({ onclick: () => { toggleNoteMenu(false); $("#imgInput").click(); } }, "사진 첨부"),
      item({ onclick: () => { toggleNoteMenu(false); exportOpenNote(); } }, "텍스트 파일로 내보내기"),
      el("div", { class: "menu-sep" }),
      del);
  }
  placeNoteMenu();
  const first = menu.querySelector(".menu-item");
  if (first) first.focus();
}

// 옮기기 = 새 노트북에 같은 내용으로 만들고, 성공하면 원래 노트를 지움. 옮긴 뒤엔 그 노트북에서 노트를 계속 열어 둠
async function moveOpen(target) {
  if (!S.open || target === S.open.scope) return;
  const { scope, id } = S.open;
  const n = (S.notes[scope] || []).find((x) => x.id === id) || {};
  const now = Date.now();
  const data = {
    ...currentTitle(), body: $("#noteBody").value, images: n.images || [], imageSizes: n.imageSizes || {}, pinned: !!n.pinned,
    createdBy: n.createdBy || S.uid, createdAt: n.createdAt || now, updatedBy: S.uid, updatedAt: now,
  };
  clearTimeout(S.saveTimer);
  S.dirty = false;
  if (S.draft && S.draft.id === id) S.draft = null;
  const from = docIn(notesCol(scope), id), to = docIn(notesCol(target));
  S.notes[scope] = (S.notes[scope] || []).filter((x) => x.id !== id);
  S.notes[target] = [{ id: to.id, ...data }, ...(S.notes[target] || [])];
  S.tab = target; S.tabChosen = true; S.panel = null; S.board = false;
  S.open = { scope: target, id: to.id };
  closeSearch(); endSelect();
  if (isSpace(target)) renderProjects();
  fillEditor(target, data);
  setStatus("옮기는 중…");
  renderAll();
  $("#app").dataset.view = "detail";
  queue(async () => {
    try {
      // 사진도 새 노트북으로 옮겨 적은 뒤 노트를 만듦
      for (const iid of data.images) {
        const d = await getDoc(docIn(imagesCol(scope, id), iid));
        if (d.exists) await setDoc(docIn(imagesCol(target, to.id), iid), d.data);
      }
      await setDoc(to, data);
    } catch (e) {
      // 새 노트북에 못 만들었으면 원래 노트는 그대로 둠
      S.notes[target] = (S.notes[target] || []).filter((x) => x.id !== to.id);
      S.notes[scope] = [{ id, ...n, ...data }, ...(S.notes[scope] || [])];
      setBanner(errText(e, "옮기기에"));
      switchTab(scope); openNote(scope, id);
      return;
    }
    try { deleteImagesOf(scope, { id, images: data.images }); await deleteDoc(from); } catch (e) { setBanner(errText(e, "원래 노트 지우기에")); }
    if (S.open && S.open.id === to.id) setStatus(`${target === "private" ? "노트" : spaceName(target)} 노트북으로 옮김`);
  });
}

/* ---------- 사용량: 내가 볼 수 있는 노트북의 노트·사진 (휴지통 포함) ---------- */
const FREE_BYTES = 1024 ** 3; // 무료 요금제 1GB
const EST_IMG = 250 * 1024;   // 크기를 아직 모르는 예전 사진은 평균 250KB 로 어림
function usage() {
  let notes = 0, photos = 0, bytes = 0, guessed = 0;
  const scopes = orderedTabs().map((t) => t.id);
  for (const sc of scopes) for (const n of [...(S.notes[sc] || []), ...(S.trash[sc] || [])]) {
    if (S.draft && S.draft.id === n.id) continue;
    notes++;
    bytes += new Blob([(n.title || "") + (n.body || "")]).size + 300; // 글 + 기록 정보 어림
    for (const iid of n.images || []) {
      photos++;
      const sz = n.imageSizes && n.imageSizes[iid];
      if (sz) bytes += sz; else { bytes += EST_IMG; guessed++; }
    }
  }
  return { notes, photos, bytes, guessed };
}
function fmtBytes(b) { return b >= 1024 ** 3 ? (b / 1024 ** 3).toFixed(2) + "GB" : b >= 1024 ** 2 ? (b / 1024 ** 2).toFixed(1) + "MB" : Math.max(1, Math.round(b / 1024)) + "KB"; }
function usageText() {
  const u = usage();
  const pct = u.bytes / FREE_BYTES * 100;
  return `노트 ${u.notes}개 · 사진 ${u.photos}장 · ${u.guessed ? "약 " : ""}${fmtBytes(u.bytes)} (무료 1GB 중 ${pct < 0.1 ? "0.1% 미만" : pct.toFixed(1) + "%"})`;
}

/* ---------- 사진 첨부 ----------
   사진은 노트 아래 images 에 한 장씩 저장(…/notes/<노트>/images/<사진>, 규칙은 노트와 같음).
   노트 문서에는 사진 id 순서만(images: [...]). 노트를 열 때만 불러와서 읽기 횟수를 아낌.
   저장 공간을 아끼려고 긴 쪽 1600px · JPEG 로 줄여서 올림 (문서 하나 1MB 한도 안쪽) */
const imagesCol = (scope, nid) => (scope === "private" ? collection("users", S.uid, "notes", nid, "images") : collection("spaces", scope, "notes", nid, "images"));
const imgCache = new Map();
const openNoteData = () => S.open && (S.notes[S.open.scope] || []).find((n) => n.id === S.open.id);

async function shrinkImage(file) {
  const bmp = await createImageBitmap(file);
  for (const [side, q] of [[1600, 0.82], [1280, 0.7], [960, 0.6]]) {
    const k = Math.min(1, side / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    const g = c.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); // 투명 배경은 흰색으로
    g.drawImage(bmp, 0, 0, c.width, c.height);
    const data = c.toDataURL("image/jpeg", q);
    if (data.length < 900000) return { data, w: c.width, h: c.height };
  }
  throw Object.assign(new Error("too big"), { code: "too-big" });
}

async function addImages(files) {
  const list = [...files].filter((f) => f.type.startsWith("image/"));
  if (!list.length) return;
  if (!S.open) { if (!S.tab || special()) return; createNote(S.tab); }
  const { scope, id } = S.open;
  const n = openNoteData();
  if (!n) return;
  setStatus(`사진 올리는 중… (${list.length}장)`);
  const added = [], sizes = {};
  for (const f of list) {
    try {
      const img = await shrinkImage(f);
      const ref = docIn(imagesCol(scope, id));
      imgCache.set(ref.id, img.data);
      await queue(() => setDoc(ref, { ...img, createdAt: Date.now(), createdBy: S.uid }));
      added.push(ref.id); sizes[ref.id] = img.data.length;
    } catch (e) { setBanner(e.code === "too-big" ? `‘${f.name}’ 는 너무 커서 올리지 못했어요.` : errText(e, "사진 올리기에")); }
  }
  if (!added.length) { setStatus(""); return; }
  const images = [...(n.images || []), ...added];
  const imageSizes = { ...(n.imageSizes || {}), ...sizes };
  n.images = images; n.imageSizes = imageSizes;
  renderImages(scope, n);
  if (S.draft && S.draft.id === id) { S.draft.note.images = images; S.draft.note.imageSizes = imageSizes; S.dirty = true; flushSave(); }
  else queue(() => updateDoc(docIn(notesCol(scope), id), { images, imageSizes, updatedAt: Date.now(), updatedBy: S.uid }).catch((e) => setBanner(errText(e, "사진 저장에"))));
  setStatus("저장됨 · " + fmtClock.format(Date.now()));
  renderRail();
}

function renderImages(scope, n) {
  const box = $("#noteImages"), ids = (n && n.images) || [];
  box.hidden = !ids.length;
  box.dataset.ids = ids.join();
  box.replaceChildren(...ids.map((iid) => {
    const btn = el("button", { type: "button", class: "thumb" + (imgCache.has(iid) ? "" : " loading"), "aria-label": "사진 크게 보기", onclick: () => openLightbox(scope, n.id, iid) },
      imgCache.has(iid) ? el("img", { src: imgCache.get(iid), alt: "" }) : "…");
    if (!imgCache.has(iid)) getDoc(docIn(imagesCol(scope, n.id), iid)).then((d) => {
      if (!d.exists) { btn.remove(); return; }
      imgCache.set(iid, d.data.data);
      btn.classList.remove("loading"); btn.replaceChildren(el("img", { src: d.data.data, alt: "" }));
      // 예전에 올린 사진은 크기 기록이 없어서, 불러온 김에 노트에 적어 둠 (사용량 계산용)
      if (!(n.imageSizes && n.imageSizes[iid])) {
        n.imageSizes = { ...(n.imageSizes || {}), [iid]: d.data.data.length };
        if (!(S.draft && S.draft.id === n.id)) queue(() => updateDoc(docIn(notesCol(scope), n.id), { imageSizes: n.imageSizes }).catch(() => {}));
      }
    }).catch(() => {});
    return btn;
  }));
}

// 라이트박스에서 ←→로 넘길 사진 목록: 사진 모아보기면 전체, 아니면 그 노트의 사진
let lbSeq = [], lbAt = -1, lbToken = 0;
function lightboxSeq(scope, nid) {
  if (S.photoView) return allPhotos().map(({ n, scope: sc, iid }) => ({ scope: sc, nid: n.id, iid }));
  const n = (S.notes[scope] || []).find((x) => x.id === nid);
  return ((n && n.images) || []).map((iid) => ({ scope, nid, iid }));
}
function stepLightbox(d) {
  if (lbSeq.length < 2 || lbAt < 0) return;
  const at = (lbAt + d + lbSeq.length) % lbSeq.length, { scope, nid, iid } = lbSeq[at], t = ++lbToken;
  if (imgCache.has(iid)) return openLightbox(scope, nid, iid, true);
  getDoc(docIn(imagesCol(scope, nid), iid)).then((x) => {
    if (t !== lbToken || $("#lightbox").hidden) return;
    if (x.exists) { imgCache.set(iid, x.data.data); openLightbox(scope, nid, iid, true); }
    else { lbSeq.splice(at, 1); if (at < lbAt) lbAt--; stepLightbox(d); }
  }).catch(() => {});
}
function openLightbox(scope, nid, iid, keep) {
  const lb = $("#lightbox"), src = imgCache.get(iid);
  if (!src) return;
  if (!keep) lbSeq = lightboxSeq(scope, nid);
  lbAt = lbSeq.findIndex((x) => x.iid === iid);
  $("#lbCount").textContent = lbSeq.length > 1 && lbAt >= 0 ? `${lbAt + 1} / ${lbSeq.length}` : "";
  $("#lbImg").src = src;
  const n = (S.notes[scope] || []).find((x) => x.id === nid);
  $("#lbDown").href = src; $("#lbDown").download = `${(n && titleOf(n)) || "사진"}-${(n.images || []).indexOf(iid) + 1}.jpg`.replace(/[\\/:*?"<>|]/g, " ");
  const del = $("#lbDel");
  disarm(del, "삭제");
  del.onclick = () => arm(del, "한 번 더 누르면 삭제", () => { closeLightbox(); removeImage(scope, nid, iid); if (S.photoView) renderRail(); });
  const go = $("#lbOpen");
  go.hidden = !S.photoView; // 사진 모아보기에서 열었을 때만: 그 사진이 있는 노트로
  // 새 창에 그 노트만 띄움 → 이 창에서는 사진을 이어서 볼 수 있음
  go.onclick = () => { const w = window.open(`${location.pathname}?note=${encodeURIComponent(scope + "/" + nid)}`, `alko-note-${nid}`, "popup,width=760,height=900"); if (w) w.focus(); };
  lb.hidden = false;
}
function closeLightbox() { $("#lightbox").hidden = true; $("#lbImg").src = ""; lbToken++; }
function removeImage(scope, nid, iid) {
  const n = (S.notes[scope] || []).find((x) => x.id === nid);
  if (!n) return;
  n.images = (n.images || []).filter((x) => x !== iid);
  if (n.imageSizes) { n.imageSizes = { ...n.imageSizes }; delete n.imageSizes[iid]; }
  if (S.open && S.open.id === nid) renderImages(scope, n);
  renderRail();
  queue(() => updateDoc(docIn(notesCol(scope), nid), { images: n.images, imageSizes: n.imageSizes || {}, updatedAt: Date.now(), updatedBy: S.uid }).catch((e) => setBanner(errText(e, "사진 삭제에"))));
  queue(() => deleteDoc(docIn(imagesCol(scope, nid), iid)).catch(() => {}));
  imgCache.delete(iid);
}
// 노트를 완전히 지울 때 그 노트의 사진도 함께 지움
function deleteImagesOf(scope, n) {
  for (const iid of (n && n.images) || []) { imgCache.delete(iid); queue(() => deleteDoc(docIn(imagesCol(scope, n.id), iid)).catch(() => {})); }
}

$("#lbClose").addEventListener("click", closeLightbox);
$("#lightbox").addEventListener("click", (e) => { if (e.target.id === "lightbox" || e.target.id === "lbImg") closeLightbox(); });
document.addEventListener("keydown", (e) => {
  if ($("#lightbox").hidden) return;
  if (e.key === "Escape") closeLightbox();
  else if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); stepLightbox(e.key === "ArrowLeft" ? -1 : 1); }
});
$("#imgInput").addEventListener("change", (e) => { addImages(e.target.files); e.target.value = ""; });
// 데스크톱: 노트 칸에 사진 파일을 끌어다 놓기 (열린 노트가 없으면 새 노트를 만들어 붙임)
for (const id of ["#editorView", "#emptyView"]) {
  const v = $(id);
  const hasFiles = (e) => [...(e.dataTransfer && e.dataTransfer.types) || []].includes("Files");
  v.addEventListener("dragover", (e) => { if (!hasFiles(e) || !S.tab || (special() && !S.open)) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; v.classList.add("dropping"); });
  v.addEventListener("dragleave", (e) => { if (!v.contains(e.relatedTarget)) v.classList.remove("dropping"); });
  v.addEventListener("drop", (e) => { if (!hasFiles(e)) return; e.preventDefault(); v.classList.remove("dropping"); addImages(e.dataTransfer.files); });
}
// 붙여넣기(Ctrl+V)로도 사진 첨부
for (const id of ["#noteTitle", "#noteBody"]) $(id).addEventListener("paste", (e) => {
  const files = [...(e.clipboardData && e.clipboardData.files) || []].filter((f) => f.type.startsWith("image/"));
  if (files.length) { e.preventDefault(); addImages(files); }
});

/* ---------- projects ---------- */
const DAY = 86400000;
const fmtDay = (s) => { const d = parseYmd(s); return `${d.getMonth() + 1}월 ${d.getDate()}일 (${DOW[d.getDay()]})`; };
function dday(deadline) {
  if (!deadline) return { text: "—", cls: "none" };
  const n = new Date();
  const diff = Math.round((parseYmd(deadline) - new Date(n.getFullYear(), n.getMonth(), n.getDate())) / DAY);
  if (diff === 0) return { text: "D-day", cls: "urgent" };
  return diff > 0 ? { text: `D-${diff}`, cls: diff <= 3 ? "urgent" : "" } : { text: `D+${-diff}`, cls: "urgent over" };
}
// 마감이 가까운 순, 마감 없는 건 맨 뒤
const byDeadline = (a, b) => (a.deadline || "9999").localeCompare(b.deadline || "9999") || (a.title || "").localeCompare(b.title || "");
const activeProjects = (sid) => (S.projects[sid] || []).filter((p) => !p.done).sort(byDeadline);

function renderProjects() {
  const sid = S.tab;
  if (!isSpace(sid)) return;
  const active = activeProjects(sid);
  // 완료한 프로젝트도 숨기지 않고 진행 중인 것 아래에 줄 그어서 보여 줌 (최근에 완료한 것부터)
  const done = (S.projects[sid] || []).filter((p) => p.done).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  $("#projCount").textContent = active.length ? `진행 중 ${active.length}개` : "";
  // 입력 중인 폼은 다시 그리지 않음 (상대방 저장으로 입력 내용이 날아가지 않게)
  if (S.editProject !== null && document.querySelector(".proj-form")) return;
  const rows = [];
  if (S.editProject === "new") rows.push(projectForm(null));
  if (!S.loaded["p:" + sid]) rows.push(el("div", { class: "hint", text: "불러오는 중…" }));
  else if (!active.length && !done.length && S.editProject !== "new") rows.push(el("div", { class: "hint", text: "프로젝트가 없어요. ‘+ 프로젝트’로 시작해 보세요." }));
  [...active, ...done].forEach((p) => rows.push(S.editProject === p.id ? projectForm(p) : projectRow(p)));
  $("#projList").replaceChildren(...rows);
}

function projectRow(p) {
  const d = p.done ? { text: "완료", cls: "none" } : dday(p.deadline);
  const sub = p.deadline ? fmtDay(p.deadline) + " 마감" : "마감 없음";
  return el("div", { class: "proj" + (p.done ? " done" : "") },
    el("button", { class: "check", "aria-pressed": String(!!p.done), "aria-label": p.done ? "진행 중으로 되돌리기" : "완료로 표시", title: p.done ? "진행 중으로 되돌리기" : "완료", onclick: () => toggleDone(p) }),
    el("span", { class: "dday " + d.cls, text: d.text }),
    el("div", { class: "proj-main" },
      el("div", { class: "proj-title", text: p.title }),
      el("div", { class: "proj-sub", text: sub })),
    el("span", { class: "proj-actions" },
      el("button", { class: "link", text: "수정", onclick: () => editProject(p.id) }),
      projDeleteBtn(p)));
}
function projDeleteBtn(p) {
  const btn = el("button", { class: "icon-btn proj-del", "aria-label": `‘${p.title}’ 삭제`, title: "삭제" },
    svg('<path d="M4 6h12M8 6V4.5h4V6M6 6l.7 10h6.6L14 6"/>'), el("span", { class: "tab-del-label", text: "삭제할까요?" }));
  btn.addEventListener("click", () => {
    if (btn.classList.contains("armed")) { clearTimeout(btn._t); removeProject(p); return; }
    btn.classList.add("armed");
    btn._t = setTimeout(() => btn.classList.remove("armed"), 3000);
  });
  return btn;
}

function projectForm(p) {
  // 삭제는 목록의 휴지통 아이콘으로 (수정 창에는 두지 않음)
  const form = el("form", { class: "proj-form" },
    el("input", { type: "text", id: "pjTitle", placeholder: "프로젝트 이름", "aria-label": "프로젝트 이름", required: true, autocomplete: "off", value: p ? p.title : "" }),
    el("div", { class: "pf-row" },
      el("label", { for: "pjDeadline", class: "pf-label", text: "마감일" }),
      el("input", { type: "date", id: "pjDeadline", value: p ? p.deadline || "" : "" })),
    el("div", { class: "pf-actions" },
      el("span", { class: "spacer" }),
      el("button", { type: "button", class: "link", text: "취소", onclick: closeProjectForm }),
      el("button", { type: "submit", class: "btn-ink", text: p ? "저장" : "추가" })));
  form.addEventListener("submit", (e) => { e.preventDefault(); saveProject(p); });
  form.addEventListener("keydown", (e) => { if (e.key === "Escape") closeProjectForm(); });
  return form;
}

function editProject(id) {
  S.editProject = id;
  document.querySelector(".proj-form") && document.querySelector(".proj-form").remove();
  renderProjects();
  $("#pjTitle").focus();
}
function closeProjectForm() {
  S.editProject = null;
  document.querySelector(".proj-form") && document.querySelector(".proj-form").remove();
  renderProjects();
}

async function saveProject(p) {
  const title = $("#pjTitle").value.trim();
  if (!title) return;
  const sid = S.tab;
  const data = { title, deadline: $("#pjDeadline").value || "", updatedAt: Date.now(), updatedBy: S.uid };
  closeProjectForm();
  try {
    if (p) await updateDoc(docIn(projectsCol(sid), p.id), data);
    else await addDoc(projectsCol(sid), { ...data, done: false, createdBy: S.uid, createdAt: data.updatedAt });
  } catch (e) { setBanner(errText(e, "프로젝트 저장에")); }
}
function toggleDone(p) {
  updateDoc(docIn(projectsCol(S.tab), p.id), { done: !p.done, updatedAt: Date.now(), updatedBy: S.uid })
    .catch((e) => setBanner(errText(e, "프로젝트 저장에")));
}
function removeProject(p) {
  closeProjectForm();
  deleteDoc(docIn(projectsCol(S.tab), p.id)).catch((e) => setBanner(errText(e, "프로젝트 삭제에")));
}

/* ---------- wiring ---------- */
$("#gSearchBtn").addEventListener("click", () => (S.searchView ? ($("#gSearch") && $("#gSearch").focus()) : openSearch()));
$("#selectBtn").addEventListener("click", startSelect);
$("#selCancel").addEventListener("click", endSelect);
$("#selAll").addEventListener("change", (e) => {
  S.select = new Set(e.target.checked ? visibleNotes().map((n) => n.id) : []);
  disarm($("#selDelete"), "삭제");
  renderRail();
});
$("#selDelete").addEventListener("click", deletePicked);
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && S.select && !e.target.closest("#newMenu")) endSelect(); });
$("#spaceClose").addEventListener("click", closePanel);
["#newBtn", "#newBtnEmpty", "#newBtnEditor"].forEach((id) => $(id).addEventListener("click", () => S.tab && createNote(S.tab)));
document.addEventListener("click", (e) => { if (!$("#newMenu").hidden && !e.target.closest("#newMenu")) toggleNewMenu(false); });
$("#newMenu").addEventListener("keydown", (e) => { if (e.key === "Escape") { toggleNewMenu(false); $("#tabAdd") && $("#tabAdd").focus(); } });
// 휴대폰은 키보드가 올라오고 내려갈 때도 resize 가 오므로 닫지 않고 자리만 다시 잡음
window.addEventListener("resize", placeNewMenu);
$("#projAdd").addEventListener("click", () => editProject("new"));
$("#projBack").addEventListener("click", () => { $("#app").dataset.view = "list"; });
$("#noteTitle").addEventListener("input", (e) => { S.autoTitle = !e.target.value.trim(); onEdit(); });
$("#noteBody").addEventListener("input", (e) => { autoBullet(e); if (S.autoTitle) $("#noteTitle").value = autoTitleFrom(e.target.value); onEdit(); });
$("#noteBody").addEventListener("keydown", continueBullet);
$("#noteBody").addEventListener("blur", () => setTimeout(() => { if (document.activeElement !== $("#noteBody")) setBodyMode(false); }, 0));

/* ---------- 본문 속 인터넷 링크 ---------- */
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;
const TRAIL_RE = /[.,;:!?…。、)\]}'"]+$/;
function findLinks(text) {
  const out = [];
  for (const m of text.matchAll(URL_RE)) {
    const url = m[0].replace(TRAIL_RE, "");
    if (url.length > 4) out.push({ start: m.index, end: m.index + url.length, url });
  }
  return out;
}
// 읽기 화면 그리기: 글자는 그대로, 링크만 <a>
function findDividers(text) {
  return [...text.matchAll(/^─{3,}$/gm)].map((m) => ({ start: m.index, end: m.index + m[0].length, hr: true }));
}
function renderNoteView(text) {
  const kids = []; let at = 0;
  const parts = [...findLinks(text), ...findDividers(text)].sort((a, b) => a.start - b.start);
  for (const l of parts) {
    if (l.start < at) continue;
    if (l.start > at) kids.push(document.createTextNode(text.slice(at, l.start)));
    if (l.hr) kids.push(el("span", { class: "note-hr", "aria-hidden": "true", text: text.slice(l.start, l.end) })); // 글자는 투명, 가운데 선만 (높이는 한 줄 그대로)
    else kids.push(el("a", { href: /^https?:/i.test(l.url) ? l.url : "https://" + l.url, target: "_blank", rel: "noopener noreferrer", text: l.url }));
    at = l.end;
  }
  kids.push(document.createTextNode(text.slice(at) + "\n")); // 마지막 빈 줄도 높이가 같게
  $("#noteView").replaceChildren(...kids);
}
// edit=true: 쓰기(textarea), false: 링크가 있으면 읽기 화면, 없으면 그대로 쓰기 칸
function setBodyMode(edit, caret) {
  const ta = $("#noteBody"), view = $("#noteView");
  const useView = !edit && (findLinks(ta.value).length > 0 || findDividers(ta.value).length > 0) && document.activeElement !== ta;
  if (useView) {
    renderNoteView(ta.value);
    const top = ta.scrollTop;
    ta.hidden = true; view.hidden = false; view.scrollTop = top;
  } else if (!view.hidden) {
    const top = view.scrollTop;
    view.hidden = true; ta.hidden = false; ta.scrollTop = top;
    if (edit) { ta.focus({ preventScroll: true }); if (caret != null) ta.setSelectionRange(caret, caret); ta.scrollTop = top; }
  }
}
// 읽기 화면에서 링크가 아닌 곳을 누르면, 누른 글자 위치에 커서를 두고 바로 편집
function viewOffsetAt(x, y) {
  const view = $("#noteView");
  const r = document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y)
    : document.caretPositionFromPoint ? (() => { const p = document.caretPositionFromPoint(x, y); return p && { startContainer: p.offsetNode, startOffset: p.offset }; })() : null;
  if (!r || !view.contains(r.startContainer)) return null;
  let off = 0;
  const walk = document.createTreeWalker(view, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (n === r.startContainer) return Math.min(off + r.startOffset, $("#noteBody").value.length);
    off += n.data.length;
  }
  return null;
}
$("#noteView").addEventListener("click", (e) => {
  if (e.target.closest("a")) return; // 링크는 새 탭에서 열림
  setBodyMode(true, viewOffsetAt(e.clientX, e.clientY));
});
$("#noteView").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.target.closest("a")) { e.preventDefault(); setBodyMode(true, $("#noteBody").value.length); }
});

// 글머리 기호: 줄 맨 앞에 "- " 또는 "* " 를 치면 "• " 로 바꿈
const BULLET = "• ";
function lineStart(ta) { return ta.value.lastIndexOf("\n", ta.selectionStart - 1) + 1; }
// 되돌리기(Ctrl+Z)가 되도록 브라우저 입력으로 바꿔 넣음 (안 되는 브라우저는 직접 바꿈)
function replaceText(ta, from, to, text) {
  ta.setSelectionRange(from, to);
  if (!document.execCommand || !document.execCommand("insertText", false, text)) {
    ta.setRangeText(text, from, to, "end");
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  }
  ta.setSelectionRange(from + text.length, from + text.length); // 크롬은 지운 뒤 커서를 윗줄 끝에 두기도 해서 직접 맞춤
}
function autoBullet(e) {
  const ta = e.target;
  // 휴대폰 키보드는 Enter 키 대신 '줄바꿈이 들어갔다'만 알려 주기도 해서, 그때도 글머리를 이어 줌
  if ((e.inputType === "insertLineBreak" || e.inputType === "insertParagraph") && ta.selectionStart === ta.selectionEnd) {
    const caret = ta.selectionStart, prevStart = ta.value.lastIndexOf("\n", caret - 2) + 1;
    const prev = ta.value.slice(prevStart, caret - 1);
    if (isDashLine(prev)) { replaceText(ta, prevStart, caret - 1, DIVIDER); ta.setSelectionRange(prevStart + DIVIDER.length + 1, prevStart + DIVIDER.length + 1); return; }
    if (!prev.startsWith(BULLET)) return;
    if (!prev.slice(BULLET.length).trim()) replaceText(ta, prevStart, caret, "");
    else replaceText(ta, caret, caret, BULLET);
    return;
  }
  if (e.inputType !== "insertText" || e.data !== " " || e.isComposing) return;
  const start = lineStart(ta), head = ta.value.slice(start, ta.selectionStart);
  if (head === "- " || head === "* ") replaceText(ta, start, ta.selectionStart, BULLET);
}
// 글머리 줄에서 Enter: 다음 줄도 "• " 로 시작. 내용 없는 글머리 줄에서 Enter 면 목록을 끝냄(기호만 지움)
// 구분선: '-' 만 세 개 이상 쓴 줄에서 Enter → 그 줄을 '────' 로 (읽는 동안에는 가로줄로 보임)
const DIVIDER = "─".repeat(20);
const isDashLine = (l) => /^\s*-{3,}\s*$/.test(l);
function continueBullet(e) {
  if (e.key !== "Enter" || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey || composing(e)) return;
  const ta = e.target;
  if (ta.selectionStart !== ta.selectionEnd) return;
  const start = lineStart(ta);
  const end = ta.value.indexOf("\n", start) < 0 ? ta.value.length : ta.value.indexOf("\n", start);
  const line = ta.value.slice(start, end);
  if (isDashLine(line) && ta.selectionStart === end) { e.preventDefault(); replaceText(ta, start, end, DIVIDER + "\n"); return; }
  if (!line.startsWith(BULLET)) return;
  e.preventDefault();
  if (!line.slice(BULLET.length).trim()) replaceText(ta, start, end, "");
  else replaceText(ta, ta.selectionStart, ta.selectionStart, "\n" + BULLET);
}
// 한글은 마지막 글자를 '조합 중'인 상태가 있음. 그때 누른 Enter·Esc 는 글자를 확정하는 키라서 가로채면 마지막 글자가 사라짐
const composing = (e) => e.isComposing || e.keyCode === 229;
$("#noteTitle").addEventListener("keydown", (e) => { if (e.key === "Enter" && !composing(e)) { e.preventDefault(); setBodyMode(true); $("#noteBody").focus(); } });
["#noteTitle", "#noteBody"].forEach((id) => {
  $(id).addEventListener("compositionstart", () => { S.composing = true; });
  $(id).addEventListener("compositionend", () => { S.composing = false; onEdit(); }); // 확정된 글자도 저장되게
});
// 데스크톱: ↑/↓ 로 목록의 위·아래 노트 열기. 글을 쓰는 중(제목·본문)에는 커서 이동이 우선이고, Esc 로 쓰기에서 빠져나오면 ↑/↓ 가 노트 이동
["#noteTitle", "#noteBody"].forEach((id) => $(id).addEventListener("keydown", (e) => { if (e.key === "Escape" && !e.defaultPrevented && !composing(e)) { flushSave(); e.target.blur(); } }));
document.addEventListener("keydown", (e) => {
  if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
  if (SOLO || !window.matchMedia("(min-width: 761px)").matches) return;
  if (e.target.closest("textarea, select, [contenteditable], input:not(#search), .menu, [role=separator]")) return;
  if (!S.tab || special() || S.select || S.panel || document.querySelector(".menu:not([hidden])") || !$("#lightbox").hidden) return;
  const list = visibleNotes().filter((n) => !(S.draft && S.draft.id === n.id && !(S.open && S.open.id === n.id)));
  if (!list.length) return;
  e.preventDefault();
  const cur = S.open && S.open.scope === S.tab ? list.findIndex((n) => n.id === S.open.id) : -1;
  const next = cur < 0 ? 0 : Math.max(0, Math.min(list.length - 1, cur + (e.key === "ArrowDown" ? 1 : -1)));
  if (next === cur) return;
  openNote(S.tab, list[next].id);
  const on = $("#list .item.on");
  if (on) on.scrollIntoView({ block: "nearest" });
});
// 데스크톱: ←/→ 로 왼쪽·오른쪽 노트북으로 (끝에서는 멈춤). 같은 조건: 글 쓰는 중·메뉴가 열려 있으면 안 함
document.addEventListener("keydown", (e) => {
  if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
  if (SOLO || !window.matchMedia("(min-width: 761px)").matches) return;
  if (e.target.closest("textarea, select, [contenteditable], input, .menu, [role=separator]")) return;
  if (!S.tab || S.select || document.querySelector(".menu:not([hidden])") || !$("#lightbox").hidden) return;
  const tabs = orderedTabs();
  const i = tabs.findIndex((t) => t.id === S.tab);
  const j = i + (e.key === "ArrowRight" ? 1 : -1);
  if (i < 0 || j < 0 || j >= tabs.length) return;
  e.preventDefault();
  switchTab(tabs[j].id);
});
$("#backBtn").addEventListener("click", () => {
  flushSave();
  // 아무것도 안 쓴 새 노트에서 뒤로 가면 그 노트는 없던 것으로
  if (S.draft && S.open && S.draft.id === S.open.id) { S.open = null; S.dirty = false; renderView(); renderRail(); }
  $("#app").dataset.view = "list";
});
$("#moreBtn").addEventListener("click", (e) => { e.stopPropagation(); toggleNoteMenu(); });
document.addEventListener("click", (e) => { if (!$("#noteMenu").hidden && !e.target.closest("#noteMenu")) toggleNoteMenu(false); });
$("#noteMenu").addEventListener("keydown", (e) => { if (e.key === "Escape") { toggleNoteMenu(false); $("#moreBtn").focus(); } });
window.addEventListener("resize", placeNoteMenu);
$("#loginBtn").addEventListener("click", login);
LOCAL_USERS.forEach((u) => $("#gateLocalUsers").append(el("button", { class: "gbtn", onclick: () => signInLocal(u.uid), text: u.displayName + "로 들어가기" })));
$("#devBadge").hidden = MODE !== "local";
document.addEventListener("keydown", (e) => {
  if (!(e.metaKey || e.ctrlKey)) return;
  const k = e.key.toLowerCase();
  if (k === "s") { e.preventDefault(); flushSave(); }
  if (k === "k" && !$("#shell").hidden) { e.preventDefault(); openSearch(); }
});
document.addEventListener("visibilitychange", () => { if (document.hidden) flushSave(); });
window.addEventListener("beforeunload", (e) => { if (S.dirty || S.writes) { flushSave(); e.preventDefault(); } });

/* ---------- 목록 · 노트 폭 조절 (데스크톱) ---------- */
// 경계선을 끌면 #app 의 CSS 변수(--rail-w / --col-w)를 바꾸고, 놓으면 이 브라우저에 기억
function initResizer({ handle, cssVar, def, min, max, key }) {
  const h = $(handle), app = $("#app");
  const set = (w, save) => {
    const v = Math.round(Math.min(Math.max(min, max()), Math.max(min, w)));
    app.style.setProperty(cssVar, v + "px");
    syncHeaderEdge();
    h.setAttribute("aria-valuenow", v);
    if (save) try { localStorage.setItem(key, v); } catch {}
    return v;
  };
  let saved = null;
  try { saved = Number(localStorage.getItem(key)) || null; } catch {}
  let width = set(saved || def, false);
  h.setAttribute("aria-valuemin", min);
  h.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    h.setPointerCapture(e.pointerId);
    const x0 = e.clientX, w0 = width;
    app.classList.add("resizing");
    h.classList.add("dragging");
    const move = (ev) => { width = set(w0 + ev.clientX - x0, false); };
    const up = () => {
      app.classList.remove("resizing");
      h.classList.remove("dragging");
      h.removeEventListener("pointermove", move);
      h.removeEventListener("pointerup", up);
      h.removeEventListener("pointercancel", up);
      set(width, true);
    };
    h.addEventListener("pointermove", move);
    h.addEventListener("pointerup", up);
    h.addEventListener("pointercancel", up);
  });
  h.addEventListener("dblclick", () => { width = set(def, true); });
  h.addEventListener("keydown", (e) => {
    const step = e.shiftKey ? 40 : 10;
    if (e.key === "ArrowLeft") width = set(width - step, true);
    else if (e.key === "ArrowRight") width = set(width + step, true);
    else return;
    e.preventDefault();
  });
  window.addEventListener("resize", () => { if (width > max()) width = set(width, false); });
}
// 데스크톱: 윗줄 오른쪽 버튼들(+ · ⚙ · 종 · 계정)과 그 창들을 노트 칸 오른쪽 경계선에 맞춤 (선을 끌면 같이 움직임)
// 아이콘은 선에서 12px 안쪽, 창(계정·알림·새 노트북)은 선에 오른쪽 끝을 맞춤
const HEAD_GAP = 12;
function syncHeaderEdge() {
  const top = $(".top"), line = $("#colResize"), mark = $("#headLine"), rule = $("#headRule"), main = $("main");
  const r = line && line.getBoundingClientRect();
  if (!r || !r.width || window.matchMedia("(max-width: 760px)").matches) {
    top.style.paddingRight = ""; mark.hidden = true; rule.hidden = true; top.classList.remove("edged"); main.style.removeProperty("--main-edge"); S.headLine = null; return;
  }
  const x = Math.round(r.left + r.width / 2);
  S.headLine = x;
  top.style.paddingRight = Math.max(20, window.innerWidth - x + HEAD_GAP) + "px";
  const left = top.getBoundingClientRect().left;
  mark.hidden = false; mark.style.left = x - left + "px";
  rule.hidden = false; rule.style.width = x - left + "px"; top.classList.add("edged");
  main.style.setProperty("--main-edge", Math.max(0, x - main.getBoundingClientRect().left) + "px");
  updateTabHints();
}
window.addEventListener("resize", syncHeaderEdge);
initResizer({ handle: "#railResize", cssVar: "--rail-w", def: 300, min: 220, key: "alko.railWidth",
  max: () => Math.min(640, Math.round(window.innerWidth * 0.6)) });
// 노트 폭은 오른쪽 화면 안에서만: 왼쪽 여백 32px, 오른쪽 끝 20px 남김
initResizer({ handle: "#colResize", cssVar: "--col-w", def: 720, min: 360, key: "alko.colWidth",
  max: () => ($("main").clientWidth || Infinity) - 52 }); // 로그인 전처럼 안 보일 땐 제한 없음
// 경계선이 활성화(마우스 올림 · 끄는 중 · 키보드 선택)되면 윗줄 선도 같은 색으로
{
  const h = $("#colResize");
  const update = () => setTimeout(() => {
    const on = h.matches(":hover") || h.classList.contains("dragging") || document.activeElement === h;
    if (on) document.body.style.setProperty("--edge-color", getComputedStyle(h).getPropertyValue("--scope").trim() || "var(--accent)");
    document.body.classList.toggle("edge-hot", on);
  }, 0);
  ["pointerenter", "pointerleave", "pointerdown", "pointerup", "pointercancel", "focus", "blur"].forEach((t) => h.addEventListener(t, update));
}

onUser((u) => {
  teardown();
  if (!u) return showGate(MODE === "local" ? "local" : MODE === "claude" ? "claude" : "login");
  start(u);
});
