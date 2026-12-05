export function middleNameHtml(value, escapeHtml) {
    const name = String(value ?? '');
    const chars = Array.from(name);
    if (chars.length < 2) return escapeHtml(name);

    // WHY: keep the real suffix intact and let the browser clip the prefix only on overflow.
    const version = name.match(/(?:\(\d+\)|（\d+）|[_-]v\d+(?:\.\d+)*)$/i)?.[0];
    const tailLength = Math.min(chars.length - 1, version?.length ?? Math.min(6, Math.floor(chars.length / 2)));
    const head = escapeHtml(chars.slice(0, -tailLength).join(''));
    const tail = escapeHtml(chars.slice(-tailLength).join(''));
    return `<span class="wbo-middle-name"><span class="wbo-middle-name-head">${head}</span><span class="wbo-middle-name-tail">${tail}</span></span>`;
}
