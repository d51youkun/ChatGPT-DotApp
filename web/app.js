import { marked } from 'marked';
import DOMPurify from 'dompurify';

const $ = id => document.getElementById(id);
const iconPaths = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  settings: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2.5" fill="var(--side)"/><circle cx="15" cy="17" r="2.5" fill="var(--side)"/>',
  inbox: '<path d="M4 13 7 5h10l3 8v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zm0 0h5l1 2h4l1-2h5"/>',
  file: '<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6"/>',
  pin: '<path d="m8 14 2-2V6L8 4h8l-2 2v6l2 2v2H8zm4 2v5"/>',
  edit: '<path d="m5 16 10-10 3 3-10 10-4 1zM13 8l3 3"/>',
  arrow: '<path d="M12 20V5m-6 6 6-6 6 6"/>',
};
function icon(name) {
  return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${iconPaths[name]}</svg>`;
}
document.querySelectorAll('[data-icon]').forEach(node => { node.innerHTML = icon(node.dataset.icon); });

const stateLabels = { pending: '未着手', working: 'Dot作業中', waiting: '確認待ち', done: '完了' };
const dotLabels = { pending: '待機', working: '作業中', waiting: '確認待ち', done: '待機' };
const groups = [['pinned', 'ピン留め'], ['waiting', '確認待ち'], ['working', '作業中'], ['pending', '未着手'], ['done', '完了'], ['archived', 'アーカイブ']];
const messageLabels = {
  user: ['あなた', ''], progress: ['カイリュー', '進捗'], result: ['カイリュー', '結果'],
  completion: ['カイリュー', '結果'], question: ['カイリュー', '質問'], summary: ['元タスクからの要約', ''],
};
const timestamp = new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const mq = matchMedia('(prefers-color-scheme: dark)');
const narrow = matchMedia('(max-width: 690px)');
const draftPrefix = 'kairyu-draft-v1:';
const drafts = new Map();
const pendingDrafts = new Set();
const sentDrafts = new Map();
let tasks = [];
let selected = 'main';
let task = null;
let view = 0;
let listRun = 0;
let lastEntry = 0;
let lastDot = 0;
let readThrough = 0;
let hasHistory = false;
let authed = false;
let composing = false;
let closeCompositionAt = -Infinity;
let sending = new Set();
let cursor = 0;
let pollToken = 0;
let pollTimer;
let readTimer;
let draftTimer;
let searchTimer;
let toastTimer;
let avatarData;
let threadQueue = Promise.resolve();

function getLocal(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function setLocal(key, value) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
function getDraft(id) {
  if (!drafts.has(id)) drafts.set(id, getLocal(draftPrefix + id) ?? '');
  return drafts.get(id);
}
function changeDraft(id, value) {
  drafts.set(id, value);
  pendingDrafts.add(id);
  clearTimeout(draftTimer);
  draftTimer = setTimeout(flushDrafts, 200);
}
function flushDrafts() {
  clearTimeout(draftTimer);
  for (const id of pendingDrafts) {
    const saved = setLocal(draftPrefix + id, drafts.get(id));
    if (id === selected) $('draft-label').textContent = saved ? (drafts.get(id) ? '下書きを保存済み' : 'タスクごとに下書きを保存') : 'この端末に下書きを保存できません';
  }
  pendingDrafts.clear();
}
function clearDrafts() {
  clearTimeout(draftTimer);
  try {
    for (let index = localStorage.length - 1; index >= 0; index--) {
      const key = localStorage.key(index);
      if (key?.startsWith(draftPrefix)) localStorage.removeItem(key);
    }
  } catch { /* Storage can be unavailable in private browser modes. */ }
  drafts.clear();
  sentDrafts.clear();
  pendingDrafts.clear();
  $('message').value = '';
}

async function api(path, { method = 'GET', body, keepSession = false } = {}) {
  let response;
  let data;
  try {
    response = await fetch(path, {
      method, cache: 'no-store', credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    data = await response.json();
  } catch {
    throw new Error('タスク箱に接続できません。通信状態を確認してください。');
  }
  if (!response.ok) {
    if (response.status === 401 && !keepSession) showLogin('セッションが終了しました。もう一度ログインしてください。');
    const error = new Error(data.error ?? '処理できませんでした。');
    error.status = response.status;
    throw error;
  }
  return data;
}
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3300);
}
function theme() {
  const chosen = getLocal('kairyu-theme') ?? 'system';
  const active = chosen === 'system' ? (mq.matches ? 'dark' : 'light') : chosen;
  document.documentElement.dataset.theme = active;
  $('theme').value = chosen;
  document.querySelector('meta[name="theme-color"]').content = active === 'dark' ? '#18231e' : '#f8f9f5';
}
$('theme').onchange = () => { setLocal('kairyu-theme', $('theme').value); theme(); };
mq.addEventListener('change', theme);
theme();

function drawer(open) {
  $('app').classList.toggle('drawer', open);
  $('veil').hidden = !open;
  $('open-sidebar').setAttribute('aria-expanded', String(open));
  if (narrow.matches) {
    $('workspace').inert = open;
    $('sidebar').inert = !open;
  } else {
    $('workspace').inert = false;
    $('sidebar').inert = false;
  }
}
$('open-sidebar').onclick = () => { drawer(true); $('close-sidebar').focus(); };
$('close-sidebar').onclick = $('veil').onclick = () => { drawer(false); $('open-sidebar').focus(); };
narrow.addEventListener('change', () => drawer(false));
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && $('app').classList.contains('drawer') && !$('dialog').open && !$('settings').open) {
    drawer(false);
    $('open-sidebar').focus();
  }
});

function showLogin(message = '') {
  if (authed) {
    flushDrafts();
    view++;
  }
  stopPoll();
  authed = false;
  $('app').hidden = true;
  $('boot').hidden = true;
  $('login-view').hidden = false;
  $('login-error').textContent = message;
  $('settings').close();
  $('dialog').close();
  setAppIcon(false);
  $('entries').replaceChildren();
  $('task-list').replaceChildren();
  task = null;
  tasks = [];
  avatarData = null;
  renderAvatar();
}
$('login-form').onsubmit = async event => {
  event.preventDefault();
  const submit = event.submitter;
  submit.disabled = true;
  $('login-error').textContent = '';
  try {
    await api('/api/login', { method: 'POST', body: { password: $('login-password').value, remember: $('remember').checked }, keepSession: true });
    $('login-password').value = '';
    await prepareApp();
  } catch (error) {
    $('login-error').textContent = error.message;
  } finally {
    submit.disabled = false;
  }
};
$('device-login-form').onsubmit = async event => {
  event.preventDefault();
  const submit = event.submitter;
  submit.disabled = true;
  $('login-error').textContent = '';
  try {
    await api('/api/device/redeem', { method: 'POST', body: { code: $('device-code').value.trim().toLowerCase(), remember: $('remember').checked }, keepSession: true });
    $('device-code').value = '';
    await prepareApp();
  } catch (error) {
    $('login-error').textContent = error.message;
  } finally {
    submit.disabled = false;
  }
};
async function prepareApp() {
  $('boot').hidden = true;
  $('login-view').hidden = true;
  $('app').hidden = false;
  authed = true;
  $('search').value = '';
  drawer(false);
  try {
    const initialPoll = await api('/api/poll?after=0');
    cursor = initialPoll.cursor;
    await refreshList();
    await selectTask('main');
    syncStatus('ok', 'タスク箱と同期中');
  } catch (error) {
    syncStatus('error', '同期を再試行中');
    if (authed) toast(error.message);
  }
  startPoll();
  updateAvatar().catch(() => {});
  fetch('/api/app-icon?size=192', { cache: 'no-store' }).then(response => {
    if (response.ok && authed) setAppIcon(true);
  }).catch(() => {});
}
async function updateAvatar() {
  const result = await api('/api/avatar');
  if (!authed) return;
  avatarData = result.avatar;
  renderAvatar();
}

async function refreshList() {
  const run = ++listRun;
  const { tasks: result } = await api('/api/tasks?q=' + encodeURIComponent($('search').value.trim()));
  if (run !== listRun || !authed) return;
  tasks = result;
  renderList();
}
function chip(label, status) {
  const badge = document.createElement('span');
  badge.className = `chip ${status}`;
  badge.textContent = label;
  return badge;
}
function taskRow(item) {
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'task-row';
  row.dataset.taskId = item.id;
  if (item.id === selected) row.setAttribute('aria-current', 'true');
  const glyph = document.createElement('span');
  glyph.dataset.icon = item.id === 'main' ? 'inbox' : item.pinned ? 'pin' : 'file';
  glyph.innerHTML = icon(glyph.dataset.icon);
  const title = document.createElement('span');
  title.className = 'task-name';
  title.textContent = item.title;
  row.title = item.title;
  row.append(glyph, title);
  if (item.unread) {
    const dot = document.createElement('span');
    dot.className = 'unread';
    dot.setAttribute('role', 'img');
    dot.setAttribute('aria-label', '未読');
    row.append(dot);
  }
  row.append(chip(stateLabels[item.status], item.status));
  row.onclick = () => { drawer(false); selectTask(item.id).catch(error => toast(error.message)); };
  return row;
}
function renderList() {
  const list = $('task-list');
  const focusId = list.contains(document.activeElement) ? document.activeElement.dataset.taskId : null;
  const scrollTop = list.scrollTop;
  const main = tasks.find(item => item.id === 'main') ?? (task?.id === 'main' ? task : { id: 'main', title: 'メイン', status: 'pending' });
  const fragment = document.createDocumentFragment();
  fragment.append(taskRow(main));
  for (const [group, caption] of groups) {
    const items = tasks.filter(item => item.id !== 'main' && (item.archived ? 'archived' : item.pinned ? 'pinned' : item.status) === group);
    if ($('search').value.trim() && !items.length) continue;
    const section = document.createElement('section');
    section.className = 'task-group';
    section.setAttribute('aria-label', caption);
    const heading = document.createElement('h2');
    heading.className = 'group-label';
    const count = document.createElement('span');
    count.className = 'group-count';
    count.textContent = String(items.length);
    heading.append(caption, count);
    section.append(heading, ...items.map(taskRow));
    fragment.append(section);
  }
  list.replaceChildren(fragment);
  if (focusId) list.querySelector(`[data-task-id="${focusId}"]`)?.focus({ preventScroll: true });
  list.scrollTop = scrollTop;
}
$('search').oninput = () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => refreshList().catch(error => toast(error.message)), 200);
};

function renderTask() {
  const item = task ?? tasks.find(candidate => candidate.id === selected);
  $('task-title').textContent = item?.title ?? '読み込み中…';
  $('crumb').textContent = selected === 'main' ? 'メイン' : item?.parent_id ? '分岐タスク' : 'タスク';
  $('task-status').textContent = item ? stateLabels[item.status] : '';
  $('task-status').className = `chip ${item?.status ?? ''}`;
  $('task-status').hidden = !item;
  const currentStatus = item?.status ?? 'pending';
  $('dot-status').textContent = dotLabels[currentStatus];
  $('dot-status').className = `chip dot-state ${currentStatus}`;
  const descriptions = {
    pending: '依頼はタスク箱に入り、Dotが確認した後に進みます。',
    working: 'Dotがこのタスクを進めています。',
    waiting: 'Dotから質問が届いています。返信すると未着手に戻ります。',
    done: '結果を確認できます。追記するとタスクが再開します。',
  };
  $('dot-description').textContent = item?.archived ? 'このタスクはアーカイブ済みです。' : descriptions[currentStatus];
  $('task-menu').hidden = !task;
  $('composer').hidden = Boolean(item?.archived);
  $('archived-hint').hidden = !item?.archived;
  $('thread-empty').hidden = !task || hasHistory;
  renderAvatar();
  updateSend();
}
function renderAvatar() {
  const avatar = $('avatar');
  avatar.className = `avatar ${task?.status ?? ''}`;
  const url = avatarData ? `data:${avatarData.type};base64,${avatarData.data}` : '';
  if (url) {
    if (avatar.firstElementChild?.src === url) return;
    const img = document.createElement('img');
    img.alt = '';
    img.src = url;
    img.onerror = () => { avatar.textContent = 'カ'; };
    avatar.replaceChildren(img);
  } else {
    avatar.textContent = 'カ';
  }
}
function renderMenu() {
  const actions = [];
  if (!task) return;
  if (task.id !== 'main') {
    actions.push(['名前を変更', () => editTask('rename')]);
    actions.push([task.pinned ? 'ピン留めを解除' : 'ピン留め', () => patchTask({ pinned: !task.pinned })]);
  }
  actions.push(['分岐する', () => editTask('branch')]);
  if (!task.archived) {
    if (task.status !== 'done') actions.push(['完了にする', () => patchTask({ status: 'done' })]);
    if (task.status !== 'pending') actions.push(['未着手に戻す', () => patchTask({ status: 'pending' })]);
  }
  if (task.id !== 'main') {
    actions.push([task.archived ? 'アーカイブから復元' : 'アーカイブ', () => patchTask({ archived: !task.archived })]);
    actions.push(['削除', () => editTask('delete'), true]);
  }
  $('menu-items').replaceChildren(...actions.map(([label, run, danger]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    if (danger) button.className = 'danger';
    button.onclick = async () => {
      $('task-menu').open = false;
      try { await run(); } catch (error) { toast(error.message); }
    };
    return button;
  }));
}

function messageNode(entry) {
  const timestampNode = document.createElement('time');
  timestampNode.dateTime = entry.created_at;
  timestampNode.textContent = timestamp.format(new Date(entry.created_at));
  if (entry.kind === 'status') {
    const element = document.createElement('div');
    element.className = 'state-entry';
    element.append(chip(stateLabels[entry.body], entry.body), timestampNode);
    return element;
  }
  const [author, type] = messageLabels[entry.kind];
  const element = document.createElement('article');
  element.className = `entry ${entry.kind}`;
  const meta = document.createElement('div');
  meta.className = 'entry-meta';
  const name = document.createElement('b');
  name.textContent = author;
  meta.append(name);
  if (type) meta.append(chip(type, entry.kind === 'question' ? 'waiting' : 'pending'));
  meta.append(timestampNode);
  const body = document.createElement('div');
  body.className = 'markdown';
  body.append(DOMPurify.sanitize(marked.parse(entry.body, { breaks: true }), {
    RETURN_DOM_FRAGMENT: true, ALLOWED_TAGS: ['a','b','blockquote','br','code','del','em','h1','h2','h3','h4','h5','h6','hr','i','li','ol','p','pre','s','strong','table','tbody','td','th','thead','tr','ul'],
    ALLOWED_ATTR: ['href','title','start','align'], ALLOW_DATA_ATTR: false,
  }));
  body.querySelectorAll('a').forEach(link => { link.target = '_blank'; link.rel = 'noopener noreferrer'; });
  body.querySelectorAll('pre').forEach(pre => {
    const source = pre.querySelector('code')?.textContent ?? pre.textContent;
    const copy = document.createElement('button');
    copy.className = 'copy';
    copy.type = 'button';
    copy.textContent = 'コピー';
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(source);
        copy.textContent = 'コピー済み';
        setTimeout(() => { copy.textContent = 'コピー'; }, 1600);
      } catch {
        toast('コピーできませんでした。コードを選択してコピーしてください。');
      }
    };
    pre.append(copy);
  });
  element.append(meta, body);
  return element;
}

async function selectTask(id) {
  flushDrafts();
  selected = id;
  view++;
  task = null;
  lastEntry = lastDot = readThrough = 0;
  hasHistory = false;
  $('task-menu').open = false;
  $('entries').replaceChildren();
  $('message').value = getDraft(id);
  $('draft-label').textContent = getDraft(id) ? '下書きを保存済み' : 'タスクごとに下書きを保存';
  $('thread-scroll').scrollTop = 0;
  renderList();
  renderTask();
  await refreshThread(true);
}
function refreshThread(jump = false) {
  const current = view;
  const id = selected;
  const run = async () => {
    if (current !== view || !authed) return;
    try {
      const scroller = $('thread-scroll');
      const follow = jump || scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 90;
      let after = lastEntry;
      do {
        const result = await api(`/api/tasks/${id}?after=${after}`);
        if (current !== view || !authed) return;
        task = result.task;
        const fragment = document.createDocumentFragment();
        for (const entry of result.entries) {
          fragment.append(messageNode(entry));
          lastEntry = entry.seq;
          if (['progress', 'result', 'question', 'completion'].includes(entry.kind)) lastDot = entry.seq;
          hasHistory = true;
        }
        $('entries').append(fragment);
        after = result.next_after;
      } while (after !== null);
      renderTask();
      renderMenu();
      if (follow) scroller.scrollTop = scroller.scrollHeight;
      scheduleRead();
    } catch (error) {
      if (current !== view || !authed) return;
      if (error.status === 404 && id !== 'main') {
        queueMicrotask(() => selectTask('main').catch(failure => toast(failure.message)));
        return;
      }
      throw error;
    }
  };
  const next = threadQueue.then(run, run);
  threadQueue = next.catch(() => {});
  return next;
}
function scheduleRead() {
  const scroller = $('thread-scroll');
  if (document.hidden || !authed || !task?.unread || lastDot <= readThrough ||
      scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop > 100 ||
      $('app').classList.contains('drawer')) return;
  const current = view;
  const sequence = lastDot;
  const id = selected;
  clearTimeout(readTimer);
  readTimer = setTimeout(async () => {
    if (document.hidden || current !== view || !authed || $('app').classList.contains('drawer')) return;
    const prior = readThrough;
    readThrough = sequence;
    try {
      await api(`/api/tasks/${id}/read`, { method: 'POST', body: { through: sequence } });
      if (current === view && lastDot === sequence) {
        task.unread = 0;
        const listed = tasks.find(item => item.id === id);
        if (listed) listed.unread = 0;
        renderList();
      }
    } catch {
      if (current === view && readThrough === sequence) readThrough = prior;
    }
  }, 280);
}
$('thread-scroll').addEventListener('scroll', scheduleRead, { passive: true });

function updateSend() {
  $('send').disabled = !task || task.archived || !getDraft(selected).trim() || sending.has(selected);
}
$('message').oninput = () => {
  changeDraft(selected, $('message').value);
  $('draft-label').textContent = '下書きを保存中…';
  updateSend();
};
$('message').addEventListener('compositionstart', () => { composing = true; });
$('message').addEventListener('compositionend', () => { composing = false; closeCompositionAt = performance.now(); });
$('message').onkeydown = event => {
  if (event.key !== 'Enter' || !event.metaKey || event.isComposing || event.keyCode === 229 ||
      composing || performance.now() - closeCompositionAt < 65) return;
  event.preventDefault();
  if (!$('send').disabled) $('composer').requestSubmit();
};
$('composer').onsubmit = async event => {
  event.preventDefault();
  const id = selected;
  const original = getDraft(id);
  const body = original.trim();
  if (!body || !task || sending.has(id)) return;
  const retry = sentDrafts.get(id);
  const message_id = retry?.body === body ? retry.message_id : crypto.randomUUID();
  sentDrafts.set(id, { body, message_id });
  sending.add(id);
  updateSend();
  try {
    await api(`/api/tasks/${id}/messages`, { method: 'POST', body: { body, message_id } });
    sentDrafts.delete(id);
    if (getDraft(id) === original) {
      changeDraft(id, '');
      if (selected === id) $('message').value = '';
      flushDrafts();
    }
    await Promise.all([refreshList(), selected === id ? refreshThread(true) : Promise.resolve()]);
  } catch (error) {
    if (authed) toast(error.message);
  } finally {
    sending.delete(id);
    updateSend();
  }
};

async function patchTask(patch) {
  const id = selected;
  await api(`/api/tasks/${id}`, { method: 'PATCH', body: patch });
  await Promise.all([refreshList(), selected === id ? refreshThread() : Promise.resolve()]);
}
function field(id, label, { multi = false, value = '', required = true } = {}) {
  const caption = document.createElement('label');
  caption.htmlFor = id;
  caption.textContent = label;
  const input = document.createElement(multi ? 'textarea' : 'input');
  input.id = id;
  input.name = id;
  input.value = value;
  input.required = required;
  input.maxLength = multi ? 16000 : 100;
  $('dialog-body').append(caption, input);
  return input;
}
function editTask(mode) {
  const id = selected;
  const title = task?.title;
  const dialog = $('dialog');
  const captions = { new: '新規タスク', branch: 'タスクを分岐', rename: '名前を変更', delete: 'タスクを削除' };
  $('dialog-title').textContent = captions[mode];
  $('dialog-body').replaceChildren();
  $('dialog-error').textContent = '';
  let run;
  if (mode === 'new' || mode === 'branch') {
    let summary;
    if (mode === 'branch') summary = field('dialog-summary', '元タスクの要約', { multi: true });
    const body = field('dialog-message', '最初の依頼', { multi: true });
    run = async () => {
      const { task: created } = await api('/api/tasks', {
        method: 'POST',
        body: { body: body.value, ...(summary ? { parent_id: id, summary: summary.value } : {}) },
      });
      $('search').value = '';
      drawer(false);
      dialog.close();
      await Promise.all([refreshList(), selectTask(created.id)]);
    };
  } else if (mode === 'rename') {
    const input = field('dialog-name', 'タスク名', { value: title });
    run = async () => {
      await patchTask({ title: input.value });
      dialog.close();
    };
  } else {
    const note = document.createElement('p');
    note.textContent = `「${title}」のタスクと履歴を削除します。元に戻せません。`;
    $('dialog-body').append(note);
    run = async () => {
      await api(`/api/tasks/${id}`, { method: 'DELETE' });
      changeDraft(id, '');
      flushDrafts();
      dialog.close();
      await Promise.all([refreshList(), selectTask('main')]);
    };
  }
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.textContent = 'キャンセル';
  cancel.onclick = () => dialog.close();
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = mode === 'delete' ? 'danger' : 'primary';
  submit.textContent = { new: '作成', branch: '分岐を作成', rename: '保存', delete: '削除する' }[mode];
  $('dialog-actions').replaceChildren(cancel, submit);
  $('dialog-form').onsubmit = async event => {
    event.preventDefault();
    submit.disabled = true;
    $('dialog-error').textContent = '';
    try { await run(); }
    catch (error) {
      if (dialog.open) $('dialog-error').textContent = error.message;
      else if (authed) toast(error.message);
    } finally { submit.disabled = false; }
  };
  dialog.showModal();
  if (mode === 'delete') cancel.focus();
  else $('dialog-body').querySelector('textarea,input')?.focus();
}
$('new-task').onclick = () => editTask('new');
$('dialog-close').onclick = () => $('dialog').close();

$('settings-open').onclick = () => { $('settings-error').textContent = ''; $('settings').showModal(); };
$('settings-close').onclick = () => $('settings').close();
$('settings').addEventListener('close', () => {
  $('device-link').value = '';
  $('device-link').hidden = $('device-link-label').hidden = true;
});
$('device-create').onclick = async () => {
  $('settings-error').textContent = '';
  try {
    const { code } = await api('/api/device/new', { method: 'POST' });
    $('device-link').value = code;
    $('device-link').hidden = $('device-link-label').hidden = false;
    $('device-link').select();
  } catch (error) {
    $('settings-error').textContent = error.message;
  }
};
$('logout').onclick = async () => {
  try {
    await api('/api/logout', { method: 'POST' });
    clearDrafts();
    showLogin();
  } catch (error) { $('settings-error').textContent = error.message; }
};
async function squareImage(file, sizes, type) {
  if (!['image/png','image/jpeg','image/webp'].includes(file.type) || file.size > 12e6) {
    throw new Error('12 MB 以下の PNG、JPEG、WebP を選んでください。');
  }
  const picture = await createImageBitmap(file).catch(() => {
    throw new Error('画像を読み込めませんでした。');
  });
  try {
    return sizes.map(size => {
      const side = Math.min(picture.width, picture.height);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      canvas.getContext('2d').drawImage(picture, (picture.width - side) / 2, (picture.height - side) / 2, side, side, 0, 0, size, size);
      const [header, data] = canvas.toDataURL(type, 0.9).split(',');
      return { type: header.slice(5).split(';')[0], data };
    });
  } finally {
    picture.close();
  }
}
async function uploadImage(input, action) {
  const file = input.files[0];
  if (!file) return;
  $('settings-error').textContent = '';
  input.disabled = true;
  try {
    await action(file);
  } catch (error) {
    $('settings-error').textContent = error.message;
  } finally {
    input.value = '';
    input.disabled = false;
  }
}
$('avatar-file').onchange = event => uploadImage(event.target, async file => {
  const [avatar] = await squareImage(file, [192], 'image/webp');
  ({ avatar: avatarData } = await api('/api/avatar', { method: 'PUT', body: avatar }));
  renderAvatar();
  toast('画像を更新しました。');
});
function setAppIcon(custom) {
  const image = custom ? `/api/app-icon?size=192&v=${Date.now()}` : '/icon-192.png';
  document.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]').forEach(link => { link.href = image; });
  const link = document.querySelector('link[rel="manifest"]');
  link.href = custom ? `/manifest.webmanifest?v=${Date.now()}` : '/manifest.webmanifest';
}
$('app-icon-file').onchange = event => uploadImage(event.target, async file => {
  const [small, large] = await squareImage(file, [192, 512], 'image/png');
  await api('/api/app-icon', { method: 'PUT', body: { small: small.data, large: large.data } });
  setAppIcon(true);
  toast('アプリアイコンを更新しました。');
});
$('app-icon-reset').onclick = async () => {
  $('settings-error').textContent = '';
  try {
    await api('/api/app-icon', { method: 'DELETE' });
    setAppIcon(false);
    toast('アプリアイコンを既定に戻しました。');
  } catch (error) { $('settings-error').textContent = error.message; }
};
$('avatar-reset').onclick = async () => {
  $('settings-error').textContent = '';
  try {
    ({ avatar: avatarData } = await api('/api/avatar', { method: 'DELETE' }));
    renderAvatar();
    toast('文字アイコンに戻しました。');
  } catch (error) { $('settings-error').textContent = error.message; }
};

function syncStatus(type, text) {
  $('sync-dot').className = `sync-dot ${type}`;
  $('sync-text').textContent = text;
}
function stopPoll() {
  pollToken++;
  clearTimeout(pollTimer);
}
function startPoll() {
  stopPoll();
  if (!authed || document.hidden) return;
  const token = pollToken;
  let delay = 5000;
  async function tick() {
    if (token !== pollToken || document.hidden || !authed) return;
    try {
      const result = await api(`/api/poll?after=${cursor}`);
      if (token !== pollToken) return;
      if (result.changed || !task) {
        await Promise.all([refreshList(), refreshThread()]);
        cursor = result.cursor;
      }
      delay = 5000;
      syncStatus('ok', 'タスク箱と同期中');
    } catch {
      delay = Math.min(delay * 2, 60000);
      syncStatus('error', '同期を再試行中');
    }
    if (token === pollToken && authed && !document.hidden) pollTimer = setTimeout(tick, delay);
  }
  pollTimer = setTimeout(tick, 5000);
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    flushDrafts();
    stopPoll();
    if (authed) syncStatus('', '同期を一時停止');
  } else {
    startPoll();
    scheduleRead();
  }
});
window.addEventListener('pagehide', flushDrafts);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
try {
  const result = await api('/api/session');
  if (result.signed_in) await prepareApp();
  else showLogin();
} catch {
  showLogin('接続できません。ネットワークを確認してください。');
}
