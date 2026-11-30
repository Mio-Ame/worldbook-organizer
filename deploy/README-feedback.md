# 诊断接收端（Cloudflare Worker + KV）

用户在「设置 → 诊断」里点「上传详细诊断」→ 直接把**详细诊断**POST 到这里 → 存进 KV（30 天过期）。
扩展里的默认地址与令牌在 `src/diag-upload.js`（`DEFAULT_UPLOAD_URL` / `DEFAULT_UPLOAD_TOKEN`），
设置项 `diagnosticUploadUrl` / `diagnosticUploadToken` 可覆盖成别人的接收端。

## 现在的部署

- Worker 名：`wbo-feedback`
- 地址：`https://wbo-feedback.16738231.workers.dev`
- 路由：`/feedback/9f3a7c1d`
- KV 绑定：`KV` → 命名空间 `WBO_KV`
- 机密变量：`WBO_TOKEN`

## 加固点（都在 `feedback-worker.js` 里）

| 项 | 值 |
| --- | --- |
| 路径 | 只认 `/feedback/9f3a7c1d`，其余一律 404 |
| 令牌 | 请求头 `x-wbo-token`（或 `?token=`）；不匹配 403 |
| 体积 | **512 KB** 上限，超了 413（完整诊断约 100–300 KB，2026-11-30 从 128 KB 抬高） |
| 限速 | 每 IP 每分钟 10 条，超了 429（KV 计数，120 秒过期） |
| 存储 | 只存纯文本，`diag:<id>`，30 天 TTL |
| CORS | 允许 `POST/GET/OPTIONS` 与 `x-wbo-token` 头 |
| 不执行 | 只读写 KV，不 `eval`、不 `fetch` 用户内容 |

## 运维

```bash
# 部署 / 更新
cd deploy && npx wrangler deploy

# 看看收到了什么
curl -H "x-wbo-token: <TOKEN>" "https://wbo-feedback.16738231.workers.dev/feedback/9f3a7c1d?list=1"
curl -H "x-wbo-token: <TOKEN>" "https://wbo-feedback.16738231.workers.dev/feedback/9f3a7c1d?id=<ID>"
```

令牌随扩展公开是不可避免的（客户端必须带着它发请求）。所以真正的防线是：随机路径 + 令牌校验 +
限速 + 体积上限 + 只存文本。收到可疑内容时，`?id=` 读出来确认即可，不要去点里面的链接。
