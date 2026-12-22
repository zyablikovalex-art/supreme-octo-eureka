import { listModels } from './groq.js';
import { el, buildContract, wordFile, missingFields, formatTotal } from './contract.js';
import { AGENTS, pickModels, runManager, runSearcher, runWriter } from './agents.js';

const STORE = { keys: 'contract-agents:keys', seller: 'contract-agents:seller', state: 'contract-agents:state' };
const EXAMPLE = 'Подготовь договор для покупателя с ИНН 7736207543: 10 офисных кресел по 8 500 руб. Предоплата 100% в течение 5 рабочих дней, доставка нашим транспортом за 14 дней, оферта действует 10 дней.';
const STATUS = { idle: 'Ждёт', running: 'Думает', done: 'Готово', error: 'Ошибка', stopped: 'Остановлен' };

const $ = (id) => document.getElementById(id);
const read = (storage, name) => {
  try { return JSON.parse(storage.getItem(name)); } catch { return null; }
};
const write = (name, value) => {
  // If storage is full the app still works, it just won't survive a reload.
  try { localStorage.setItem(name, JSON.stringify(value)); } catch { /* see above */ }
};

const freshAgents = () => AGENTS.map(() => ({ status: 'idle', reasoning: '', steps: [], handoff: null }));
const freshState = () => ({ messages: [], agents: freshAgents(), stage: null, task: null, buyer: null, contract: null });

let keys = read(localStorage, STORE.keys) || read(sessionStorage, STORE.keys);
let seller = read(localStorage, STORE.seller) || {};
let state = read(localStorage, STORE.state) || freshState();
let models = [];
let controller = null; // set while agents are working
let waiting = 0;

for (const agent of state.agents) if (agent.status === 'running') agent.status = 'stopped';
const save = () => write(STORE.state, state);

/* ---------- Agents widget ---------- */

const cards = AGENTS.map((agent) => {
  const card = el('li', '', 'agent');
  const head = el('div', '', 'agent-head');
  const title = el('div');
  const model = el('p', '', 'note');
  title.append(el('h2', agent.name), el('p', agent.role), model);
  const badge = el('span', '', 'badge');
  head.append(title, badge);
  const thoughts = el('div', '', 'thoughts');
  thoughts.tabIndex = 0;
  thoughts.setAttribute('role', 'region');
  thoughts.setAttribute('aria-label', `Размышления: ${agent.name}`);
  const steps = el('ul', '', 'steps');
  const handoff = el('div', '', 'handoff');
  card.append(head, thoughts, steps, handoff);
  $('agents').append(card);
  return { card, model, badge, thoughts, steps, handoff };
});

function drawAgent(index) {
  const agent = state.agents[index];
  const view = cards[index];
  const wait = agent.status === 'running' && waiting;
  view.card.dataset.status = agent.status;
  view.model.textContent = models[index] || '';
  view.badge.textContent = wait ? `Лимит Groq, ещё ${waiting} с` : STATUS[agent.status];
  view.thoughts.hidden = !agent.reasoning;
  if (view.thoughts.textContent !== agent.reasoning) {
    const follow = view.thoughts.scrollHeight - view.thoughts.scrollTop - view.thoughts.clientHeight < 40;
    view.thoughts.textContent = agent.reasoning;
    if (follow) view.thoughts.scrollTop = view.thoughts.scrollHeight;
  }
  view.steps.hidden = !agent.steps.length;
  view.steps.replaceChildren(...agent.steps.map((step) => el('li', step)));
  view.handoff.hidden = !agent.handoff;
  view.handoff.replaceChildren();
  if (agent.handoff) {
    view.handoff.append(el('p', agent.handoff.title, 'strong'), ...agent.handoff.lines.map((line) => el('p', line)));
  }
}

const drawAgents = () => cards.forEach((_, index) => drawAgent(index));

/* ---------- Chat ---------- */

function messageNode(message) {
  const node = el('div', message.content, `message ${message.role}`);
  if (message.url) {
    const link = el('a', 'Карточка покупателя на rusprofile');
    link.href = message.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    node.append(el('br'), link);
  }
  if (message.contract) {
    const button = el('button', 'Открыть договор', 'primary');
    button.type = 'button';
    button.addEventListener('click', () => openDocument(message.contract));
    const row = el('div', '', 'row');
    row.append(button);
    node.append(row);
  }
  return node;
}

function drawChat() {
  $('messages').replaceChildren(...state.messages.map(messageNode));
  $('empty').hidden = state.messages.length > 0;
  $('chat-error').hidden = true;
  if (state.stage !== null && !controller) showError('Работа не завершена.');
  $('scroll').scrollTop = $('scroll').scrollHeight;
}

function say(role, content, extra = {}) {
  state.messages.push({ role, content, ...extra });
  save();
  drawChat();
}

function showError(message) {
  $('chat-error').querySelector('span').textContent = message;
  $('chat-error').hidden = false;
  $('scroll').scrollTop = $('scroll').scrollHeight;
}

