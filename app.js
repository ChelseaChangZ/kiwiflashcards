/* Kiwi Flashcards — 个人英语闪卡 app
 * 数据全部保存在浏览器 localStorage 里。
 * 三种卡片：vocab 词汇卡 / pattern 句型卡 / review 纠错卡
 */
'use strict';

// ---------- 小工具 ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nl = (s) => esc(s).replace(/\n/g, '<br>');
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
// 「一天」从当地时间凌晨 4 点开始：凌晨 0–4 点熬夜练的，算前一天
const DAY_START_HOUR = 4;
const todayStr = (d = new Date()) => new Date(d.getTime() - DAY_START_HOUR * 3600 * 1000).toLocaleDateString('sv-SE'); // YYYY-MM-DD
// 今天（按 4 点分界）开始的时间 + addDays 天，比如 dayStart(1) = 明天凌晨 4 点
const dayStart = (addDays = 0) => {
  const d = new Date(Date.now() - DAY_START_HOUR * 3600 * 1000);
  d.setHours(DAY_START_HOUR, 0, 0, 0);
  d.setDate(d.getDate() + addDays);
  return d.getTime();
};
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { toast('保存失败：浏览器存储不可用或已满'); } },
};

const TYPES = {
  vocab: { name: '词汇卡', emoji: '🌱', sheet: 'Vocabulary' },
  pattern: { name: '句型卡', emoji: '🧩', sheet: 'Flashcards' },
  review: { name: '纠错卡', emoji: '🔧', sheet: 'Review' },
};

// 每种卡片的字段：key = 内部名, label = 显示名, match = Excel 表头关键词
const FIELDS = {
  vocab: [
    { key: 'en', label: 'English', match: ['english', '英文'] },
    { key: 'zh', label: '中文', match: ['中文'] },
    { key: 'collocation', label: '简单自然搭配', match: ['搭配', 'collocation'] },
  ],
  pattern: [
    { key: 'pattern', label: 'Pattern', match: ['pattern', '句型'] },
    { key: 'meaning', label: '中文含义/语域', match: ['中文含义', '语域', '含义'] },
    { key: 'context', label: '我的原句或实际情境', match: ['原句', '情境'] },
    { key: 'example', label: '迁移例句', match: ['迁移例句', '例句'] },
  ],
  review: [
    { key: 'point', label: '要点', match: ['要点'] },
    { key: 'original', label: '原表达/问题', match: ['原表达', '问题'] },
    { key: 'better', label: '更自然/专业的说法', match: ['更自然', '专业的说法', '说法'] },
    { key: 'scene', label: '场景', match: ['场景'] },
    { key: 'drill', label: '微练习', match: ['微练习'] },
  ],
};
const KEY_FIELD = { vocab: 'en', pattern: 'pattern', review: 'original' };

const DEFAULT_SETTINGS = {
  apiKey: '',
  model: 'claude-haiku-5-5',
  newPerDay: 20,
  dailyGoal: 20,
  purpose: 'auto',
  accent: 'en-US',
  show: { collocation: true, context: true, example: true, point: true, scene: true, drill: true },
  opts: { dir: 'mix', answer: 'flip', purpose: 'default' },
};

let cards = store.get('fc_cards', {});
let settings = deepMerge(structuredClone(DEFAULT_SETTINGS), store.get('fc_settings', {}));
let log = store.get('fc_log', {});
let tips = store.get('fc_tips', {});
let imports = store.get('fc_imports', []); // 上传记录

function deepMerge(a, b) {
  for (const k in b) {
    if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a[k] && typeof a[k] === 'object') deepMerge(a[k], b[k]);
    else a[k] = b[k];
  }
  return a;
}
const saveCards = () => { store.set('fc_cards', cards); markDirty(); };
const saveSettings = () => store.set('fc_settings', settings);
const saveLog = () => { store.set('fc_log', log); markDirty(); };
// 本机有没有还没同步到云端的改动
function markDirty() { if (typeof syncState !== 'undefined' && !markDirty.off) { syncState.dirty = true; saveSync(); } }
const saveTips = () => store.set('fc_tips', tips);
const saveImports = () => store.set('fc_imports', imports);

function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}

// ---------- 记忆曲线 ----------
// 新卡：当天两次（10 分钟后再来一次）→ 1 天 → 2 天 → 4 天 → 8 天 → 16 天 → 32 天…
// grade: 0 忘了 / 1 模糊 / 2 记得
function newSrs() { return { state: 'new', due: 0, interval: 0, ease: 2.0, reps: 0, lapses: 0, step: 0 }; }

function schedule(card, grade) {
  const s = card.srs;
  const now = Date.now();
  const wasNew = s.state === 'new';
  s.reps++;
  s.last = now;
  if (s.state === 'new' || s.state === 'learning') {
    if (grade === 0) { s.state = 'learning'; s.step = 0; s.due = now + 1 * MIN; }
    else if (grade === 1) { s.state = 'learning'; s.due = now + 5 * MIN; }
    else if (s.step >= 1) { s.state = 'review'; s.interval = Math.max(1, s.interval || 1); s.due = dayStart(s.interval); }
    else { s.state = 'learning'; s.step = 1; s.due = now + 10 * MIN; }
  } else {
    if (grade === 0) { s.lapses++; s.ease = Math.max(1.3, s.ease - 0.2); s.state = 'learning'; s.step = 0; s.interval = 1; s.due = now + 1 * MIN; }
    else if (grade === 1) { s.ease = Math.max(1.3, s.ease - 0.15); s.interval = Math.max(1, Math.round(s.interval * 1.2)); s.due = dayStart(s.interval); }
    else { s.interval = Math.max(s.interval + 1, Math.round(s.interval * s.ease)); s.due = dayStart(s.interval); }
  }
  // 当天统计
  const t = todayStr();
  log[t] = log[t] || { reviewed: 0, newByType: {} };
  // 打卡只算「今天复习过的不同卡片」：同一张卡当天再练几次也只算 1 张
  log[t].ids = log[t].ids || [];
  if (!log[t].ids.includes(card.id)) log[t].ids.push(card.id);
  log[t].reviewed = log[t].ids.length;
  log[t].answers = (log[t].answers || 0) + 1; // 当天一共答了几次（含重复），只做记录
  log[t].goal = settings.dailyGoal;
  if (wasNew) log[t].newByType[card.type] = (log[t].newByType[card.type] || 0) + 1;
  saveLog();
  saveCards();
}

function newLeftToday(type) {
  const used = (log[todayStr()]?.newByType?.[type]) || 0;
  return Math.max(0, settings.newPerDay - used);
}

// 学习中的卡片提前 20 分钟就可以练；已经进入复习期的卡片要到点才出现
function isDue(c, now = Date.now()) { return c.srs.due <= now + (c.srs.state === "learning" ? 20 * MIN : 0); }

function deckCounts(type) {
  const now = Date.now();
  let due = 0, fresh = 0;
  for (const c of Object.values(cards)) {
    if (c.type !== type) continue;
    if (c.srs.state === 'new') fresh++;
    else if (isDue(c, now)) due++;
  }
  return { due, fresh: Math.min(fresh, newLeftToday(type)), totalNew: fresh };
}

function buildQueue(types) {
  const now = Date.now();
  const all = Object.values(cards);
  let due = all.filter((c) => types.includes(c.type) && c.srs.state !== 'new' && isDue(c, now));
  shuffle(due);
  let fresh = [];
  for (const t of types) {
    const list = all.filter((c) => c.type === t && c.srs.state === 'new')
      .sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.order - b.order);
    fresh = fresh.concat(list.slice(0, newLeftToday(t)));
  }
  if (types.length > 1) shuffle(fresh);
  return [...due, ...fresh].map((c) => c.id);
}

// 旧版本把每次作答都算进了打卡数。这里修正：
// 今天 → 按卡片的「最后复习时间」数出今天复习过的不同卡片；以前的日子 → 不超过当时的卡片总数。
function fixLog() {
  const t = todayStr();
  const total = Object.keys(cards).length;
  let changed = false;
  for (const [day, e] of Object.entries(log)) {
    if (!e || e.ids) continue;
    if (day === t) {
      const start = dayStart(0);
      e.ids = Object.values(cards).filter((c) => (c.srs.last || 0) >= start).map((c) => c.id);
      e.answers = e.reviewed;
      e.reviewed = e.ids.length;
    } else if (total && e.reviewed > total) {
      e.answers = e.reviewed;
      e.reviewed = total;
    } else continue;
    changed = true;
  }
  if (changed) store.set('fc_log', log);
}

// 改成凌晨 4 点分界之前，复习卡的到期时间是午夜 0 点；挪到 4 点，免得熬夜时提前冒出「明天」的卡
function fixDueTimes() {
  if (store.get('fc_due4am', false)) return;
  for (const c of Object.values(cards)) {
    if (c.srs.state !== 'review' || !c.srs.due) continue;
    const d = new Date(c.srs.due);
    if (d.getHours() === 0 && d.getMinutes() === 0 && d.getSeconds() === 0) c.srs.due += DAY_START_HOUR * 3600 * 1000;
  }
  store.set('fc_cards', cards);
  store.set('fc_due4am', true);
}

// ---------- 打卡 ----------
// 当天练习数 >= 打卡门槛 = 打卡成功。过去的日子按当天记录的门槛算，今天按现在的设置算。
function goalFor(date) { return date === todayStr() ? settings.dailyGoal : (log[date]?.goal ?? settings.dailyGoal); }
function studied(date) { return (log[date]?.reviewed || 0) > 0; }
function checkedIn(date) { return studied(date) && log[date].reviewed >= Math.max(1, goalFor(date)); }

