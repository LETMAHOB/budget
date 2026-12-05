// Лента операций (7.3).
// Операции, итоги дней и итоги месяца приходят готовыми из функции feed() в базе —
// здесь только показ, фильтры и неотправленные операции из очереди.

import { money, esc, curSym, curName, DISPLAY_CURRENCIES } from './fmt.js';
import { svgIcon } from './icons.js';
import { opRowHtml, bindOpRows, openOperation } from './oprow.js';
import { loadFeed, cachedFeed, deleteOp } from './data.js';
import { pendingOps, dropPending } from './queue.js';
import { isNetworkError } from './supabase.js';
import { todayIso } from './rates.js';

// Фильтры живут, пока открыто приложение: вернулись в ленту — те же фильтры.
// Валюта сумм — по умолчанию рубли при каждом запуске (решение 05.12.2026).
const filters = { month: `${todayIso().slice(0, 7)}-01`, account: '', category: '', search: '', currency: 'RUB' };
const hasFilters = () => !!(filters.account || filters.category || filters.search.trim());

// Переход в ленту с фильтром по категории (понадобится отчётам)
export function openFeedWithCategory(categoryId, month, currency) {
  Object.assign(filters, { category: categoryId, account: '', search: '' }, month ? { month } : {}, currency ? { currency } : {});
  location.hash = '#feed';
}

const monthLabel = (m) => {
  const s = new Intl.DateTimeFormat('ru-RU', { month: 'long', year: 'numeric' }).format(new Date(`${m}T00:00:00`));
  return s.charAt(0).toUpperCase() + s.slice(1).replace(' г.', '');
};

const dayLabel = (iso) => {
  const s = new Intl.DateTimeFormat('ru-RU', { weekday: 'short', day: 'numeric', month: 'long' }).format(new Date(`${iso}T00:00:00`));
  return s.charAt(0).toUpperCase() + s.slice(1);
};

