/** Dedicated worker owns one OPFS sync access handle and ACKs each completed block. */
let handle = null, offset = 0;
self.onmessage = async ({ data }) => {
    const { id, action } = data || {};
    try {
        let written = 0;
        if (action === 'open') {
            if (handle) throw new Error('OPFS handle already open');
            handle = await data.handle.createSyncAccessHandle();
            handle.truncate(0);
            if (handle.write(new Uint8Array([0]), { at: 0 }) !== 1) throw new Error('OPFS probe short write');
            handle.truncate(0); handle.flush(); offset = 0;
        } else if (action === 'write') {
            if (!handle || data.position !== offset || !(data.buffer instanceof ArrayBuffer)) throw new Error('OPFS write sequence invalid');
            const bytes = new Uint8Array(data.buffer);
            written = handle.write(bytes, { at: offset });
            if (written !== bytes.byteLength) throw new Error('OPFS short write');
            offset += written;
        } else if (action === 'abort') {
            handle?.close(); handle = null;
        } else if (action === 'close') {
            if (!handle) throw new Error('OPFS handle closed');
            handle.flush(); written = handle.getSize(); handle.close(); handle = null;
            if (written !== offset) throw new Error('OPFS length mismatch');
        } else throw new Error('Unknown ZIP worker action');
        self.postMessage({ id, ok: true, written });
    } catch (error) {
        try { handle?.close(); } catch { /* already closed */ }
        handle = null;
        self.postMessage({ id, ok: false, name: String(error?.name || 'Error'), error: String(error?.message || error) });
    }
};