/* ---------- Pipeline: state.stage is the agent to run next, or null ---------- */

async function runAgent(index, work) {
  const agent = Object.assign(state.agents[index], { status: 'running', reasoning: '', steps: [], handoff: null });
  let frame = 0;
  const redraw = () => { frame ||= requestAnimationFrame(() => { frame = 0; drawAgent(index); }); };
  drawAgent(index);
  cards[index].card.scrollIntoView({ block: 'nearest' });
  $('status').textContent = `${AGENTS[index].name} работает`;
  try {
    const result = await work({
      key: keys[index],
      model: models[index],
      signal: controller.signal,
      onReasoning: (chunk) => { agent.reasoning += chunk; redraw(); },
      onTool: (tool) => { agent.steps.push(describeTool(tool)); agent.reasoning += '\n'; redraw(); },
      onWait: (seconds) => { waiting = seconds; redraw(); },
    });
    agent.status = 'done';
    return result;
  } catch (error) {
    agent.status = error.name === 'AbortError' ? 'stopped' : 'error';
    throw error;
  } finally {
    waiting = 0;
    cancelAnimationFrame(frame);
    drawAgent(index);
  }
}

function describeTool(tool) {
  let args = {};
  try { args = JSON.parse(tool.arguments); } catch { /* shown without details */ }
  if (args.query) return `Ищет: ${args.query}`;
  if (args.pattern) return `Ищет на странице: ${args.pattern}`;
  if (typeof args.id === 'string') return `Открывает: ${args.id}`;
  return args.loc === undefined ? 'Открывает страницу из результатов' : 'Читает страницу дальше';
}

function handOff(index, title, lines) {
  state.agents[index].handoff = { title, lines: lines.filter(Boolean) };
  drawAgent(index);
  cards[index].handoff.scrollIntoView({ block: 'nearest' });
}

const describeTask = (task) => [
  `ИНН покупателя: ${task.inn}`,
  ...task.items.map((item) => `${item.name}: ${item.quantity} ${item.unit} по ${item.price} руб.`),
  `Итого: ${formatTotal(task.items)}`,
  task.payment && `Оплата: ${task.payment}`,
  task.delivery && `Передача: ${task.delivery}`,
  ...task.special,
];

const describeBuyer = (buyer) => [
  buyer.name, buyer.ogrn && `ОГРН ${buyer.ogrn}`, buyer.kpp && `КПП ${buyer.kpp}`,
  buyer.address, buyer.director && `Руководитель: ${buyer.director}`, buyer.status && `Статус: ${buyer.status}`,
];

const STAGES = [
  async () => {
    const messages = state.messages.map(({ role, content }) => ({ role, content }));
    const result = await runAgent(0, (options) => runManager({ ...options, messages, task: state.task }));
    if (result.answer) {
      state.stage = null;
      say('assistant', result.answer);
      return;
    }
    state.task = result.task;
    handOff(0, 'Передал агенту 2', describeTask(result.task));
    state.stage = 1;
  },
  async () => {
    const { inn } = state.task;
    if (state.buyer?.inn === inn) {
      Object.assign(state.agents[1], { status: 'done', reasoning: '', steps: ['Этот ИНН уже найден, повторный поиск не нужен'] });
    } else {
      state.buyer = await runAgent(1, (options) => runSearcher({ ...options, inn }));
    }
    handOff(1, 'Передал агенту 3', describeBuyer(state.buyer));
    state.stage = 2;
  },
  async () => {
    const { task, buyer } = state;
    const terms = await runAgent(2, (options) => runWriter({ ...options, task, buyer }));
    const contract = { task, buyer, terms, date: new Date().toISOString() };
    handOff(2, 'Передал вам', ['Договор купли-продажи (оферта)', `Сумма: ${formatTotal(task.items)}`]);
    state.stage = null;
    const missing = missingFields({ ...contract, seller });
    say('assistant', [
      `Договор-оферта для ${buyer.name} на ${formatTotal(task.items)} готов.`,
      ...buyer.warnings,
      missing.length ? `Осталось заполнить: ${missing.join(', ')}.` : '',
      'Проверьте текст и реквизиты перед отправкой клиенту.',
    ].filter(Boolean).join('\n'), { contract, url: buyer.url });
  },
];

async function run() {
  controller = new AbortController();
  $('chat-error').hidden = true;
  $('send').textContent = 'Стоп';
  for (const button of $('actions').children) button.disabled = true;
  let failure = null;
  try {
    while (state.stage !== null) {
      await STAGES[state.stage]();
      save();
    }
  } catch (error) {
    failure = error.name === 'AbortError' ? 'Работа остановлена.' : `${AGENTS[state.stage].name}: ${error.message}`;
  }
  controller = null;
  save();
  $('send').textContent = 'Отправить';
  for (const button of $('actions').children) button.disabled = false;
  $('status').textContent = failure ? '' : 'Готово';
  if (failure) showError(failure);
}

/* ---------- Document ---------- */

