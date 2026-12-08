/**
 * Pure core helpers for AI-assisted Stitch workbench & local preset/worldbook audit (`src/core/stitch-ai.js`).
 * Zero DOM dependencies, zero host writes, lazy-imported only when user opens AI/Audit tools (R41).
 */

import { analyzeEntrySyntax, reconcileCrossEntrySyntax } from './syntax.js';

const READ_MACRO_RE = /\{\{\s*(?:getvar|get_var|getglobalvar|get_global_var)\s*::\s*([^}:]+?)(?:\s*::[^}]*)?\s*\}\}/gi;
const WRITE_MACRO_RE = /\{\{\s*(?:setvar|set_var|addvar|add_var|incvar|decvar|setglobalvar|set_global_var)\s*::\s*([^}:]+?)(?:\s*::[^}]*)?\s*\}\}/gi;
const READ_JS_RE = /\b(?:getvar|getVariable|getGlobalVariable)\s*\(\s*['"]([^'"]+)['"]/gi;
const WRITE_JS_RE = /\b(?:setvar|setVariable|addvar|setGlobalVariable)\s*\(\s*['"]([^'"]+)['"]/gi;
const PHASE_HEADING_RE = /^#{1,3}\s*(?:\[)?\s*Phase\s*\d*\s*(?:【([^】]+)】|[:：\s|-]+([^\n\]]+?))\]?\s*$/im;
const STEP_HEADING_RE = /^#{1,3}\s*(?:\[)?\s*(Step\s*\d+)(?:\s*[:：|\s-]+\s*([^\n\]]*?))?\]?\s*$/im;
const STAGE_ZH_HEADING_RE = /^#{1,3}\s*(?:\[)?\s*(?:步骤|阶段|第[一二三四五六七八九十\d]+步)\s*\d*\s*[:：|\s-]+([^\n\]]+?)\]?\s*$/im;
const COT_BOUNDARY_OPEN_RE = /<\s*(ThinkingProtocols|thinking|think|cot)\b|<!--\s*START:\s*(?:COT|THINKING?)\s*-->|(?:cot|思维链)\s*(?:开启|开始)|开始思考/i;
const COT_BOUNDARY_CLOSE_RE = /<\/\s*(ThinkingProtocols|thinking|think|cot)\s*>|<!--\s*END:\s*(?:COT|THINKING?)\s*-->|(?:cot|思维链)\s*(?:结束|闭合)|思考结束|结束思考|直接呈递/i;
const COT_KEYWORD_RE = /思维链|思路|思考|cot|<think|thought|phase\s*[【:\d]/i;
const BANLIST_TITLE_RE = /禁词|违禁|禁用词|黑名单|词汇黑名单|去坏点|去欧化|语体净化/;
const QUOTED_TOKEN_RE = /[“「`《]([^”」`》\n]{1,12})[”」`》]/g;

/**
 * Determine whether an entry is effectively active (considering preset group master switches).
 * @param {object} entry
 * @param {string} kind
 * @param {Map<string, { id: string, name: string, enabled: boolean }>} groupById
 * @param {Record<string, string>} assignments
 */
export function isEntryEffectivelyActive(entry, kind, groupById, assignments) {
    if (!entry) return false;
    const selfDisabled = entry.disabled !== undefined ? Boolean(entry.disabled) : Boolean(entry.disable);
    if (selfDisabled) return false;
    if (kind === 'preset' && groupById && assignments) {
        const gid = String(assignments[String(entry.uid)] ?? '').trim();
        if (gid && groupById.has(gid) && groupById.get(gid)?.enabled === false) {
            return false;
        }
    }
    return true;
}

function summarizeContent(content, maxLen = 72) {
    const line = String(content ?? '').replace(/\s+/g, ' ').trim();
    if (!line) return '（空正文）';
    return line.length > maxLen ? `${line.slice(0, maxLen)}…` : line;
}

function detectWrapperBounds(entries) {
    const openers = [];
    const bounds = [];
    const stackByTag = new Map();
    for (let i = 0; i < entries.length; i += 1) {
        const e = entries[i];
        const raw = String(e?.content ?? '').trim();
        if (!raw || raw.length > 260) continue;
        const startComment = raw.match(/<!--\s*START:\s*([A-Z0-9_-]+)\s*-->/i);
        const endComment = raw.match(/<!--\s*END:\s*([A-Z0-9_-]+)\s*-->/i);
        const pureOpenTag = !raw.includes('</') && /^<([A-Za-z0-9_\u4e00-\u9fff-]+)>$/.test(raw)
            ? raw.slice(1, -1)
            : '';
        const pureCloseTag = /^<\/([A-Za-z0-9_\u4e00-\u9fff-]+)>$/.test(raw)
            ? raw.slice(2, -1)
            : '';

        if (startComment) {
            const tag = `comment:${startComment[1].toLowerCase()}`;
            if (!stackByTag.has(tag)) stackByTag.set(tag, []);
            stackByTag.get(tag).push({ uid: String(e.uid), title: String(e.title || ''), tag: startComment[1], index: i });
        } else if (pureOpenTag) {
            const tag = `tag:${pureOpenTag.toLowerCase()}`;
            if (!stackByTag.has(tag)) stackByTag.set(tag, []);
            stackByTag.get(tag).push({ uid: String(e.uid), title: String(e.title || ''), tag: pureOpenTag, index: i });
        }
        if (endComment) {
            const tag = `comment:${endComment[1].toLowerCase()}`;
            const st = stackByTag.get(tag);
            const open = st?.pop();
            if (open) {
                bounds.push({ openUid: open.uid, openTitle: open.title, closeUid: String(e.uid), closeTitle: String(e.title || ''), tag: open.tag });
            }
        } else if (pureCloseTag) {
            const tag = `tag:${pureCloseTag.toLowerCase()}`;
            const st = stackByTag.get(tag);
            const open = st?.pop();
            if (open) {
                bounds.push({ openUid: open.uid, openTitle: open.title, closeUid: String(e.uid), closeTitle: String(e.title || ''), tag: open.tag });
            }
        }
    }
    for (const st of stackByTag.values()) {
        for (const item of st) openers.push(item);
    }
    return { bounds, unclosedBlockOpeners: openers };
}

function parseModularCotHeading(text, fallbackTitle = '') {
    const src = String(text ?? '');
    const stepMatch = src.match(STEP_HEADING_RE);
    if (stepMatch) {
        const sub = String(stepMatch[2] || '').trim();
        return {
            styleKind: 'step',
            phaseName: sub ? `${stepMatch[1].trim()}: ${sub}` : stepMatch[1].trim(),
            headingSample: stepMatch[0].trim(),
            cleanedSummary: summarizeContent(src.replace(STEP_HEADING_RE, ''), 64),
        };
    }
    const phaseMatch = src.match(PHASE_HEADING_RE);
    if (phaseMatch) {
        return {
            styleKind: 'phase',
            phaseName: String(phaseMatch[1] || phaseMatch[2] || fallbackTitle || '').trim(),
            headingSample: phaseMatch[0].trim(),
            cleanedSummary: summarizeContent(src.replace(PHASE_HEADING_RE, ''), 64),
        };
    }
    const zhMatch = src.match(STAGE_ZH_HEADING_RE);
    if (zhMatch) {
        return {
            styleKind: 'phase',
            phaseName: String(zhMatch[1] || fallbackTitle || '').trim(),
            headingSample: zhMatch[0].trim(),
            cleanedSummary: summarizeContent(src.replace(STAGE_ZH_HEADING_RE, ''), 64),
        };
    }
    return null;
}

function findBestCotBoundary(entries) {
    const opens = [];
    for (let i = 0; i < entries.length; i += 1) {
        const e = entries[i];
        if (!e || e.marker) continue;
        const text = String(e.content ?? '');
        const headProbe = `${String(e.title || '')}\n${text.slice(0, 260)}`;
        const openMatch = headProbe.match(COT_BOUNDARY_OPEN_RE);
        if (openMatch) {
            opens.push({ idx: i, entry: e, tag: String(openMatch[1] || '').toLowerCase() });
        }
        const closeMatch = headProbe.match(COT_BOUNDARY_CLOSE_RE);
        if (closeMatch && opens.length > 0) {
            const closeTag = String(closeMatch[1] || '').toLowerCase();
            let pick = -1;
            if (closeTag) {
                for (let k = opens.length - 1; k >= 0; k -= 1) {
                    if (opens[k].tag === closeTag) { pick = k; break; }
                }
            }
            if (pick < 0) pick = opens.length - 1;
            const openRec = opens[pick];
            opens.length = pick;
            if (i - openRec.idx >= 2) {
                const startText = String(openRec.entry.content ?? '').slice(0, 260);
                const endTag = closeMatch[1] || '';
                const startTag = startText.match(/<\s*(ThinkingProtocols|thinking|think|cot)\b/i)?.[1] || openRec.tag || '';
                return {
                    openIdx: openRec.idx,
                    closeIdx: i,
                    startEntry: openRec.entry,
                    endEntry: e,
                    wrapperTag: endTag || startTag,
                };
            }
        }
    }
    return null;
}

function detectCotStructure(entries, kind, groupById, assignments) {
    const boundary = findBestCotBoundary(entries);

    // 1) Look for modular Step / Phase / Stage entries (inside boundary range if present, else globally)
    const phaseEntries = [];
    for (let i = 0; i < entries.length; i += 1) {
        const e = entries[i];
        if (!e || e.marker) continue;
        const text = String(e?.content ?? '');
        const parsed = parseModularCotHeading(text, e.title);
        if (!parsed) continue;
        const gid = String(assignments?.[String(e.uid)] ?? '').trim();
        const grp = gid ? groupById?.get(gid) : null;
        const inBoundary = Boolean(boundary && i > boundary.openIdx && i < boundary.closeIdx);
        phaseEntries.push({
            uid: String(e.uid),
            index: i,
            inBoundary,
            title: String(e.title || ''),
            styleKind: parsed.styleKind,
            phaseName: parsed.phaseName,
            headingSample: parsed.headingSample,
            groupId: gid,
            groupName: grp?.name || '',
            enabled: isEntryEffectivelyActive(e, kind, groupById, assignments),
            summary: parsed.cleanedSummary,
        });
    }

    const boundaryHeadings = phaseEntries.filter((p) => p.inBoundary);
    if (boundaryHeadings.length >= 2) {
        const activeNodes = boundaryHeadings.filter((p) => p.enabled);
        const activeTargetNodes = activeNodes.length > 0 ? activeNodes : boundaryHeadings;
        const styleKind = boundaryHeadings.some((p) => p.styleKind === 'step') ? 'step' : 'phase';
        const firstGrpName = activeTargetNodes.find((p) => p.groupName)?.groupName || boundaryHeadings.find((p) => p.groupName)?.groupName || '';
        const firstGrpId = activeTargetNodes.find((p) => p.groupId)?.groupId || boundaryHeadings.find((p) => p.groupId)?.groupId || '';
        return {
            type: 'phase_modular',
            styleKind,
            wrapperTag: boundary.wrapperTag,
            groupId: firstGrpId,
            groupName: firstGrpName,
            phaseStyle: activeTargetNodes[0]?.headingSample || boundaryHeadings[0]?.headingSample || '# [Step1:步骤]',
            startUid: String(boundary.startEntry.uid),
            startTitle: String(boundary.startEntry.title || ''),
            endUid: String(boundary.endEntry.uid),
            endTitle: String(boundary.endEntry.title || ''),
            activeCount: activeNodes.length,
            totalCount: boundaryHeadings.length,
            nodes: activeTargetNodes.slice(0, 24),
        };
    }

    if (boundary) {
        const inner = entries
            .slice(boundary.openIdx + 1, boundary.closeIdx)
            .filter((e) => e && !e.marker && String(e.content ?? '').trim())
            .map((e) => ({
                uid: String(e.uid),
                title: String(e.title || ''),
                phaseName: String(e.title || ''),
                headingSample: String(e.content ?? '').split(/\r?\n/)[0]?.trim()?.slice(0, 48) || '',
                groupId: String(assignments?.[String(e.uid)] ?? '').trim(),
                groupName: groupById?.get(String(assignments?.[String(e.uid)] ?? '').trim())?.name || '',
                enabled: isEntryEffectivelyActive(e, kind, groupById, assignments),
                summary: summarizeContent(e.content, 64),
            }));
        if (inner.length >= 2) {
            const activeInner = inner.filter((p) => p.enabled);
            const activeTargetNodes = activeInner.length > 0 ? activeInner : inner;
            return {
                type: 'phase_modular',
                styleKind: 'boundary',
                wrapperTag: boundary.wrapperTag,
                groupId: activeTargetNodes[0]?.groupId || '',
                groupName: activeTargetNodes[0]?.groupName || '',
                phaseStyle: activeTargetNodes[0]?.headingSample || `# ${boundary.startEntry.title || '思考节点'}`,
                startUid: String(boundary.startEntry.uid),
                startTitle: String(boundary.startEntry.title || ''),
                endUid: String(boundary.endEntry.uid),
                endTitle: String(boundary.endEntry.title || ''),
                activeCount: activeInner.length,
                totalCount: inner.length,
                nodes: activeTargetNodes.slice(0, 24),
            };
        }
    }

    if (phaseEntries.length >= 2) {
        // Prefer the active group if multiple Phase/Step groups exist, else the largest group
        const countsByGroup = new Map();
        for (const p of phaseEntries) {
            const k = p.groupId || '__ungrouped__';
            const rec = countsByGroup.get(k) || { active: 0, total: 0, groupName: p.groupName };
            rec.total += 1;
            if (p.enabled) rec.active += 1;
            countsByGroup.set(k, rec);
        }
        let bestGid = phaseEntries[0].groupId || '__ungrouped__';
        let bestScore = -1;
        for (const [k, rec] of countsByGroup.entries()) {
            const score = rec.active * 100 + rec.total;
            if (score > bestScore) {
                bestScore = score;
                bestGid = k;
            }
        }
        const scopedPhases = phaseEntries.filter((p) => (p.groupId || '__ungrouped__') === bestGid);
        const scopedAll = bestGid !== '__ungrouped__'
            ? entries.filter((e) => String(assignments?.[String(e.uid)] ?? '').trim() === bestGid)
            : [];
        const activePhases = scopedPhases.filter((p) => p.enabled);
        const startCandidate = scopedAll.find((e) => !parseModularCotHeading(e.content, e.title) && COT_BOUNDARY_OPEN_RE.test(`${e.title}\n${e.content}`));
        const endCandidate = [...scopedAll].reverse().find((e) => !parseModularCotHeading(e.content, e.title) && COT_BOUNDARY_CLOSE_RE.test(`${e.title}\n${e.content}`));
        const activeTargetNodes = activePhases.length > 0 ? activePhases : scopedPhases;
        const styleKind = scopedPhases.some((p) => p.styleKind === 'step') ? 'step' : 'phase';
        return {
            type: 'phase_modular',
            styleKind,
            wrapperTag: '',
            groupId: bestGid === '__ungrouped__' ? '' : bestGid,
            groupName: countsByGroup.get(bestGid)?.groupName || '',
            phaseStyle: activeTargetNodes[0]?.headingSample || scopedPhases[0]?.headingSample || '## Phase【节点】',
            startUid: startCandidate ? String(startCandidate.uid) : (activeTargetNodes[0]?.uid || ''),
            startTitle: startCandidate ? String(startCandidate.title || '') : '',
            endUid: endCandidate ? String(endCandidate.uid) : (activeTargetNodes[activeTargetNodes.length - 1]?.uid || ''),
            endTitle: endCandidate ? String(endCandidate.title || '') : '',
            activeCount: activePhases.length,
            totalCount: scopedPhases.length,
            nodes: activeTargetNodes.slice(0, 24),
        };
    }

    // 2) Look for monolithic numbered/bulleted CoT prompt
    const scoredMonolithic = entries
        .map((e) => {
            const text = String(e?.content ?? '');
            const title = String(e?.title ?? '');
            const gid = String(assignments?.[String(e.uid)] ?? '').trim();
            const grp = gid ? groupById?.get(gid) : null;
            const looksCot = COT_KEYWORD_RE.test(title)
                || COT_KEYWORD_RE.test(grp?.name || '')
                || COT_KEYWORD_RE.test(text.slice(0, 200));
            if (!looksCot || text.length < 40) return null;
            const numberedSteps = (text.match(/^\s*\d+[.)、]\s+/gm) || []).length;
            const bulletSteps = (text.match(/^\s*[-•*]\s+/gm) || []).length;
            if (numberedSteps < 3 && bulletSteps < 3) return null;
            const wrapperMatch = text.match(/<([A-Za-z0-9_-]{2,32})>[\s\S]*<\/\1>/);
            const active = isEntryEffectivelyActive(e, kind, groupById, assignments);
            return {
                score: (active ? 1000 : 0) + numberedSteps * 10 + bulletSteps * 4,
                uid: String(e.uid),
                title,
                groupId: gid,
                groupName: grp?.name || '',
                wrapperTag: wrapperMatch ? wrapperMatch[1] : '',
                stepFormat: numberedSteps >= bulletSteps ? 'numbered' : 'bullet',
                stepsCount: Math.max(numberedSteps, bulletSteps),
                enabled: active,
                summary: summarizeContent(text, 90),
            };
        })
        .filter(Boolean)
        .sort((a, b) => b.score - a.score);

    if (scoredMonolithic.length > 0) {
        const best = scoredMonolithic[0];
        return {
            type: 'monolithic_numbered',
            groupId: best.groupId,
            groupName: best.groupName,
            mainUid: best.uid,
            mainTitle: best.title,
            wrapperTag: best.wrapperTag,
            stepFormat: best.stepFormat,
            stepsCount: best.stepsCount,
            enabled: best.enabled,
            summary: best.summary,
        };
    }

    return { type: 'none', groupId: '', groupName: '', nodes: [] };
}

