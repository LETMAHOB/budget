// Клиент Supabase. Версия библиотеки закреплена точно: обновляем только осознанно.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: {
    persistSession: true,      // сессия хранится на телефоне — пароль вводится один раз
    autoRefreshToken: true,    // токен продлевается сам, пока приложение открыто
    detectSessionInUrl: false, // вход только по паролю, ссылок из писем нет
  },
});
