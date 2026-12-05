// Форматирование сумм и справочник валют для отображения (раздел 7 ТЗ).
// Здесь только вид, никаких расчётов.

export const CURRENCIES = {
  RUB:  { sym: '₽', name: 'Рубли',   bg: '#ECEEF1', fg: '#5B6370' },
  THB:  { sym: '฿', name: 'Баты',    bg: '#FBE7DA', fg: '#B4541A' },
  USD:  { sym: '$', name: 'Доллары', bg: '#E4EEF8', fg: '#2B6CB0' },
  CNY:  { sym: '¥', name: 'Юани',    bg: '#E4EBF5', fg: '#1F4E79' },
  EUR:  { sym: '€', name: 'Евро',    bg: '#ECE8F7', fg: '#5B3FA8' },
  KZT:  { sym: '₸', name: 'Тенге',   bg: '#E2F1F0', fg: '#1F6F6B' },
  USDT: { sym: '₮', name: 'USDT',    bg: '#E1F3EC', fg: '#0B7A60' },
};

const OTHER = { bg: '#ECEEF1', fg: '#5B6370' };

export const curSym = (code) => CURRENCIES[code]?.sym ?? null;
export const curName = (code) => CURRENCIES[code]?.name ?? code;
export const curColors = (code) => CURRENCIES[code] ?? OTHER;

export const KIND_LABELS = { card: 'Карта', cash: 'Наличные', savings: 'Накопления' };

// Экранирование текста перед вставкой в HTML
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ฿98 726 · −₽1 100 · +$292,40 · 12 USDC. Копейки показываются, только если они есть.
// whole: true — округлить до целых (для приблизительных сумм: итоги, «≈ …»)
export function money(amount, currency, { sign = false, whole = false } = {}) {
  if (amount === null || amount === undefined || Number.isNaN(Number(amount))) return '—';
  const n = whole ? Math.round(Number(amount)) : Math.round(Number(amount) * 100) / 100;
  const abs = Math.abs(n);
  const [int, frac] = (Number.isInteger(abs) ? abs.toFixed(0) : abs.toFixed(2)).split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const num = frac ? `${grouped},${frac}` : grouped;
  const s = curSym(currency);
  const body = s ? `${s}${num}` : `${num} ${currency}`;
  const prefix = n < 0 ? '−' : sign && n > 0 ? '+' : '';
  return prefix + body;
}

export const pct = (v) => (v === null || v === undefined ? '—' : `${Number(v).toFixed(1).replace('.', ',')}%`);

// Ввод суммы: «12 000,50» → 12000.5; пусто → 0; мусор → NaN
export function parseAmount(text) {
  const t = String(text ?? '').replace(/[\s ]/g, '').replace(',', '.');
  if (t === '') return 0;
  if (!/^-?\d+(\.\d{0,2})?$/.test(t)) return NaN;
  return Number(t);
}

// «98,7к», «174к», «1,2 млн» — подписи на графиках
export function compact(n) {
  const a = Math.abs(Number(n) || 0);
  const sign = n < 0 ? '−' : '';
  if (a >= 1e6) return `${sign}${(a / 1e6).toFixed(a >= 1e7 ? 0 : 1).replace('.', ',')} млн`;
  if (a >= 1e3) return `${sign}${(a / 1e3).toFixed(a >= 1e5 ? 0 : 1).replace('.', ',').replace(',0', '')}к`;
  return `${sign}${Math.round(a)}`;
}

export const monthName = (iso) => {
  const s = new Intl.DateTimeFormat('ru-RU', { month: 'long' }).format(new Date(`${iso.slice(0, 7)}-01T00:00:00`));
  return s.charAt(0).toUpperCase() + s.slice(1);
};
export const monthYear = (iso) => {
  const s = new Intl.DateTimeFormat('ru-RU', { month: 'long', year: 'numeric' }).format(new Date(`${iso.slice(0, 7)}-01T00:00:00`));
  return (s.charAt(0).toUpperCase() + s.slice(1)).replace(' г.', '');
};
// «23 сентября»
export const dayMonth = (iso) => new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' }).format(new Date(`${iso}T00:00:00`));
// «в октябре»
export const inMonth = (iso) => `в ${new Intl.DateTimeFormat('ru-RU', { month: 'long' }).formatToParts(new Date(`${iso.slice(0, 7)}-15T00:00:00`)).find((p) => p.type === 'month').value.replace(/ь$|й$/, 'е').replace(/т$/, 'те')}`;

export const DISPLAY_CURRENCIES = ['RUB', 'THB', 'USD', 'CNY'];