/**
 * Build compact context for a loaded target (worldbook or preset), filtering to effective active entries.
 */
export function extractActiveTargetContext({ kind = 'worldbook', name = '', items = [], groupConfig = null } = {}) {
    const groups = Array.isArray(groupConfig?.groups) ? groupConfig.groups : [];
    const assignments = groupConfig?.assignments && typeof groupConfig.assignments === 'object' ? groupConfig.assignments : {};
    const groupById = new Map(groups.map((g) => [String(g.id), { id: String(g.id), name: String(g.name || g.id), enabled: g.enabled !== false }]));

    const enriched = (Array.isArray(items) ? items : []).map((entry, idx) => {
        const gid = String(assignments[String(entry.uid)] ?? '').trim();
        const grp = gid ? groupById.get(gid) : null;
        const active = isEntryEffectivelyActive(entry, kind, groupById, assignments);
        return {
            ...entry,
            index: idx,
            groupId: grp ? grp.id : '',
            groupName: grp ? grp.name : '',
            effectivelyActive: active,
        };
    });

    const activeEntries = enriched.filter((e) => e.effectivelyActive && !e.marker);
    const inactiveCount = enriched.length - activeEntries.length;
    const cotStructure = detectCotStructure(enriched, kind, groupById, assignments);
    const wrapperInfo = detectWrapperBounds(activeEntries);

    // Infer style habits & banlist vocabulary strictly from the loaded active target (zero hardcoded lists).
    let dashCount = 0;
    let totalNonEmptyLen = 0;
    const banTerms = [];
    for (const e of activeEntries) {
        const txt = String(e.content ?? '').trim();
        if (!txt) continue;
        totalNonEmptyLen += txt.length;
        if (/^\s*-\s+/.test(txt)) dashCount += 1;
        if (BANLIST_TITLE_RE.test(String(e.title ?? '')) && banTerms.length < 24) {
            QUOTED_TOKEN_RE.lastIndex = 0;
            let m = QUOTED_TOKEN_RE.exec(txt);
            while (m && banTerms.length < 24) {
                const token = m[1].trim();
                if (token && !banTerms.includes(token)) banTerms.push(token);
                m = QUOTED_TOKEN_RE.exec(txt);
            }
        }
    }
    const avgLength = activeEntries.length > 0 ? Math.round(totalNonEmptyLen / activeEntries.length) : 0;
    const usesLeadingDash = activeEntries.length > 0 && dashCount / activeEntries.length >= 0.35;

    // Detect mutual-exclusion prefixes (e.g. `选-`, `选｜`, `文风-`, `文风·`)
    const prefixCounts = new Map();
    for (const e of enriched) {
        const m = String(e.title ?? '').match(/^([\u4e00-\u9fffA-Za-z0-9]{1,6}[-·｜|])/);
        if (m) prefixCounts.set(m[1], (prefixCounts.get(m[1]) || 0) + 1);
    }
    const commonPrefixes = [...prefixCounts.entries()]
        .filter(([, cnt]) => cnt >= 2)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([p]) => p);

    const groupLines = groups.map((g) => `- [${g.id}] ${g.name}（${g.enabled === false ? '已关' : '已开'}）`);
    const maxSkeleton = 90;
    const skeletonEntries = activeEntries.slice(0, maxSkeleton).map((e) => {
        const grpLabel = e.groupName ? `[组:${e.groupName}]` : '[未分组]';
        const posLabel = kind === 'preset'
            ? `${e.role || 'system'}/pos=${e.position ?? 0}/d=${e.depth ?? 4}`
            : `${e.constant ? '常驻' : '关键词'}/pos=${e.position ?? 0}/d=${e.depth ?? 4}/ord=${e.order ?? 100}`;
        return `- [uid:${e.uid}] ${grpLabel}「${e.title}」(${posLabel}) — ${summarizeContent(e.content, 56)}`;
    });
    if (activeEntries.length > maxSkeleton) {
        skeletonEntries.push(`…其余 ${activeEntries.length - maxSkeleton} 条生效条目省略`);
    }

    const cotStyleLabel = cotStructure.styleKind === 'step'
        ? '分段 Step 式'
        : (cotStructure.styleKind === 'boundary' ? '区块分段式' : '分段 Phase 式');
    const cotLine = cotStructure.type === 'phase_modular'
        ? `${cotStyleLabel}（${cotStructure.groupName ? `分组「${cotStructure.groupName}」id=${cotStructure.groupId || '无'}` : '顺序排列'}${cotStructure.wrapperTag ? `，外壳 <${cotStructure.wrapperTag}>` : ''}，示例「${cotStructure.phaseStyle}」，生效 ${cotStructure.activeCount} 节点${cotStructure.endUid ? `，结束锚点 uid=${cotStructure.endUid}${cotStructure.endTitle ? `「${cotStructure.endTitle}」` : ''}` : ''}）`
        : (cotStructure.type === 'monolithic_numbered'
            ? `单条完整式（条目「${cotStructure.mainTitle}」uid=${cotStructure.mainUid}${cotStructure.wrapperTag ? `，外壳 <${cotStructure.wrapperTag}>` : ''}，${cotStructure.stepsCount} 步）`
            : '未检测到显式思维链结构');

    const skeletonText = [
        `目标：${kind === 'preset' ? '预设' : '世界书'}「${name}」（生效条目 ${activeEntries.length} 条，未生效/关闭 ${inactiveCount} 条）`,
        `思维链结构：${cotLine}`,
        commonPrefixes.length ? `常见互斥/归类前缀：${commonPrefixes.join('、')}` : '',
        wrapperInfo.bounds.length
            ? `成对区块外壳：${wrapperInfo.bounds.slice(0, 6).map((b) => `<${b.tag}>(${b.openTitle} -> ${b.closeTitle})`).join('；')}`
            : '',
        groups.length ? `现有分组：\n${groupLines.join('\n')}` : '当前无分组配置',
        `生效条目骨架：\n${skeletonEntries.join('\n') || '（无生效条目）'}`,
    ].filter(Boolean).join('\n\n');

    return {
        kind,
        name,
        groups: [...groupById.values()],
        totalCount: enriched.length,
        activeCount: activeEntries.length,
        inactiveCount,
        activeEntries,
        allEntries: enriched,
        cotStructure,
        wrapperInfo,
        styleProfile: {
            avgLength,
            usesLeadingDash,
            commonPrefixes,
            sampleBanTerms: banTerms,
        },
        skeletonText,
    };
}

