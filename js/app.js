// Daily Planner — 화면과 동작
import { store, LocalBackend, COLORS, isEmptyDay, weekDaysOf, TRASH_DAYS, HIST_MAX } from './store.js';
import { firebaseConfig } from './firebase-config.js';
import { gcal, scriptCode, newKey, gcalErrorText, safeColor, STALE_MS } from './gcal.js';
import {
  pad, keyOf, parseKey, todayKey, addDays, addMonths, dayDiff, wdIdx, WD, WD_FULL, startOfWeek,
  toMin, fromMin, clamp, uid, esc, escRe, hhmm, richText, md, relLabel,
} from './util.js';

const H0 = 0;   // 시간표: 하루 전체 (00시~24시)
const H1 = 24;
const TOTAL = (H1 - H0) * 60;
const SETUP_URL = 'https://github.com/jshhh0130-stack/my-planner/blob/main/SETUP.md';

const svg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const I = {
  left: svg('<path d="M15 6l-6 6 6 6"/>'),
  right: svg('<path d="M9 6l6 6-6 6"/>'),
  check: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  x: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  cam: svg('<path d="M4 8.5h3.2L9 6h6l1.8 2.5H20V19H4z"/><circle cx="12" cy="13.2" r="3.4"/>'),
  img: svg('<rect x="4" y="5" width="16" height="14" rx="2.5"/><circle cx="9.2" cy="10" r="1.6"/><path d="M5 17.5l4.6-4.6 3.6 3.6 2.2-2.2 3.6 3.6"/>'),
  today: svg('<rect x="5" y="3.5" width="14" height="17" rx="2.5"/><path d="M8.5 8.5h7M8.5 12h7M8.5 15.5h4"/>'),
  cal: svg('<rect x="4" y="5" width="16" height="15" rx="2.5"/><path d="M4 9.8h16M8.5 3.2v3.6M15.5 3.2v3.6"/>'),
  book: svg('<path d="M6 4.5h9.5A2.5 2.5 0 0118 7v13H8.5A2.5 2.5 0 016 17.5z"/><path d="M6 17.5A2.5 2.5 0 018.5 15H18"/>'),
  gear: svg('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/>'),
  memo: svg('<path d="M5.5 4h13v11.5L14 20H5.5z"/><path d="M14 20v-4.5h4.5M8.5 8.5h7M8.5 12h4"/>'),
  search: svg('<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>'),
  trash: svg('<path d="M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13"/>'),
  clock: svg('<circle cx="12" cy="12" r="8"/><path d="M12 8v4.5l3 2"/>'),
  down: svg('<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>'),
  repeat: svg('<path d="M4.5 11V9.5a4 4 0 014-4H18M15 2.5l3 3-3 3M19.5 13v1.5a4 4 0 01-4 4H6M9 21.5l-3-3 3-3"/>'),
  pen: svg('<path d="M4 20l1.2-4.6L15.6 5a2.1 2.1 0 013 3L8.2 18.4z"/><path d="M13.8 6.8l3 3"/>'),
  expand: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  shrink: svg('<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>'),
};

const isPhone = () => matchMedia('(max-width: 760px)').matches;
const $view = document.getElementById('view');

const S = {
  view: 'today',
  date: todayKey(),
  pane: 'tasks',
  showAllPri: false,
  editingNote: null,
  drafts: {},
  photoTarget: null,
  lastColor: localStorage.getItem('lastColor') || 'blue',
  cal: {
    mode: localStorage.getItem('calMode') || (isPhone() ? 'month' : 'week'),
    anchor: todayKey(),
    sel: todayKey(),
    scrolled: false,
  },
  rec: { q: '', filter: 'all', limit: 20 },
  memoDays: 14,
  pen: localStorage.getItem('penMode') === '1', // 시간표 펜(S펜) 필기 모드
  memoSearch: false, // 메모 찾기 창
  memoQ: '',
  memoHit: 0,
  full: false, // 시간표 전체 보기
  fullHour: +localStorage.getItem('fullHour') || 80, // 전체 보기에서 한 시간 칸 높이(확대)
};

let pendingRender = false;
let pointerDown = false;
let dragging = false;
let deferredInstall = null;
let modal = null;
let skipPop = false;
let lastToday = todayKey();
let composeEnter = null;
let composeTimer = null;
let composeDoneAt = 0;
let runningVersion = null;
let lastStatusSig = '';

/* ---------------- 작은 도우미 ---------------- */
const pctOf = (m) => `${((m - H0 * 60) / TOTAL) * 100}%`;
const pctLen = (m) => `${(m / TOTAL) * 100}%`;
const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const hasContent = (d) => !!d && (!!d.goal || d.priorities.some((p) => p.text) || d.tasks.length > 0 || d.notes.length > 0);
const dayHasAny = (k) => hasContent(store.days.get(k)) || eventsOn(k).length > 0;

// 플래너 일정 + 구글(삼성) 캘린더에서 불러온 일정
const evSort = (a, b) => (b.allDay - a.allDay) || a.start.localeCompare(b.start) || a.title.localeCompare(b.title);
function eventsOn(k) {
  const mine = store.eventsOn(k);
  const ext = gcal.eventsOn(k);
  return ext.length ? [...mine, ...ext].sort(evSort) : mine;
}
// 불러온 일정은 그 캘린더의 색으로
// 하루 종일은 진한 색 막대, 시간이 정해진 일정은 연한 색 바탕 (파랑: 저장 버튼과 같은 색)
const extVars = (e) => (e.ext ? `--c:${e.extColor};--c-bg:${e.extColor === '#d24a4a' ? '#fbe9e9' : '#e8eef9'};--c-ink:${e.extColor === '#d24a4a' ? '#7d2020' : '#24406f'};${e.extColor === '#d24a4a' ? '' : '--c-ad:#2b8fe0;--c-ad-ink:#fff;'}` : '');
const extAttr = (e) => (e.ext ? ` style="${extVars(e)}"` : '');
const extCls = (e) => (e.ext ? ' ext' : '');
// 목록에 쓰는 시간 글자 (여러 날 일정은 이어짐 표시)
const evTimeText = (e) => (e.allDay ? '하루 종일'
  : e._multi === 'first' ? `${e.start} →`
    : e._multi === 'last' ? `→ ${e.end}`
      : `${e.start}–${e.end}`);
const wdClass = (i) => (i === 5 ? 'sat' : i === 6 ? 'sun' : '');
// 화면의 요일 순서: 일 월 화 수 목 금 토 (저장은 월=0 … 일=6 그대로)
const ORD = [6, 0, 1, 2, 3, 4, 5];
const colWd = (i) => WD[ORD[i]];
const colCls = (i) => wdClass(ORD[i]);

function getDraft(k) {
  if (S.drafts[k] != null) return S.drafts[k];
  try { return localStorage.getItem(`draft:${k}`) || ''; } catch { return ''; }
}
function setDraft(k, v) {
  S.drafts[k] = v;
  try { v ? localStorage.setItem(`draft:${k}`, v) : localStorage.removeItem(`draft:${k}`); } catch { /* 무시 */ }
}

// undo: 넘겨주면 알림에 "되돌리기" 버튼이 붙고, 조금 더 오래 보임
function toast(msg, undo) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.toggle('has-act', !!undo);
  if (undo) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'toast-act';
    b.textContent = '되돌리기';
    b.onclick = () => { t.classList.remove('show'); undo(); };
    t.appendChild(b);
  }
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), undo ? 6000 : 2300);
}

function focusEl(el) {
  if (!el) return;
  el.focus();
  if (typeof el.value === 'string' && el.setSelectionRange) {
    const n = el.value.length;
    try { el.setSelectionRange(n, n); } catch { /* date 등 */ }
  }
}

function autoGrow(el) {
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight}px`;
}

/* ---------------- 그리기 ---------------- */
function canRender() {
  const a = document.activeElement;
  const editing = a && a !== document.body && $view.contains(a) && a.matches('input, textarea, select');
  return !editing && !pointerDown && !dragging;
}
function requestRender() {
  if (canRender()) render();
  else pendingRender = true;
}

function render(opts = {}) {
  pendingRender = false;
  const winY = window.scrollY;
  const inner = {};
  $view.querySelectorAll('[data-keep-scroll]').forEach((el) => { inner[el.dataset.keepScroll] = el.scrollTop; });

  $view.innerHTML = S.view === 'calendar' ? calendarHTML() : S.view === 'records' ? recordsHTML() : todayHTML();
  document.body.dataset.view = S.view;
  document.querySelectorAll('[data-act="go"]').forEach((b) => b.classList.toggle('on', b.dataset.view === S.view));

  if (opts.resetScroll) window.scrollTo(0, 0);
  else {
    window.scrollTo(0, winY);
    $view.querySelectorAll('[data-keep-scroll]').forEach((el) => {
      if (inner[el.dataset.keepScroll] != null) el.scrollTop = inner[el.dataset.keepScroll];
    });
  }
  if (S.view === 'calendar' && S.cal.mode === 'week' && !S.cal.scrolled) {
    const w = $view.querySelector('.wk-scroll');
    if (w && w.scrollHeight > w.clientHeight + 4) {
      w.scrollTop = hourPx() * (7 - H0); // 07:00부터 보이게
      S.cal.scrolled = true;
    }
  }
  $view.querySelectorAll('textarea').forEach((t) => { if (t.value) autoGrow(t); });
  hydratePhotos($view);
  if (gcal.on) gcal.ensure(S.view === 'calendar' ? S.cal.anchor : S.date);
  if (opts.focus) focusEl($view.querySelector(opts.focus));
  modal?.refresh?.(); // 열려 있는 날짜 창(핸드폰)도 최신으로
  attachInk();
  if (S.view === 'today' && S.memoSearch) memoHits(false);
  renderStatus();
}

function hourPx() {
  const c = $view.querySelector('.tg-col');
  return c ? c.getBoundingClientRect().height / (H1 - H0) : 48;
}

function hydratePhotos(root) {
  root.querySelectorAll('img[data-photo]:not([src])').forEach((img) => {
    store.getPhoto(img.dataset.photo).then((url) => {
      if (url) img.src = url;
      else img.closest('.ph')?.classList.add('missing');
    });
  });
}

function renderStatus() {
  const s = store.status;
  const pill = document.getElementById('syncPill');
  if (!pill) return;
  let cls = 'local';
  let txt = '이 기기에 저장됨';
  if (s.mode === 'cloud') {
    if (!s.online) { cls = 'warn'; txt = '오프라인 · 연결되면 저장'; }
    else if (s.error) { cls = 'err'; txt = '동기화 확인 필요'; }
    else if (s.pending) { cls = 'busy'; txt = '저장 중…'; }
    else { cls = 'ok'; txt = '모든 기기 동기화됨'; }
  } else if (s.hasConfig) {
    cls = 'warn';
    txt = s.user ? '연결 중…' : '로그인하고 연동하기';
  }
  pill.className = `sync-pill ${cls}`;
  pill.querySelector('span').textContent = txt;
}

/* ---------------- 오늘 (첫 화면) ---------------- */
function todayHTML() {
  const k = S.date;
  const d = store.day(k);
  const today = todayKey();
  const isToday = k === today;
  const dt = parseKey(k);
  const ws = startOfWeek(k);
  const strip = Array.from({ length: 7 }, (_, i) => {
    const x = addDays(ws, i);
    return `<button class="ws-day ${x === k ? 'on' : ''} ${x === today ? 'today' : ''} ${colCls(i)}" data-act="goto-day" data-date="${x}">
      <span class="ws-wd">${colWd(i)}</span><span class="ws-dn">${parseKey(x).getDate()}</span><i class="ws-dot ${dayHasAny(x) ? '' : 'off'}"></i></button>`;
  }).join('');

  const pr = d.priorities;
  const prFilled = pr.filter((p) => p.text);
  const evs = eventsOn(k);
  const items = [...prFilled, ...d.tasks.filter((t) => t.text)];
  const showAll = S.showAllPri || pr.slice(5).some((p) => p.text);

  return `
  <section class="day-head">
    <div class="dh-left">
      <div class="dh-title">
        <span class="dh-md">${dt.getMonth() + 1}월 ${dt.getDate()}일</span>
        <span class="dh-wd">${WD_FULL[wdIdx(k)]}</span>
        ${isToday ? '<span class="badge">오늘</span>' : ''}
      </div>
      <div class="dh-sub">${dt.getFullYear()}년${isToday ? '' : ` · ${relLabel(k)}`}</div>
    </div>
    <div class="week-strip">${strip}</div>
    <div class="dh-nav">
      <button class="icon-btn" data-act="day-move" data-n="-1" aria-label="어제">${I.left}</button>
      ${isToday ? '' : '<button class="btn sm" data-act="day-today">오늘로</button>'}
      <button class="icon-btn" data-act="day-move" data-n="1" aria-label="내일">${I.right}</button>
    </div>
  </section>
  ${bannersHTML(k, d)}
  <div class="seg day-seg">
    <button class="${S.pane === 'tasks' ? 'on' : ''}" data-act="pane" data-pane="tasks">할 일<em data-count="tasks">${items.filter((x) => x.done).length}/${items.length}</em></button>
    <button class="${S.pane === 'memo' ? 'on' : ''}" data-act="pane" data-pane="memo">메모<em data-count="memo">${d.notes.length}</em></button>
    <button class="${S.pane === 'schedule' ? 'on' : ''}" data-act="pane" data-pane="schedule">시간표<em data-count="sched">${evs.length}</em></button>
  </div>
  <div class="day-grid" data-pane="${S.pane}">
    <section class="col col-tasks">
      <h3 class="label">오늘의 목표</h3>
      <input class="goal-input" data-bind="goal" value="${esc(d.goal)}" placeholder="오늘을 한 줄로 정해 보세요" autocomplete="off" enterkeyhint="next">
      <h3 class="label">우선순위<small data-count="pri">${priSummary(d)}</small><span class="pri-legend"><i>했음</i><i>못함</i></span></h3>
      <ol class="pri-list ${showAll ? 'all' : ''}">
        ${pr.map((p, i) => `<li class="pri ${p.done ? 'done' : ''} ${p.missed ? 'miss' : ''} ${i >= 5 ? 'extra' : ''}">
          <span class="pri-no">${pad(i + 1)}</span>
          <input class="pri-input" data-bind="pri" data-i="${i}" value="${esc(p.text)}" placeholder="${i === 0 ? '오늘 가장 중요한 일' : ''}" autocomplete="off" enterkeyhint="next">
          ${marksHTML(k, i, p)}
        </li>`).join('')}
      </ol>
      ${showAll ? '' : `<button class="more-pri" data-act="pri-more">${I.plus} 6~10번 칸 펼치기</button>`}
      <h3 class="label">그 밖의 할 일</h3>
      <ul class="task-list">
        ${d.tasks.map(taskRowHTML).join('')}
        <li class="task new"><form data-form="task-new" data-date="${k}"><input class="task-input" name="t" placeholder="+ 할 일 추가 (Enter)" autocomplete="off" enterkeyhint="done"></form><span class="chk-cell"></span></li>
        ${'<li class="task filler" aria-hidden="true"><span></span><span class="chk-cell"></span></li>'.repeat(Math.max(0, 5 - d.tasks.length))}
      </ul>
    </section>
    <section class="col col-memo">
      <h3 class="label">메모<small>글 · 사진 · 지난 메모까지 이어서</small><button class="mini ${S.memoSearch ? 'on' : ''}" data-act="memo-search" title="메모에서 찾기">${I.search}찾기</button><button class="mini" data-act="trash-open" title="지운 메모 되살리기">${I.trash}휴지통</button></h3>
      ${S.memoSearch ? `<div class="msearch">${I.search}<input data-msearch value="${esc(S.memoQ)}" placeholder="지금까지 쓴 메모에서 찾기" autocomplete="off" enterkeyhint="search"><span class="mcount"></span><button class="icon-btn sm" data-act="mhit" data-n="-1" aria-label="위로">▲</button><button class="icon-btn sm" data-act="mhit" data-n="1" aria-label="아래로">▼</button><button class="icon-btn sm" data-act="memo-search" aria-label="닫기">${I.x}</button></div>` : ''}
      ${memoHTML(k, { feed: true })}
    </section>
    <section class="col col-schedule ${S.pen ? 'pen-on' : ''}" ${S.full ? `data-keep-scroll="full" style="--full-hour:${S.fullHour}px"` : ''}>
      <h3 class="label">${S.full
        ? `<button class="icon-btn sm" data-act="day-move" data-n="-1" aria-label="어제">${I.left}</button><span class="full-date">${md(k)} (${WD[wdIdx(k)]})</span><button class="icon-btn sm" data-act="day-move" data-n="1" aria-label="내일">${I.right}</button>`
        : '시간표'}<button class="mini pen-btn ${S.pen ? 'on' : ''}" data-act="pen-toggle" title="펜으로 시간표에 자유롭게 쓰기">${I.pen}펜</button>${S.full
        ? `<button class="mini" data-act="zoom" data-n="-1" aria-label="작게">－</button><button class="mini" data-act="zoom" data-n="1" aria-label="크게">＋</button>`
        : ''}<button class="mini" data-act="new-event" data-date="${k}">${I.plus}일정</button><button class="mini full-btn" data-act="full-toggle">${S.full ? `${I.shrink}닫기` : `${I.expand}전체 보기`}</button></h3>
      ${S.pen ? penBarHTML() : ''}
      ${allDayHTML(k)}
      ${timeGridHTML([k], { ink: true })}
      <p class="hint">${S.pen ? '펜으로 자유롭게 쓰세요 · 펜 옆 버튼을 누른 채 문지르면 지우개 · 손가락으로는 화면을 내려요 · 다 쓰면 완료' : `빈 칸을 누르면 바로 적혀요 · ${isPhone() ? '일정을 꾹 누르면 옮길 수 있어요' : '일정은 끌어서 옮기고, 아래 끝을 당겨 길이 조절'} · 펜 버튼으로 손글씨`}</p>
    </section>
  </div>`;
}

// 우선순위 오른쪽: ✓ 했음 / ✗ 못함
function marksHTML(k, i, p) {
  const off = p.text ? '' : 'disabled';
  return `<span class="marks">
    <button class="mk ok ${p.done ? 'on' : ''}" data-act="pri-mark" data-v="done" data-i="${i}" data-date="${k}" ${off} aria-label="했어요" title="했어요">${I.check}</button>
    <button class="mk no ${p.missed ? 'on' : ''}" data-act="pri-mark" data-v="miss" data-i="${i}" data-date="${k}" ${off} aria-label="못 했어요" title="못 했어요">${I.x}</button>
  </span>`;
}

function priSummary(d) {
  const pr = d.priorities.filter((p) => p.text);
  if (!pr.length) return '0/0';
  const done = pr.filter((p) => p.done).length;
  const miss = pr.filter((p) => p.missed).length;
  return `${done}/${pr.length} 완료${miss ? ` · ${miss} 못함` : ''}`;
}

const taskRowHTML = (t) => `<li class="task ${t.done ? 'done' : ''}">
  <input class="task-input" data-bind="task" data-id="${t.id}" value="${esc(t.text)}" autocomplete="off" enterkeyhint="next">
  <button class="x" data-act="task-del" data-id="${t.id}" aria-label="지우기">${I.x}</button>
  <span class="chk-cell"><button class="chk sq ${t.done ? 'on' : ''}" data-act="task-toggle" data-id="${t.id}" aria-label="완료">${I.check}</button></span>
