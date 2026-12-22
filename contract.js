// Builds the sale contract. Names, numbers and sums come from data, never from model text.
export const BLANK = '__________';

export function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== '') node.textContent = text;
  if (className) node.className = className;
  return node;
}

const money = (value) => new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
const amount = (item) => Math.round(item.quantity * item.price * 100) / 100;
export const total = (items) => Math.round(items.reduce((sum, item) => sum + amount(item), 0) * 100) / 100;
export const formatTotal = (items) => `${money(total(items))} руб.`;

export function missingFields({ seller, buyer, task }) {
  const missing = [];
  if (!seller.name || !seller.inn || !seller.ogrn || !seller.address || !seller.bank) missing.push('ваши реквизиты');
  if (!seller.tax) missing.push('НДС');
  if (!task.offer_days) missing.push('срок действия оферты');
  if (!task.payment) missing.push('порядок оплаты');
  if (!task.delivery) missing.push('условия передачи товара');
  if (!buyer.director) missing.push('руководитель покупателя');
  if (!buyer.ogrn || !buyer.address) missing.push('часть реквизитов покупателя');
  return missing;
}

export function buildContract({ seller, buyer, task, terms, date }) {
  const root = el('article');
  const day = new Date(date);
  const format = (value) => value.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
  const until = new Date(day);
  until.setDate(until.getDate() + (task.offer_days || 0));
  const deadline = task.offer_days ? `${format(until)} включительно` : BLANK;
  const sum = formatTotal(task.items);

  let section = 0;
  const add = (title, clauses) => {
    const texts = clauses.filter(Boolean);
    if (!texts.length) return;
    section += 1;
    root.append(el('h2', `${section}. ${title}`));
    texts.forEach((text, index) => root.append(el('p', `${section}.${index + 1}. ${text}`)));
  };

  root.append(
    el('h1', 'Договор купли-продажи № ______'),
    el('p', '(оферта)', 'center'),
    el('p', `г. ${task.city || BLANK}, ${format(day)}`),
    el('p', `${seller.name || BLANK} (далее — «Продавец») направляет ${buyer.name}, ИНН ${buyer.inn} (далее — «Покупатель»), предложение (оферту) заключить договор купли-продажи на изложенных ниже условиях.`),
  );

  add('Предмет договора', [
    'Продавец обязуется передать в собственность Покупателя товар, указанный в Спецификации (далее — Товар), а Покупатель обязуется принять Товар и уплатить за него цену, предусмотренную договором.',
    terms.subject,
    'Наименование, количество и цена Товара определены в Спецификации, которая является неотъемлемой частью договора.',
  ]);
  add('Оферта и акцепт', [
    'Настоящий документ является офертой в соответствии со статьёй 435 Гражданского кодекса РФ, адресован только указанному Покупателю и не является публичной офертой.',
    `Срок для акцепта: до ${deadline}.`,
    'Акцептом признаётся получение Продавцом в указанный срок подписанного Покупателем экземпляра договора либо полная или частичная оплата Товара Покупателем в указанный срок (пункт 3 статьи 438 ГК РФ).',
    'Ответ о согласии заключить договор на иных условиях акцептом не является и признаётся новой офертой (статья 443 ГК РФ).',
  ]);
  add('Цена и порядок оплаты', [
    `Общая цена Товара составляет ${sum}`,
    `НДС: ${seller.tax || BLANK}.`,
    terms.payment || `Порядок и срок оплаты: ${BLANK}.`,
    'Оплата производится в рублях в безналичном порядке на счёт Продавца, указанный в договоре. Обязанность по оплате считается исполненной в момент зачисления денежных средств на счёт Продавца.',
  ]);
  add('Передача товара', [
    terms.delivery || `Срок, место и способ передачи Товара: ${BLANK}.`,
    'Передача Товара оформляется товарной накладной или универсальным передаточным документом, который подписывают обе стороны.',
    'Право собственности на Товар и риск его случайной гибели или повреждения переходят к Покупателю в момент передачи Товара.',
  ]);
  add('Качество и приёмка', [
    terms.quality || 'Качество Товара должно соответствовать обязательным требованиям законодательства РФ и обычно предъявляемым требованиям к товарам такого рода.',
    'Покупатель проверяет количество, комплектность и внешний вид Товара при его передаче и указывает выявленные недостатки в передаточном документе.',
    'Требования, связанные с недостатками Товара, предъявляются в порядке и сроки, установленные статьями 475–477 ГК РФ.',
  ]);
  add('Ответственность сторон', [
    'За неисполнение или ненадлежащее исполнение обязательств стороны несут ответственность в соответствии с законодательством РФ.',
    'Сторона освобождается от ответственности, если докажет, что надлежащее исполнение оказалось невозможным вследствие непреодолимой силы (пункт 3 статьи 401 ГК РФ).',
  ]);
  add('Разрешение споров', [
    'До обращения в суд обязательно направление претензии. Срок ответа на претензию — 30 календарных дней со дня её направления.',
    'Неурегулированные споры рассматриваются арбитражным судом в соответствии с законодательством РФ.',
  ]);
  add('Особые условия', terms.special || []);
  add('Заключительные положения', [
    'Договор считается заключённым с момента получения Продавцом акцепта и действует до полного исполнения сторонами обязательств.',
    'Если начало какого-либо срока в договоре не указано, он исчисляется со дня получения Продавцом акцепта.',
    'Изменения и дополнения к договору действительны, если они совершены в письменной форме и подписаны обеими сторонами.',
    'Во всём, что не предусмотрено договором, стороны руководствуются законодательством РФ.',
  ]);

  section += 1;
  root.append(el('h2', `${section}. Реквизиты и подписи сторон`));
  const parties = el('table');
  const row = el('tr');
  const party = (title, lines, signer) => {
    const cell = el('td');
    cell.append(el('p', title, 'strong'), ...lines.filter(Boolean).map((line) => el('p', line)),
      el('p', `_______________ / ${signer || BLANK}`), el('p', 'М. П. (при наличии)'));
    return cell;
  };
  row.append(
    party('Продавец', [
      seller.name || BLANK, `ИНН ${seller.inn || BLANK}`, `ОГРН/ОГРНИП ${seller.ogrn || BLANK}`,
      `Адрес: ${seller.address || BLANK}`, `Банковские реквизиты: ${seller.bank || BLANK}`, seller.contacts,
    ]),
    party('Покупатель', [
      buyer.name, `ИНН ${buyer.inn}`, buyer.inn.length === 10 && `КПП ${buyer.kpp || BLANK}`,
      `ОГРН/ОГРНИП ${buyer.ogrn || BLANK}`, `Адрес: ${buyer.address || BLANK}`,
      buyer.inn.length === 10 && `Руководитель: ${buyer.director || BLANK}`, `Банковские реквизиты: ${BLANK}`,
    ]),
  );
  parties.append(row);
  root.append(parties, el('h2', 'Спецификация'));

  const goods = el('table', '', 'goods');
  const head = el('tr');
  head.append(...['№', 'Наименование', 'Кол-во', 'Ед.', 'Цена, руб.', 'Сумма, руб.'].map((text) => el('th', text)));
  goods.append(head);
  task.items.forEach((item, index) => {
    const line = el('tr');
    line.append(...[String(index + 1), item.name, String(item.quantity).replace('.', ','), item.unit, money(item.price), money(amount(item))]
      .map((text) => el('td', text)));
    goods.append(line);
  });
  root.append(goods, el('p', `Итого: ${sum}`, 'strong'));
  return root;
}

// Word opens HTML saved with the .doc extension.
export function wordFile(article) {
  const style = `body{font:12pt "Times New Roman",serif}h1{font-size:14pt;text-align:center}h2{font-size:12pt;margin:14pt 0 4pt}
p{margin:0 0 6pt}.center{text-align:center}.strong{font-weight:bold}table{width:100%;border-collapse:collapse}
td,th{padding:4pt;vertical-align:top;text-align:left}.goods td,.goods th{border:1px solid #000}`;
  const html = `<html><head><meta charset="utf-8"><title>Договор</title><style>${style}</style></head><body>${article.innerHTML}</body></html>`;
  return new Blob(['\ufeff', html], { type: 'application/msword' });
}
