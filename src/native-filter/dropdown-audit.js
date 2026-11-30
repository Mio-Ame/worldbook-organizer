/**
 * Pure cause classifier for the C1 clone-dropdown audit (v2.35.237).
 * Kept side-effect free so the six reasons can be unit-tested without a DOM.
 */
export function classifyDropdownCauses(input = {}) {
    const reasons = [];
    const groups = Number(input.groups) || 0;
    const pills = Number(input.pills) || 0;
    if (!input.hasGroupsData || groups <= 0 || pills <= 1) {
        reasons.push('noGroups');
    }
    if (input.groupsSourceMismatch) reasons.push('groupsSourceMismatch');
    if (input.placement === 'results' || input.noWrap) reasons.push('noWrap');
    if (input.impossible) reasons.push('impossible');
    else if (input.reinserted) reasons.push('reinserted');
    if (input.clipped) reasons.push('clipped');
    if (input.rebuilt) reasons.push('rebuiltAfterOpen');
    if ((Number(input.mounted) || 0) > 0 && (Number(input.visibleRows) || 0) === 0) {
        reasons.push('mountFilter');
    }
    return reasons;
}
