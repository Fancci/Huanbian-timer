/* ============================================================
 * 环辩计时 · 核心逻辑
 * 原生 JS 实现：计时引擎 / Web Audio 合成提示音 / 双边计时 /
 * 副计时 / 环节编辑 / localStorage 持久化
 * ============================================================ */
'use strict';

/* ---------- 工具 ---------- */
function $(sel) { return document.querySelector(sel); }
function $$(sel) { return Array.from(document.querySelectorAll(sel)); }
function nowSec() { return Date.now() / 1000; }
function escHtml(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

/* 秒 -> m:ss（向上取整，用于倒计时剩余） */
function fmtCeil(s) {
  const v = Math.max(0, Math.ceil(s));
  return String(Math.floor(v / 60)).padStart(2, '0') + ':' + String(v % 60).padStart(2, '0');
}
/* 秒 -> m:ss（向下取整，用于正计时/副计时） */
function fmtFloor(s) {
  const v = Math.max(0, Math.floor(s));
  return String(Math.floor(v / 60)).padStart(2, '0') + ':' + String(v % 60).padStart(2, '0');
}
/* 保护时间显示 */
function fmtOvertime(s) { return '+' + fmtFloor(s); }

/* 时长解析：支持 "3:00" 或 "180"（秒） */
function parseDur(str) {
  const s = String(str).trim();
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  const m = s.match(/^(\d+):([0-5]?\d)$/);
  if (m) return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  return NaN;
}

/* ---------- 提示音（Web Audio 实时合成，原创） ---------- */
let audioCtx = null;

function ensureCtx() {
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) audioCtx = new AC();
  }
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}

/* 合成单音：freq 频率 / dur 时长 / type 波形 / vol 音量 / delay 延迟 */
function beep(freq, dur, type, vol, delay) {
  const ctx = ensureCtx();
  if (!ctx) return;
  const t0 = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(Math.max(0.001, vol), t0);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
}

/* 短铃：高频短促两声（每秒提醒） */
function shortRing() {
  if (!state.sound.enabled) return;
  const v = state.sound.volume;
  beep(880, 0.1, 'sine', v, 0);
  beep(1318, 0.16, 'sine', v, 0.15);
}

/* 长铃：低频长鸣一声（到时） */
function longRing() {
  if (!state.sound.enabled) return;
  const v = state.sound.volume;
  beep(523, 0.5, 'sine', v, 0);
  beep(392, 0.55, 'sine', v, 0.55);
}

/* 试音：短铃 + 长铃（忽略开关，方便测音量） */
function testRing() {
  ensureCtx();
  const v = state.sound.volume;
  beep(880, 0.1, 'sine', v, 0);
  beep(1318, 0.16, 'sine', v, 0.15);
  beep(523, 0.5, 'sine', v, 0.7);
  beep(392, 0.55, 'sine', v, 1.25);
}

function vibrate() {
  if (navigator.vibrate) {
    try { navigator.vibrate([180, 90, 180]); } catch (e) { /* 忽略 */ }
  }
}

/* ---------- 状态 ---------- */
const state = {
  view: 'home',
  teams: { pro: '', con: '', proPlayers: '', conPlayers: '' },
  sound: { enabled: true, volume: 0.8 },
  formatId: null,
  segments: [],
  idx: 0,
  running: false,
  tickId: null,
  /* 单计时通道 */
  startTs: 0, tStart: 0, t: 0,          /* t = 环节流逝秒 */
  subStartT: 0, subStartTs: 0, subT: 0, /* 副计时（接质）累计：subStartT=累计基准值, subStartTs=走动时间戳 */
  lastSec: null,                        /* 上次 tick 的剩余整秒 */
  /* 双边计时通道 */
  dual: {
    proT: 0, conT: 0, active: 'pro',
    startTs: 0, proStartT: 0, conStartT: 0,
    lastProSec: null, lastConSec: null,
  },
  markDone: {},
  markTimer: null,
  /* 计时统计 */
  history: [],           /* 每个环节的计时统计记录 */
  recordActive: false,   /* 当前是否有一个正在计时、需要归档的环节 */
  importSource: 'home',  /* 导入赛制弹窗来源：home | dialog */
};

/* ---------- 持久化 ---------- */
function saveTeams() {
  localStorage.setItem('hb_teams', JSON.stringify(state.teams));
}
function saveSound() {
  localStorage.setItem('hb_sound', JSON.stringify(state.sound));
}

function loadSettings() {
  try {
    const t = JSON.parse(localStorage.getItem('hb_teams') || 'null');
    if (t && typeof t === 'object') Object.assign(state.teams, t);
  } catch (e) { /* 忽略损坏数据 */ }
  try {
    const s = JSON.parse(localStorage.getItem('hb_sound') || 'null');
    if (s && typeof s === 'object') Object.assign(state.sound, s);
  } catch (e) { /* 忽略损坏数据 */ }
}

