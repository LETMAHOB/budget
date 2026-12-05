// Клиент Supabase. Версия библиотеки закреплена точно: обновляем только осознанно.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

// Все запросы к базе — с ограничением по времени: без сети ничего не висит вечно
function fetchWithTimeout(url, options = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  options.signal?.addEventListener('abort', () => ctrl.abort());
  return fetch(url, { ...options, signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

// Ошибка связи (нет сети, сервер не ответил) — в отличие от отказа самой базы
export function isNetworkError(e) {
  return /load failed|failed to fetch|networkerror|network request failed|abort/i.test(String(e?.message ?? e));
}

export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  global: { fetch: fetchWithTimeout },
  auth: {
    persistSession: true,      // сессия хранится на телефоне — пароль вводится один раз
    autoRefreshToken: true,    // токен продлевается сам, пока приложение открыто
    detectSessionInUrl: false, // вход только по паролю, ссылок из писем нет
  },
});
