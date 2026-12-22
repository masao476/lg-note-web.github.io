(function (root) {
  'use strict';

  const LGMemo = (root.LGMemo = root.LGMemo || {});

  const DB_NAME = 'LGMemoDB_v1';
  const DB_VERSION = 1;
  const MAX_REVISIONS_PER_NOTE = 20;
  const LS_PREFIX = 'lgmemo_fallback_v1_';

  class StorageAdapter {
    constructor() {
      this.db = null;
      this.backend = 'memory';
      this.memoryStore = { notes: {}, meta: {}, revisions: {} };
    }

    async init() {
      if (typeof indexedDB !== 'undefined') {
        try {
          this.db = await new Promise((resolve, reject) => {
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = (e) => {
              const db = e.target.result;
              if (!db.objectStoreNames.contains('notes')) {
                db.createObjectStore('notes', { keyPath: 'id' });
              }
              if (!db.objectStoreNames.contains('meta')) {
                db.createObjectStore('meta', { keyPath: 'key' });
              }
              if (!db.objectStoreNames.contains('revisions')) {
                const store = db.createObjectStore('revisions', { keyPath: 'revId' });
                store.createIndex('noteId', 'noteId', { unique: false });
              }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
          });
          this.backend = 'IndexedDB';
          return this.backend;
        } catch (err) {
          console.warn('IndexedDB unavailable, falling back to localStorage:', err);
        }
      }

      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(LS_PREFIX + 'probe', '1');
          localStorage.removeItem(LS_PREFIX + 'probe');
          this.backend = 'localStorage';
          return this.backend;
        } catch (err) {
          console.warn('localStorage unavailable, using in-memory store:', err);
        }
      }

      this.backend = 'memory';
      return this.backend;
    }

    _lsRead(bucket, fallback) {
      try {
        const raw = localStorage.getItem(LS_PREFIX + bucket);
        return raw ? JSON.parse(raw) : fallback;
      } catch {
        return fallback;
      }
    }

    _lsWrite(bucket, data) {
      localStorage.setItem(LS_PREFIX + bucket, JSON.stringify(data));
    }

    async getAllNotes() {
      if (this.backend === 'IndexedDB') {
        return new Promise((resolve, reject) => {
          const tx = this.db.transaction('notes', 'readonly');
          const req = tx.objectStore('notes').getAll();
          req.onsuccess = () => resolve(req.result || []);
          req.onerror = () => reject(req.error);
        });
      }
      if (this.backend === 'localStorage') {
        return Object.values(this._lsRead('notes', {}));
      }
      return Object.values(this.memoryStore.notes);
    }

    async saveNote(note) {
      if (this.backend === 'IndexedDB') {
        return new Promise((resolve, reject) => {
          const tx = this.db.transaction('notes', 'readwrite');
          tx.objectStore('notes').put(note);
          tx.oncomplete = () => resolve(note);
          tx.onerror = () => reject(tx.error);
        });
      }
      if (this.backend === 'localStorage') {
        const all = this._lsRead('notes', {});
        all[note.id] = note;
        this._lsWrite('notes', all);
        return note;
      }
      this.memoryStore.notes[note.id] = note;
      return note;
    }

    async saveNotesBulk(notes) {
      if (this.backend === 'IndexedDB') {
        return new Promise((resolve, reject) => {
          const tx = this.db.transaction('notes', 'readwrite');
          const store = tx.objectStore('notes');
          for (const note of notes) {
            store.put(note);
          }
          tx.oncomplete = () => resolve(notes.length);
          tx.onerror = () => reject(tx.error);
        });
      }
      if (this.backend === 'localStorage') {
        const all = this._lsRead('notes', {});
        for (const note of notes) {
          all[note.id] = note;
        }
        this._lsWrite('notes', all);
        return notes.length;
      }
      for (const note of notes) {
        this.memoryStore.notes[note.id] = note;
      }
      return notes.length;
    }

    async deleteNotePermanently(id) {
      if (this.backend === 'IndexedDB') {
        return new Promise((resolve, reject) => {
          const tx = this.db.transaction('notes', 'readwrite');
          tx.objectStore('notes').delete(id);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      }
      if (this.backend === 'localStorage') {
        const all = this._lsRead('notes', {});
        delete all[id];
        this._lsWrite('notes', all);
        return;
      }
      delete this.memoryStore.notes[id];
    }

    async getMeta(key, defaultValue = null) {
      if (this.backend === 'IndexedDB') {
        return new Promise((resolve, reject) => {
          const tx = this.db.transaction('meta', 'readonly');
          const req = tx.objectStore('meta').get(key);
          req.onsuccess = () => resolve(req.result ? req.result.value : defaultValue);
          req.onerror = () => reject(req.error);
        });
      }
      if (this.backend === 'localStorage') {
        const all = this._lsRead('meta', {});
        return key in all ? all[key] : defaultValue;
      }
      return key in this.memoryStore.meta ? this.memoryStore.meta[key] : defaultValue;
    }

    async setMeta(key, value) {
      if (this.backend === 'IndexedDB') {
        return new Promise((resolve, reject) => {
          const tx = this.db.transaction('meta', 'readwrite');
          tx.objectStore('meta').put({ key, value });
          tx.oncomplete = () => resolve(value);
          tx.onerror = () => reject(tx.error);
        });
      }
      if (this.backend === 'localStorage') {
        const all = this._lsRead('meta', {});
        all[key] = value;
        this._lsWrite('meta', all);
        return value;
      }
      this.memoryStore.meta[key] = value;
      return value;
    }

    async getRevisions(noteId) {
      let list = [];
      if (this.backend === 'IndexedDB') {
        list = await new Promise((resolve, reject) => {
          const tx = this.db.transaction('revisions', 'readonly');
          const index = tx.objectStore('revisions').index('noteId');
          const req = index.getAll(noteId);
          req.onsuccess = () => resolve(req.result || []);
          req.onerror = () => reject(req.error);
        });
      } else if (this.backend === 'localStorage') {
        const all = this._lsRead('revisions', {});
        list = Object.values(all).filter((r) => r.noteId === noteId);
      } else {
        list = Object.values(this.memoryStore.revisions).filter((r) => r.noteId === noteId);
      }
      return list.sort((a, b) => (b.savedAt || '').localeCompare(a.savedAt || ''));
    }

    async addRevision(revision) {
      if (!revision || !revision.noteId) return;
      const existing = await this.getRevisions(revision.noteId);
      // Avoid duplicate consecutive snapshots with identical content & title
      if (
        existing.length > 0 &&
        existing[0].content === revision.content &&
        existing[0].title === revision.title &&
        existing[0].folder === revision.folder
      ) {
        return;
      }

      if (this.backend === 'IndexedDB') {
        await new Promise((resolve, reject) => {
          const tx = this.db.transaction('revisions', 'readwrite');
          const store = tx.objectStore('revisions');
          store.put(revision);
          const toDelete = existing.slice(MAX_REVISIONS_PER_NOTE - 1);
          for (const old of toDelete) {
            store.delete(old.revId);
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      } else if (this.backend === 'localStorage') {
        const all = this._lsRead('revisions', {});
        all[revision.revId] = revision;
        const toDelete = existing.slice(MAX_REVISIONS_PER_NOTE - 1);
        for (const old of toDelete) {
          delete all[old.revId];
        }
        this._lsWrite('revisions', all);
      } else {
        this.memoryStore.revisions[revision.revId] = revision;
      }
    }

    async getStorageStats() {
      const notes = await this.getAllNotes();
      const approxBytes = new Blob([JSON.stringify(notes)]).size;
      return {
        backend: this.backend,
        noteCount: notes.filter((n) => !n.deletedAt).length,
        trashCount: notes.filter((n) => !!n.deletedAt).length,
        approxBytes
      };
    }
  }

  LGMemo.StorageAdapter = StorageAdapter;
})(typeof window !== 'undefined' ? window : globalThis);