/* ---------- Toast ---------- */
let toastTimer = null;
function showToast(msg) {
  let el = $('#toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2400);
}

/* ---------- DOM 引用 ---------- */
let viewHome, viewTimer, formatCards, editorCard, segList, editorInfo;
let proName, conName, proPlayers, conPlayers;
let soundToggle, soundState, volSlider, volNum, btnTestRing, btnAddSegment, startBtn;
let backBtn, btnEditFormat, btnFullscreen, btnPrev, btnPause, btnNext, btnReset;
let segBadge, segName, segSide, singleArea, dualArea, mainClock, subClockWrap, subLabel, subClock, markText;
let dualArea2, dualProSide, dualConSide, dualProClock, dualConClock, dualSwitch, dualActiveLabel, dualProTeam, dualConTeam;
let segStrip, topProName, topConName;
let editorDialog, dialogSegList, dialogInfo, dialogAdd, dialogApply, dialogCancel, dialogClose;
let btnExport, btnImport, dialogExport, dialogImport, btnStats;
let importDialog, importTextarea, importClose, importCancel, importApply;
let statsDialog, statsBody, statsClose, statsClear, statsClose2;

function cacheDom() {
  viewHome = $('#view-home');
  viewTimer = $('#view-timer');
  formatCards = $('#format-cards');
  editorCard = $('#editor-card');
  segList = $('#seg-list');
  editorInfo = $('#editor-info');
  proName = $('#pro-name');
  conName = $('#con-name');
  proPlayers = $('#pro-players');
  conPlayers = $('#con-players');
  soundToggle = $('#sound-toggle');
  soundState = $('#sound-state');
  volSlider = $('#vol-slider');
  volNum = $('#vol-num');
  btnTestRing = $('#btn-test-ring');
  btnAddSegment = $('#btn-add-segment');
  startBtn = $('#start-btn');
  backBtn = $('#back-btn');
  btnEditFormat = $('#btn-edit-format');
  btnFullscreen = $('#btn-fullscreen');
  btnPrev = $('#btn-prev');
  btnPause = $('#btn-pause');
  btnNext = $('#btn-next');
  btnReset = $('#btn-reset');
  segBadge = $('#seg-badge');
  segName = $('#seg-name');
  segSide = $('#seg-side');
  singleArea = $('#single-area');
  dualArea = $('#dual-area');
  mainClock = $('#main-clock');
  subClockWrap = $('#sub-clock-wrap');
  subLabel = $('#sub-label');
  subClock = $('#sub-clock');
  markText = $('#mark-text');
  dualProSide = $('#dual-side-pro');
  dualConSide = $('#dual-side-con');
  dualProClock = $('#dual-pro-clock');
  dualConClock = $('#dual-con-clock');
  dualSwitch = $('#dual-switch');
  dualActiveLabel = $('#dual-active-label');
  dualProTeam = $('#dual-pro-team');
  dualConTeam = $('#dual-con-team');
  segStrip = $('#seg-strip');
  topProName = $('#top-pro-name');
  topConName = $('#top-con-name');
  editorDialog = $('#editor-dialog');
  dialogSegList = $('#dialog-seg-list');
  dialogInfo = $('#dialog-info');
  dialogAdd = $('#dialog-add-segment');
  dialogApply = $('#dialog-apply');
  dialogCancel = $('#dialog-cancel');
  dialogClose = $('#dialog-close');
  btnExport = $('#btn-export-format');
  btnImport = $('#btn-import-format');
  dialogExport = $('#dialog-export-format');
  dialogImport = $('#dialog-import-format');
  btnStats = $('#btn-stats');
  importDialog = $('#import-dialog');
  importTextarea = $('#import-textarea');
  importClose = $('#import-close');
  importCancel = $('#import-cancel');
  importApply = $('#import-apply');
  statsDialog = $('#stats-dialog');
  statsBody = $('#stats-body');
  statsClose = $('#stats-close');
  statsClear = $('#stats-clear');
  statsClose2 = $('#stats-close2');
}

/* ============================================================
 * 首页 · 赛制卡片
 * ============================================================ */
const ICON_SVG = {
  'xin-guo-bian': '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/></svg>',
  'free': '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M7 9l-4 3 4 3M17 9l4 3-4 3M3 12h18"/></svg>',
  'custom': '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
};

/* 暂停 / 播放图标（环节胶囊独立暂停按钮用） */
const ICON_PAUSE = '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor"/></svg>';
const ICON_PLAY = '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M8 5l11 7-11 7z" fill="currentColor"/></svg>';

function renderFormatCards() {
  formatCards.innerHTML = '';
  FORMATS.forEach(function (f) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'format-card';
    btn.dataset.id = f.id;
    btn.dataset.tone = f.tone;
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', 'false');
    btn.innerHTML =
      '<span class="format-emoji">' + ICON_SVG[f.id] + '</span>' +
      '<span class="format-meta">' +
        '<span class="format-name">' + escHtml(f.name) + '</span>' +
        '<span class="format-short">' + escHtml(f.short) + ' · ' + f.segments.length + ' 环节</span>' +
        '<span class="format-desc">' + escHtml(f.desc) + '</span>' +
      '</span>';
    btn.addEventListener('click', function () { selectFormat(f.id); });
    formatCards.appendChild(btn);
  });
}

function selectFormat(id) {
  state.formatId = id;
  state.segments = loadFormatSegments(id);
  $$('.format-card').forEach(function (c) {
    const on = c.dataset.id === id;
    c.classList.toggle('selected', on);
    c.setAttribute('aria-checked', on ? 'true' : 'false');
  });
  renderSegList(segList, state.segments, homeEditorOnChange);
  editorCard.hidden = false;
  updateEditorInfo(editorInfo, state.segments);
}

