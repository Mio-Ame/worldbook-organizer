/** Sequential ZIP32 archive writer. Only central-directory metadata survives each entry. */
const U16_SENTINEL = 0xffff;
const U32_SENTINEL = 0xffffffff;
const CHUNK = 4 * 1024 * 1024;
const ROOT = 'wbo-export-tmp';
const PREFIX = 'wbo-export:';
const TTL = 7 * 24 * 60 * 60 * 1000;
const encoder = new TextEncoder();
const abortCheck = signal => signal?.throwIfAborted();

export function assertZip32Field(value, bits = 32) {
    if (!Number.isSafeInteger(value) || value < 0 || value >= (bits === 16 ? U16_SENTINEL : U32_SENTINEL)) {
        throw new Error('ZIP32 格式上限：不支持 ZIP64 哨兵值');
    }
    return value;
}

export function assertZip32Layout(count, offset, centralSize) {
    assertZip32Field(count, 16);
    assertZip32Field(offset);
    assertZip32Field(centralSize);
    if (offset + centralSize + 22 > U32_SENTINEL) throw new Error('ZIP32 总体积超过格式上限');
}

function header(size, signature) {
    const bytes = new Uint8Array(size), view = new DataView(bytes.buffer);
    view.setUint32(0, signature, true);
    return { bytes, view, u16: (o, v) => view.setUint16(o, v, true), u32: (o, v) => view.setUint32(o, v, true) };
}

export function createZip32Writer(sink, { signal } = {}) {
    const central = [], names = new Set();
    let offset = 0, centralSize = 0, finished = false, busy = false;
    return {
        get count() { return central.length; },
        async append({ filename, data, method = 0, uncompressedSize = data.byteLength, crc }) {
            if (finished || busy) throw new Error('ZIP 写入器状态异常');
            busy = true;
            try {
                abortCheck(signal);
                if (!(data instanceof Uint8Array) || ![0, 8].includes(method)) throw new Error('ZIP 条目格式无效');
                if (method === 0 && uncompressedSize !== data.byteLength) throw new Error('ZIP STORE 长度不匹配');
                if (!Number.isInteger(crc) || crc < 0 || crc > U32_SENTINEL) throw new Error('ZIP CRC 无效');
                const name = String(filename || '');
                const key = name.toLocaleLowerCase();
                if (!name || /[\\/\u0000-\u001f]/.test(name) || names.has(key)) throw new Error('ZIP 文件名无效或重复');
                const nameBytes = encoder.encode(name);
                if (nameBytes.length > U16_SENTINEL) throw new Error('ZIP 文件名过长');
                const compressed = assertZip32Field(data.byteLength), raw = assertZip32Field(uncompressedSize);
                assertZip32Layout(central.length + 1, offset + 30 + nameBytes.length + compressed, centralSize + 46 + nameBytes.length);
                const local = header(30 + nameBytes.length, 0x04034b50);
                local.u16(4, 20); local.u16(6, 0x0800); local.u16(8, method); local.u16(12, 33);
                local.u32(14, crc); local.u32(18, compressed); local.u32(22, raw); local.u16(26, nameBytes.length);
                local.bytes.set(nameBytes, 30);
                const entry = header(46 + nameBytes.length, 0x02014b50);
                entry.u16(4, 20); entry.u16(6, 20); entry.u16(8, 0x0800); entry.u16(10, method); entry.u16(14, 33);
                entry.u32(16, crc); entry.u32(20, compressed); entry.u32(24, raw); entry.u16(28, nameBytes.length); entry.u32(42, offset);
                entry.bytes.set(nameBytes, 46);
                await sink.write(local.bytes); abortCheck(signal);
                await sink.write(data); abortCheck(signal);
                central.push(entry.bytes); names.add(key);
                offset += local.bytes.byteLength + compressed; centralSize += entry.bytes.byteLength;
            } catch (error) {
                finished = true; central.length = 0; names.clear();
                await sink.abort(); throw error;
            } finally { busy = false; }
        },
        async finish() {
            if (finished || busy || !central.length) throw new Error('ZIP 写入器状态异常或无条目');
            finished = true;
            try {
                abortCheck(signal); assertZip32Layout(central.length, offset, centralSize);
                const count = central.length;
                for (const bytes of central) { await sink.write(bytes); abortCheck(signal); }
                central.length = 0; names.clear();
                const end = header(22, 0x06054b50);
                end.u16(8, count); end.u16(10, count); end.u32(12, centralSize); end.u32(16, offset);
                await sink.write(end.bytes); abortCheck(signal);
                const result = await sink.finish(); abortCheck(signal);
                if (result.blob.size !== offset + centralSize + 22) { await result.release(); throw new Error('ZIP 写入长度校验失败'); }
                return result;
            } catch (error) { await sink.abort(); throw error; }
        },
        async abort() { finished = true; central.length = 0; names.clear(); await sink.abort(); },
    };
}

