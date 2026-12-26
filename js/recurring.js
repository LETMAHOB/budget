import { money, esc } from './fmt.js';
import { cacheGet, cacheSet } from './db.js';
import { loadRecurring, saveRecurring } from './data.js';

const bangkok = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
const tomorrow = () => new Date(Date.parse(bangkok()) + 86400000).toISOString().slice(0, 10);
const date = d => d.split('-').reverse().join('.');
const live = p => p.status === 'active' && (!p.last_date || p.next_due <= p.last_date);
const disabled = flag => flag ? 'disabled' : '';
const option = (id, name, selected) => `<option value="${esc(id)}" ${id === selected ? 'selected' : ''}>${esc(name)}</option>`;

// План месяца включает выполненные и пропущенные попытки. Осталось — только запланированные.
export function monthPlan(rows, month, currency, rates) {
  const rate = c => c === 'RUB' ? 1 : rates?.[c]?.rate;
  const cents = (value, c) => {
    if (currency === c) return Math.round(value * 100);
    if (!(rate(c) > 0 && rate(currency) > 0)) return NaN;
    // rates.rub_per_unit хранится с шестью знаками. Округляем один раз до сотых.
    const from = BigInt(Math.round(rate(c) * 1e6));
    const to = BigInt(Math.round(rate(currency) * 1e6));
    return Number((BigInt(Math.round(value * 100)) * from + to / 2n) / to);
  };
  let past = 0, pending = 0;
  for (const p of rows) {
    if (p.last_run?.startsWith(month)) past += cents(p.last_amount, p.last_currency);
    if (live(p) && p.next_due.startsWith(month)) pending += cents(p.amount, p.currency);
  }
  return { total: (past + pending) / 100, left: pending / 100 };
}

function renderList(rows, currency, state, readonly, expanded = false) {
  const month = bangkok().slice(0, 7);
  const { total, left } = monthPlan(rows, month, currency, state.refs?.latestRates);
  const card = p => {
    const apartment = state.refs?.apartments?.find(a => a.id === p.apartment_id);
    const active = live(p);
    const archived = p.status === 'archived';
    const next = active ? `Следующее списание · ${date(p.next_due)}` :
      archived ? 'В архиве' : p.status === 'paused' ? 'Приостановлено' : 'Срок завершён';
    const labels = { paid: 'Списано', insufficient: 'Не списано · недостаточно средств',
      unavailable: 'Не списано · проверь счёт, категорию и курсы' };
    return `<section class="card rp-card" data-id="${esc(p.id)}">
      <details><summary><span class="dep-row"><b>${esc(p.name)}</b><b>${money(p.amount,p.currency)}</b></span></summary>
        <div class="rp-actions">
          ${p.status === 'active' ? '<button class="btn-secondary" data-action="edit">Изменить</button>' : ''}
          ${active ? '<button class="btn-secondary" data-action="paused">Приостановить</button>' : ''}
          ${p.status !== 'active' ? '<button class="btn-secondary" data-action="active">Возобновить</button>' : ''}
          ${!archived ? '<button class="btn-secondary" data-action="archived">В архив</button>' : ''}
        </div>
      </details>
      <div class="rp-note muted">${p.frequency === 'monthly' ? 'Ежемесячно' : 'Ежегодно'} · ${esc(p.account_name)} · ${esc(p.category_name)}</div>
      ${p.apartment_id ? `<div class="rp-note muted">Квартира · ${esc(apartment?.name ?? 'Название недоступно')}</div>` : ''}
      <div class="rp-note">${next}</div>
      <div class="rp-note ${!p.result ? 'muted' : p.result === 'paid' ? 'rp-ok' : 'rp-fail'}">
        ${p.result ? date(p.last_run) + ' · ' + labels[p.result] : 'Ожидает первого списания'}
      </div></section>`;
  };
  const active = rows.filter(live);
  const other = rows.filter(p => !live(p));
  return `<section class="card">
    <h2>Регулярные платежи · ${active.length}</h2>
    <div class="seg">${['RUB','THB','USD'].map(c =>
      `<button class="seg-btn ${currency === c ? 'active' : ''}" data-cur="${c}">${c}</button>`).join('')}</div>
    <div class="dep-row"><span>План на месяц</span><b>${money(total,currency)}</b></div>
    <div class="dep-row"><span>Осталось по графику</span><b>${money(left,currency)}</b></div>
    ${Number.isFinite(total) ? '' : '<p class="muted rp-note">Для пересчёта не хватает курса валюты.</p>'}
    <button class="btn-primary" data-action="new" ${disabled(readonly || !state.refs)}>＋ Добавить платёж</button>
  </section>
    ${active.length ? `<details class="finance-list" ${expanded ? 'open' : ''}>
      <summary><span><span class="expand-label">Показать</span><span class="collapse-label">Скрыть</span> платежи (${active.length})</span></summary>
      ${active.map(card).join('')}
    </details>` : ''}
  ${other.length ? `<details><summary>Неактивные · ${other.length}</summary>${other.map(card).join('')}</details>` : ''}`;
}