function updateEditorInfo(el, segments) {
  if (!el) return;
  const totalSec = segments.reduce(function (sum, s) { return sum + s.duration; }, 0);
  const mins = Math.max(1, Math.round(totalSec / 60));
  el.textContent = '共 ' + segments.length + ' 个环节 · 总计约 ' + mins + ' 分钟';
}

/* ============================================================
 * 环节编辑器（首页面板 / 计时页弹窗共用）
 * ============================================================ */
const SIDE_OPTIONS = [
  { v: '正方', t: '正方' },
  { v: '反方', t: '反方' },
  { v: '双方', t: '双方' },
  { v: '', t: '无' },
];

function newSegment() {
  return {
    name: '新环节', side: '正方', duration: 120, mode: 'down',
    warnAt: 15, bellAt: 10, bell: true, dual: false, sub: false, marks: [],
  };
}

function segRowHtml(seg, i) {
  const sideOpts = SIDE_OPTIONS.map(function (o) {
    return '<option value="' + o.v + '"' + (seg.side === o.v ? ' selected' : '') + '>' + o.t + '</option>';
  }).join('');
  const modeOpts =
    '<option value="down"' + (seg.mode === 'down' ? ' selected' : '') + '>倒计时</option>' +
    '<option value="up"' + (seg.mode === 'up' ? ' selected' : '') + '>正计时</option>';
  return (
    '<div class="seg-row" data-idx="' + i + '">' +
      '<div class="seg-field"><span>环节名</span>' +
        '<input class="seg-input seg-name" type="text" maxlength="20" value="' + escHtml(seg.name) + '"></div>' +
      '<div class="seg-field"><span>发言方</span>' +
        '<select class="seg-select seg-side">' + sideOpts + '</select></div>' +
      '<div class="seg-field"><span>时长</span>' +
        '<input class="seg-input seg-dur" type="text" value="' + fmtCeil(seg.duration) + '" placeholder="3:00"></div>' +
      '<div class="seg-field"><span>模式</span>' +
        '<select class="seg-select seg-mode">' + modeOpts + '</select></div>' +
      '<div class="seg-field"><span>警示秒</span>' +
        '<input class="seg-input seg-warn" type="number" min="0" max="600" value="' + seg.warnAt + '"></div>' +
      '<div class="seg-field seg-checks">' +
        '<label class="seg-chk"><input type="checkbox" class="seg-bell"' + (seg.bell ? ' checked' : '') + '> 响铃</label>' +
        '<label class="seg-chk"><input type="checkbox" class="seg-sub"' + (seg.sub ? ' checked' : '') + '> 副计时</label>' +
        '<label class="seg-chk"><input type="checkbox" class="seg-dual"' + (seg.dual ? ' checked' : '') + '> 双边</label>' +
      '</div>' +
      '<button type="button" class="btn-del seg-del" title="删除环节" aria-label="删除环节">✕</button>' +
    '</div>'
  );
}

/* 渲染环节列表；onChange 在任意修改后回调 */
function renderSegList(container, segments, onChange) {
  container.innerHTML = '';
  if (!segments.length) {
    container.innerHTML = '<p class="note">暂无环节，点击右上角「＋ 添加环节」开始搭建。</p>';
  } else {
    segments.forEach(function (seg, i) {
      container.insertAdjacentHTML('beforeend', segRowHtml(seg, i));
    });
  }
  container._onChange = onChange;
}

/* 从 DOM 收集环节数据（时长格式非法时给默认并提示） */
function collectSegments(container) {
  const out = [];
  let bad = false;
  container.querySelectorAll('.seg-row').forEach(function (row) {
    const dur = parseDur(row.querySelector('.seg-dur').value);
    if (isNaN(dur) || dur < 1) { bad = true; }
    out.push({
      name: (row.querySelector('.seg-name').value || '').trim() || '未命名环节',
      side: row.querySelector('.seg-side').value,
      duration: (isNaN(dur) || dur < 1) ? 60 : dur,
      mode: row.querySelector('.seg-mode').value,
      warnAt: Math.max(0, parseInt(row.querySelector('.seg-warn').value, 10) || 0),
      bellAt: 10,
      bell: row.querySelector('.seg-bell').checked,
      sub: row.querySelector('.seg-sub').checked,
      dual: row.querySelector('.seg-dual').checked,
      marks: [],
    });
  });
  if (bad) showToast('时长格式无效，已按 1:00 处理（支持 3:00 或秒数）');
  return out;
}

/* 首页编辑器：变更即保存 */
function homeEditorOnChange() {
  state.segments = collectSegments(segList);
  saveFormatSegments(state.formatId, state.segments);
  updateEditorInfo(editorInfo, state.segments);
}

/* ============================================================
 * 视图切换
 * ============================================================ */
function showView(name) {
  state.view = name;
  viewHome.hidden = name !== 'home';
  viewTimer.hidden = name !== 'timer';
  if (name === 'timer') renderTimerHeader();
}

/* ============================================================
 * 计时核心
 * ============================================================ */
function currentSeg() { return state.segments[state.idx] || null; }

/* 当前显示文本：单环节 */
function displayOf(seg, t) {
  const rem = seg.duration - t;
  if (seg.mode === 'up') {
    return t <= seg.duration ? fmtFloor(t) : fmtOvertime(t - seg.duration);
  }
  return rem > 0 ? fmtCeil(rem) : fmtOvertime(-rem);
}