// 最近一天的所有口语小练习（同一天可能有好几个文件）
function latestTips() {
  const keys = Object.keys(tips).sort();
  if (!keys.length) return null;
  const day = keys[keys.length - 1].slice(0, 10);
  const list = keys.filter((k) => k.slice(0, 10) === day).map((k) => tips[k]).filter((t, i, a) => a.indexOf(t) === i);
  return { date: day, list };
}

function streak() {
  let n = 0;
  const d = new Date();
  if (!checkedIn(todayStr(d))) d.setDate(d.getDate() - 1); // 今天还没打卡不算断
  while (checkedIn(todayStr(d))) { n++; d.setDate(d.getDate() - 1); }
  return n;
}
function bestStreak() {
  const days = Object.keys(log).filter(checkedIn).sort();
  let best = 0, cur = 0, prev = null;
  for (const day of days) {
    const t = new Date(day + 'T12:00:00').getTime();
    cur = prev != null && Math.round((t - prev) / DAY) === 1 ? cur + 1 : 1;
    best = Math.max(best, cur);
    prev = t;
  }
  return best;
}

let calMonth = null; // 'YYYY-MM'
function calendarHtml() {
  const now = new Date();
  const today = todayStr(now);
  if (!calMonth) calMonth = today.slice(0, 7);
  const [y, m] = calMonth.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const days = new Date(y, m, 0).getDate();
  const lead = (first.getDay() + 6) % 7; // 周一开头
  let cells = '';
  for (let i = 0; i < lead; i++) cells += '<div class="cal-cell empty"></div>';
  let studiedN = 0, checkedN = 0;
  for (let d = 1; d <= days; d++) {
    const ds = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const ok = checkedIn(ds), st = studied(ds);
    if (ok) checkedN++;
    if (st) studiedN++;
    const n = log[ds]?.reviewed || 0;
    cells += `<div class="cal-cell ${ok ? 'ok' : st ? 'st' : ''} ${ds === today ? 'today' : ''}" title="${ds}${n ? ' · 练了 ' + n + ' 张' : ''}">
      <span class="d">${d}</span>${ok ? '<span class="mark">🥝</span>' : st ? '<span class="mark dot"></span>' : ''}</div>`;
  }
  const isThisMonth = calMonth === today.slice(0, 7);
  return `<div class="panel" id="calendar">
    <div class="row" style="justify-content:space-between">
      <button class="close" data-cal="-1" title="上个月">‹</button>
      <b>📅 ${y} 年 ${m} 月</b>
      <button class="close" data-cal="1" title="下个月" ${isThisMonth ? 'disabled style="opacity:.3"' : ''}>›</button>
    </div>
    <div class="cal-grid cal-head">${['一', '二', '三', '四', '五', '六', '日'].map((w) => `<div>${w}</div>`).join('')}</div>
    <div class="cal-grid">${cells}</div>
    <div class="cal-legend muted small"><span><span class="mark dot"></span> 有学习</span><span>🥝 打卡成功（≥ ${settings.dailyGoal} 张）</span></div>
    <div class="muted small" style="text-align:center;margin-top:4px">本月学习 ${studiedN} 天 · 打卡 ${checkedN} 天 · 最长连续打卡 ${bestStreak()} 天</div>
  </div>`;
}
function bindCalendar() {
  $$('[data-cal]').forEach((b) => b.addEventListener('click', () => {
    const [y, m] = calMonth.split('-').map(Number);
    const d = new Date(y, m - 1 + Number(b.dataset.cal), 1);
    calMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    $('#calendar').outerHTML = calendarHtml();
    bindCalendar();
  }));
}

// ---------- 练习目的 ----------
const CASUAL_WORDS = ['口语', '日常', '聊天', '群聊', '随意', '轻松', '柔和', 'casual', 'reddit'];
const FORMAL_WORDS = ['专业', '正式', '书面', '邮件', '公告', '作业', '学术', '汇报', 'formal', '面试', '报告'];

function autoPurpose(card) {
  const f = card.fields;
  const text = [f.meaning, f.scene, f.context, f.point, card.group].join(' ').toLowerCase();
  const c = CASUAL_WORDS.filter((w) => text.includes(w)).length;
  const p = FORMAL_WORDS.filter((w) => text.includes(w)).length;
  return p > c ? 'formal' : 'casual';
}
// 优先级：单张卡片固定 > 本次练习选择 > 全局默认 > 自动匹配
function purposeFor(card, sessionPurpose) {
  if (card.purpose && card.purpose !== 'auto') return { mode: card.purpose, how: '卡片设置' };
  const p = sessionPurpose && sessionPurpose !== 'default' ? sessionPurpose : settings.purpose;
  if (p && p !== 'auto') return { mode: p, how: '手动选择' };
  return { mode: autoPurpose(card), how: '自动匹配' };
}
const PURPOSE_NAME = { casual: '日常口语', formal: '专业正式' };

// ---------- Excel 导入 ----------
function norm(s) { return String(s ?? '').trim(); }

function mapHeader(type, headerRow) {
  const map = {};
  const used = new Set();
  for (const f of FIELDS[type]) {
    // 先找最长关键词匹配，避免「例句」抢走「迁移例句」
    for (const m of f.match) {
      const idx = headerRow.findIndex((h, i) => !used.has(i) && norm(h).toLowerCase().includes(m.toLowerCase()));
      if (idx >= 0) { map[f.key] = idx; used.add(idx); break; }
    }
  }
  return map;
}

function findSheet(wb, name) {
  return wb.SheetNames.find((n) => n.trim().toLowerCase() === name.toLowerCase())
    || wb.SheetNames.find((n) => n.toLowerCase().includes(name.toLowerCase()));
}

function importWorkbook(wb, fileName) {
  const date = (fileName.match(/\d{4}-\d{2}-\d{2}/) || [todayStr()])[0];
  const result = { date, added: { vocab: 0, pattern: 0, review: 0 }, updated: { vocab: 0, pattern: 0, review: 0 }, same: { vocab: 0, pattern: 0, review: 0 }, tip: '', tipSame: false, missing: [] };
  let order = Object.keys(cards).length;

  for (const type of Object.keys(TYPES)) {
    const sn = findSheet(wb, TYPES[type].sheet);
    if (!sn) { result.missing.push(TYPES[type].sheet); continue; }
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, defval: '', blankrows: false });
    // 找表头行：包含关键字段关键词的那一行
    const keyF = FIELDS[type].find((f) => f.key === KEY_FIELD[type]);
    let hIdx = rows.findIndex((r) => r.some((c) => keyF.match.some((m) => norm(c).toLowerCase().includes(m.toLowerCase()))));
    if (hIdx < 0) { result.missing.push(sn + '（没找到表头）'); continue; }
    let group = date;
    if (type === 'vocab') {
      const themeCell = rows.slice(0, hIdx).flat().find((c) => /theme/i.test(norm(c)));
      if (themeCell) group = norm(themeCell).replace(/^theme\s*[:：]\s*/i, '');
    }
    const map = mapHeader(type, rows[hIdx]);
    for (const r of rows.slice(hIdx + 1)) {
      const first = norm(r[0]);
      if (type === 'review' && /^tomorrow/i.test(first)) {
        result.tip = r.slice(1).map(norm).filter(Boolean).join('\n');
        continue;
      }
      const fields = {};
      for (const f of FIELDS[type]) fields[f.key] = map[f.key] != null ? norm(r[map[f.key]]) : '';
      const key = fields[KEY_FIELD[type]];
      if (!key) continue;
      const id = type + ':' + key.toLowerCase().replace(/\s+/g, ' ');
      if (cards[id]) {
        // 已经有这张卡：内容一样就跳过，不一样就更新内容（复习进度不动）
        if (JSON.stringify(cards[id].fields) === JSON.stringify(fields) && cards[id].group === group) { result.same[type]++; continue; }
        cards[id].fields = fields;
        cards[id].group = group;
        result.updated[type]++;
      } else {
        cards[id] = { id, type, fields, group, date, order: order++, purpose: 'auto', srs: newSrs(), created: Date.now() };
        result.added[type]++;
      }
    }
  }
  // 同一天可能有多个文件（…-2026-11-29.xlsx、…-2026-11-29-2.xlsx），口语小练习按文件分别保存
  const tipKey = (fileName.match(/\d{4}-\d{2}-\d{2}(-[^.\s]+)?/) || [date])[0];
  if (result.tip) {
    result.tipSame = Object.values(tips).includes(result.tip);
    tips[tipKey] = result.tip;
    saveTips();
  }
  saveCards();
  return result;
}

function downloadTemplate() {
  const wb = XLSX.utils.book_new();
  const add = (name, aoa) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), name);
  add('Flashcards', [FIELDS.pattern.map((f) => f.label === 'Pattern' ? 'Pattern (blanks if useful)' : f.label), ['Not a single ___ has ___.', '一个……都没有……；口语常用', '实际情境：鸟食器放到阳台后，一只鸟也没来。', 'Not a single person has replied yet.']]);
  add('Review', [FIELDS.review.map((f) => f.label), ['no one 后面用第三人称单数', '原句：but no one come', 'but no one comes.', '日常描述', '完成：No one ___ to this room.'], [], ['Tomorrow’s 2-minute practice', '用今天学的句型说两分钟。']]);
  add('Vocabulary', [['Theme: 你的主题'], FIELDS.vocab.map((f) => f.label), ['bird feeder', '鸟食器', 'set up a bird feeder']]);
  XLSX.writeFile(wb, 'Daily_English_Review_模板.xlsx');
}

