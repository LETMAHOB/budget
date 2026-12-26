import { bindRecurring } from './recurring.js';
import { accountsHeader } from './accounts.js';
import { money, esc } from './fmt.js';
import { todayIso } from './rates.js';
import { cacheGet, cacheSet } from './db.js';
import { loadDeposits, saveDeposit } from './data.js';

const day = 86400000;
const date = iso => iso.split('-').reverse().join('.');
const rub = cents => money(cents / 100, 'RUB');
const row = (label, value) => `<div class="dep-row"><span>${label}</span><b>${esc(value)}</b></div>`;

export function calculate(d) {
  const start = Date.parse(d.opened_on + 'T00:00:00Z');
  const end = new Date(start);
  if (d.unit === 'months') {
    const n = end.getUTCDate();
    end.setUTCMonth(end.getUTCMonth() + Number(d.term), 1);
    const last = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth()+1, 0));
    end.setUTCDate(Math.min(n, last.getUTCDate()));
  } else end.setUTCDate(end.getUTCDate() + Number(d.term));

  // Со следующего дня по дату возврата включительно. Общий знаменатель
  // для 365 и 366, округление до копеек только один раз.
  let weighted = 0;
  for (let t = start + day; t <= +end;) {
    const y = new Date(t).getUTCFullYear();
    const next = Date.UTC(y+1, 0);
    const stop = Math.min(next, +end + day);
    weighted += (stop-t)/day * ((next-Date.UTC(y,0))/day === 366 ? 365 : 366);
    t = stop;
  }
  const cents = Math.round(d.amount * 100);
  const den = 365n * 366n * 1000000n;
  const num = BigInt(cents) * BigInt(Math.round(d.rate * 10000)) * BigInt(weighted);
  return { ...d, cents, interest: Number((num + den/2n)/den),
    end: end.toISOString().slice(0,10), days: (end-start)/day };
}

function details(d) {
  return row('Закрытие', date(d.end)) + row('Дней', d.days) +
    row('Ожидаемый доход', rub(d.interest)) + row('К возврату', rub(d.cents + d.interest));
}

function list(rows, expanded = false) {
  const today = todayIso();
  const all = rows.map(calculate).sort((a,b) => a.end.localeCompare(b.end));
  const active = all.filter(d => !d.archived && d.opened_on <= today && today < d.end);
  const sum = key => rub(active.reduce((s,d) => s + d[key], 0));
  const card = d => `<section class="card">
    <div class="dep-row"><b>${esc(d.bank)}</b><b>${rub(d.cents)}</b></div>
    <p class="muted">${date(d.opened_on)} · ${d.rate}% годовых · ${d.term} ${d.unit === 'days' ? 'дн.' : 'мес.'}</p>
    ${details(d)}
    <button class="btn-secondary" data-edit="${d.id}">Изменить</button>
    <button class="btn-secondary" data-toggle="${d.id}">${d.archived ? 'Восстановить' : 'В архив'}</button>
  </section>`;
  const group = (name, items) => items.length ? `<details><summary>${name} · ${items.length}</summary>${items.map(card).join('')}</details>` : '';
  return `<section class="card"><h2>Активные вклады · ${active.length}</h2>
    ${active.length ? row('Сумма вкладов',sum('cents')) + row('Ожидаемый доход',sum('interest')) +
      row('Ближайшее закрытие',date(active[0].end)) : '<p class="muted">Активных вкладов пока нет</p>'}
    <button class="btn-primary" data-new>＋ Добавить вклад</button></section>
    ${active.length ? `<details class="finance-list" ${expanded ? 'open' : ''}>
      <summary><span><span class="expand-label">Показать</span><span class="collapse-label">Скрыть</span> вклады (${active.length})</span></summary>
      ${active.map(card).join('')}
    </details>` : ''}
    ${group('Будущие', all.filter(d => !d.archived && d.opened_on > today))}
    ${group('Срок истёк', all.filter(d => !d.archived && today >= d.end).reverse())}
    ${group('Архив', all.filter(d => d.archived))}
    <p class="muted">Вклады не меняют остатки на счетах. Проценты за весь срок рассчитаны без капитализации.</p>`;
}

function form(d) {
  const input = (label, name, attrs) => `<label>${label}<input class="field-select" name="${name}" ${attrs} required value="${esc(d[name])}"></label>`;
  return `<form class="card"><h2>${d.id ? 'Изменить вклад' : 'Новый вклад'}</h2>
    ${input('Банк','bank','maxlength="80"')}
    ${input('Сумма, ₽','amount','inputmode="decimal"')}
    ${input('Ставка, % годовых','rate','inputmode="decimal"')}
    ${input('Дата открытия','opened_on','type="date" min="1900-01-01" max="9899-12-31"')}
    ${input('Срок','term','inputmode="numeric"')}
    <label>Единица срока<select class="field-select" name="unit">
      <option value="months">Месяцы</option><option value="days" ${d.unit === 'days' ? 'selected' : ''}>Дни</option>
    </select></label>
    <div id="estimate"></div>
    <p class="muted">Простые проценты за фактические дни года (365 или 366). Сумма банка может отличаться.</p>
    <div class="form-error" role="alert"></div>
    <button class="btn-primary">Сохранить</button>
    <button type="button" class="btn-secondary" data-cancel>Отмена</button></form>`;
}

