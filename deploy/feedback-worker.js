/**
 * 诊断接收端（Cloudflare Worker + KV）。
 * 部署：wrangler deploy（见同目录 README-feedback.md）；KV 绑定名必须是 KV，机密变量 WBO_TOKEN。
 * 只收纯文本、不执行、128 KB 上限、每 IP 每分钟 10 条、30 天自动过期。
 * 路由：POST/GET /feedback/<随机段>；GET ?list=1 列出；GET ?id=<id>读取单条。
 */
const PATH = '/feedback/9f3a7c1d';
const ID_RE = /^[0-9]+-[0-9a-f-]+$/i;
const MAX_BYTES = 2 * 1024 * 1024;
const POST_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type, x-wbo-token',
  'Access-Control-Max-Age': '86400',
};
const NO_CORS = {
  'Cache-Control': 'no-store',
};

async function timingSafeTokenEqual(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !expected) return false;
  const enc = new TextEncoder();
  const [aBuf, bBuf] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(provided)),
    crypto.subtle.digest('SHA-256', enc.encode(expected)),
  ]);
  const a = new Uint8Array(aBuf);
  const b = new Uint8Array(bBuf);
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: POST_CORS });
    if (url.pathname !== PATH) return new Response('not found', { status: 404, headers: NO_CORS });
    const token = req.headers.get('x-wbo-token') || '';
    if (req.method === 'GET') {
      if (!(await timingSafeTokenEqual(token, env.WBO_ADMIN_TOKEN))) {
        return new Response('forbidden', { status: 403, headers: NO_CORS });
      }
      const wantId = url.searchParams.get('id');
      if (wantId) {
        if (!ID_RE.test(wantId)) return new Response('bad id', { status: 400, headers: NO_CORS });
        const stored = await env.KV.get('diag:' + wantId);
        if (!stored) return new Response('not found', { status: 404, headers: NO_CORS });
        return new Response(stored, { headers: { ...NO_CORS, 'Content-Type': 'text/plain;charset=utf-8' } });
      }
      if (url.searchParams.get('list')) {
        const names = [];
        let cursor = undefined;
        for (let page = 0; page < 20; page += 1) {
          const res = await env.KV.list({ prefix: 'diag:', limit: 1000, cursor });
          for (const k of res.keys) names.push(k.name);
          if (res.list_complete || !res.cursor) break;
          cursor = res.cursor;
        }
        return new Response(JSON.stringify(names), {
          headers: { ...NO_CORS, 'Content-Type': 'application/json' },
        });
      }
      return new Response('bad request', { status: 400, headers: NO_CORS });
    }
    if (req.method !== 'POST') return new Response('method not allowed', { status: 405, headers: POST_CORS });
    const uploadSecret = env.WBO_UPLOAD_TOKEN || env.WBO_TOKEN;
    if (!(await timingSafeTokenEqual(token, uploadSecret))) {
      return new Response('forbidden', { status: 403, headers: POST_CORS });
    }
    const cl = Number(req.headers.get('content-length') || 0);
    if (Number.isFinite(cl) && cl > MAX_BYTES) {
      return new Response('too large', { status: 413, headers: POST_CORS });
    }
    const body = await req.text();
    if (!body) return new Response('empty', { status: 400, headers: POST_CORS });
    if (new TextEncoder().encode(body).byteLength > MAX_BYTES) {
      return new Response('too large', { status: 413, headers: POST_CORS });
    }
    const ip = req.headers.get('cf-connecting-ip') || 'unknown';
    const bucket = `rl:${ip}:${Math.floor(Date.now() / 60000)}`;
    const hits = Number(await env.KV.get(bucket)) || 0;
    if (hits >= 10) return new Response('slow down', { status: 429, headers: POST_CORS });
    await env.KV.put(bucket, String(hits + 1), { expirationTtl: 120 });
    const id = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
    await env.KV.put(`diag:${id}`, body, { expirationTtl: 60 * 60 * 24 * 30 });
    return new Response(JSON.stringify({ ok: true, id }), {
      headers: { ...POST_CORS, 'Content-Type': 'application/json' },
    });
  },
};
