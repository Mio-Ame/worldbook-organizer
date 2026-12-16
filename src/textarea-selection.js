const textLayoutProperties = [
    'font', 'fontKerning', 'fontFeatureSettings', 'fontVariationSettings', 'letterSpacing', 'wordSpacing',
    'lineHeight', 'textIndent', 'textAlign', 'textTransform', 'tabSize', 'direction', 'whiteSpace',
    'overflowWrap', 'wordBreak', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
];

// WHY: Textarea values collapse CRLF and CR before applying UTF-16 selection offsets.
export function normalizeTextareaNewlines(value) {
    return String(value ?? '').replace(/\r\n?/g, '\n');
}

export function selectTextareaRange(textarea, { start, end }) {
    if (typeof textarea.setSelectionRange === 'function') {
        textarea.setSelectionRange(start, end);
    } else {
        textarea.selectionStart = start;
        textarea.selectionEnd = end;
    }
    const doc = textarea.ownerDocument;
    const width = textarea.clientWidth;
    if (!width || !doc?.createRange) {
        const len = String(textarea.value ?? '').length;
        const max = Math.max(0, (textarea.scrollHeight || 0) - (textarea.clientHeight || 0));
        if (len > 0 && max > 0) {
            textarea.scrollTop = Math.round((Math.max(0, start) / len) * max);
        }
        return;
    }
    const mirror = doc.createElement('div');
    const style = doc.defaultView.getComputedStyle(textarea);
    for (const prop of textLayoutProperties) mirror.style[prop] = style[prop];
    Object.assign(mirror.style, {
        position: 'fixed', left: '0', top: '0', visibility: 'hidden', pointerEvents: 'none',
        boxSizing: 'border-box', width: width + 'px', height: 'auto', margin: '0', border: '0',
    });
    mirror.textContent = textarea.value + '\u200b';
    doc.body.appendChild(mirror);
    try {
        // WHY: The textarea wraps long logical lines, so the browser must measure the token's visual line.
        const range = doc.createRange();
        range.setStart(mirror.firstChild, start);
        range.setEnd(mirror.firstChild, end);
        const rect = range.getBoundingClientRect();
        const top = (rect.top + rect.bottom - textarea.clientHeight) / 2 - mirror.getBoundingClientRect().top;
        const max = Math.max(0, textarea.scrollHeight - textarea.clientHeight);
        textarea.scrollTop = Math.max(0, Math.min(top, max));
    } finally {
        mirror.remove();
    }
}
