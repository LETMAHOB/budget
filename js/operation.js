// Экран «Новая операция» (7.2) и изменение операции.
// Новая операция сначала ложится в очередь на телефоне и отправляется, когда есть сеть,
// поэтому ввод работает и без интернета. Изменение и удаление — только онлайн (раздел 9 ТЗ).

import { money, esc, curSym, curName } from './fmt.js';
import { svgIcon, categoryColors } from './icons.js';
import { enqueue } from './queue.js';
import { loadOp, updateOp, deleteOp } from './data.js';
import { todayIso } from './rates.js';

const SPEND_TYPES = [
  ['mandatory', 'Обязательные'],
  ['extra', 'Дополнительные'],
  ['fun', 'Развлечение'],
  ['optional', 'Необязательные'],
];

const KIND_WORD = { expense: 'расход', income: 'доход' };

// ---------- мелкие помощники ----------

function lastAccountId() {
  try { return localStorage.getItem('lastAccount'); } catch { return null; }
}
function rememberAccount(id) {
  try { localStorage.setItem('lastAccount', id); } catch { /* не страшно */ }
}

function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function dateLabel(iso) {
  const today = todayIso();
  if (iso === today) return 'Сегодня';
  if (iso === addDays(today, -1)) return 'Вчера';
  const d = new Date(`${iso}T00:00:00`);
  const opts = { day: 'numeric', month: 'short' };
  if (iso.slice(0, 4) !== today.slice(0, 4)) opts.year = 'numeric';
  return new Intl.DateTimeFormat('ru-RU', opts).format(d);
}

// Сумма, которую набирают на клавиатуре: строка вида «1234,5»
const amountValue = (str) => (str ? Number(str.replace(',', '.')) : 0);
const groupDigits = (str) => {
  const [int, frac] = str.split(',');
  const g = (int || '0').replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return frac !== undefined ? `${g},${frac}` : g;
};

function pressKey(str, key) {
  if (key === 'back') return str.slice(0, -1);
  if (key === ',') {
    if (str.includes(',')) return str;
    return (str || '0') + ',';
  }
  const [int, frac] = str.split(',');
  if (frac !== undefined) return frac.length >= 2 ? str : str + key;
  if (int.length >= 9) return str;
  if (int === '0') return key;           // без ведущих нулей
  return str + key;
}

// Подсказка «≈ ₽…» при вводе. Только для показа: в базу пишется исходная сумма,
// а все расчёты для отчётов делают views. Курсы — последние сохранённые на телефоне.
function preview(amount, currency, latestRates) {
  const rate = (c) => (c === 'RUB' ? 1 : latestRates?.[c]?.rate);
  if (!amount) return '';
  if (currency === 'THB') {
    const r = rate('THB');
    return r ? `≈ ${money(amount * r, 'RUB', { whole: true })} · курс ${String(r.toFixed(2)).replace('.', ',')}` : '';
  }
  const from = rate(currency);
  const to = rate('THB');
  return from && to ? `≈ ${money(amount * from / to, 'THB', { whole: true })}` : '';
}

// ---------- экран ----------

export function screenOperation(state, { id } = {}) {
  return {
    keep: true,
    hideNav: true,
    navActive: 'new',
    html: `<div id="op-root"><p class="muted">${id ? 'Загружаю операцию…' : ''}</p></div>`,
    bind(root, ctx) {
      const box = root.querySelector('#op-root');
      if (!id) {
        mountForm(box, ctx, null);
        return undefined;
      }
      if (!navigator.onLine) {
        box.innerHTML = topbar('Изменить операцию') + '<section class="card"><p class="muted">Нет сети. Изменять и удалять операции можно только онлайн.</p></section>';
        return undefined;
      }
      loadOp(id).then((op) => {
        if (!op) { box.innerHTML = topbar('Изменить операцию') + '<section class="card"><p class="muted">Операция не найдена.</p></section>'; return; }
        if (!['expense', 'income'].includes(op.kind)) {
          box.innerHTML = topbar('Операция') + `<section class="card"><p class="muted">${
            op.kind === 'transfer' ? 'Переводы можно будет изменять на этапе 4б.' : 'Начальный остаток и корректировки меняются через «Поправить остаток» (этап 4б).'}</p></section>`;
          return;
        }
        mountForm(box, ctx, op);
      }).catch((e) => {
        box.innerHTML = topbar('Изменить операцию') + `<section class="card"><p class="bad">${esc(e.message)}</p></section>`;
      });
      return undefined;
    },
  };
}