</li>`;

// 연동 오류를 알아보기 쉬운 말로
function friendlyError(e) {
  const s = String(e || '');
  if (/unauthorized-domain/.test(s)) return 'Firebase → Authentication → 설정 → 승인된 도메인에 jshhh0130-stack.github.io 를 추가해 주세요.';
  if (/operation-not-allowed/.test(s)) return 'Firebase → Authentication → 로그인 방법에서 Google을 사용 설정해 주세요.';
  if (/popup-closed-by-user|cancelled-popup-request/.test(s)) return '로그인 창이 닫혔어요. 다시 눌러 주세요.';
  if (/popup-blocked/.test(s)) return '팝업이 막혔어요. 주소창의 팝업 차단을 풀고 다시 눌러 주세요.';
  if (/network-request-failed|unavailable/.test(s)) return '인터넷 연결을 확인해 주세요.';
  if (/permission-denied|insufficient permissions/i.test(s)) return 'Firestore 규칙에 넣은 이메일이 로그인한 구글 계정과 같은지 확인해 주세요. (SETUP.md 3번)';
  if (/failed-precondition|not-found|does not exist/i.test(s)) return 'Firestore 데이터베이스를 만들어 주세요. (SETUP.md 3번)';
  return s;
}

// 갤럭시의 삼성 인터넷·카톡 안 브라우저에서는 웹앱 설치가 막히는 일이 많아서 크롬으로 안내
function browserHintHTML() {
  const ua = navigator.userAgent;
  if (!/Android/i.test(ua) || sessionStorage.getItem('browserHintOff')) return '';
  if (matchMedia('(display-mode: standalone)').matches) return '';
  const where = /KAKAOTALK/i.test(ua) ? '카카오톡 안' : /SamsungBrowser/i.test(ua) ? '삼성 인터넷' : '';
  if (!where) return '';
  const play = encodeURIComponent('https://play.google.com/store/apps/details?id=com.android.chrome');
  const chrome = `intent://${location.host}${location.pathname}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${play};end`;
  return `<div class="banner warn">${I.down}<span class="grow"><b>${where}</b>에서는 앱 설치가 잘 안 돼요. <b>크롬</b>에서 설치해 주세요</span>
    <a class="btn sm primary" href="${chrome}">크롬에서 열기</a>
    <button class="icon-btn sm" data-act="browser-hint-off" aria-label="닫기">${I.x}</button></div>`;
}

function bannersHTML(k, d) {
  const hint = browserHintHTML();
  let h = hint;
  const st = store.status;
  if (st.hasConfig && !st.user && !sessionStorage.getItem('loginLater')) {
    h += `<div class="banner login">${I.repeat}<span class="grow"><b>구글 로그인</b>하면 핸드폰·패드·노트북이 연결돼요</span>
      <button class="btn sm primary" data-act="sign-in">Google 로그인</button>
      <button class="icon-btn sm" data-act="login-later" aria-label="나중에">${I.x}</button></div>`;
  } else if (st.mode === 'cloud' && st.error) {
    h += `<div class="banner warn">${I.x}<span class="grow">${esc(friendlyError(st.error))}</span></div>`;
  }
  if (!hint && deferredInstall && !localStorage.getItem('installDismissed')) {
    h += `<div class="banner">${I.down}<span class="grow">홈 화면에 <b>앱으로 설치</b></span>
      <button class="btn sm primary" data-act="install">설치</button>
      <button class="icon-btn sm" data-act="install-dismiss" aria-label="닫기">${I.x}</button></div>`;
  }
  const items = k === todayKey() && !d.carried && !d.carryDismissed ? carryItems(k) : [];
  if (items.length) {
    h += `<div class="banner">${I.repeat}<span class="grow">어제 못 끝낸 일 <b>${items.length}개</b></span>
      <button class="btn sm primary" data-act="carry">오늘로 가져오기</button>
      <button class="icon-btn sm" data-act="carry-dismiss" aria-label="닫기">${I.x}</button></div>`;
  }
  return h;
}

function carryItems(k) {
  const y = store.days.get(addDays(k, -1));
  if (!y) return [];
  const t = store.day(k);
  const have = new Set([...t.priorities.map((p) => p.text), ...t.tasks.map((x) => x.text)].filter(Boolean));
  return [
    ...y.priorities.filter((p) => p.text && !p.done).map((p) => p.text),
    ...y.tasks.filter((x) => x.text && !x.done).map((x) => x.text),
  ].filter((x) => !have.has(x));
}

function allDayHTML(k) {
  const ad = eventsOn(k).filter((e) => e.allDay);
  if (!ad.length) return '';
  return `<div class="allday">${ad.map((e) => `<button class="chip-ev c-${e.color}${extCls(e)}"${extAttr(e)} data-act="edit-event" data-id="${esc(e.id)}" data-date="${k}">${esc(e.title) || '(제목 없음)'}</button>`).join('')}</div>`;
}

/* 시간표 격자 (오늘 화면 1칸 / 주간 7칸 공용) */
function layoutDay(evs) {
  const items = evs
    .map((ev) => {
      const s = toMin(ev.start);
      return { ev, s, e: Math.max(toMin(ev.end), s + 15) };
    })
    .sort((a, b) => a.s - b.s || b.e - a.e);
  const out = [];
  let cluster = [];
  let end = -1;
  const flush = () => {
    const cols = [];
    for (const it of cluster) {
      let c = cols.findIndex((x) => x <= it.s);
      if (c < 0) { c = cols.length; cols.push(0); }
      cols[c] = it.e;
      it.col = c;
    }
    for (const it of cluster) { it.ncol = cols.length; out.push(it); }
    cluster = [];
  };
  for (const it of items) {
    if (cluster.length && it.s >= end) { flush(); end = -1; }
    cluster.push(it);
    end = Math.max(end, it.e);
  }
  if (cluster.length) flush();
  return out;
}

function timeGridHTML(dates, opts = {}) {
  const today = todayKey();
  const labels = Array.from({ length: H1 - H0 }, (_, i) => `<div class="tg-h"><span>${pad(H0 + i)}</span></div>`).join('');
  const cols = dates.map((k) => {
    const blocks = layoutDay(eventsOn(k).filter((e) => !e.allDay)).map((it) => evBlockHTML(it, k)).join('');
    let now = '';
    if (k === today) {
      const m = nowMin();
      now = `<div class="now-line" style="top:${pctOf(clamp(m, H0 * 60, H1 * 60))}" ${m < H0 * 60 ? 'hidden' : ''}></div>`;
    }
    const ink = opts.ink && dates.length === 1 ? `<canvas class="ink" data-ink="${k}"></canvas>` : '';
    return `<div class="tg-col ${k === today ? 'is-today' : ''}" data-date="${k}">${blocks}${now}${ink}</div>`;
  }).join('');
  return `<div class="tg" style="--cols:${dates.length};--hours:${H1 - H0}"><div class="tg-labels">${labels}</div>${cols}</div>`;
}

function evBlockHTML(it, k) {
  const e = it.ev;
  const s = clamp(it.s, H0 * 60, H1 * 60 - 15);
  const en = clamp(it.e, s + 15, H1 * 60);
  const short = en - s < 45;
  const l = (it.col / it.ncol) * 100;
  const w = 100 / it.ncol;
  const multi = e._multi && !e.ext;
  const t = e._multi === 'first' ? `${e.start} →` : e._multi === 'last' ? `→ ${e.end}` : `${e.start}${short ? '' : `–${e.end}`}`;
  return `<div class="ev c-${e.color}${extCls(e)} ${short ? 'short' : ''}" data-id="${esc(e.id)}" data-date="${k}"${multi ? ' data-multi="1"' : ''}
    style="${extVars(e)}top:${pctOf(s)};height:${pctLen(en - s)};left:calc(${l}% + 2px);width:calc(${w}% - 4px)">
    <div class="ev-t">${t}${e.repeat !== 'none' ? ' ↻' : ''}</div>
    <div class="ev-title">${esc(e.title) || '(제목 없음)'}</div>${e.ext || multi ? '' : '<i class="ev-resize"></i>'}</div>`;
}

/* 메모 (그때그때 적는 곳) — feed: 오늘 메모 아래로 지난 메모까지 이어서 보여 줌 */
function memoHTML(k, { feed = false } = {}) {
  const d = store.day(k);
  const notes = [...d.notes].sort((a, b) => b.at - a.at);
  const list = `<ul class="notes">${notes.map((n) => noteHTML(k, n)).join('') || '<li class="empty">아직 메모가 없어요</li>'}</ul>`;
  return `<div class="memo-box">
    <textarea class="memo-input" data-memo="${k}" rows="2" placeholder="생각난 걸 바로 적어 두세요">${esc(getDraft(k))}</textarea>
    <div class="memo-tools">
      <button class="tool phone-only" data-act="photo" data-src="cam" data-date="${k}">${I.cam}<span>찍기</span></button>
      <button class="tool" data-act="photo" data-src="pick" data-date="${k}">${I.img}<span>사진</span></button>
      <span class="grow"></span>
      <span class="hint pc-only">Ctrl+Enter 저장</span>
      <button class="btn sm primary" data-act="memo-save" data-date="${k}">저장</button>
    </div>
  </div>
  ${feed ? `<div class="memo-feed" data-keep-scroll="memo-${k}">${list}${pastNotesHTML(k)}</div>` : list}`;
}

/* 메모 찾기: 찾은 곳을 노랗게, ▲▼(또는 Enter)로 위아래 이동 — 카톡처럼 */
function memoFeedRefresh() {
  const feed = $view.querySelector('.col-memo .memo-feed');
  if (!feed) return;
  const k = S.date;
  const d = store.day(k);
  const notes = [...d.notes].sort((a, b) => b.at - a.at);
  feed.innerHTML = `<ul class="notes">${notes.map((n) => noteHTML(k, n)).join('') || '<li class="empty">아직 메모가 없어요</li>'}</ul>${pastNotesHTML(k)}`;
  hydratePhotos(feed);
}

