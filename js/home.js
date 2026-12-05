// Главная «Сегодня» (7.1), в батах — в них задан бюджет.
// Все цифры — из функции home() в базе: итоги месяца, «Требуют внимания», операции за сегодня.

import { money, esc, monthName, dayMonth } from './fmt.js';
import { svgIcon } from './icons.js';
import { loadHome, cachedHome, deleteOp } from './data.js';
import { opRowHtml, bindOpRows, openOperation } from './oprow.js';
import { pendingOps, dropPending } from './queue.js';
import { isNetworkError } from './supabase.js';
import { todayIso } from './rates.js';
import { APP_VERSION } from './config.js';

const fmtDateLong = (d) => {
  const s = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' }).format(d);
  return s.charAt(0).toUpperCase() + s.slice(1);
};

// Цвет полоски: до 80% — обычный, 80–100% — предупреждение, больше 100% — превышение (раздел 7 ТЗ)
export const barClass = (pct) => (pct > 100 ? 'over' : pct >= 80 ? 'warn' : 'ok');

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

        const o = data.overview;
        const month = monthName(o.month).toLowerCase();
        const pct = Number(o.budget_pct ?? 0);
        const dayPos = Math.min(100, (o.days_passed / o.days_in_month) * 100);
        const change = o.change_pct == null ? '' : `
          <span class="pill ${o.change_pct > 0 ? 'up' : 'down'}">${o.change_pct > 0 ? '+' : '−'}${Math.abs(o.change_pct).toString().replace('.', ',')}% к ${esc(dayMonth(prevSameDay(o)))}</span>`;

        const budgetCard = o.budget == null ? `
          <section class="hero">
            <div class="hero-label">Расходы за ${esc(month)}</div>
            <div class="hero-amount">${money(o.expense, 'THB', { whole: true })}</div>
            ${change}
            <a href="#limits" class="hero-btn">Задать бюджет</a>
          </section>` : `
          <section class="hero">
            <div class="hero-label">Расходы за ${esc(month)}</div>
            <div class="hero-amount">${money(o.expense, 'THB', { whole: true })} <span>из ${money(o.budget, 'THB', { whole: true })}</span></div>
            <div class="hero-bar ${barClass(pct)}"><i style="width:${Math.min(100, pct)}%"></i><b style="left:${dayPos}%"></b></div>
            <div class="hero-row">
              <span>${o.days_passed} из ${o.days_in_month} дней</span>
              <span>${o.budget_left >= 0 ? `Осталось ${money(o.budget_left, 'THB', { whole: true })}` : `Сверх на ${money(-o.budget_left, 'THB', { whole: true })}`}</span>
            </div>
            ${change}
          </section>`;

        const attention = data.attention.length ? `
          <div class="group-head"><span>Требуют внимания</span></div>
          <section class="card card-list">${data.attention.map((c) => `
            <a class="limit-row" href="#limits">
              <div class="limit-top"><span>${esc(c.name)}</span><span>${Number(c.limit_pct).toFixed(0)}%</span></div>
              <div class="bar ${barClass(c.limit_pct)}"><i style="width:${Math.min(100, c.limit_pct)}%"></i></div>
              <div class="limit-note ${barClass(c.limit_pct)}">${c.limit_left >= 0
                ? `Осталось ${money(c.limit_left, 'THB', { whole: true })}` : `Сверх на ${money(-c.limit_left, 'THB', { whole: true })}`}</div>
            </a>`).join('')}</section>` : '';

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
          ? `<section class="card card-list" id="home-today">${rest.map(([op, isP]) => opRowHtml(op, { pending: isP, refs: ctx.state.refs, eq: 'THB' })).join('')}${transfersRow}</section>`
          : '<section class="card"><p class="muted">Сегодня операций ещё нет.</p></section>';

        body.innerHTML = `
          ${budgetCard}
          ${fromCache ? '<p class="muted center">Сохранённые данные — без сети</p>' : ''}
          ${attention}
          <div class="group-head"><span>Операции сегодня</span></div>
          ${todayHtml}`;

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
          try { result = await loadHome(todayIso()); fromCache = false; } catch (e) { if (!isNetworkError(e)) error = e.message; }
        }
        if (!result) {
          const cached = await cachedHome();
          if (cached) { result = cached; fromCache = true; }
        }
        data = result;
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
