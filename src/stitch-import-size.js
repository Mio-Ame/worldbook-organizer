/** Size policy for JSON imports into the Stitch Workbench. Sizes are in bytes. */
export function getStitchJsonImportSizeAction(size, lowMemoryMobile = false) {
    const bytes = Math.max(0, Number(size) || 0);
    const confirmBytes = (lowMemoryMobile ? 8 : 25) * 1024 * 1024;
    const blockBytes = (lowMemoryMobile ? 25 : 80) * 1024 * 1024;
    if (bytes > blockBytes) return { action: 'block', confirmBytes, blockBytes };
    if (bytes > confirmBytes) return { action: 'confirm', confirmBytes, blockBytes };
    return { action: 'allow', confirmBytes, blockBytes };
}
