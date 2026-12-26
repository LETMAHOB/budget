// Данные из базы: справочники и остатки.
// Загружаются при открытии и сохраняются на телефоне для показа без сети.

import { supabase } from './supabase.js';
import { cacheGet, cacheSet } from './db.js';

function check({ data, error }, what) {
  if (error) throw new Error(`${what}: ${error.message}`);
  return data;
}

// ---------- справочники: счета, категории, бюджеты и лимиты ----------

async function fetchCategories() {
  return check(await supabase.from('categories').select('*').order('sort').order('name'), 'Категории');
}

export async function loadRefs() {
  const [accounts, budgets, apartments] = await Promise.all([
    supabase.from('accounts').select('*').order('sort').order('name').then((r) => check(r, 'Счета')),
    supabase.from('budgets').select('*').order('valid_from').then((r) => check(r, 'Лимиты')),
    supabase.from('apartments').select('id,name').order('name').then(r => check(r, 'Квартиры')),
  ]);

  let categories = await fetchCategories();

  // Первый вход: категорий нет — создаём стартовый набор (функция в базе, раздел 8 ТЗ)
  if (categories.length === 0) {
    check(await supabase.rpc('create_default_categories'), 'Стартовые категории');
    categories = await fetchCategories();
  }

  // Для экрана ввода: частота категорий, последние курсы (подсказка «≈ ₽…» без сети), месяцы с операциями
  const [usage, rates, months] = await Promise.all([
    supabase.from('v_category_usage').select('category_id, uses_60d, last_used').then((r) => check(r, 'Частота категорий')),
    supabase.from('rates').select('rate_date, currency, rub_per_unit').order('rate_date', { ascending: false }).limit(60)
      .then((r) => check(r, 'Курсы')),
    supabase.from('v_month_summary').select('month').order('month', { ascending: false }).then((r) => check(r, 'Месяцы')),
  ]);

  // Последний известный курс каждой валюты: строки уже отсортированы по дате, берём первую
  const latestRates = {};
  for (const r of rates) if (!(r.currency in latestRates)) latestRates[r.currency] = { rate: Number(r.rub_per_unit), date: r.rate_date };

  const refs = {
    accounts, categories, budgets, usage, latestRates, apartments,
    months: months.map((m) => m.month),
    loadedAt: new Date().toISOString(),
  };
  await cacheSet('refs', refs);
  return refs;
}

export const cachedRefs = () => cacheGet('refs');

// ---------- остатки (считаются во views v_balances и v_balance_groups) ----------

export async function loadBalances() {
  const [accounts, groups] = await Promise.all([
    supabase.from('v_balances').select('*').is('archived_at', null)
      .order('group_sort').order('sort').order('name').then((r) => check(r, 'Остатки')),
    supabase.from('v_balance_groups').select('*').order('group_sort').then((r) => check(r, 'Группы счетов')),
  ]);
  const balances = { accounts, groups, loadedAt: new Date().toISOString() };
  await cacheSet('balances', balances);
  return balances;
}

export const cachedBalances = () => cacheGet('balances');

// ---------- новый счёт (функция create_account: счёт + начальный остаток одной транзакцией) ----------

export async function createAccount({ name, currency, kind, opening, date }) {
  const { data, error } = await supabase.rpc('create_account', {
    p_name: name,
    p_currency: currency,
    p_kind: kind,
    p_opening: opening,
    p_date: date,
  });
  if (error) throw new Error(error.message);
  return data;
}

// ---------- лента (функция feed: операции месяца, итоги по дням и за месяц) ----------

// Ключ кэша — месяц и валюта без фильтров: такие ленты сохраняются для показа без сети
const feedKey = (month, currency) => `feed2:${month.slice(0, 7)}:${currency}`;

export async function loadFeed({ month, account = null, category = null, search = '', currency = 'RUB', cache = true }) {
  // Пустой фильтр — null, а не '': пустую строку база не может прочитать как id (uuid)
  const data = check(await supabase.rpc('feed', {
    p_month: month, p_account: account || null, p_category: category || null, p_search: search || null, p_currency: currency,
  }), 'Лента');
  const result = { ...data, loadedAt: new Date().toISOString() };
  if (cache && !account && !category && !search) await cacheSet(feedKey(month, currency), result);
  return result;
}

export const cachedFeed = (month, currency) => cacheGet(feedKey(month, currency));

// ---------- одна операция: изменить и удалить (только онлайн, раздел 9 ТЗ) ----------

export async function loadOp(id) {
  // Из таблицы, а не из v_ops: нужен amount_acc как введён (во view он уже дополнен расчётом)
  const rows = check(await supabase.from('operations').select('*').eq('id', id).limit(1), 'Операция');
  return rows[0] ?? null;
}

export async function updateOp(id, fields) {
  check(await supabase.from('operations').update(fields).eq('id', id), 'Изменение');
}

export async function deleteOp(id) {
  check(await supabase.from('operations').delete().eq('id', id), 'Удаление');
}

// ---------- счёт: история, «Поправить остаток», архив (этап 4б) ----------

export async function loadAccountHistory(id) {
  const rows = check(await supabase.from('v_ops').select('*')
    .or(`account_id.eq.${id},to_account_id.eq.${id}`)
    .order('op_date', { ascending: false }).order('created_at', { ascending: false })
    .limit(200), 'История счёта');
  await cacheSet(`acc:${id}`, rows);
  return rows;
}

