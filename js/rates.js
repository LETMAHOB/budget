// Догрузка курсов валют в таблицу rates (раздел 6 ТЗ).
// Смотрим, какие даты уже есть в базе, и догружаем недостающие дни до сегодня.
// Расчётов здесь нет: только перевод формата источника в формат таблицы (1 / значение).

import { supabase } from './supabase.js';
import { RATES_SOURCES, BASE_RATE_CURRENCIES, RATES_MAX_DAYS_PER_RUN } from './config.js';

// Дата телефона в формате ГГГГ-ММ-ДД (локальная, не UTC)
export const todayIso = () => new Date().toLocaleDateString('sv-SE');

function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function datesBetween(from, to) {
  const out = [];
  for (let d = from; d <= to && out.length < RATES_MAX_DAYS_PER_RUN; d = addDays(d, 1)) out.push(d);
  return out;
}

async function fetchWithTimeout(url, ms = 10000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
  } finally {
    clearTimeout(timer);
  }
}

// Курсы за одну дату. null — за эту дату курса ещё нет (источник ответил 404).
async function fetchDay(date) {
  let lastError;
  for (const source of RATES_SOURCES) {
    try {
      const r = await fetchWithTimeout(source(date));
      if (r.status === 404) return null;
      if (r.ok) return await r.json();
      lastError = new Error(`ответ ${r.status}`);
    } catch (e) {
      lastError = e;
    }
  }
  throw new Error(`Источник курсов недоступен: ${lastError?.message ?? 'нет ответа'}`);
}

// Ответ источника → строки таблицы rates: рублей за 1 единицу валюты
function toRows(json, currencies) {
  const rows = [];
  for (const code of currencies) {
    const perRub = json?.rub?.[code.toLowerCase()];
    if (perRub > 0) rows.push({ rate_date: json.date, currency: code, rub_per_unit: Number((1 / perRub).toFixed(6)) });
  }
  return rows;
}

async function firstValue(table, column, ascending) {
  const { data, error } = await supabase.from(table).select(column).order(column, { ascending }).limit(1);
  if (error) throw new Error(`${table}: ${error.message}`);
  return data[0]?.[column] ?? null;
}

// Возвращает { loaded: сколько строк записано, lastDate: последняя дата курса в базе }
export async function syncRates(accounts = []) {
  const currencies = [...new Set([...BASE_RATE_CURRENCIES, ...accounts.map((a) => a.currency)])]
    .filter((c) => c !== 'RUB');

  const today = todayIso();
  const [minRate, maxRate, firstOp] = await Promise.all([
    firstValue('rates', 'rate_date', true),
    firstValue('rates', 'rate_date', false),
    firstValue('operations', 'op_date', true),
  ]);

  // Курсы нужны с даты первой операции; пока операций нет — со вчерашнего дня
  const yesterday = addDays(today, -1);
  const wantFrom = firstOp && firstOp < yesterday ? firstOp : yesterday;

  let dates;
  if (!maxRate) {
    dates = datesBetween(wantFrom, today);
  } else {
    const before = wantFrom < minRate ? datesBetween(wantFrom, addDays(minRate, -1)) : [];
    const after = datesBetween(addDays(maxRate, 1), today);
    // Новая валюта счёта (например, завели счёт в EUR): на последней дате её курса ещё нет —
    // перезагружаем эту дату, чтобы остаток сразу пересчитался в ₽ и ฿
    const { data: have, error } = await supabase.from('rates').select('currency').eq('rate_date', maxRate);
    if (error) throw new Error(`rates: ${error.message}`);
    const haveSet = new Set(have.map((r) => r.currency));
    const refetchLast = currencies.some((c) => !haveSet.has(c)) ? [maxRate] : [];
    dates = [...before, ...refetchLast, ...after].slice(0, RATES_MAX_DAYS_PER_RUN);
  }

  const rows = [];
  for (const date of dates) {
    const json = await fetchDay(date);
    if (json) rows.push(...toRows(json, currencies));
  }

  if (rows.length) {
    const { error } = await supabase.from('rates').upsert(rows, { onConflict: 'rate_date,currency' });
    if (error) throw new Error(`Запись курсов: ${error.message}`);
  }

  const lastDate = await firstValue('rates', 'rate_date', false);
  return { loaded: rows.length, lastDate };
}