function memoHits(go) {
  const feed = $view.querySelector('.col-memo .memo-feed');
  const count = $view.querySelector('.msearch .mcount');
  if (!feed || !count) return;
  const marks = [...feed.querySelectorAll('mark')];
  marks.forEach((m) => m.classList.remove('cur'));
  if (!S.memoQ.trim()) { count.textContent = ''; return; }
  if (!marks.length) { count.textContent = '없음'; return; }
  S.memoHit = (S.memoHit + marks.length) % marks.length;
  const m = marks[S.memoHit];
  m.classList.add('cur');
  count.textContent = `${S.memoHit + 1}/${marks.length}`;
  if (go) m.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

function memoSearchInput(v) {
  S.memoQ = v;
  S.memoHit = 0;
  memoFeedRefresh();
  memoHits(true);
}

function pastNotesHTML(k) {
  const days = [...store.days.values()]
    .filter((d) => d.date < k && d.notes.length)
    .sort((a, b) => b.date.localeCompare(a.date));
  if (!days.length) return '';
  const shown = S.memoQ ? days : days.slice(0, S.memoDays); // 찾는 중이면 전부
  return `<div class="past">
    <div class="past-head"><span>지난 메모</span></div>
    ${shown.map((d) => `<section class="past-day">
      <button class="past-date" data-act="open-day" data-date="${d.date}">${md(d.date)} (${WD[wdIdx(d.date)]})<span>${relLabel(d.date)}</span></button>
      <ul class="notes">${[...d.notes].sort((a, b) => b.at - a.at).map((n) => noteHTML(d.date, n)).join('')}</ul>
    </section>`).join('')}
    ${days.length > shown.length ? `<button class="btn wide" data-act="memo-more">지난 메모 더 보기 (${days.length - shown.length}일)</button>` : ''}
  </div>`;
}

function photosHTML(k, n) {
  if (!n.photos.length) return '';
  return `<div class="ph-grid">${n.photos.map((pid) => `<button class="ph" data-act="photo-open" data-id="${pid}" data-date="${k}" data-note="${n.id}"><img data-photo="${pid}" alt=""></button>`).join('')}</div>`;
}

// "수정됨" — 누르면 예전 내용 보기
const editedMark = (k, n) => (n.hist?.length ? `<button class="edited" data-act="note-hist" data-date="${k}" data-id="${n.id}" title="이전 내용 보기">수정됨 · 기록 ${n.hist.length}</button>` : '');

function noteHTML(k, n) {
  if (S.editingNote && S.editingNote.id === n.id) {
    return `<li class="note editing">
      <textarea class="note-edit" data-note-edit rows="3">${esc(n.text)}</textarea>
      <div class="row">
        <button class="btn sm danger-text" data-act="note-del" data-date="${k}" data-id="${n.id}">${I.trash}지우기</button>
        <button class="tool" data-act="photo" data-src="pick" data-date="${k}" data-note="${n.id}">${I.img}<span>사진 더하기</span></button>
        ${n.hist?.length ? `<button class="tool" data-act="note-hist" data-date="${k}" data-id="${n.id}">${I.clock}<span>기록 ${n.hist.length}</span></button>` : ''}
        <span class="grow"></span>
        <button class="btn sm" data-act="note-cancel">취소</button>
        <button class="btn sm primary" data-act="note-update" data-date="${k}" data-id="${n.id}">저장</button>
      </div>${photosHTML(k, n)}</li>`;
  }
  return `<li class="note">
    <div class="note-meta"><time>${hhmm(n.at)}</time>${editedMark(k, n)}<button class="mini ghost" data-act="note-edit" data-date="${k}" data-id="${n.id}">수정</button></div>
    ${n.text ? `<div class="note-text">${S.memoQ ? hl(n.text, S.memoQ.trim().toLowerCase(), true) : richText(n.text)}</div>` : ''}
    ${photosHTML(k, n)}</li>`;
}

/* ---------------- 캘린더 ---------------- */
function calendarHTML() {
  const c = S.cal;
  const week = c.mode === 'week';
  let title;
  if (week) {
    const ds = parseKey(startOfWeek(c.anchor));
    const de = parseKey(addDays(startOfWeek(c.anchor), 6));
    title = `${ds.getFullYear()}년 ${ds.getMonth() + 1}월 ${ds.getDate()}일 – ${ds.getMonth() !== de.getMonth() ? `${de.getMonth() + 1}월 ` : ''}${de.getDate()}일`;
  } else {
    const a = parseKey(c.anchor);
    title = `${a.getFullYear()}년 ${a.getMonth() + 1}월`;
  }
  return `<section class="cal">
    <div class="cal-bar">
      <h2 class="cal-title">${title}</h2>
      <div class="cal-nav">
        <button class="icon-btn" data-act="cal-move" data-n="-1" aria-label="이전">${I.left}</button>
        <button class="btn sm" data-act="cal-today">오늘</button>
        <button class="icon-btn" data-act="cal-move" data-n="1" aria-label="다음">${I.right}</button>
      </div>
      <div class="seg mini">
        <button class="${week ? '' : 'on'}" data-act="cal-mode" data-mode="month">월</button>
        <button class="${week ? 'on' : ''}" data-act="cal-mode" data-mode="week">주</button>
      </div>
      <button class="btn primary" data-act="new-event" data-date="${c.sel}">${I.plus}<span>일정</span></button>
    </div>
    <div class="cal-body">
      <div class="cal-main">${week ? weekHTML() : monthHTML()}</div>
      <aside class="cal-side">${sideHTML(c.sel)}</aside>
    </div>
    ${quickAddHTML()}
  </section>`;
}

function monthHTML() {
  const a = parseKey(S.cal.anchor);
  const y = a.getFullYear();
  const m = a.getMonth();
  const first = keyOf(new Date(y, m, 1));
  const last = keyOf(new Date(y, m + 1, 0));
  const gs = startOfWeek(first);
  const weeks = Math.ceil((dayDiff(gs, last) + 1) / 7);
  const today = todayKey();
  const phone = isPhone();
  const L = phone ? 4 : 5; // 한 칸에 보이는 줄 수 (넘치면 +N)
  let html = '';
  for (let w = 0; w < weeks; w++) {
    const dates = Array.from({ length: 7 }, (_, i) => addDays(gs, w * 7 + i));
    const lists = dates.map((k) => eventsOn(k));
    const used = Array.from({ length: L }, () => Array(7).fill(false));
    const items = [];
    const hidden = Array(7).fill(0);
    // 1) 여러 날 일정 → 이어진 막대
    const segs = new Map();
    lists.forEach((list, c) => list.forEach((e) => {
      if (!(e._multi || e.grp)) return;
      const key = e.grp || e.id;
      const sg = segs.get(key);
      if (sg) sg.end = c;
      else segs.set(key, { e, start: c, end: c });
    }));
    [...segs.values()]
      .sort((p, q) => p.start - q.start || (q.end - q.start) - (p.end - p.start))
      .forEach((sg) => {
        let lane = -1;
        for (let l = 0; l < L - 1 && lane < 0; l++) {
          let free = true;
          for (let c = sg.start; c <= sg.end; c++) if (used[l][c]) free = false;
          if (free) lane = l;
        }
        if (lane < 0) { for (let c = sg.start; c <= sg.end; c++) hidden[c]++; return; }
        for (let c = sg.start; c <= sg.end; c++) used[lane][c] = true;
        items.push({ t: 'bar', sg, lane });
      });
    // 2) 하루짜리 일정
    lists.forEach((list, c) => {
      const rest = [];
      list.filter((e) => !(e._multi || e.grp)).forEach((e) => {
        let lane = -1;
        for (let l = 0; l < L - 1 && lane < 0; l++) if (!used[l][c]) lane = l;
        if (lane < 0) { rest.push(e); return; }
        used[lane][c] = true;
        items.push({ t: 'one', e, c, lane });
      });
      const over = rest.length + hidden[c];
      if (over === 1 && rest.length === 1) items.push({ t: 'one', e: rest[0], c, lane: L - 1 });
      else if (over > 0) items.push({ t: 'more', c, n: over });
    });

    const bg = dates.map((k, i) => `<div class="mo-cell ${parseKey(k).getMonth() !== m ? 'out' : ''} ${k === today ? 'today' : ''} ${k === S.cal.sel ? 'sel' : ''} ${colCls(i)}" data-act="pick-day" data-date="${k}"></div>`).join('');
    const heads = dates.map((k, i) => {
      const d = store.day(k);
      const pr = d.priorities.filter((p) => p.text);
      const done = pr.filter((p) => p.done).length;
      const numCls = `mo-num ${colCls(i)} ${k === today ? 'is-today' : ''} ${parseKey(k).getMonth() !== m ? 'out' : ''}`;
      return `<div class="mo-dh" style="grid-column:${i + 1}"><span class="${numCls}">${parseKey(k).getDate()}</span>
        ${!phone && pr.length ? `<span class="mo-pri ${done === pr.length ? 'all' : ''}" title="우선순위 ${done}/${pr.length} 완료">✓ ${done}/${pr.length}</span>` : ''}
        ${d.notes.length ? `<i class="mo-memo-dot" title="메모 ${d.notes.length}개"></i>` : ''}
        ${phone ? '' : `<button class="mo-add" data-act="new-event" data-date="${k}" aria-label="${md(k)} 일정 추가" title="일정 추가">${I.plus}</button>`}</div>`;
    }).join('');
    const evs = items.map((it) => {
      if (it.t === 'more') return `<button class="mo-more" style="grid-column:${it.c + 1};grid-row:${L + 1}" data-act="pick-day" data-date="${dates[it.c]}">+${it.n}</button>`;
      if (it.t === 'bar') {
        const e = it.sg.e;
        const from = e.spanFrom || e.date;
        const to = e.spanTo || e.endDate || e.date;
        const cl = from < dates[it.sg.start] ? ' cl' : '';
        const cr = to > dates[it.sg.end] ? ' cr' : '';
        return `<button class="mb c-${e.color}${extCls(e)}${cl}${cr}" style="${extVars(e)}grid-column:${it.sg.start + 1}/span ${it.sg.end - it.sg.start + 1};grid-row:${it.lane + 2}" draggable="${e.ext ? 'false' : 'true'}" data-act="edit-event" data-id="${esc(e.id)}" data-date="${dates[it.sg.start]}">${esc(e.title) || '(제목 없음)'}</button>`;
      }
      const e = it.e;
      return `<button class="mi c-${e.color}${extCls(e)}${e.allDay ? ' ad' : ''}" style="${extVars(e)}grid-column:${it.c + 1};grid-row:${it.lane + 2}" draggable="${e.ext ? 'false' : 'true'}" data-act="edit-event" data-id="${esc(e.id)}" data-date="${dates[it.c]}">${!phone && !e.allDay ? `<b>${e.start}</b>` : ''}${esc(e.title) || '(제목 없음)'}</button>`;
    }).join('');
    html += `<div class="mo-week"><div class="mo-bg">${bg}</div><div class="mo-fg" style="--lanes:${L}">${heads}${evs}</div></div>`;
  }
  return `<div class="mo">
    <div class="mo-wd">${ORD.map((o) => `<span class="${wdClass(o)}">${WD[o]}</span>`).join('')}</div>
    <div class="mo-weeks">${html}</div>
  </div>`;
}

// 핸드폰 달력 아래: "○월 ○일에 일정 추가" (제목만 적고 Enter → 그날 하루 종일 일정)
function quickAddHTML() {
  const k = S.cal.sel;
  return `<form class="qadd" data-form="qadd" data-date="${k}">
    <input name="t" placeholder="${md(k)}에 일정 추가" autocomplete="off" enterkeyhint="done">
    <button type="button" class="qadd-plus" data-act="new-event" data-date="${k}" aria-label="자세히 일정 추가">${I.plus}</button>
  </form>`;
}

function addQuick(form) {
  const inp = form.querySelector('input');
  const title = inp.value.trim();
  if (!title) { openEventEditor({ date: form.dataset.date }); return; }
  const k = form.dataset.date;
  store.saveEvent({ title, date: k, endDate: k, allDay: true, start: '09:00', end: '10:00', repeat: 'none', color: S.lastColor });
  inp.value = '';
  render();
  toast(`${md(k)}에 '${title}' 일정을 추가했어요`);
}

// 핸드폰: 날짜를 누르면 그날 일정·우선순위·메모가 아래에서 올라옴
function openDaySheet(k) {
  const wrap = openModal(`<div class="day-sheet">${sideHTML(k)}</div>`, { cls: 'sheet' });
  const card = wrap.querySelector('.modal-card');
  hydratePhotos(card);
  modal.refresh = (force) => {
    const a = document.activeElement;
    if (!force && a && card.contains(a) && a.matches('input, textarea')) return; // 적는 중이면 그대로
    card.innerHTML = `<div class="day-sheet">${sideHTML(k)}</div>`;
    hydratePhotos(card);
  };
}

function weekHTML() {
  const start = startOfWeek(S.cal.anchor);
  const dates = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const today = todayKey();
  const head = dates.map((k, i) => `<button class="wk-d ${k === today ? 'today' : ''} ${k === S.cal.sel ? 'sel' : ''} ${colCls(i)}" data-act="pick-day" data-date="${k}">
      <span class="wk-wd">${colWd(i)}</span><span class="wk-dn">${parseKey(k).getDate()}</span></button>`).join('');
  const top = dates.map((k) => {
    const d = store.day(k);
    const pr = d.priorities.filter((p) => p.text);
    const ad = eventsOn(k).filter((e) => e.allDay);
    return `<div class="wk-top-cell ${k === S.cal.sel ? 'sel' : ''}" data-act="pick-day" data-date="${k}">
      ${ad.map((e) => `<div class="chip-ev c-${e.color}${extCls(e)}"${extAttr(e)} data-act="edit-event" data-id="${esc(e.id)}" data-date="${k}">${esc(e.title)}</div>`).join('')}
      ${pr.slice(0, 4).map((p) => `<div class="wk-pri ${p.done ? 'done' : ''} ${p.missed ? 'miss' : ''}">${esc(p.text)}</div>`).join('')}
      ${pr.length > 4 ? `<div class="wk-more">+${pr.length - 4}</div>` : ''}</div>`;
  }).join('');
  return `<div class="wk">
    <div class="wk-head"><div></div>${head}</div>
    <div class="wk-top"><div class="wk-top-lab">할 일</div>${top}</div>
    <div class="wk-scroll" data-keep-scroll="wk">${timeGridHTML(dates)}</div>
  </div>`;
}

function sideHTML(k) {
  const d = store.day(k);
  const evs = eventsOn(k);
  const pr = d.priorities.map((p, i) => ({ ...p, i })).filter((p) => p.text);
  return `<div class="side-head">
      <div><div class="side-date">${md(k)} ${WD_FULL[wdIdx(k)]}</div><div class="side-sub">${relLabel(k)}</div></div>
      <button class="btn sm" data-act="open-day" data-date="${k}">플래너 열기${I.right}</button>
    </div>
    ${d.goal ? `<div class="side-goal">${esc(d.goal)}</div>` : ''}
    <div class="side-sec">
      <h3 class="label">일정<button class="mini" data-act="new-event" data-date="${k}">${I.plus}추가</button></h3>
      ${evs.length ? `<ul class="side-evs">${evs.map((e) => `<li class="c-${e.color}${extCls(e)}"${extAttr(e)} data-act="edit-event" data-id="${esc(e.id)}" data-date="${k}">
        <span class="t">${evTimeText(e)}</span><span class="n">${esc(e.title) || '(제목 없음)'}</span>${e.ext ? `<span class="r">${esc(e.calName)}</span>` : e._multi ? '<span class="r">여러 날</span>' : e.repeat !== 'none' ? '<span class="r">↻</span>' : ''}</li>`).join('')}</ul>` : '<p class="empty">일정이 없어요</p>'}
    </div>
    <div class="side-sec">
      <h3 class="label">우선순위<small>${priSummary(d)}</small><span class="pri-legend"><i>했음</i><i>못함</i></span></h3>
      ${pr.length ? `<ul class="side-pri">${pr.map((p) => `<li class="${p.done ? 'done' : ''} ${p.missed ? 'miss' : ''}">
        <span class="t">${esc(p.text)}</span>${marksHTML(k, p.i, p)}</li>`).join('')}</ul>`
        : `<p class="empty">아직 정하지 않았어요 · <button class="link" data-act="open-day" data-date="${k}">플래너에서 적기</button></p>`}
    </div>
    <div class="side-sec">
      <h3 class="label">메모</h3>
      ${memoHTML(k)}
    </div>`;
}

/* ---------------- 기록 (지난 날 모아 보기) ---------------- */
function recordsHTML() {
  const chips = [['all', '전체'], ['memo', '메모'], ['photo', '사진'], ['done', '완료한 일']];
  return `<section class="rec">
    <div class="rec-bar">
      <label class="search">${I.search}<input type="search" data-bind="rec-q" value="${esc(S.rec.q)}" placeholder="메모·할 일 검색" autocomplete="off"></label>
      <div class="chips">${chips.map(([f, l]) => `<button class="chip ${S.rec.filter === f ? 'on' : ''}" data-act="rec-filter" data-f="${f}">${l}</button>`).join('')}</div>
    </div>
    <div id="recList">${recListHTML()}</div>
  </section>`;
}

const dayText = (d) => [d.goal, ...d.priorities.map((p) => p.text), ...d.tasks.map((t) => t.text), ...d.notes.map((n) => n.text)].join('\n').toLowerCase();

function recListHTML() {
  const q = S.rec.q.trim().toLowerCase();
  const f = S.rec.filter;
  let days = [...store.days.values()].filter(hasContent);
  if (f === 'memo') days = days.filter((d) => d.notes.some((n) => n.text));
  if (f === 'photo') days = days.filter((d) => d.notes.some((n) => n.photos.length));
  if (f === 'done') days = days.filter((d) => d.priorities.some((p) => p.text && p.done) || d.tasks.some((t) => t.text && t.done));
  if (q) days = days.filter((d) => dayText(d).includes(q));
  days.sort((a, b) => b.date.localeCompare(a.date));
  if (!days.length) {
    return `<div class="empty-big">${q ? '검색 결과가 없어요' : '아직 기록이 없어요.<br>오늘 페이지에 적으면 여기에 날짜별로 쌓여요.'}</div>`;
  }
  const shown = days.slice(0, S.rec.limit);
  return shown.map((d) => recCardHTML(d, q, f)).join('') +
    (days.length > shown.length ? `<button class="btn wide" data-act="rec-more">더 보기 (${days.length - shown.length}일)</button>` : '');
}

function hl(text, q, rich) {
  const h = rich ? richText(text) : esc(text);
  if (!q) return h;
  const re = new RegExp(escRe(esc(q)), 'gi');
  return h.replace(/(<[^>]+>)|([^<]+)/g, (m, tag, txt) => (tag ? tag : txt.replace(re, '<mark>$&</mark>')));
}

function recCardHTML(d, q, f) {
  const k = d.date;
  const pr = d.priorities.filter((p) => p.text);
  const done = pr.filter((p) => p.done).length;
  const notes = [...d.notes]
    .sort((a, b) => a.at - b.at)
    .filter((n) => (f === 'photo' ? n.photos.length : true))
    .filter((n) => !q || n.text.toLowerCase().includes(q));
  const tasks = d.tasks.filter((t) => t.text && (f === 'done' ? t.done : true));
  return `<article class="rec-card">
    <div class="rec-head">
      <button class="rec-date" data-act="open-day" data-date="${k}">${md(k)} (${WD[wdIdx(k)]})</button>
      <span class="muted small">${parseKey(k).getFullYear()} · ${relLabel(k)}</span>
      ${pr.length ? `<span class="rec-stat">✓ ${done}/${pr.length}</span>` : ''}
    </div>
    ${d.goal && f !== 'photo' ? `<p class="rec-goal">${hl(d.goal, q)}</p>` : ''}
    ${pr.length && f !== 'photo' ? `<ul class="rec-pri">${pr.filter((p) => (f === 'done' ? p.done : true)).map((p) => `<li class="${p.done ? 'done' : ''} ${p.missed ? 'miss' : ''}">${hl(p.text, q)}</li>`).join('')}</ul>` : ''}
    ${tasks.length && f !== 'photo' && f !== 'memo' ? `<ul class="rec-pri rec-tasks">${tasks.map((t) => `<li class="${t.done ? 'done' : ''}">${hl(t.text, q)}</li>`).join('')}</ul>` : ''}
    ${notes.length && f !== 'done' ? `<ul class="notes rec-notes">${notes.map((n) => (S.editingNote?.id === n.id ? noteHTML(k, n) : `<li class="note">
      <div class="note-meta"><time>${hhmm(n.at)}</time>${editedMark(k, n)}<button class="mini ghost" data-act="note-edit" data-date="${k}" data-id="${n.id}">수정</button></div>
      ${n.text ? `<div class="note-text">${hl(n.text, q, true)}</div>` : ''}${photosHTML(k, n)}</li>`)).join('')}</ul>` : ''}
  </article>`;
}

/* ---------------- 창(모달) ---------------- */
function openModal(html, { cls = '' } = {}) {
  if (modal) { modal.el.remove(); modal = null; }
  else history.pushState({ modal: 1 }, '');
  const wrap = document.createElement('div');
  wrap.className = `modal ${cls}`;
  wrap.innerHTML = `<div class="modal-bg" data-act="modal-close"></div><div class="modal-card" role="dialog" aria-modal="true">${html}</div>`;
  document.getElementById('overlay').appendChild(wrap);
  modal = { el: wrap };
  document.body.classList.add('modal-open');
  requestAnimationFrame(() => wrap.classList.add('show'));
  return wrap;
}

function closeModal(fromPop = false) {
  if (!modal) return;
  modal.el.remove();
  modal = null;
  document.body.classList.remove('modal-open');
  if (!fromPop) { skipPop = true; history.back(); }
}

/* 일정 편집 */
function defaultStart(k) {
  if (k === todayKey()) return fromMin(Math.min(Math.ceil((nowMin() + 1) / 60) * 60, 23 * 60));
  return '09:00';
}

// 일정 편집 창: 시작 → 끝(여러 날 가능), 작은 달력으로 기간 고르기, 반복(매일·매주 요일·매월)과 반복 기간
const dLabel = (k) => `${md(k)} (${WD[wdIdx(k)]})`;
const monthOf = (k) => { const d = parseKey(k); return keyOf(new Date(d.getFullYear(), d.getMonth(), 1)); };

function openEventEditor(o = {}) {
  const ex = o.id ? store.events.get(o.id) : null;
  const occ = o.date || ex?.date || S.date;
  const b = ex ? { ...ex } : {
    title: o.title || '', date: occ, endDate: occ, start: o.start || defaultStart(occ), end: o.end || '',
    allDay: !!o.allDay, repeat: 'none', days: [], until: '', color: S.lastColor, note: '',
  };
  if (!b.end) b.end = fromMin(Math.min(toMin(b.start) + 60, 1440));
  const legacy = b.repeat === 'weekdays';
  const st = {
    allDay: b.allDay,
    sd: b.date,
    ed: b.repeat === 'none' ? (b.endDate || b.date) : b.date,
    rep: legacy ? 'weekly' : b.repeat,
    days: new Set(legacy ? [0, 1, 2, 3, 4] : b.days && b.days.length ? b.days : [wdIdx(b.date)]),
    daysTouched: legacy || !!(b.days && b.days.length),
    until: b.until || '',
    pick: 'start',
    month: monthOf(b.date),
  };
  const reps = [['none', '반복 안 함'], ['daily', '매일'], ['weekly', '매주'], ['monthly', '매월']];
  const m = openModal(`<form class="ed ed2" data-form="event">
    <div class="ed-head"><h3>${ex ? '일정 수정' : '새 일정'}</h3><button type="button" class="icon-btn" data-act="modal-close" aria-label="닫기">${I.x}</button></div>
    <input class="ed-title" name="title" value="${esc(b.title)}" placeholder="일정 제목" autocomplete="off" enterkeyhint="done">
    <label class="ed-line"><span>하루 종일</span><span class="switch"><input type="checkbox" name="allDay" ${b.allDay ? 'checked' : ''}><i></i></span></label>
    <div class="ed-range">
      <div class="ed-when" data-pick="start"><div class="cap"></div><div class="d"></div><input type="time" name="start" value="${b.start}" step="300"></div>
      <div class="ed-arrow">${I.right}</div>
      <div class="ed-when" data-pick="end"><div class="cap"></div><div class="d"></div><input type="time" name="end" value="${b.end === '24:00' ? '00:00' : b.end}" step="300"></div>
    </div>
    <div class="mini-cal">
      <div class="mc-head"><button type="button" class="icon-btn sm" data-mc="-1" aria-label="이전 달">${I.left}</button><b class="mc-title"></b><button type="button" class="icon-btn sm" data-mc="1" aria-label="다음 달">${I.right}</button></div>
      <div class="mc-wd">${ORD.map((o) => `<span class="${wdClass(o)}">${WD[o]}</span>`).join('')}</div>
      <div class="mc-grid"></div>
    </div>
    <div class="ed-sec">
      <div class="cap">반복</div>
      <div class="rep-chips">${reps.map(([v, l]) => `<button type="button" data-repv="${v}">${l}</button>`).join('')}</div>
      <div class="day-chips" hidden>${ORD.map((o) => `<button type="button" data-day="${o}" class="${wdClass(o)}">${WD[o]}</button>`).join('')}</div>
      <label class="ck rep-forever" hidden><input type="checkbox" name="forever">끝 날짜 없이 계속 반복</label>
      <p class="rep-sum"></p>
    </div>
    <div class="ed-row"><label>색</label><div class="swatches">${COLORS.map((c) => `<label class="sw c-${c}"><input type="radio" name="color" value="${c}" ${b.color === c ? 'checked' : ''}><i></i></label>`).join('')}</div></div>
    <textarea name="note" rows="2" placeholder="메모 (선택)">${esc(b.note)}</textarea>
    ${ex && ex.repeat !== 'none' ? '<p class="muted small">반복 일정은 고치면 반복 전체가 함께 바뀌어요.</p>' : ''}
    <div class="ed-foot">
      ${ex ? `<button type="button" class="btn danger-text" data-act="ev-del" data-id="${ex.id}" data-date="${occ}">${I.trash}지우기</button>` : ''}
      <span class="grow"></span>
      <button type="button" class="btn" data-act="modal-close">취소</button>
      <button type="submit" class="btn primary">저장</button>
    </div>
  </form>`, { cls: 'sheet ed-modal' });

  const f = m.querySelector('form');
  f._ex = ex;
  f._st = st;
  edSync(f);
  f.addEventListener('click', (e) => edClick(f, e));
  f.allDay.addEventListener('change', () => { st.allDay = f.allDay.checked; edSync(f); });
  f.forever.addEventListener('change', () => {
    st.until = f.forever.checked ? '' : st.until || addDays(st.sd, 27);
    if (!f.forever.checked) st.pick = 'end';
    edSync(f);
  });
  f._ps = f.start.value; // 바꾸기 전 시작 시각 (끝을 같이 옮기는 데 씀)
  const onStart = () => { edShiftEnd(f); edSync(f); };
  f.start.addEventListener('input', onStart);
  f.start.addEventListener('change', onStart);
  f.end.addEventListener('change', () => edSync(f));
  if (!ex && !isPhone()) f.title.focus();
}

// 시작 시각을 바꾸면 끝 시각도 같은 만큼 옮김 (일정 길이 그대로, 구글 캘린더처럼)
function edShiftEnd(f) {
  const ns = f.start.value;
  const ps = f._ps;
  if (!ns || ns === ps) return;
  f._ps = ns;
  if (!ps || !f.end.value) return;
  const st = f._st;
  const rep = st.rep !== 'none';
  const days = rep ? 0 : Math.max(0, dayDiff(st.sd, st.ed));
  let e = toMin(f.end.value);
  if (!days && e === 0 && toMin(ps) > 0) e = 1440; // 같은 날 00:00 = 자정에 끝
  let dur = days * 1440 + e - toMin(ps);
  if (dur <= 0) dur = 60;
  let end = toMin(ns) + dur;
  if (rep) end = Math.min(end, 1440); // 반복 일정은 그날 자정까지
  const extra = Math.floor((end - 1) / 1440); // 끝이 다음 날로 넘어가면 끝 날짜도
  if (!rep) st.ed = addDays(st.sd, extra);
  f.end.value = fromMin(end - extra * 1440 === 1440 ? 0 : end - extra * 1440);
}

function repOccurs(st, k) {
  if (k < st.sd || (st.until && k > st.until)) return false;
  if (st.rep === 'daily') return true;
  if (st.rep === 'weekly') return st.days.has(wdIdx(k));
  if (st.rep === 'monthly') return parseKey(k).getDate() === parseKey(st.sd).getDate();
  return false;
}

function edSummary(f) {
  const st = f._st;
  const time = st.allDay ? '하루 종일' : `${f.start.value || '--:--'}–${f.end.value || '--:--'}`;
  if (st.rep === 'none') {
    if (st.ed === st.sd) return `${dLabel(st.sd)} · ${time}`;
    const n = dayDiff(st.sd, st.ed) + 1;
    return st.allDay
      ? `${dLabel(st.sd)} → ${dLabel(st.ed)} · ${n}일 동안`
      : `${dLabel(st.sd)} ${f.start.value} → ${dLabel(st.ed)} ${f.end.value} · ${n}일에 걸쳐`;
  }
  const what = st.rep === 'daily' ? '매일'
    : st.rep === 'weekly' ? `매주 ${[...st.days].sort((a, b) => ORD.indexOf(a) - ORD.indexOf(b)).map((i) => WD[i]).join('·')}`
      : `매월 ${parseKey(st.sd).getDate()}일`;
  let count = '';
  if (st.until) {
    let n = 0;
    for (let k = st.sd, i = 0; k <= st.until && i < 1500; k = addDays(k, 1), i++) if (repOccurs(st, k)) n++;
    count = ` · 총 ${n}번`;
  }
  return `${dLabel(st.sd)}부터 ${st.until ? `${dLabel(st.until)}까지` : '끝없이'} · ${what} · ${time}${count}`;
}

function edSync(f) {
  const st = f._st;
  const rep = st.rep !== 'none';
  const ws = f.querySelector('.ed-when[data-pick="start"]');
  const we = f.querySelector('.ed-when[data-pick="end"]');
  ws.querySelector('.cap').textContent = rep ? '반복 시작' : '시작';
  ws.querySelector('.d').textContent = dLabel(st.sd);
  we.querySelector('.cap').textContent = rep ? '반복 끝' : '끝';
  we.querySelector('.d').textContent = rep ? (st.until ? dLabel(st.until) : '계속 (끝 없음)') : dLabel(st.ed);
  ws.classList.toggle('on', st.pick === 'start');
  we.classList.toggle('on', st.pick === 'end');
  f.start.hidden = st.allDay;
  f.end.hidden = st.allDay;
  f.querySelectorAll('[data-repv]').forEach((x) => x.classList.toggle('on', x.dataset.repv === st.rep));
  f.querySelector('.day-chips').hidden = st.rep !== 'weekly';
  f.querySelectorAll('[data-day]').forEach((x) => x.classList.toggle('on', st.days.has(+x.dataset.day)));
  f.querySelector('.rep-forever').hidden = !rep;
  f.forever.checked = rep && !st.until;
  f.querySelector('.rep-sum').textContent = edSummary(f);
  // 작은 달력: 고른 기간 칠하기 + 반복이면 해당 날짜에 점
  const a = parseKey(st.month);
  f.querySelector('.mc-title').textContent = `${a.getFullYear()}년 ${a.getMonth() + 1}월`;
  const gs = startOfWeek(st.month);
  const today = todayKey();
  const re = rep ? st.until : st.ed;
  let h = '';
  for (let i = 0; i < 42; i++) {
    const k = addDays(gs, i);
    const c = ['mc-d', colCls(i % 7)];
    if (parseKey(k).getMonth() !== a.getMonth()) c.push('out');
    if (k === today) c.push('today');
    if (k === st.sd) c.push('rs');
    if (re && k === re && re !== st.sd) c.push('re');
    if (re && k > st.sd && k < re) c.push('in');
    if (rep && repOccurs(st, k)) c.push('occ');
    h += `<button type="button" class="${c.join(' ')}" data-d="${k}">${parseKey(k).getDate()}</button>`;
  }
  f.querySelector('.mc-grid').innerHTML = h;
}

function edClick(f, e) {
  const st = f._st;
  const t = e.target;
  const day = t.closest('[data-d]');
  if (day) { edPick(f, day.dataset.d); return; }
  const mc = t.closest('[data-mc]');
  if (mc) { st.month = addMonths(st.month, +mc.dataset.mc); edSync(f); return; }
  const rv = t.closest('[data-repv]');
  if (rv) {
    const was = st.rep;
    st.rep = rv.dataset.repv;
    // 반복을 켜면 고른 기간의 끝이 '반복 끝'이 됨
    if (was === 'none' && st.rep !== 'none') { st.until = st.ed > st.sd ? st.ed : ''; st.ed = st.sd; }
    else if (was !== 'none' && st.rep === 'none') st.ed = st.sd;
    if (st.rep === 'weekly' && !st.days.size) st.days.add(wdIdx(st.sd));
    edSync(f);
    return;
  }
  const dy = t.closest('[data-day]');
  if (dy) {
    const n = +dy.dataset.day;
    if (st.days.has(n)) { if (st.days.size > 1) st.days.delete(n); } else st.days.add(n);
    st.daysTouched = true;
    edSync(f);
    return;
  }
  const when = t.closest('.ed-when');
  if (when && !t.matches('input')) { st.pick = when.dataset.pick; edSync(f); }
}

// 달력 날짜 누르기: 시작 → 끝 순서 (끝보다 앞 날짜를 누르면 시작부터 다시)
function edPick(f, k) {
  const st = f._st;
  const rep = st.rep !== 'none';
  if (st.pick === 'start' || k < st.sd) {
    st.sd = k;
    if (!rep && st.ed < k) st.ed = k;
    if (rep && st.until && st.until < k) st.until = '';
    if (st.rep === 'weekly' && !st.daysTouched) st.days = new Set([wdIdx(k)]);
    st.pick = 'end';
  } else {
    if (rep) st.until = k;
    else st.ed = k;
    st.pick = 'start';
  }
  st.month = monthOf(k);
  edSync(f);
}

function saveEventForm(f) {
  const st = f._st;
  const title = f.title.value.trim();
  if (!title) { f.title.focus(); toast('일정 제목을 적어 주세요'); return; }
  const allDay = f.allDay.checked;
  let s = toMin(f.start.value || '09:00');
  let e = toMin(f.end.value || '10:00');
  const rep = st.rep;
  let sd = st.sd;
  let ed = rep === 'none' ? st.ed : st.sd;
  if (ed < sd) [sd, ed] = [ed, sd];
  if (!allDay && sd === ed) {
    if (e === 0 && s > 0) e = 1440;
    if (e <= s) e = Math.min(s + 60, 1440);
  }
  if (s >= 1440) s = 1380;
  const color = f.querySelector('[name="color"]:checked')?.value || 'blue';
  const ev = {
    ...(f._ex || {}),
    title,
    date: sd,
    endDate: ed,
    start: fromMin(s),
    end: fromMin(e),
    allDay,
    repeat: rep,
    days: rep === 'weekly' ? [...st.days].sort((a, b) => a - b) : [],
    until: rep === 'none' ? '' : st.until && st.until >= sd ? st.until : '',
    color,
    note: f.note.value.trim(),
  };
  store.saveEvent(ev);
  S.lastColor = color;
  localStorage.setItem('lastColor', color);
  closeModal();
  render();
  toast(f._ex ? '일정을 고쳤어요' : '일정을 추가했어요');
}

function deleteEventFlow(id, occ) {
  const ev = store.events.get(id);
  if (!ev) return;
  if (ev.repeat !== 'none') {
    openModal(`<div class="confirm">
      <h3>반복 일정 지우기</h3><p class="muted">${esc(ev.title)}</p>
      <div class="stack">
        <button class="btn" data-act="ev-del-one" data-id="${id}" data-date="${occ}">${md(occ)} 하루만 지우기</button>
        <button class="btn danger-text" data-act="ev-del-all" data-id="${id}">반복 전체 지우기</button>
        <button class="btn" data-act="modal-close">취소</button>
      </div></div>`, { cls: 'sheet' });
  } else if (confirm(`'${ev.title}' 일정을 지울까요?`)) {
    store.deleteEvent(id);
    closeModal();
    render();
    toast('일정을 지웠어요');
  }
}

/* 캘린더에서 불러온 일정 보기 (읽기 전용) */
function openExtEvent(id, k) {
  const e = eventsOn(k).find((x) => x.id === id);
  if (!e) return;
  openModal(`<div class="ed">
    <div class="ed-head"><h3>캘린더 일정</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">${I.x}</button></div>
    <div class="ext-title"><i style="background:${e.extColor}"></i><span>${esc(e.title)}</span></div>
    <p class="ext-when">${md(k)} ${WD_FULL[wdIdx(k)]} · ${e.allDay ? '하루 종일' : `${e.start}–${e.end}`}</p>
    ${e.location ? `<p class="ext-where">장소 · ${esc(e.location)}</p>` : ''}
    <p class="muted small">${esc(e.calName)} 캘린더에서 불러온 일정이라 여기서는 보기만 할 수 있어요. 고치려면 삼성 캘린더나 구글 캘린더에서 고쳐 주세요. 플래너에는 자동으로 반영돼요.</p>
    <div class="ed-foot"><span class="grow"></span><button class="btn" data-act="modal-close">닫기</button></div>
  </div>`, { cls: 'sheet' });
}

/* 구글(삼성) 캘린더 연결 */
function gcalSectionHTML() {
  const g = store.settings.gcal;
  if (g && g.url && g.key) {
    const status = gcal.loading ? '불러오는 중…' : gcal.error ? gcalErrorText(gcal.error) : gcal.fetchedAt ? `${hhmm(gcal.fetchedAt)}에 받아 옴 · 일정 ${gcal.count}개 · 앱을 열 때와 켜 둔 동안 10분마다 자동으로 새로 받아요` : '아직 받지 않았어요';
    const hidden = new Set(g.hidden || []);
    return `<p class="ok-line">${I.check}구글 캘린더 연결됨</p>
      <p class="${gcal.error ? 'err' : 'muted small'}">${esc(status)}</p>
      ${gcal.calendars.length ? `<p class="muted small">보여 줄 캘린더</p><div class="cal-list">${gcal.calendars.map((c) => `<label class="ck"><input type="checkbox" data-gcal-cal="${esc(c.id)}" ${hidden.has(c.id) ? '' : 'checked'}><i style="background:${safeColor(c.color)}"></i>${esc(c.name)}</label>`).join('')}</div>` : ''}
      <div class="row"><button class="btn" data-act="gcal-refresh">지금 새로 받기</button><button class="btn danger-text" data-act="gcal-off">연결 끊기</button></div>`;
  }
  return `<p>구글 캘린더(삼성 캘린더에서 구글 계정에 저장한 일정 포함)를 시간표·캘린더에 보여 줘요. <b>한 번만</b> 해 두면 계속 유지되고, 다른 기기에도 자동으로 적용돼요.</p>
    <ol class="steps">
      <li><button class="btn sm" data-act="gcal-copy">${I.down}연결 코드 복사</button></li>
      <li><a href="https://script.google.com/home/projects/create" target="_blank" rel="noopener">구글 Apps Script 새 프로젝트</a>를 열고, 원래 있던 코드를 모두 지운 뒤 붙여 넣고 저장</li>
      <li><b>배포 → 새 배포 → 웹 앱</b> · 실행: <b>나</b> · 액세스: <b>모든 사용자</b> → 배포 → <b>액세스 승인</b>(고급 → 이동 → 허용)</li>
      <li>나온 <b>웹 앱 URL</b>을 복사해서 아래에 붙여 넣고 연결</li>
    </ol>
    <textarea class="code-box" id="gcalCodeBox" readonly hidden></textarea>
    <div class="row"><input class="url-input" id="gcalUrl" placeholder="https://script.google.com/macros/s/…/exec" autocomplete="off"><button class="btn primary" data-act="gcal-connect">연결</button></div>
    <p class="err" id="gcalErr" hidden></p>
    <p class="muted small">자세한 순서: <a href="${SETUP_URL}#calendar" target="_blank" rel="noopener">SETUP.md 6번 캘린더 연결</a></p>`;
}

// 코드를 복사한 기기와 연결 버튼을 누르는 기기가 달라도 되게, 키는 클라우드 설정에도 보관
const pendingKey = () => store.settings.gcalPending || localStorage.getItem('gcalPendingKey') || '';

async function copyGcalCode() {
  let key = pendingKey();
  if (!key) key = newKey();
  localStorage.setItem('gcalPendingKey', key);
  if (store.settings.gcalPending !== key) store.saveSettings({ gcalPending: key });
  const code = scriptCode(key);
  try {
    await navigator.clipboard.writeText(code);
    toast('연결 코드를 복사했어요. Apps Script에 붙여 넣으세요');
  } catch {
    const box = document.getElementById('gcalCodeBox');
    if (box) { box.hidden = false; box.value = code; box.focus(); box.select(); }
    toast('아래 코드를 모두 선택해서 복사해 주세요');
  }
}

async function connectGcal() {
  const errBox = document.getElementById('gcalErr');
  const fail = (msg) => {
    toast(msg.length > 60 ? '연결하지 못했어요 · 아래 안내를 봐 주세요' : msg);
    if (errBox) { errBox.textContent = msg; errBox.hidden = false; }
  };
  if (errBox) errBox.hidden = true;
  let url = (document.getElementById('gcalUrl')?.value || '').trim().replace(/\s+/g, '');
  // '배포 ID'를 붙여 넣었으면 웹 앱 주소로 바꿔 줌
  if (/^AKfy[\w-]{20,}$/.test(url)) url = `https://script.google.com/macros/s/${url}/exec`;
  url = url.replace(/\/dev$/, '/exec').replace(/(\/exec)[?#].*$/, '$1');
  if (!/^https:\/\/script\.google\.com\/(a\/[^/]+\/)?macros\/s\/[\w-]+\/exec$/.test(url)) {
    fail('"웹 앱 URL"(https://script.google.com/macros/s/…/exec)을 그대로 붙여 넣어 주세요. 배포 화면의 "웹 앱 URL" 아래 복사 버튼을 누르면 돼요.');
    return;
  }
  const key = pendingKey();
  if (!key) { fail('먼저 위의 "연결 코드 복사"를 눌러, 그 코드를 Apps Script에 붙여 넣고 다시 배포해 주세요.'); return; }
  toast('연결을 확인하는 중…');
  const r = await gcal.test(url, key);
  if (!r.ok) { fail(gcalErrorText(r.error)); return; }
  store.saveSettings({ gcal: { url, key, hidden: [] }, gcalPending: null });
  localStorage.removeItem('gcalPendingKey');
  toast(`캘린더를 연결했어요 · 일정 ${r.count}개`);
  setTimeout(() => { if (modal?.el.querySelector('.st')) openSettings(); }, 1200);
}

/* 설정 */
function openSettings() {
  const s = store.status;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  let sync;
  if (s.mode === 'cloud' && s.user) {
    sync = `<p class="ok-line">${I.check}<b>${esc(s.user.email)}</b></p>
      <p class="muted">이 구글 계정으로 핸드폰·노트북·패드에서 로그인하면 같은 내용이 바로 보여요.</p>
      ${s.error ? `<p class="err">${esc(friendlyError(s.error))}</p>` : ''}
      <button class="btn" data-act="sign-out">로그아웃</button>`;
  } else if (s.hasConfig) {
    sync = `<p>구글 계정으로 로그인하면 <b>핸드폰·노트북·패드가 실시간으로 연결</b>돼요.</p>
      <button class="btn primary" data-act="sign-in">Google 계정으로 로그인</button>
      ${s.error ? `<p class="err">${esc(friendlyError(s.error))}</p>` : ''}`;
  } else {
    sync = `<p>지금은 <b>이 기기에만</b> 저장돼요. 인터넷 없이도 써져요.</p>
      <p class="muted">핸드폰·노트북 연동은 Firebase(무료)를 한 번 연결하면 켜져요. <a href="${SETUP_URL}" target="_blank" rel="noopener">연결 방법 보기</a></p>`;
  }
  const install = standalone
    ? `<p class="ok-line">${I.check}앱으로 실행 중이에요</p>`
    : deferredInstall
      ? '<button class="btn primary" data-act="install">홈 화면에 앱 설치</button>'
      : `<p class="muted">갤럭시: <b>크롬</b>으로 열고 메뉴(⋮) → <b>홈 화면에 추가</b> → <b>설치</b> (삼성 인터넷에서는 설치가 막히는 일이 많아요)<br>아이패드: 사파리 공유(□↑) → <b>홈 화면에 추가</b><br>노트북: 크롬·엣지 주소창 오른쪽의 <b>설치</b> 아이콘</p>`;
  openModal(`<div class="st">
    <div class="ed-head"><h3>설정</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">${I.x}</button></div>
    <section><h4>기기 연동</h4>${sync}</section>
    <section id="calendar-link"><h4>구글·삼성 캘린더</h4>${gcalSectionHTML()}</section>
    <section><h4>앱 설치</h4>${install}</section>
    <section><h4>백업</h4>
      <p class="muted">모든 기록(사진 포함)을 파일 하나로 내려받아 따로 보관할 수 있어요.</p>
      <div class="row"><button class="btn" data-act="export">${I.down}백업 내려받기</button><button class="btn" data-act="import">백업 불러오기</button></div>
      <p class="muted">메모는 고칠 때마다 이전 내용이 남고("수정됨"을 누르면 보여요), 지운 메모는 ${TRASH_DAYS}일 동안 휴지통에 있어요.</p>
      <div class="row"><button class="btn" data-act="trash-open">${I.trash}지운 메모 (휴지통)</button></div>
    </section>
    <section class="muted small">데일리 플래너 v${esc(runningVersion || '-')} · 새 버전이 나오면 앱을 열 때 자동으로 바뀌어요</section>
  </div>`, { cls: 'sheet' });
}

/* 사진 */
function compressImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      let max = 1600;
      let q = 0.82;
      let out = '';
      for (let i = 0; i < 6; i++) {
        const sc = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(1, Math.round(img.naturalWidth * sc));
        const h = Math.max(1, Math.round(img.naturalHeight * sc));
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        out = c.toDataURL('image/jpeg', q);
        if (out.length < 800000) break; // 클라우드 한 칸(1MB) 안에 들어가게
        max *= 0.8;
        q = Math.max(0.5, q - 0.07);
      }
      resolve(out);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')); };
    img.src = url;
  });
}

