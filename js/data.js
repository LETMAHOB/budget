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
  const [accounts, budgets] = await Promise.all([
    supabase.from('accounts').select('*').order('sort').order('name').then((r) => check(r, 'Счета')),
    supabase.from('budgets').select('*').order('valid_from').then((r) => check(r, 'Лимиты')),
  ]);

  let categories = await fetchCategories();

  // Первый вход: категорий нет — создаём стартовый набор (функция в базе, раздел 8 ТЗ)
  if (categories.length === 0) {
    check(await supabase.rpc('create_default_categories'), 'Стартовые категории');
    categories = await fetchCategories();
  }

  const refs = { accounts, categories, budgets, loadedAt: new Date().toISOString() };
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
