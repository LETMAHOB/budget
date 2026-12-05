// Главная «Сегодня» (7.1).
// Валюта показа: по умолчанию — валюта бюджета текущего месяца; переключатель ₽ / ฿ / $ / ¥ пересчитывает всё.
// Все цифры — из функции home() в базе: итоги месяца, категории с лимитом, операции за сегодня.

import { money, esc, monthName, dayMonth, curSym, DISPLAY_CURRENCIES } from './fmt.js';
import { svgIcon } from './icons.js';
import { loadHome, cachedHome, deleteOp } from './data.js';
import { opRowHtml, bindOpRows, openOperation } from './oprow.js';
import { pendingOps, dropPending } from './queue.js';
import { isNetworkError } from './supabase.js';
import { todayIso } from './rates.js';
import { APP_VERSION } from './config.js';
import { prefs } from './prefs.js';

const HOME_LIMITS = 5;   // вариант C: на главной 5 самых заполненных лимитов, остальные — в «Все лимиты»

const fmtDateLong = (d) => {
  const s = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' }).format(d);
  return s.charAt(0).toUpperCase() + s.slice(1);
};

// Цвет полоски: до 80% — обычный, 80–100% — предупреждение, больше 100% — превышение (раздел 7 ТЗ)
export const barClass = (pct) => (pct > 100 ? 'over' : pct >= 80 ? 'warn' : 'ok');

// Переключатель валюты показа: ₽ ฿ $ ¥ + валюта бюджета/лимита, если она не из этих четырёх (например €)
export function currencySwitch(current, extra = [], dark = false) {
  const list = [...new Set([...DISPLAY_CURRENCIES, ...extra.filter(Boolean), current])];
  return `<div class="seg seg-small${dark ? ' seg-dark' : ''}" data-cur-switch>${list.map((c) => `
    <button type="button" class="seg-btn${c === current ? ' active' : ''}" data-cur="${esc(c)}">${esc(curSym(c) ?? c)}</button>`).join('')}</div>`;
}

// Строка категории с лимитом: «฿X из ฿Y», полоска, «осталось / сверх · %».
// Если лимит задан в другой валюте — подпись «задан ₽…»: процент считается в ней.
export function limitRowHtml(c, cur, { tag = 'a', attrs = 'href="#limits"' } = {}) {
  const native = c.limit_currency && c.limit_currency !== cur
    ? ` · задан ${money(c.limit_native, c.limit_currency, { whole: true })}` : '';
  return `
    <${tag} class="limit-row" ${attrs}>
      <div class="limit-top"><span>${esc(c.name)}</span>
        <span><b class="${c.limit_pct > 100 ? 'bad' : ''}">${money(c.spent, cur, { whole: true })}</b> из ${money(c.limit_amount, cur, { whole: true })}</span></div>
      <div class="bar ${barClass(c.limit_pct)}"><i style="width:${Math.min(100, c.limit_pct ?? 0)}%"></i></div>
      <div class="limit-note ${barClass(c.limit_pct)}">${c.limit_left >= 0
        ? `Осталось ${money(c.limit_left, cur, { whole: true })}` : `Сверх лимита на ${money(-c.limit_left, cur, { whole: true })}`} · ${Number(c.limit_pct ?? 0).toFixed(0)}%${native}</div>
    </${tag}>`;
}

