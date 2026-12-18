// 密钥由扩展自己的 IndexedDB 保管，网页及其内容脚本没有这个数据库的访问权。
let pending: Promise<CryptoKey> | undefined;

export function localKey(): Promise<CryptoKey> {
  return pending ??= openKey().catch((error) => {
    pending = undefined;
    throw error;
  });
}

async function openKey(): Promise<CryptoKey> {
  const candidate = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('tingye', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('keys');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      // 读和首次写入共用一个独占事务，防止后台与选项页同时创建不同密钥。
      const tx = db.transaction('keys', 'readwrite');
      const store = tx.objectStore('keys');
      const get = store.get('local');
      get.onsuccess = () => { if (!get.result) store.add(candidate, 'local'); };
      tx.oncomplete = () => resolve(get.result ?? candidate);
      tx.onabort = () => reject(tx.error);
      db.close();
    };
  });
}
