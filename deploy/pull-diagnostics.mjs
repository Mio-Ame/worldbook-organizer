#!/usr/bin/env node
/**
 * 自动收取「别人上传的诊断」。
 *
 * 背景（用户 2026-11-30）：诊断直传会把脱敏报告 POST 到 Cloudflare Worker 的 KV，
 * 之前每次都要人到网页面板里翻。这个脚本把「列出 + 下载新增」做完，可手动跑、也可挂计划任务。
 *
 * 用法：
 *   node deploy/pull-diagnostics.mjs                 # 收取全部新增到 ./诊断收集/
 *   node deploy/pull-diagnostics.mjs --out D:\diag   # 指定目录
 *   node deploy/pull-diagnostics.mjs --limit 20      # 只在最近 20 条里找
 *
 * 只读 KV 列表与单条内容，不会删除任何东西。文件名带时间与 id，重复运行只下新条目。
 */
import { mkdirSync, existsSync, writeFileSync, readdirSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

const ID_RE = /^[0-9]+-[0-9a-f-]+$/i;
const ENDPOINT = process.env.WBO_DIAG_URL || 'https://wbo-feedback.16738231.workers.dev/feedback/9f3a7c1d';
const TOKEN = String(process.env.WBO_ADMIN_TOKEN || process.env.WBO_DIAG_TOKEN || '').trim();
if (!TOKEN) {
    console.error('缺少管理员凭据：请先设置环境变量 WBO_ADMIN_TOKEN（或 WBO_DIAG_TOKEN）');
    process.exit(1);
}

const argv = process.argv.slice(2);
const argOf = (name, fallback) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const outDir = resolve(argOf('out', '诊断收集'));
const limit = Number(argOf('limit', '100')) || 100;

mkdirSync(outDir, { recursive: true });
const existing = new Set(readdirSync(outDir));

const res = await fetch(`${ENDPOINT}?list=1`, { headers: { 'x-wbo-token': TOKEN } });
if (!res.ok) {
    console.error(`列出失败：HTTP ${res.status}`);
    process.exit(1);
}
const keys = (await res.json()).slice(-limit);
console.log(`KV 里共 ${keys.length} 条，目标目录 ${outDir}`);

let saved = 0;
for (const key of keys) {
    const id = String(key).replace(/^diag:/, '');
    if (!ID_RE.test(id)) {
        console.warn(`跳过非法诊断 id：${id}`);
        continue;
    }
    const name = `diag-${id}.txt`;
    if (existing.has(name)) continue;
    const file = resolve(join(outDir, name));
    if (!file.startsWith(outDir + sep)) {
        console.warn(`跳过越界路径：${name}`);
        continue;
    }
    const one = await fetch(`${ENDPOINT}?id=${encodeURIComponent(id)}`, { headers: { 'x-wbo-token': TOKEN } });
    if (!one.ok) {
        console.warn(`取不到 ${id}：HTTP ${one.status}`);
        continue;
    }
    const text = await one.text();
    if (existsSync(file)) continue;
    writeFileSync(file, text, 'utf8');
    saved += 1;
    console.log(`已保存 ${name}（${Math.round(text.length / 1024)} KB）`);
}
console.log(saved ? `完成：新增 ${saved} 条` : '完成：没有新条目');