function stateClassOf(seg, t) {
  const rem = seg.duration - t;
  if (rem <= 0) return 'danger';
  if (rem <= seg.warnAt) return 'warn';
  return '';
}

function setClockClass(el, cls) {
  el.classList.toggle('warn', cls === 'warn');
  el.classList.toggle('danger', cls === 'danger');
}

function startTicking() {
  if (state.running) return;
  const seg = currentSeg();
  if (!seg) return;
  const now = nowSec();
  if (seg.dual) {
    if (state.dual.active === 'pro') {
      state.dual.startTs = now;
      state.dual.proStartT = state.dual.proT;
    } else {
      state.dual.startTs = now;
      state.dual.conStartT = state.dual.conT;
    }
  } else {
    state.startTs = now;
    state.tStart = state.t;
    /* 主计时开始，副计时（接质）冻结——质询环节为互斥计时 */
  }
  state.running = true;
  ensureTick();
  updatePauseBtn();
}

/* 确保 tick 定时器在运行（质询环节主暂停时仍需驱动副计时） */
function ensureTick() {
  if (!state.tickId) state.tickId = setInterval(tick, 250);
}

function pauseTicking() {
  if (!state.running) return;
  const seg = currentSeg();
  const now = nowSec();
  if (seg && !seg.dual) {
    /* 精确结算主计时到暂停时刻（重新计算，非累加，避免 250ms 滞后） */
    state.t = state.tStart + (now - state.startTs);
    /* 质询环节：主暂停 → 副计时（接质）开始走动 */
    if (seg.sub) {
      state.subStartTs = now;
      state.subStartT = state.subT;
    }
  }
  state.running = false;
  /* 质询环节保持 tick 常驻（驱动副计时）；普通环节停止 tick */
  if (!(seg && seg.sub && !seg.dual)) {
    clearInterval(state.tickId);
    state.tickId = null;
  }
  updatePauseBtn();
}

function stopTicking() {
  if (state.running) pauseTicking();
  else { clearInterval(state.tickId); state.tickId = null; }
  state.running = false;
  updatePauseBtn();
}

function togglePause() {
  if (state.running) pauseTicking();
  else startTicking();
}

/* 副计时（接质）运行状态高亮 */
function updateSubActive() {
  const seg = currentSeg();
  const active = !!(seg && seg.sub && !seg.dual && !state.running);
  subClockWrap.classList.toggle('active', active);
}

function updatePauseBtn() {
  btnPause.classList.toggle('running', state.running);
  btnPause.setAttribute('aria-label', state.running ? '暂停' : '继续');
  /* 同步当前环节胶囊上的暂停图标 */
  const cur = segStrip.querySelector('.seg-pill.current .pill-pause');
  if (cur) {
    cur.innerHTML = state.running ? ICON_PAUSE : ICON_PLAY;
    cur.classList.toggle('running', state.running);
    cur.setAttribute('title', state.running ? '暂停该环节' : '继续该环节');
    cur.setAttribute('aria-label', state.running ? '暂停该环节' : '继续该环节');
  }
  updateSubActive();
}

/* 文字提示（marks） */
function showMark(label) {
  clearTimeout(state.markTimer);
  markText.textContent = label;
  markText.classList.add('show');
  state.markTimer = setTimeout(function () { markText.classList.remove('show'); }, 3500);
}
function hideMark() {
  clearTimeout(state.markTimer);
  markText.classList.remove('show');
  markText.textContent = '';
}

/* 每 250ms 一次的主循环 */
function tick() {
  const seg = currentSeg();
  if (!seg) return;
  const now = nowSec();
  if (seg.dual) {
    tickDual(seg, now);
  } else {
    tickSingle(seg, now);
  }
}

function tickSingle(seg, now) {
  if (state.running) {
    /* 主计时（质询方）走动 */
    state.t = state.tStart + (now - state.startTs);
  } else if (seg.sub) {
    /* 质询环节：主暂停时，副计时（接质）走动 */
    state.subT = state.subStartT + (now - state.subStartTs);
  }
  const rem = seg.duration - state.t;
  const intRem = Math.ceil(rem);

  mainClock.textContent = displayOf(seg, state.t);
  setClockClass(mainClock, stateClassOf(seg, state.t));

  /* 副计时显示 */
  subClock.textContent = fmtFloor(state.subT);

  /* 响铃（倒计时模式下按剩余秒触发） */
  if (seg.bell) {
    if (intRem <= seg.bellAt && intRem > 0 && intRem !== state.lastSec) shortRing();
    if (intRem <= 0 && state.lastSec !== null && state.lastSec > 0) { longRing(); vibrate(); }
  }
  state.lastSec = intRem;

  /* marks 文字提示 */
  if (seg.marks && seg.marks.length) {
    seg.marks.forEach(function (m, mi) {
      const key = state.idx + ':' + mi;
      if (!state.markDone[key] && intRem <= m.at && intRem > 0) {
        state.markDone[key] = true;
        showMark(m.label);
      }
    });
  }
}

