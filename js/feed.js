// Лента операций (7.3).
// Операции, итоги дней и итоги месяца приходят готовыми из функции feed() в базе —
// здесь только показ, фильтры и неотправленные операции из очереди.

import { money, esc } from './fmt.js';
import { svgIcon, iconTile, categoryColors } from './icons.js';
import { loadFeed, cachedFeed, deleteOp } from './data.js';
import { pendingOps, dropPending } from './queue.js';
import { isNetworkError } from './supabase.js';
import { todayIso } from './rates.js';

// Фильтры живут, пока открыто приложение: вернулись в ленту — те же фильтры
const filters = { month: `${todayIso().slice(0, 7)}-01`, account: '', category: '', search: '' };
const hasFilters = () => !!(filters.account || filters.category || filters.search.trim());

// Переход в ленту с фильтром по категории (понадобится отчётам)
export function openFeedWithCategory(categoryId, month) {
  Object.assign(filters, { category: categoryId, account: '', search: '' }, month ? { month } : {});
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
      const accCur = (id) => refs()?.accounts.find((a) => a.id === id)?.currency;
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
            filters.category ? (catById(filters.category)?.name ?? 'Категория') : 'Все категории');
        root.querySelectorAll('#fchips select').forEach((s) => s.addEventListener('change', () => {
          filters[s.name] = s.value;
          drawChips();
          load();
        }));
      }

      // ---------- строка операции ----------
      function opRow(op, isPending) {
        let title; let sub; let icon; let colors; let main; let second = ''; let amtClass = 'amt-neutral';
        const account = op.account_name ?? accName(op.account_id);
        if (op.kind === 'expense' || op.kind === 'income') {
          const cat = catById(op.category_id);
          title = op.category_name ?? cat?.name ?? 'Категория';
          icon = op.category_icon ?? cat?.icon;
          colors = categoryColors(cat ?? { kind: op.kind, spend_type: op.spend_type });
          main = (op.kind === 'expense' ? '−' : '+') + money(op.amount, op.currency);
          amtClass = op.kind === 'expense' ? 'amt-exp' : 'amt-inc';
          if (op.currency !== 'THB' && op.amount_thb != null) second = `≈ ${money(op.amount_thb, 'THB', { whole: true })}`;
          sub = account;
        } else if (op.kind === 'transfer') {
          title = 'Перевод';
          icon = 'transfer';
          colors = categoryColors(null);
          main = `+${money(op.to_amount, op.to_currency ?? accCur(op.to_account_id))}`;
          second = `−${money(op.amount, op.currency)}`;
          sub = `${account} → ${op.to_account_name ?? accName(op.to_account_id)}`;
        } else {
          title = op.kind === 'opening' ? 'Начальный остаток' : 'Корректировка остатка';
          icon = op.kind === 'opening' ? 'opening' : 'adjustment';
          colors = categoryColors(null);
          main = money(op.amount, op.currency, { sign: op.kind === 'adjustment' });
          sub = account;
        }
        if (op.comment) sub += ` · ${op.comment}`;
        const badge = isPending
          ? (op._status === 'error'
            ? `<span class="badge bad" title="${esc(op._error)}">ошибка: ${esc(op._error)}</span>`
            : '<span class="badge warn">не отправлено</span>')
          : '';
        return `
          <div class="op-swipe" data-id="${op.id}"${isPending ? ' data-pending' : ''}>
            <button type="button" class="op-del" data-del="${op.id}">Удалить</button>
            <div class="op-row">
              ${iconTile(icon, colors)}
              <div class="op-main"><div class="op-title">${esc(title)}</div><div class="op-sub">${esc(sub)}</div>${badge}</div>
              <div class="op-sum"><div class="${amtClass}">${esc(main)}</div>${second ? `<div class="op-eq">${esc(second)}</div>` : ''}</div>
            </div>
          </div>`;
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
          <span>Расходы <b>${money(s.expense_thb, 'THB', { whole: true })}</b></span>
          <span>Доходы <b class="inc">${money(s.income_rub, 'RUB', { whole: true })}</b></span>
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
            Number(t.expense_thb) ? `−${money(t.expense_thb, 'THB', { whole: true })}` : '',
            Number(t.income_rub) ? `+${money(t.income_rub, 'RUB', { whole: true })}` : '',
          ].filter(Boolean).join(' · ') : '';
          return `
            <div class="group-head"><span>${esc(dayLabel(day))}</span><span>${esc(totals)}</span></div>
            <section class="card card-list">${days.get(day).map(([op, isP]) => opRow(op, isP)).join('')}</section>`;
        }).join('');

        bindRows(listEl);
      }

      // ---------- свайп влево — удалить; тап — изменить ----------
      function bindRows(listEl) {
        let opened = null;
        const close = (el) => { if (el) el.querySelector('.op-row').style.transform = ''; if (opened === el) opened = null; };

        listEl.querySelectorAll('.op-swipe').forEach((wrap) => {
          const row = wrap.querySelector('.op-row');
          let x0 = 0; let y0 = 0; let dx = 0; let dragging = false;

          row.addEventListener('touchstart', (e) => {
            x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; dx = 0; dragging = false;
            if (opened && opened !== wrap) close(opened);
          }, { passive: true });
          row.addEventListener('touchmove', (e) => {
            const mx = e.touches[0].clientX - x0;
            const my = e.touches[0].clientY - y0;
            if (!dragging && Math.abs(mx) > 10 && Math.abs(mx) > Math.abs(my)) dragging = true;
            if (dragging) {
              dx = Math.min(0, Math.max(-96, mx + (opened === wrap ? -88 : 0)));
              row.style.transition = 'none';
              row.style.transform = `translateX(${dx}px)`;
            }
          }, { passive: true });
          row.addEventListener('touchend', () => {
            row.style.transition = '';
            if (!dragging) return;
            if (dx < -50) { row.style.transform = 'translateX(-88px)'; opened = wrap; } else close(wrap);
          });

          row.addEventListener('click', () => {
            if (dragging) { dragging = false; return; }
            if (opened === wrap) { close(wrap); return; }
            if (wrap.hasAttribute('data-pending')) {
              const p = pending.find((x) => x.id === wrap.dataset.id);
              alert(p?._status === 'error'
                ? `База не приняла операцию: ${p._error}\n\nУдалите её свайпом влево и внесите заново.`
                : 'Операция ещё не отправлена — уйдёт в базу, когда появится сеть. Изменить можно после отправки.');
              return;
            }
            location.hash = `#edit/${wrap.dataset.id}`;
          });
        });

        listEl.querySelectorAll('[data-del]').forEach((btn) => btn.addEventListener('click', async () => {
          const wrap = btn.closest('.op-swipe');
          const isPending = wrap.hasAttribute('data-pending');
          if (!isPending && !navigator.onLine) { alert('Нет сети. Удалять операции можно только онлайн.'); return; }
          if (!confirm(isPending ? 'Удалить неотправленную операцию?' : 'Удалить операцию? Отменить это нельзя.')) return;
          try {
            if (isPending) await dropPending(btn.dataset.del);
            else await deleteOp(btn.dataset.del);
          } catch (e) {
            alert(e.message);
            return;
          }
          ctx.dataChanged();
        }));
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
          result = (await cachedFeed(filters.month)) ?? null;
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