function levenshtein(a, b) {
    const s = String(a ?? '');
    const t = String(b ?? '');
    if (s === t) return 0;
    if (Math.abs(s.length - t.length) > 3) return 99;
    const prev = Array.from({ length: t.length + 1 }, (_, i) => i);
    for (let i = 1; i <= s.length; i += 1) {
        let diag = i - 1;
        prev[0] = i;
        for (let j = 1; j <= t.length; j += 1) {
            const up = prev[j];
            const cost = s[i - 1] === t[j - 1] ? 0 : 1;
            const nextVal = Math.min(up + 1, prev[j - 1] + 1, diag + cost);
            diag = up;
            prev[j] = nextVal;
        }
    }
    return prev[t.length];
}

function scanVariablesInEntries(entries) {
    const reads = new Map();
    const writes = new Map();
    const addRef = (map, varName, isGlobal, entry) => {
        const clean = String(varName ?? '').trim();
        if (!clean || clean.length > 64 || clean.includes('{{')) return;
        const key = `${isGlobal ? 'global' : 'local'}::${clean}`;
        if (!map.has(key)) map.set(key, { name: clean, isGlobal, entries: [] });
        const rec = map.get(key);
        const uid = String(entry.uid);
        if (!rec.entries.some((x) => x.uid === uid)) {
            rec.entries.push({ uid, title: String(entry.title || '(无标题)') });
        }
    };
    const scanRe = (re, text, isGlobalFn, map, entry) => {
        re.lastIndex = 0;
        let m = re.exec(text);
        while (m) {
            const full = m[0];
            addRef(map, m[1], isGlobalFn(full), entry);
            m = re.exec(text);
        }
    };
    for (const e of entries) {
        const text = String(e?.content ?? '');
        if (!text) continue;
        scanRe(READ_MACRO_RE, text, (s) => /global/i.test(s), reads, e);
        scanRe(WRITE_MACRO_RE, text, (s) => /global/i.test(s), writes, e);
        scanRe(READ_JS_RE, text, (s) => /global/i.test(s), reads, e);
        scanRe(WRITE_JS_RE, text, (s) => /global/i.test(s), writes, e);
    }
    return { reads, writes };
}