// ---------- 答案检查 ----------
function normEn(s) {
  return String(s || '').toLowerCase().replace(/[’‘`]/g, "'").replace(/[“”]/g, '"')
    .replace(/_+/g, '___').replace(/…/g, '...').replace(/[.!?。！？,，;；]+$/g, '').replace(/\s+/g, ' ').trim();
}
function lev(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
function localCheck(answer, refs) {
  const a = normEn(answer);
  let best = Infinity;
  for (const r of refs) {
    for (const alt of String(r).split(/\s*\/\s*/)) {
      const b = normEn(alt);
      if (!b) continue;
      if (a === b) return { verdict: 'correct', feedback: '完全正确！' };
      best = Math.min(best, lev(a, b));
    }
  }
  if (best <= (a.length > 8 ? 2 : 1)) return { verdict: 'minor', feedback: '很接近了，有一点小拼写差别，对照一下参考答案。' };
  return { verdict: 'wrong', feedback: '和参考答案不一样，看看下面的答案。' };
}

const RUBRIC = {
  casual: '练习目的：日常口语。评分宽松：只要意思对、听起来像母语者在日常聊天、群聊或 Reddit 上会说的话，就算 correct 或 acceptable。不要因为缩写、省略、口语化说法扣分。建议给出自然、随意的日常说法。',
  formal: '练习目的：专业正式。评分严格：重点检查语法、时态、单复数、冠词、用词准确度和句子结构。过于口语化或不够得体的表达算 minor。建议给出适合邮件、作业、团队公告的得体书面表达。',
};

async function aiCheck({ task, shown, reference, extra, answer, purpose }) {
  if (!settings.apiKey) throw new Error('NO_KEY');
  const prompt = `你在帮一位中文母语的英语学习者检查闪卡练习的答案。

任务：${task}
题目（学习者看到的内容）：${shown}
参考答案：${reference || '（无）'}
补充信息：${extra || '（无）'}
学习者的答案：${answer}

${RUBRIC[purpose]}

verdict 的含义：
- correct：完全正确，自然
- acceptable：和参考答案用词不同，但意思对、也自然
- minor：基本对，有拼写或小语法问题（或在专业正式标准下不够得体）
- wrong：意思或用法有明显错误，或没有完成任务

只输出一个 JSON 对象，不要输出其他文字：
{"verdict":"correct|acceptable|minor|wrong","feedback":"用中文写 1-2 句，具体指出好在哪里或错在哪里","better":"一个更自然的英文说法；如果学习者已经说得很好，就给另一种地道说法"}`;

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': settings.apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: settings.model,
      max_tokens: 1024,
      output_config: { effort: 'low' },
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || res.statusText;
    if (res.status === 401) throw new Error('API key 不正确，请在设置里检查');
    if (res.status === 429) throw new Error('请求太频繁或额度不足，稍后再试');
    throw new Error('AI 检查失败：' + msg);
  }
  if (data.stop_reason === 'refusal') throw new Error('AI 没有给出判断，请自己对照答案');
  const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('AI 返回的格式不对，请自己对照答案');
  const out = JSON.parse(m[0]);
  if (!['correct', 'acceptable', 'minor', 'wrong'].includes(out.verdict)) out.verdict = 'minor';
  return out;
}
const VERDICT = {
  correct: { label: '✅ 正确', cls: 'good', grade: 2 },
  acceptable: { label: '👍 说法不同，但也对', cls: 'good', grade: 2 },
  minor: { label: '🟡 基本对，有小问题', cls: 'mid', grade: 1 },
  wrong: { label: '❌ 还不对', cls: 'bad', grade: 0 },
};

// ---------- 发音 ----------
// 手机浏览器的几个坑：
// 1. 语音列表是异步加载的，第一次 getVoices() 常常是空的 → 监听 voiceschanged
// 2. iOS 上 cancel() 之后马上 speak() 会被吞掉 → 只有正在朗读时才 cancel，并稍等再说
// 3. 有些安卓的 lang 写成 en_US → 统一格式
// 4. utterance 没被引用时可能被回收，导致中途没声 → 用全局变量留住
// 5. iOS 偶尔卡在 paused 状态 → speak 前 resume()
const hasTTS = 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
let voiceList = [];
function loadVoices() { try { voiceList = speechSynthesis.getVoices() || []; } catch { voiceList = []; } return voiceList; }
if (hasTTS) {
  loadVoices();
  if (speechSynthesis.addEventListener) speechSynthesis.addEventListener('voiceschanged', loadVoices);
  else speechSynthesis.onvoiceschanged = loadVoices;
}
const voiceLang = (v) => String(v.lang || '').replace('_', '-').toLowerCase();
function pickVoice() {
  const all = voiceList.length ? voiceList : loadVoices();
  const en = all.filter((v) => voiceLang(v).startsWith('en'));
  const want = settings.accent.toLowerCase();
  const voice = en.find((v) => voiceLang(v) === want && v.localService) || en.find((v) => voiceLang(v) === want)
    || en.find((v) => v.localService) || en[0] || null;
  return { voice, total: all.length, en: en.length };
}
const NO_SOUND_HINT = '没有声音的话检查一下：iPhone 侧边的静音键、媒体音量（不是铃声音量）；如果是从主屏幕图标打开的，试试直接在 Safari 里打开。';
const NO_EN_VOICE = '这台设备没有英文语音。iPhone：设置 → 辅助功能 → 朗读内容 → 声音 → 英语，下载一个声音；安卓：设置 → 文字转语音 → 安装英语语音数据。';
let currentUtterance = null;
function speak(text) {
  if (!hasTTS) return toast('这个浏览器不支持朗读，换 Safari 或 Chrome 试试', 3500);
  const clean = String(text).replace(/_+/g, ' blank ').replace(/[（(].*?[)）]/g, '').trim();
  if (!clean) return;
  const { voice, total, en } = pickVoice();
  if (total > 0 && en === 0) return toast(NO_EN_VOICE, 7000);
  const u = new SpeechSynthesisUtterance(clean);
  if (voice) { u.voice = voice; u.lang = String(voice.lang).replace('_', '-'); } else u.lang = settings.accent;
  u.rate = 0.92;
  u.volume = 1;
  let ok = false;
  u.onstart = () => { ok = true; };
  u.onend = () => { ok = true; };
  u.onerror = (e) => {
    if (e.error === 'interrupted' || e.error === 'canceled') return;
    toast('朗读失败（' + (e.error || '未知原因') + '）。' + NO_SOUND_HINT, 6000);
  };
  currentUtterance = u;
  const go = () => {
    try { speechSynthesis.resume(); } catch { /* ignore */ }
    speechSynthesis.speak(u);
    setTimeout(() => { if (!ok && !speechSynthesis.speaking && currentUtterance === u) toast(NO_SOUND_HINT, 6000); }, 2500);
  };
  if (speechSynthesis.speaking || speechSynthesis.pending) {
    speechSynthesis.cancel();
    setTimeout(go, 120);
  } else {
    go(); // 直接在点击里调用，满足 iOS「必须由用户点击触发」的要求
  }
}
function ttsDiagnosis() {
  if (!hasTTS) return '❌ 这个浏览器不支持朗读';
  const { voice, total, en } = pickVoice();
  if (total === 0) return '还没读到语音列表（有些手机要先点一次发音才会加载）';
  if (en === 0) return '❌ ' + NO_EN_VOICE;
  return `✅ 找到 ${en} 个英文声音，正在用：${voice.name}（${voice.lang}）`;
}
const spk = (text) => text ? `<button class="speak" data-speak="${esc(text)}" title="朗读">🔊</button>` : '';
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-speak]');
  if (b) { e.stopPropagation(); speak(b.dataset.speak); }
});

// ---------- 页面 ----------
const app = $('#app');
let currentTab = 'home';

function setTab(tab) {
  currentTab = tab;
  document.body.classList.remove('in-session');
  $$('#tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  ({ home: renderHome, cards: renderCards, import: renderImport, settings: renderSettings })[tab]();
  window.scrollTo(0, 0);
}
$$('#tabbar button').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));

function renderHome() {
  const counts = Object.fromEntries(Object.keys(TYPES).map((t) => [t, deckCounts(t)]));
  const totalDue = Object.values(counts).reduce((a, c) => a + c.due, 0);
  const totalNew = Object.values(counts).reduce((a, c) => a + c.fresh, 0);
  const mastered = Object.values(cards).filter((c) => c.srs.state === 'review' && c.srs.interval >= 21).length;
  const doneToday = log[todayStr()]?.reviewed || 0;
  const tip = latestTips();
  const hasCards = Object.keys(cards).length > 0;

  app.innerHTML = `
    <div class="stats">
      <div class="stat"><b>🔥 ${streak()}</b><span>连续打卡天数</span></div>
      <div class="stat"><b>${doneToday}<small class="muted" style="font-size:14px"> / ${settings.dailyGoal}</small></b><span>${checkedIn(todayStr()) ? '✅ 今日已打卡' : '今日打卡进度'}</span></div>
      <div class="stat"><b>${mastered}</b><span>已掌握</span></div>
    </div>
    ${tip ? `<div class="tip"><div class="t">🗣️ 今日口语小练习 <span class="muted small">（来自 ${esc(tip.date)}）</span></div>${tip.list.map(nl).join('<hr style="border:0;border-top:1.5px dashed rgba(0,0,0,.12);margin:8px 0">')}</div>` : ''}
    <h2>今天要练 ${totalDue} 张复习 + ${totalNew} 张新卡</h2>
    ${hasCards ? '' : `<div class="panel empty">还没有卡片哦 🐣<br>去「导入」上传你的 Excel 吧<br><br><button class="btn" id="goImport">去导入</button></div>`}
    <div class="decks">
      ${Object.entries(TYPES).map(([t, v]) => `
        <button class="deck ${t}" data-deck="${t}">
          <div class="emoji">${v.emoji}</div>
          <div class="name">${v.name}</div>
          <div class="count">复习 ${counts[t].due} · 新卡 ${counts[t].fresh}</div>
        </button>`).join('')}
      <button class="deck mix" data-deck="mix">
        <div class="emoji">🍡</div>
        <div class="name">全部混合</div>
        <div class="count">复习 ${totalDue} · 新卡 ${totalNew}</div>
      </button>
    </div>
    <h2>打卡日历</h2>
    ${calendarHtml()}`;
  bindCalendar();
  $('#goImport')?.addEventListener('click', () => setTab('import'));
  $$('[data-deck]').forEach((b) => b.addEventListener('click', () => openSetup(b.dataset.deck)));
}

function seg(name, options, value) {
  return `<div class="seg" data-seg="${name}">${options.map(([v, l]) => `<button type="button" data-v="${v}" class="${v === value ? 'on' : ''}">${l}</button>`).join('')}</div>`;
}
function bindSeg(root, onChange) {
  $$('[data-seg]', root).forEach((s) => s.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    $$('button', s).forEach((x) => x.classList.toggle('on', x === b));
    onChange(s.dataset.seg, b.dataset.v);
  }));
}

function openSetup(deck) {
  const types = deck === 'mix' ? Object.keys(TYPES) : [deck];
  const q = buildQueue(types);
  if (!q.length) return toast('这里今天没有要练的卡片啦 🎉');
  const o = { ...settings.opts };
  const showDir = types.some((t) => t !== 'review');
  const title = deck === 'mix' ? '🍡 全部混合' : `${TYPES[deck].emoji} ${TYPES[deck].name}`;
  openModal(`
    <h2>${title}</h2>
    <p class="muted">这次一共 ${q.length} 张</p>
    ${showDir ? `<label class="field"><span>卡片方向</span>${seg('dir', [['zh-en', '中 → 英'], ['en-zh', '英 → 中'], ['mix', '混合']], o.dir)}</label>` : ''}
    <label class="field"><span>作答方式</span>${seg('answer', [['flip', '翻卡自评'], ['type', '输入作答']], o.answer)}</label>
    <label class="field"><span>练习目的（AI 评分标准）</span>${seg('purpose', [['default', '用默认设置'], ['casual', '日常口语'], ['formal', '专业正式']], o.purpose)}</label>
    <div class="muted small" id="setupHint"></div>
    <div class="row end" style="margin-top:16px"><button class="btn ghost" data-close>取消</button><button class="btn" id="startBtn">开始 ✨</button></div>
  `);
  const hint = () => {
    const lines = [];
    if (types.includes('pattern')) lines.push('句型卡：中→英 = 看含义写出句型；英→中 = 看句型' + (o.answer === 'type' ? '自己造一个新句子' : '回想意思'));
    if (types.includes('review')) lines.push('纠错卡：把原表达改成更自然的说法');
    if (o.answer === 'type' && !settings.apiKey) lines.push('⚠️ 还没有填 API key：句型造句和纠错没法自动判分，会改成显示答案让你自己判断。');
    $('#setupHint').innerHTML = lines.map(esc).join('<br>');
  };
  hint();
  bindSeg($('#modal'), (k, v) => { o[k] = v; hint(); });
  $('#startBtn').addEventListener('click', () => {
    settings.opts = o; saveSettings(); closeModal();
    startSession(types, o);
  });
}

// ---------- 练习 ----------
let session = null;

function startSession(types, opts) {
  session = { types, opts, queue: buildQueue(types), done: 0, total: 0, stats: { 0: 0, 1: 0, 2: 0 } };
  session.total = session.queue.length;
  document.body.classList.add('in-session');
  nextCard();
}

function endSession() {
  document.body.classList.remove('in-session');
  session = null;
  setTab('home');
}

function nextCard() {
  if (!session) return;
  const id = session.queue.shift();
  if (!id || !cards[id]) {
    if (session.queue.length) return nextCard();
    return renderDone();
  }
  const card = cards[id];
  let dir = session.opts.dir;
  if (card.type === 'review') dir = 'zh-en';
  else if (dir === 'mix') dir = Math.random() < 0.5 ? 'zh-en' : 'en-zh';
  renderCard(card, dir);
}

function renderDone() {
  const s = session.stats;
  app.innerHTML = `<div class="done panel"><div class="big">🎉</div><h2>今天这一组完成啦！</h2>
    <p>记得 ${s[2]} · 模糊 ${s[1]} · 忘了 ${s[0]}</p>
    <p class="muted">忘了和模糊的卡片会按记忆曲线很快再出现，记得的会隔几天再来。</p>
    <div class="row" style="justify-content:center;gap:10px;flex-wrap:wrap">
      ${session.undo ? `<button class="btn ghost" id="undoBtn">↩ 改一下最后一张<kbd>Q</kbd></button>` : ''}
      <button class="btn" id="backHome">回到首页</button>
    </div></div>`;
  $('#backHome').addEventListener('click', endSession);
  $('#undoBtn')?.addEventListener('click', goBack);
  confetti();
  syncSoon();
}

function confetti() {
  const em = ['🎉', '✨', '🌸', '🥝', '💖', '⭐'];
  for (let i = 0; i < 24; i++) {
    const s = document.createElement('div');
    s.className = 'confetti';
    s.textContent = em[i % em.length];
    s.style.left = Math.random() * 100 + 'vw';
    s.style.animationDelay = Math.random() * 0.6 + 's';
    document.body.appendChild(s);
    setTimeout(() => s.remove(), 2600);
  }
}

// 根据卡片类型和方向，决定正面、背面和检查方式
function cardView(card, dir, answerMode) {
  const f = card.fields, sh = settings.show;
  const backItem = (label, val, speakIt) => val ? `<div class="back-item"><b>${esc(label)}</b>${nl(val)}${speakIt ? spk(val) : ''}</div>` : '';
  if (card.type === 'vocab') {
    if (dir === 'en-zh') {
      return {
        ask: answerMode === 'type' ? '写出中文意思' : '想一想中文意思',
        front: `${esc(f.en)} ${spk(f.en)}`,
        sub: '',
        back: `<div class="back-main">${esc(f.zh)}</div>${sh.collocation ? backItem('搭配', f.collocation, true) : ''}`,
        check: { kind: 'ai', task: '看英文单词或短语，写出中文意思', shown: f.en, reference: f.zh, extra: f.collocation },
      };
    }
    return {
      ask: answerMode === 'type' ? '输入英文' : '想一想英文怎么说',
      front: esc(f.zh),
      sub: '',
      back: `<div class="back-main">${esc(f.en)} ${spk(f.en)}</div>${sh.collocation ? backItem('搭配', f.collocation, true) : ''}`,
      check: { kind: 'local', refs: [f.en], task: '看中文写出英文单词或短语（同义词也可以接受）', shown: f.zh, reference: f.en, extra: f.collocation },
    };
  }
  if (card.type === 'pattern') {
    if (dir === 'en-zh') {
      return {
        ask: answerMode === 'type' ? '用这个句型造一个新句子' : '回想意思，并在心里造一个句子',
        front: `${esc(f.pattern)} ${spk(f.pattern)}`,
        sub: '',
        back: `<div class="back-main">${nl(f.meaning)}</div>${sh.example ? backItem('迁移例句', f.example, true) : ''}${sh.context ? backItem('我的原句或实际情境', f.context) : ''}`,
        check: { kind: 'ai', task: '用给定句型造一个新的英文句子。判断是否正确使用了这个句型、句子是否自然。不要求和参考例句一样。', shown: f.pattern, reference: '参考例句：' + f.example, extra: '句型含义：' + f.meaning },
      };
    }
    return {
      ask: answerMode === 'type' ? '写出这个英文句型' : '想一想英文句型',
      front: nl(f.meaning),
      sub: sh.context && f.context ? nl(f.context) : '',
      back: `<div class="back-main">${esc(f.pattern)} ${spk(f.pattern)}</div>${sh.example ? backItem('迁移例句', f.example, true) : ''}`,
      check: { kind: 'ai', localFirst: [f.pattern], task: '看中文含义和情境，写出对应的英文句型（可以用 ___ 表示空位；写成完整句子也可以，只要用对了句型）', shown: f.meaning + '；' + f.context, reference: f.pattern, extra: '例句：' + f.example },
    };
  }
  // review
  return {
    ask: answerMode === 'type' ? '改成更自然 / 更正确的说法' : '想一想怎么说更自然',
    front: nl(f.original),
    sub: sh.scene && f.scene ? '📍 ' + esc(f.scene) : '',
    back: `<div class="back-main">${nl(f.better)} ${spk(f.better.split(' / ')[0])}</div>${sh.point ? backItem('要点', f.point) : ''}`,
    drill: sh.drill ? f.drill : '',
    check: { kind: 'ai', localFirst: [f.better], task: '把学习者自己原来的表达改成更自然、正确的英文说法', shown: f.original, reference: f.better, extra: '要点：' + f.point + '；场景：' + f.scene },
  };
}

// 回退上一张：只保留最近一次评分前的状态，所以最多只能退一步
function goBack() {
  const u = session?.undo;
  if (!u || !cards[u.cardId]) return;
  session.undo = null;
  const card = cards[u.cardId];
  card.srs = u.srs;
  if (u.logEntry) log[u.logDay] = u.logEntry; else delete log[u.logDay];
  session.queue = u.queue;
  session.done = u.done;
  session.total = u.total;
  session.stats = u.stats;
  saveLog();
  saveCards();
  renderCard(card, u.dir, u.grade);
}

// prevGrade 不为空时，是回退回来的卡片：直接显示答案，标出上次选的评分，可以重新选
function renderCard(card, dir, prevGrade = null) {
  const answerMode = session.opts.answer;
  const back = prevGrade != null;
  const v = cardView(card, dir, answerMode);
  const pct = session.total ? Math.round((session.done / session.total) * 100) : 0;
  app.innerHTML = `
    <div class="session-top">
      <button class="close" id="quit" title="结束">✕</button>
      ${!back && session.undo ? `<button class="close undo" id="undoBtn" title="回到上一张（键盘 Q）">↩</button>` : ''}
      <div class="progress"><i style="width:${pct}%"></i></div>
      <span class="muted small">${session.queue.length + 1} 张</span>
    </div>
    <div class="flash">
      <span class="tag ${card.type}">${TYPES[card.type].emoji} ${TYPES[card.type].name}${card.srs.state === 'new' ? ' · 新' : ''}</span>
      <div class="ask">${esc(v.ask)}</div>
      <div class="front">${v.front}</div>
      ${v.sub ? `<div class="sub">${v.sub}</div>` : ''}
      ${back ? `<div class="feedback mid">↩ 回到了上一张。上次选的是「${GRADE_NAME[prevGrade]}」（框出来的那个），可以重新选；按原来的也行。</div>` : ''}
      ${answerMode === 'type' && !back ? `<div class="answer-box"><textarea id="answer" rows="2" placeholder="在这里输入你的答案…" autocapitalize="off" autocomplete="off" spellcheck="false"></textarea></div>` : ''}
      <div id="result"></div>
      <div id="back" hidden><hr>${v.back}
        ${v.drill ? `<div class="extra"><b>✏️ 附加题（可跳过）：</b>${nl(v.drill)}
          <textarea id="drillAns" rows="2" placeholder="可以试试写一下…" style="margin-top:6px"></textarea>
          <div class="row end" style="margin-top:6px"><button class="btn small lav" id="drillCheck">AI 看看</button></div><div id="drillResult"></div></div>` : ''}
      </div>
    </div>
    <div id="actions" class="row" style="margin-top:14px">
      ${answerMode === 'type' ? `<button class="btn ghost" id="skipCheck">不会，看答案</button><button class="btn grow" id="checkBtn">检查</button>` : `<button class="btn grow" id="flipBtn">翻面看答案<kbd>空格</kbd></button>`}
    </div>
    <div id="grades" class="grades" hidden>
      <button class="btn red" data-grade="0">😵 忘了<kbd>3</kbd></button>
      <button class="btn sun" data-grade="1">🤔 模糊<kbd>2</kbd></button>
      <button class="btn mint" data-grade="2">😊 记得<kbd>1</kbd></button>
    </div>`;

  $('#quit').addEventListener('click', () => { if (confirmQuit()) { if (session.done > 0) syncSoon(); endSession(); } });
  const showBack = (hint) => {
    $('#back').hidden = false;
    $('#actions').hidden = true;
    $('#grades').hidden = false;
    if (hint != null) $(`[data-grade="${hint}"]`).classList.add('hint');
    // 让焦点离开答案输入框，这样可以直接按 1/2/3 评分
    if (document.activeElement && document.activeElement.id === 'answer') document.activeElement.blur();
    bindDrill(card);
  };
  $('#undoBtn')?.addEventListener('click', goBack);
  $('#flipBtn')?.addEventListener('click', () => showBack());
  $('#skipCheck')?.addEventListener('click', () => showBack(0));
  const ans = $('#answer');
  if (ans) {
    ans.focus();
    ans.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#checkBtn').click(); } });
  }
  $('#checkBtn')?.addEventListener('click', async () => {
    const answer = ans.value.trim();
    if (!answer) return toast('先写一下答案吧～');
    $('#checkBtn').disabled = true;
    $('#skipCheck').disabled = true;
    const out = await runCheck(card, v.check, answer, $('#result'));
    showBack(out ? VERDICT[out.verdict].grade : null);
  });
  $$('[data-grade]').forEach((b) => b.addEventListener('click', () => {
    const g = Number(b.dataset.grade);
    // 评分前先存一份，用来回退
    const t = todayStr();
    session.undo = {
      cardId: card.id, dir, grade: g, srs: { ...card.srs },
      logDay: t, logEntry: log[t] ? JSON.parse(JSON.stringify(log[t])) : null,
      queue: [...session.queue], done: session.done, total: session.total, stats: { ...session.stats },
    };
    schedule(card, g);
    session.stats[g]++;
    session.done++;
    // 当天要再练的卡片放回队列后面
    if (card.srs.due - Date.now() < 20 * MIN) {
      const pos = Math.min(session.queue.length, 3 + Math.floor(Math.random() * 3));
      session.queue.splice(pos, 0, card.id);
      session.total++;
    }
    nextCard();
  }));
  if (back) showBack(prevGrade);
}

const GRADE_NAME = { 0: '忘了', 1: '模糊', 2: '记得' };

// 电脑端快捷键：空格翻面，1/2/3 = 记得/模糊/忘了，Q = 回到上一张。在输入框里打字时不拦截。
document.addEventListener('keydown', (e) => {
  if (!session || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
  if (!$('#modal').classList.contains('hidden')) return;
  const t = e.target;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  const visible = (sel) => { const el = $(sel); return el && !el.disabled && !el.closest('[hidden]') ? el : null; };
  if (e.code === 'Space' || e.key === ' ') {
    e.preventDefault(); // 不滚动页面，也不触发当前聚焦按钮的点击
    if (!e.repeat) visible('#flipBtn')?.click();
    return;
  }
  if ((e.key === 'q' || e.key === 'Q') && !e.repeat) {
    const b = visible('#undoBtn');
    if (b) { e.preventDefault(); b.click(); }
    return;
  }
  const g = { 1: 2, 2: 1, 3: 0 }[e.key]; // 1 = 记得，2 = 模糊，3 = 忘了
  if (g != null && !e.repeat) {
    const b = visible(`#grades [data-grade="${g}"]`);
    if (b) { e.preventDefault(); b.click(); }
  }
});

