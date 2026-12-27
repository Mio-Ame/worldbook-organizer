function defaultEscapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function middleNameHtml(value, escapeHtml = defaultEscapeHtml) {
    const esc = typeof escapeHtml === 'function' ? escapeHtml : defaultEscapeHtml;
    const name = String(value ?? '');
    const chars = Array.from(name);
    if (chars.length < 2) return esc(name);

    // WHY: keep the real suffix intact and let the browser clip the prefix only on overflow.
    const version = name.match(/(?:\(\d+\)|（\d+）|[_-]v\d+(?:\.\d+)*)$/i)?.[0];
    const tailLength = Math.min(chars.length - 1, version?.length ?? Math.min(6, Math.floor(chars.length / 2)));
    const head = esc(chars.slice(0, -tailLength).join(''));
    const tail = esc(chars.slice(-tailLength).join(''));
    return `<span class="wbo-middle-name"><span class="wbo-middle-name-head">${head}</span><span class="wbo-middle-name-tail">${tail}</span></span>`;
}