const topbar = (title) => `<div class="topbar"><a href="#feed" class="topbar-link">Отмена</a><span class="topbar-title">${esc(title)}</span><span></span></div>`;

function mountForm(box, ctx, op) {
  const refs = ctx.state.refs;
  const accounts = (refs?.accounts ?? []).filter((a) => !a.archived_at);
  const categories = (refs?.categories ?? []).filter((c) => !c.archived_at);
  const usage = new Map((refs?.usage ?? []).map((u) => [u.category_id, Number(u.uses_60d) || 0]));

  if (!accounts.length) {
    box.innerHTML = topbar('Новая операция') + '<section class="card"><p class="muted">Сначала заведите счёт на вкладке «Счета».</p></section>';
    return;
  }

  const isEdit = !!op;
  let commentOpen = false;
  let flatId = op?.apartment_id ?? '';
  const canLink = cat => f.kind === 'expense' || (cat && (
    /^сдача квартир(ы)?$/iu.test(cat.name.trim()) ||
    (op?.apartment_id && op.category_id === cat.id)
  ));
  const defaultAccount = () => {
    const last = accounts.find((a) => a.id === lastAccountId());
    return last ?? accounts.find((a) => a.kind === 'cash' && a.currency === 'THB') ?? accounts[0];
  };
  const account = () => accounts.find((a) => a.id === f.accountId) ?? accounts[0];
  // По умолчанию валюта операции = валюта счёта; баты для не-батового счёта — переключателем
  const defaultCurrency = (acc) => acc.currency;

  const f = isEdit ? {
    kind: op.kind,
    amountStr: String(op.amount).replace('.', ',').replace(/,00$/, '').replace(/(,\d)0$/, '$1'),
    accountId: op.account_id,
    currency: op.currency,
    amountAccStr: op.amount_acc != null ? String(op.amount_acc).replace('.', ',') : '',
    categoryId: op.category_id,
    date: op.op_date,
    comment: op.comment ?? '',
  } : {
    kind: 'expense',
    amountStr: '',
    accountId: defaultAccount().id,
    currency: defaultCurrency(defaultAccount()),
    amountAccStr: '',
    categoryId: null,
    date: todayIso(),
    comment: '',
  };
  let accOpen = false;       // поле «точно списано с карты» раскрывается по кнопке — экран не растёт

  // Сетка 4×2: 7 самых частых категорий вида за 60 дней (при равенстве — порядок из справочника) + «Ещё».
  // Два ряда, а не три — чтобы экран со всеми полями помещался на iPhone без прокрутки.
  const GRID_SIZE = 7;
  function gridCategories() {
    const list = categories.filter((c) => c.kind === f.kind)
      .sort((a, b) => (usage.get(b.id) ?? 0) - (usage.get(a.id) ?? 0) || a.sort - b.sort);
    const top = list.slice(0, GRID_SIZE);
    const chosen = list.find((c) => c.id === f.categoryId);
    if (chosen && !top.includes(chosen)) top.splice(GRID_SIZE - 1, 1, chosen);
    return top;
  }

  const tile = (c) => {
    const col = categoryColors(c);
    return `<button type="button" class="cat-tile${c.id === f.categoryId ? ' active' : ''}" data-cat="${c.id}">
      <span style="color:${col.fg}">${svgIcon(c.icon, 24)}</span><span class="cat-name">${esc(c.name)}</span></button>`;
  };

  function draw() {
    const acc = account();
    const amount = amountValue(f.amountStr);
    const cat = categories.find((c) => c.id === f.categoryId);
    const flats = ctx.state.refs?.apartments ?? [];
    if (!canLink(cat)) flatId = '';
    const showAcc = f.currency !== acc.currency;
    const canSave = amount > 0 && cat;
    const curOptions = acc.currency === 'THB' ? [] : [acc.currency, 'THB'];

    box.innerHTML = `
      ${topbar(isEdit ? 'Изменить операцию' : 'Новая операция')}
      <div class="seg seg-wide op-kind">
        <button type="button" class="seg-btn${f.kind === 'expense' ? ' active' : ''}" data-kind="expense">Расход</button>
        <button type="button" class="seg-btn${f.kind === 'income' ? ' active' : ''}" data-kind="income">Доход</button>
      </div>

      <div class="op-amount">
        <span class="op-sym">${esc(curSym(f.currency) ?? f.currency)}</span><span class="op-num${f.amountStr ? '' : ' empty'}">${esc(groupDigits(f.amountStr || '0'))}</span>
      </div>
      <div class="op-preview">${esc(preview(amount, f.currency, ctx.state.refs?.latestRates))}</div>
      ${curOptions.length ? `<div class="op-curswitch">${curOptions.map((c) => `
        <button type="button" class="mini-chip${c === f.currency ? ' active' : ''}" data-cur="${c}">${esc(curSym(c) ?? c)} ${esc(curName(c))}</button>`).join('')}
        ${showAcc ? (accOpen || f.amountAccStr
          ? `<label class="op-accline">−${esc(curSym(acc.currency) ?? acc.currency)}<input name="amountAcc" inputmode="decimal" autocomplete="off" placeholder="с карты" value="${esc(f.amountAccStr)}"></label>`
          : `<button type="button" class="mini-chip" data-accopen>＋ точно в ${esc(curSym(acc.currency) ?? acc.currency)}</button>`) : ''}
      </div>` : ''}

      <div class="op-chips">
        <label class="chip">${svgIcon('wallet', 18)}<span>${esc(acc.name)}</span>
          <select name="account" aria-label="Счёт">${accounts.map((a) => `<option value="${a.id}"${a.id === acc.id ? ' selected' : ''}>${esc(a.name)} (${esc(a.currency)})</option>`).join('')}</select>
        </label>
        <label class="chip">${svgIcon('calendar', 18)}<span>${esc(dateLabel(f.date))}</span>
          <input type="date" name="date" value="${f.date}" max="${todayIso()}" aria-label="Дата">
        </label>
        <button type="button" class="chip comment-toggle" aria-controls="op-comment"
          aria-expanded="${commentOpen}" aria-label="Комментарий">${svgIcon('pencil', 20)}</button>
      </div>
      ${canLink(cat) && (flats.length || flatId) ? `<select class="field-select flat-select" name="apartment" aria-label="Квартира">
        <option value="">${f.kind === 'expense' ? '＋ Квартира (необязательно)' : 'Выбрать квартиру'}</option>
        ${flatId && !flats.some(a => a.id === flatId) ? `<option selected value="${esc(flatId)}">Привязанная квартира</option>` : ''}
        ${flats.map(a => `<option value="${esc(a.id)}" ${a.id === flatId ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}
      </select>` : ''}
      <input class="op-comment" id="op-comment" ${commentOpen ? '' : 'hidden'} name="comment" aria-label="Комментарий" enterkeyhint="done" maxlength="200" placeholder="Комментарий" autocomplete="off" value="${esc(f.comment)}">

      <div class="cat-grid">
        ${gridCategories().map(tile).join('')}
        <button type="button" class="cat-tile" data-more><span>${svgIcon('dots', 24)}</span><span class="cat-name">Ещё</span></button>
      </div>

      <div class="keypad">
        ${['1', '2', '3', '4', '5', '6', '7', '8', '9', ',', '0', 'back'].map((k) => `
          <button type="button" class="key" data-key="${k}">${k === 'back' ? svgIcon('backspace', 26) : k}</button>`).join('')}
      </div>

      <p class="form-error" id="op-error"></p>
      <button type="button" class="btn-primary op-save" ${canSave ? '' : 'disabled'}>${
        isEdit ? 'Сохранить изменения' : `Сохранить ${KIND_WORD[f.kind]}${amount ? ` · ${money(amount, f.currency)}` : ''}`}</button>
      ${isEdit ? '<button type="button" class="btn-secondary op-delete">Удалить операцию</button>' : ''}
      <div id="op-sheet"></div>`;

    bindForm();
  }

  function error(text) {
    const el = box.querySelector('#op-error');
    if (el) el.textContent = text;
  }

  function openSheet() {
    const groups = f.kind === 'expense'
      ? SPEND_TYPES.map(([t, label]) => [label, categories.filter((c) => c.kind === 'expense' && c.spend_type === t)])
      : [['Доходы', categories.filter((c) => c.kind === 'income')]];
    const sheet = box.querySelector('#op-sheet');
    sheet.innerHTML = `
      <div class="sheet-backdrop" data-close></div>
      <div class="sheet">
        <div class="sheet-head"><span>Все категории</span><button type="button" class="topbar-link" data-close>Закрыть</button></div>
        ${groups.map(([label, list]) => `
          <div class="sheet-group">${esc(label)}</div>
          <div class="cat-grid">${list.map(tile).join('')}</div>`).join('')}
      </div>`;
    sheet.querySelectorAll('[data-close]').forEach((el) => el.addEventListener('click', () => { sheet.innerHTML = ''; }));
    sheet.querySelectorAll('[data-cat]').forEach((el) => el.addEventListener('click', () => {
      f.categoryId = el.dataset.cat;
      draw();
    }));
  }

  async function save() {
    const acc = account();
    const amount = amountValue(f.amountStr);
    const accAmount = f.currency !== acc.currency && f.amountAccStr ? Number(f.amountAccStr.replace(/\s/g, '').replace(',', '.')) : null;
    if (accAmount !== null && !(accAmount > 0)) { error('Списано с карты — положительное число, например 66,50.'); return; }
    if (f.date > todayIso()) { error('Дата в будущем.'); return; }

    const fields = {
      op_date: f.date,
      kind: f.kind,
      account_id: acc.id,
      amount,
      currency: f.currency,
      amount_acc: accAmount,
      category_id: f.categoryId,
      apartment_id: flatId || null,
      comment: f.comment.trim() || null,
    };

    const button = box.querySelector('.op-save');
    button.disabled = true;

    if (isEdit) {
      if (!navigator.onLine) { error('Нет сети. Изменять операции можно только онлайн.'); button.disabled = false; return; }
      try {
        await updateOp(op.id, fields);
      } catch (e) {
        error(e.message); button.disabled = false; return;
      }
    } else {
      await enqueue({ id: crypto.randomUUID(), ...fields });
      rememberAccount(acc.id);
    }
    location.hash = '#feed';
    ctx.dataChanged();
  }

  async function remove() {
    if (!navigator.onLine) { error('Нет сети. Удалять операции можно только онлайн.'); return; }
    if (!confirm('Удалить операцию? Отменить это нельзя.')) return;
    try {
      await deleteOp(op.id);
    } catch (e) {
      error(e.message); return;
    }
    location.hash = '#feed';
    ctx.dataChanged();
  }

  function bindForm() {
    box.querySelector('[name=apartment]')?.addEventListener('change', e => { flatId = e.target.value; });
    box.querySelectorAll('[data-kind]').forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.kind !== f.kind) { flatId = ''; f.kind = b.dataset.kind; f.categoryId = null; draw(); }
    }));
    box.querySelectorAll('[data-key]').forEach((b) => b.addEventListener('click', () => {
      f.amountStr = pressKey(f.amountStr, b.dataset.key);
      draw();
    }));
    box.querySelectorAll('.cat-grid [data-cat]').forEach((b) => b.addEventListener('click', () => {
      f.categoryId = b.dataset.cat;
      draw();
    }));
    box.querySelector('[data-more]').addEventListener('click', openSheet);
    box.querySelectorAll('[data-cur]').forEach((b) => b.addEventListener('click', () => {
      f.currency = b.dataset.cur;
      f.amountAccStr = '';
      accOpen = false;
      draw();
    }));
    box.querySelector('[name=account]').addEventListener('change', (e) => {
      f.accountId = e.target.value;
      f.currency = defaultCurrency(account());
      f.amountAccStr = '';
      draw();
    });
    box.querySelector('[name=date]').addEventListener('change', (e) => {
      if (e.target.value) f.date = e.target.value;
      draw();
    });
    const comment = box.querySelector('#op-comment');
    const pencil = box.querySelector('.comment-toggle');
    function markComment() {
      const filled = !!f.comment.trim();
      pencil.classList.toggle('filled', filled);
      pencil.setAttribute('aria-label', filled ? 'Изменить комментарий' : 'Добавить комментарий');
    }
    function toggleComment() {
      commentOpen = !commentOpen;
      comment.hidden = !commentOpen;
      pencil.setAttribute('aria-expanded', String(commentOpen));
      if (commentOpen) comment.focus();
      else pencil.focus({ preventScroll: true });
    }
    markComment();
    pencil.addEventListener('click', toggleComment);
    comment.addEventListener('input', () => { f.comment = comment.value; markComment(); });
    comment.addEventListener('keydown', e => {
      if (!e.isComposing && (e.key === 'Enter' || e.key === 'Escape')) {
        e.preventDefault();
        toggleComment();
      }
    });
    box.querySelector('[name=amountAcc]')?.addEventListener('input', (e) => { f.amountAccStr = e.target.value; });
    box.querySelector('[data-accopen]')?.addEventListener('click', () => {
      accOpen = true;
      draw();
      box.querySelector('[name=amountAcc]')?.focus();
    });
    box.querySelector('.op-save').addEventListener('click', save);
    box.querySelector('.op-delete')?.addEventListener('click', remove);
  }

  draw();
}