/**
 * Zero-cost local audit for active entries: syntax closures, variable read/write health, CoT & duplicate hygiene.
 */
export function analyzeLocalAudit({ kind = 'worldbook', name = '', items = [], groupConfig = null, syntaxMap = null } = {}) {
    const ctx = extractActiveTargetContext({ kind, name, items, groupConfig });
    const baseSyntaxMap = new Map();
    for (const e of ctx.allEntries) {
        if (e.marker) continue;
        const uid = String(e.uid);
        baseSyntaxMap.set(
            uid,
            syntaxMap instanceof Map && syntaxMap.has(uid)
                ? syntaxMap.get(uid)
                : analyzeEntrySyntax(e.content),
        );
    }
    const reconciledSyntaxMap = reconcileCrossEntrySyntax(ctx.allEntries, baseSyntaxMap, {
        isActiveFn: (entry) => entry.effectivelyActive,
    });

    const activeIssues = [];
    let disabledSyntaxCount = 0;

    for (const e of ctx.allEntries) {
        if (e.marker) continue;
        const uid = String(e.uid);
        const syn = reconciledSyntaxMap.get(uid);
        const list = Array.isArray(syn?.issues) ? syn.issues : [];
        if (list.length === 0) continue;
        if (!e.effectivelyActive) {
            disabledSyntaxCount += 1;
            continue;
        }
        for (const issue of list) {
            activeIssues.push({
                id: `syn:${uid}:${issue.start}`,
                severity: issue.type === 'bracket' ? 'warn' : 'error',
                category: 'syntax',
                uid,
                title: String(e.title || '(无标题)'),
                line: issue.line,
                message: issue.message,
                suggestion: '检查或闭合标签/宏标记',
            });
        }
    }

    // Variable / macro audit on active entries (cross-checked against inactive entries too)
    const activeVars = scanVariablesInEntries(ctx.activeEntries);
    const inactiveEntries = ctx.allEntries.filter((e) => !e.effectivelyActive && !e.marker);
    const inactiveVars = scanVariablesInEntries(inactiveEntries);

    const undefinedReads = [];
    const unusedWrites = [];
    const similarNameHints = [];

    const allActiveWriteNames = [...activeVars.writes.values()].map((w) => w.name);
    for (const [key, r] of activeVars.reads.entries()) {
        if (activeVars.writes.has(key)) continue;
        const definedInDisabled = inactiveVars.writes.has(key);
        undefinedReads.push({
            ...r,
            definedInDisabled,
        });
        let bestMatch = '';
        let bestDist = 3;
        for (const candidate of allActiveWriteNames) {
            if (candidate.toLowerCase() === r.name.toLowerCase()) {
                bestMatch = candidate;
                bestDist = 0;
                break;
            }
            const d = levenshtein(r.name, candidate);
            if (d > 0 && d < bestDist) {
                bestDist = d;
                bestMatch = candidate;
            }
        }
        if (bestMatch) {
            similarNameHints.push({ readName: r.name, suggestedWriteName: bestMatch, distance: bestDist });
        }
        const firstEntry = r.entries[0] || { uid: '', title: '' };
        activeIssues.push({
            id: `var:undef:${key}`,
            severity: definedInDisabled ? 'info' : 'warn',
            category: 'var',
            uid: firstEntry.uid,
            title: firstEntry.title,
            message: definedInDisabled
                ? `变量「${r.name}」仅在已关闭条目中写入，当前生效条目直接读取可能为空`
                : `生效条目读取了未初始化变量「${r.name}」${bestMatch ? `（疑似「${bestMatch}」？）` : ''}`,
            suggestion: definedInDisabled ? '确认是否需开启对应初始化条目' : '补充初始化 setvar 或修正变量拼写',
        });
    }

    for (const [key, w] of activeVars.writes.entries()) {
        if (!activeVars.reads.has(key)) {
            unusedWrites.push(w);
        }
    }

    // Structural hygiene checks on active entries
    const byNormTitle = new Map();
    for (const e of ctx.activeEntries) {
        const title = String(e.title ?? '').trim();
        const k = title.toLowerCase();
        if (k) {
            if (!byNormTitle.has(k)) byNormTitle.set(k, []);
            byNormTitle.get(k).push(e);
        }
        if (!String(e.content ?? '').trim() && !e.marker) {
            activeIssues.push({
                id: `struct:empty:${e.uid}`,
                severity: 'info',
                category: 'structure',
                uid: String(e.uid),
                title: title || '(无标题)',
                message: `生效条目「${title || e.uid}」正文为空（若仅作占位标题可忽略）`,
                suggestion: '补充正文或确认是否为刻意占位',
            });
        }
    }
    for (const dupes of byNormTitle.values()) {
        if (dupes.length >= 2) {
            activeIssues.push({
                id: `struct:dupe:${dupes[0].uid}`,
                severity: 'info',
                category: 'structure',
                uid: String(dupes[0].uid),
                title: dupes[0].title,
                message: `存在 ${dupes.length} 条同名生效条目「${dupes[0].title}」`,
                suggestion: '确认是否为故意多位置注入或可合并去重',
            });
        }
    }
    for (const opener of ctx.wrapperInfo.unclosedBlockOpeners) {
        activeIssues.push({
            id: `struct:wrap:${opener.uid}`,
            severity: 'warn',
            category: 'cot',
            uid: opener.uid,
            title: opener.title,
            message: `区块开始标识 <${opener.tag}> 在生效条目中未找到配套结束条目`,
            suggestion: '确认闭合标签条目是否漏开或缺失',
        });
    }

    return {
        targetName: name,
        kind,
        activeCount: ctx.activeCount,
        inactiveCount: ctx.inactiveCount,
        disabledSyntaxCount,
        cotStructure: ctx.cotStructure,
        variableAudit: {
            reads: [...activeVars.reads.values()],
            writes: [...activeVars.writes.values()],
            undefinedReads,
            unusedWrites,
            similarNameHints,
        },
        issues: activeIssues,
    };
}

