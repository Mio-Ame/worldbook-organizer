// Keep Select2's result nodes and selection handlers intact. Only defer rich row content.
export function createEditorRowBatches(list, decorate) {
    let frame = null;
    let pending = [];
    let index = 0;
    let synthetic = false;

    function cancel() {
        if (frame !== null) cancelAnimationFrame(frame);
        frame = null;
        pending = [];
        index = 0;
    }

    function flush() {
        frame = null;
        if (!list.isConnected) return cancel();
        const batch = pending.slice(index, index + 24).filter(row => list.contains(row));
        index += 24;
        if (batch.length) decorate(batch, synthetic);
        if (index < pending.length) frame = requestAnimationFrame(flush);
        else cancel();
    }

    return {
        cancel,
        render(rows, isSynthetic, defer) {
            cancel();
            if (!defer || rows.length <= 32) return decorate(rows, isSynthetic);
            synthetic = isSynthetic;
            decorate(rows.slice(0, 32), synthetic);
            pending = rows.slice(32);
            frame = requestAnimationFrame(flush);
        },
    };
}
