(function (root) {
    'use strict';
    const key = 'clippedTextContent';

    // null means the key is absent. undefined means the previous draft could not be read.
    function createDraft(env, emptyText) {
        let base;
        let text = emptyText;
        let stored;
        let dirty = false;
        let phase;

        function read() {
            try { stored = env.localStorage.getItem(key); }
            catch (_) { stored = undefined; phase = 'unreadable'; }
            return stored !== undefined;
        }

        function acceptStored() {
            base = stored;
            text = base ?? emptyText;
            dirty = false;
            phase = base === null ? 'empty' : 'saved';
        }

        function refresh() {
            if (!read()) return;
            if (!dirty || stored === text) acceptStored();
            else if (stored !== (base ?? null)) phase = 'conflict';
            else if (phase !== 'saving') phase = 'failed';
        }

        // Recheck inside the lock. A queued edit always saves the latest in-memory text.
        function commit() {
            if (!dirty) return true;
            if (!read()) return false;
            if (stored !== text && stored !== (base ?? null)) {
                phase = 'conflict';
                return false;
            }
            if (stored !== text) env.localStorage.setItem(key, text);
            stored = text;
            acceptStored();
            return true;
        }

        async function save(value) {
            text = value;
            dirty = true;
            if (phase === 'conflict') return false;
            phase = 'saving';
            try {
                const locks = env.navigator?.locks;
                return locks?.request ? await locks.request(key, commit) : commit();
            } catch (_) {
                phase = 'failed';
                return false;
            }
        }

        function reload() {
            if (read()) acceptStored();
        }

        refresh();
        return {
            key, refresh, save, reload,
            get text() { return text; },
            get stored() { return stored ?? emptyText; },
            get dirty() { return dirty; },
            get phase() { return phase; }
        };
    }

    if (typeof module !== 'undefined') module.exports = { createDraft };
    else root.ClippingDraft = { createDraft };
}(typeof window !== 'undefined' ? window : {}));