const AI_JSON_SCHEMA = `输出严格 JSON（可用 \`\`\`json 代码块包裹），不要包含其它解释散文：
{
  "summary": "1-2句总结本次建议或改动说明",
  "actions": [
    {
      "type": "create | patch | move | toggle",
      "uid": "现有条目uid（patch/move/toggle必填，create留空）",
      "disableOriginalUid": "可选，采用关旧开新替换原条时填被关闭原条uid",
      "title": "条目标题",
      "content": "完整条目正文（create/patch必填）",
      "groupId": "目标分组id（必须取自现有分组id，未分组留空）",
      "groupName": "目标分组名称",
      "insertAfterUid": "紧邻插在此uid之后（取自骨架中的真实uid）",
      "role": "system | user | assistant",
      "position": 0,
      "depth": 4,
      "order": 100,
      "constant": true,
      "keys": ["仅关键词模式需要"],
      "enabled": true,
      "reason": "简短说明依据"
    }
  ]
}`;

const UNIVERSAL_WRITING_PRINCIPLES = `通用提示词编写规范：
1. 先对照已生效条目骨架，避免职责重叠、避免无意义拆出过多零碎小条；
2. 职责单一、有序排布：分组最前放主干核心规则，细分或校准条款往后排，语义相近条目紧邻摆放；
3. 语体贴合目标：严格观察目标已生效条目的语言习惯与篇幅，保持精炼自然，禁止把目标禁词表词汇带入指令层；
4. 兼顾可执行与泛化：写明「触发条件 → 权衡维度 → 行为落点」，避免空洞文学词，不用僵化动作菜单清单代替角色现场推演，克制无意义的“绝对不/绝不”堆叠（仅对模型顽固格式红线保留清晰边界）；
5. 替换既有规则优先考虑保持原条位置思路或「关旧开新」（新建紧邻原条并关闭原条）。`;