async function handleFiles(files) {
  const t = S.photoTarget;
  if (!t || !files.length) return;
  toast('사진 저장 중…');
  const ids = [];
  for (const file of files) {
    try {
      ids.push(await store.addPhoto(t.date, await compressImage(file)));
    } catch (e) {
      console.error(e);
      toast('이 사진은 열 수 없어요 (HEIC 형식이면 JPG로 바꿔 주세요)');
    }
  }
  if (!ids.length) return;
  if (t.noteId) {
    store.editDay(t.date, (d) => { const n = d.notes.find((x) => x.id === t.noteId); if (n) n.photos.push(...ids); });
  } else {
    const text = getDraft(t.date).trim();
    store.addNote(t.date, text, ids);
    setDraft(t.date, '');
  }
  render();
  toast(`사진 ${ids.length}장을 저장했어요`);
}

async function openPhoto(id, k, noteId) {
  const data = await store.getPhoto(id);
  if (!data) { toast('사진을 불러오지 못했어요 (인터넷 확인)'); return; }
  openModal(`<div class="lb"><img src="${data}" alt="">
    <div class="lb-bar">
      <a class="btn" href="${data}" download="planner-${k}.jpg">${I.down}내려받기</a>
      <button class="btn danger-text" data-act="photo-del" data-id="${id}" data-date="${k}" data-note="${noteId}">${I.trash}지우기</button>
      <span class="grow"></span>
      <button class="btn" data-act="modal-close">닫기</button>
    </div></div>`, { cls: 'lb-modal' });
}

