// Настройки приложения. Здесь только публичные значения:
// publishable-ключ Supabase безопасно хранить в коде — данные защищает RLS,
// а без входа у него нет прав ни на одну таблицу.

// Версия показывается на главной — по ней видно, что телефон загрузил свежий код.
// При изменении файлов приложения увеличиваем её и CACHE в sw.js.
export const APP_VERSION = '4.5';

export const SUPABASE_URL = 'https://loqkjoqxchasgtqmvdlw.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_zKaW9HZ5VymK2hJuaVNCDw_Mbw3UjV0';

// Курсы валют: currency-api (раздел 6 ТЗ). date — 'latest' или 'ГГГГ-ММ-ДД'.
// rub.json отдаёт «сколько единиц валюты за 1 рубль». Сначала основной адрес, потом запасной.
export const RATES_SOURCES = [
  (date) => `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${date}/v1/currencies/rub.json`,
  (date) => `https://${date}.currency-api.pages.dev/v1/currencies/rub.json`,
];

// Валюты, курсы которых нужны всегда; к ним добавляются валюты заведённых счетов.
export const BASE_RATE_CURRENCIES = ['THB', 'USD', 'CNY'];

// Сколько дней курсов максимум догружать за одно открытие (защита от долгой загрузки).
export const RATES_MAX_DAYS_PER_RUN = 60;