/**
 * Prompt Builder 1: Placement & depth/order recommendation for stitching candidate entries into target.
 */
export function buildStitchPlacementPrompt({ targetContext, candidateEntries = [], userNote = '' }) {
    const systemPrompt = `你是 SillyTavern 预设与世界书结构架构师。请为待缝合条目分析在目标中「最合适的归属分组、紧邻插入位置、position/depth/order/role 参数，以及与现有生效条目的冲突/重复提醒」。
${UNIVERSAL_WRITING_PRINCIPLES}
- 对每一条待缝合条目生成一条 \`type: "create"\` 的动作（如果只是想把某条挪位/改参请用 \`type: "move"\` / \`type: "patch"\`）。\`content\` 可保持原正文（若无需改写可原样带出或省略只保留定位，建议原样带出或简要说明）。
- 如果发现待缝合条目与目标现有某条冲突，请在 \`reason\` 点明冲突点；若应关闭旧条，可填 \`disableOriginalUid\`。
${AI_JSON_SCHEMA}`;

    const banNote = targetContext.styleProfile.sampleBanTerms.length
        ? `\n注意避开目标禁词样例：${targetContext.styleProfile.sampleBanTerms.slice(0, 12).join('、')}`
        : '';

    const candidatesText = candidateEntries.map((e, i) => (
        `[候选 ${i + 1}] uid=${e.uid} | 标题「${e.title}」| 参数(role=${e.role || 'system'}, pos=${e.position ?? 0}, d=${e.depth ?? 4}, ord=${e.order ?? 100}, const=${e.constant !== false})\n正文：\n${String(e.content ?? '').slice(0, 1800)}`
    )).join('\n\n---\n\n');

    const userPrompt = `${targetContext.skeletonText}${banNote}\n\n待缝合条目：\n${candidatesText}${userNote ? `\n\n用户补充要求：${userNote}` : ''}`;
    return { systemPrompt, userPrompt };
}