function deletePhoto(pid, k, noteId) {
  if (!confirm('이 사진을 지울까요?')) return;
  store.editDay(k, (d) => {
    const n = d.notes.find((x) => x.id === noteId);
    if (!n) return;
    n.photos = n.photos.filter((x) => x !== pid);
    if (!n.text && !n.photos.length) d.notes = d.notes.filter((x) => x !== n);
  });
  store.deletePhoto(pid);
  closeModal();
  render();
}

/* ---------------- 동작 ---------------- */
function viewFromHash() {
  const h = location.hash.replace('#', '');
  return ['calendar', 'records'].includes(h) ? h : 'today';
}

function go(view) {
  if (view === S.view) {
    if (view === 'today' && S.date !== todayKey()) { S.date = todayKey(); resetDayUI(); }
    render({ resetScroll: true });
    return;
  }
  if (S.view === 'today') history.pushState({ tab: 1 }, '', `#${view}`);
  else if (view === 'today') {
    if (history.state?.tab) { history.back(); return; } // popstate가 그려 줌
    history.replaceState(null, '', location.pathname + location.search);
  } else history.replaceState({ tab: 1 }, '', `#${view}`);
  S.view = view;
  if (view === 'calendar') {
    S.cal.scrolled = false;
    if (gcal.on && Date.now() - gcal.fetchedAt > STALE_MS) gcal.refresh(); // 캘린더 탭을 열면 최신 일정으로
  }
  render({ resetScroll: true });
}

function openDay(k) {
  S.date = k;
  resetDayUI();
  if (modal) { // 날짜 창에서 '플래너 열기': 창의 기록 칸을 그대로 오늘 화면으로 씀
    modal.el.remove();
    modal = null;
    document.body.classList.remove('modal-open');
  }
  if (S.view === 'today') render({ resetScroll: true });
  else go('today');
}

function resetDayUI() {
  S.showAllPri = false;
  S.editingNote = null;
}

function animate(n) {
  $view.classList.remove('slide-l', 'slide-r');
  void $view.offsetWidth;
  $view.classList.add(n > 0 ? 'slide-l' : 'slide-r');
}

function changeDay(n) {
  S.date = addDays(S.date, n);
  resetDayUI();
  render();
  animate(n);
}

function calMove(n) {
  const c = S.cal;
  if (c.mode === 'month') {
    c.anchor = addMonths(c.anchor, n);
    const t = todayKey();
    c.sel = t.slice(0, 7) === c.anchor.slice(0, 7) ? t : c.anchor;
  } else {
    c.anchor = addDays(c.anchor, 7 * n);
    c.sel = addDays(c.sel, 7 * n);
  }
  render();
}

function updateCounts() {
  if (S.view !== 'today') return;
  const d = store.day(S.date);
  const pr = d.priorities.filter((p) => p.text);
  const all = [...pr, ...d.tasks.filter((t) => t.text)];
  const set = (sel, txt) => { const el = $view.querySelector(sel); if (el) el.textContent = txt; };
  set('[data-count="pri"]', priSummary(d));
  set('[data-count="tasks"]', `${all.filter((x) => x.done).length}/${all.length}`);
  set('[data-count="memo"]', String(d.notes.length));
  $view.querySelector(`.ws-day[data-date="${S.date}"] .ws-dot`)?.classList.toggle('off', !dayHasAny(S.date));
}

function popCheck(el) {
  el.classList.remove('pop');
  void el.offsetWidth;
  el.classList.add('pop');
}

// ✓(했음) / ✗(못함) — 같은 버튼을 다시 누르면 표시 지움
function markPri(a, k) {
  const i = +a.dataset.i;
  const v = a.dataset.v;
  let st = { done: false, missed: false };
  store.editDay(k, (d) => {
    const p = d.priorities[i];
    if (!p.text) return;
    if (v === 'done') { p.done = !p.done; if (p.done) p.missed = false; }
    else { p.missed = !p.missed; if (p.missed) p.done = false; }
    st = { done: p.done, missed: p.missed };
  });
  const li = a.closest('.pri');
  if (S.view === 'today' && li) {
    li.classList.toggle('done', st.done);
    li.classList.toggle('miss', st.missed);
    li.querySelector('.mk.ok').classList.toggle('on', st.done);
    li.querySelector('.mk.no').classList.toggle('on', st.missed);
    if (st.done || st.missed) popCheck(a);
    updateCounts();
  } else render();
}

function toggleTask(a, k) {
  const id = a.dataset.id;
  let on = false;
  store.editDay(k, (d) => {
    const t = d.tasks.find((x) => x.id === id);
    if (t) { t.done = !t.done; on = t.done; }
  });
  a.classList.toggle('on', on);
  a.closest('.task')?.classList.toggle('done', on);
  if (on) popCheck(a);
  updateCounts();
}

function addTask(form) {
  const inp = form.querySelector('input');
  const v = inp.value.trim();
  if (!v) return;
  const k = form.dataset.date;
  const t = { id: uid(), text: v, done: false };
  store.editDay(k, (d) => d.tasks.push(t));
  inp.value = '';
  const li = form.closest('li');
  li.insertAdjacentHTML('beforebegin', taskRowHTML(t));
  li.parentElement.querySelector('.task.filler')?.remove();
  updateCounts();
}

function carry(k) {
  const items = carryItems(k);
  store.editDay(k, (d) => {
    for (const text of items) {
      const slot = d.priorities.findIndex((p) => !p.text);
      if (slot >= 0) d.priorities[slot] = { text, done: false, missed: false };
      else d.tasks.push({ id: uid(), text, done: false });
    }
    d.carried = true;
  });
  render();
  toast(`${items.length}개를 오늘로 가져왔어요`);
}

// ta: 저장 버튼이 붙은 그 메모 칸 (핸드폰 날짜 창 안의 칸일 수도 있음)
function saveMemo(k, ta) {
  ta = ta || $view.querySelector(`[data-memo="${k}"]`);
  const text = (ta ? ta.value : getDraft(k)).trim();
  if (!text) { focusEl(ta); return; }
  const inSheet = !!ta?.closest('#overlay');
  const n = store.addNote(k, text);
  setDraft(k, '');
  if (ta) ta.value = '';
  render();
  if (inSheet) { ta.blur(); modal?.refresh?.(true); }
  else if (!isPhone()) focusEl($view.querySelector(`[data-memo="${k}"]`));
  // 되돌리기: 저장한 메모를 빼고, 쓰던 글을 다시 입력칸으로
  toast('메모를 저장했어요', () => {
    store.editDay(k, (d) => { d.notes = d.notes.filter((x) => x.id !== n.id); });
    setDraft(k, text);
    render();
    modal?.refresh?.(true);
  });
}

/* 메모 백업: 고치기 전 내용은 hist에, 지운 메모는 그날의 trash에 30일 */
const noteOf = (k, id) => store.day(k).notes.find((x) => x.id === id);

// 메모 하나를 통째로 예전 상태로 (되돌리기용)
function putNoteBack(k, snap) {
  store.editDay(k, (d) => {
    d.trash = d.trash.filter((x) => x.id !== snap.id);
    const i = d.notes.findIndex((x) => x.id === snap.id);
    if (i >= 0) d.notes[i] = structuredClone(snap);
    else d.notes.push(structuredClone(snap));
  });
  render();
  modal?.refresh?.(true);
}

// 내용 바꾸기: 바뀌기 전 내용을 이전 기록에 남김
function setNoteText(d, n, text) {
  if (n.text === text) return;
  n.hist = [...(n.hist || []), { text: n.text, at: n.edited || n.at }].slice(-HIST_MAX);
  n.text = text;
  n.edited = Date.now();
}

// 휴지통으로 옮기기 (사진도 함께 보관) + 30일 지난 것은 사진까지 정리
function trashNote(d, n) {
  d.notes = d.notes.filter((x) => x.id !== n.id);
  d.trash = [...d.trash.filter((x) => x.id !== n.id), { ...n, del: Date.now() }];
  purgeTrashIn(d);
}
function purgeTrashIn(d) {
  const keep = Date.now() - TRASH_DAYS * 86400000;
  d.trash = d.trash.filter((x) => {
    if (x.del > keep) return true;
    x.photos.forEach((pid) => store.deletePhoto(pid));
    return false;
  });
}

// ta: 고치고 있던 바로 그 칸 (오늘·기록 화면 또는 핸드폰 날짜 창)
function updateNote(k, id, ta) {
  ta = ta || document.querySelector('#overlay [data-note-edit]') || $view.querySelector('[data-note-edit]');
  if (!ta) return; // 칸을 못 찾으면 아무것도 바꾸지 않음 (내용이 지워지지 않게)
  const text = ta.value.trim();
  const before = noteOf(k, id);
  if (!before) return;
  const snap = structuredClone(before);
  store.editDay(k, (d) => {
    const n = d.notes.find((x) => x.id === id);
    if (!n) return;
    if (!text && !n.photos.length) { trashNote(d, n); return; } // 다 지웠으면 휴지통으로
    setNoteText(d, n, text);
  });
  S.editingNote = null;
  render();
  if (snap.text !== text) toast(text || snap.photos.length ? '메모를 고쳤어요 · 이전 내용은 "기록"에 있어요' : '메모를 휴지통으로 옮겼어요', () => putNoteBack(k, snap));
}

function deleteNote(k, id) {
  const before = noteOf(k, id);
  if (!before) return;
  const snap = structuredClone(before);
  store.editDay(k, (d) => { const n = d.notes.find((x) => x.id === id); if (n) trashNote(d, n); });
  S.editingNote = null;
  render();
  modal?.refresh?.(true);
  toast(`메모를 휴지통으로 옮겼어요 · ${TRASH_DAYS}일 동안 되살릴 수 있어요`, () => putNoteBack(k, snap));
}

/* 이전 기록 창: 이 메모의 예전 내용들을 보고, 골라서 되돌리기 */
function openNoteHistory(k, id) {
  const n = noteOf(k, id);
  if (!n) { toast('메모를 찾지 못했어요'); return; }
  const when = (ts) => `${md(keyOf(new Date(ts)))} ${hhmm(ts)}`;
  const past = [...(n.hist || [])].map((h, i) => ({ ...h, i })).reverse();
  openModal(`<div class="nh">
    <div class="ed-head"><h3>메모 기록</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">${I.x}</button></div>
    <p class="muted small">고칠 때마다 전 내용이 남아요 (최근 ${HIST_MAX}개). 고르면 그 내용으로 돌아가고, 지금 내용도 기록에 남아요.</p>
    <ol class="nh-list">
      <li class="nh-item now"><div class="nh-meta"><b>지금</b><time>${when(n.edited || n.at)}</time></div><div class="nh-text">${n.text ? richText(n.text) : '<span class="muted">(글 없음)</span>'}</div></li>
      ${past.map((h) => `<li class="nh-item"><div class="nh-meta"><time>${when(h.at)}</time><button class="btn sm" data-act="note-revert" data-date="${k}" data-id="${id}" data-i="${h.i}">이 내용으로 되돌리기</button></div><div class="nh-text">${h.text ? richText(h.text) : '<span class="muted">(글 없음)</span>'}</div></li>`).join('') || '<li class="empty">아직 고친 적이 없어요</li>'}
    </ol></div>`, { cls: 'sheet' });
}

function revertNote(k, id, i) {
  const before = noteOf(k, id);
  const h = before?.hist?.[i];
  if (!h) return;
  const snap = structuredClone(before);
  store.editDay(k, (d) => { const n = d.notes.find((x) => x.id === id); if (n) setNoteText(d, n, h.text); });
  S.editingNote = null;
  closeModal();
  render();
  toast('예전 내용으로 되돌렸어요', () => putNoteBack(k, snap));
}

/* 휴지통 창: 모든 날의 지운 메모 (최근에 지운 것부터) */
function trashItems() {
  const out = [];
  for (const d of store.days.values()) for (const n of d.trash || []) out.push({ k: d.date, n });
  return out.sort((a, b) => b.n.del - a.n.del);
}

function openTrash() {
  // 30일 지난 것 먼저 정리 (사진 포함)
  const keep = Date.now() - TRASH_DAYS * 86400000;
  for (const d of [...store.days.values()]) if ((d.trash || []).some((x) => x.del <= keep)) store.editDay(d.date, purgeTrashIn);
  const items = trashItems();
  const left = (del) => Math.max(1, TRASH_DAYS - Math.floor((Date.now() - del) / 86400000));
  const html = () => `<div class="nh">
    <div class="ed-head"><h3>휴지통</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">${I.x}</button></div>
    <p class="muted small">지운 메모는 ${TRASH_DAYS}일 동안 여기 있어요. 되살리면 원래 날짜로 돌아가요.</p>
    <ol class="nh-list">${trashItems().map(({ k, n }) => `<li class="nh-item">
      <div class="nh-meta"><b>${md(k)} (${WD[wdIdx(k)]})</b><time>${hhmm(n.at)}</time><span class="muted small">${left(n.del)}일 남음</span></div>
      <div class="nh-text">${n.text ? richText(n.text) : ''}${n.photos.length ? `<span class="muted small"> · 사진 ${n.photos.length}장</span>` : ''}</div>
      <div class="row"><span class="grow"></span><button class="btn sm danger-text" data-act="trash-purge" data-date="${k}" data-id="${n.id}">완전히 지우기</button><button class="btn sm primary" data-act="trash-restore" data-date="${k}" data-id="${n.id}">되살리기</button></div>
    </li>`).join('') || '<li class="empty">휴지통이 비어 있어요</li>'}</ol></div>`;
  const wrap = openModal(html(), { cls: 'sheet' });
  modal.refresh = () => { if (wrap.isConnected) wrap.querySelector('.modal-card').innerHTML = html(); };
  return items.length;
}