export const cachedAccountHistory = (id) => cacheGet(`acc:${id}`);

// Разницу с остатком в приложении считает база (функция adjust_balance) и возвращает её
export async function adjustBalance(id, actual, date, asInterest) {
  const { data, error } = await supabase.rpc('adjust_balance', {
    p_account: id, p_actual: actual, p_date: date, p_as_interest: asInterest,
  });
  if (error) throw new Error(error.message);
  return Number(data);
}

export async function archiveAccount(id) {
  const { error } = await supabase.rpc('archive_account', { p_account: id });
  if (error) throw new Error(error.message);
}

// ---------- главная, лимиты, отчёты (этап 5; расчёты — функции в базе, 006_reports.sql) ----------

// Главная: currency = null — валюта бюджета текущего месяца (её выбирает база)
export async function loadHome(today, currency = null) {
  const data = check(await supabase.rpc('home', { p_currency: currency, p_today: today }), 'Главная');
  const result = { ...data, loadedAt: new Date().toISOString() };
  await cacheSet('home', result);
  return result;
}

export const cachedHome = () => cacheGet('home');

export async function loadLimits(month, today, currency) {
  const [categories, overview] = await Promise.all([
    supabase.rpc('month_categories', { p_month: month, p_currency: currency, p_today: today }).then((r) => check(r, 'Лимиты')),
    supabase.rpc('month_overview', { p_month: month, p_currency: currency, p_today: today }).then((r) => check(r, 'Бюджет')),
  ]);
  const result = { categories, overview, currency, loadedAt: new Date().toISOString() };
  await cacheSet(`limits:${month.slice(0, 7)}:${currency}`, result);
  return result;
}

export const cachedLimits = (month, currency) => cacheGet(`limits:${month.slice(0, 7)}:${currency}`);

// p_category = null — бюджет месяца; amount = null — снять; сумма — в валюте currency
export async function setBudget(categoryId, amount, month, currency) {
  const { error } = await supabase.rpc('set_budget', { p_category: categoryId, p_amount: amount, p_month: month, p_currency: currency });
  if (error) throw new Error(error.message);
}

export async function loadReport(month, currency, today) {
  const [report, categories] = await Promise.all([
    supabase.rpc('report', { p_month: month, p_currency: currency, p_today: today }).then((r) => check(r, 'Отчёт')),
    supabase.rpc('month_categories', { p_month: month, p_currency: currency, p_today: today }).then((r) => check(r, 'Категории')),
  ]);
  const result = { ...report, categories, loadedAt: new Date().toISOString() };
  await cacheSet(`report:${month.slice(0, 7)}:${currency}`, result);
  return result;
}

export const cachedReport = (month, currency) => cacheGet(`report:${month.slice(0, 7)}:${currency}`);

// ---------- настройки и экспорт (этап 6, 008_settings.sql) ----------

// id = null — новая категория; проверки (пустое имя, дубль, тип расходов) — в базе
export async function saveCategory({ id = null, kind, name, spendType, icon }) {
  return check(await supabase.rpc('save_category', {
    p_id: id, p_kind: kind, p_name: name, p_spend_type: spendType ?? null, p_icon: icon ?? null,
  }), 'Категория');
}

// Архив и возврат: служебные категории база архивировать не даст (триггер categories_protect)
export async function setCategoryArchived(id, archived) {
  check(await supabase.from('categories').update({ archived_at: archived ? new Date().toISOString() : null }).eq('id', id), 'Категория');
}

// Вернуть счёт из архива (архивирует — archiveAccount: только с нулевым остатком)
export async function restoreAccount(id) {
  check(await supabase.from('accounts').update({ archived_at: null }).eq('id', id), 'Счёт');
}

// dir = -1 — выше, 1 — ниже (внутри группы на экране «Счета»)
export async function moveAccount(id, dir) {
  check(await supabase.rpc('move_account', { p_account: id, p_dir: dir }), 'Порядок счетов');
}

// Все операции одним CSV-текстом — собирает база (export_csv)
export async function exportCsv() {
  return check(await supabase.rpc('export_csv'), 'Экспорт');
}

export async function saveApartment(id, name) {
  const table = supabase.from('apartments');
  const query = id ? table.update({ name }).eq('id', id) : table.insert({ name });
  const result = await query.select('id,name').single();
  if (result.error?.code === '23505') throw new Error('Такое название уже есть.');
  return check(result, 'Квартира');
}

// Вклады загружаются отдельно от основных справочников.
export async function loadDeposits() {
  return check(await supabase.from('deposits').select('id,bank,amount,rate,opened_on,term,unit,archived'), 'Вклады');
}

export async function saveDeposit(id, fields, create = false) {
  const table = supabase.from('deposits');
  const query = create ? table.insert({id, ...fields}) : table.update(fields).eq('id', id);
  return check(await query.select('id,bank,amount,rate,opened_on,term,unit,archived').single(), 'Вклад');
}

// Регулярные платежи. Расходы создаёт только задание базы данных.
export async function loadRecurring() {
  return check(await supabase.from('v_recurring_payments').select('*').order('next_due').order('created_at'), 'Платежи');
}

export async function saveRecurring(id, fields, create) {
  const table = supabase.from('recurring_payments');
  const query = create ? table.insert({ id, ...fields }) : table.update(fields).eq('id', id);
  return check(await query.select('id').single(), 'Платёж');
}
