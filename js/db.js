// Локальное хранилище на телефоне (IndexedDB).
//   cache — справочники и прочее для показа без сети (ключ → значение)
//   queue — очередь новых операций, ещё не отправленных в базу (заполняется с этапа 3)

const DB_NAME = 'budget';
const DB_VERSION = 1;

let dbPromise;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('cache')) db.createObjectStore('cache');
        if (!db.objectStoreNames.contains('queue')) db.createObjectStore('queue', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

// Выполнить действие с хранилищем store и дождаться завершения транзакции
async function run(store, mode, action) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = action(tx.objectStore(store));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export const cacheGet = (key) => run('cache', 'readonly', (s) => s.get(key));
export const cacheSet = (key, value) => run('cache', 'readwrite', (s) => s.put(value, key));
export const cacheClear = () => run('cache', 'readwrite', (s) => s.clear());

// Очередь неотправленных операций (раздел 9 ТЗ)
export const queueAll = () => run('queue', 'readonly', (s) => s.getAll());
export const queuePut = (item) => run('queue', 'readwrite', (s) => s.put(item));
export const queueDelete = (id) => run('queue', 'readwrite', (s) => s.delete(id));
