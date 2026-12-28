/** Presentation only: keep action bindings and draft semantics in the workbench. */
export function renderStitchEntryFooter({ side, uid, readOnly = false, hasPendingEdit = false }, escapeHtml, deleteIcon = '', duplicateIcon = '') {
    const sideAttr = escapeHtml(side), uidAttr = escapeHtml(uid);
    const disabled = readOnly ? ' disabled title="临时载入的 JSON 只读"' : '';
    const saveClass = hasPendingEdit
        ? 'wbo-stitch-chip-btn wbo-stitch-ie-confirm is-dirty-confirm'
        : 'wbo-stitch-chip-btn wbo-stitch-ie-confirm';
    const saveHidden = hasPendingEdit ? '' : ' hidden';
    // WHY: the top card already owns Compare; four short actions can wrap inside indented narrow cards.
    return `<div class="wbo-stitch-inline-foot">
        <div class="wbo-stitch-inline-foot-left">
            <button type="button" class="wbo-stitch-chip-btn is-danger-outline" data-ie-delete="${sideAttr}" data-uid="${uidAttr}"${disabled}>${deleteIcon}删除</button>
            <button type="button" class="wbo-stitch-chip-btn" data-ie-duplicate${disabled}>${duplicateIcon}复制</button>
        </div>
        <div class="wbo-stitch-inline-foot-right">
            <button type="button" class="${saveClass}" data-ie-save="${sideAttr}" data-uid="${uidAttr}"${disabled}${saveHidden}>确认</button>
        </div>
    </div>`;
}

/** Compact single-row inline icon actions (shared with 属性设置 header row): icon-only delete & duplicate. */
export function renderStitchInlineActionIcons(
    { side, uid, readOnly = false },
    escapeHtml,
    { deleteIcon = '', duplicateIcon = '' } = {},
) {
    const sideAttr = escapeHtml(side), uidAttr = escapeHtml(uid);
    const disabledAttr = readOnly ? ' disabled' : '';
    const delTitle = readOnly ? '临时载入的 JSON 只读' : '删除';
    const dupTitle = readOnly ? '临时载入的 JSON 只读' : '复制';
    return `<button type="button" class="wbo-compact-icon-btn is-danger-outline" data-ie-delete="${sideAttr}" data-uid="${uidAttr}" title="${delTitle}" aria-label="删除"${disabledAttr}>${deleteIcon}</button>`
        + `<button type="button" class="wbo-compact-icon-btn" data-ie-duplicate title="${dupTitle}" aria-label="复制"${disabledAttr}>${duplicateIcon}</button>`;
}
