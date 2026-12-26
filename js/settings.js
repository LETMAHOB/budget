// Настройки (7.9): категории, порядок и архив счетов, экспорт в CSV, выход.
// Проверки и порядок — в базе (008_settings.sql: save_category, move_account, export_csv),
// здесь только формы и показ. Любые изменения — только онлайн (раздел 9 ТЗ).

import { esc } from './fmt.js';
import { svgIcon, iconTile, categoryColors, CATEGORY_ICONS } from './icons.js';
import { saveApartment, saveCategory, setCategoryArchived, restoreAccount, moveAccount, exportCsv, loadBalances } from './data.js';
import { accountIcon, subtitle } from './accounts.js';
import { todayIso } from './rates.js';
import { APP_VERSION } from './config.js';

const SPEND_TYPES = [
  ['mandatory', 'Обязательные'],
  ['extra', 'Дополнительные'],
  ['fun', 'Развлечение'],
  ['optional', 'Необязательные'],
];
const SYSTEM_NOTES = {
  bank_fee: 'в неё записываются комиссии из переводов',
  interest: 'в неё записываются проценты при «Поправить остаток»',
};

const offlineMsg = 'Нет сети. Настройки меняются только онлайн.';
const chevron = '<span class="set-chev">›</span>';

// ---------- главный экран настроек ----------

export function screenSettings(state) {
  const cats = (state.refs?.categories ?? []).filter((c) => !c.archived_at);
  const accs = state.refs?.accounts ?? [];
  const nExp = cats.filter((c) => c.kind === 'expense').length;
  const nInc = cats.filter((c) => c.kind === 'income').length;
  const nArch = accs.filter((a) => a.archived_at).length;

  return {
    hideNav: true,
    navActive: 'today',
    html: `
      <div class="topbar"><a href="#today" class="topbar-link">Готово</a><span class="topbar-title">Настройки</span><span></span></div>
      <section class="card card-list">
        <a class="set-row" href="#cats"><span>Категории</span><span class="muted-label">${nExp} расходов · ${nInc} доходов</span>${chevron}</a>
        <a class="set-row" href="#settings-accounts"><span>Счета: порядок и архив</span><span class="muted-label">${accs.length - nArch}${nArch ? ` · в архиве ${nArch}` : ''}</span>${chevron}</a>
        <a class="set-row" href="#apartments"><span>Квартиры</span><span class="muted-label">${state.refs?.apartments?.length ?? 0}</span>${chevron}</a>
      </section>

      <div class="group-head"><span>Экспорт</span></div>
      <section class="card">
        <p class="set-text">Все операции за всё время — файлом CSV для Excel или Power BI: разделитель «;», дробная часть через запятую, суммы в RUB и THB по курсу на дату операции.</p>
        <p class="form-error" id="exp-error"></p>
        <div id="exp-box"><button type="button" class="btn-light btn-wide" id="exp-make">Подготовить файл</button></div>
      </section>

      <div class="group-head"><span>Аккаунт</span></div>
      <section class="card card-list">
        <div class="set-row"><span>${esc(state.email ?? '')}</span><span class="muted-label">Версия ${esc(APP_VERSION)}</span></div>
      </section>
      <button type="button" class="btn-secondary" id="logout">Выйти</button>`,

    bind(root, ctx) {
      root.querySelector('#logout').addEventListener('click', () => {
        if (confirm('Выйти из аккаунта? Неотправленные операции останутся на телефоне и уйдут после входа.')) ctx.logout();
      });

      const box = root.querySelector('#exp-box');
      const err = root.querySelector('#exp-error');
      let file = null;

      // Шаг 1: забрать CSV из базы. Шаг 2 — отдельным касанием: iOS разрешает «Поделиться»
      // только прямо в ответ на нажатие, а после ожидания сети это разрешение может пропасть.
      root.querySelector('#exp-make').addEventListener('click', async (e) => {
        err.textContent = '';
        if (!navigator.onLine) { err.textContent = 'Нет сети. Экспорт берёт данные из базы — нужен интернет.'; return; }
        e.target.disabled = true;
        e.target.textContent = 'Готовлю…';
        try {
          const text = await exportCsv();
          const rows = Math.max(0, text.split('\r\n').length - 1);
          const name = `budget_${todayIso()}.csv`;
          // BOM в начале — чтобы Excel сразу понял, что файл в UTF-8 (иначе кириллица ломается)
          file = new File(['﻿' + text], name, { type: 'text/csv' });
          box.innerHTML = `
            <p class="set-text"><b>${esc(name)}</b> · ${rows} ${plural(rows, 'операция', 'операции', 'операций')} · ${Math.max(1, Math.round(file.size / 1024))} КБ</p>
            <button type="button" class="btn-primary" id="exp-share">Сохранить или отправить</button>`;
          box.querySelector('#exp-share').addEventListener('click', share);
        } catch (ex) {
          err.textContent = ex.message;
          e.target.disabled = false;
          e.target.textContent = 'Подготовить файл';
        }
      });

      async function share() {
        err.textContent = '';
        try {
          if (navigator.canShare?.({ files: [file] })) {
            // Системное меню iOS: «Сохранить в Файлы», Telegram, почта…
            await navigator.share({ files: [file], title: file.name });
          } else {
            const url = URL.createObjectURL(file);
            const a = document.createElement('a');
            a.href = url;
            a.download = file.name;
            document.body.append(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 30000);
          }
        } catch (ex) {
          if (ex.name !== 'AbortError') err.textContent = `Не получилось: ${ex.message}`;   // AbortError — закрыли меню
        }
      }
      return null;
    },
  };
}

