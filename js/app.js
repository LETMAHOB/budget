// Приложение: вход, нижнее меню, экраны, загрузка справочников, курсов и остатков.
// Экраны наполняются по этапам ТЗ; ещё не готовые — заглушки.

import { supabase, isNetworkError } from './supabase.js';
import { APP_VERSION } from './config.js';
import { loadRefs, cachedRefs, loadBalances, cachedBalances } from './data.js';
import { syncRates } from './rates.js';
import { cacheClear } from './db.js';
import { esc } from './fmt.js';
import { screenAccounts, screenNewAccount, screenAccount } from './accounts.js';
import { screenTransfer } from './transfer.js';
import { screenFeed } from './feed.js';
import { screenOperation } from './operation.js';
import { flushQueue, pendingOps } from './queue.js';

const root = document.getElementById('root');

const state = {
  signedIn: false,     // пока false, экраны приложения не рисуются (форма входа не перекрывается)
  email: null,
  refs: null,          // { accounts, categories, budgets, loadedAt }
  refsFrom: null,      // 'сеть' | 'кэш'
  refsError: null,
  offlineRefs: false,  // база не ответила по сети — показываем сохранённое без красной ошибки
  rates: null,         // { loaded, lastDate }
  ratesError: null,
  ratesBusy: false,
  ratesOffline: false, // ошибка курсов — из-за связи (оранжевым), а не поломка (красным)
  balances: null,      // { accounts: v_balances, groups: v_balance_groups, loadedAt }
  pendingCount: 0,     // операций в очереди на отправку
};

// ---------- утилиты ----------

const fmtDateLong = (d) => new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' }).format(d);
const fmtTime = (iso) => new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

// Иконки меню — линии, как в макетах
const ICONS = {
  today:    '<path d="M4 11.5 12 5l8 6.5V20a1 1 0 0 1-1 1h-5v-6h-4v6H5a1 1 0 0 1-1-1z"/>',
  feed:     '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
  plus:     '<path d="M12 5v14M5 12h14"/>',
  reports:  '<path d="M5 20V10M12 20V4M19 20v-7"/>',
  accounts: '<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18M16 14.5h2"/>',
};
const icon = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

// ---------- вход ----------

function showLogin(message = '') {
  state.signedIn = false;
  root.innerHTML = `
    <main class="login">
      <img class="login-logo" src="icons/icon-192.png" alt="">
      <h1>Бюджет</h1>
      <form id="login-form" autocomplete="on">
        <label>Email<input name="email" type="email" autocomplete="username" required></label>
        <label>Пароль<input name="password" type="password" autocomplete="current-password" required></label>
        <p class="login-error" id="login-error">${esc(message)}</p>
        <button type="submit" class="btn-primary">Войти</button>
      </form>
    </main>`;

  const form = document.getElementById('login-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errorEl = document.getElementById('login-error');
    const button = form.querySelector('button');
    if (!navigator.onLine) {
      errorEl.textContent = 'Нет сети. Для первого входа нужен интернет.';
      return;
    }
    button.disabled = true;
    button.textContent = 'Вхожу…';
    errorEl.textContent = '';
    const { error } = await supabase.auth.signInWithPassword({
      email: form.email.value.trim(),
      password: form.password.value,
    });
    if (error) {
      errorEl.textContent = /invalid login credentials/i.test(error.message)
        ? 'Неверный email или пароль.'
        : `Не удалось войти: ${error.message}`;
      button.disabled = false;
      button.textContent = 'Войти';
      return;
    }
    startApp();
  });
}

async function logout() {
  await supabase.auth.signOut();
  await cacheClear();
  Object.assign(state, { signedIn: false, email: null, refs: null, refsFrom: null, refsError: null, offlineRefs: false, rates: null, ratesError: null, ratesBusy: false, balances: null });
  location.hash = '';
  shownRoute = null;
  showLogin();
}

// ---------- экраны ----------