function restoreNote(k, id) {
  store.editDay(k, (d) => {
    const n = d.trash.find((x) => x.id === id);
    if (!n) return;
    d.trash = d.trash.filter((x) => x !== n);
    const { del, ...note } = n;
    d.notes = [...d.notes.filter((x) => x.id !== id), note];
  });
  render();
  modal?.refresh?.();
  toast(`${md(k)} 메모를 되살렸어요`);
}

function purgeNote(k, id) {
  if (!confirm('이 메모를 완전히 지울까요? 다시 되살릴 수 없어요.')) return;
  store.editDay(k, (d) => {
    const n = d.trash.find((x) => x.id === id);
    if (!n) return;
    n.photos.forEach((pid) => store.deletePhoto(pid));
    d.trash = d.trash.filter((x) => x !== n);
  });
  modal?.refresh?.();
}

function scrollToNow() {
  requestAnimationFrame(() => {
    const col = $view.querySelector('.col-schedule .tg-col');
    if (!col) return;
    const m = S.date === todayKey() ? clamp(nowMin() - 60, H0 * 60, H1 * 60) : 8 * 60;
    const r = col.getBoundingClientRect();
    const y = window.scrollY + r.top + ((m - H0 * 60) / TOTAL) * r.height - 130;
    window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
  });
}

async function doInstall() {
  if (!deferredInstall) { openSettings(); return; }
  deferredInstall.prompt();
  try { await deferredInstall.userChoice; } catch { /* 무시 */ }
  deferredInstall = null;
  render();
}

async function signIn() {
  if (!store.cloud) { toast('연동 준비 중이에요. 잠시 후 다시 눌러 주세요'); return; }
  try {
    await store.cloud.signIn();
    closeModal();
    toast('로그인했어요 · 이제 모든 기기가 연결돼요');
  } catch (e) {
    console.error(e);
    toast(friendlyError(e.code || e.message));
  }
}

async function signOut() {
  if (!confirm('로그아웃할까요? (기록은 클라우드에 그대로 남아요)')) return;
  await store.cloud?.signOut();
  closeModal();
  toast('로그아웃했어요');
}