function editor(p, refs) {
  const apartments = refs.apartments ?? [];
  const missing = p.apartment_id && !apartments.some(a => a.id === p.apartment_id);
  const accounts = refs.accounts.filter(a => !a.archived_at);
  const cats = refs.categories.filter(c => c.kind === 'expense' && !c.archived_at);
  return `<form class="card">
    <h2>${p.id ? 'Изменить платёж' : 'Новый платёж'}</h2>
    <label>Название<input class="field-select" name="name" maxlength="80" required value="${esc(p.name)}"></label>
    <label>Счёт<select class="field-select" name="account_id" required>
      <option value="">Выбери счёт</option>${accounts.map(a => option(a.id, a.name + ' · ' + a.currency,p.account_id)).join('')}
    </select></label>
    <label>Сумма <span id="rp-unit"></span><input name="amount" class="field-select" inputmode="decimal" required value="${esc(p.amount)}"></label>
    <label>Категория<select class="field-select" name="category_id" required>
      <option value="">Выбери категорию</option>${cats.map(c => option(c.id,c.name,p.category_id)).join('')}
    </select></label>
    <label>Квартира<select class="field-select" name="apartment_id">
      <option value="">Без привязки</option>
      ${missing ? option(p.apartment_id, 'Сохранить текущую привязку', p.apartment_id) : ''}
      ${apartments.map(a => option(a.id, a.name, p.apartment_id)).join('')}
    </select></label>
    <label>Периодичность<select class="field-select" name="frequency">
      ${option('monthly','Ежемесячно',p.frequency)}${option('yearly','Ежегодно',p.frequency)}
    </select></label>
    <label>Первое списание<input class="field-select" name="first_date" type="date" required
      min="${p.id && p.first_date < tomorrow() ? p.first_date : tomorrow()}" max="9899-12-31" value="${p.first_date || tomorrow()}"></label>
    <label>Последняя допустимая дата (необязательно)<input class="field-select" name="last_date" type="date" max="9899-12-31" value="${p.last_date || ''}"></label>
    <p class="rp-note muted">С 00:05 по Таиланду. При нехватке денег в бюджете расход пропускается. Банк не затрагивается.</p>
    <div role="alert" class="form-error"></div>
    <button type="submit" class="btn-primary">Сохранить</button>
    <button type="button" class="btn-secondary" data-action="cancel">Отмена</button>
  </form>`;
}

export function paymentFields(data, original) {
  data.name = data.name.trim();
  data.amount = data.amount.trim().replace(',','.');
  if (!data.name) throw Error('Укажи название');
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(data.amount) || Number(data.amount) <= 0)
    throw Error('Укажи положительную сумму с точностью до сотых');
  if (data.first_date !== original.first_date && data.first_date < tomorrow())
    throw Error('Новую дату можно выбрать с завтрашнего дня');
  if (data.last_date && data.last_date < data.first_date)
    throw Error('Дата окончания раньше первого списания');
  data.apartment_id ||= null;
  data.last_date ||= null;
  return data;
}

