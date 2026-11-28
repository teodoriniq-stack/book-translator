// Локално съхранение в браузъра (IndexedDB): проекти и оригинални файлове.
const DB = (() => {
  let dbp;
  function open() {
    if (!dbp) {
      dbp = new Promise((res, rej) => {
        const r = indexedDB.open('book-translator', 1);
        r.onupgradeneeded = () => {
          const d = r.result;
          d.createObjectStore('projects', { keyPath: 'id' });
          d.createObjectStore('files');
        };
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
    }
    return dbp;
  }
  async function tx(store, mode, fn) {
    const d = await open();
    return new Promise((res, rej) => {
      const t = d.transaction(store, mode);
      const req = fn(t.objectStore(store));
      let out;
      if (req) req.onsuccess = () => { out = req.result; };
      t.oncomplete = () => res(out);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  }
  return {
    getProject: (id) => tx('projects', 'readonly', (s) => s.get(id)),
    putProject: (p) => { p.updatedAt = Date.now(); return tx('projects', 'readwrite', (s) => s.put(p)); },
    listProjects: () => tx('projects', 'readonly', (s) => s.getAll()),
    deleteProject: async (id) => {
      await tx('projects', 'readwrite', (s) => s.delete(id));
      await tx('files', 'readwrite', (s) => s.delete(id));
    },
    putFile: (id, data) => tx('files', 'readwrite', (s) => s.put(data, id)),
    getFile: (id) => tx('files', 'readonly', (s) => s.get(id)),
  };
})();
