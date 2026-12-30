// Экраны «Счета» (7.4) и «Новый счёт» (7.7).
// Остатки, группы, доли и итоги приходят готовыми из views v_balances и v_balance_groups —
// здесь только показ и отправка формы.

import { money, pct, esc, curSym, curName, curColors, KIND_LABELS, parseAmount } from './fmt.js';
import { createAccount, loadAccountHistory, cachedAccountHistory, adjustBalance, archiveAccount, deleteOp } from './data.js';
import { opRowHtml, bindOpRows, openOperation } from './oprow.js';
import { dropPending, pendingOps } from './queue.js';
import { isNetworkError } from './supabase.js';
import { todayIso } from './rates.js';

const TOTAL_CURRENCIES = ['RUB', 'THB', 'USD', 'CNY'];
const BAR_COLORS = ['#1F4E79', '#5B9BD5', '#A0A7B1', '#E8873A', '#F6C28B', '#0B7A60', '#8E6CD6', '#5B6370'];

// Валюта итога «Всего на счетах» запоминается на телефоне (удобство, не данные)
function getTotalCur() {
  try { return localStorage.getItem('totalCur') || 'RUB'; } catch { return 'RUB'; }
}
function setTotalCur(c) {
  try { localStorage.setItem('totalCur', c); } catch { /* приватный режим — не страшно */ }
}

const col = (row, cur) => row[`balance_${cur.toLowerCase()}`];
const totalCol = (row, cur) => row[`total_${cur.toLowerCase()}`];

export function accountIcon(currency) {
  const { bg, fg } = curColors(currency);
  const s = curSym(currency) ?? currency.slice(0, 1);
  return `<span class="acc-icon" style="background:${bg};color:${fg}">${esc(s)}</span>`;
}

export function subtitle(a) {
  return a.kind === 'card' ? 'Карта' : `${KIND_LABELS[a.kind]} · ${curName(a.currency)}`;
}

// ---------- 7.4. Счета ----------