// ---------- список категорий ----------

const catView = { kind: 'expense' };

export function screenCategories(state) {
  const all = state.refs?.categories ?? [];
  const kind = catView.kind;
  const active = all.filter((c) => c.kind === kind && !c.archived_at).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name));
  const archived = all.filter((c) => c.kind === kind && c.archived_at).sort((a, b) => a.name.localeCompare(b.name));

  const row = (c) => `
    <a class="cat-row${c.archived_at ? ' archived' : ''}" href="#cat/${c.id}">
      ${iconTile(c.icon, categoryColors(c))}
      <span class="cat-row-main"><span class="op-title">${esc(c.name)}</span>
        ${c.system_key ? '<span class="op-sub">служебная</span>' : ''}</span>
      ${chevron}
    </a>`;

  const groups = kind === 'expense'
    ? SPEND_TYPES.map(([t, label]) => [label, active.filter((c) => c.spend_type === t)])
    : [['Доходы', active]];

  return {
    hideNav: true,
    navActive: 'today',
    html: `
      <div class="topbar topbar-left"><a href="#settings" class="topbar-link">‹ Настройки</a><span class="topbar-title">Категории</span></div>
      <div class="seg seg-wide" id="cat-kind">
        <button type="button" class="seg-btn${kind === 'expense' ? ' active' : ''}" data-kind="expense">Расходы</button>
        <button type="button" class="seg-btn${kind === 'income' ? ' active' : ''}" data-kind="income">Доходы</button>
      </div>
      ${groups.map(([label, list]) => list.length ? `
        <div class="group-head"><span>${esc(label)}</span><span>${list.length}</span></div>
        <section class="card card-list">${list.map(row).join('')}</section>` : '').join('')}
      <a class="dashed-btn" href="#cat-new/${kind}">＋ Категория</a>
      ${archived.length ? `
        <div class="group-head"><span>В архиве</span><span>${archived.length}</span></div>
        <section class="card card-list">${archived.map(row).join('')}</section>` : ''}
      <p class="muted">Категория из архива не предлагается при вводе, но её операции остаются в ленте и отчётах.</p>`,

    bind(root, ctx) {
      root.querySelectorAll('[data-kind]').forEach((b) => b.addEventListener('click', () => {
        catView.kind = b.dataset.kind;
        ctx.render();
      }));
      return null;
    },
  };
}