export function screenHome(state) {
  return {
    keep: true,
    html: `
      <header class="screen-head home-head">
        <div><p class="screen-date">${esc(fmtDateLong(new Date()))}</p><h1>Сегодня</h1></div>
        <a href="#limits" class="round-btn" aria-label="Все лимиты">${svgIcon('adjustment', 22)}</a>
      </header>
      <div id="home-body"><p class="muted">Загружаю…</p></div>
      <div class="home-foot" id="home-foot"></div>`,

    bind(root, ctx) {
      let data = null;
      let fromCache = false;
      let pending = [];
      let error = null;

      function draw() {
        const body = root.querySelector('#home-body');
        root.querySelector('#home-foot').innerHTML = `
          Версия ${esc(APP_VERSION)} · ${esc(ctx.state.email ?? '')}
          ${ctx.state.pendingCount ? ` · <span class="warn">не отправлено: ${ctx.state.pendingCount}</span>` : ''}
          · <button type="button" class="link-btn" id="logout">Выйти</button>`;
        root.querySelector('#logout').addEventListener('click', ctx.logout);

        if (!data) {
          body.innerHTML = `<section class="card"><p class="${error ? 'bad' : 'muted'}">${esc(error
            ?? (navigator.onLine ? 'Загружаю…' : 'Нет сохранённых данных — откройте приложение с интернетом.'))}</p></section>`;
          return;
        }

        const cur = data.currency;
        const o = data.overview;
        const month = monthName(o.month).toLowerCase();
        const pct = Number(o.budget_pct ?? 0);
        const dayPos = Math.min(100, (o.days_passed / o.days_in_month) * 100);
        const change = o.change_pct == null ? '' : `
          <span class="pill ${o.change_pct > 0 ? 'up' : 'down'}">${o.change_pct > 0 ? '+' : '−'}${Math.abs(o.change_pct).toString().replace('.', ',')}% к ${esc(dayMonth(prevSameDay(o)))}</span>`;
        const top = `
          <div class="hero-top"><div class="hero-label">Расходы за ${esc(month)}</div>
            ${currencySwitch(cur, [o.budget_currency], true)}</div>`;
        const nativeBudget = o.budget != null && o.budget_currency && o.budget_currency !== cur
          ? `<div class="hero-native">Бюджет задан в ${esc(curSym(o.budget_currency) ?? o.budget_currency)}: ${money(o.budget_native, o.budget_currency, { whole: true })}</div>` : '';

        const budgetCard = o.budget == null ? `
          <section class="hero">
            ${top}
            <div class="hero-amount">${money(o.expense, cur, { whole: true })}</div>
            ${change}
            <a href="#limits" class="hero-btn">Задать бюджет</a>
          </section>` : `
          <section class="hero">
            ${top}
            <div class="hero-amount">${money(o.expense, cur, { whole: true })} <span>из ${money(o.budget, cur, { whole: true })}</span></div>
            <div class="hero-bar ${barClass(pct)}"><i style="width:${Math.min(100, pct)}%"></i><b style="left:${dayPos}%"></b></div>
            <div class="hero-row">
              <span>${o.days_passed} из ${o.days_in_month} дней</span>
              <span>${o.budget_left >= 0 ? `Осталось ${money(o.budget_left, cur, { whole: true })}` : `Сверх на ${money(-o.budget_left, cur, { whole: true })}`}</span>
            </div>
            ${nativeBudget}
            ${change}
          </section>`;

        const limitsList = data.limits ?? [];
        const limits = limitsList.length ? `
          <div class="group-head"><span>Лимиты</span><a href="#limits" class="head-link">Все лимиты (${limitsList.length})</a></div>
          <section class="card card-list">${limitsList.slice(0, HOME_LIMITS).map((c) => limitRowHtml(c, cur)).join('')}</section>` : '';

        // Операции сегодня: неотправленные + из базы; переводы свёрнуты в одну строку
        const today = todayIso();
        const mine = pending.filter((p) => p.op_date === today);
        const all = [...mine.map((p) => [p, true]), ...data.today.map((op) => [op, false])];
        const transfers = all.filter(([op]) => op.kind === 'transfer');
        const rest = all.filter(([op]) => op.kind !== 'transfer');
        const transfersRow = transfers.length ? `
          <a class="op-row op-row-link" href="#feed">
            <span class="op-icon" style="background:#ECEEF1;color:#5B6370">${svgIcon('transfer', 22)}</span>
            <div class="op-main"><div class="op-title">${transfers.length} ${plural(transfers.length, 'перевод', 'перевода', 'переводов')} между счетами</div></div>
          </a>` : '';
        const todayHtml = all.length
          ? `<section class="card card-list" id="home-today">${rest.map(([op, isP]) => opRowHtml(op, { pending: isP, refs: ctx.state.refs, eq: cur })).join('')}${transfersRow}</section>`
          : '<section class="card"><p class="muted">Сегодня операций ещё нет.</p></section>';

        body.innerHTML = `
          ${budgetCard}
          ${fromCache ? '<p class="muted center">Сохранённые данные — без сети</p>' : ''}
          ${limits}
          <div class="group-head"><span>Операции сегодня</span></div>
          ${todayHtml}`;

        body.querySelectorAll('[data-cur-switch] [data-cur]').forEach((b) => b.addEventListener('click', () => {
          if (b.dataset.cur === cur) return;
          if (!navigator.onLine) { alert('Нет сети. Пересчёт в другую валюту — только онлайн.'); return; }
          prefs.homeCurrency = b.dataset.cur;
          load();
        }));

        const list = body.querySelector('#home-today');
        if (list) {
          bindOpRows(list, {
            onOpen: (wrap) => openOperation(wrap, pending),
            onDelete: async (id, isPending) => {
              if (!isPending && !navigator.onLine) { alert('Нет сети. Удалять операции можно только онлайн.'); return; }
              if (!confirm(isPending ? 'Удалить неотправленную операцию?' : 'Удалить операцию? Отменить это нельзя.')) return;
              try { if (isPending) await dropPending(id); else await deleteOp(id); } catch (e) { alert(e.message); return; }
              ctx.dataChanged();
            },
          });
        }
      }

      async function load() {
        pending = await pendingOps();
        error = null;
        let result = null;
        if (navigator.onLine) {
          try { result = await loadHome(todayIso(), prefs.homeCurrency); fromCache = false; } catch (e) { if (!isNetworkError(e)) error = e.message; }
        }
        if (!result) {
          const cached = await cachedHome();
          // кэш от версии 5.0 — без валюты и лимитов; такой не показываем
          if (cached?.currency) { result = cached; fromCache = true; }
        }
        data = result;
        if (data?.currency) prefs.homeResolved = data.currency;
        draw();
      }

      const onData = () => load();
      window.addEventListener('budget:data', onData);
      load();
      return {
        update: async () => { pending = await pendingOps(); draw(); },
        destroy: () => window.removeEventListener('budget:data', onData),
      };
    },
  };
}

// «к 23 ноября»: то же число прошлого месяца (если в прошлом месяце его нет — последний день)
function prevSameDay(o) {
  const m = new Date(`${o.month}T00:00:00`);
  const prev = new Date(m.getFullYear(), m.getMonth() - 1, 1);
  const last = new Date(m.getFullYear(), m.getMonth(), 0).getDate();
  const day = Math.min(o.days_passed || last, last);
  return `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function plural(n, one, few, many) {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}