function tickDual(seg, now) {
  if (state.dual.active === 'pro') {
    state.dual.proT = state.dual.proStartT + (now - state.dual.startTs);
  } else {
    state.dual.conT = state.dual.conStartT + (now - state.dual.startTs);
  }
  const dur = seg.duration;

  [['pro', state.dual.proT, dualProClock, 'lastProSec'], ['con', state.dual.conT, dualConClock, 'lastConSec']]
    .forEach(function (item) {
      const side = item[0], t = item[1], el = item[2], key = item[3];
      const rem = dur - t;
      const intRem = Math.ceil(rem);
      el.textContent = rem > 0 ? fmtCeil(rem) : fmtOvertime(-rem);
      setClockClass(el, stateClassOf(seg, t));
      if (seg.bell) {
        if (intRem <= seg.bellAt && intRem > 0 && intRem !== state.dual[key]) shortRing();
        if (intRem <= 0 && state.dual[key] !== null && state.dual[key] > 0) { longRing(); vibrate(); }
        state.dual[key] = intRem;
      }
    });

  /* marks：双边环节按活跃方剩余触发 */
  if (seg.marks && seg.marks.length) {
    const act = state.dual.active;
    const actT = act === 'pro' ? state.dual.proT : state.dual.conT;
    const intRem = Math.ceil(dur - actT);
    seg.marks.forEach(function (m, mi) {
      const key = state.idx + ':' + mi;
      if (!state.markDone[key] && intRem <= m.at && intRem > 0) {
        state.markDone[key] = true;
        showMark(m.label);
      }
    });
  }
}

/* ---------- 环节切换 / 复位 ---------- */
function gotoSegment(i, opts) {
  const autoStart = !opts || opts.autoStart !== false;
  if (i < 0 || i >= state.segments.length) return;
  if (state.recordActive) recordCurrent();  /* 归档离开的环节统计 */
  stopTicking();
  state.idx = i;
  const seg = currentSeg();
  state.t = 0; state.tStart = 0;
  state.subT = 0; state.subStartT = 0; state.subStartTs = 0;
  state.lastSec = seg ? Math.ceil(seg.duration) : null;
  state.dual = {
    proT: 0, conT: 0, active: 'pro',
    startTs: 0, proStartT: 0, conStartT: 0,
    lastProSec: seg ? Math.ceil(seg.duration) : null,
    lastConSec: seg ? Math.ceil(seg.duration) : null,
  };
  state.markDone = {};
  state.recordActive = true;
  hideMark();
  renderStage();
  renderClocks();
  renderSegStrip();
  renderSegBadge();
  updateNavButtons();
  if (autoStart) {
    startTicking();
  } else if (seg && seg.sub && !seg.dual) {
    /* 质询环节暂停待命：主计时冻结，副计时（接质）立即开始走动 */
    state.subStartTs = nowSec();
    state.subStartT = 0;
    ensureTick();
    updateSubActive();
  }
}

function resetCurrent() {
  gotoSegment(state.idx);
}

/* ---------- 渲染：舞台 / 时钟 / 徽章 / 环节列表 ---------- */
function renderStage() {
  const seg = currentSeg();
  const dual = !!(seg && seg.dual);
  singleArea.hidden = dual;
  dualArea.hidden = !dual;
  const hasSub = !!(seg && seg.sub && !dual);
  subClockWrap.hidden = !hasSub;
  if (seg && hasSub) {
    subLabel.textContent = seg.side === '反方' ? '正方接质' : '反方接质';
  }
}

function renderClocks() {
  const seg = currentSeg();
  if (!seg) return;
  if (seg.dual) {
    dualProClock.textContent = fmtCeil(seg.duration);
    dualConClock.textContent = fmtCeil(seg.duration);
    setClockClass(dualProClock, '');
    setClockClass(dualConClock, '');
    updateDualUI();
  } else {
    mainClock.textContent = seg.mode === 'up' ? '00:00' : fmtCeil(seg.duration);
    setClockClass(mainClock, '');
    subClock.textContent = '00:00';
  }
}

function renderSegBadge() {
  const seg = currentSeg();
  if (!seg) { segName.textContent = '—'; segSide.textContent = '—'; return; }
  segName.textContent = seg.name;
  segSide.textContent = seg.side === '' ? '无发言方' : seg.side;
  segSide.className = 'side-tag' + (seg.side === '正方' ? ' pro' : seg.side === '反方' ? ' con' : seg.side === '双方' ? ' both' : '');
}