// ---------- новая категория / изменить категорию ----------

export function screenCategory(state, { id = null, kind = 'expense' } = {}) {
  return {
    keep: true,          // фоновое обновление справочников не сбрасывает введённое
    hideNav: true,
    navActive: 'today',
    html: `
      <div class="topbar topbar-left"><a href="#cats" class="topbar-link">‹ Категории</a><span class="topbar-title" id="cat-title"></span></div>
      <div id="cat-form"><p class="muted">Загружаю…</p></div>`,

    bind(root, ctx) {
      const original = id ? ctx.state.refs?.categories.find((c) => c.id === id) : null;
      if (id && !original) {
        root.querySelector('#cat-form').innerHTML = '<section class="card"><p class="muted">Категория не найдена.</p></section>';
        return null;
      }
      const form = {
        kind: original?.kind ?? (kind === 'income' ? 'income' : 'expense'),
        name: original?.name ?? '',
        spend_type: original?.spend_type ?? (kind === 'income' ? null : 'optional'),
        icon: original?.icon ?? 'dots',
      };
      root.querySelector('#cat-title').textContent = original ? 'Категория' : (form.kind === 'income' ? 'Новый доход' : 'Новый расход');

      function draw() {
        const colors = categoryColors(form);
        const typeChanged = original && form.kind === 'expense' && form.spend_type !== original.spend_type;
        root.querySelector('#cat-form').innerHTML = `
          <section class="card">
            <div class="cat-preview">${iconTile(form.icon, colors)}<span class="op-title">${esc(form.name || 'Название')}</span></div>
            <label class="field"><span class="muted-label">Название</span>
              <input name="name" class="field-input" maxlength="40" autocomplete="off" value="${esc(form.name)}" placeholder="Например, Питомцы"></label>
          </section>

          ${form.kind === 'expense' ? `
            <div class="section-label">Тип расходов</div>
            <div class="type-grid">${SPEND_TYPES.map(([t, label]) => `
              <button type="button" class="type-btn${form.spend_type === t ? ' active' : ''}" data-type="${t}">
                <i style="background:${categoryColors({ kind: 'expense', spend_type: t }).fg}"></i>${esc(label)}</button>`).join('')}</div>
            ${typeChanged ? '<p class="note">Тип поменяется и у всех прошлых операций этой категории — отчёт «Типы расходов» пересчитается.</p>' : ''}` : ''}

          <div class="section-label">Иконка</div>
          <section class="card icon-grid">${CATEGORY_ICONS.map((n) => `
            <button type="button" class="icon-btn${n === form.icon ? ' active' : ''}" data-icon="${n}" aria-label="${n}"
              ${n === form.icon ? `style="background:${colors.bg};color:${colors.fg}"` : ''}>${svgIcon(n, 22)}</button>`).join('')}</section>

          <p class="form-error" id="cat-error"></p>
          <button type="button" class="btn-primary" id="cat-save">${original ? 'Сохранить' : 'Создать категорию'}</button>
          ${original?.system_key ? `<p class="muted center">Служебная категория: ${esc(SYSTEM_NOTES[original.system_key] ?? '')}, поэтому её нельзя убрать в архив.</p>`
            : original?.archived_at ? '<button type="button" class="btn-light btn-wide" id="cat-restore">Вернуть из архива</button>'
            : original ? '<button type="button" class="btn-secondary" id="cat-archive">Убрать в архив</button>' : ''}`;

        const nameInput = root.querySelector('[name=name]');
        nameInput.addEventListener('input', () => {
          form.name = nameInput.value;
          root.querySelector('.cat-preview .op-title').textContent = form.name || 'Название';
        });
        root.querySelectorAll('[data-type]').forEach((b) => b.addEventListener('click', () => { form.spend_type = b.dataset.type; draw(); }));
        root.querySelectorAll('[data-icon]').forEach((b) => b.addEventListener('click', () => { form.icon = b.dataset.icon; draw(); }));
        root.querySelector('#cat-save').addEventListener('click', save);
        root.querySelector('#cat-archive')?.addEventListener('click', () => archive(true));
        root.querySelector('#cat-restore')?.addEventListener('click', () => archive(false));
      }

      const fail = (msg) => { root.querySelector('#cat-error').textContent = msg; };

      async function save() {
        if (!navigator.onLine) { fail(offlineMsg); return; }
        if (!form.name.trim()) { fail('Введите название.'); return; }
        try {
          await saveCategory({ id, kind: form.kind, name: form.name, spendType: form.spend_type, icon: form.icon });
        } catch (e) { fail(e.message.replace(/^Категория: /, '')); return; }
        catView.kind = form.kind;
        location.hash = '#cats';
        ctx.dataChanged();
      }

      async function archive(on) {
        if (!navigator.onLine) { fail(offlineMsg); return; }
        if (on && !confirm(`Убрать «${original.name}» в архив? Её не будет в выборе при вводе. Операции останутся в ленте и отчётах, вернуть категорию можно в любой момент.`)) return;
        try { await setCategoryArchived(id, on); } catch (e) { fail(e.message); return; }
        location.hash = '#cats';
        ctx.dataChanged();
      }

      draw();
      return null;
    },
  };
}

