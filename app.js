'use strict';

const API = 'https://api.groq.com/openai/v1';
const PREFERRED_MODEL = /^qwen\//i;
// The models endpoint also lists speech, moderation and similar models.
const NOT_CHAT = /whisper|tts|orpheus|guard|embed/i;
const KEY = 'groq-chat:key';
const MODEL = 'groq-chat:model';
const HISTORY = 'groq-chat:history';

const $ = (id) => document.getElementById(id);
const ui = {
  model: $('model'), newChat: $('new-chat'), changeKey: $('change-key'), scroll: $('scroll'),
  keyForm: $('key-form'), key: $('key'), remember: $('remember'), keyError: $('key-error'),
  forgetKey: $('forget-key'), cancelKey: $('cancel-key'), chat: $('chat'), empty: $('empty'),
  messages: $('messages'), chatError: $('chat-error'), retry: $('retry'),
  composer: $('composer'), input: $('input'), send: $('send'), status: $('status'),
};

let key = localStorage.getItem(KEY) || sessionStorage.getItem(KEY) || '';
let history = loadHistory();
let controller = null; // set while a reply is streaming

function loadHistory() {
  try {
    const saved = JSON.parse(localStorage.getItem(HISTORY));
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

function saveHistory() {
  try {
    localStorage.setItem(HISTORY, JSON.stringify(history));
  } catch {
    // Storage is full: the chat still works, it just won't survive a reload.
  }
}

/* ---------- API ---------- */

async function request(path, apiKey, options = {}) {
  let response;
  try {
    response = await fetch(API + path, {
      ...options,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error('Не удалось связаться с Groq. Проверьте интернет, VPN и блокировщики.');
  }
  if (response.ok) return response;

  const detail = (await response.json().catch(() => null))?.error?.message || '';
  const messages = {
    401: 'Groq не принял ключ. Проверьте его или создайте новый.',
    413: 'Разговор слишком длинный для этой модели. Начните новый чат или выберите другую модель.',
    429: 'Достигнут лимит запросов Groq. Подождите немного и повторите.',
  };
  const error = new Error([messages[response.status] || `Ошибка Groq (${response.status}).`, detail].join(' ').trim());
  error.status = response.status;
  throw error;
}

async function fetchModels(apiKey) {
  const { data } = await (await request('/models', apiKey)).json();
  return data
    .filter((model) => model.active !== false && !NOT_CHAT.test(model.id))
    .map((model) => model.id)
    .sort();
}

async function* streamReply(model, messages, signal) {
  const response = await request('/chat/completions', key, {
    method: 'POST',
    signal,
    body: JSON.stringify({ model, messages, stream: true }),
  });
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    buffer += done ? '\n' : value;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return;
      const event = JSON.parse(data);
      if (event.error) throw new Error(`Ошибка Groq. ${event.error.message || ''}`.trim());
      const delta = event.choices?.[0]?.delta;
      if (delta) yield delta;
    }
    if (done) return;
  }
}

/* ---------- Rendering: model output only ever becomes text nodes ---------- */

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function appendInline(parent, text) {
  const pattern = /`([^`\n]+)`|\*\*(.+?)\*\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    parent.append(text.slice(last, match.index));
    if (match[1]) parent.append(el('code', match[1]));
    else if (match[2]) parent.append(el('strong', match[2]));
    else {
      const link = el('a', match[3]);
      link.href = match[4];
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      parent.append(link);
    }
    last = match.index + match[0].length;
  }
  parent.append(text.slice(last));
  return parent;
}

function renderMarkdown(source) {
  const out = document.createDocumentFragment();
  let paragraph = [];
  let list = null;
  let code = null;
  const flush = () => {
    if (paragraph.length) out.append(appendInline(el('p'), paragraph.join('\n')));
    paragraph = [];
  };

  for (const line of source.split('\n')) {
    if (code) {
      if (/^\s*```\s*$/.test(line)) code = null;
      else code.append(line + '\n');
      continue;
    }
    const heading = line.match(/^#{1,6}\s+(.+)/);
    const item = line.match(/^\s*(?:[-*+]|(\d+)[.)])\s+(.+)/);
    if (item) {
      flush();
      const tag = item[1] ? 'OL' : 'UL';
      if (list?.tagName !== tag) {
        list = el(tag);
        if (item[1]) list.start = Number(item[1]);
        out.append(list);
      }
      list.append(appendInline(el('li'), item[2]));
      continue;
    }
    if (!line.trim()) {
      flush(); // a list may continue after a blank line
      continue;
    }
    list = null;
    if (/^\s*```/.test(line)) {
      flush();
      code = el('code');
      const pre = el('pre');
      pre.append(code);
      out.append(pre);
    } else if (heading) {
      flush();
      out.append(appendInline(el('h3'), heading[1]));
    } else {
      paragraph.push(line);
    }
  }
  flush();
  return out;
}

// Some models send reasoning inline as <think>…</think> instead of a separate field.
function splitReasoning(message) {
  const match = message.content.match(/^\s*<think>([\s\S]*?)(?:<\/think>|$)/);
  if (!match) return { reasoning: message.reasoning || '', content: message.content };
  return { reasoning: match[1].trim(), content: message.content.slice(match[0].length).trim() };
}

function messageNode(message) {
  if (message.role === 'user') return el('div', message.content, 'message user');
  const node = el('div', '', 'message assistant');
  updateAssistant(node, message);
  return node;
}

function updateAssistant(node, message, streaming = false) {
  const { reasoning, content } = splitReasoning(message);
  const open = node.querySelector('details')?.open;
  node.replaceChildren();
  if (reasoning) {
    const details = el('details');
    details.open = Boolean(open);
    details.append(el('summary', 'Рассуждения'), el('div', reasoning));
    node.append(details);
  }
  const body = el('div', '', 'body');
  if (content) body.append(renderMarkdown(content));
  else if (streaming) body.append(el('p', 'Думает…', 'waiting'));
  node.append(body);
}

function renderChat() {
  ui.messages.replaceChildren(...history.map(messageNode));
  ui.empty.hidden = history.length > 0;
  // A trailing user message means its reply failed or the page was closed mid-way.
  if (history.at(-1)?.role === 'user' && !controller) showChatError('Ответ не получен.');
  else ui.chatError.hidden = true;
  ui.scroll.scrollTop = ui.scroll.scrollHeight;
}

function showChatError(text) {
  ui.chatError.querySelector('span').textContent = text;
  ui.retry.hidden = history.at(-1)?.role !== 'user';
  ui.chatError.hidden = false;
  ui.scroll.scrollTop = ui.scroll.scrollHeight;
}

/* ---------- Views ---------- */

function showView(view, error = '') {
  const chat = view === 'chat';
  for (const node of [ui.chat, ui.composer, ui.model, ui.newChat, ui.changeKey]) node.hidden = !chat;
  ui.keyForm.hidden = chat;
  ui.keyError.textContent = error;
  ui.keyError.hidden = !error;
  if (chat) {
    renderChat();
    ui.input.focus();
  } else {
    ui.forgetKey.hidden = !key;
    ui.cancelKey.hidden = !key || ui.model.options.length === 0;
    ui.remember.checked = Boolean(localStorage.getItem(KEY));
    ui.key.focus();
  }
}

function fillModels(ids) {
  const saved = localStorage.getItem(MODEL);
  ui.model.replaceChildren(...ids.map((id) => new Option(id, id)));
  // Numeric sorting puts the newest version last: qwen3-32b, qwen3.6-27b, qwen3.8-27b.
  const preferred = ids.filter((id) => PREFERRED_MODEL.test(id))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
  ui.model.value = ids.includes(saved) ? saved : preferred || ids[0];
}

function forgetKey() {
  key = '';
  localStorage.removeItem(KEY);
  sessionStorage.removeItem(KEY);
}

async function connect(candidate) {
  const ids = await fetchModels(candidate);
  if (!ids.length) throw new Error('У этого ключа нет доступных моделей для чата.');
  fillModels(ids);
}

/* ---------- Sending ---------- */

async function reply() {
  controller = new AbortController();
  const message = { role: 'assistant', content: '', reasoning: '' };
  const outgoing = history.map((item) => ({
    role: item.role,
    content: item.role === 'assistant' ? splitReasoning(item).content : item.content,
  })).filter((item) => item.content);
  const node = messageNode(message);
  let frame = 0;
  let failure = null;

  const draw = () => {
    frame = 0;
    const atBottom = ui.scroll.scrollHeight - ui.scroll.scrollTop - ui.scroll.clientHeight < 80;
    updateAssistant(node, message, true);
    if (atBottom) ui.scroll.scrollTop = ui.scroll.scrollHeight;
  };

  ui.chatError.hidden = true;
  ui.empty.hidden = true;
  ui.messages.append(node);
  updateAssistant(node, message, true);
  ui.scroll.scrollTop = ui.scroll.scrollHeight;
  ui.send.textContent = 'Стоп';
  ui.status.textContent = 'Модель отвечает';
  for (const control of [ui.model, ui.newChat, ui.changeKey]) control.disabled = true;

  try {
    for await (const delta of streamReply(ui.model.value, outgoing, controller.signal)) {
      message.content += delta.content || '';
      message.reasoning += delta.reasoning || '';
      frame ||= requestAnimationFrame(draw);
    }
    if (!splitReasoning(message).content) failure = new Error('Модель вернула пустой ответ.');
  } catch (error) {
    failure = error;
  }

  cancelAnimationFrame(frame);
  controller = null;
  ui.send.textContent = 'Отправить';
  for (const control of [ui.model, ui.newChat, ui.changeKey]) control.disabled = false;

  // Keep whatever arrived, even if the reply was stopped or cut off.
  if (splitReasoning(message).content) {
    history.push(message);
    saveHistory();
    updateAssistant(node, message);
  } else {
    node.remove();
  }
  ui.status.textContent = failure ? '' : 'Ответ готов';
  if (failure) {
    const stopped = failure.name === 'AbortError';
    if (!stopped) showChatError(failure.message);
    else if (history.at(-1)?.role === 'user') showChatError('Ответ остановлен.');
  }
}

function resizeInput() {
  ui.input.style.height = 'auto';
  ui.input.style.height = `${ui.input.scrollHeight + 2}px`;
}

/* ---------- Events ---------- */

ui.composer.addEventListener('submit', (event) => {
  event.preventDefault();
  if (controller) {
    controller.abort();
    return;
  }
  const content = ui.input.value.trim();
  if (!content) return;
  ui.input.value = '';
  resizeInput();
  history.push({ role: 'user', content });
  saveHistory();
  ui.messages.append(messageNode(history.at(-1)));
  reply();
});

ui.input.addEventListener('input', resizeInput);
ui.input.addEventListener('keydown', (event) => {
  // On touch screens Enter makes a new line; the button sends.
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || matchMedia('(pointer: coarse)').matches) return;
  event.preventDefault();
  if (!controller) ui.composer.requestSubmit();
});

ui.retry.addEventListener('click', () => { if (!controller) reply(); });
ui.model.addEventListener('change', () => localStorage.setItem(MODEL, ui.model.value));

ui.newChat.addEventListener('click', () => {
  if (history.length && !confirm('Начать новый чат? Текущий разговор будет удалён.')) return;
  history = [];
  localStorage.removeItem(HISTORY);
  renderChat();
  ui.input.focus();
});

ui.changeKey.addEventListener('click', () => showView('key'));
ui.cancelKey.addEventListener('click', () => { ui.key.value = ''; showView('chat'); });
ui.forgetKey.addEventListener('click', () => {
  forgetKey();
  ui.key.value = '';
  showView('key');
});

ui.keyForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const candidate = ui.key.value.trim();
  const button = ui.keyForm.querySelector('[type=submit]');
  if (!candidate) return;
  button.disabled = true;
  ui.keyError.hidden = true;
  try {
    await connect(candidate);
    forgetKey();
    key = candidate;
    (ui.remember.checked ? localStorage : sessionStorage).setItem(KEY, key);
    ui.key.value = '';
    showView('chat');
  } catch (error) {
    ui.keyError.textContent = error.message;
    ui.keyError.hidden = false;
  } finally {
    button.disabled = false;
  }
});

if (key) {
  connect(key).then(() => showView('chat'), (error) => {
    if (error.status === 401) forgetKey();
    else ui.key.value = key; // lets the person just press "Подключить" again
    showView('key', error.message);
  });
} else {
  showView('key');
}