/** Insecure HTTP fallback: limits mutable JS buffers, NOT browser Blob backing memory. */
export function createChunkedBlobSink({ signal } = {}) {
    let chunks = [], pending = null, used = 0, closed = false;
    const flush = () => { if (used) chunks.push(new Blob([pending.subarray(0, used)])); pending = null; used = 0; };
    return {
        kind: 'blob',
        async write(bytes) {
            abortCheck(signal); if (closed) throw new Error('ZIP sink 已关闭');
            for (let i = 0; i < bytes.byteLength;) {
                pending ||= new Uint8Array(CHUNK);
                const count = Math.min(CHUNK - used, bytes.byteLength - i);
                pending.set(bytes.subarray(i, i + count), used); used += count; i += count;
                if (used === CHUNK) flush();
            }
        },
        async finish() {
            abortCheck(signal); if (closed) throw new Error('ZIP sink 已关闭'); closed = true;
            flush(); const blob = new Blob(chunks, { type: 'application/zip' }); chunks = [];
            return { blob, kind: 'blob', markHandedOff() {}, async release() {} };
        },
        async abort() { closed = true; chunks = []; pending = null; used = 0; },
    };
}

const sessionName = id => /^\d{13}-[a-z0-9-]{12,80}$/.test(id);
const lockName = id => `${PREFIX}${id}`;
async function mark(dir, name) {
    const file = await dir.getFileHandle(name, { create: true });
    // The marker's lastModified is the lease timestamp; do not require writable streams on iOS.
    return file;
}
async function markerTime(dir, name) {
    try { return (await (await dir.getFileHandle(name)).getFile()).lastModified; } catch (error) { if (error?.name === 'NotFoundError') return null; throw error; }
}

/** Cleanup only our namespace, with a proven cross-tab exclusive lock. Uncertain ready files stay. */
export async function cleanupExpiredExportSessions(root, { locks = globalThis.navigator?.locks, now = Date.now() } = {}) {
    if (!locks?.request || !root?.entries) return;
    for await (const [id, dir] of root.entries()) {
        if (dir.kind !== 'directory' || !sessionName(id)) continue;
        if (now - Number(id.slice(0, 13)) <= TTL) continue;
        try {
            await locks.request(lockName(id), { ifAvailable: true }, async lock => {
                if (!lock) return;
                const retained = await markerTime(dir, 'retained');
                const ready = await markerTime(dir, 'ready');
                // A ready-but-not-released file may have been handed to the OS before a crash.
                if (retained !== null ? now - retained > TTL : ready === null) {
                    await root.removeEntry(id, { recursive: true });
                }
            });
        } catch { /* Preserve uncertain or locked sessions. */ }
    }
}

async function acquireSessionLock(id, locks) {
    if (!locks?.request) return () => {};
    let acquired, release;
    const acquiredPromise = new Promise(resolve => { acquired = resolve; });
    const hold = new Promise(resolve => { release = resolve; });
    const task = locks.request(lockName(id), { mode: 'exclusive' }, async lock => { acquired(Boolean(lock)); await hold; });
    task.catch(() => acquired(false));
    if (!await acquiredPromise) { release(); throw new Error('无法取得导出会话锁'); }
    return async () => { release(); await task.catch(() => {}); };
}

function createWorkerClient(worker, signal) {
    let pending = null, serial = 0, stopped = false;
    const fail = error => {
        stopped = true;
        const request = pending; pending = null;
        request?.reject(error instanceof Error ? error : new Error(String(error)));
    };
    const abort = () => { fail(signal.reason || new DOMException('Aborted', 'AbortError')); worker.terminate(); };
    worker.onmessage = ({ data }) => {
        if (!pending || data?.id !== pending.id) { fail(new Error('ZIP Worker 响应不匹配')); return; }
        const request = pending; pending = null;
        if (data.ok) request.resolve(data.written);
        else request.reject(Object.assign(new Error(data.error || 'OPFS 写入失败'), { name: data.name || 'Error' }));
    };
    worker.onerror = event => fail(new Error(event.message || 'ZIP Worker 运行失败'));
    worker.onmessageerror = () => fail(new Error('ZIP Worker 消息错误'));
    signal?.addEventListener('abort', abort, { once: true });
    return {
        request(action, payload = {}, transfer = []) {
            abortCheck(signal);
            if (stopped || pending) return Promise.reject(new Error('ZIP Worker 不可用或仍在写入'));
            return new Promise((resolve, reject) => {
                const id = ++serial;
                pending = { id, resolve, reject };
                try { worker.postMessage({ id, action, ...payload }, transfer); }
                catch (error) { pending = null; reject(error); }
            });
        },
        terminate() {
            signal?.removeEventListener('abort', abort);
            if (!stopped || pending) fail(new Error('ZIP Worker 已关闭'));
            worker.terminate();
        },
    };
}

