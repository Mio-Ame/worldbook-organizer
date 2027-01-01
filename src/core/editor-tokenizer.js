import { ensureTokenizersModule, getHostContext } from '../host.js';
import { estimateEntryTokens } from './entries.js';


let loadingModule;

async function countTokens(text, current) {
    const { resolveTokenCounter } = await import('./token-inspector.js');
    if (!current()) return;
    let counter = resolveTokenCounter(getHostContext());
    if (counter.mode === 'estimate') {
        // WHY: The host marks imports tried before they resolve. Both panes must await the same import.
        loadingModule ??= ensureTokenizersModule().finally(() => { loadingModule = null; });
        const tokenizersModule = await loadingModule;
        if (!current()) return;
        counter = resolveTokenCounter(getHostContext(), { tokenizersModule });
    }
    if (counter.mode === 'estimate') return null;
    const count = await counter.count(text);
    return Number.isFinite(count) && count >= 0 ? count : null;
}

export function formatEditorStats(text, count) {
    const body = String(text ?? '');
    const chars = `${body.length} 字 · `;
    if (count === undefined) return chars + '… tokens';
    if (count === null) return chars + `${estimateEntryTokens(body)} tokens（估算 · 分词器不可用）`;
    return chars + `${count} tokens`;
}

// Each binding owns one editor side. A new entry invalidates the old render even when its text is identical.
export function bindEditorStats(textarea, statsEl, { prefix = () => '' } = {}) {
    let generation = 0, timer = null, pending = false, running = false;
    let composing = false, disposed = false;
    const live = () => !disposed && textarea?.isConnected !== false && statsEl?.isConnected !== false;
    const paint = (text, count) => {
        const label = prefix() + formatEditorStats(text, count);
        if (statsEl && statsEl.textContent !== label) statsEl.textContent = label;
    };
    async function run() {
        if (!pending || running || !live()) return;
        pending = false;
        running = true;
        const id = generation;
        const text = textarea.value;
        const current = () => id === generation && live() && text === textarea.value;
        let count = null;
        try {
            count = await countTokens(text, current);
        } catch {
            // An unavailable or failing host is the only reason to show an estimate.
        } finally {
            running = false;
            if (current()) paint(text, count);
            if (pending) void run();
        }
    }
    function refresh(event) {
        if (disposed || !textarea || !statsEl) return;
        generation++;
        clearTimeout(timer);
        pending = false;
        if (textarea.hidden) {
            statsEl.textContent = '';
            return;
        }
        const text = textarea.value;
        paint(text);
        if (composing || event?.isComposing) return;
        timer = setTimeout(() => {
            pending = true;
            void run();
        }, text.length > 50_000 ? 800 : 400);
    }
    const start = () => { composing = true; refresh(); };
    const end = () => { composing = false; refresh(); };
    const listeners = { input: refresh, compositionstart: start, compositionend: end };
    for (const [type, fn] of Object.entries(listeners)) textarea?.addEventListener(type, fn);
    refresh();
    return {
        refresh,
        dispose() {
            disposed = true;
            clearTimeout(timer);
            pending = false;
            for (const [type, fn] of Object.entries(listeners)) textarea?.removeEventListener(type, fn);
        },
    };
}