// ---------- счета: порядок и архив ----------

export function screenSettingsAccounts(state) {
  const active = state.balances?.accounts ?? [];      // уже без архивных, по group_sort, sort
  const archived = (state.refs?.accounts ?? []).filter((a) => a.archived_at);

  // Группы как на экране «Счета»; стрелки двигают счёт только внутри группы
  const groups = [];
  for (const a of active) {
    const last = groups.at(-1);
    if (last && last.key === a.group_key) last.items.push(a);
    else groups.push({ key: a.group_key, name: a.group_name, items: [a] });
  }

  return {
    hideNav: true,
    navActive: 'today',
    html: `
      <div class="topbar topbar-left"><a href="#settings" class="topbar-link">‹ Настройки</a><span class="topbar-title">Счета</span></div>
      <p class="muted">Стрелки меняют порядок внутри группы. Группы идут всегда в одном порядке: Наличные, Баты, Юани, Доллары, Рубли… Накопления.</p>
      ${active.length ? groups.map((g) => `
        <div class="group-head"><span>${esc(g.name)}</span></div>
        <section class="card card-list">${g.items.map((a, i) => `
          <div class="acc-row">${accountIcon(a.currency)}
            <div class="acc-main"><div class="acc-name">${esc(a.name)}</div><div class="acc-sub">${esc(subtitle(a))}</div></div>
            <div class="move-btns">
              <button type="button" class="move-btn" data-move="${a.account_id}" data-dir="-1" aria-label="Выше"${i === 0 ? ' disabled' : ''}>${svgIcon('up', 20)}</button>
              <button type="button" class="move-btn down" data-move="${a.account_id}" data-dir="1" aria-label="Ниже"${i === g.items.length - 1 ? ' disabled' : ''}>${svgIcon('up', 20)}</button>
            </div>
          </div>`).join('')}</section>`).join('')
        : '<section class="card"><p class="muted">Нет сохранённых счетов — откройте с интернетом.</p></section>'}
      <p class="form-error" id="acc-error"></p>
      <div class="group-head"><span>В архиве</span><span>${archived.length}</span></div>
      ${archived.length ? `<section class="card card-list">${archived.map((a) => `
        <div class="acc-row archived">${accountIcon(a.currency)}
          <div class="acc-main"><div class="acc-name">${esc(a.name)}</div><div class="acc-sub">${esc(subtitle(a))}</div></div>
          <button type="button" class="mini-chip" data-restore="${a.id}">Вернуть</button>
        </div>`).join('')}</section>` : '<section class="card"><p class="muted">Архивных счетов нет. Убрать счёт в архив можно на его экране, если остаток — ноль.</p></section>'}`,

    bind(root, ctx) {
      const fail = (msg) => { root.querySelector('#acc-error').textContent = msg; };
      let busy = false;

      root.querySelectorAll('[data-move]').forEach((b) => b.addEventListener('click', async () => {
        if (busy) return;
        if (!navigator.onLine) { fail(offlineMsg); return; }
        busy = true;
        root.querySelectorAll('[data-move]').forEach((x) => { x.disabled = true; });
        try {
          await moveAccount(b.dataset.move, Number(b.dataset.dir));
          ctx.state.balances = await loadBalances();   // сразу новый порядок на экране
        } catch (e) { fail(e.message); }
        busy = false;
        ctx.render();
        ctx.refresh();                                    // справочник счетов — для выбора при вводе
      }));

      root.querySelectorAll('[data-restore]').forEach((b) => b.addEventListener('click', async () => {
        if (!navigator.onLine) { fail(offlineMsg); return; }
        try { await restoreAccount(b.dataset.restore); } catch (e) { fail(e.message); return; }
        ctx.dataChanged();
      }));
      return null;
    },
  };
}