async function exportData() {
  toast('백업 파일 만드는 중…');
  const data = await store.exportAll();
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `planner-backup-${todayKey()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast('백업 파일을 내려받았어요');
}

async function importData(file) {
  try {
    const n = await store.importAll(JSON.parse(await file.text()));
    closeModal();
    render();
    toast(`${n}일치 기록을 불러왔어요`);
  } catch (e) {
    toast(e.message || '불러오지 못했어요');
  }
}

function openFab() {
  openModal(`<div class="fab-sheet">
    <button data-act="fab-memo">${I.memo}<span>메모 쓰기</span></button>
    <button data-act="fab-cam">${I.cam}<span>사진 찍기</span></button>
    <button data-act="fab-event">${I.cal}<span>일정 추가</span></button>
    <button data-act="fab-task">${I.check}<span>할 일 추가</span></button>
  </div>`, { cls: 'sheet' });
}

function onClick(e) {
  const a = e.target.closest('[data-act]');
  if (!a) return;
  const act = a.dataset.act;
  const k = a.dataset.date || (S.view === 'calendar' ? S.cal.sel : S.date);
  switch (act) {
    case 'go': go(a.dataset.view); break;
    case 'settings': openSettings(); break;
    case 'day-move': changeDay(+a.dataset.n); break;
    case 'day-today': { const n = dayDiff(S.date, todayKey()); S.date = todayKey(); resetDayUI(); render(); animate(n); break; }
    case 'goto-day':
      if (a.dataset.date !== S.date) {
        const n = dayDiff(S.date, a.dataset.date);
        S.date = a.dataset.date;
        resetDayUI();
        render();
        animate(n);
      }
      break;
    case 'pane': S.pane = a.dataset.pane; render(); if (S.pane === 'schedule') scrollToNow(); break;
    case 'pri-more': S.showAllPri = true; render({ focus: '[data-bind="pri"][data-i="5"]' }); break;
    case 'pri-mark': markPri(a, k); break;
    case 'memo-more': S.memoDays += 14; render(); break;
    case 'task-toggle': toggleTask(a, k); break;
    case 'task-del': store.editDay(k, (d) => { d.tasks = d.tasks.filter((t) => t.id !== a.dataset.id); }); render(); break;
    case 'carry': carry(k); break;
    case 'carry-dismiss': store.editDay(k, (d) => { d.carryDismissed = true; }); render(); break;
    case 'install': doInstall(); break;
    case 'install-dismiss': localStorage.setItem('installDismissed', '1'); render(); break;
    case 'login-later': sessionStorage.setItem('loginLater', '1'); render(); break;
    case 'browser-hint-off': sessionStorage.setItem('browserHintOff', '1'); render(); break;
    case 'pen-toggle':
      S.pen = !S.pen;
      localStorage.setItem('penMode', S.pen ? '1' : '0');
      flushInk();
      if (S.pen && isPhone()) S.pane = 'schedule';
      render();
      if (S.pen) toast('펜으로 자유롭게 쓰세요 · 펜 버튼 누르고 문지르면 지우개');
      break;
    case 'memo-search':
      S.memoSearch = !S.memoSearch;
      if (!S.memoSearch) S.memoQ = '';
      if (S.memoSearch && isPhone()) S.pane = 'memo';
      S.memoHit = 0;
      render(S.memoSearch ? { focus: '[data-msearch]' } : {});
      break;
    case 'mhit': S.memoHit += +a.dataset.n; memoHits(true); break;
    case 'full-toggle': setFull(!S.full); break;
    case 'zoom':
      S.fullHour = clamp(S.fullHour + 16 * +a.dataset.n, 48, 176);
      localStorage.setItem('fullHour', String(S.fullHour));
      render();
      break;
    case 'ink-color': INK.color = a.dataset.c; INK.eraser = false; localStorage.setItem('inkColor', INK.color); updatePenBar(); break;
    case 'ink-wstep': setInkLevel(inkLevel() + +a.dataset.n); break;
    case 'ink-eraser': INK.eraser = !INK.eraser; updatePenBar(); break;
    case 'ink-undo': inkUndo(); break;
    case 'ink-clear': inkClear(); break;
    case 'memo-save': saveMemo(k, a.closest('.memo-box')?.querySelector('textarea')); break;
    case 'photo':
      S.photoTarget = { date: k, noteId: a.dataset.note || null };
      document.getElementById(a.dataset.src === 'cam' ? 'fileCam' : 'filePick').click();
      break;
    case 'photo-open': openPhoto(a.dataset.id, k, a.dataset.note); break;
    case 'photo-del': deletePhoto(a.dataset.id, k, a.dataset.note); break;
    case 'note-edit': S.editingNote = { date: k, id: a.dataset.id }; render({ focus: '[data-note-edit]' }); break;
    case 'note-cancel': S.editingNote = null; render(); break;
    case 'note-update': updateNote(k, a.dataset.id, a.closest('.note')?.querySelector('[data-note-edit]')); break;
    case 'note-del': deleteNote(k, a.dataset.id); break; // 휴지통으로 (되돌리기 가능)
    case 'note-hist': openNoteHistory(k, a.dataset.id); break;
    case 'note-revert': revertNote(k, a.dataset.id, +a.dataset.i); break;
    case 'trash-open': openTrash(); break;
    case 'trash-restore': restoreNote(k, a.dataset.id); break;
    case 'trash-purge': purgeNote(k, a.dataset.id); break;
    case 'new-event': openEventEditor({ date: k }); break;
    case 'edit-event':
      if (a.dataset.id.startsWith('g:')) openExtEvent(a.dataset.id, a.dataset.date);
      else openEventEditor({ id: a.dataset.id, date: a.dataset.date });
      break;
    case 'gcal-copy': copyGcalCode(); break;
    case 'gcal-connect': connectGcal(); break;
    case 'gcal-refresh': gcal.refresh().then((ok) => { toast(ok ? `캘린더를 새로 받았어요 · 일정 ${gcal.count}개` : gcalErrorText(gcal.error)); if (modal?.el.querySelector('.st')) openSettings(); }); break;
    case 'gcal-off':
      if (confirm('캘린더 연결을 끊을까요? (플래너에 적은 내용은 그대로예요)')) { store.saveSettings({ gcal: null }); closeModal(); toast('캘린더 연결을 끊었어요'); }
      break;
    case 'ev-del': deleteEventFlow(a.dataset.id, a.dataset.date); break;
    case 'ev-del-one': store.skipOccurrence(a.dataset.id, a.dataset.date); closeModal(); render(); toast('그날 일정만 지웠어요'); break;
    case 'ev-del-all': store.deleteEvent(a.dataset.id); closeModal(); render(); toast('반복 일정을 모두 지웠어요'); break;
    case 'cal-move': calMove(+a.dataset.n); break;
    case 'cal-today': S.cal.anchor = S.cal.sel = todayKey(); S.cal.scrolled = false; render(); break;
    case 'cal-mode':
      S.cal.mode = a.dataset.mode;
      localStorage.setItem('calMode', S.cal.mode);
      S.cal.anchor = S.cal.sel;
      S.cal.scrolled = false;
      render();
      break;
    case 'pick-day':
      if (S.view === 'calendar') {
        S.cal.sel = a.dataset.date;
        render();
        if (isPhone()) openDaySheet(a.dataset.date); // 핸드폰: 그날 일정이 아래에서 올라옴
      }
      break;
    case 'open-day': openDay(a.dataset.date); break;
    case 'rec-filter': S.rec.filter = a.dataset.f; S.rec.limit = 20; render(); break;
    case 'rec-more': S.rec.limit += 20; render(); break;
    case 'modal-close': closeModal(); break;
    case 'fab': openFab(); break;
    case 'fab-memo': closeModal(); S.pane = 'memo'; render(); focusEl($view.querySelector('[data-memo]')); break;
    case 'fab-cam': closeModal(); S.photoTarget = { date: S.date }; document.getElementById('fileCam').click(); break;
    case 'fab-event': openEventEditor({ date: S.date }); break;
    case 'fab-task': closeModal(); S.pane = 'tasks'; render(); focusEl($view.querySelector('[data-form="task-new"] input')); break;
    case 'sign-in': signIn(); break;
    case 'sign-out': signOut(); break;
    case 'export': exportData(); break;
    case 'import': document.getElementById('fileImport').click(); break;
    case 'slot-cancel': a.closest('.slot-input')?.remove(); break;
    case 'slot-more': slotMore(a.closest('.slot-input')); break;
    default: break;
  }
}

function onInput(e) {
  const el = e.target;
  if (el.matches?.('[data-msearch]')) { memoSearchInput(el.value); return; }
  if (el.matches?.('[data-ink-w]')) { setInkLevel(+el.value); return; }
  if (el.dataset.memo) { setDraft(el.dataset.memo, el.value); autoGrow(el); return; }
  if (el.matches('[data-note-edit]')) { autoGrow(el); return; }
  const b = el.dataset.bind;
  if (!b) return;
  const k = el.dataset.date || S.date;
  if (b === 'goal') store.editDay(k, (d) => { d.goal = el.value; });
  else if (b === 'pri') {
    const i = +el.dataset.i;
    const filled = !!el.value.trim();
    store.editDay(k, (d) => {
      d.priorities[i].text = el.value;
      if (!filled) { d.priorities[i].done = false; d.priorities[i].missed = false; }
    });
    const li = el.closest('.pri');
    li?.querySelectorAll('.mk').forEach((btn) => {
      btn.disabled = !filled;
      if (!filled) btn.classList.remove('on');
    });
    if (li && !filled) li.classList.remove('done', 'miss');
  } else if (b === 'task') {
    store.editDay(k, (d) => { const t = d.tasks.find((x) => x.id === el.dataset.id); if (t) t.text = el.value; });
  } else if (b === 'rec-q') {
    S.rec.q = el.value;
    S.rec.limit = 20;
    const list = document.getElementById('recList');
    if (list) { list.innerHTML = recListHTML(); hydratePhotos(list); }
    return;
  }
  updateCounts();
}

// Enter 키: 한글 입력 중(조합 중)에 누른 Enter도 한 번만 처리
function isEnterField(el) {
  return el.matches?.('[data-bind="goal"], [data-bind="pri"], [data-bind="task"], [data-form="task-new"] input, .slot-input input, .qadd input');
}

function doEnter(el) {
  if (!el.isConnected) return;
  const b = el.dataset.bind;
  if (el.closest('[data-form="task-new"]')) { addTask(el.closest('form')); return; }
  if (el.closest('.qadd')) { addQuick(el.closest('form')); return; }
  if (el.closest('.slot-input')) { createFromSlot(el.closest('.slot-input')); return; }
  if (b === 'goal') { focusEl($view.querySelector('[data-bind="pri"][data-i="0"]')); return; }
  if (b === 'task') { focusEl($view.querySelector('[data-form="task-new"] input')); return; }
  if (b === 'pri') {
    const i = +el.dataset.i;
    if (i >= 9) { focusEl($view.querySelector('[data-form="task-new"] input')); return; }
    const next = $view.querySelector(`[data-bind="pri"][data-i="${i + 1}"]`);
    if (next && next.offsetParent === null) {
      S.showAllPri = true;
      render({ focus: `[data-bind="pri"][data-i="${i + 1}"]` });
    } else focusEl(next);
  }
}

function onKeydown(e) {
  const el = e.target;
  if (e.key === 'Escape' && el.closest?.('.slot-input')) { el.closest('.slot-input').remove(); return; }
  if (el.matches?.('[data-msearch]') && e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    S.memoHit += e.shiftKey ? -1 : 1; // Enter 다음, Shift+Enter 이전
    memoHits(true);
    return;
  }
  if (e.key === 'Enter' && !e.shiftKey && isEnterField(el)) {
    if (e.isComposing || e.keyCode === 229) {
      // 한글 조합 중 Enter: 조합이 끝나면 처리 (조합 끝 신호가 안 오는 키보드는 잠시 뒤 처리)
      composeEnter = el;
      clearTimeout(composeTimer);
      composeTimer = setTimeout(() => {
        if (composeEnter !== el) return;
        composeEnter = null;
        composeDoneAt = Date.now();
        doEnter(el);
      }, 250);
      return;
    }
    e.preventDefault();
    if (Date.now() - composeDoneAt < 120) return; // 조합 끝나며 이미 처리됨
    doEnter(el);
    return;
  }
  if (e.isComposing) return;
  const b = el.dataset?.bind;
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    if (el.dataset?.memo) { e.preventDefault(); saveMemo(el.dataset.memo, el); }
    else if (el.matches?.('[data-note-edit]') && S.editingNote) { e.preventDefault(); updateNote(S.editingNote.date, S.editingNote.id, el); }
  } else if (e.key === 'Backspace' && b === 'task' && !el.value) {
    e.preventDefault();
    const k = el.dataset.date || S.date;
    const id = el.dataset.id;
    const li = el.closest('.task');
    const prev = li.previousElementSibling?.querySelector('.task-input');
    store.editDay(k, (d) => { d.tasks = d.tasks.filter((t) => t.id !== id); });
    li.remove();
    updateCounts();
    focusEl(prev || $view.querySelector('[data-form="task-new"] input'));
  }
}

function onCompositionEnd(e) {
  if (composeEnter && composeEnter === e.target) {
    const el = composeEnter;
    composeEnter = null;
    clearTimeout(composeTimer);
    composeDoneAt = Date.now();
    setTimeout(() => doEnter(el), 0);
  }
}

function onSubmit(e) {
  e.preventDefault();
  const f = e.target;
  if (f.dataset.form === 'task-new') addTask(f);
  else if (f.classList.contains('slot-input')) createFromSlot(f);
  else if (f.dataset.form === 'event') saveEventForm(f);
  else if (f.dataset.form === 'qadd') addQuick(f);
}

/* 시간표: 빈 칸 눌러 적기 / 끌어서 옮기기 / 길이 조절 */
function minuteAt(col, y) {
  const r = col.getBoundingClientRect();
  return H0 * 60 + ((y - r.top) / r.height) * TOTAL;
}

function openSlotInput(col, s, e) {
  closeSlotInputs();
  const f = document.createElement('form');
  f.className = 'slot-input';
  f.dataset.date = col.dataset.date;
  f.dataset.s = s;
  f.dataset.e = e;
  f.style.top = pctOf(s);
  f.style.height = pctLen(e - s);
  f.innerHTML = `<div class="si-time">${fromMin(s)} – ${fromMin(e)}</div>
    <input name="t" placeholder="무엇을 하나요? (Enter)" autocomplete="off" enterkeyhint="done">
    <div class="si-act"><button type="button" class="mini" data-act="slot-more">자세히</button><button type="button" class="mini ghost" data-act="slot-cancel">취소</button></div>`;
  col.appendChild(f);
  const inp = f.querySelector('input');
  inp.focus({ preventScroll: true });
  f.addEventListener('focusout', () => setTimeout(() => {
    if (!f.isConnected || f.contains(document.activeElement)) return;
    if (inp.value.trim()) createFromSlot(f, pointerDown);
    else f.remove();
  }, 120));
}

function closeSlotInputs() {
  $view.querySelectorAll('.slot-input').forEach((f) => {
    if (f.querySelector('input')?.value.trim()) createFromSlot(f, true);
    else f.remove();
  });
}

function createFromSlot(f, noRender) {
  if (!f.isConnected) return;
  const title = f.querySelector('input').value.trim();
  f.remove();
  if (!title) return;
  store.saveEvent({ title, date: f.dataset.date, start: fromMin(+f.dataset.s), end: fromMin(+f.dataset.e), color: S.lastColor, repeat: 'none' });
  if (noRender) pendingRender = true;
  else { render(); toast('일정을 적었어요'); }
}

function slotMore(f) {
  if (!f) return;
  const o = { date: f.dataset.date, start: fromMin(+f.dataset.s), end: fromMin(+f.dataset.e), title: f.querySelector('input').value.trim() };
  f.remove();
  openEventEditor(o);
}

// 손가락으로 톡 누르면 브라우저가 떼는 순간 뒤에 '클릭'을 한 번 더 보냄.
// 그 클릭이 방금 연 입력칸·창을 건드리지 않게, 클릭이 끝난 다음에 엶.
function afterTap(pointerType, fn) {
  if (pointerType === 'mouse') { fn(); return; }
  let done = false;
  let timer = null;
  const run = () => {
    if (done) return;
    done = true;
    removeEventListener('click', onClk, true);
    clearTimeout(timer);
    fn();
  };
  const onClk = () => setTimeout(run, 0);
  addEventListener('click', onClk, true);
  timer = setTimeout(run, 450);
}

/* ---------------- 시간표 펜 필기 (S펜) ----------------
   펜 모드: 펜(또는 마우스)으로 시간표 전체에 자유롭게 쓰기, 손가락은 화면 이동.
   좌표는 칸 크기에 대한 비율(0~1)로 저장 → 노트북·패드·핸드폰 어디서 봐도 같은 시간 위치에 보임 */
const INK_COLORS = ['#1f2329', '#3f5fa8', '#d0453f'];
const INK = {
  date: null, backend: null, unsub: null, strokes: [], ops: [],
  color: localStorage.getItem('inkColor') || INK_COLORS[0],
  width: +localStorage.getItem('inkWidth') || 2.4, // 펜 굵기 (칸 너비 400px 기준 px)
  eraser: false,
  finger: localStorage.getItem('inkFinger') === '1',
  canvas: null, ctx: null, W: 0, H: 0, cur: null, saveTimer: null, lastPen: 0, fling: 0,
};

function penBarHTML() {
  return `<div class="pen-bar">
    ${INK_COLORS.map((c) => `<button class="pen-c ${!INK.eraser && INK.color === c ? 'on' : ''}" style="--pc:${c}" data-act="ink-color" data-c="${c}" aria-label="펜 색"></button>`).join('')}
    <span class="pen-sep"></span>
    <span class="pen-wbox">굵기<button class="icon-btn sm" data-act="ink-wstep" data-n="-1" aria-label="얇게">－</button><input type="range" min="1" max="30" step="1" value="${inkLevel()}" data-ink-w aria-label="펜 굵기 1~30"><button class="icon-btn sm" data-act="ink-wstep" data-n="1" aria-label="굵게">＋</button><b class="ink-wv">${inkLevel()}</b><span class="ink-wdot-box"><i class="ink-wdot"></i></span></span>
    <span class="pen-sep"></span>
    <button class="tool ${INK.eraser ? 'on' : ''}" data-act="ink-eraser">지우개</button>
    <button class="tool" data-act="ink-undo">되돌리기</button>
    <button class="tool" data-act="ink-clear">모두 지우기</button>
    <label class="ck small"><input type="checkbox" data-ink-finger ${INK.finger ? 'checked' : ''}>손가락으로도 쓰기</label>
    <span class="grow"></span>
    <button class="btn sm primary" data-act="pen-toggle">완료</button>
  </div>`;
}

// 펜 움직임: 지원하면 화면 그리기 주기를 기다리지 않는 pointerrawupdate로 더 빨리 받음
const MOVE_EVT = 'onpointerrawupdate' in window ? 'pointerrawupdate' : 'pointermove';

// 굵기 1~30 (1 = 아주 얇게)
const inkLevel = () => clamp(Math.round(INK.width * 2), 1, 30);
function setInkLevel(v) {
  v = clamp(Math.round(v) || 1, 1, 30);
  INK.width = v / 2;
  INK.eraser = false;
  localStorage.setItem('inkWidth', String(INK.width));
  const box = $view.querySelector('.pen-wbox');
  if (box) {
    const r = box.querySelector('[data-ink-w]');
    if (+r.value !== v) r.value = v;
    box.querySelector('.ink-wv').textContent = v;
  }
  updatePenBar();
}

function updatePenBar() {
  $view.querySelectorAll('.pen-c').forEach((b) => b.classList.toggle('on', !INK.eraser && b.dataset.c === INK.color));
  const dot = $view.querySelector('.ink-wdot');
  if (dot) { // 실제 그려질 굵기를 점으로 미리 보기
    const px = clamp((INK.width * (INK.W || 400)) / 400, 1, 26);
    dot.style.width = dot.style.height = `${px}px`;
    dot.style.background = INK.color;
  }
  $view.querySelectorAll('.pen-w').forEach((b) => {
    b.classList.toggle('on', !INK.eraser && +b.dataset.w === INK.width);
    const dot = b.querySelector('i');
    if (dot) dot.style.background = INK.color; // 굵기 점도 지금 펜 색으로
  });
  $view.querySelector('[data-act="ink-eraser"]')?.classList.toggle('on', INK.eraser);
}

function parseInk(doc) {
  if (!doc || !Array.isArray(doc.strokes)) return [];
  return doc.strokes.map((s) => {
    const n = String(s.p || '').split(/[ ,]/).map(Number);
    const pts = [];
    const old = s.r !== 1; // 예전 필기(05~24시 범위)는 하루 전체 범위 위치로 옮김
    for (let i = 0; i + 1 < n.length; i += 2) if (Number.isFinite(n[i]) && Number.isFinite(n[i + 1])) pts.push([n[i] / 10000, old ? (300 + (n[i + 1] / 10000) * 1140 - H0 * 60) / TOTAL : n[i + 1] / 10000]);
    return { c: typeof s.c === 'string' ? s.c : INK_COLORS[0], w: +s.w || 2.4, pts };
  }).filter((s) => s.pts.length);
}

const encodeInk = (strokes) => strokes.map((s) => ({
  c: s.c, w: s.w, r: 1, p: s.pts.map(([x, y]) => `${Math.round(x * 10000)},${Math.round(y * 10000)}`).join(' '),
}));

function saveInkNow() {
  clearTimeout(INK.saveTimer);
  INK.saveTimer = null;
  if (INK.date) store.saveInk(INK.date, encodeInk(INK.strokes));
}
function scheduleInkSave() {
  clearTimeout(INK.saveTimer);
  INK.saveTimer = setTimeout(saveInkNow, 600);
}
function flushInk() { if (INK.saveTimer) saveInkNow(); }

function attachInk() {
  const cv = S.view === 'today' ? $view.querySelector('canvas.ink') : null;
  if (!cv) { INK.canvas = null; INK.ctx = null; return; }
  const k = cv.dataset.ink;
  if (INK.date !== k || INK.backend !== store.backend) {
    flushInk();
    INK.unsub?.();
    INK.date = k;
    INK.backend = store.backend;
    INK.strokes = [];
    INK.ops = [];
    INK.unsub = store.watchInk(k, (doc) => {
      if (INK.date !== k || INK.cur || INK.saveTimer) return; // 지금 쓰는 중이면 덮어쓰지 않음
      INK.strokes = parseInk(doc);
      drawInk();
    });
  }
  INK.canvas = cv;
  // 저지연 그리기: 화면에 바로 반영 (펜이 빠릿하게)
  INK.ctx = cv.getContext('2d', { desynchronized: true }) || cv.getContext('2d');
  sizeInk();
  drawInk();
  if (S.pen) updatePenBar(); // 굵기 미리보기 점 크기 맞추기
  cv.addEventListener('pointerdown', inkDown);
}

function sizeInk() {
  const cv = INK.canvas;
  if (!cv || !INK.ctx) return;
  const r = cv.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(r.width * dpr));
  const h = Math.max(1, Math.round(r.height * dpr));
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  INK.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  INK.W = r.width;
  INK.H = r.height;
}

function strokePath(ctx, s, W, H) {
  const p = s.pts;
  ctx.strokeStyle = s.c;
  ctx.lineWidth = Math.max(0.35, (s.w * W) / 400);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(p[0][0] * W, p[0][1] * H);
  if (p.length === 1) ctx.lineTo(p[0][0] * W + 0.01, p[0][1] * H + 0.01);
  for (let i = 1; i < p.length - 1; i++) {
    ctx.quadraticCurveTo(p[i][0] * W, p[i][1] * H, ((p[i][0] + p[i + 1][0]) / 2) * W, ((p[i][1] + p[i + 1][1]) / 2) * H);
  }
  if (p.length > 1) ctx.lineTo(p[p.length - 1][0] * W, p[p.length - 1][1] * H);
  ctx.stroke();
}

function drawInk() {
  const { ctx, W, H } = INK;
  if (!ctx || !W) return;
  ctx.clearRect(0, 0, W, H);
  for (const s of INK.strokes) strokePath(ctx, s, W, H);
}

function inkPoint(e) {
  const r = INK.rect || INK.canvas.getBoundingClientRect(); // 쓰는 동안은 위치를 한 번만 재서 빠르게
  return [clamp((e.clientX - r.left) / r.width, 0, 1), clamp((e.clientY - r.top) / r.height, 0, 1)];
}

function eraseAt(pt) {
  const { W, H } = INK;
  const r2 = 12 * 12;
  let hit = false;
  for (let i = INK.strokes.length - 1; i >= 0; i--) {
    const s = INK.strokes[i];
    if (s.pts.some(([x, y]) => ((x - pt[0]) * W) ** 2 + ((y - pt[1]) * H) ** 2 < r2)) {
      INK.cur.removed.push({ s, i });
      INK.strokes.splice(i, 1);
      hit = true;
    }
  }
  if (hit) drawInk();
}

function inkMove(pt) {
  const cur = INK.cur;
  if (!cur) return;
  if (cur.erase) { eraseAt(pt); return; }
  const last = cur.pts[cur.pts.length - 1];
  if (Math.hypot((pt[0] - last[0]) * INK.W, (pt[1] - last[1]) * INK.H) < 0.5) return;
  cur.pts.push(pt);
  const ctx = INK.ctx;
  ctx.strokeStyle = cur.c;
  ctx.lineWidth = Math.max(0.35, (cur.w * INK.W) / 400);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(last[0] * INK.W, last[1] * INK.H);
  ctx.lineTo(pt[0] * INK.W, pt[1] * INK.H);
  ctx.stroke();
}

function inkEnd() {
  const cur = INK.cur;
  INK.cur = null;
  if (!cur) return;
  if (cur.erase) {
    if (cur.removed.length) { INK.ops.push({ t: 'erase', items: cur.removed }); scheduleInkSave(); }
    return;
  }
  INK.strokes.push(cur);
  INK.ops.push({ t: 'add', s: cur });
  drawInk();
  scheduleInkSave();
}

// 전체 보기일 때는 시간표 칸 자체가, 아니면 화면 전체가 스크롤됨
const scrollTarget = () => (S.full && $view.querySelector('.col-schedule')) || window;

// 손가락으로 화면 내리기 (펜 모드에서는 필기 칸이 터치를 받으므로 직접 스크롤)
function fingerScroll(e) {
  cancelAnimationFrame(INK.fling);
  let lastY = e.clientY;
  let lastT = performance.now();
  let v = 0;
  const move = (m) => {
    if (m.pointerId !== e.pointerId) return;
    const now = performance.now();
    const dy = lastY - m.clientY;
    v = dy / Math.max(1, now - lastT);
    lastY = m.clientY;
    lastT = now;
    scrollTarget().scrollBy(0, dy);
  };
  const cleanup = () => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    removeEventListener('pointercancel', up);
  };
  const up = (u) => {
    if (u.pointerId !== e.pointerId) return;
    cleanup();
    let vel = v * 16;
    const step = () => {
      if (Math.abs(vel) < 0.5) return;
      scrollTarget().scrollBy(0, vel);
      vel *= 0.94;
      INK.fling = requestAnimationFrame(step);
    };
    INK.fling = requestAnimationFrame(step);
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
  addEventListener('pointercancel', up);
}

function inkDown(e) {
  if (!S.pen || !INK.canvas) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const touch = e.pointerType === 'touch';
  if (touch && Date.now() - INK.lastPen < 700) { e.preventDefault(); return; } // 펜으로 쓰는 중 닿은 손바닥은 무시
  if (touch && !INK.finger) { fingerScroll(e); return; }
  if (e.pointerType === 'pen') INK.lastPen = Date.now();
  e.preventDefault();
  try { INK.canvas.setPointerCapture(e.pointerId); } catch { /* 무시 */ }
  sizeInk();
  INK.rect = INK.canvas.getBoundingClientRect(); // 한 획 동안은 위치 고정
  const pt = inkPoint(e);
  if (INK.eraser || penButton(e)) {
    INK.cur = { erase: true, removed: [] };
    if (inContact(e)) eraseAt(pt);
  } else INK.cur = { c: INK.color, w: INK.width, pts: [pt] };
  const cv = INK.canvas;
  const move = (m) => {
    if (m.pointerId !== e.pointerId || !INK.cur) return;
    if (m.pointerType === 'pen') INK.lastPen = Date.now();
    // 쓰다가 펜 옆 버튼을 누르면 그때부터 지우개
    if (!INK.cur.erase && penButton(m)) {
      const cur = INK.cur;
      if (cur.pts.length > 1) { INK.strokes.push(cur); INK.ops.push({ t: 'add', s: cur }); scheduleInkSave(); }
      INK.cur = { erase: true, removed: [] };
      drawInk();
    }
    if (INK.cur.erase && !inContact(m)) return; // 펜이 화면에서 떠 있을 때는 안 지움
    const list = m.getCoalescedEvents ? m.getCoalescedEvents() : [];
    for (const c of list.length ? list : [m]) inkMove(inkPoint(c));
  };
  const cleanup = () => {
    cv.removeEventListener(MOVE_EVT, move);
    INK.rect = null;
    removeEventListener('pointerup', up);
    removeEventListener('pointercancel', up);
  };
  const up = (u) => {
    if (u.pointerId !== e.pointerId) return;
    cleanup();
    if (e.pointerType === 'pen') INK.lastPen = Date.now();
    inkEnd();
  };
  cv.addEventListener(MOVE_EVT, move);
  addEventListener('pointerup', up);
  addEventListener('pointercancel', up);
}

// S펜 옆 버튼(또는 지우개 끝)을 누른 채 문지르면 지우개
const penButton = (e) => e.pointerType === 'pen' && ((e.buttons & 34) !== 0 || e.button === 2 || e.button === 5);
const inContact = (e) => e.pointerType !== 'pen' || e.pressure > 0 || (e.buttons & 1) === 1;

// 시간표 전체 보기 (핸드폰 뒤로 가기로도 닫힘)
function setFull(on, fromPop = false) {
  if (S.full === on) return;
  S.full = on;
  document.body.classList.toggle('sched-full', on);
  if (on) {
    history.pushState({ full: 1 }, '');
    if (isPhone()) S.pane = 'schedule';
  } else if (!fromPop && history.state?.full) {
    skipPop = true;
    history.back();
  }
  render();
  if (on) {
    requestAnimationFrame(() => {
      const box = $view.querySelector('.col-schedule');
      const col = box?.querySelector('.tg-col');
      if (!box || !col) return;
      const m = S.date === todayKey() ? clamp(nowMin() - 90, H0 * 60, H1 * 60) : 8 * 60;
      box.scrollTop = Math.max(0, col.offsetTop + ((m - H0 * 60) / TOTAL) * col.offsetHeight - 70);
    });
  }
}

function inkUndo() {
  const op = INK.ops.pop();
  if (!op) { toast('되돌릴 게 없어요'); return; }
  if (op.t === 'add') {
    const i = INK.strokes.lastIndexOf(op.s);
    if (i >= 0) INK.strokes.splice(i, 1);
  } else if (op.t === 'erase') {
    op.items.slice().reverse().forEach(({ s, i }) => INK.strokes.splice(Math.min(i, INK.strokes.length), 0, s));
  } else if (op.t === 'clear') {
    INK.strokes = op.all;
  }
  drawInk();
  scheduleInkSave();
}

function inkClear() {
  if (!INK.strokes.length) return;
  if (!confirm('이 날 시간표에 쓴 것을 모두 지울까요? (되돌리기로 살릴 수 있어요)')) return;
  INK.ops.push({ t: 'clear', all: INK.strokes });
  INK.strokes = [];
  drawInk();
  scheduleInkSave();
}

// 끌지 않고 톡 누르기만 받는 일정 (캘린더에서 불러온 일정, 여러 날 일정)
function tapOnly(e, fn) {
  const x0 = e.clientX;
  const y0 = e.clientY;
  let moved = false;
  const move = (m) => { if (Math.hypot(m.clientX - x0, m.clientY - y0) > 8) moved = true; };
  const cleanup = () => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    removeEventListener('pointercancel', cleanup);
  };
  const up = () => {
    cleanup();
    if (!moved) afterTap(e.pointerType, fn);
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
  addEventListener('pointercancel', cleanup);
}

// 일정을 다른 날로 옮기기: 매주 반복이면 요일을 바꾸고, 나머지는 날짜(여러 날이면 끝 날짜도)를 옮김
function shiftEvent(ev, fromK, toK) {
  const delta = dayDiff(fromK, toK);
  if (!delta) return { ...ev };
  if (ev.repeat === 'weekly' || ev.repeat === 'weekdays') {
    const a = wdIdx(fromK);
    const b = wdIdx(toK);
    const days = [...new Set(weekDaysOf(ev).map((d) => (d === a ? b : d)))].sort((x, y) => x - y);
    return { ...ev, repeat: 'weekly', days };
  }
  return { ...ev, date: addDays(ev.date, delta), endDate: addDays(ev.endDate || ev.date, delta) };
}

function onGridPointerDown(e) {
  if (e.button > 0) return;
  if (e.target.closest('canvas.ink')) return; // 펜 모드: 필기 칸이 받음
  const col = e.target.closest('.tg-col');
  if (!col || e.target.closest('.slot-input')) return;
  const evEl = e.target.closest('.ev');
  if (evEl && evEl.dataset.id.startsWith('g:')) tapOnly(e, () => openExtEvent(evEl.dataset.id, evEl.dataset.date));
  else if (evEl && evEl.dataset.multi) tapOnly(e, () => openEventEditor({ id: evEl.dataset.id, date: evEl.dataset.date }));
  else if (evEl) eventGesture(e, evEl, col);
  else slotGesture(e, col);
}

function slotGesture(e, col) {
  const x0 = e.clientX;
  const y0 = e.clientY;
  const date = col.dataset.date;
  const mouse = e.pointerType === 'mouse';
  const m0 = Math.floor(minuteAt(col, y0) / 30) * 30;
  let sel = null;
  let moved = false;
  const move = (ev) => {
    if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > 6) moved = true;
    if (!mouse || !moved) return;
    const mm = minuteAt(col, ev.clientY);
    const s = clamp(Math.min(m0, Math.floor(mm / 30) * 30), H0 * 60, H1 * 60 - 30);
    const en = clamp(Math.max(m0 + 30, Math.ceil(mm / 30) * 30), s + 30, H1 * 60);
    if (!sel) { sel = document.createElement('div'); sel.className = 'sel-rect'; col.appendChild(sel); }
    sel.style.top = pctOf(s);
    sel.style.height = pctLen(en - s);
    sel.dataset.s = s;
    sel.dataset.e = en;
    sel.textContent = `${fromMin(s)} – ${fromMin(en)}`;
  };
  const cleanup = () => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    removeEventListener('pointercancel', cancel);
  };
  const up = () => {
    cleanup();
    const target = () => (col.isConnected ? col : $view.querySelector(`.tg-col[data-date="${date}"]`));
    if (sel) {
      const s = +sel.dataset.s;
      const en = +sel.dataset.e;
      sel.remove();
      if (target()) openSlotInput(target(), s, en);
    } else if (!moved) {
      const s = clamp(m0, H0 * 60, H1 * 60 - 60);
      afterTap(e.pointerType, () => { const t = target(); if (t) openSlotInput(t, s, Math.min(s + 60, H1 * 60)); });
    }
  };
  const cancel = () => { cleanup(); sel?.remove(); };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
  addEventListener('pointercancel', cancel);
}

function eventGesture(e, el, col) {
  const id = el.dataset.id;
  const occ = el.dataset.date;
  const ev = store.events.get(id);
  if (!ev) return;
  const resize = !!e.target.closest('.ev-resize');
  const mouse = e.pointerType === 'mouse';
  const x0 = e.clientX;
  const y0 = e.clientY;
  const s0 = toMin(ev.start);
  const e0 = Math.max(toMin(ev.end), s0 + 15);
  const dur = e0 - s0;
  const cols = [...el.closest('.tg').querySelectorAll('.tg-col')];
  const pxPerMin = col.getBoundingClientRect().height / TOTAL;
  let active = false;
  let moved = false;
  let timer = null;
  let ns = s0;
  let ne = e0;
  let nd = occ;

  const activate = () => {
    active = true;
    dragging = true;
    el.classList.add('dragging');
    el.style.left = '2px';
    el.style.width = 'calc(100% - 4px)';
    if (!mouse) navigator.vibrate?.(12);
  };
  if (!mouse) timer = setTimeout(activate, 350);

  const move = (m) => {
    const dx = m.clientX - x0;
    const dy = m.clientY - y0;
    if (!active) {
      if (mouse) { if (Math.hypot(dx, dy) > 4) activate(); else return; }
      else { if (Math.hypot(dx, dy) > 10) cleanup(); return; }
    }
    moved = true;
    const dmin = Math.round(dy / pxPerMin / 15) * 15;
    if (resize) {
      ne = clamp(e0 + dmin, s0 + 15, H1 * 60);
      el.style.height = pctLen(ne - Math.max(s0, H0 * 60));
    } else {
      ns = clamp(s0 + dmin, 0, 1440 - dur);
      ne = ns + dur;
      el.style.top = pctOf(Math.max(ns, H0 * 60));
      const c = cols.find((x) => { const r = x.getBoundingClientRect(); return m.clientX >= r.left && m.clientX < r.right; });
      if (c && c !== el.parentElement) { c.appendChild(el); nd = c.dataset.date; }
    }
    el.querySelector('.ev-t').textContent = `${fromMin(ns)}–${fromMin(ne)}`;
  };
  const tmove = (t) => { if (active && t.cancelable) t.preventDefault(); };
  const cleanup = () => {
    clearTimeout(timer);
    dragging = false;
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    removeEventListener('pointercancel', cancel);
    removeEventListener('touchmove', tmove);
  };
  const up = () => {
    cleanup();
    if (active && moved) {
      const upd = { ...shiftEvent(ev, occ, nd), start: fromMin(ns), end: fromMin(ne) };
      store.saveEvent(upd);
      render();
      toast(ev.repeat !== 'none' ? '반복 일정 전체가 옮겨졌어요' : `${fromMin(ns)}–${fromMin(ne)}로 옮겼어요`);
    } else {
      el.classList.remove('dragging');
      afterTap(e.pointerType, () => openEventEditor({ id, date: occ }));
    }
  };
  const cancel = () => { cleanup(); if (active) render(); };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
  addEventListener('pointercancel', cancel);
  addEventListener('touchmove', tmove, { passive: false });
}

/* 월 달력: 일정을 다른 날로 끌어 옮기기 (컴퓨터) */
function bindMonthDrag() {
  // 일정 칸 위에서도 그 아래 날짜 칸을 찾음
  const cellAt = (e) => document.elementsFromPoint(e.clientX, e.clientY).find((x) => x.classList?.contains('mo-cell'));
  document.addEventListener('dragstart', (e) => {
    const chip = e.target.closest?.('.mi, .mb');
    if (!chip || chip.dataset.id.startsWith('g:')) return;
    e.dataTransfer.setData('text/plain', JSON.stringify({ id: chip.dataset.id, from: chip.dataset.date }));
    e.dataTransfer.effectAllowed = 'move';
  });
  document.addEventListener('dragover', (e) => {
    const cell = cellAt(e);
    if (!cell) return;
    e.preventDefault();
    $view.querySelectorAll('.mo-cell.drop').forEach((x) => x !== cell && x.classList.remove('drop'));
    cell.classList.add('drop');
  });
  document.addEventListener('drop', (e) => {
    const cell = cellAt(e);
    if (!cell) return;
    e.preventDefault();
    let p;
    try { p = JSON.parse(e.dataTransfer.getData('text/plain')); } catch { return; }
    const ev = store.events.get(p.id);
    if (!ev) return;
    if (dayDiff(p.from, cell.dataset.date)) {
      store.saveEvent(shiftEvent(ev, p.from, cell.dataset.date));
      toast(ev.repeat !== 'none' ? '반복 일정 전체가 옮겨졌어요' : `${md(cell.dataset.date)}로 옮겼어요`);
    }
    render();
  });
  document.addEventListener('dragend', () => $view.querySelectorAll('.mo-cell.drop').forEach((x) => x.classList.remove('drop')));
}

/* 핸드폰: 오늘 화면을 옆으로 밀면 어제/내일 */
function bindSwipe() {
  let sw = null;
  $view.addEventListener('touchstart', (e) => {
    sw = null;
    if (S.view !== 'today' || !isPhone() || e.touches.length !== 1) return;
    if (e.target.closest('input, textarea, .ev, .slot-input, canvas.ink, .pen-bar')) return;
    const t = e.touches[0];
    sw = { x: t.clientX, y: t.clientY, t: Date.now() };
  }, { passive: true });
  $view.addEventListener('touchend', (e) => {
    if (!sw || dragging) { sw = null; return; }
    const t = e.changedTouches[0];
    const dx = t.clientX - sw.x;
    const dy = t.clientY - sw.y;
    const dt = Date.now() - sw.t;
    sw = null;
    if (dt < 600 && Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.8) changeDay(dx < 0 ? 1 : -1);
  }, { passive: true });
}

/* 자정 지나면 새 날로, 지금 시각 줄 움직이기 */
function tick() {
  const t = todayKey();
  if (t !== lastToday) {
    const was = S.date === lastToday;
    if (S.cal.sel === lastToday) S.cal.sel = t;
    lastToday = t;
    if (was) { S.date = t; resetDayUI(); }
    requestRender();
    if (was && S.view === 'today') toast('새로운 하루예요 · 오늘 페이지로 넘어왔어요');
    return;
  }
  const m = nowMin();
  $view.querySelectorAll('.now-line').forEach((l) => {
    l.style.top = pctOf(clamp(m, H0 * 60, H1 * 60));
    l.hidden = m < H0 * 60;
  });
}

function bindEvents() {
  document.addEventListener('click', onClick);
  // 날짜 창(핸드폰)의 메모 칸도 같이 받도록 문서 전체에서
  document.addEventListener('input', onInput);
  document.addEventListener('keydown', onKeydown);
  document.addEventListener('compositionend', onCompositionEnd, true);
  document.addEventListener('submit', onSubmit);
  $view.addEventListener('pointerdown', onGridPointerDown);
  $view.addEventListener('contextmenu', (e) => { if (e.target.closest('.tg')) e.preventDefault(); });
  $view.addEventListener('dblclick', (e) => {
    const c = e.target.closest('.mo-cell, .wk-d');
    if (c && !e.target.closest('.mo-ev')) openDay(c.dataset.date);
  });
  document.addEventListener('pointerdown', () => { pointerDown = true; }, true);
  const release = () => { pointerDown = false; };
  document.addEventListener('pointerup', release, true);
  document.addEventListener('pointercancel', release, true);
  document.addEventListener('focusout', () => setTimeout(() => { if (pendingRender && canRender()) render(); }, 60));
  setInterval(() => { if (pendingRender && canRender()) render(); }, 500);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal) { closeModal(); return; }
    if (e.key === 'Escape' && S.full) { setFull(false); return; }
    if (modal || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.matches?.('input, textarea, select')) return;
    if (S.view === 'today') {
      if (e.key === 'ArrowLeft') changeDay(-1);
      else if (e.key === 'ArrowRight') changeDay(1);
      else if (e.key === 't' || e.key === 'T') { S.date = todayKey(); resetDayUI(); render(); }
    } else if (S.view === 'calendar') {
      if (e.key === 'ArrowLeft') calMove(-1);
      else if (e.key === 'ArrowRight') calMove(1);
    }
  });

  window.addEventListener('popstate', () => {
    if (skipPop) { skipPop = false; return; }
    if (modal) { closeModal(true); return; }
    if (S.full) { setFull(false, true); return; } // 뒤로 가기 = 전체 보기 닫기
    const v = viewFromHash();
    if (v !== S.view) {
      S.view = v;
      if (v === 'calendar') S.cal.scrolled = false;
      render({ resetScroll: true });
    }
  });

  for (const id of ['fileCam', 'filePick']) {
    document.getElementById(id).addEventListener('change', async (e) => {
      const files = [...e.target.files];
      e.target.value = '';
      await handleFiles(files);
    });
  }
  document.getElementById('fileImport').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) await importData(file);
  });

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstall = e;
    if (S.view === 'today') requestRender();
  });
  window.addEventListener('appinstalled', () => {
    deferredInstall = null;
    toast('설치됐어요! 홈 화면에서 열어 보세요');
    requestRender();
  });

  setInterval(tick, 30000);
  document.addEventListener('visibilitychange', () => { if (document.hidden) { flushInk(); store.flushAll(); } else tick(); });
  window.addEventListener('pagehide', () => { flushInk(); store.flushAll(); });
  document.addEventListener('change', (e) => {
    if (e.target.matches?.('[data-ink-finger]')) {
      INK.finger = e.target.checked;
      localStorage.setItem('inkFinger', INK.finger ? '1' : '0');
    }
  });
  let lastPhone = isPhone();
  window.addEventListener('resize', () => {
    if (isPhone() !== lastPhone) { lastPhone = isPhone(); requestRender(); }
    else if (INK.canvas) { sizeInk(); drawInk(); } // 패드를 돌렸을 때 필기 다시 맞추기
  });

  bindMonthDrag();
  bindSwipe();
}

/* 미리보기용 예시 데이터 (주소 끝에 ?demo 를 붙였을 때만, 따로 저장) */
async function seedDemo() {
  const t = todayKey();
  const ws = startOfWeek(t);
  const ago = (min) => Date.now() - min * 60000;
  store.editDay(t, (d) => {
    d.goal = '작은 것부터 끝까지';
    d.priorities[0] = { text: '데이터 시각화 과제 제출', done: true };
    d.priorities[1] = { text: '발표 자료 10장 만들기', done: false };
    d.priorities[2] = { text: '운동 30분', done: false };
    d.tasks = [{ id: uid(), text: '도서관 책 반납', done: false }, { id: uid(), text: '택배 찾기', done: true }];
    d.notes = [
      { id: uid(), text: '교수님 피드백: 그래프 축 이름 꼭 넣기', at: ago(90), photos: [] },
      { id: uid(), text: '팀 회의 자료 링크 https://example.com', at: ago(12), photos: [] },
    ];
  });
  store.editDay(addDays(t, -1), (d) => {
    d.priorities[0] = { text: '은행 서류 준비', done: false };
    d.priorities[1] = { text: '리포트 초안', done: true };
    d.priorities[2] = { text: '헬스 가기', done: false, missed: true };
    d.notes = [{ id: uid(), text: '어제 적은 메모 예시', at: ago(60 * 26), photos: [] }];
  });
  store.editDay(addDays(t, 1), (d) => { d.priorities[0] = { text: '면접 준비', done: false }; });
  const mk = (o) => store.saveEvent({ repeat: 'none', color: 'blue', ...o });
  mk({ title: '비즈니스 데이터 시각화', date: ws, start: '10:30', end: '12:00', repeat: 'weekly' });
  mk({ title: '경영전략', date: addDays(ws, 2), start: '13:00', end: '14:30', repeat: 'weekly', color: 'purple' });
  mk({ title: '헬스', date: ws, start: '07:00', end: '08:00', repeat: 'weekdays', color: 'green' });
  mk({ title: '팀 회의', date: t, start: '15:00', end: '16:00', color: 'pink' });
  mk({ title: '스터디', date: t, start: '15:30', end: '17:00', color: 'purple' });
  mk({ title: '알바', date: addDays(ws, 5), start: '18:00', end: '22:00', repeat: 'weekly', color: 'yellow' });
  mk({ title: '중간 발표', date: addDays(t, 2), allDay: true, color: 'pink' });
  await store.flushAll();
}

/* ---------------- 자동 업데이트 ----------------
   새 버전을 올리면(version.json 숫자 변경) 핸드폰·패드·노트북의 앱이
   - 앱을 새로 열 때: 바로 새 버전으로 열림 (sw.js가 항상 최신 파일을 먼저 받아 옴)
   - 켜 둔 채 다시 화면에 돌아올 때: 저장을 마치고 스스로 새로고침
   - 쓰는 도중이면: 위에 '업데이트' 버튼만 띄우고 기다림 */
async function latestVersion() {
  try {
    const r = await fetch('version.json', { cache: 'no-store' });
    if (!r.ok) return null;
    return (await r.json()).version || null;
  } catch {
    return null;
  }
}

async function applyUpdate(v) {
  await Promise.race([store.flushAll(), new Promise((r) => setTimeout(r, 1500))]);
  try { sessionStorage.setItem('updatedTo', v); } catch { /* 무시 */ }
  location.reload();
}

async function checkUpdate(auto) {
  const v = await latestVersion();
  if (!v) return;
  if (!runningVersion) { runningVersion = v; return; }
  if (v === runningVersion) return;
  if (auto && canRender() && !modal) { applyUpdate(v); return; }
  const bar = document.getElementById('updateBar');
  bar.hidden = false;
  bar.querySelector('button').onclick = () => applyUpdate(v);
}

/* ---------------- 시작 ---------------- */
async function boot() {
  const demo = new URLSearchParams(location.search).has('demo');
  const local = new LocalBackend(demo ? 'daily-planner-demo' : 'daily-planner');
  await local.open();
  await store.start(local);
  if (demo && !store.days.size && !store.events.size) await seedDemo();
  if (demo) window.__planner = { store, S, render, gcal, INK };
  // 캘린더 연결 정보는 클라우드 설정에 있어서 모든 기기에 같이 적용됨
  gcal.onChange = () => requestRender();
  gcal.configure(store.settings.gcal || {});
  store.on((type) => { if (type === 'settings') gcal.configure(store.settings.gcal || {}); });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && gcal.on && Date.now() - gcal.fetchedAt > STALE_MS) gcal.refresh();
  });
  document.addEventListener('change', (e) => {
    if (!e.target.matches?.('[data-gcal-cal]')) return;
    const hidden = [...document.querySelectorAll('[data-gcal-cal]')].filter((x) => !x.checked).map((x) => x.dataset.gcalCal);
    store.saveSettings({ gcal: { ...(store.settings.gcal || {}), hidden } });
  });
  store.on((type) => {
    if (type === 'data') requestRender();
    else if (type === 'status') {
      renderStatus();
      // 로그인·로그아웃·오류가 바뀌면 화면 안내도 다시 그림
      const s = store.status;
      const sig = `${s.mode}|${s.hasConfig}|${s.user?.email || ''}|${s.error}`;
      if (sig !== lastStatusSig) { lastStatusSig = sig; requestRender(); }
    }
  });
  S.view = viewFromHash();
  bindEvents();
  render({ resetScroll: true });

  if (firebaseConfig && !demo) {
    store.setStatus({ hasConfig: true });
    try {
      const { createCloud } = await import('./cloud.js');
      await store.connectCloud(await createCloud(firebaseConfig));
    } catch (e) {
      console.error(e);
      store.setStatus({ error: '연동 서버에 연결하지 못했어요 (인터넷 확인)' });
    }
  }
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn(e));
  }

  await checkUpdate(false);
  try {
    const up = sessionStorage.getItem('updatedTo');
    if (up) { sessionStorage.removeItem('updatedTo'); toast(`새 버전(v${up})으로 업데이트됐어요`); }
  } catch { /* 무시 */ }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUpdate(true); });
  setInterval(() => checkUpdate(false), 20 * 60 * 1000);
}

boot().catch((e) => {
  console.error(e);
  $view.innerHTML = `<div class="empty-big">앱을 여는 중 문제가 생겼어요.<br><small>${esc(e.message || e)}</small></div>`;
});