async function openOpfsSink({ filename, signal, preferWorker = true }) {
    const storage = globalThis.navigator?.storage;
    if (!storage?.getDirectory || globalThis.isSecureContext !== true) throw new Error('OPFS 不可用');
    const estimate = await storage.estimate?.().catch(() => null);
    if (Number.isFinite(estimate?.quota) && Number.isFinite(estimate?.usage) && estimate.quota <= estimate.usage) throw new DOMException('磁盘配额不足', 'QuotaExceededError');
    const root = await (await storage.getDirectory()).getDirectoryHandle(ROOT, { create: true });
    // Startup cleanup is independent from the new session and never deletes a live lock owner.
    await cleanupExpiredExportSessions(root).catch(() => {});
    abortCheck(signal);
    const id = `${Date.now()}-${globalThis.crypto.randomUUID()}`;
    const unlock = await acquireSessionLock(id, globalThis.navigator?.locks);
    let dir, file, client, writable, closed = false, handedOff = false, released = false, written = 0;
    const stop = async () => {
        // Close the live access handle before deleting its directory. Termination
        // alone can release the browser's file lock asynchronously.
        if (client) {
            try { await client.request('abort'); } catch { /* crashed or cancelled worker */ }
            finally { client.terminate(); client = null; }
        }
        if (writable) { try { await writable.abort(); } catch { /* already closed */ } writable = null; }
    };
    const release = async () => {
        if (released) return; released = true;
        try {
            await stop();
            if (dir && handedOff) await mark(dir, 'retained');
            else if (dir) {
                for (let attempt = 0; ; attempt++) {
                    try { await root.removeEntry(id, { recursive: true }); break; }
                    catch (error) {
                        if (error?.name === 'NotFoundError') break;
                        if (attempt >= 3) throw error;
                        await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)));
                    }
                }
            }
        } catch { /* On crash/locked handle/failed stamp retain for conservative cleanup. */ }
        finally { await unlock(); }
    };
    try {
        dir = await root.getDirectoryHandle(id, { create: true });
        file = await dir.getFileHandle(filename, { create: true });
        abortCheck(signal);
        if (preferWorker && typeof globalThis.Worker === 'function') {
            try {
                client = createWorkerClient(new Worker(new URL('./zip-stream-worker.js', import.meta.url), { type: 'module' }), signal);
                await client.request('open', { handle: file });
            } catch (error) { client?.terminate(); client = null; abortCheck(signal); if (error?.name === 'QuotaExceededError') throw error; }
        }
        if (!client) {
            if (typeof file.createWritable !== 'function') throw new Error('OPFS 写盘能力不可用');
            writable = await file.createWritable({ keepExistingData: false });
            // Probe before a single valid archive byte is exposed to callers.
            await writable.write(new Uint8Array([0])); await writable.truncate(0); await writable.seek(0);
        }
        abortCheck(signal);
        const kind = client ? 'opfs-worker' : 'opfs-writable';
        return {
            kind,
            async write(bytes) {
                abortCheck(signal); if (closed || released) throw new Error('ZIP sink 已关闭');
                for (let i = 0; i < bytes.byteLength; i += CHUNK) {
                    const chunk = bytes.subarray(i, i + CHUNK);
                    const size = chunk.byteLength;
                    if (client) {
                        // Transfer an owned block. Don't detach caller buffers or central-directory records.
                        const buffer = chunk.slice().buffer;
                        const ack = await client.request('write', { buffer, position: written }, [buffer]);
                        if (ack !== size) throw new Error('OPFS 写入字节数不完整');
                    } else await writable.write(chunk);
                    written += size; abortCheck(signal);
                }
            },
            async finish() {
                abortCheck(signal); if (closed || released) throw new Error('ZIP sink 已关闭'); closed = true;
                if (client) { const ack = await client.request('close'); if (ack !== written) throw new Error('OPFS 文件长度校验失败'); client.terminate(); client = null; }
                else { await writable.close(); writable = null; }
                abortCheck(signal);
                const blob = await file.getFile();
                if (blob.size !== written || blob.name !== filename) throw new Error('OPFS 文件校验失败');
                await mark(dir, 'ready'); // No handoff is possible before this succeeds.
                abortCheck(signal);
                return { blob, kind, markHandedOff() { handedOff = true; }, release };
            },
            async abort() { closed = true; await release(); },
        };
    } catch (error) { await release(); throw error; }
}

/** Only a failed preflight may select another sink. Once selected, no mid-archive fallback. */
export async function createAdaptiveZipSink({ filename = 'worldbooks.zip', signal, preferOPFS = true, preferWorker = true } = {}) {
    if (!/^[a-zA-Z0-9._-]+\.zip$/i.test(filename) || filename.includes('..')) throw new Error('ZIP 文件名无效');
    abortCheck(signal);
    if (preferOPFS) {
        try { return await openOpfsSink({ filename, signal, preferWorker }); }
        catch (error) { abortCheck(signal); if (error?.name === 'QuotaExceededError') throw error; /* Unsupported preflight only, no valid archive written. */ }
    }
    return createChunkedBlobSink({ signal });
}
