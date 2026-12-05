// Справочники: счета, категории, бюджеты и лимиты.
// Загружаются из базы при открытии и сохраняются на телефоне для показа без сети.

import { supabase } from './supabase.js';
import { cacheGet, cacheSet } from './db.js';

function check({ data, error }, what) {
  if (error) throw new Error(`${what}: ${error.message}`);
  return data;
}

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
