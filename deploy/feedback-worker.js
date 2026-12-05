/**
 * 诊断接收端（Cloudflare Worker + KV）。
 * 部署：wrangler deploy（见同目录 README-feedback.md）；KV 绑定名必须是 KV，机密变量 WBO_TOKEN。
 * 只收纯文本、不执行、128 KB 上限、每 IP 每分钟 10 条、30 天自动过期。
 * 路由：POST/GET /feedback/<随机段>；GET ?list=1 列出；GET ?id=<id>读取单条。
 */
const PATH = '/feedback/9f3a7c1d';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type, x-wbo-token',
  'Access-Control-Max-Age': '86400',
};

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (url.pathname !== PATH) return new Response('not found', { status: 404, headers: CORS });
    const token = req.headers.get('x-wbo-token') || url.searchParams.get('token') || '';
    if (token !== env.WBO_TOKEN) return new Response('forbidden', { status: 403, headers: CORS });
    const wantId = url.searchParams.get('id');
    if (req.method === 'GET' && wantId) {
      const stored = await env.KV.get('diag:' + wantId);
      if (!stored) return new Response('not found', { status: 404, headers: CORS });
      return new Response(stored, { headers: { ...CORS, 'Content-Type': 'text/plain;charset=utf-8' } });
    }
    if (req.method === 'GET' && url.searchParams.get('list')) {
      const names = [];
      let cursor = undefined;
      for (let page = 0; page < 20; page += 1) {
        const res = await env.KV.list({ prefix: 'diag:', limit: 1000, cursor });
        for (const k of res.keys) names.push(k.name);
        if (res.list_complete || !res.cursor) break;
        cursor = res.cursor;
      }
      return new Response(JSON.stringify(names), {
        headers: { ...CORS, 'Content-Type': 'application/json' },
      });
    }
    if (req.method !== 'POST') return new Response('method not allowed', { status: 405, headers: CORS });
    const body = await req.text();
    if (!body) return new Response('empty', { status: 400, headers: CORS });
    if (body.length > 512 * 1024) return new Response('too large', { status: 413, headers: CORS });
    const ip = req.headers.get('cf-connecting-ip') || 'unknown';
    const bucket = `rl:${ip}:${Math.floor(Date.now() / 60000)}`;
    const hits = Number(await env.KV.get(bucket)) || 0;
    if (hits >= 10) return new Response('slow down', { status: 429, headers: CORS });
    await env.KV.put(bucket, String(hits + 1), { expirationTtl: 120 });
    const id = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
    await env.KV.put(`diag:${id}`, body, { expirationTtl: 60 * 60 * 24 * 30 });
    return new Response(JSON.stringify({ ok: true, id }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    });
  },
};