export function screenAccounts(state) {
  const b = state.balances;
  const cur = getTotalCur();
  const header = accountsHeader(false);

  if (!b) {
    return { html: `${header}<section class="card"><p class="muted">${navigator.onLine ? 'Загружаю остатки…' : 'Нет сохранённых остатков — откройте приложение с интернетом.'}</p></section>` };
  }

  const buttons = `
    <div class="btn-row">
      <a class="btn-primary btn-icon" href="#transfer">⇄ Перевод</a>
      <a class="btn-light btn-icon" href="#account-new">＋ Новый счёт</a>
    </div>`;

  if (!b.accounts.length) {
    return {
      html: `${header}
        <section class="card">
          <h2>Счетов пока нет</h2>
          <p class="muted">Заведите счета с текущими остатками из банков — с этого начинается учёт.</p>
        </section>
        ${buttons}`,
    };
  }

  const total = totalCol(b.groups[0] ?? {}, cur);
  const ranked = [...b.groups].sort((x, y) => (y.share_pct ?? 0) - (x.share_pct ?? 0));
  const color = new Map(ranked.map((g, i) => [g.group_key, BAR_COLORS[i % BAR_COLORS.length]]));

  const bar = ranked
    .filter((g) => (g.share_pct ?? 0) > 0)
    .map((g) => `<span style="flex:${g.share_pct};background:${color.get(g.group_key)}"></span>`).join('');

  const legend = ranked.map((g) => `
    <div class="legend-item"><i style="background:${color.get(g.group_key)}"></i>
      <span>${esc(g.group_name)}</span><b>${pct(g.share_pct)}</b></div>`).join('');

  const switcher = TOTAL_CURRENCIES.map((c) => `
    <button class="seg-btn${c === cur ? ' active' : ''}" data-total-cur="${c}">${curSym(c)}</button>`).join('');

  // Избранное — только повторный показ тех же счетов, без пересчёта итогов.
  const key = 'favoriteAccounts:' + state.userId;
  let favorites = new Set();
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(saved)) favorites = new Set(saved);
  } catch { /* Настройки устройства недоступны. */ }
  const accountRow = (a) => `
      <a class="acc-row" href="#account/${a.account_id}">
        ${accountIcon(a.currency)}
        <div class="acc-main"><div class="acc-name">${esc(a.name)}</div><div class="acc-sub">${esc(subtitle(a))}</div></div>
        <div class="acc-sum">
          <div class="acc-balance">${money(a.balance, a.currency)}</div>
          ${a.currency !== cur ? `<div class="acc-eq">≈ ${money(col(a, cur), cur, { whole: true })}</div>` : ''}
        </div>
      </a>`;
  const favoriteRows = () => b.accounts.filter(a => favorites.has(a.account_id)).map(accountRow).join('') ||
    '<button class="fav-action fav-empty" data-add-fav>Выбрать счета</button>';
  const groups = b.groups.map((g) => {
    const rows = b.accounts.filter(a => a.group_key === g.group_key).map(accountRow).join('');
    const groupTotal = g.currency ? money(g.balance, g.currency) : money(col(g, cur), cur, { whole: true });
    return `
      <details class="account-group">
        <summary><span>${esc(g.group_name)}</span><span>${groupTotal}</span></summary>
        ${rows}
      </details>`;
  }).join('');

  return {
    html: `${header}
      <section class="card">
        <div class="total-top"><span class="muted-label">Всего на счетах</span><div class="seg seg-small">${switcher}</div></div>
        <div class="total-amount">${money(total, cur, { whole: true })}</div>
        <div class="dist-bar">${bar}</div>
        <div class="legend">${legend}</div>
      </section>
      ${buttons}
      <div class="group-head"><span>Избранное</span>
        <button class="fav-action" id="edit-favorites" aria-controls="favorite-list" aria-pressed="false">Изменить</button>
      </div>
      <section class="card card-list" id="favorite-list">${favoriteRows()}</section>
      <section class="card card-list">${groups}</section>`,
    bind(root, ctx) {
      const edit = root.querySelector('#edit-favorites');
      const list = root.querySelector('#favorite-list');
      list.addEventListener('click', e => {
        if (e.target.closest('[data-add-fav]')) edit.click();
      });
      edit.addEventListener('click', () => {
        const editing = edit.getAttribute('aria-pressed') === 'true';
        if (editing) {
          const ids = [...list.querySelectorAll('input:checked')].map(input => input.value);
          try {
            localStorage.setItem(key, JSON.stringify(ids));
          } catch {
            alert('Не удалось сохранить избранное на устройстве.');
            return;
          }
          favorites = new Set(ids);
          list.innerHTML = favoriteRows();
        } else {
          list.innerHTML = b.accounts.map(a => `
            <label class="acc-row">${accountIcon(a.currency)}
              <span class="acc-main"><span class="acc-name">${esc(a.name)}</span></span>
              <input type="checkbox" value="${esc(a.account_id)}" ${favorites.has(a.account_id) ? 'checked' : ''}>
            </label>`).join('');
        }
        edit.textContent = editing ? 'Изменить' : 'Готово';
        edit.setAttribute('aria-pressed', String(!editing));
      });
      root.querySelectorAll('[data-total-cur]').forEach((btn) => btn.addEventListener('click', () => {
        setTotalCur(btn.dataset.totalCur);
        ctx.render();
      }));
    },
  };
}

// ---------- 7.7. Новый счёт ----------

const FORM_CURRENCIES = ['RUB', 'THB', 'USD', 'CNY', 'EUR', 'KZT', 'USDT'];

// Подсказка «Появится в группе …». Дублирует правило group_name из v_balances (sql/002_accounts.sql):
// при изменении правила менять оба места.
function groupHint(kind, currency) {
  if (kind === 'cash') return 'Наличные';
  if (kind === 'savings') return 'Накопления';
  return curName(currency);
}