function confirmQuit() {
  return session.done === 0 || window.confirm('确定结束这次练习吗？已经练过的进度会保存。');
}

async function runCheck(card, check, answer, box) {
  const purpose = purposeFor(card, session?.opts.purpose);
  const show = (out, modeText) => {
    const v = VERDICT[out.verdict];
    box.innerHTML = `<div class="feedback ${v.cls}"><div class="mode">${esc(modeText)}</div><b>${v.label}</b><div>${esc(out.feedback || '')}</div>
      ${out.better ? `<div style="margin-top:4px">💡 ${esc(out.better)} ${spk(out.better)}</div>` : ''}</div>`;
    return out;
  };
  // 本地先比对（词汇拼写、句型/纠错完全一致时不用花 AI）
  const refs = check.refs || check.localFirst;
  if (refs) {
    const local = localCheck(answer, refs);
    if (local.verdict === 'correct' || (check.kind === 'local' && local.verdict === 'minor')) return show(local, '本地拼写比对');
    if (check.kind === 'local' && !settings.apiKey) return show(local, '本地拼写比对');
  }
  if (!settings.apiKey) {
    box.innerHTML = `<div class="feedback mid">还没填 API key，这题没法自动判分。对照下面的答案，自己选一个吧 🙂</div>`;
    return null;
  }
  box.innerHTML = `<div class="feedback mid"><span class="spinner"></span> AI 正在看你的答案…</div>`;
  try {
    const out = await aiCheck({ ...check, answer, purpose: purpose.mode });
    return show(out, `按「${PURPOSE_NAME[purpose.mode]}」评分（${purpose.how}）`);
  } catch (e) {
    box.innerHTML = `<div class="feedback mid">${esc(e.message === 'NO_KEY' ? '还没填 API key' : e.message)}。对照下面的答案自己判断吧。</div>`;
    return null;
  }
}