export function bindRecurring(box, state) {
  const key = 'recurring:' + state.userId;
  let rows, editing = false, busy = false, dead = false, readonly = true;
  let currency = 'RUB';
  let refs = state.refs;
  box.innerHTML = '<div role="status">Загружаю платежи…</div><div class="rp-body"></div>';
  const note = box.querySelector('[role=status]');
  const body = box.querySelector('.rp-body');
  let expanded = false;
  function rememberList() {
    expanded = body.querySelector('.finance-list')?.open ?? expanded;
  }
  function draw() {
    if (dead || editing || !rows) return;
    rememberList();
    body.innerHTML = renderList(rows, currency, state, readonly, expanded);
    if (readonly || !state.refs) body.querySelectorAll('[data-action]').forEach(b => b.disabled = true);
  }
  async function refresh() {
    if (editing || busy || dead) return;
    busy = true;
    try {
      if (!navigator.onLine) throw Error();
      const result = await loadRecurring();
      if (dead) return;
      rows = result;
      readonly = false;
      note.textContent = '';
      try { await cacheSet(key, rows); }
      catch { note.textContent = 'Не удалось обновить копию платежей на телефоне.'; }
    } catch {
      readonly = true;
      rows ??= await cacheGet(key).catch(() => null);
      note.textContent = rows ? 'Сохранённая копия платежей. Изменения временно недоступны.' : 'Платежи недоступны.';
      note.insertAdjacentHTML('beforeend','<button class="btn-secondary" data-action="retry">Обновить</button>');
    } finally { busy = false; draw(); }
  }
  async function save(id, fields, create = false) {
    if (busy || readonly) return;
    const error = body.querySelector('.form-error') || note;
    if (!navigator.onLine) { error.textContent = 'Для изменений нужен интернет.'; return; }
    busy = true;
    body.querySelectorAll('button,input,select').forEach(el => el.disabled = true);
    try {
      await saveRecurring(id, fields, create);
    } catch {
      error.textContent = 'Сохранение не подтверждено. Проверь сеть, счёт и категорию. Перед повторным добавлением обнови список.';
      body.querySelectorAll('button,input,select').forEach(el => el.disabled = false);
      return;
    } finally { busy = false; }
    editing = false;
    rows = null;
    rememberList();
    body.innerHTML = '';
    note.textContent = 'Обновляю платежи…';
    await refresh();
  }
  box.onclick = event => {
    const b = event.target.closest('button');
    if (!b || busy) return;
    const action = b.dataset.action;
    if (action === 'retry') return refresh();
    if (b.dataset.cur) { currency = b.dataset.cur; draw(); return; }
    if (!action || readonly) return;
    if (action === 'cancel') { editing = false; draw(); refresh(); return; }
    const p = rows.find(x => x.id === b.closest('[data-id]')?.dataset.id) || {};
    if (['paused','active','archived'].includes(action) && p.id) {
      return save(p.id, { status: action });
    }
    if (!['new','edit'].includes(action)) return;
    rememberList();
    editing = true;
    const id = p.id || crypto.randomUUID();
    body.innerHTML = editor(p, state.refs);
    const form = body.querySelector('form');
    const f = form.elements;
    form.onchange = () => {
      const account = state.refs.accounts.find(a => a.id === f.account_id.value);
      form.querySelector('#rp-unit').textContent = account?.currency || '';
      f.last_date.min = f.first_date.value;
    };
    form.onchange();
    form.onsubmit = e => {
      e.preventDefault();
      try { save(id, paymentFields(Object.fromEntries(new FormData(form)), p), !p.id); }
      catch (err) { form.querySelector('.form-error').textContent = err.message; }
    };
    box.scrollIntoView({ block:'start' });
  };
  const visible = () => { if (!document.hidden) refresh(); };
  window.addEventListener('online', refresh);
  document.addEventListener('visibilitychange', visible);
  refresh();
  return {
    update() { if (refs !== state.refs) { refs = state.refs; if (!busy) draw(); } },
    destroy() {
      dead = true;
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', visible);
    }
  };
}