function openDocument(contract) {
  // Seller details are applied on opening, so later corrections reach earlier contracts too.
  $('document').replaceChildren(buildContract({ ...contract, seller }));
  $('doc-dialog').showModal();
  $('doc-dialog').scrollTop = 0;
}

$('download').addEventListener('click', () => {
  const link = el('a');
  link.href = URL.createObjectURL(wordFile($('document').firstChild));
  link.download = 'Договор-оферта.doc';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
});
$('print').addEventListener('click', () => window.print());
$('close-doc').addEventListener('click', () => $('doc-dialog').close());

/* ---------- Setup ---------- */

const keyInputs = [...$('key-form').querySelectorAll('[name=key]')];

function showKeys(error = '') {
  $('key-form').hidden = false;
  $('workspace').hidden = true;
  $('actions').hidden = true;
  $('cancel-keys').hidden = !models.length;
  $('forget-keys').hidden = !keys;
  $('remember').checked = Boolean(localStorage.getItem(STORE.keys));
  keyInputs.forEach((input, index) => { input.value = keys?.[index] || ''; });
  $('key-error').textContent = error;
  $('key-error').hidden = !error;
}

function showWorkspace() {
  $('key-form').hidden = true;
  $('workspace').hidden = false;
  $('actions').hidden = false;
  drawAgents();
  drawChat();
}

async function connect(candidates) {
  const lists = await Promise.all(candidates.map((key, index) => listModels(key).catch((error) => {
    error.message = `${AGENTS[index].name}: ${error.message}`;
    throw error;
  })));
  models = pickModels(lists);
}

function forgetKeys() {
  localStorage.removeItem(STORE.keys);
  sessionStorage.removeItem(STORE.keys);
}

$('key-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const candidates = keyInputs.map((input) => input.value.trim());
  const button = $('key-form').querySelector('[type=submit]');
  button.disabled = true;
  $('key-error').hidden = true;
  try {
    await connect(candidates);
    keys = candidates;
    forgetKeys();
    ($('remember').checked ? localStorage : sessionStorage).setItem(STORE.keys, JSON.stringify(keys));
    showWorkspace();
  } catch (error) {
    $('key-error').textContent = error.message;
    $('key-error').hidden = false;
  } finally {
    button.disabled = false;
  }
});
$('open-keys').addEventListener('click', () => showKeys());
$('cancel-keys').addEventListener('click', showWorkspace);
$('forget-keys').addEventListener('click', () => {
  forgetKeys();
  keys = null;
  models = [];
  showKeys();
});

$('open-seller').addEventListener('click', () => {
  for (const field of $('seller-form').querySelectorAll('[name]')) field.value = seller[field.name] || '';
  $('seller-dialog').showModal();
});
$('cancel-seller').addEventListener('click', () => $('seller-dialog').close());
$('seller-form').addEventListener('submit', (event) => {
  event.preventDefault();
  seller = Object.fromEntries([...new FormData($('seller-form'))].map(([name, value]) => [name, value.trim()]));
  write(STORE.seller, seller);
  $('seller-dialog').close();
});

/* ---------- Composer and tabs ---------- */

function resizeInput() {
  $('input').style.height = 'auto';
  $('input').style.height = `${$('input').scrollHeight + 2}px`;
}

$('composer').addEventListener('submit', (event) => {
  event.preventDefault();
  if (controller) {
    controller.abort();
    return;
  }
  const content = $('input').value.trim();
  if (!content) return;
  $('input').value = '';
  resizeInput();
  state.agents = freshAgents();
  state.stage = 0;
  controller = new AbortController(); // keeps drawChat from reporting unfinished work
  say('user', content);
  drawAgents();
  run();
});
$('input').addEventListener('input', resizeInput);
$('input').addEventListener('keydown', (event) => {
  // On touch screens Enter makes a new line; the button sends.
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || matchMedia('(pointer: coarse)').matches) return;
  event.preventDefault();
  if (!controller) $('composer').requestSubmit();
});
$('example').addEventListener('click', () => {
  $('input').value = EXAMPLE;
  resizeInput();
  $('input').focus();
});
$('retry').addEventListener('click', () => { if (!controller) run(); });
$('new-chat').addEventListener('click', () => {
  if (state.messages.length && !confirm('Начать новый чат? Разговор и договоры в нём будут удалены.')) return;
  state = freshState();
  save();
  drawAgents();
  drawChat();
});

for (const tab of $('tabs').children) {
  tab.addEventListener('click', () => {
    $('workspace').dataset.tab = tab.dataset.tab;
    for (const other of $('tabs').children) other.setAttribute('aria-pressed', String(other === tab));
  });
}

// The previous version kept a single key and a plain chat.
if (!keys) {
  const old = localStorage.getItem('groq-chat:key') || sessionStorage.getItem('groq-chat:key');
  showKeys();
  if (old) keyInputs[0].value = old;
} else {
  connect(keys).then(showWorkspace, (error) => showKeys(error.message));
}
for (const name of ['key', 'model', 'history']) localStorage.removeItem(`groq-chat:${name}`);