function plural(n, one, few, many) {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

export function screenApartments(state) {
  return {
    keep: true, hideNav: true,
    html: `<div class="topbar topbar-left"><a href="#settings" class="topbar-link">‹ Настройки</a><span class="topbar-title">Квартиры</span></div>
      <section class="card" id="flat-list"></section>
      <form id="flat-form">
        <label class="card" style="display:block">Название квартиры
          <input class="field-input" name="flat" required maxlength="40" placeholder="Например, Ленина">
        </label>
        <p class="bad" role="alert"></p>
        <button class="btn-primary">Добавить квартиру</button>
        <button type="reset" class="btn-secondary" hidden>Отмена</button>
      </form>`,
    bind(root, ctx) {
      const form = root.querySelector('#flat-form');
      const list = root.querySelector('#flat-list');
      const input = form.elements.flat;
      const save = form.querySelector('.btn-primary');
      const cancel = form.querySelector('[type=reset]');
      const error = form.querySelector('p');
      let id = null;
      function draw() {
        const flats = state.refs?.apartments ?? [];
        list.innerHTML = flats.map(a => `<div class="set-row"><span>${esc(a.name)}</span>
          <button class="topbar-link" data-flat="${a.id}">Изменить</button></div>`).join('') ||
          '<span class="muted">Добавь квартиру, чтобы видеть её доходы и расходы.</span>';
        list.querySelectorAll('button').forEach(b => b.onclick = () => {
          if (save.disabled) return;
          id = b.dataset.flat;
          input.value = flats.find(a => a.id === id).name;
          save.textContent = 'Сохранить название';
          cancel.hidden = false;
          input.focus();
        });
      }
      form.onreset = () => {
        id = null;
        cancel.hidden = true;
        save.textContent = 'Добавить квартиру';
        error.textContent = '';
      };
      form.onsubmit = async e => {
        e.preventDefault();
        if (save.disabled) return;
        const name = input.value.trim();
        if (!navigator.onLine || !name) {
          error.textContent = name ? offlineMsg : 'Введите название.';
          return;
        }
        save.disabled = input.disabled = cancel.disabled = true;
        try {
          const row = await saveApartment(id, name);
          if (state.refs) state.refs.apartments = [...(state.refs.apartments ?? []).filter(a => a.id !== row.id), row];
          form.reset();
          draw();
          ctx.refresh();
        } catch (err) { error.textContent = err.message; }
        finally { save.disabled = input.disabled = cancel.disabled = false; }
      };
      draw();
      return { update: draw };
    },
  };
}