function read(f) {
  const d = Object.fromEntries(new FormData(f));
  d.bank = d.bank.trim();
  d.amount = d.amount.trim().replace(/(\d)\s+(?=\d{3}(?:\s|[.,]|$))/g,'$1').replace(',','.');
  d.rate = d.rate.trim().replace(',','.');
  if (!d.bank) throw Error('Укажи банк');
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(d.amount) || +d.amount <= 0) throw Error('Укажи положительную сумму с точностью до копеек');
  if (!/^\d{1,3}(\.\d{1,4})?$/.test(d.rate) || +d.rate > 100) throw Error('Ставка от 0 до 100%, до 4 знаков после запятой');
  const max = d.unit === 'days' ? 36525 : 1200;
  if (!/^\d+$/.test(d.term) || +d.term < 1 || +d.term > max) throw Error(`Срок от 1 до ${max}`);
  if (!f.checkValidity()) throw Error('Проверь дату открытия');
  return d;
}

export function screenDeposits(state) {
  return {
    navActive: 'accounts', keep: true,
    html: accountsHeader(true) + '<div id="recurring"></div><h2>Вклады</h2><div id="dep-status" role="status"></div><div id="deposits"></div>',
    bind(root) {
      const payments = bindRecurring(root.querySelector("#recurring"), state);
      const box = root.querySelector('#deposits');
      const status = root.querySelector('#dep-status');
      const key = 'deposits:' + state.userId;
      let rows, busy = false, editing = false, dead = false, loading = false;
      let expanded = false;
      function rememberList() {
        expanded = box.querySelector('.finance-list')?.open ?? expanded;
      }
      const show = () => {
        rememberList();
        editing = false;
        box.innerHTML = list(rows, expanded);
      };
      async function cache() {
        try { await cacheSet(key, rows); }
        catch { status.textContent = 'Данные получены, но не удалось обновить копию на телефоне.'; }
      }
      async function refresh() {
        if (editing || busy || loading || dead) return;
        loading = true;
        status.textContent = 'Загружаю вклады…';
        try {
          if (!navigator.onLine) throw Error();
          const result = await loadDeposits();
          if (dead) return;
          rows = result;
          status.textContent = '';
          await cache();
        } catch {
          rows ??= await cacheGet(key).catch(() => null);
          status.textContent = rows ? 'Сохранённая копия. Изменения доступны после обновления.' : 'Не удалось загрузить вклады.';
          status.insertAdjacentHTML('beforeend','<button class="btn-secondary">Обновить</button>');
          status.querySelector('button').onclick = refresh;
        } finally {
          loading = false;
          if (!dead && rows && !editing) {
            show();
            if (status.querySelector('button')) box.querySelectorAll('button').forEach(b => b.disabled = true);
          }
        }
      }
      async function save(id, fields, create = false) {
        if (busy || loading) return;
        const message = box.querySelector('.form-error') || status;
        if (!navigator.onLine) { message.textContent = 'Для сохранения нужен интернет.'; return; }
        busy = true;
        box.querySelectorAll('button,input,select').forEach(b => b.disabled = true);
        try {
          const updated = await saveDeposit(id, fields, create);
          rows = [...rows.filter(d => d.id !== id), updated];
          if (dead) return;
          status.textContent = '';
          await cache();
          show();
          window.scrollTo(0,0);
        } catch {
          message.textContent = 'Не удалось подтвердить сохранение. Проверь подключение и обнови список перед повторным добавлением.';
        } finally {
          busy = false;
          box.querySelectorAll('button,input,select').forEach(b => b.disabled = false);
        }
      }
      box.onclick = e => {
        const b = e.target.closest('button');
        if (!b || busy || loading) return;
        if (b.hasAttribute('data-cancel')) { show(); refresh(); return; }
        const d = rows.find(x => x.id === (b.dataset.edit || b.dataset.toggle));
        if (b.dataset.toggle) { save(d.id, { archived: !d.archived }); return; }
        if (!d && !b.hasAttribute('data-new')) return;
        rememberList();
        editing = true;
        const id = d?.id ?? crypto.randomUUID();
        box.innerHTML = form(d ?? { opened_on: todayIso() });
        window.scrollTo(0,0);
        const f = box.querySelector('form');
        const estimate = box.querySelector('#estimate');
        const error = box.querySelector('.form-error');
        f.oninput = () => {
          error.textContent = '';
          try { estimate.innerHTML = details(calculate(read(f))); }
          catch { estimate.textContent = ''; }
        };
        f.oninput();
        f.onsubmit = event => {
          event.preventDefault();
          try { save(id, read(f), !d); }
          catch (err) { error.textContent = err.message; }
        };
      };
      refresh();
      window.addEventListener('online', refresh);
      return { update: payments.update, destroy() { payments.destroy(); dead = true; window.removeEventListener('online', refresh); } };
    }
  };
}