function plural(n, one, few, many) {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

// Совпадает ли операция с фильтрами — для неотправленных и для показа без сети
function matches(op) {
  if (op.op_date.slice(0, 7) !== filters.month.slice(0, 7)) return false;
  if (filters.account && op.account_id !== filters.account && op.to_account_id !== filters.account) return false;
  if (filters.category && op.category_id !== filters.category) return false;
  const q = filters.search.trim().toLowerCase();
  if (q) {
    const text = [op.category_name, op.account_name, op.to_account_name, op.comment].filter(Boolean).join(' ').toLowerCase();
    if (!text.includes(q)) return false;
  }
  return true;
}

export function screenFeed(state) {
  return {
    keep: true,
    html: `
      <header class="screen-head"><h1>Операции</h1></header>
      <label class="search">${svgIcon('search', 20)}
        <input type="search" name="q" placeholder="Категория, счёт, комментарий" autocomplete="off" value="${esc(filters.search)}">
      </label>
      <div class="fchips" id="fchips"></div>
      <div class="feed-summary" id="feed-summary"></div>
      <div id="feed-list"><p class="muted">Загружаю…</p></div>`,

    bind(root, ctx) {
      let data = null;          // { ops, days, summary, loadedAt }
      let fromCache = false;
      let loadError = null;
      let pending = [];
      let seq = 0;

      const refs = () => ctx.state.refs;
      const accName = (id) => refs()?.accounts.find((a) => a.id === id)?.name ?? '—';
      const catById = (id) => refs()?.categories.find((c) => c.id === id);

      // ---------- фильтры ----------
      function drawChips() {
        const months = [...new Set([filters.month, ...(refs()?.months ?? [])])].sort().reverse();
        const accounts = refs()?.accounts ?? [];
        const cats = refs()?.categories ?? [];
        const sel = (name, value, options, label, dark) => `
          <label class="fchip${dark ? ' dark' : ''}${value ? ' set' : ''}"><span>${esc(label)}</span>${svgIcon('chevron', 16)}
            <select name="${name}">${options}</select></label>`;
        const opt = (v, text, cur) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(text)}</option>`;
        root.querySelector('#fchips').innerHTML =
          sel('month', filters.month, months.map((m) => opt(m, monthLabel(m), filters.month)).join(''), monthLabel(filters.month), true)
          + sel('account', filters.account, opt('', 'Все счета', filters.account) + accounts.map((a) => opt(a.id, a.name, filters.account)).join(''),
            filters.account ? accName(filters.account) : 'Все счета')
          + sel('category', filters.category, opt('', 'Все категории', filters.category)
            + `<optgroup label="Расходы">${cats.filter((c) => c.kind === 'expense').map((c) => opt(c.id, c.name, filters.category)).join('')}</optgroup>`
            + `<optgroup label="Доходы">${cats.filter((c) => c.kind === 'income').map((c) => opt(c.id, c.name, filters.category)).join('')}</optgroup>`,
            filters.category ? (catById(filters.category)?.name ?? 'Категория') : 'Все категории')
          + sel('currency', filters.currency, DISPLAY_CURRENCIES.map((c) => opt(c, `${curSym(c)} ${curName(c)}`, filters.currency)).join(''),
            `${curSym(filters.currency)} ${curName(filters.currency)}`);
        root.querySelectorAll('#fchips select').forEach((s) => s.addEventListener('change', () => {
          filters[s.name] = s.value;
          drawChips();
          load();
        }));
      }

      // ---------- отрисовка списка ----------
      function draw() {
        const summaryEl = root.querySelector('#feed-summary');
        const listEl = root.querySelector('#feed-list');
        if (!summaryEl || !listEl) return;

        const mine = pending.filter((p) => matches({
          ...p, category_name: catById(p.category_id)?.name, account_name: accName(p.account_id),
        }));
        let ops = data?.ops ?? [];
        const totalsOk = data && !(fromCache && hasFilters());
        if (fromCache && hasFilters()) ops = ops.filter(matches);

        if (!data && !mine.length) {
          summaryEl.innerHTML = '';
          listEl.innerHTML = `<section class="card"><p class="${loadError ? 'bad' : 'muted'}">${esc(loadError
            ?? (navigator.onLine ? 'Загружаю…' : 'Нет сохранённых операций за этот месяц — откройте ленту с интернетом.'))}</p></section>`;
          return;
        }

        const s = data?.summary;
        summaryEl.innerHTML = totalsOk && s ? `
          <span>Расходы <b>${money(s.expense_cur, filters.currency, { whole: true })}</b></span>
          <span>Доходы <b class="inc">${money(s.income_cur, filters.currency, { whole: true })}</b></span>
          <span>${s.ops_count} ${plural(s.ops_count, 'операция', 'операции', 'операций')}</span>
          ${fromCache ? '<span class="warn">сохранено, без сети</span>' : ''}`
          : `<span class="muted">${data && fromCache && hasFilters() ? 'Без сети итоги с фильтрами недоступны' : ''}</span>`;

        // Группировка по дням: сначала неотправленные, потом из базы
        const days = new Map();
        for (const p of mine) {
          if (!days.has(p.op_date)) days.set(p.op_date, []);
          days.get(p.op_date).push([p, true]);
        }
        for (const o of ops) {
          if (!days.has(o.op_date)) days.set(o.op_date, []);
          days.get(o.op_date).push([o, false]);
        }
        const dayTotals = new Map((totalsOk ? data.days : []).map((d) => [d.op_date, d]));

        if (!days.size) {
          listEl.innerHTML = `<section class="card"><p class="muted">${hasFilters()
            ? 'Ничего не нашлось.' : 'Операций за этот месяц нет. Нажмите ＋, чтобы внести трату.'}</p></section>`;
          return;
        }

        listEl.innerHTML = [...days.keys()].sort().reverse().map((day) => {
          const t = dayTotals.get(day);
          const totals = t ? [
            Number(t.expense_cur) ? `−${money(t.expense_cur, filters.currency, { whole: true })}` : '',
            Number(t.income_cur) ? `+${money(t.income_cur, filters.currency, { whole: true })}` : '',
          ].filter(Boolean).join(' · ') : '';
          return `
            <div class="group-head"><span>${esc(dayLabel(day))}</span><span>${esc(totals)}</span></div>
            <section class="card card-list">${days.get(day).map(([op, isP]) => opRowHtml(op, { pending: isP, refs: refs(), eq: filters.currency })).join('')}</section>`;
        }).join('');

        bindRows(listEl);
      }

      // ---------- тап — открыть, свайп влево — удалить ----------
      function bindRows(listEl) {
        bindOpRows(listEl, {
          onOpen: (wrap) => openOperation(wrap, pending),
          onDelete: async (id, isPending) => {
            if (!isPending && !navigator.onLine) { alert('Нет сети. Удалять операции можно только онлайн.'); return; }
            if (!confirm(isPending ? 'Удалить неотправленную операцию?' : 'Удалить операцию? Отменить это нельзя.')) return;
            try {
              if (isPending) await dropPending(id);
              else await deleteOp(id);
            } catch (e) {
              alert(e.message);
              return;
            }
            ctx.dataChanged();
          },
        });
      }

      // ---------- загрузка ----------
      async function load() {
        const my = ++seq;
        pending = await pendingOps();
        loadError = null;
        let result = null;
        let cached = false;
        if (navigator.onLine) {
          try {
            result = await loadFeed(filters);
          } catch (e) {
            if (!isNetworkError(e)) loadError = e.message;
          }
        }
        if (!result && !loadError) {
          result = (await cachedFeed(filters.month, filters.currency)) ?? null;
          cached = true;
        }
        if (my !== seq) return;      // пока грузили, фильтры сменились — этот ответ устарел
        data = result;
        fromCache = cached;
        draw();
      }

      let timer;
      root.querySelector('[name=q]').addEventListener('input', (e) => {
        filters.search = e.target.value;
        clearTimeout(timer);
        timer = setTimeout(load, 350);
      });

      const onData = () => load();
      window.addEventListener('budget:data', onData);

      drawChips();
      load();

      return {
        // фоновые обновления приложения: перерисовать фильтры и неотправленные, не теряя поиск
        async update() {
          pending = await pendingOps();
          drawChips();
          draw();
        },
        destroy() { window.removeEventListener('budget:data', onData); },
      };
    },
  };
}