function renderSegStrip() {
  segStrip.innerHTML = '';
  state.segments.forEach(function (seg, i) {
    const tone = seg.side === '正方' ? 'pro' : seg.side === '反方' ? 'con' : 'neutral';
    const dotCls = seg.side === '正方' ? 'pro' : seg.side === '反方' ? 'con' : seg.side === '双方' ? 'both' : '';
    const durTxt = (seg.mode === 'up' ? '↑' : '') + fmtCeil(seg.duration) + (seg.dual ? '×2' : '');
    const isCur = i === state.idx;

    /* 胶囊容器（div），内含主体按钮 + 独立暂停按钮 */
    const wrap = document.createElement('div');
    wrap.className = 'seg-pill' + (isCur ? ' current' : '');
    wrap.dataset.tone = tone;
    if (isCur) wrap.setAttribute('aria-current', 'true');

    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'pill-main';
    main.setAttribute('title', '切换到该环节');
    main.innerHTML = '<span class="pill-dot ' + dotCls + '"></span>' +
      '<span class="pill-name">' + escHtml(seg.name) + '</span>' +
      '<span class="pill-dur">' + durTxt + '</span>';
    main.addEventListener('click', function () { gotoSegment(i); });

    const pBtn = document.createElement('button');
    pBtn.type = 'button';
    pBtn.className = 'pill-pause' + (isCur && state.running ? ' running' : '');
    pBtn.innerHTML = (isCur && state.running) ? ICON_PAUSE : ICON_PLAY;
    pBtn.setAttribute('title', isCur ? (state.running ? '暂停该环节' : '继续该环节') : '切换到该环节（暂停待命）');
    pBtn.setAttribute('aria-label', isCur ? (state.running ? '暂停该环节' : '继续该环节') : '切换到该环节');
    pBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (i === state.idx) { togglePause(); }
      else { gotoSegment(i, { autoStart: false }); }
    });

    wrap.appendChild(main);
    wrap.appendChild(pBtn);
    segStrip.appendChild(wrap);
  });
}

function updateNavButtons() {
  btnPrev.disabled = state.idx <= 0;
  btnNext.disabled = state.idx >= state.segments.length - 1;
}

/* ---------- 双边计时切换 ---------- */
function setDualActive(target) {
  const seg = currentSeg();
  if (!seg || !seg.dual) return;
  if (target === state.dual.active) return;
  if (state.running) {
    /* 运行中切换：proT/conT 由 tick 实时维护，此处仅换向并重置计时基准 */
    state.dual.startTs = nowSec();
    if (target === 'pro') { state.dual.active = 'pro'; state.dual.proStartT = state.dual.proT; }
    else { state.dual.active = 'con'; state.dual.conStartT = state.dual.conT; }
  } else {
    state.dual.active = target;
  }
  updateDualUI();
}

function toggleDualActive() {
  setDualActive(state.dual.active === 'pro' ? 'con' : 'pro');
}

function updateDualUI() {
  const active = state.dual.active;
  dualActiveLabel.textContent = active === 'pro' ? '正方' : '反方';
  dualActiveLabel.className = 'dual-switch-side ' + active;
  dualProSide.classList.toggle('active-side', active === 'pro');
  dualConSide.classList.toggle('active-side', active === 'con');
  dualProSide.classList.toggle('inactive', active !== 'pro');
  dualConSide.classList.toggle('inactive', active !== 'con');
}

/* ---------- 计时页头部 ---------- */
function renderTimerHeader() {
  topProName.textContent = state.teams.pro || '正方';
  topConName.textContent = state.teams.con || '反方';
  dualProTeam.textContent = state.teams.pro || '正方';
  dualConTeam.textContent = state.teams.con || '反方';
  renderSegBadge();
  renderSegStrip();
  updateNavButtons();
}

/* ============================================================
 * 赛制导出 / 导入
 * ============================================================ */
function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).catch(function () { /* 忽略 */ });
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); } catch (e) { /* 忽略 */ }
  document.body.removeChild(ta);
}

function doExport() {
  const json = JSON.stringify(state.segments, null, 2);
  const fname = 'huanbian-format-' + (state.formatId || 'custom') + '.json';
  try {
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fname;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  } catch (e) { /* 忽略下载失败，剪贴板仍可用 */ }
  copyText(json);
  showToast('已导出 ' + state.segments.length + ' 个环节，并复制到剪贴板');
}

function normalizeImportedSegment(raw) {
  const validSide = ['正方', '反方', '双方', ''];
  return {
    name: (typeof raw.name === 'string' && raw.name.trim()) ? raw.name.trim() : '未命名环节',
    side: validSide.indexOf(raw.side) >= 0 ? raw.side : '正方',
    duration: (typeof raw.duration === 'number' && raw.duration > 0) ? Math.round(raw.duration) : 60,
    mode: raw.mode === 'up' ? 'up' : 'down',
    warnAt: (typeof raw.warnAt === 'number' && raw.warnAt >= 0) ? Math.round(raw.warnAt) : 15,
    bellAt: (typeof raw.bellAt === 'number' && raw.bellAt >= 0) ? Math.round(raw.bellAt) : 10,
    bell: raw.bell !== false,
    sub: !!raw.sub,
    dual: !!raw.dual,
    marks: Array.isArray(raw.marks) ? raw.marks.filter(function (m) { return m && typeof m.at === 'number'; }) : [],
  };
}

function parseImport(text) {
  if (!text || !text.trim()) return { error: '请先粘贴要导入的 JSON' };
  let data;
  try { data = JSON.parse(text); } catch (e) { return { error: 'JSON 格式错误，无法解析' }; }
  if (!Array.isArray(data)) return { error: '赛制应是一个环节数组（[...]）' };
  if (!data.length) return { error: '导入的赛制没有环节' };
  return { segments: data.map(normalizeImportedSegment) };
}

function openImport(source) {
  state.importSource = source;
  importTextarea.value = '';
  importDialog.showModal();
  setTimeout(function () { importTextarea.focus(); }, 50);
}

