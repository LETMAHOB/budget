// «Все лимиты» (7.8): бюджет месяца и лимиты категорий.
// Бюджет и каждый лимит хранятся в той валюте, в которой их ввели. Переключатель ₽ / ฿ / $ / ¥ —
// общий с главной: всё показывается в выбранной валюте, и новые суммы вводятся в ней же.
// Потрачено, проценты, «в среднем за 3 месяца» — функции month_categories / month_overview (007).
// Процент лимита считается в валюте самого лимита — курс не двигает «сколько осталось».
// Задать, изменить, снять — set_budget: действует с текущего месяца, прошлые не переписываются.
// Только онлайн (раздел 9 ТЗ).

import { money, esc, monthName, dayMonth, parseAmount, curSym } from './fmt.js';
import { loadLimits, cachedLimits, setBudget } from './data.js';
import { isNetworkError } from './supabase.js';
import { todayIso } from './rates.js';
import { barClass, currencySwitch, limitRowHtml } from './home.js';
import { prefs } from './prefs.js';

export function screenLimits(state) {
  const month = `${todayIso().slice(0, 7)}-01`;

  return {
    keep: true,
    hideNav: true,
    navActive: 'today',
    html: `
      <div class="topbar"><a href="#today" class="topbar-link">Готово</a><span class="topbar-title">Лимиты на ${esc(monthName(month).toLowerCase())}</span><span></span></div>
      <div id="lim-cur" class="lim-cur"></div>
      <div id="lim-editor"></div>
      <div id="lim-body"><p class="muted">Загружаю…</p></div>`,

    bind(root, ctx) {
      // Валюта показа и ввода: выбранная на главной, иначе та, в которой главная открылась (валюта бюджета)
      let cur = prefs.homeCurrency ?? prefs.homeResolved;
      let data = null;
      let fromCache = false;
      let error = null;
      let editing = null;     // { categoryId: uuid | null, name, current, native, nativeCur, avg3 } или { pick: true }

      const sym = () => curSym(cur) ?? cur;
      const pctText = (p) => `${Number(p ?? 0).toFixed(0)}%`;

      function drawSwitch() {
        const extra = [data?.overview?.budget_currency, ...(data?.categories ?? []).map((c) => c.limit_currency)];
        const box = root.querySelector('#lim-cur');
        box.innerHTML = `<span class="muted-label">Показывать и вводить в</span>${currencySwitch(cur, extra)}`;
        box.querySelectorAll('[data-cur]').forEach((b) => b.addEventListener('click', () => {
          if (b.dataset.cur === cur) return;
          if (!navigator.onLine) { alert('Нет сети. Пересчёт в другую валюту — только онлайн.'); return; }
          cur = b.dataset.cur;
          prefs.homeCurrency = cur;      // главная откроется в той же валюте
          editing = null;
          drawEditor();
          load();
        }));
      }

      function drawBody() {
        drawSwitch();
        const body = root.querySelector('#lim-body');
        if (!data) {
          body.innerHTML = `<section class="card"><p class="${error ? 'bad' : 'muted'}">${esc(error
            ?? (navigator.onLine ? 'Загружаю…' : 'Нет сохранённых лимитов в этой валюте — откройте с интернетом.'))}</p></section>`;
          return;
        }
        const o = data.overview;
        const withLimit = data.categories.filter((c) => c.limit_native != null)
          .sort((a, b) => Number(b.limit_pct ?? 0) - Number(a.limit_pct ?? 0));
        const total = data.categories.length;
        const nativeBudget = o.budget_currency && o.budget_currency !== cur
          ? ` · задан ${money(o.budget_native, o.budget_currency, { whole: true })}` : '';

        const monthCard = o.budget == null ? `
          <button type="button" class="card lim-card lim-empty" data-edit="budget">
            <div class="limit-top"><b>Весь месяц</b><span>${money(o.expense, cur, { whole: true })}</span></div>
            <div class="muted-label">Бюджет не задан — нажмите, чтобы задать</div>
          </button>` : `
          <button type="button" class="card lim-card" data-edit="budget">
            <div class="limit-top"><b>Весь месяц</b><span><b>${money(o.expense, cur, { whole: true })}</b> из ${money(o.budget, cur, { whole: true })}</span></div>
            <div class="bar ${barClass(o.budget_pct)}"><i style="width:${Math.min(100, o.budget_pct ?? 0)}%"></i></div>
            <div class="limit-note ${barClass(o.budget_pct)}">${o.budget_left >= 0
              ? `Осталось ${money(o.budget_left, cur, { whole: true })}` : `Сверх бюджета на ${money(-o.budget_left, cur, { whole: true })}`} · ${pctText(o.budget_pct)}${nativeBudget}</div>
          </button>`;

        const rows = withLimit.map((c) => limitRowHtml(c, cur, { tag: 'button', attrs: `type="button" data-edit="${c.category_id}"` })).join('');

        body.innerHTML = `
          ${fromCache ? '<p class="muted center">Сохранённые данные — без сети</p>' : ''}
          ${monthCard}
          <div class="group-head"><span>По категориям</span><span>${withLimit.length} из ${total}</span></div>
          ${withLimit.length ? `<section class="card card-list">${rows}</section>` : '<section class="card"><p class="muted">Лимитов на категории пока нет.</p></section>'}
          <button type="button" class="dashed-btn" data-edit="new">＋ Лимит на категорию</button>
          <p class="muted">Сумма лимитов не обязана совпадать с бюджетом месяца. Лимит действует каждый месяц, пока его не изменить.
            Каждая сумма хранится в той валюте, в которой её ввели; в другой валюте показывается по курсу.</p>`;

        body.querySelectorAll('[data-edit]').forEach((el) => el.addEventListener('click', () => {
          const key = el.dataset.edit;
          if (key === 'budget') {
            editing = { categoryId: null, name: 'Бюджет на весь месяц', current: o.budget, native: o.budget_native, nativeCur: o.budget_currency, avg3: null };
          } else if (key === 'new') {
            editing = { pick: true };
          } else {
            const c = data.categories.find((x) => x.category_id === key);
            editing = { categoryId: c.category_id, name: c.name, current: c.limit_amount, native: c.limit_native, nativeCur: c.limit_currency, avg3: c.avg3 };
          }
          drawEditor();
          window.scrollTo(0, 0);
        }));
      }

      function drawEditor() {
        const box = root.querySelector('#lim-editor');
        if (!editing) { box.innerHTML = ''; return; }
        const free = (data?.categories ?? []).filter((c) => c.limit_native == null).sort((a, b) => a.sort - b.sort);
        const chosen = editing.pick ? null : editing;
        // Сумма задана в другой валюте: подставляем её пересчёт в выбранную и предупреждаем,
        // что после «Сохранить» она будет храниться уже в выбранной валюте
        const otherCur = chosen?.native != null && chosen.nativeCur && chosen.nativeCur !== cur;
        box.innerHTML = `
          <section class="card lim-edit">
            ${editing.pick ? `
              <label class="field"><span class="muted-label">Категория</span>
                <select name="cat" class="field-select"><option value="">Выберите категорию</option>
                  ${free.map((c) => `<option value="${c.category_id}">${esc(c.name)}</option>`).join('')}</select></label>` : `
              <div class="limit-top"><b>${esc(chosen.name)}</b></div>`}
            <p class="muted" id="lim-avg">${chosen?.avg3 != null ? `В среднем за 3 месяца ${money(chosen.avg3, cur, { whole: true })}` : ''}</p>
            <label class="field"><span class="muted-label">${editing.categoryId === null && !editing.pick ? 'Бюджет месяца' : 'Лимит в месяц'}, ${esc(sym())}</span>
              <span class="amount-line"><span>${esc(sym())}</span><input name="amount" class="amount-input" inputmode="decimal" autocomplete="off" placeholder="0"
                value="${chosen?.current != null ? String(Math.round(chosen.current)) : ''}"></span></label>
            ${otherCur ? `<p class="muted">Сейчас задано ${money(chosen.native, chosen.nativeCur, { whole: true })}. После «Сохранить» сумма будет храниться в ${esc(sym())}.</p>` : ''}
            <p class="muted">Действует с ${esc(dayMonth(month))}; прошлые месяцы не меняются.</p>
            <p class="form-error" id="lim-error"></p>
            <div class="btn-row">
              <button type="button" class="btn-light" data-cancel>Отмена</button>
              <button type="button" class="btn-primary" data-save>Сохранить</button>
            </div>
            ${chosen?.native != null ? `<button type="button" class="btn-secondary" data-remove>${editing.categoryId === null ? 'Убрать бюджет' : 'Снять лимит'}</button>` : ''}
          </section>`;

        box.querySelector('[name=cat]')?.addEventListener('change', (e) => {
          const c = free.find((x) => x.category_id === e.target.value);
          box.querySelector('#lim-avg').textContent = c ? `В среднем за 3 месяца ${money(c.avg3, cur, { whole: true })}` : '';
        });
        box.querySelector('[data-cancel]').addEventListener('click', () => { editing = null; drawEditor(); });
        box.querySelector('[data-save]').addEventListener('click', () => {
          const categoryId = editing.pick ? box.querySelector('[name=cat]').value : editing.categoryId;
          const amount = parseAmount(box.querySelector('[name=amount]').value);
          if (editing.pick && !categoryId) { box.querySelector('#lim-error').textContent = 'Выберите категорию.'; return; }
          if (!(amount > 0)) { box.querySelector('#lim-error').textContent = `Сумма в ${sym()} больше нуля, например 5000.`; return; }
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
          await setBudget(categoryId, amount, month, cur);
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
          try { result = await loadLimits(month, todayIso(), cur); fromCache = false; } catch (e) { if (!isNetworkError(e)) error = e.message; }
        }
        if (!result) {
          const cached = await cachedLimits(month, cur);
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
