import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../deploy/feedback-worker.js';

function createMockKV() {
    const store = new Map();
    return {
        store,
        async get(key) {
            return store.has(key) ? store.get(key) : null;
        },
        async put(key, val) {
            store.set(key, val);
        },
        async list({ prefix = '' } = {}) {
            const keys = [...store.keys()]
                .filter((name) => name.startsWith(prefix))
                .map((name) => ({ name }));
            return { keys, list_complete: true };
        },
    };
}

test('feedback worker splits upload vs admin auth, drops ?token= & CORS on GET, validates id & UTF-8 bytes', async () => {
    const KV = createMockKV();
    const env = {
        KV,
        WBO_UPLOAD_TOKEN: 'upload-secret-123',
        WBO_ADMIN_TOKEN: 'admin-secret-456',
    };

    // 1) POST with upload token succeeds
    const postReq = new Request('https://wbo.example/feedback/9f3a7c1d', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', 'x-wbo-token': 'upload-secret-123' },
        body: 'hello diag',
    });
    const postRes = await worker.fetch(postReq, env);
    assert.equal(postRes.status, 200);
    assert.equal(postRes.headers.get('Access-Control-Allow-Origin'), '*');
    const { ok, id } = await postRes.json();
    assert.equal(ok, true);
    assert.match(id, /^[0-9]+-[0-9a-f-]+$/i);

    // 2) GET ?list=1 with query param ?token= or upload token is forbidden
    const badQueryRes = await worker.fetch(
        new Request(`https://wbo.example/feedback/9f3a7c1d?list=1&token=admin-secret-456`),
        env,
    );
    assert.equal(badQueryRes.status, 403);
    assert.equal(badQueryRes.headers.get('Access-Control-Allow-Origin'), null);

    const uploadAsAdminRes = await worker.fetch(
        new Request('https://wbo.example/feedback/9f3a7c1d?list=1', {
            headers: { 'x-wbo-token': 'upload-secret-123' },
        }),
        env,
    );
    assert.equal(uploadAsAdminRes.status, 403);

    // 3) GET ?list=1 & GET ?id= with admin header succeeds without wildcard CORS
    const listRes = await worker.fetch(
        new Request('https://wbo.example/feedback/9f3a7c1d?list=1', {
            headers: { 'x-wbo-token': 'admin-secret-456' },
        }),
        env,
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get('Access-Control-Allow-Origin'), null);
    assert.deepEqual(await listRes.json(), [`diag:${id}`]);

    const itemRes = await worker.fetch(
        new Request(`https://wbo.example/feedback/9f3a7c1d?id=${encodeURIComponent(id)}`, {
            headers: { 'x-wbo-token': 'admin-secret-456' },
        }),
        env,
    );
    assert.equal(itemRes.status, 200);
    assert.equal(itemRes.headers.get('Access-Control-Allow-Origin'), null);
    assert.equal(await itemRes.text(), 'hello diag');

    // 4) Path traversal / malformed id is rejected
    const badIdRes = await worker.fetch(
        new Request('https://wbo.example/feedback/9f3a7c1d?id=../../etc/passwd', {
            headers: { 'x-wbo-token': 'admin-secret-456' },
        }),
        env,
    );
    assert.equal(badIdRes.status, 400);

    // 5) UTF-8 multi-byte payload > 2 MiB is rejected (even though string .length < 2 MiB)
    const bigCjk = '中'.repeat(700_000); // 700k chars, 2.1 MB UTF-8
    const bigRes = await worker.fetch(new Request('https://wbo.example/feedback/9f3a7c1d', {
        method: 'POST',
        headers: { 'x-wbo-token': 'upload-secret-123' },
        body: bigCjk,
    }), env);
    assert.equal(bigRes.status, 413);
});
