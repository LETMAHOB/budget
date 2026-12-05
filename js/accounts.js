// Экраны «Счета» (7.4) и «Новый счёт» (7.7).
// Остатки, группы, доли и итоги приходят готовыми из views v_balances и v_balance_groups —
// здесь только показ и отправка формы.

import { money, pct, esc, curSym, curName, curColors, KIND_LABELS, parseAmount } from './fmt.js';
import { createAccount } from './data.js';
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

function accountIcon(currency) {
  const { bg, fg } = curColors(currency);
  const s = curSym(currency) ?? currency.slice(0, 1);
  return `<span class="acc-icon" style="background:${bg};color:${fg}">${esc(s)}</span>`;
}

function subtitle(a) {
  return a.kind === 'card' ? 'Карта' : `${KIND_LABELS[a.kind]} · ${curName(a.currency)}`;
}

// ---------- 7.4. Счета ----------

export function screenAccounts(state) {
  const b = state.balances;
  const cur = getTotalCur();
  const header = `<header class="screen-head"><h1>Счета</h1></header>`;

  if (!b) {
    return { html: `${header}<section class="card"><p class="muted">${navigator.onLine ? 'Загружаю остатки…' : 'Нет сохранённых остатков — откройте приложение с интернетом.'}</p></section>` };
  }

  const buttons = `
    <div class="btn-row">
      <button class="btn-primary btn-icon" disabled title="Появится на следующем этапе">⇄ Перевод</button>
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

  const groups = b.groups.map((g) => {
    const rows = b.accounts.filter((a) => a.group_key === g.group_key).map((a) => `
      <div class="acc-row">
        ${accountIcon(a.currency)}
        <div class="acc-main"><div class="acc-name">${esc(a.name)}</div><div class="acc-sub">${esc(subtitle(a))}</div></div>
        <div class="acc-sum">
          <div class="acc-balance">${money(a.balance, a.currency)}</div>
          ${a.currency !== cur ? `<div class="acc-eq">≈ ${money(col(a, cur), cur, { whole: true })}</div>` : ''}
        </div>
      </div>`).join('');
    const groupTotal = g.currency ? money(g.balance, g.currency) : money(col(g, cur), cur, { whole: true });
    return `
      <div class="group-head"><span>${esc(g.group_name)}</span><span>${groupTotal}</span></div>
      <section class="card card-list">${rows}</section>`;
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
      ${groups}`,
    bind(root, ctx) {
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