/**
 * Prompt Builder 2: Adapt source entries into the target preset's detected CoT architecture.
 */
export function buildCotAdaptPrompt({ targetContext, sourceEntries = [], userNote = '' }) {
    const cot = targetContext.cotStructure;
    let cotGuide = '';
    if (cot.type === 'phase_modular') {
        const modeDesc = cot.styleKind === 'step'
            ? '分段 Step 式'
            : (cot.styleKind === 'boundary' ? '区块分段式' : '分段 Phase 式');
        const nodesText = cot.nodes.map((n) => `- [uid:${n.uid}] 「${n.title}」(${n.phaseName}): ${n.summary}`).join('\n');
        cotGuide = `目标采用「${modeDesc}」思维链（${cot.groupName ? `分组「${cot.groupName}」id=${cot.groupId || '无'}` : '顺序分段'}${cot.wrapperTag ? `，思维链外壳 <${cot.wrapperTag}>` : ''}，开始边界 uid=${cot.startUid || '无'}，结束边界 uid=${cot.endUid || '无'}）。
现有生效思维链节点职责地图：
${nodesText}
适配要求：
1. 将来源条目核心要求改写为符合目标风格（如 \`${cot.phaseStyle}\`）的精简思考节点（\`type: "create"\`${cot.groupId ? ` 且 \`groupId: "${cot.groupId}"\`` : ''}，\`insertAfterUid\` 放在开始节点之后、且绝对不能越过思考结束节点 uid=${cot.endUid || '无'}）；
2. 若该维度更适合并入某个现有节点，请输出对该现有节点 \`type: "patch"\`（传入原 \`uid\`），并严防跨节点职责重复或摊薄单节点核心火力。`;
    } else if (cot.type === 'monolithic_numbered') {
        cotGuide = `目标采用「单条完整编号/要点式」思维链（主条目 uid=${cot.mainUid}「${cot.mainTitle}」${cot.wrapperTag ? `，标签 <${cot.wrapperTag}>` : ''}，现有 ${cot.stepsCount} 条步骤）。
适配要求：
- 优先把来源思考要求自然融入现有思维链步骤（输出对该 \`uid: "${cot.mainUid}"\` 的完整改写 \`type: "patch"\`，或在必要时补充为独立步骤条目插在其附近），保留原有外壳标签与格式。`;
    } else {
        cotGuide = `目标暂未检测到固定思维链区块，请分析其已有规则位置与风格，决定是生成独立规则条目还是新建轻量思维链条目并给出合适 \`insertAfterUid\`。`;
    }

    const systemPrompt = `你是 SillyTavern 思维链架构适配助手。请在不破坏目标既有思维链闭合标签和 Phase 分工的前提下，把来源需求/条目改写适配进目标结构。
${UNIVERSAL_WRITING_PRINCIPLES}
${AI_JSON_SCHEMA}`;

    const srcText = sourceEntries.map((e, i) => (
        `[来源 ${i + 1}] 「${e.title}」\n${String(e.content ?? '').slice(0, 2200)}`
    )).join('\n\n---\n\n');

    const banNote = targetContext.styleProfile.sampleBanTerms.length
        ? `\n严格避开目标禁词表词汇：${targetContext.styleProfile.sampleBanTerms.slice(0, 15).join('、')}`
        : '';

    const userPrompt = `${targetContext.skeletonText}\n\n${cotGuide}${banNote}\n\n待适配的来源条目：\n${srcText}${userNote ? `\n\n用户补充要求：${userNote}` : ''}`;
    return { systemPrompt, userPrompt };
}

/**
 * Prompt Builder 3: Write a new entry tailored to the target's existing architecture & style.
 */
export function buildWriteEntryPrompt({
    targetContext,
    category = 'rule',
    requirement = '',
    preferDisableOriginal = true,
}) {
    const categoryHints = {
        rule: '写一条职责单一、可执行且适应全题材的通用核心规则条目。',
        cot_phase: '写一个思维链思考节点（如目标为 Phase 式则沿用其 Phase 标题与风格，并放在思考结束节点之前）。',
        style: '写一个可切换的文风/叙事笔调条目（注意沿用目标文风分组的前缀或包裹习惯）。',
        worldbook: '写一条设定清晰、便于触发检索的世界书条目（可提供合适的常驻/关键词触发与 depth/order 建议）。',
    };
    const cot = targetContext.cotStructure;
    const cotNote = cot.type === 'phase_modular'
        ? `目标思维链为${cot.styleKind === 'step' ? '分段 Step 式' : (cot.styleKind === 'boundary' ? '区块分段式' : 'Phase 分段式')}（${cot.groupName ? `分组「${cot.groupName}」id=${cot.groupId}` : '顺序分段'}，示例「${cot.phaseStyle}」，开始边界 uid=${cot.startUid || '无'}，结束边界 uid=${cot.endUid || '无'}）。`
        : (cot.type === 'monolithic_numbered'
            ? `目标思维链为单条整合式（主条目 uid=${cot.mainUid}「${cot.mainTitle}」）。`
            : '');
    const styleNote = `目标平均条目约 ${targetContext.styleProfile.avgLength || 200} 字，${targetContext.styleProfile.usesLeadingDash ? '条目习惯以 "- " 开头分点' : '按目标常见段落格式撰写'}。`;
    const banNote = targetContext.styleProfile.sampleBanTerms.length
        ? `避免正文或指令中出现目标禁词样例：${targetContext.styleProfile.sampleBanTerms.slice(0, 15).join('、')}。`
        : '';
    const replacePolicy = preferDisableOriginal
        ? '若目标是替代某条既有失效/重叠规则，请采用「关旧开新」：创建新条放在原条正下方，并在动作里填上 `disableOriginalUid`。'
        : '优先创建或精简更新条目，无需保留停用旧版时 `disableOriginalUid` 留空。';

    const systemPrompt = `你是 SillyTavern 预设与世界书条目撰写助手。
${UNIVERSAL_WRITING_PRINCIPLES}
任务类型：${categoryHints[category] || categoryHints.rule}
${replacePolicy}
${AI_JSON_SCHEMA}`;

    const userPrompt = `${targetContext.skeletonText}\n\n风格观察：${styleNote} ${cotNote}\n${banNote}\n\n编写需求：\n${String(requirement ?? '').trim()}`;
    return { systemPrompt, userPrompt };
}