function applyImport() {
  const r = parseImport(importTextarea.value);
  if (r.error) { showToast(r.error); return; }
  if (state.importSource === 'dialog') {
    renderSegList(dialogSegList, r.segments, null);
    updateEditorInfo(dialogInfo, r.segments);
  } else {
    state.segments = r.segments;
    saveFormatSegments(state.formatId, r.segments);
    renderSegList(segList, state.segments, homeEditorOnChange);
    updateEditorInfo(editorInfo, state.segments);
  }
  importDialog.close();
  showToast('已导入 ' + r.segments.length + ' 个环节');
}

/* ============================================================
 * 计时统计
 * ============================================================ */
function recordCurrent() {
  const seg = currentSeg();
  if (!seg) return;
  let elapsed = 0, overtime = 0, subT = 0, dualPro = 0, dualCon = 0;
  if (seg.dual) {
    dualPro = Math.round(state.dual.proT);
    dualCon = Math.round(state.dual.conT);
    elapsed = Math.max(dualPro, dualCon);
  } else {
    elapsed = Math.round(state.t);
    if (seg.mode === 'down') overtime = Math.max(0, Math.round(state.t - seg.duration));
    if (seg.sub) subT = Math.round(state.subT);
  }
  state.history.push({
    name: seg.name,
    side: seg.side,
    mode: seg.mode,
    duration: seg.duration,
    dual: !!seg.dual,
    sub: !!seg.sub,
    elapsed: elapsed,
    overtime: overtime,
    subT: subT,
    dualPro: dualPro,
    dualCon: dualCon,
  });
}

function renderStats() {
  if (!state.history.length) {
    statsBody.innerHTML = '<p class="note" style="text-align:center;padding:24px 0;">暂无记录。完成一个环节后，这里会显示各环节的计时统计。</p>';
    return;
  }
  let rows = '';
  let totalOver = 0;
  state.history.forEach(function (h, i) {
    const sideTxt = h.side === '' ? '—' : h.side;
    const setTxt = (h.mode === 'up' ? '↑' : '') + fmtCeil(h.duration) + (h.dual ? '×2' : '');
    let extra = '—';
    if (h.dual) extra = '正方 ' + fmtFloor(h.dualPro) + ' · 反方 ' + fmtFloor(h.dualCon);
    else if (h.sub) extra = '接质 ' + fmtFloor(h.subT);
    const overTxt = h.overtime > 0 ? '<span class="over">+' + fmtFloor(h.overtime) + '</span>' : '—';
    if (h.overtime > 0) totalOver += h.overtime;
    rows += '<tr>' +
      '<td class="c">' + (i + 1) + '</td>' +
      '<td>' + escHtml(h.name) + '</td>' +
      '<td>' + escHtml(sideTxt) + '</td>' +
      '<td class="c">' + setTxt + '</td>' +
      '<td class="c">' + fmtFloor(h.elapsed) + '</td>' +
      '<td class="c">' + overTxt + '</td>' +
      '<td class="detail">' + escHtml(extra) + '</td>' +
      '</tr>';
  });
  const summary = '共 ' + state.history.length + ' 个环节' +
    (totalOver > 0 ? ' · 累计超时 ' + fmtFloor(totalOver) : ' · 无超时');
  statsBody.innerHTML =
    '<div class="stats-scroll"><table class="stats-table"><thead><tr>' +
    '<th>#</th><th>环节</th><th>发言方</th><th>设定</th><th>实际用时</th><th>超时</th><th>明细</th>' +
    '</tr></thead><tbody>' + rows + '</tbody></table></div>' +
    '<p class="stats-summary">' + summary + '</p>';
}

/* ============================================================
 * 事件绑定
 * ============================================================ */
