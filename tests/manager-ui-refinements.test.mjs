import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('diff jump popover mounts immediately before the comparison stage', () => {
    const source = read('src/panel-stitch-diff.js');
    assert.match(source, /const stage = root\.querySelector\('\.wbo-diffview-stage'\);\s*stage \? root\.insertBefore\(pop, stage\) : root\.appendChild\(pop\);/);
});

test('fixed or equal-title diff pairs use compact role headers without duplicate pickers', () => {
    const source = read('src/panel-stitch-diff.js');
    assert.match(source, /const pairedHeader = Boolean\(state\.leftDraft && state\.rightDraft && \(fixedNavigationSet \|\| !titleMismatch\)\)/);
    assert.match(source, /const pickHtml = pairedHeader\s*\? ''\s*:\s*renderDiffEntryPicker/);
    assert.match(source, /is-paired-role/);
    assert.match(source, /属性设置<span data-diff-meta-count>/);
    assert.match(source, /data-diff-field="\$\{side\}:enabled"/);
    assert.match(read('styles/93-compare-editor.css'), /\.wbo-diffview-col-head:has\(\.wbo-diffview-col-title\.is-paired-role\)\s*\{[^}]*flex-wrap:\s*nowrap/);
});

test('batch import and Token occupancy stay available from the tools menu, and batch buttons fill two rows in both states', () => {
    const source = read('src/panel-manager.js');
    assert.match(source, /class="wbo-tool-btn" id="wbo-mgr-batch-import-btn" data-header-tool="import" data-action="batch-import" role="menuitem" title="批量导入世界书"[\s\S]*?<span>导入<\/span>/);
    assert.match(source, /id="wbo-mgr-token-btn" data-header-tool="token" data-action="open-token-inspector" role="menuitem"/);
    assert.match(source, /id="wbo-mgr-tools-menu" role="menu"[\s\S]*?data-action="batch-import"[\s\S]*?data-action="open-token-inspector"/);
    assert.match(source, /class="wbo-mgr-list-tools"[\s\S]*?id="wbo-mgr-show-char"[\s\S]*?data-action="toggle-batch-mode"/);
    assert.doesNotMatch(source, /class="wbo-mgr-list-tools"[\s\S]*?data-action="batch-import"/);
    const actions = source.match(/<div class="wbo-batch-bar-actions">([\s\S]*?)<\/div>/)?.[1] || '';
    const orderedIds = ['wbo-batch-move-btn', 'wbo-batch-ungroup-btn', 'wbo-batch-compare-pair-btn', 'wbo-batch-stitch-pair-btn', 'wbo-batch-export-btn', 'wbo-batch-del-btn'];
    const positions = orderedIds.map((id) => actions.indexOf(id));
    assert.ok(positions.every((position) => position >= 0));
    assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
    assert.match(source, /wbo-batch-top-actions[\s\S]*?全选 \(0\)[\s\S]*?退出多选/);
    const style = read('styles/20-manager-lists.css');
    assert.match(style, /\.wbo-manager-modal \.wbo-batch-bar-actions\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
    assert.match(style, /\.wbo-manager-modal \.wbo-batch-bar\.has-pair-actions \.wbo-batch-bar-actions\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
    assert.match(read('src/panel-manager-list.js'), /classList\.toggle\('has-pair-actions', panel\.batchMode && count === 2\)/);
    assert.match(style, /\.wbo-manager-modal \.wbo-batch-top-actions > \.wbo-batch-done-btn\s*\{[^}]*background:\s*var\(--wbo-accent-soft\);[^}]*color:\s*var\(--wbo-accent\)/);
});

test('new groups use an inline empty-group form from both group entry points', () => {
    const panel = read('src/panel-manager.js');
    const dialogs = read('src/panel-manager-dialogs.js');
    assert.match(panel, /case 'create-group':\s*\{\s*openInlineGroupCreateRow\(modal\.querySelector\('\.wbo-mgr-subbar'\)\)/);
    assert.match(dialogs, /#wbo-gm-new-btn'\)\?\.addEventListener\('click', \(\) => openInlineGroupCreateRow\(modal\.querySelector\('\.wbo-pinned-top'\)\)/);
    assert.match(dialogs, /row\.className = 'wbo-inline-group-create'/);
    assert.match(dialogs, /row\.addEventListener\('submit'/);
    assert.match(dialogs, /const created = addCustomGroup\(current, \{ name, color: chosenColor \}\)/);
    assert.match(dialogs, /nameInput\.focus\(\{ preventScroll: true \}\)/);
    assert.match(dialogs, /data-inline-group-cancel/);
    assert.match(dialogs, /wbo-inline-group-palette" role="radiogroup"/);
    assert.match(dialogs, /data-inline-group-color="\$\{esc\(color\)\}"/);
    assert.match(dialogs, /setAttribute\('aria-checked', String\(selected\)\)/);
    assert.match(read('styles/20-manager-lists.css'), /\.wbo-inline-group-swatch\.is-selected/);
    assert.doesNotMatch(dialogs.slice(dialogs.indexOf('function openInlineGroupCreateRow'), dialogs.indexOf('function openCreateOrRenameGroupModal')), /chosenColor\s*=\s*GROUP_COLOR_PALETTE\[\(.*\+\s*1\)/);
    assert.doesNotMatch(dialogs.slice(dialogs.indexOf("#wbo-gm-new-btn'"), dialogs.indexOf("#wbo-gm-close-btn'")), /openCreateOrRenameGroupModal/);
});

test('replacement dialogs mount as soon as inserted and detach on close', () => {
    const source = read('src/character-replace-dialog.js');
    assert.match(source, /const openDialogSelector = 'dialog';/);
    assert.match(source, /function attach\(dialog\)\s*\{\s*if \(!dialog\.isConnected \|\| mounted\.has\(dialog\) \|\| \(closedDialogs\.has\(dialog\) && !dialog\.open\)\) return;/);
    assert.match(source, /entry\.wasOpen && !dialog\.open/);
    assert.match(source, /closedDialogs\.add\(dialog\)/);
    assert.match(source, /canMeasure = Boolean\(controls\?\.closest\('dialog'\)\?\.open\)/);
});

test('one-sided replacement greeting cards render full pure text and stay top aligned', () => {
    const sections = read('src/character-replace-sections.js');
    const oneSided = sections.slice(sections.indexOf('function renderGreetingCard'), sections.indexOf('function renderFieldRow'));
    assert.match(oneSided, /compare = plainReadingText\(row\.oldText \?\? row\.newText\)/);
    assert.doesNotMatch(oneSided, /compactReaderHtml\(reader, key\)/);
    const style = read('styles/81-character-replace.css');
    assert.match(style, /\.wbo-greeting-focus-scroll > \.wbo-replace-content-card:is\(\.is-old-only, \.is-new-only\)\s*\{[^}]*justify-content:\s*flex-start;[^}]*align-content:\s*start;/);
});

test('comparison numeric inputs remain fixed and iOS placeholders use muted theme tokens', () => {
    const stitch = read('styles/90-stitch-dedup.css');
    assert.match(stitch, /\.wbo-diffview-field > \.wbo-input:not\(\.wbo-stitch-num-input\)/);
    assert.match(stitch, /\.wbo-diffview-meta-editor \.wbo-diffview-field\.is-num > \.wbo-stitch-num-input\s*\{[^}]*flex:\s*0 0 64px !important;[^}]*width:\s*64px !important;[^}]*min-width:\s*56px !important;/);
    const compare = read('styles/93-compare-editor.css');
    assert.match(compare, /\.wbo-diffview-col \.wbo-diffview-meta-editor input::placeholder\s*\{[^}]*color:\s*var\(--wbo-st-fg-muted\) !important;[^}]*-webkit-text-fill-color:\s*var\(--wbo-st-fg-muted\) !important;[^}]*opacity:\s*0\.65 !important;[^}]*font-weight:\s*400 !important;/);
});

test('group manager has a compact title badge and no maximize action', () => {
    const manager = read('src/panel-manager.js');
    const dialogs = read('src/panel-manager-dialogs.js');
    const groupDialog = dialogs.slice(dialogs.indexOf('function openManageGroupsModal'), dialogs.indexOf('function openCreateOrRenameGroupModal'));
    assert.match(manager, /wbo-manager-title-mark/);
    assert.match(dialogs, /wbo-modal-title-icon/);
    assert.doesNotMatch(groupDialog, /data-wbo-fullscreen-btn="group-manager"/);
    assert.match(read('styles/20-manager-lists.css'), /\.wbo-gm-floating-panel \.wbo-ai-footer-single \.wbo-ai-footer-left > \.wbo-btn\s*\{[^}]*width:\s*100% !important/);
});

test('R24-35 delete row action is opt-in pinnable shortcut routed through confirmAndDeleteWorldbooks with visible-shortcut menu dedup', () => {
    const listJs = read('src/panel-manager-list.js');
    const actionsJs = read('src/panel-manager-actions.js');
    const managerJs = read('src/panel-manager.js');
    const settingsCore = read('src/core/settings.js');

    assert.doesNotMatch(listJs, /class="[^"]*wbo-book-delete-btn/);
    assert.match(settingsCore, /id:\s*'delete-single-book',[^}]+danger:\s*true,\s*pinnable:\s*true/);
    assert.match(actionsJs, /case 'delete-single-book': await confirmAndDeleteWorldbooks\(\[book\.realName\]\); break;/);
    assert.doesNotMatch(actionsJs, /querySelector\('\.wbo-book-delete-btn'\)/);
    assert.match(actionsJs, /hasVisibleInlineShortcut\('delete-single-book'\)/);
    assert.match(managerJs, /if \(meta && isBookRowShortcutAction\(action\)\) await runBookMoreAction\(action, meta\);/);
});
