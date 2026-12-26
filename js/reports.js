// Отчёты (7.6): четыре блока, больше не добавлять без просьбы.
// Все суммы, доли и нарастающие итоги — из функций report() и month_categories() в базе,
// в выбранной валюте по курсу на дату каждой операции. Здесь — только рисование SVG.

import { money, esc, curSym, compact, monthName, monthYear, dayMonth, inMonth, DISPLAY_CURRENCIES } from './fmt.js';
import { svgIcon, categoryColors } from './icons.js';
import { loadReport, cachedReport, loadFeed, cachedFeed } from './data.js';
import { openFeedWithCategory } from './feed.js';
import { isNetworkError } from './supabase.js';
import { todayIso } from './rates.js';

const TYPE_LABELS = { mandatory: 'Обязательные', extra: 'Дополнительные', fun: 'Развлечение', optional: 'Необязательные' };
const TYPE_COLORS = { mandatory: '#1F4E79', extra: '#5B9BD5', fun: '#F6C28B', optional: '#E8873A' };

// Месяц и валюта живут, пока открыто приложение; валюта по умолчанию — рубли (решение 05.12.2026)
const view = { month: `${todayIso().slice(0, 7)}-01`, currency: 'RUB' };

const shiftMonth = (iso, n) => {
  const d = new Date(`${iso}T00:00:00`);
  const x = new Date(d.getFullYear(), d.getMonth() + n, 1);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-01`;
};

// «к 23 ноября»: то же число в прошлом месяце (если такого числа нет — его последний день)
function sameDayPrevMonth(monthIso, day) {
  const prev = shiftMonth(monthIso, -1);
  const d = new Date(`${prev}T00:00:00`);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  return `${prev.slice(0, 8)}${String(Math.min(day, last)).padStart(2, '0')}`;
}

// ---------- 1. Нарастающий итог ----------
function cumulativeChart(r, cur) {
  const W = 340; const H = 190; const L = 8; const R = 8; const T = 12; const B = 24;
  const days = r.daily;
  const n = days.length;
  const budget = r.overview.budget;
  const maxV = Math.max(1, ...days.map((d) => Number(d.cum ?? 0)), ...days.map((d) => Number(d.prev ?? 0)), Number(budget ?? 0)) * 1.08;
  const x = (day) => L + ((day - 1) / Math.max(1, n - 1)) * (W - L - R);
  const y = (v) => T + (1 - v / maxV) * (H - T - B);

  const line = (key) => days.filter((d) => d[key] != null).map((d, i) => `${i ? 'L' : 'M'}${x(d.day).toFixed(1)},${y(d[key]).toFixed(1)}`).join(' ');
  const curPts = days.filter((d) => d.cum != null);
  const last = curPts[curPts.length - 1];
  const area = curPts.length ? `${line('cum')} L${x(last.day).toFixed(1)},${y(0)} L${x(1).toFixed(1)},${y(0)} Z` : '';
  const ticks = [1, 8, 15, 22, n].filter((v, i, a) => a.indexOf(v) === i);

  return `
    <svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="Расходы нарастающим итогом">
      <line x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}" stroke="#E6E8EC"/>
      ${budget != null ? `<line x1="${L}" x2="${W - R}" y1="${y(budget)}" y2="${y(budget)}" stroke="#E8873A" stroke-width="1.5" stroke-dasharray="5 4"/>` : ''}
      ${days.some((d) => d.prev != null) ? `<path d="${line('prev')}" fill="none" stroke="#9AA1AC" stroke-width="2" stroke-dasharray="4 4"/>` : ''}
      ${area ? `<path d="${area}" fill="#2B50D6" fill-opacity=".09"/>` : ''}
      ${curPts.length ? `<path d="${line('cum')}" fill="none" stroke="#2B50D6" stroke-width="2.5" stroke-linejoin="round"/>
        <circle cx="${x(last.day)}" cy="${y(last.cum)}" r="4" fill="#2B50D6"/>` : ''}
      ${ticks.map((t) => `<text x="${x(t)}" y="${H - 6}" text-anchor="middle" class="axis">${t}</text>`).join('')}
    </svg>`;
}

// ---------- 2. Типы расходов: кольцо ----------
function donut(types, total, cur) {
  const R = 52; const C = 2 * Math.PI * R;
  let offset = 0;
  const arcs = types.filter((t) => Number(t.amount) > 0).map((t) => {
    const len = (Number(t.pct) / 100) * C;
    const seg = `<circle r="${R}" cx="70" cy="70" fill="none" stroke="${TYPE_COLORS[t.spend_type] ?? '#A0A7B1'}" stroke-width="22"
      stroke-dasharray="${Math.max(0, len - 1.5)} ${C}" stroke-dashoffset="${-offset}" transform="rotate(-90 70 70)"/>`;
    offset += len;
    return seg;
  }).join('');
  return `
    <svg viewBox="0 0 140 140" class="donut" role="img" aria-label="Типы расходов">
      <circle r="${R}" cx="70" cy="70" fill="none" stroke="#ECEEF1" stroke-width="22"/>
      ${arcs}
      <text x="70" y="64" text-anchor="middle" class="donut-small">всего</text>
      <text x="70" y="84" text-anchor="middle" class="donut-big">${esc(curSym(cur) ?? '')}${esc(compact(total))}</text>
    </svg>`;
}

// ---------- 4. Доходы по месяцам: столбики ----------
function monthlyBars(incomes, expense = false) {
  const W = 340; const H = 160; const T = 22; const B = 24; const gap = 12;
  const n = incomes.length;
  const bw = (W - gap * (n - 1)) / n;
  const maxV = Math.max(1, ...incomes.map((m) => Number(m.amount)));
  const short = (iso) => new Intl.DateTimeFormat('ru-RU', { month: 'short' }).format(new Date(`${iso}T00:00:00`)).replace('.', '');
  return `
    <svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="${expense ? 'Расходы' : 'Доходы'} по месяцам">
      ${incomes.map((m, i) => {
        const v = Number(m.amount);
        const h = Math.max(v > 0 ? 3 : 0, (v / maxV) * (H - T - B));
        const xx = i * (bw + gap);
        const yy = H - B - h;
        return `<rect x="${xx}" y="${yy}" width="${bw}" height="${h}" rx="5" fill="${expense ? (i === n - 1 ? '#2B50D6' : '#91AEF7') : (i === n - 1 ? '#0B7A60' : '#86C5B3')}"/>
          ${expense || v > 0 ? `<text x="${xx + bw / 2}" y="${yy - 6}" text-anchor="middle" class="bar-label">${m.amount == null ? "—" : esc(compact(v))}</text>` : ''}
          <text x="${xx + bw / 2}" y="${H - 6}" text-anchor="middle" class="axis">${esc(short(m.month))}</text>`;
      }).join('')}
    </svg>`;
}

// Операции уже пересчитаны лентой. При нулевом доходе маржа не определена.
function apartmentTotals(rows, id) {
  let income = 0, expense = 0;
  for (const op of rows) {
    if (!op.apartment_id || (id && op.apartment_id !== id)) continue;
    if (op.amount_cur == null) return null;
    const cents = Math.round(Number(op.amount_cur) * 100);
    if (op.kind === 'income') income += cents;
    if (op.kind === 'expense') expense += cents;
  }
  const profit = income - expense;
  return { income, expense, profit, margin: income ? profit * 100 / income : null };
}

function apartmentReport(series, flats, year, fmt) {
  const selected = year ? series : series.slice(-1);
  if (selected.some(m => !m.flats)) return '<p class="muted">Нет полных данных по квартирам. Откройте отчёт с интернетом.</p>';
  const rows = selected.flatMap(m => m.flats);
  function line(id, name) {
    const t = apartmentTotals(rows, id);
    if (!t) return `<p>${esc(name)} · нет курса</p>`;
    const margin = t.margin == null ? '—' : t.margin.toFixed(1).replace('.', ',') + '%';
    return `<div class="flat-result">
      <div><b>${esc(name)}</b><b class="${t.profit < 0 ? 'bad' : 'inc'}">${fmt(t.profit)}</b></div>
      <small>Доход ${fmt(t.income)} · Расход ${fmt(t.expense)} · Маржа ${margin}</small>
    </div>`;
  }
  return line(null, 'Чистый доход') + flats.map(a => line(a.id, a.name)).join('') +
    '<small class="muted">Учитываются только операции с выбранной квартирой.</small>';
}

export function screenReports(state) {
  return {
    keep: true,
    html: `
      <header class="screen-head"><h1>Отчёты</h1></header>
      <div class="seg seg-wide report-tabs">
        <button type="button" class="seg-btn active" data-report="overview" aria-pressed="true">Обзор</button>
        <button type="button" class="seg-btn" data-report="expenses" aria-pressed="false">Расходы</button>
        <button type="button" class="seg-btn" data-report="income" aria-pressed="false">Доходы</button>
      </div>
      <div class="rep-controls">
        <div class="month-switch">
          <button type="button" class="round-btn" data-shift="-1" aria-label="Предыдущий месяц">‹</button>
          <span id="rep-month"></span>
          <button type="button" class="round-btn" data-shift="1" aria-label="Следующий месяц">›</button>
        </div>
        <div class="seg seg-small" id="rep-cur"></div>
      </div>
      <div id="rep-body"><p class="muted">Загружаю…</p></div>`,

    bind(root, ctx) {
      let data = null;
      let fromCache = false;
      let error = null;
      let seq = 0;

      function drawControls() {
        root.querySelector('#rep-month').textContent = monthYear(view.month);
        root.querySelector('[data-shift="1"]').disabled = view.month >= `${todayIso().slice(0, 7)}-01`;
        root.querySelector('#rep-cur').innerHTML = DISPLAY_CURRENCIES.map((c) => `
          <button type="button" class="seg-btn${c === view.currency ? ' active' : ''}" data-cur="${c}">${curSym(c)}</button>`).join('');
        root.querySelectorAll('[data-cur]').forEach((b) => b.addEventListener('click', () => {
          view.currency = b.dataset.cur;
          drawControls();
          load();
        }));
      }

      function draw() {
        const body = root.querySelector('#rep-body');
        if (!data) {
          body.innerHTML = `<section class="card"><p class="${error ? 'bad' : 'muted'}">${esc(error
            ?? (navigator.onLine ? 'Загружаю…' : 'Нет сохранённого отчёта за этот месяц — откройте с интернетом.'))}</p></section>`;
          return;
        }
        const cur = view.currency;
        const o = data.overview;
        const isCurrent = view.month === `${todayIso().slice(0, 7)}-01`;
        const prevMonth = shiftMonth(view.month, -1);
        const prevLast = data.daily.filter((d) => d.prev != null).slice(-1)[0];
        const changeTo = isCurrent ? `к ${dayMonth(sameDayPrevMonth(view.month, o.days_passed))}` : 'к прошлому месяцу';
        const change = o.change_pct == null ? '' : `<span class="delta ${o.change_pct > 0 ? 'up' : 'down'}">${o.change_pct > 0 ? '+' : '−'}${Math.abs(o.change_pct).toFixed(0)}% ${esc(changeTo)}</span>`;

        const cats = data.categories.filter((c) => Number(c.spent) > 0);
        const maxShare = Math.max(1, ...cats.map((c) => Number(c.share_pct)));
        const lastIncome = data.incomes[data.incomes.length - 1];

        body.innerHTML = `
          ${fromCache ? '<p class="muted center">Сохранённый отчёт — без сети</p>' : ''}
          <section class="card">
            <h2>Расходы нарастающим итогом</h2>
            <div class="rep-total">${money(o.expense, cur, { whole: true })} ${change}</div>
            ${cumulativeChart(data, cur)}
            <div class="chart-legend">
              <span><i class="ln" style="background:#2B50D6"></i>${esc(monthName(view.month))}</span>
              ${prevLast ? `<span><i class="ln dash" style="border-color:#9AA1AC"></i>${esc(monthName(prevMonth))} · ${money(prevLast.prev, cur, { whole: true })}</span>` : ''}
              ${o.budget != null ? `<span><i class="ln dash" style="border-color:#E8873A"></i>Бюджет ${money(o.budget, cur, { whole: true })}</span>` : ''}
            </div>
          </section>

          <section class="card">
            <h2>Типы расходов</h2>
            ${data.types.length ? `<div class="types">
              ${donut(data.types, o.expense, cur)}
              <div class="types-legend">${data.types.map((t) => `
                <div><i style="background:${TYPE_COLORS[t.spend_type]}"></i><span>${esc(TYPE_LABELS[t.spend_type] ?? t.spend_type)}<small>${money(t.amount, cur, { whole: true })}</small></span><b>${Number(t.pct).toFixed(0)}%</b></div>`).join('')}
              </div></div>` : '<p class="muted">Расходов за месяц нет.</p>'}
          </section>

          <section class="card">
            <div class="card-title-row"><h2>Категории расходов</h2><span class="muted-label">тап — траты категории</span></div>
            ${cats.length ? cats.map((c) => {
              const col = categoryColors({ kind: 'expense', spend_type: c.spend_type });
              return `<button type="button" class="cat-bar" data-cat="${c.category_id}">
                <span class="op-icon small" style="background:${col.bg};color:${col.fg}">${svgIcon(c.icon, 18)}</span>
                <span class="cat-bar-main">
                  <span class="cat-bar-top"><span>${esc(c.name)}</span><span><b>${money(c.spent, cur, { whole: true })}</b> · ${Number(c.share_pct).toFixed(1).replace('.', ',')}%</span></span>
                  <span class="bar thin"><i style="width:${(Number(c.share_pct) / maxShare) * 100}%;background:${TYPE_COLORS[c.spend_type] ?? '#A0A7B1'}"></i></span>
                </span></button>`;
            }).join('') : '<p class="muted">Расходов за месяц нет.</p>'}
          </section>

          <section class="card">
            <div class="card-title-row"><h2>Доходы по месяцам, ${esc(curSym(cur))}</h2>
              <span class="inc">${money(lastIncome.amount, cur, { whole: true })} ${esc(inMonth(lastIncome.month))}</span></div>
            ${monthlyBars(data.incomes)}
          </section>`;

        body.querySelectorAll('[data-cat]').forEach((b) => b.addEventListener('click', () => {
          openFeedWithCategory(b.dataset.cat, view.month, view.currency);
        }));
      }

      let tab = 'overview';
      let categoryId;
      let flatYear = false;
      let incomeCategory = '';

      async function incomes(my) {
        const body = root.querySelector('#rep-body');
        const { month, currency } = view;
        const today = todayIso();
        const current = today.slice(0, 7) === month.slice(0, 7);
        const prevEnd = current ? sameDayPrevMonth(month, Number(today.slice(-2))) : null;
        const months = Array.from({ length: 12 }, (_, i) => shiftMonth(month, i - 11));
        body.innerHTML = '<p class="muted" role="status">Загружаю доходы…</p>';

        // Существующая лента уже содержит пересчёт по историческому курсу.
        // Не перезаписываем её кеш при просмотре отчёта.
        async function read(date) {
          let feed;
          let saved = false;
          if (navigator.onLine) {
            try {
              feed = await loadFeed({ month: date, currency, cache: false });
            } catch (e) {
              if (!isNetworkError(e)) return { rows: null };
            }
          }
          if (!feed) {
            feed = await cachedFeed(date, currency).catch(() => null);
            saved = !!feed;
          }
          const rows = feed?.ops.filter(o => o.kind === 'income' && o.op_date <= today) ?? null;
          // Старый кеш 6.2 не содержит apartment_id. Не показываем ложные нули.
          const flats = feed && feed.ops.every(o => 'apartment_id' in o)
            ? feed.ops.filter(o => o.apartment_id && ['income', 'expense'].includes(o.kind) && o.op_date <= today)
            : null;
          return { rows, saved, flats };
        }

        const series = [];
        for (let i = 0; i < months.length; i += 4) {
          series.push(...await Promise.all(months.slice(i, i + 4).map(read)));
          if (my !== seq) return;
        }

        // Складываем целые сотые. Если курса или месяца нет, не выдаём частичную сумму.
        function sum(rows) {
          if (!rows || rows.some(o => o.amount_cur == null)) return null;
          return rows.reduce((s, o) => s + Math.round(Number(o.amount_cur) * 100), 0);
        }
        const fmt = cents => money(cents == null ? null : cents / 100, currency);
        const totals = series.map(m => sum(m.rows));
        const combined = values => values.includes(null) ? null : values.reduce((a, b) => a + b, 0);
        const total = totals[11];
        const ytd = combined(totals.slice(12 - Number(month.slice(5, 7))));
        const six = combined(current ? totals.slice(5, 11) : totals.slice(6));
        const prev = sum(series[10].rows?.filter(o => !prevEnd || o.op_date <= prevEnd));
        const delta = total != null && prev > 0 ? (total / prev - 1) * 100 : null;
        const categories = new Map();
        for (const m of series) {
          for (const o of m.rows ?? []) categories.set(o.category_id, o.category_name || 'Без категории');
        }
        const groups = [...categories].map(([id, name]) => ({
          id, name, value: sum(series[11].rows?.filter(o => o.category_id === id))
        })).filter(g => g.value > 0).sort((a, b) => b.value - a.value);
        const colors = ['#0B7A60','#2B50D6','#E8873A','#5B9BD5','#8553C3','#87B4A5'];
        let offset = 0;
        const slices = groups.map((g, i) => {
          g.color = colors[i] ?? `hsl(${i * 137 % 360},55%,46%)`;
          g.share = 100 * g.value / total;
          const start = offset;
          offset += g.share;
          return `${g.color} ${start}% ${offset}%`;
        });
        if (!categories.has(incomeCategory)) incomeCategory = '';
        body.innerHTML = `
          ${series.some(m => m.saved) ? '<p class="muted">Использованы сохранённые данные ленты</p>' : ''}
          ${totals.includes(null) ? '<p class="muted">Прочерк в суммах означает, что нет данных или курса. Обновите отчёт с интернетом.</p>' : ''}
          <section class="card income-summary">
            <h2>Доходы за месяц</h2>
            <div class="rep-total inc">${fmt(total)}</div>
            <small class="muted">${delta == null ? 'Нет базы для сравнения' : `${delta > 0 ? '+' : ''}${delta.toFixed(1).replace('.', ',')}% ${current ? 'к ' + dayMonth(prevEnd) : 'к прошлому месяцу'}`}</small>
            <div>С начала года <b>${fmt(ytd)}</b></div>
            <div>В среднем за 6 полных месяцев <b>${fmt(six == null ? null : six / 6)}</b></div>
          </section>
          <section class="card income-breakdown">
            <h2>Структура доходов</h2>
            ${total > 0 ? `<div class="income-ring" aria-hidden="true" style="background:conic-gradient(${slices.join(',')})"><b>${esc(curSym(currency) + compact(total / 100))}</b></div>
              <div class="types-legend">${groups.map(g => `<div><i style="background:${g.color}"></i><span>${esc(g.name)}<small>${fmt(g.value)}</small></span><b>${g.share.toFixed(1).replace('.', ',')}%</b></div>`).join('')}</div>`
              : `<p class="muted">${total === 0 ? 'В этом месяце доходов нет.' : 'Нет полных данных.'}</p>`}
          </section>
          <section class="card">
            <h2>Доходы за 12 месяцев, ${curSym(currency)}</h2>
            <select class="field-select" aria-label="Категория доходов">
              <option value="">Все категории</option>
              ${[...categories].map(([id,name]) => `<option value="${esc(id)}" ${id === incomeCategory ? 'selected' : ''}>${esc(name)}</option>`).join('')}
            </select>
            <div class="income-scroll"></div>
          </section>
          <section class="card">
            <div class="card-title-row"><h2>Квартиры</h2><a class="head-link" href="#apartments">Настроить</a></div>
            <div id="flat-report"></div>
          </section>`;
        const panel = body.querySelector('#flat-report');
        function drawFlats() {
          const flats = ctx.state.refs?.apartments ?? [];
          if (!flats.length) {
            panel.innerHTML = '<a class="head-link" href="#apartments">＋ Добавить квартиру</a>';
            return;
          }
          const ytd = series.slice(12 - Number(month.slice(5, 7)));
          panel.innerHTML = `<div class="seg">
            <button type="button" class="seg-btn ${flatYear ? '' : 'active'}" data-period="month">Месяц</button>
            <button type="button" class="seg-btn ${flatYear ? 'active' : ''}" data-period="year">С начала года</button>
          </div>${apartmentReport(ytd, flats, flatYear, fmt)}`;
          panel.querySelectorAll('[data-period]').forEach(b => b.onclick = () => {
            flatYear = b.dataset.period === 'year';
            drawFlats();
          });
        }
        drawFlats();
        const chart = body.querySelector('.income-scroll');
        function bars() {
          const values = series.map(m => sum(m.rows?.filter(o => !incomeCategory || o.category_id === incomeCategory)));
          const max = Math.max(1, ...values);
          chart.innerHTML = values.map((v, i) => `
            <div title="${esc(monthYear(months[i]))} · ${fmt(v)}">
              <b>${v == null ? '—' : esc(compact(v / 100))}</b>
              <i style="height:${v ? Math.max(3, 110 * v / max) : 0}px"></i>
              <span>${esc(monthName(months[i]).slice(0, 3))}</span>
            </div>`).join('');
          chart.scrollLeft = chart.scrollWidth;
        }
        body.querySelector('select').onchange = e => {
          incomeCategory = e.target.value;
          bars();
        };
        bars();
      }



      async function expenses(my) {
        const body = root.querySelector('#rep-body');
        const cats = (ctx.state.refs?.categories ?? []).filter(c => c.kind === 'expense');
        const cat = cats.find(c => c.id === categoryId) ?? cats.find(c => !c.archived_at) ?? cats[0];
        if (!cat) {
          body.innerHTML = '<p class="muted">Нет доступных категорий расходов.</p>';
          return;
        }
        categoryId = cat.id;
        const { month, currency } = view;
        const col = categoryColors(cat);
        body.innerHTML = `
          <section class="card">
            <label class="expense-line">
              <span class="op-icon small" style="background:${col.bg};color:${col.fg}">${svgIcon(cat.icon, 18)}</span>
              <select aria-label="Категория расходов">${cats.map(c =>
                `<option value="${esc(c.id)}" ${c.id === cat.id ? 'selected' : ''}>${esc(c.name)}${c.archived_at ? ' (архив)' : ''}</option>`
              ).join('')}</select>
            </label>
            <div id="expense-total" aria-live="polite">Загружаю…</div>
          </section>
          <div id="expense-detail"></div>`;
        body.querySelector('select').onchange = e => {
          categoryId = e.target.value;
          load();
        };

        // Берём пересчитанные суммы из ленты. Отсутствующий месяц не равен нулю.
        const series = await Promise.all(Array.from({ length: 6 }, async (_, i) => {
          const date = shiftMonth(month, i - 5);
          let feed;
          let saved = false;
          try {
            if (navigator.onLine) feed = await loadFeed({ month: date, currency, category: cat.id });
          } catch (e) {
            if (!isNetworkError(e)) return { month: date, amount: null };
          }
          if (!feed) {
            saved = true;
            feed = await cachedFeed(date, currency).catch(() => null);
          }
          if (!feed) return { month: date, amount: null };
          const ops = feed.ops.filter(o => o.kind === 'expense' && o.category_id === cat.id);
          const amount = ops.some(o => o.amount_cur == null) ? null
            : ops.reduce((sum, o) => sum + Math.round(Number(o.amount_cur) * 100), 0) / 100;
          return { month: date, amount, ops, saved };
        }));
        if (my !== seq) return;
        const { amount, ops = [] } = series[5];
        const total = body.querySelector('#expense-total');
        total.innerHTML = amount == null ? '<p class="muted">Нет данных или курса за месяц. Проверьте подключение.</p>' : `
          <div class="rep-total">${money(amount, currency)}</div>
          <div class="expense-stats">
            <div>Операций<strong>${ops.length}</strong></div>
            <div>Средний чек<strong>${ops.length ? money(amount / ops.length, currency) : '—'}</strong></div>
          </div>`;
        const detail = body.querySelector('#expense-detail');
        detail.innerHTML = `
          <section class="card">
            <h2>Расходы за 6 месяцев, ${esc(curSym(currency))}</h2>
            ${series.some(m => m.saved) ? '<p class="muted">Использованы сохранённые данные</p>' : ''}
            ${monthlyBars(series, true)}
            ${series.some(m => m.amount == null) ? '<small class="muted">Прочерк — нет данных или курса</small>' : ''}
          </section>
          ${amount == null ? '' : `<section class="card">
            <div class="card-title-row"><h2>Операции</h2>
              ${ops.length ? `<button type="button" class="head-link">Все ${ops.length} ›</button>` : ''}
            </div>
            ${ops.slice(0, 3).map(o => `<div class="expense-line">
              <span class="op-icon small" style="background:${col.bg};color:${col.fg}">${svgIcon(cat.icon, 18)}</span>
              <span>${esc(dayMonth(o.op_date))}<small class="muted">${esc(o.account_name ?? '')}</small></span>
              <b>${money(-o.amount_cur, currency)}</b></div>`).join('') || '<p class="muted">В этом месяце расходов нет.</p>'}
          </section>`}`;
        detail.querySelector('button')?.addEventListener('click', () => openFeedWithCategory(cat.id, month, currency));
      }

      root.querySelectorAll('[data-report]').forEach(button => button.onclick = () => {
        if (tab === button.dataset.report) return;
        tab = button.dataset.report;
        root.querySelectorAll('[data-report]').forEach(b => {
          b.classList.toggle('active', b === button);
          b.setAttribute('aria-pressed', String(b === button));
        });
        root.querySelector('#rep-body').innerHTML = '<p class="muted">Загружаю…</p>';
        load();
      });

      async function load() {
        const my = ++seq;
        if (tab === 'expenses') return expenses(my);
        if (tab === 'income') return incomes(my);
        error = null;
        let result = null;
        let cached = false;
        if (navigator.onLine) {
          try { result = await loadReport(view.month, view.currency, todayIso()); } catch (e) { if (!isNetworkError(e)) error = e.message; }
        }
        if (!result) {
          result = (await cachedReport(view.month, view.currency)) ?? null;
          cached = !!result;
        }
        if (my !== seq) return;
        data = result;
        fromCache = cached;
        draw();
      }

      root.querySelectorAll('[data-shift]').forEach((b) => b.addEventListener('click', () => {
        view.month = shiftMonth(view.month, Number(b.dataset.shift));
        drawControls();
        data = null;
        if (tab === 'overview') draw();
        load();
      }));

      const onData = () => load();
      window.addEventListener('budget:data', onData);
      drawControls();
      load();
      return { update: () => {}, destroy: () => { seq++; window.removeEventListener('budget:data', onData); } };
    },
  };
}