function screenToday() {
  const r = state.refs;
  const expense = r?.categories.filter((c) => c.kind === 'expense').length ?? 0;
  const income = r?.categories.filter((c) => c.kind === 'income').length ?? 0;

  let ratesLine;
  if (state.ratesBusy) ratesLine = 'загружаю…';
  else if (state.ratesError) ratesLine = `<span class="${state.ratesOffline ? 'warn' : 'bad'}">${esc(state.ratesError)}</span>`;
  else if (state.offlineRefs) ratesLine = 'нет связи';
  else if (state.rates) ratesLine = `последняя дата ${esc(state.rates.lastDate ?? '—')}, загружено сейчас: ${state.rates.loaded}`;
  else ratesLine = navigator.onLine ? '—' : 'нет сети';

  let refsLine;
  if (state.refsError) refsLine = `<span class="bad">${esc(state.refsError)}</span>`;
  else if (!r) refsLine = state.offlineRefs ? '<span class="warn">нет связи с базой</span>' : 'загружаю…';
  else refsLine = `${state.refsFrom === 'сеть' ? 'из базы' : 'сохранённые на телефоне'}, ${esc(fmtTime(r.loadedAt))}`
    + (state.offlineRefs ? ' <span class="warn">(сейчас нет связи с базой)</span>' : '');

  return `
    <header class="screen-head">
      <p class="screen-date">${esc(fmtDateLong(new Date()))}</p>
      <h1>Сегодня</h1>
    </header>
    <section class="card">
      <h2>Каркас работает</h2>
      <dl class="diag">
        <dt>Версия</dt><dd>${esc(APP_VERSION)}</dd>
        <dt>Вход</dt><dd>${esc(state.email ?? '—')}</dd>
        <dt>Сеть</dt><dd>${navigator.onLine ? 'есть' : '<span class="warn">нет</span>'}</dd>
        <dt>Режим</dt><dd>${matchMedia('(display-mode: standalone)').matches || navigator.standalone ? 'с экрана «Домой»' : 'в браузере'}</dd>
        <dt>Справочники</dt><dd>${refsLine}</dd>
        <dt>Категорий</dt><dd>${r ? `${r.categories.length} (расходы ${expense}, доходы ${income})` : '—'}</dd>
        <dt>Счетов</dt><dd>${r ? r.accounts.length : '—'}</dd>
        <dt>Лимитов</dt><dd>${r ? r.budgets.length : '—'}</dd>
        <dt>Курсы</dt><dd>${ratesLine}</dd>
        <dt>Не отправлено</dt><dd>${state.pendingCount ? `<span class="warn">${state.pendingCount}</span>` : '0'}</dd>
      </dl>
      <p class="muted">Главная с бюджетом и лимитами появится на этапе 5. Счета — на вкладке «Счета».</p>
    </section>
    <button class="btn-secondary" id="logout">Выйти</button>`;
}

const placeholder = (title, text) => `
  <header class="screen-head"><h1>${esc(title)}</h1></header>
  <section class="card"><p class="muted">${esc(text)}</p></section>`;

// Экран возвращает HTML-строку или объект { html, bind, keep, hideNav, navActive }:
//   bind(root, ctx) — навесить обработчики после отрисовки
//   keep — не перерисовывать при фоновых обновлениях (формы: введённое не пропадает)
//   hideNav — без нижнего меню (полноэкранные формы)
const SCREENS = {
  today:         screenToday,
  feed:          () => screenFeed(state),
  new:           () => screenOperation(state),
  edit:          (id) => screenOperation(state, { id }),
  reports:       () => placeholder('Отчёты', 'Отчёты появятся на этапе 5.'),
  accounts:      () => screenAccounts(state),
  'account-new': () => screenNewAccount(),
  account:         (id) => screenAccount(state, id),
  transfer:        (id) => screenTransfer(state, { id: id || null }),
  'transfer-from': (accId) => screenTransfer(state, { fromId: accId }),
};

const NAV = [
  ['today', 'Сегодня'],
  ['feed', 'Лента'],
  ['new', ''],
  ['reports', 'Отчёты'],
  ['accounts', 'Счета'],
];

// #edit/<id> → маршрут 'edit' с параметром id
function currentRoute() {
  const [r, param] = location.hash.slice(1).split('/');
  return SCREENS[r] ? { route: r, param, key: location.hash } : { route: 'today', param: undefined, key: '#today' };
}

let shownRoute = null;
let shownKeep = false;
let currentView = null;   // то, что вернул bind экрана: { update, destroy }