function bindEvents() {
  /* 首页：队伍介绍 */
  [proName, conName].forEach(function (input) {
    input.addEventListener('input', function () {
      state.teams[input === proName ? 'pro' : 'con'] = input.value;
      saveTeams();
    });
  });
  [proPlayers, conPlayers].forEach(function (ta) {
    ta.addEventListener('input', function () {
      state.teams[ta === proPlayers ? 'proPlayers' : 'conPlayers'] = ta.value;
      saveTeams();
    });
  });

  /* 首页：提示音 */
  soundToggle.addEventListener('change', function () {
    state.sound.enabled = soundToggle.checked;
    saveSound();
    soundState.textContent = state.sound.enabled ? '已开启' : '已关闭';
  });
  volSlider.addEventListener('input', function () {
    state.sound.volume = parseInt(volSlider.value, 10) / 100;
    volNum.textContent = volSlider.value + '%';
    saveSound();
  });
  btnTestRing.addEventListener('click', testRing);

  /* 首页：编辑器 */
  btnAddSegment.addEventListener('click', function () {
    state.segments.push(newSegment());
    renderSegList(segList, state.segments, homeEditorOnChange);
    updateEditorInfo(editorInfo, state.segments);
    const rows = segList.querySelectorAll('.seg-row');
    if (rows.length) rows[rows.length - 1].querySelector('.seg-name').focus();
  });
  segList.addEventListener('change', function (e) {
    if (e.target.closest('.seg-row')) { if (segList._onChange) segList._onChange(); }
  });
  segList.addEventListener('click', function (e) {
    const del = e.target.closest('.seg-del');
    if (!del) return;
    const row = del.closest('.seg-row');
    if (!row) return;
    state.segments.splice(parseInt(row.dataset.idx, 10), 1);
    renderSegList(segList, state.segments, homeEditorOnChange);
    updateEditorInfo(editorInfo, state.segments);
    if (segList._onChange) segList._onChange();
  });

  /* 开始 */
  startBtn.addEventListener('click', function () {
    if (!state.formatId) { showToast('请先选择赛制'); return; }
    if (!state.segments.length) { showToast('当前赛制还没有环节，请先添加'); return; }
    ensureCtx();
    showView('timer');
    gotoSegment(0);
  });

  /* 计时页 */
  backBtn.addEventListener('click', function () {
    if (state.recordActive) recordCurrent();
    state.recordActive = false;
    stopTicking();
    showView('home');
  });

  btnPrev.addEventListener('click', function () { if (state.idx > 0) gotoSegment(state.idx - 1); });
  btnNext.addEventListener('click', function () {
    if (state.idx < state.segments.length - 1) gotoSegment(state.idx + 1);
  });
  btnPause.addEventListener('click', togglePause);
  btnReset.addEventListener('click', resetCurrent);

  btnFullscreen.addEventListener('click', function () {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (document.documentElement.requestFullscreen) {
      document.documentElement.requestFullscreen().catch(function () { showToast('当前浏览器不支持全屏'); });
    } else showToast('当前浏览器不支持全屏');
  });

  dualSwitch.addEventListener('click', toggleDualActive);
  dualProSide.addEventListener('click', function () { setDualActive('pro'); });
  dualConSide.addEventListener('click', function () { setDualActive('con'); });

  /* 计时页：编辑赛制弹窗 */
  btnEditFormat.addEventListener('click', function () {
    renderSegList(dialogSegList, cloneSegments(state.segments), null);
    updateEditorInfo(dialogInfo, state.segments);
    editorDialog.showModal();
  });
  dialogClose.addEventListener('click', function () { editorDialog.close(); });
  dialogCancel.addEventListener('click', function () { editorDialog.close(); });
  dialogAdd.addEventListener('click', function () {
    const arr = collectSegments(dialogSegList);
    arr.push(newSegment());
    renderSegList(dialogSegList, arr, null);
    updateEditorInfo(dialogInfo, arr);
    const rows = dialogSegList.querySelectorAll('.seg-row');
    if (rows.length) rows[rows.length - 1].querySelector('.seg-name').focus();
  });
  dialogSegList.addEventListener('change', function () {
    updateEditorInfo(dialogInfo, collectSegments(dialogSegList));
  });
  dialogSegList.addEventListener('click', function (e) {
    const del = e.target.closest('.seg-del');
    if (!del) return;
    const row = del.closest('.seg-row');
    if (!row) return;
    const arr = collectSegments(dialogSegList);
    arr.splice(parseInt(row.dataset.idx, 10), 1);
    renderSegList(dialogSegList, arr, null);
    updateEditorInfo(dialogInfo, arr);
  });
  dialogApply.addEventListener('click', function () {
    const arr = collectSegments(dialogSegList);
    if (!arr.length) { showToast('赛制不能没有环节'); return; }
    state.segments = arr;
    saveFormatSegments(state.formatId, arr);
    editorDialog.close();
    gotoSegment(state.idx);
    showToast('已应用，当前环节已按新设置复位');
  });

  /* 导出 / 导入赛制 */
  btnExport.addEventListener('click', doExport);
  dialogExport.addEventListener('click', doExport);
  btnImport.addEventListener('click', function () { openImport('home'); });
  dialogImport.addEventListener('click', function () { openImport('dialog'); });
  importApply.addEventListener('click', applyImport);
  importClose.addEventListener('click', function () { importDialog.close(); });
  importCancel.addEventListener('click', function () { importDialog.close(); });

  /* 计时统计 */
  btnStats.addEventListener('click', function () {
    renderStats();
    statsDialog.showModal();
  });
  statsClose.addEventListener('click', function () { statsDialog.close(); });
  statsClose2.addEventListener('click', function () { statsDialog.close(); });
  statsClear.addEventListener('click', function () {
    state.history = [];
    renderStats();
  });

  /* 键盘快捷键：计时页空格=暂停 */
  document.addEventListener('keydown', function (e) {
    if (state.view !== 'timer') return;
    if (e.code === 'Space' && !/INPUT|TEXTAREA|SELECT|BUTTON/.test(document.activeElement.tagName)) {
      e.preventDefault();
      togglePause();
    }
    if (e.code === 'ArrowLeft') { e.preventDefault(); if (state.idx > 0) gotoSegment(state.idx - 1); }
    if (e.code === 'ArrowRight') { e.preventDefault(); if (state.idx < state.segments.length - 1) gotoSegment(state.idx + 1); }
  });
}

/* ---------- 初始化 ---------- */
function init() {
  cacheDom();
  loadSettings();
  /* 回填首页表单 */
  proName.value = state.teams.pro;
  conName.value = state.teams.con;
  proPlayers.value = state.teams.proPlayers;
  conPlayers.value = state.teams.conPlayers;
  soundToggle.checked = state.sound.enabled;
  soundState.textContent = state.sound.enabled ? '已开启' : '已关闭';
  volSlider.value = Math.round(state.sound.volume * 100);
  volNum.textContent = volSlider.value + '%';

  renderFormatCards();
  selectFormat('xin-guo-bian');
  bindEvents();
}

document.addEventListener('DOMContentLoaded', init);
