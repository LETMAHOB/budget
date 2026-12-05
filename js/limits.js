// «Все лимиты» (7.8): бюджет месяца и лимиты категорий, в батах.
// Потрачено, проценты, «в среднем за 3 месяца» — из функций month_categories / month_overview.
// Задать, изменить, снять — функция set_budget: действует с текущего месяца, прошлые не переписываются.
// Только онлайн (раздел 9 ТЗ).

import { money, esc, monthName, parseAmount } from './fmt.js';
import { loadLimits, cachedLimits, setBudget } from './data.js';
import { isNetworkError } from './supabase.js';
import { todayIso } from './rates.js';
import { barClass } from './home.js';

export function screenLimits(state) {
  const month = `${todayIso().slice(0, 7)}-01`;

  return {
    keep: true,
    hideNav: true,
    navActive: 'today',
    html: `
      <div class="topbar"><a href="#today" class="topbar-link">Готово</a><span class="topbar-title">Лимиты на ${esc(monthName(month).toLowerCase())}</span><span></span></div>
      <div id="lim-editor"></div>
      <div id="lim-body"><p class="muted">Загружаю…</p></div>`,

    bind(root, ctx) {
      let data = null;
      let fromCache = false;
      let error = null;
      let editing = null;     // { categoryId: uuid | null, name, current, avg3 } или { pick: true }

      const pctText = (p) => `${Number(p ?? 0).toFixed(0)}%`;

      function drawBody() {
        const body = root.querySelector('#lim-body');
        if (!data) {
          body.innerHTML = `<section class="card"><p class="${error ? 'bad' : 'muted'}">${esc(error
            ?? (navigator.onLine ? 'Загружаю…' : 'Нет сохранённых лимитов — откройте с интернетом.'))}</p></section>`;
          return;
        }
        const o = data.overview;
        const withLimit = data.categories.filter((c) => c.limit_thb != null)
          .sort((a, b) => Number(b.limit_pct ?? 0) - Number(a.limit_pct ?? 0));
        const total = data.categories.filter((c) => !c.archived_at).length;

        const monthCard = o.budget == null ? `
          <button type="button" class="card lim-card lim-empty" data-edit="budget">
            <div class="limit-top"><b>Весь месяц</b><span>${money(o.expense, 'THB', { whole: true })}</span></div>
            <div class="muted-label">Бюджет не задан — нажмите, чтобы задать</div>
          </button>` : `
          <button type="button" class="card lim-card" data-edit="budget">
            <div class="limit-top"><b>Весь месяц</b><span><b>${money(o.expense, 'THB', { whole: true })}</b> из ${money(o.budget, 'THB', { whole: true })}</span></div>
            <div class="bar ${barClass(o.budget_pct)}"><i style="width:${Math.min(100, o.budget_pct ?? 0)}%"></i></div>
            <div class="limit-note ${barClass(o.budget_pct)}">${o.budget_left >= 0
              ? `Осталось ${money(o.budget_left, 'THB', { whole: true })}` : `Сверх бюджета на ${money(-o.budget_left, 'THB', { whole: true })}`} · ${pctText(o.budget_pct)}</div>
          </button>`;

        const rows = withLimit.map((c) => `
          <button type="button" class="limit-row" data-edit="${c.category_id}">
            <div class="limit-top"><span>${esc(c.name)}</span>
              <span><b class="${c.limit_pct > 100 ? 'bad' : ''}">${money(c.spent, 'THB', { whole: true })}</b> из ${money(c.limit_thb, 'THB', { whole: true })}</span></div>
            <div class="bar ${barClass(c.limit_pct)}"><i style="width:${Math.min(100, c.limit_pct ?? 0)}%"></i></div>
            <div class="limit-note ${barClass(c.limit_pct)}">${c.limit_left >= 0
              ? `Осталось ${money(c.limit_left, 'THB', { whole: true })}` : `Сверх лимита на ${money(-c.limit_left, 'THB', { whole: true })}`} · ${pctText(c.limit_pct)}</div>
          </button>`).join('');

        body.innerHTML = `
          ${fromCache ? '<p class="muted center">Сохранённые данные — без сети</p>' : ''}
          ${monthCard}
          <div class="group-head"><span>По категориям</span><span>${withLimit.length} из ${total}</span></div>
          ${withLimit.length ? `<section class="card card-list">${rows}</section>` : '<section class="card"><p class="muted">Лимитов на категории пока нет.</p></section>'}
          <button type="button" class="dashed-btn" data-edit="new">＋ Лимит на категорию</button>
          <p class="muted">Сумма лимитов не обязана совпадать с бюджетом месяца. Лимит действует каждый месяц, пока его не изменить.</p>`;

        body.querySelectorAll('[data-edit]').forEach((el) => el.addEventListener('click', () => {
          const key = el.dataset.edit;
          if (key === 'budget') editing = { categoryId: null, name: 'Бюджет на весь месяц', current: o.budget, avg3: null };
          else if (key === 'new') editing = { pick: true };
          else {
            const c = data.categories.find((x) => x.category_id === key);
            editing = { categoryId: c.category_id, name: c.name, current: c.limit_thb, avg3: c.avg3 };
          }
          drawEditor();
          window.scrollTo(0, 0);
        }));
      }

      function drawEditor() {
        const box = root.querySelector('#lim-editor');
        if (!editing) { box.innerHTML = ''; return; }
        const free = (data?.categories ?? []).filter((c) => c.limit_thb == null && !c.archived_at)
          .sort((a, b) => a.sort - b.sort);
        const chosen = editing.pick ? null : editing;
        box.innerHTML = `
          <section class="card lim-edit">
            ${editing.pick ? `
              <label class="field"><span class="muted-label">Категория</span>
                <select name="cat" class="field-select"><option value="">Выберите категорию</option>
                  ${free.map((c) => `<option value="${c.category_id}">${esc(c.name)}</option>`).join('')}</select></label>` : `
              <div class="limit-top"><b>${esc(chosen.name)}</b></div>`}
            <p class="muted" id="lim-avg">${chosen?.avg3 != null ? `В среднем за 3 месяца ${money(chosen.avg3, 'THB', { whole: true })}` : ''}</p>
            <label class="field"><span class="muted-label">${editing.categoryId === null && !editing.pick ? 'Бюджет месяца' : 'Лимит в месяц'}, ฿</span>
              <span class="amount-line"><span>฿</span><input name="amount" class="amount-input" inputmode="decimal" autocomplete="off" placeholder="0"
                value="${chosen?.current != null ? String(Math.round(chosen.current)) : ''}"></span></label>
            <p class="muted">Действует с ${esc(monthName(month).toLowerCase())}; прошлые месяцы не меняются.</p>
            <p class="form-error" id="lim-error"></p>
            <div class="btn-row">
              <button type="button" class="btn-light" data-cancel>Отмена</button>
              <button type="button" class="btn-primary" data-save>Сохранить</button>
            </div>
            ${chosen?.current != null ? `<button type="button" class="btn-secondary" data-remove>${editing.categoryId === null ? 'Убрать бюджет' : 'Снять лимит'}</button>` : ''}
          </section>`;

        box.querySelector('[name=cat]')?.addEventListener('change', (e) => {
          const c = free.find((x) => x.category_id === e.target.value);
          box.querySelector('#lim-avg').textContent = c ? `В среднем за 3 месяца ${money(c.avg3, 'THB', { whole: true })}` : '';
        });
        box.querySelector('[data-cancel]').addEventListener('click', () => { editing = null; drawEditor(); });
        box.querySelector('[data-save]').addEventListener('click', () => {
          const categoryId = editing.pick ? box.querySelector('[name=cat]').value : editing.categoryId;
          const amount = parseAmount(box.querySelector('[name=amount]').value);
          if (editing.pick && !categoryId) { box.querySelector('#lim-error').textContent = 'Выберите категорию.'; return; }
          if (!(amount > 0)) { box.querySelector('#lim-error').textContent = 'Сумма в батах больше нуля, например 5000.'; return; }
          save(categoryId, amount);
        });
        box.querySelector('[data-remove]')?.addEventListener('click', () => {
          if (confirm(editing.categoryId === null ? 'Убрать бюджет месяца с этого месяца?' : `Снять лимит «${editing.name}» с этого месяца?`)) {
            save(editing.categoryId, null);
          }
        });
      }

      async function save(categoryId, amount) {
        const err = root.querySelector('#lim-error');
        if (!navigator.onLine) { err.textContent = 'Нет сети. Лимиты меняются только онлайн.'; return; }
        try {
          await setBudget(categoryId, amount, month);
        } catch (e) {
          err.textContent = e.message;
          return;
        }
        editing = null;
        drawEditor();
        await load();
        ctx.dataChanged();
      }

      async function load() {
        error = null;
        let result = null;
        if (navigator.onLine) {
          try { result = await loadLimits(month, todayIso()); fromCache = false; } catch (e) { if (!isNetworkError(e)) error = e.message; }
        }
        if (!result) {
          const cached = await cachedLimits(month);
          if (cached) { result = cached; fromCache = true; }
        }
        data = result;
        drawBody();
      }

      load();
      return { update: () => {} };
    },
  };
}
