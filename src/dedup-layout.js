/** Small, presentation-only dedup chrome. Scan state and actions stay in panel-dedup. */
export function renderDedupToolbar(state, thresholds) {
    const res = state.result;
    const exactCnt = res?.exactGroups.length || 0;
    const simCnt = res?.similarPairs.length || 0;
    const varCnt = res?.nameVariantGroups.length || 0;
    return `
            <div class="wbo-dedup-topbar">
                <div class="wbo-dedup-topbar-left">
                    <div class="wbo-dedup-topbar-row1">
                        <div class="wbo-dedup-seg wbo-tabs wbo-seg-track" aria-label="去重类别" role="tablist">
                            <button type="button" class="wbo-tab wbo-stitch-seg-btn${state.activeCategory === 'exact' ? ' is-active' : ''}" data-dedup-cat="exact" role="tab" aria-selected="${state.activeCategory === 'exact' ? 'true' : 'false'}">完全一致${res ? ` (${exactCnt})` : ''}</button>
                            <button type="button" class="wbo-tab wbo-stitch-seg-btn${state.activeCategory === 'similar' ? ' is-active' : ''}${state.similarDelta ? ' is-pulse-changed' : ''}" data-dedup-cat="similar" role="tab" aria-selected="${state.activeCategory === 'similar' ? 'true' : 'false'}"><span>高度相似${res ? ` (${simCnt})` : ''}</span>${state.similarDelta && state.similarDelta.changed ? `<span class="wbo-dedup-delta-badge" data-dedup-delta-badge>${state.similarDelta.from} → ${state.similarDelta.to}</span>` : (state.similarDelta ? '<span class="wbo-dedup-delta-dot" data-dedup-delta-badge aria-hidden="true"></span>' : '')}</button>
                            <button type="button" class="wbo-tab wbo-stitch-seg-btn${state.activeCategory === 'variant' ? ' is-active' : ''}" data-dedup-cat="variant" role="tab" aria-selected="${state.activeCategory === 'variant' ? 'true' : 'false'}">同名变体${res ? ` (${varCnt})` : ''}</button>
                        </div>
                    </div>
                    <div class="wbo-dedup-top-actions">
                        <div class="wbo-dedup-threshold-group" data-dedup-threshold role="group" aria-label="相似度阈值">
                            <span class="wbo-dedup-threshold-label">相似度 ≥</span>
                            <div class="wbo-dedup-threshold-pills">
                                ${thresholds.map((val) => {
                                    const pctLabel = `${Math.round(val * 100)}%`;
                                    const active = Math.abs(state.threshold - val) < 0.001;
                                    return `<button type="button" class="wbo-dedup-threshold-btn${active ? ' is-active' : ''}" data-dedup-threshold-val="${val}" aria-pressed="${active ? 'true' : 'false'}">${pctLabel}</button>`;
                                }).join('')}
                            </div>
                        </div>
                        <div class="wbo-dedup-action-row">
                            <label class="wbo-stitch-check-label wbo-dedup-skip-chip">
                                <input type="checkbox" class="wbo-stitch-checkbox" data-dedup-skip-bound ${state.skipBoundBooks ? 'checked' : ''} ${state.scanning ? 'disabled' : ''}>
                                <span>跳过已绑</span>
                            </label>
                            <button type="button" class="wbo-stitch-chip-btn ${state.scanning ? 'is-danger' : 'is-primary'}" data-dedup-start>
                                ${state.scanning ? '停止扫描' : (state.thresholdDirty || res || state.fingerprints ? '重新扫描' : '开始扫描')}
                            </button>
                        </div>
                    </div>
                </div>
            </div>`;
}

export function renderDedupIntro() {
    return `
                <div class="wbo-empty-state wbo-dedup-intro">
                    <p>扫描本地世界书，按类别查找重复与相似副本：</p>
                    <ul>
                        <li><strong>完全一致</strong>：条目内容、顺序及世界书设置完全相同，支持一键勾选冗余副本；</li>
                        <li><strong>高度相似</strong>：新版旧版、包含关系，支持全幅条目对比或直接跳双栏缝合；</li>
                        <li><strong>同名变体</strong>：去除 <code>(1)</code> / <code>副本</code> / <code>v2</code> 后同名的多版本世界书。</li>
                    </ul>
                </div>
            `;
}

export function captureDedupCardAnchor(container) {
    if (!container) return null;
    const box = container.getBoundingClientRect();
    let anchor = null;
    for (const card of container.querySelectorAll('.wbo-dedup-card[data-dedup-card]')) {
        const rect = card.getBoundingClientRect();
        if (!(rect.height > 0) || rect.bottom <= box.top + 0.5 || rect.top >= box.bottom - 0.5) continue;
        if (!anchor || rect.top < anchor.top) {
            anchor = {
                top: rect.top,
                key: card.getAttribute('data-dedup-card'),
                offset: rect.top - box.top,
            };
        }
    }
    return anchor ? { key: anchor.key, offset: anchor.offset } : null;
}

export function restoreDedupCardAnchor(container, savedAnchor, fallbackTop) {
    if (!container) return;
    if (savedAnchor?.key) {
        const card = [...container.querySelectorAll('.wbo-dedup-card[data-dedup-card]')]
            .find((el) => el.getAttribute('data-dedup-card') === savedAnchor.key);
        if (card && card.getClientRects().length > 0) {
            const box = container.getBoundingClientRect();
            const currentOffset = card.getBoundingClientRect().top - box.top;
            const maxScroll = Math.max(0, (container.scrollHeight || 0) - (container.clientHeight || 0));
            container.scrollTop = Math.max(0, Math.min(maxScroll, container.scrollTop + currentOffset - Number(savedAnchor.offset || 0)));
            return;
        }
    }
    const maxScroll = Math.max(0, (container.scrollHeight || 0) - (container.clientHeight || 0));
    container.scrollTop = Math.max(0, Math.min(maxScroll, Number(fallbackTop) || 0));
}


export function syncDedupToolbar(root, state, thresholds) {
    const toolbar = document.createElement('div');
    toolbar.innerHTML = renderDedupToolbar(state, thresholds);
    for (const selector of ['[data-dedup-cat]', '[data-dedup-threshold-val]', '[data-dedup-skip-bound]', '[data-dedup-start]']) {
        const fresh = toolbar.querySelectorAll(selector);
        root.querySelectorAll(selector).forEach((node,i) => {
            const next = fresh[i];
            node.className = next.className;
            for (const attr of ['aria-selected', 'aria-pressed']) if(next.hasAttribute(attr)) node.setAttribute(attr,next.getAttribute(attr));
            if(node instanceof HTMLInputElement) { node.checked=next.checked; node.disabled=next.disabled; }
            else if(node.innerHTML!==next.innerHTML || node.textContent!==next.textContent) { node.textContent=""; node.append(...Array.from(next.childNodes)); }
        });
    }
}