function bindDrill(card) {
  const btn = $('#drillCheck');
  if (!btn || btn.dataset.bound) return;
  btn.dataset.bound = '1';
  btn.addEventListener('click', async () => {
    const a = $('#drillAns').value.trim();
    if (!a) return toast('先写一下吧～');
    btn.disabled = true;
    await runCheck(card, { kind: 'ai', task: '完成一道开放式小练习：' + card.fields.drill, shown: card.fields.drill, reference: '', extra: '相关要点：' + card.fields.point + '；更自然的说法：' + card.fields.better }, a, $('#drillResult'));
    btn.disabled = false;
  });
}

// ---------- 卡片管理 ----------
let cardFilter = { type: 'all', q: '' };

function dueText(c) {
  if (c.srs.state === 'new') return '新卡';
  const d = Math.round((c.srs.due - dayStart(0)) / DAY);
  if (isDue(c)) return '待复习';
  return d <= 0 ? '今天稍后' : `${d} 天后复习`;
}

function renderCards() {
  const list = Object.values(cards)
    .filter((c) => cardFilter.type === 'all' || c.type === cardFilter.type)
    .filter((c) => !cardFilter.q || JSON.stringify(c.fields).toLowerCase().includes(cardFilter.q.toLowerCase()))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.order - b.order);
  app.innerHTML = `
    <h2>🗂️ 我的卡片 <span class="muted">(${Object.keys(cards).length})</span></h2>
    <p class="muted small" style="margin-top:-6px">${Object.entries(TYPES).map(([t, v]) => `${v.emoji} ${v.name} ${Object.values(cards).filter((c) => c.type === t).length}`).join(' · ')} · <a href="#" id="toHistory">按日期查看 / 上传记录</a></p>
    <div class="row" style="margin-bottom:10px">
      <input type="search" id="q" class="grow" placeholder="搜索…" value="${esc(cardFilter.q)}" style="flex:1;min-width:140px">
      <select id="ft" style="width:auto">
        <option value="all">全部</option>
        ${Object.entries(TYPES).map(([t, v]) => `<option value="${t}" ${cardFilter.type === t ? 'selected' : ''}>${v.emoji} ${v.name}</option>`).join('')}
      </select>
    </div>
    <div id="list">${list.length ? list.slice(0, 300).map((c) => {
      const f = c.fields;
      const sub = c.type === 'vocab' ? f.zh : c.type === 'pattern' ? f.meaning : f.better;
      return `<div class="card-item" data-id="${esc(c.id)}"><div class="k">${TYPES[c.type].emoji} ${esc(f[KEY_FIELD[c.type]])}</div>
        <div class="z">${esc(sub)}</div><div class="m">${esc(c.group)} · ${dueText(c)}${c.purpose !== 'auto' ? ' · ' + PURPOSE_NAME[c.purpose] : ''}</div></div>`;
    }).join('') : '<div class="empty">没有找到卡片</div>'}</div>`;
  $('#q').addEventListener('input', (e) => { cardFilter.q = e.target.value; clearTimeout(renderCards._t); renderCards._t = setTimeout(() => { renderCards(); const q = $('#q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }, 250); });
  $('#toHistory').addEventListener('click', (e) => { e.preventDefault(); setTab('import'); setTimeout(() => $('#history')?.scrollIntoView({ behavior: 'smooth' }), 50); });
  $('#ft').addEventListener('change', (e) => { cardFilter.type = e.target.value; renderCards(); });
  $$('.card-item').forEach((el) => el.addEventListener('click', () => editCard(el.dataset.id)));
}

function editCard(id) {
  const c = cards[id];
  openModal(`
    <h2>${TYPES[c.type].emoji} 编辑卡片</h2>
    ${FIELDS[c.type].map((f) => `<label class="field"><span>${esc(f.label)}</span><textarea data-f="${f.key}" rows="2">${esc(c.fields[f.key])}</textarea></label>`).join('')}
    <label class="field"><span>分组</span><input type="text" id="eg" value="${esc(c.group)}"></label>
    ${c.type !== 'vocab' ? `<label class="field"><span>练习目的（AI 评分标准）</span>
      <select id="ep"><option value="auto">自动匹配（现在会判断为：${PURPOSE_NAME[autoPurpose(c)]}）</option><option value="casual">固定为日常口语</option><option value="formal">固定为专业正式</option></select></label>` : ''}
    <p class="muted small">复习次数 ${c.srs.reps} · 忘记 ${c.srs.lapses} 次 · ${dueText(c)}</p>
    <div class="row">
      <button class="btn ghost small" id="reset">重置进度</button>
      <button class="btn ghost small" id="del" style="color:var(--red)">删除</button>
      <span class="grow"></span>
      <button class="btn ghost" data-close>取消</button><button class="btn" id="save">保存</button>
    </div>`);
  if ($('#ep')) $('#ep').value = c.purpose || 'auto';
  $('#save').addEventListener('click', () => {
    $$('[data-f]').forEach((t) => { c.fields[t.dataset.f] = t.value.trim(); });
    c.group = $('#eg').value.trim();
    if ($('#ep')) c.purpose = $('#ep').value;
    saveCards(); closeModal(); renderCards(); toast('已保存'); syncSoon();
  });
  $('#reset').addEventListener('click', () => { if (confirm('把这张卡片恢复成新卡吗？')) { c.srs = newSrs(); saveCards(); closeModal(); renderCards(); } });
  $('#del').addEventListener('click', () => { if (confirm('确定删除这张卡片吗？')) { delete cards[id]; saveCards(); closeModal(); renderCards(); syncSoon(); } });
}

// ---------- 导入页 ----------
function renderImport() {
  app.innerHTML = `
    <h2>📥 导入 Excel</h2>
    <div class="panel">
      <p>上传每天的复习表（.xlsx）。app 会读取 <b>Flashcards</b>、<b>Review</b>、<b>Vocabulary</b> 三个 sheet。</p>
      <ul class="muted small">
        <li>文件名里的日期（比如 2026-11-28）会记成学习日期</li>
        <li>重复的句型或单词只会更新内容，不会清掉复习进度</li>
        <li>Review 里的「Tomorrow’s 2-minute practice」会显示在首页</li>
      </ul>
      <input type="file" id="file" accept=".xlsx,.xls" multiple hidden>
      <div class="row"><button class="btn" id="pick">选择 Excel 文件</button><button class="btn ghost" id="tpl">下载空白模板</button></div>
      <div id="importResult" style="margin-top:12px"></div>
    </div>
    ${historyHtml()}`;
  $('#pick').addEventListener('click', () => $('#file').click());
  $('#tpl').addEventListener('click', () => { if (!window.XLSX) return toast('Excel 组件还没加载好，检查一下网络'); downloadTemplate(); });
  $('#file').addEventListener('change', async (e) => {
    if (!window.XLSX) return toast('Excel 组件还没加载好，检查一下网络');
    const out = [];
    for (const file of e.target.files) {
      try {
        const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
        const r = importWorkbook(wb, file.name);
        imports.unshift({ name: file.name, at: Date.now(), date: r.date, added: r.added, updated: r.updated, same: r.same, tip: !!r.tip });
        imports = imports.slice(0, 200);
        saveImports();
        out.push(`<div class="feedback good" style="margin-bottom:8px"><b>✅ ${esc(file.name)}</b><br>
          ${Object.entries(TYPES).map(([t, v]) => `${v.emoji} ${v.name}：新增 ${r.added[t]}，更新 ${r.updated[t]}${r.same[t] ? `，已存在 ${r.same[t]}` : ''}`).join('<br>')}
          ${r.tip ? (r.tipSame ? '<br>🗣️ 口语小练习之前已经有了，没有重复添加' : '<br>🗣️ 已保存口语小练习') : ''}
          ${Object.values(r.added).every((n) => n === 0) && Object.values(r.updated).every((n) => n === 0) && Object.values(r.same).some((n) => n > 0) ? '<br>♻️ 这个文件之前已经导入过了，没有产生重复卡片' : ''}
          ${r.missing.length ? `<br>⚠️ 没找到：${esc(r.missing.join('、'))}` : ''}</div>`);
      } catch (err) {
        out.push(`<div class="feedback bad"><b>❌ ${esc(file.name)}</b> 读取失败：${esc(err.message)}</div>`);
      }
    }
    $('#importResult').querySelector('#goHome')?.remove();
    $('#importResult').insertAdjacentHTML('beforeend', out.join('') + `<button class="btn mint" id="goHome">去练习 →</button>`);
    $('#history').outerHTML = historyHtml();
    syncSoon();
    $('#goHome').addEventListener('click', () => setTab('home'));
    e.target.value = '';
  });
}

// 上传记录 + 按学习日期统计（统计直接从卡片算，所以一定和卡片总数对得上）
function historyHtml() {
  const sum = (o) => Object.values(o || {}).reduce((a, n) => a + n, 0);
  const byDate = {};
  for (const c of Object.values(cards)) {
    const d = (byDate[c.date] = byDate[c.date] || { vocab: 0, pattern: 0, review: 0 });
    d[c.type]++;
  }
  const dates = Object.keys(byDate).sort().reverse();
  const fmt = (ms) => new Date(ms).toLocaleString('zh-CN', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  return `<div id="history">
    <div class="panel">
      <h3>📊 卡片统计 <span class="muted small">共 ${Object.keys(cards).length} 张</span></h3>
      ${dates.length ? dates.map((d) => `<div class="row" style="justify-content:space-between;padding:4px 0;border-bottom:1px dashed var(--line)">
        <b>${esc(d)}</b><span class="small">${Object.entries(TYPES).map(([t, v]) => `${v.emoji} ${byDate[d][t]}`).join(' · ')} = ${sum(byDate[d])} 张</span></div>`).join('')
        : '<p class="muted small">还没有卡片</p>'}
      <p class="muted small">同一天上传的多个文件会算在同一个日期下；不同文件里相同的词条只算一张。</p>
    </div>
    <div class="panel">
      <h3>📜 上传记录</h3>
      ${imports.length ? imports.slice(0, 50).map((r) => `<div style="padding:6px 0;border-bottom:1px dashed var(--line)">
        <div class="row" style="justify-content:space-between"><b class="small" style="word-break:break-all">${esc(r.name)}</b><span class="muted small">${fmt(r.at)}</span></div>
        <div class="small">新增 ${sum(r.added)} · 更新 ${sum(r.updated)} · 已存在 ${sum(r.same)}${r.tip ? ' · 🗣️ 口语小练习' : ''}</div></div>`).join('')
        : '<p class="muted small">这个功能加上之后的上传才会有记录。之前导入的卡片可以看上面的「卡片统计」。</p>'}
    </div>
  </div>`;
}

// ---------- 设置页 ----------
function renderSettings() {
  const s = settings;
  const showOpts = [
    ['collocation', '词汇卡：搭配'], ['context', '句型卡：我的原句或实际情境'], ['example', '句型卡：迁移例句'],
    ['point', '纠错卡：要点'], ['scene', '纠错卡：场景'], ['drill', '纠错卡：微练习（附加题）'],
  ];
  app.innerHTML = `
    <h2>⚙️ 设置</h2>
    <div class="panel">
      <h3>🤖 AI 检查</h3>
      <label class="field"><span>Claude API key（只保存在这个浏览器里）</span><input type="password" id="key" value="${esc(s.apiKey)}" placeholder="sk-ant-…" autocomplete="off"></label>
      <label class="field"><span>模型</span><select id="model">
        <option value="claude-haiku-5-5">Haiku（便宜，推荐）</option>
        <option value="claude-sonnet-5-5">Sonnet（更聪明，贵一些）</option></select></label>
      <label class="field"><span>默认练习目的（AI 评分标准）</span>${seg('purpose', [['auto', '自动匹配'], ['casual', '日常口语'], ['formal', '专业正式']], s.purpose)}</label>
      <p class="muted small">自动匹配：根据卡片的「语域」「场景」等字段判断，比如写着「口语」就按日常口语，写着「专业」「正式」就按专业正式；判断不出来时按日常口语。</p>
      <div class="row"><button class="btn ghost small" id="testKey">测试一下 key</button><span id="testOut" class="muted small"></span></div>
    </div>
    <div class="panel">
      <h3>📅 每日学习</h3>
      <label class="field"><span>每日打卡门槛（当天复习够这么多张不同的卡片就算打卡成功；复习卡和新卡都算，同一张卡练几次都只算 1 张。每天从凌晨 4 点开始算）</span><input type="number" id="goal" min="1" max="1000" value="${s.dailyGoal}"></label>
      <label class="field"><span>每种卡片每天的新卡上限</span><input type="number" id="npd" min="0" max="500" value="${s.newPerDay}"></label>
      <label class="field"><span>发音</span>${seg('accent', [['en-US', '🇺🇸 美音'], ['en-GB', '🇬🇧 英音']], s.accent)}</label>
      <div class="row"><button class="btn ghost small" id="ttsTest">🔊 测试发音</button><span id="ttsOut" class="muted small"></span></div>
    </div>
    <div class="panel">
      <h3>🃏 卡片背面显示</h3>
      ${showOpts.map(([k, l]) => `<label class="check"><input type="checkbox" data-show="${k}" ${s.show[k] ? 'checked' : ''}> ${l}</label>`).join('')}
    </div>
    <div class="panel">
      <h3>☁️ GitHub 同步</h3>
      <p class="muted small">把备份和打卡摘要存到你的私有 GitHub 仓库。换设备时可以从云端恢复。token 只保存在这个浏览器里，不会被同步，也不会进备份。</p>
      <div class="row">
        <label class="field grow" style="margin:4px 0"><span>GitHub 用户名</span><input type="text" id="ghOwner" value="${esc(gh.owner)}" autocapitalize="off"></label>
        <label class="field grow" style="margin:4px 0"><span>数据仓库名</span><input type="text" id="ghRepo" value="${esc(gh.repo)}" autocapitalize="off"></label>
      </div>
      <label class="field"><span>GitHub token（只对数据仓库有读写权限的那一把）</span><input type="password" id="ghToken" value="${esc(gh.token)}" placeholder="github_pat_…" autocomplete="off"></label>
      <label class="check"><input type="checkbox" id="ghAuto" ${gh.auto ? 'checked' : ''}> 每次练完、导入或编辑卡片后自动上传</label>
      <p class="muted small" style="margin:2px 0 0">打开 app 时会自动检查云端，有别的设备更新的数据就自动拉下来。</p>
      <div class="row" style="margin-top:8px">
        <button class="btn small mint" id="ghUp">立即同步</button>
        <button class="btn ghost small" id="ghDown">从云端恢复</button>
        <span id="ghOut" class="muted small">${syncState.at ? '上次同步：' + new Date(syncState.at).toLocaleString('zh-CN', { hour12: false }) : '还没同步过'}</span>
      </div>
    </div>
    <div class="panel">
      <h3>💾 备份</h3>
      <p class="muted small">数据只存在这个浏览器里。换设备或清理浏览器前，记得先导出备份。备份里不包含 API key。</p>
      <div class="row">
        <button class="btn ghost small" id="exp">导出备份</button>
        <button class="btn ghost small" id="imp">导入备份</button>
        <input type="file" id="impFile" accept=".json" hidden>
        <button class="btn ghost small" id="wipe" style="color:var(--red)">清空所有数据</button>
      </div>
    </div>
    <p class="muted small" style="text-align:center">Kiwi Flashcards · 共 ${Object.keys(cards).length} 张卡片</p>`;

  $('#model').value = s.model;
  $('#key').addEventListener('change', (e) => { s.apiKey = e.target.value.trim(); saveSettings(); toast('API key 已保存'); });
  $('#model').addEventListener('change', (e) => { s.model = e.target.value; saveSettings(); });
  $('#goal').addEventListener('change', (e) => { s.dailyGoal = Math.max(1, Number(e.target.value) || 1); e.target.value = s.dailyGoal; saveSettings(); toast('打卡门槛已更新'); });
  $('#npd').addEventListener('change', (e) => { s.newPerDay = Math.max(0, Number(e.target.value) || 0); saveSettings(); });
  bindSeg(app, (k, v) => { s[k] = v; saveSettings(); if (k === 'accent') { speak('Hello! Nice to meet you.'); $('#ttsOut').textContent = ttsDiagnosis(); } });
  $('#ttsTest').addEventListener('click', () => {
    speak('Hello! Nice to meet you.');
    $('#ttsOut').textContent = ttsDiagnosis();
    setTimeout(() => { $('#ttsOut') && ($('#ttsOut').textContent = ttsDiagnosis()); }, 800);
  });
  $$('[data-show]').forEach((cb) => cb.addEventListener('change', () => { s.show[cb.dataset.show] = cb.checked; saveSettings(); }));
  $('#testKey').addEventListener('click', async () => {
    s.apiKey = $('#key').value.trim(); saveSettings();
    $('#testOut').innerHTML = '<span class="spinner"></span>';
    try {
      const r = await aiCheck({ task: '看中文写英文', shown: '鸟食器', reference: 'bird feeder', extra: '', answer: 'bird feeder', purpose: 'casual' });
      $('#testOut').textContent = r.verdict === 'correct' || r.verdict === 'acceptable' ? '✅ 可以用！' : '✅ 连上了';
    } catch (e) { $('#testOut').textContent = '❌ ' + (e.message === 'NO_KEY' ? '先填 key' : e.message); }
  });
  const ghSave = () => {
    const before = gh.token + gh.owner + gh.repo;
    gh.owner = $('#ghOwner').value.trim(); gh.repo = $('#ghRepo').value.trim(); gh.token = $('#ghToken').value.trim(); gh.auto = $('#ghAuto').checked; saveGh();
    return before !== gh.token + gh.owner + gh.repo;
  };
  ['#ghOwner', '#ghRepo', '#ghToken', '#ghAuto'].forEach((sel) => $(sel).addEventListener('change', () => { if (ghSave() && gh.token) pullOnOpen({ force: true }); }));
  const ghOut = (html) => { $('#ghOut').innerHTML = html; };
  $('#ghUp').addEventListener('click', async () => {
    ghSave();
    ghOut('<span class="spinner"></span> 同步中…');
    try {
      let r = await syncUp();
      if (r === 'conflict') {
        const msg = Object.keys(cards).length === 0
          ? '这台设备上还没有卡片，但云端已经有数据了。\n\n建议点「取消」，再点「从云端恢复」。\n确定要用空数据覆盖云端吗？'
          : '云端有另一台设备更新过的数据。\n\n点「确定」用这台设备的数据覆盖云端；点「取消」不同步（可以改用「从云端恢复」）。';
        if (confirm(msg)) r = await syncUp({ force: true });
      }
      ghOut(r === 'ok' ? '✅ 上次同步：' + new Date(syncState.at).toLocaleString('zh-CN', { hour12: false }) : '没有同步');
    } catch (e) { ghOut('❌ ' + esc(e.message)); }
  });
  $('#ghDown').addEventListener('click', async () => {
    ghSave();
    if (!confirm('从云端恢复会用云端的备份替换这台设备上的卡片和学习记录，确定吗？')) return;
    ghOut('<span class="spinner"></span> 下载中…');
    try {
      const d = await syncDown();
      toast(`已从云端恢复 ${Object.keys(d.cards).length} 张卡片`);
      renderSettings();
    } catch (e) { ghOut('❌ ' + esc(e.message)); }
  });
  $('#exp').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(makeBackup(), null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `kiwi-flashcards-备份-${todayStr()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $('#imp').addEventListener('click', () => $('#impFile').click());
  $('#impFile').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (d.app !== 'kiwiflashcards' || !d.cards) throw new Error('不是 Kiwi Flashcards 的备份文件');
      if (!confirm(`导入后会用备份（${Object.keys(d.cards).length} 张卡片）替换现在的数据，确定吗？`)) return;
      applyBackup(d);
      toast('备份已导入'); renderSettings();
    } catch (err) { toast('导入失败：' + err.message, 3500); }
    e.target.value = '';
  });
  $('#wipe').addEventListener('click', () => {
    if (!confirm('确定清空所有卡片和学习记录吗？这一步不能撤销（建议先导出备份）。')) return;
    cards = {}; log = {}; tips = {}; imports = []; saveImports();
    saveCards(); saveLog(); saveTips();
    toast('已清空'); renderSettings();
  });
}

// ---------- 备份 ----------
// 备份里永远不包含 Claude API key 和 GitHub token
function makeBackup() {
  const { apiKey, ...rest } = settings;
  return { app: 'kiwiflashcards', version: 1, exported: new Date().toISOString(), cards, settings: rest, log, tips, imports };
}
function applyBackup(d) {
  if (d.app !== 'kiwiflashcards' || !d.cards) throw new Error('不是 Kiwi Flashcards 的备份文件');
  cards = d.cards; log = d.log || {}; tips = d.tips || {}; imports = d.imports || [];
  saveImports();
  settings = deepMerge(deepMerge(structuredClone(DEFAULT_SETTINGS), d.settings || {}), { apiKey: settings.apiKey });
  fixLog();
  markDirty.off = true;
  saveCards(); saveLog(); saveTips(); saveSettings();
  markDirty.off = false;
}

// ---------- GitHub 云端同步 ----------
// 把 backup.json（完整备份）和 status.json（打卡摘要，给 Muse 读）写进一个私有仓库。
// token 单独存在 fc_gh 里，不进备份，也不会被同步上去。
const GH_API = 'https://api.github.com';
let gh = Object.assign({ owner: 'ChelseaChangZ', repo: 'kiwiflashcards-data', token: '', auto: true }, store.get('fc_gh', {}));
let syncState = store.get('fc_sync', { at: 0 });
const saveGh = () => store.set('fc_gh', gh);
const saveSync = () => store.set('fc_sync', syncState);
const deviceId = store.get('fc_device', null) || (() => { const id = Math.random().toString(36).slice(2, 10); store.set('fc_device', id); return id; })();

function b64encode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function b64decode(b64) {
  const bin = atob(String(b64).replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}
async function ghFetch(path, opts = {}) {
  const url = `${GH_API}/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/contents/${path}`;
  const res = await fetch(url, {
    ...opts,
    cache: 'no-store',
    headers: {
      Authorization: 'Bearer ' + gh.token,
      Accept: opts.raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  if (res.status === 404 && !opts.body) return null;
  if (!res.ok) {
    if (res.status === 401) throw new Error('GitHub token 不对或已过期');
    if (res.status === 403) throw new Error('token 没有这个仓库的权限（需要 Contents 读写）');
    if (res.status === 404) throw new Error('找不到这个仓库，检查一下仓库名和 token 的仓库范围');
    throw new Error('GitHub 返回错误 ' + res.status);
  }
  return opts.raw ? res.text() : res.json();
}
async function ghPut(path, text, sha, message) {
  return ghFetch(path, { method: 'PUT', body: JSON.stringify({ message, content: b64encode(text), ...(sha ? { sha } : {}) }) });
}

function countDue(untilMs) {
  const out = {};
  let total = 0;
  for (const t of Object.keys(TYPES)) {
    const list = Object.values(cards).filter((c) => c.type === t);
    const review = list.filter((c) => c.srs.state !== 'new' && c.srs.due < untilMs).length;
    const fresh = Math.min(list.filter((c) => c.srs.state === 'new').length, settings.newPerDay);
    out[t] = { review, new: fresh };
    total += review + fresh;
  }
  out.total = total;
  return out;
}
function statusSummary() {
  const now = new Date();
  const day = (offset) => { const d = new Date(); d.setDate(d.getDate() + offset); return todayStr(d); };
  const dayInfo = (ds) => ({ date: ds, reviewed: log[ds]?.reviewed || 0, goal: goalFor(ds), checkedIn: checkedIn(ds) });
  const recent = [];
  for (let i = 29; i >= 0; i--) { const ds = day(-i); recent.push({ date: ds, reviewed: log[ds]?.reviewed || 0, checkedIn: checkedIn(ds) }); }
  const tip = latestTips();
  return {
    app: 'kiwiflashcards',
    note: 'Kiwi 的打卡摘要。日期是 Kiwi 本地时区，每天从凌晨 4 点算起（0–4 点算前一天）。dueByEndOfTomorrow = 到明天结束前要复习的卡片（新卡按每日上限计）。',
    updatedAt: now.toISOString(),
    updatedAtMs: now.getTime(),
    deviceId,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    dayStartsAtHour: DAY_START_HOUR,
    dailyGoal: settings.dailyGoal,
    streak: streak(),
    bestStreak: bestStreak(),
    today: dayInfo(day(0)),
    yesterday: dayInfo(day(-1)),
    dueByEndOfToday: countDue(dayStart(1)),
    dueByEndOfTomorrow: countDue(dayStart(2)),
    totalCards: Object.fromEntries(Object.keys(TYPES).map((t) => [t, Object.values(cards).filter((c) => c.type === t).length])),
    mastered: Object.values(cards).filter((c) => c.srs.state === 'review' && c.srs.interval >= 21).length,
    last30Days: recent,
    latestSpeakingPractice: tip ? { date: tip.date, text: tip.list.join('\n\n') } : null,
  };
}

let syncing = false;
// force = 不检查冲突，直接用本机数据覆盖云端
async function syncUp({ force = false, quiet = false } = {}) {
  if (!gh.token) throw new Error('还没有填 GitHub token');
  if (syncing) return 'busy';
  syncing = true;
  try {
    const statusFile = await ghFetch('status.json');
    if (statusFile && !force) {
      let meta = {};
      try { meta = JSON.parse(b64decode(statusFile.content)); } catch { /* 读不了就当没有 */ }
      const otherDeviceNewer = meta.deviceId && meta.deviceId !== deviceId && (meta.updatedAtMs || 0) > (syncState.at || 0);
      const localEmpty = Object.keys(cards).length === 0;
      if (otherDeviceNewer || localEmpty) return 'conflict';
    }
    const backupFile = await ghFetch('backup.json');
    const stamp = new Date().toLocaleString('zh-CN', { hour12: false });
    await ghPut('backup.json', JSON.stringify(makeBackup(), null, 1), backupFile?.sha, `sync backup ${stamp}`);
    const summary = statusSummary();
    await ghPut('status.json', JSON.stringify(summary, null, 2), statusFile?.sha, `sync status ${stamp}`);
    syncState.at = summary.updatedAtMs;
    syncState.dirty = false;
    saveSync();
    if (!quiet) toast('☁️ 已同步到 GitHub');
    return 'ok';
  } finally {
    syncing = false;
  }
}
async function syncDown() {
  if (!gh.token) throw new Error('还没有填 GitHub token');
  const text = await ghFetch('backup.json', { raw: true });
  if (!text) throw new Error('云端还没有备份');
  const d = JSON.parse(text);
  applyBackup(d);
  syncState.at = Date.now();
  syncState.dirty = false;
  saveSync();
  return d;
}

// 打开 app / 切回 app 时：云端有别的设备更新的数据就拉下来。
// 本机没有未上传的练习 → 自动拉取；本机也有新练习 → 弹窗让你选。
let lastPullCheck = 0;
async function pullOnOpen({ force = false } = {}) {
  if (!gh.token || session || syncing) return;
  if (!force && Date.now() - lastPullCheck < 60 * 1000) return;
  lastPullCheck = Date.now();
  let meta;
  try {
    const f = await ghFetch('status.json');
    if (!f) return;
    meta = JSON.parse(b64decode(f.content));
  } catch { return; } // 没网或 token 有问题时安静跳过
  const cloudNewer = meta.deviceId !== deviceId && (meta.updatedAtMs || 0) > (syncState.at || 0);
  if (!cloudNewer || session) return;
  const localEmpty = Object.keys(cards).length === 0;
  if (!syncState.dirty || localEmpty) {
    try {
      const d = await syncDown();
      toast(`☁️ 已拉取云端最新数据（${Object.keys(d.cards).length} 张卡片）`, 2500);
      if (!session) setTab(currentTab);
    } catch (e) { toast('☁️ 拉取失败：' + e.message, 3500); }
    return;
  }
  const when = new Date(meta.updatedAtMs).toLocaleString('zh-CN', { hour12: false });
  openModal(`
    <h2>☁️ 两边都有新练习</h2>
    <p>云端有另一台设备在 <b>${esc(when)}</b> 上传的数据，这台设备上也有还没上传的练习。两份没法合并，请选一份保留：</p>
    <p class="muted small">云端：今天练了 ${meta.today?.reviewed ?? '?'} 张 · 连续打卡 ${meta.streak ?? '?'} 天<br>
    这台设备：今天练了 ${log[todayStr()]?.reviewed || 0} 张 · 连续打卡 ${streak()} 天</p>
    <div class="row end" style="margin-top:14px">
      <button class="btn ghost" id="keepLocal">保留这台设备的</button>
      <button class="btn" id="useCloud">用云端的</button>
    </div>`);
  $('#useCloud').addEventListener('click', async () => {
    closeModal();
    try { await syncDown(); toast('☁️ 已换成云端数据'); setTab(currentTab); } catch (e) { toast('☁️ 拉取失败：' + e.message, 3500); }
  });
  $('#keepLocal').addEventListener('click', async () => {
    closeModal();
    try { await syncUp({ force: true }); } catch (e) { toast('☁️ 同步失败：' + e.message, 3500); }
  });
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') pullOnOpen(); });
// 练完、导入、编辑后自动同步（静默；冲突时提醒一次）
let syncTimer = null;
function syncSoon() {
  if (!gh.token || !gh.auto) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(async () => {
    try {
      const r = await syncUp({ quiet: true });
      if (r === 'ok') toast('☁️ 已自动同步', 1500);
      if (r === 'conflict') pullOnOpen({ force: true });
    } catch (e) { toast('☁️ 同步失败：' + e.message, 3500); }
  }, 1200);
}

// ---------- 弹窗 ----------
function openModal(html) {
  const m = $('#modal');
  m.innerHTML = `<div class="sheet">${html}</div>`;
  m.classList.remove('hidden');
  $$('[data-close]', m).forEach((b) => b.addEventListener('click', closeModal));
}
function closeModal() { $('#modal').classList.add('hidden'); $('#modal').innerHTML = ''; }
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });

// ---------- 启动 ----------
fixLog();
fixDueTimes();
setTab('home');
pullOnOpen({ force: true });
