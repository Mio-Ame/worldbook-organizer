/**
 * 诊断上传（作者接收端）。不依赖任何 UI，只由「设置 → 诊断」调用（不绑定任何悬浮入口）。
 *
 * 隐私边界（必须原样展示给用户，不要改写）：
 *   上传内容只包含使用环境（宿主/版本/系统/视口）、插件状态与已脱敏的操作日志；
 *   **不包含**世界书正文、条目内容、角色名、人设与聊天记录。
 */

import { getSettings } from './host.js';
import { setCrumbsPersistence } from './core/crumbs.js';

const DEFAULT_UPLOAD_URL = 'https://wbo-feedback.16738231.workers.dev/feedback/9f3a7c1d';
const DEFAULT_UPLOAD_TOKEN = 'wbo-5cd7abe63c0b4e9d9d613a7630d4a94e';

export const DIAG_PRIVACY_NOTICE = [
    '上传内容只包含：',
    '· 使用环境（宿主、SillyTavern/TauriTavern 版本、系统、视口、插件版本）',
    '· 插件状态与已脱敏的操作日志（动作名与计数，不含正文）',
    '',
    '不包含：世界书正文、条目内容、角色名、人设、聊天记录。',
    '',
    '继续上传吗？',
].join('\n');

/** @returns {{ url: string, token: string }} */
export function resolveUploadTarget() {
    let settings = {};
    try { settings = getSettings() || {}; } catch { settings = {}; }
    return {
        url: String(settings.diagnosticUploadUrl || DEFAULT_UPLOAD_URL).trim(),
        token: String(settings.diagnosticUploadToken || DEFAULT_UPLOAD_TOKEN).trim(),
    };
}

/**
 * 上传一份诊断文本。
 * @param {string} text
 * @returns {Promise<{ ok: boolean, status?: number, id?: string, error?: string }>}
 */
export async function uploadDiagnostic(text) {
    const body = String(text || '');
    if (!body) return { ok: false, error: 'empty' };
    const { url, token } = resolveUploadTarget();
    if (!url) return { ok: false, error: 'no-endpoint' };
    try {
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8', 'x-wbo-token': token },
            body,
        });
        if (!res.ok) return { ok: false, status: res.status };
        // 用户点过一次上传 = 他确实需要诊断，本会话允许面包屑落盘（AGENTS §21）。
        try { setCrumbsPersistence(true); } catch { /* ignore */ }
        const payload = await res.json().catch(() => null);
        return { ok: true, status: res.status, id: payload?.id ? String(payload.id) : '' };
    } catch (err) {
        return { ok: false, error: String(err?.message || err) };
    }
}