function render() {
  if (!state.signedIn) return;   // догрузка могла закончиться уже после выхода
  const { route, param, key } = currentRoute();
  const offline = navigator.onLine ? '' : '<div class="offline">Нет сети — показаны сохранённые данные</div>';

  // Открытая форма или лента: обновляем полосу «нет сети» и даём экрану обновиться самому,
  // целиком не перерисовываем — введённое и поиск не пропадают
  if (key === shownRoute && shownKeep) {
    const banner = root.querySelector('#banner');
    if (banner) banner.innerHTML = offline;
    currentView?.update?.();
    return;
  }

  currentView?.destroy?.();
  currentView = null;
  const raw = SCREENS[route](param);
  const screen = typeof raw === 'string' ? { html: raw } : raw;
  const active = screen.navActive ?? route;

  root.innerHTML = `
    <div id="banner">${offline}</div>
    <main class="screen${screen.hideNav ? ' no-nav' : ''}">${screen.html}</main>
    ${screen.hideNav ? '' : `<nav class="tabbar">
      ${NAV.map(([id, label]) => id === 'new'
        ? `<a href="#new" class="tab-plus${active === 'new' ? ' active' : ''}" aria-label="Новая операция">${icon('plus')}</a>`
        : `<a href="#${id}" class="tab${active === id ? ' active' : ''}">${icon(id)}<span>${label}</span></a>`).join('')}
    </nav>`}`;

  shownRoute = key;
  shownKeep = !!screen.keep;
  document.getElementById('logout')?.addEventListener('click', logout);
  currentView = screen.bind?.(root, { state, render, refresh, dataChanged }) ?? null;
}

function onRouteChange() {
  shownRoute = null;   // переход на другой экран — рисуем заново
  window.scrollTo(0, 0);
  render();
}

// ---------- запуск ----------

// Данные изменились (новая операция, правка, удаление): отправить очередь, обновить ленту и остатки
async function dataChanged() {
  state.pendingCount = (await pendingOps()).length;
  render();
  if (navigator.onLine) await flushQueue();
  state.pendingCount = (await pendingOps()).length;
  window.dispatchEvent(new Event('budget:data'));
  refresh();
}

let refreshing = false;
let refreshAgain = false;

async function refresh() {
  // iOS при переключении сети шлёт события online/offline пачкой — одна загрузка за раз;
  // если просили обновить во время загрузки (например, после нового счёта) — повторяем после неё
  if (refreshing) { refreshAgain = true; return; }
  if (!navigator.onLine || !state.signedIn) return;
  refreshing = true;
  try {
    // Сначала отправляем очередь — тогда остатки и лента ниже уже с новыми операциями
    const { sent } = await flushQueue();
    state.pendingCount = (await pendingOps()).length;
    if (sent) window.dispatchEvent(new Event('budget:data'));

    try {
      state.refs = await loadRefs();
      state.refsFrom = 'сеть';
      state.refsError = null;
      state.offlineRefs = false;
    } catch (e) {
      if (isNetworkError(e)) state.offlineRefs = true;   // нет связи — работаем на сохранённом
      else state.refsError = e.message;
      render();
      return;                                           // без справочников курсы не трогаем
    }

    state.ratesBusy = true;
    render();
    try {
      state.rates = await syncRates(state.refs?.accounts ?? []);
      state.ratesError = null;
      state.ratesOffline = false;
    } catch (e) {
      // база ответила, а источник курсов нет — это не поломка: rate_on возьмёт последний курс
      state.ratesOffline = isNetworkError(e);
      state.ratesError = state.ratesOffline ? 'нет связи с источником курсов, взят последний известный' : e.message;
    }
    state.ratesBusy = false;
    render();

    // Остатки — после курсов: эквиваленты в ₽/฿/$/¥ считаются по свежему курсу
    try {
      state.balances = await loadBalances();
    } catch (e) {
      if (!isNetworkError(e)) state.refsError = e.message;
    }
    render();
  } finally {
    refreshing = false;
    if (refreshAgain) { refreshAgain = false; refresh(); }
  }
}

let started = false;

async function startApp() {
  const { data } = await supabase.auth.getSession();
  state.email = data.session?.user?.email ?? null;
  state.signedIn = true;

  // Сначала показываем сохранённое на телефоне — экран появляется сразу, даже без сети
  const cached = await cachedRefs();
  if (cached) {
    state.refs = cached;
    state.refsFrom = 'кэш';
  }
  state.balances = (await cachedBalances()) ?? null;
  state.pendingCount = (await pendingOps()).length;
  render();

  if (!started) {
    started = true;
    window.addEventListener('hashchange', onRouteChange);
    window.addEventListener('offline', render);
    window.addEventListener('online', refresh);
  }
  refresh();
}

async function boot() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('Service worker:', e));
  }

  supabase.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT') showLogin('Сессия завершена. Войдите снова.');
  });

  const { data } = await supabase.auth.getSession();
  if (data.session) startApp();
  else showLogin();
}

boot().catch((e) => {
  root.innerHTML = `<main class="screen"><section class="card"><h2>Ошибка запуска</h2><p class="bad">${esc(e.message)}</p></section></main>`;
});