export function screenNewAccount() {
  const curChips = FORM_CURRENCIES.map((c) => `
    <button type="button" class="cur-chip${c === 'THB' ? ' active' : ''}" data-cur="${c}">
      <b style="color:${curColors(c).fg}">${curSym(c)}</b><span>${c}</span></button>`).join('')
    + `<button type="button" class="cur-chip" data-cur="OTHER"><b>＋</b><span>другая</span></button>`;

  const kinds = Object.entries(KIND_LABELS).map(([k, label]) => `
    <button type="button" class="seg-btn${k === 'card' ? ' active' : ''}" data-kind="${k}">${label}</button>`).join('');

  return {
    keep: true,       // форма не перерисовывается фоновыми обновлениями — введённое не пропадёт
    hideNav: true,
    navActive: 'accounts',
    html: `
      <div class="topbar"><a href="#accounts" class="topbar-link">Отмена</a><span class="topbar-title">Новый счёт</span><span></span></div>
      <form id="acc-form" novalidate>
        <label class="card field">
          <span class="muted-label">Название</span>
          <input name="name" class="field-input" autocomplete="off" placeholder="Например, Bangkok Bank" maxlength="60">
        </label>

        <div class="section-label">Валюта</div>
        <div class="cur-grid">${curChips}</div>
        <label class="card field" id="other-cur" hidden>
          <span class="muted-label">Код валюты (3–5 латинских букв)</span>
          <input name="otherCur" class="field-input" autocomplete="off" autocapitalize="characters" maxlength="5" placeholder="USDC">
        </label>

        <div class="section-label">Вид</div>
        <div class="seg seg-wide">${kinds}</div>

        <label class="card field">
          <span class="muted-label">Сейчас на счёте</span>
          <span class="amount-line"><span id="amount-sym">฿</span><input name="opening" class="amount-input" inputmode="decimal" autocomplete="off" placeholder="0"></span>
        </label>

        <div class="section-label muted" id="group-hint"></div>
        <section class="card card-list"><div class="acc-row" id="preview"></div></section>

        <p class="form-error" id="acc-error"></p>
        <div class="bottom-action"><button type="submit" class="btn-primary">Добавить счёт</button></div>
      </form>`,

    bind(root, ctx) {
      const form = root.querySelector('#acc-form');
      const otherBox = root.querySelector('#other-cur');
      const errorEl = root.querySelector('#acc-error');
      let currency = 'THB';
      let kind = 'card';

      const chosenCurrency = () => (currency === 'OTHER' ? form.otherCur.value.trim().toUpperCase() : currency);

      function update() {
        const c = chosenCurrency();
        const opening = parseAmount(form.opening.value);
        root.querySelector('#amount-sym').textContent = curSym(c) ?? c;
        root.querySelector('#group-hint').textContent = `Появится в группе «${groupHint(kind, c || '…')}»`;
        root.querySelector('#preview').innerHTML = `
          ${accountIcon(c || '?')}
          <div class="acc-main"><div class="acc-name">${esc(form.name.value.trim() || 'Название')}</div>
            <div class="acc-sub">${esc(subtitle({ kind, currency: c }))}</div></div>
          <div class="acc-sum"><div class="acc-balance">${Number.isNaN(opening) ? '—' : money(opening, c || '')}</div></div>`;
      }

      root.querySelectorAll('[data-cur]').forEach((btn) => btn.addEventListener('click', () => {
        root.querySelectorAll('[data-cur]').forEach((b) => b.classList.toggle('active', b === btn));
        currency = btn.dataset.cur;
        otherBox.hidden = currency !== 'OTHER';
        if (currency === 'OTHER') form.otherCur.focus();
        update();
      }));

      root.querySelectorAll('[data-kind]').forEach((btn) => btn.addEventListener('click', () => {
        root.querySelectorAll('[data-kind]').forEach((b) => b.classList.toggle('active', b === btn));
        kind = btn.dataset.kind;
        update();
      }));

      form.addEventListener('input', update);

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        errorEl.textContent = '';
        const name = form.name.value.trim();
        const c = chosenCurrency();
        const opening = parseAmount(form.opening.value);

        if (!name) { errorEl.textContent = 'Введите название счёта.'; form.name.focus(); return; }
        if (!/^[A-Z]{3,5}$/.test(c)) { errorEl.textContent = 'Код валюты — 3–5 латинских букв, например USDC.'; return; }
        if (Number.isNaN(opening)) { errorEl.textContent = 'Остаток — число, копейки через запятую: 12 000,50.'; return; }
        if (!navigator.onLine) { errorEl.textContent = 'Нет сети. Счета создаются только при наличии интернета.'; return; }

        const button = form.querySelector('[type=submit]');
        button.disabled = true;
        button.textContent = 'Сохраняю…';
        try {
          await createAccount({ name, currency: c, kind, opening, date: todayIso() });
          location.hash = '#accounts';
          ctx.refresh();
        } catch (err) {
          errorEl.textContent = `Не удалось сохранить: ${err.message}`;
          button.disabled = false;
          button.textContent = 'Добавить счёт';
        }
      });

      update();
    },
  };
}

