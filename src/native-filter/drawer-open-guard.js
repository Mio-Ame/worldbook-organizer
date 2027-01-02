import { createSharedThemeObserver } from '../core/theme-observer.js';
import { isDiagnosticCaptureEnabled, pushDiagTrace } from '../core/diag-proxy.js';

/**
 * The host closes an unpinned drawer on any document click, which fires while the opening click
 * of a worldbook dropdown is still settling — the drawer then disappears on the very first click.
 * Re-open it once per opening, but only when the pointer was actually inside the drawer.
 * @returns {{ dispose: () => void }}
 */

export function installDrawerOpenGuard() {
    const drawer = typeof document === 'undefined' ? null : document.getElementById('WorldInfo');
    const timers = [];
    let observer = null;
    let kept = false;
    let pointerInside = false;
    const onPointer = (event) => {
        const target = event.target instanceof Element ? event.target : null;
        pointerInside = Boolean(target && drawer && drawer.contains(target));
    };
    const isClosed = () => Boolean(drawer) && (drawer.classList.contains('closedDrawer')
        || !drawer.classList.contains('openDrawer'));
    const restore = (stage) => {
        if (kept || !drawer || !drawer.isConnected || !isClosed()) return;
        if (!pointerInside && stage !== 'open') return;
        kept = true;
        drawer.classList.add('openDrawer');
        drawer.classList.remove('closedDrawer');
        if (isDiagnosticCaptureEnabled()) pushDiagTrace(`drawer:kept-open@${stage}`);
    };
    if (drawer) {
        document.addEventListener('pointerdown', onPointer, true);
        observer = createSharedThemeObserver(() => restore('mutation'));
        observer.observe(drawer, { attributes: true, attributeFilter: ['class'] });
        for (const delay of [30, 120, 260]) timers.push(setTimeout(() => restore(String(delay)), delay));
    }
    return {
        dispose: () => {
            observer?.disconnect();
            for (const timer of timers.splice(0)) clearTimeout(timer);
            if (typeof document !== 'undefined') document.removeEventListener('pointerdown', onPointer, true);
        },
    };
}
