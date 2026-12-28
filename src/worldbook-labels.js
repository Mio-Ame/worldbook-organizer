import { SPECIAL_GROUPS } from './core/settings.js';

// Display only. A user group may have exactly the same name as a built-in group.
export function groupLabel(id, name) {
    return id === SPECIAL_GROUPS.CHARACTER ? '角色书' : name;
}

export function bookGroupLabel(book) {
    return groupLabel(book?.groupId, book?.groupName || '未分组');
}

export const ACTIVE_GLOBALS_LABEL = '已开启的全局';
export const GLOBALS_LABEL = '全局';