// ---------- Счёт: остаток, «Поправить остаток», перевод, история, архив (7.4) ----------

const dayLabel = (iso) => {
  const x = new Intl.DateTimeFormat('ru-RU', { weekday: 'short', day: 'numeric', month: 'long' }).format(new Date(`${iso}T00:00:00`));
  return x.charAt(0).toUpperCase() + x.slice(1);
};

export function screenAccount(state, id) {
  return {
    keep: true,              // поле «сколько в банке» не сбрасывается фоновыми обновлениями
    navActive: 'accounts',
    html: `
      <div class="topbar topbar-left"><a href="#accounts" class="topbar-link">‹ Счета</a><span class="topbar-title" id="acc-title"></span></div>
      <section class="card" id="acc-head"></section>
      <div class="btn-row">
        <button type="button" class="btn-light" id="adj-open">Поправить остаток</button>
        <a class="btn-light" href="#transfer-from/${id}">⇄ Перевод</a>
      </div>
      <section class="card" id="adj-panel" hidden>
        <label class="field"><span class="muted-label">Сколько сейчас на счёте в банке</span>
          <span class="amount-line"><span id="adj-sym"></span><input name="actual" class="amount-input" inputmode="decimal" autocomplete="off" placeholder="0"></span></label>
        <label class="check" id="adj-interest-box" hidden><input type="checkbox" name="interest" checked> Разницу в плюс записать доходом «Проценты»</label>
        <p class="muted">Разницу с остатком в приложении база посчитает сама и запишет видимой операцией.</p>
        <p class="form-error" id="adj-error"></p>
        <button type="button" class="btn-primary" id="adj-save">Сохранить</button>
      </section>
      <p class="note" id="adj-result" hidden></p>
      <div id="acc-history"><p class="muted">Загружаю историю…</p></div>
      <div id="acc-archive"></div>`,

    bind(root, ctx) {
      let history = null;
      let pending = [];
      const account = () => ctx.state.refs?.accounts.find((a) => a.id === id);
      const balanceRow = () => ctx.state.balances?.accounts.find((a) => a.account_id === id);

      function drawHead() {
        const a = account();
        const b = balanceRow();
        if (!a) { root.querySelector('#acc-head').innerHTML = '<p class="muted">Счёт не найден.</p>'; return; }
        root.querySelector('#acc-title').textContent = a.name;
        root.querySelector('#adj-sym').textContent = curSym(a.currency) ?? a.currency;
        root.querySelector('#adj-interest-box').hidden = a.kind !== 'savings';
        root.querySelector('#acc-head').innerHTML = `
          <div class="acc-head">${accountIcon(a.currency)}
            <div><div class="muted-label">${esc(subtitle(a))}${a.archived_at ? ' · в архиве' : ''}</div>
              <div class="total-amount">${b ? money(b.balance, a.currency) : '—'}</div>
              ${b && a.currency !== 'RUB' ? `<div class="muted-label">≈ ${money(b.balance_rub, 'RUB', { whole: true })}</div>` : ''}</div></div>`;

        const zero = b && Number(b.balance) === 0;
        root.querySelector('#acc-archive').innerHTML = a.archived_at ? '' : `
          <button type="button" class="btn-secondary" id="acc-archive-btn"${zero ? '' : ' disabled'}>Архивировать счёт</button>
          ${zero ? '' : '<p class="muted center">Архивировать можно счёт с нулевым остатком</p>'}`;
        root.querySelector('#acc-archive-btn')?.addEventListener('click', archive);
      }

      function drawHistory() {
        const el = root.querySelector('#acc-history');
        const mine = pending.filter((p) => p.account_id === id || p.to_account_id === id);
        const rows = [...mine.map((p) => [p, true]), ...(history ?? []).map((o) => [o, false])];
        if (!history && !mine.length) {
          el.innerHTML = `<p class="muted">${navigator.onLine ? 'Загружаю историю…' : 'Нет сохранённой истории — откройте счёт с интернетом.'}</p>`;
          return;
        }
        if (!rows.length) { el.innerHTML = '<section class="card"><p class="muted">Операций по счёту пока нет.</p></section>'; return; }
        const days = new Map();
        for (const r of rows) {
          if (!days.has(r[0].op_date)) days.set(r[0].op_date, []);
          days.get(r[0].op_date).push(r);
        }
        el.innerHTML = [...days.keys()].sort().reverse().map((d) => `
          <div class="group-head"><span>${esc(dayLabel(d))}</span></div>
          <section class="card card-list">${days.get(d).map(([op, isP]) => opRowHtml(op, { pending: isP, perspective: id, refs: ctx.state.refs })).join('')}</section>`).join('');
        bindOpRows(el, {
          onOpen: (wrap) => openOperation(wrap, pending),
          onDelete: async (opId, isPending) => {
            if (!isPending && !navigator.onLine) { alert('Нет сети. Удалять операции можно только онлайн.'); return; }
            if (!confirm(isPending ? 'Удалить неотправленную операцию?' : 'Удалить операцию? Отменить это нельзя.')) return;
            try {
              if (isPending) await dropPending(opId); else await deleteOp(opId);
            } catch (e) { alert(e.message); return; }
            ctx.dataChanged();
          },
        });
      }

      async function load() {
        pending = await pendingOps();
        if (navigator.onLine) {
          try { history = await loadAccountHistory(id); } catch (e) { if (!isNetworkError(e)) history = history ?? []; }
        }
        if (!history) history = (await cachedAccountHistory(id)) ?? null;
        drawHead();
        drawHistory();
      }

      async function adjust() {
        const errorEl = root.querySelector('#adj-error');
        errorEl.textContent = '';
        const actual = parseAmount(root.querySelector('[name=actual]').value);
        if (root.querySelector('[name=actual]').value.trim() === '' || Number.isNaN(actual)) {
          errorEl.textContent = 'Введите остаток из банка, копейки через запятую.'; return;
        }
        if (!navigator.onLine) { errorEl.textContent = 'Нет сети. Поправить остаток можно только онлайн.'; return; }
        const a = account();
        const asInterest = a.kind === 'savings' && root.querySelector('[name=interest]').checked;
        const btn = root.querySelector('#adj-save');
        btn.disabled = true;
        try {
          const diff = await adjustBalance(id, actual, todayIso(), asInterest);
          const res = root.querySelector('#adj-result');
          res.hidden = false;
          res.textContent = diff === 0
            ? 'Остаток уже совпадал с банком — ничего не записано.'
            : `Записано: ${money(diff, a.currency, { sign: true })} — ${asInterest && diff > 0 ? 'доход «Проценты»' : 'корректировка остатка'}.`;
          root.querySelector('#adj-panel').hidden = true;
          root.querySelector('[name=actual]').value = '';
          ctx.dataChanged();
        } catch (e) {
          errorEl.textContent = e.message;
        }
        btn.disabled = false;
      }

      async function archive() {
        if (!navigator.onLine) { alert('Нет сети. Архивировать можно только онлайн.'); return; }
        if (!confirm('Убрать счёт в архив? Он пропадёт из списка счетов и из выбора при вводе, операции останутся в ленте и отчётах.')) return;
        try { await archiveAccount(id); } catch (e) { alert(e.message); return; }
        location.hash = '#accounts';
        ctx.dataChanged();
      }

      root.querySelector('#adj-open').addEventListener('click', () => {
        const panel = root.querySelector('#adj-panel');
        panel.hidden = !panel.hidden;
        root.querySelector('#adj-result').hidden = true;
        if (!panel.hidden) root.querySelector('[name=actual]').focus();
      });
      root.querySelector('#adj-save').addEventListener('click', adjust);

      const onData = () => load();
      window.addEventListener('budget:data', onData);
      drawHead();
      load();

      return {
        update() { drawHead(); },
        destroy() { window.removeEventListener('budget:data', onData); },
      };
    },
  };
}

export function accountsHeader(deposits) {
  return `<header class="screen-head"><h1>Счета</h1></header>
    <div class="seg accounts-tabs">
      <a class="seg-btn ${deposits ? '' : 'active'}" href="#accounts">Мои счета</a>
      <a class="seg-btn ${deposits ? 'active' : ''}" href="#deposits">Платежи и вклады</a>
    </div>`;
}