/**
 * Prompt Builder 4: Surgical repair for selected local audit issues (only affected entries sent).
 */
export function buildAuditRepairPrompt({ targetContext, selectedIssues = [], affectedEntries = [], userNote = '' }) {
    const systemPrompt = `你是 SillyTavern 条目与变量格式排错修复助手。请仅针对列出的具体问题和受影响条目输出最小化修改补丁（\`type: "patch"\`，必填原 \`uid\` 与修复后的完整 \`content\`）。
- 严禁擅自改动未出错条目或删减无关设定；
- 如果是标签未闭合/错配，补齐或修正成对标签；
- 如果是变量拼写或未初始化，给出一致的 \`{{setvar::...}}\` / \`{{getvar::...}}\` 修正；
- 如果是结构/开关问题，可用 \`type: "toggle"\` 或 \`type: "patch"\`。
${AI_JSON_SCHEMA}`;

    const issuesText = selectedIssues.map((it, idx) => `${idx + 1}. [${it.severity}] (${it.uid || '全局'} ${it.title || ''}) ${it.message}`).join('\n');
    const entriesText = affectedEntries.map((e) => (
        `[uid:${e.uid}] 「${e.title}」(${e.effectivelyActive ? '已生效' : '未生效'})\n\`\`\`\n${String(e.content ?? '').slice(0, 3200)}\n\`\`\``
    )).join('\n\n');

    const userPrompt = `目标：${targetContext.kind === 'preset' ? '预设' : '世界书'}「${targetContext.name}」\n已发现问题：\n${issuesText}\n\n受影响条目原文：\n${entriesText}${userNote ? `\n\n补充说明：${userNote}` : ''}`;
    return { systemPrompt, userPrompt };
}

/**
 * Extract balanced JSON object string even if surrounded by conversational prose or code fences.
 */
export function parseStitchAiResponse(rawText) {
    const text = String(rawText ?? '').trim();
    if (!text) return { ok: false, error: 'AI 返回内容为空' };

    const candidates = [];
    const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenceMatch) candidates.push(fenceMatch[1].trim());
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
        candidates.push(text.slice(firstBrace, lastBrace + 1));
    }
    candidates.push(text);

    let parsed = null;
    for (const cand of candidates) {
        if (!cand) continue;
        try {
            const obj = JSON.parse(cand);
            if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
                parsed = obj;
                break;
            }
        } catch { /* try next candidate */ }
    }
    if (!parsed) {
        return { ok: false, error: '未能从 AI 回复中解析出合法 JSON（请确认返回包含 summary 与 actions）' };
    }

    const rawActions = Array.isArray(parsed.actions)
        ? parsed.actions
        : (Array.isArray(parsed.entries) ? parsed.entries : (parsed.title || parsed.content ? [parsed] : []));
    const validTypes = new Set(['create', 'patch', 'move', 'toggle']);
    const actions = [];
    for (const item of rawActions) {
        if (!item || typeof item !== 'object') continue;
        const rawType = String(item.type || (item.uid ? 'patch' : 'create')).trim().toLowerCase();
        const type = validTypes.has(rawType) ? rawType : 'create';
        const normRole = ['system', 'user', 'assistant'].includes(String(item.role || '').toLowerCase())
            ? String(item.role).toLowerCase()
            : undefined;
        actions.push({
            type,
            uid: item.uid !== undefined && item.uid !== null ? String(item.uid).trim() : '',
            disableOriginalUid: item.disableOriginalUid ? String(item.disableOriginalUid).trim() : '',
            title: item.title !== undefined ? String(item.title).trim() : (item.name !== undefined ? String(item.name).trim() : ''),
            content: item.content !== undefined ? String(item.content) : undefined,
            groupId: item.groupId !== undefined && item.groupId !== null ? String(item.groupId).trim() : '',
            groupName: item.groupName !== undefined && item.groupName !== null ? String(item.groupName).trim() : '',
            insertAfterUid: item.insertAfterUid !== undefined && item.insertAfterUid !== null ? String(item.insertAfterUid).trim() : '',
            role: normRole,
            position: item.position !== undefined && Number.isFinite(Number(item.position)) ? Number(item.position) : undefined,
            depth: item.depth !== undefined && Number.isFinite(Number(item.depth)) ? Number(item.depth) : undefined,
            order: item.order !== undefined && Number.isFinite(Number(item.order)) ? Number(item.order) : undefined,
            constant: item.constant !== undefined ? Boolean(item.constant) : undefined,
            keys: Array.isArray(item.keys) ? item.keys.map((k) => String(k).trim()).filter(Boolean) : undefined,
            enabled: item.enabled !== undefined ? Boolean(item.enabled) : undefined,
            reason: item.reason ? String(item.reason).trim() : '',
        });
    }

    if (actions.length === 0) {
        return { ok: false, error: 'AI 返回中未包含可执行的建议条目（actions 为空）' };
    }
    return {
        ok: true,
        summary: String(parsed.summary || '').trim(),
        actions,
    };
}
