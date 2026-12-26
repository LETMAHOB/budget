// Очередь новых операций (раздел 9 ТЗ).
// Операция сначала записывается на телефон с id, созданным здесь же (crypto.randomUUID),
// и только потом отправляется в базу upsert'ом по id. Повторная отправка той же операции
// не создаёт дубль — поэтому очередь можно спокойно отправлять сколько угодно раз.

import { supabase, isNetworkError } from './supabase.js';
import { queueAll, queuePut, queueDelete } from './db.js';

// Поля таблицы operations, которые отправляем (служебные поля очереди начинаются с _)
const FIELDS = ['id', 'op_date', 'kind', 'account_id', 'amount', 'currency', 'amount_acc', 'category_id',
  'to_account_id', 'to_amount', 'parent_id', 'comment', 'apartment_id'];

const toRow = (item) => Object.fromEntries(FIELDS.map((f) => [f, item[f] ?? null]));

// Порядок отправки: перевод должен уйти раньше своей комиссии (комиссия ссылается на него),
// поэтому у каждой записи свой возрастающий номер, даже если поставлены в одну миллисекунду
let lastOrder = 0;
export async function enqueue(op) {
  lastOrder = Math.max(Date.now(), lastOrder + 1);
  await queuePut({ ...op, _status: 'pending', _error: null, _queuedAt: new Date().toISOString(), _order: lastOrder });
}

export const pendingOps = () => queueAll();

export const dropPending = (id) => queueDelete(id);

let flushing = null;

// Отправить очередь. Возвращает { sent, failed }.
// Ошибка связи — останавливаемся и пробуем в следующий раз.
// Отказ базы (например, триггер проверки) — помечаем операцию ошибкой и идём дальше.
export function flushQueue() {
  if (!flushing) {
    flushing = (async () => {
      let sent = 0;
      let failed = 0;
      if (!navigator.onLine) return { sent, failed };
      const items = (await queueAll()).sort((a, b) => (a._order ?? 0) - (b._order ?? 0) || a._queuedAt.localeCompare(b._queuedAt));
      for (const item of items) {
        const { error } = await supabase.from('operations').upsert(toRow(item), { onConflict: 'id' });
        if (!error) {
          await queueDelete(item.id);
          sent += 1;
        } else if (isNetworkError(error)) {
          break;
        } else {
          await queuePut({ ...item, _status: 'error', _error: error.message });
          failed += 1;
        }
      }
      return { sent, failed };
    })().finally(() => { flushing = null; });
  }
  return flushing;
}
