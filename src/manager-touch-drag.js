/** Scoped touch gestures for the manager's drag handles, plus row-level long-press start. */
import { isDiagnosticCaptureEnabled, pushDiagTrace } from './core/diag-proxy.js';

/**
 * 手机端拖动排序的手势层（AGENTS §24 / §27）。
 *
 * 起手方式有两条：
 * 1. **手柄即时起手**（桌面 / 有手柄可见时）：按下手柄就进入拖动；
 * 2. **行内长按起手**（手机端手柄被 `display:none` 彻底隐藏）：按住任意行/分组头 **260 ms**
 *    且位移 < 3px 才进入拖动；位移 > 8px 就判定为滚动，让位给列表。
 *
 * iOS 上的三条硬约束（用户 2026-11-30 真机实证）：
 * - **`pointerdown` 里不要 `preventDefault()`**：浏览器会认为你接管了手势，更容易发 `pointercancel`。
 *   只在长按**成功之后**才 `preventDefault()` + `setPointerCapture()`。
 * - 必须处理 `pointercancel` / `lostpointercapture`：iOS 一旦判定为滚动就会发 `pointercancel`，
 *   以前只处理 `pointerup`，手势就永远停在"按下过"的状态，表现为"长按完全没反应"。
 * - 长按成功后加一条 **非被动 `touchmove`** 监听并 `preventDefault()`：iOS 上只有它能真正阻止
 *   滚动接管；`pointermove` 的 `preventDefault()` 对滚动无效。
 *
 * @param {HTMLElement} modal
 * @param {{ start: Function, over: Function, drop: Function, cancel: Function }} handlers
 */
export function bindManagerTouchDrag(modal, { start, over, drop, cancel }) {
    const doc = modal.ownerDocument || globalThis.document;
    let gesture = null;
    let frame = 0;
    let clearDragClickGuard = () => {};
    // WHY: only a completed drag may suppress its own ghost click, never the next physical tap.
    const guardDragClick = (current) => {
        clearDragClickGuard();
        if (!current.fromRow || !doc.addEventListener) return;
        let timer = 0;
        const clear = () => {
            doc.removeEventListener('click', swallow, true);
            doc.removeEventListener('pointerdown', clear, true);
            clearTimeout(timer);
            clearDragClickGuard = () => {};
        };
        const swallow = (ev) => {
            if (ev.detail === 0 || (ev.pointerId != null && ev.pointerId !== current.pointerId)) return;
            if (ev.target !== modal && ev.target !== current.source && !current.source.contains?.(ev.target)) return;
            ev.preventDefault();
            ev.stopPropagation();
            clear();
        };
        clearDragClickGuard = clear;
        doc.addEventListener('click', swallow, true);
        doc.addEventListener('pointerdown', clear, true);
        timer = setTimeout(clear, 600);
    };
    const trace = (label) => { try { if (isDiagnosticCaptureEnabled()) pushDiagTrace(`drag:${label}`); } catch { /* 诊断不可用时不影响手势 */ } };
    const makeEvent = (target, event) => ({ target, clientX: event.clientX, clientY: event.clientY,
        preventDefault() {}, dataTransfer: null });
    const updateTarget = (event) => {
        const hit = doc.elementFromPoint(event.clientX, event.clientY);
        return hit && modal.contains(hit) ? hit : modal;
    };
    const scrollAtEdge = () => {
        frame = 0;
        if (!gesture?.active) return;
        if (modal.isConnected === false || doc?.hidden || modal.getClientRects?.().length === 0) {
            cancelGesture('detached');
            return;
        }
        const { clientX, clientY } = gesture;
        const scroller = modal.matches?.('.wbo-touch-window.is-resized')
            ? modal.querySelector('.wbo-mgr-window-scroll') : modal.querySelector('#wbo-mgr-groups-list');
        const scrollEdge = (el, horizontal = false) => {
            if (!el) return false;
            const bounds = el.getBoundingClientRect();
            const point = horizontal ? clientX : clientY;
            if (horizontal && (clientY < bounds.top || clientY > bounds.bottom)) return false;
            if (!horizontal && (clientX < bounds.left || clientX > bounds.right)) return false;
            const near = horizontal ? bounds.left : bounds.top;
            const far = horizontal ? bounds.right : bounds.bottom;
            const delta = point < near + 30 ? -9 : point > far - 30 ? 9 : 0;
            const key = horizontal ? 'scrollLeft' : 'scrollTop';
            const before = el[key];
            el[key] += delta;
            return el[key] !== before;
        };
        const moved = scrollEdge(scroller);
        const pillsMoved = scrollEdge(modal.querySelector('#wbo-mgr-pills'), true);
        if (moved || pillsMoved) over(makeEvent(updateTarget(gesture), gesture));
        if (gesture?.active) frame = requestAnimationFrame(scrollAtEdge);
    };
    const clearHold = (current) => {
        if (current?.holdTimer) clearTimeout(current.holdTimer);
        if (current) current.holdTimer = 0;
    };
    /** 中止手势：清定时器、放指针、通知面板把占位/高亮收掉。 */
    const cancelGesture = (reason = 'cancel') => {
        clearDragClickGuard();
        if (!gesture) return;
        const current = gesture;
        clearHold(current);
        gesture = null;
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        trace(reason === 'drop' ? 'drop' : 'cancel');
        if (current.active) cancel();
        try {
            if (modal.hasPointerCapture?.(current.pointerId)) modal.releasePointerCapture(current.pointerId);
        } catch { /* ignore */ }
    };
    const finish = (event) => {
        if (!gesture || (event && event.pointerId !== gesture.pointerId)) return;
        const current = gesture;
        if (event?.type === 'pointerup' && current.active) {
            guardDragClick(current);
            clearHold(current);
            gesture = null;
            if (frame) cancelAnimationFrame(frame);
            frame = 0;
            const mapped = makeEvent(updateTarget(event), event);
            over(mapped);
            trace('drop');
            void drop(mapped);
            try {
                if (modal.hasPointerCapture?.(current.pointerId)) modal.releasePointerCapture(current.pointerId);
            } catch { /* ignore */ }
            return;
        }
        cancelGesture(event?.type === 'lostpointercapture' ? 'cancel-lostcap' : 'cancel-up');
    };
    /** 长按到点：只有这里才 preventDefault + 抓指针。 */
    const arm = () => {
        if (!gesture || gesture.active) return;
        gesture.holdTimer = 0;
        gesture.active = true;
        trace('hold');
        try { modal.setPointerCapture?.(gesture.pointerId); } catch { /* ignore */ }
        start(makeEvent(gesture.source, gesture));
        trace('start');
        if (typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(scrollAtEdge);
    };
    const down = (event) => {
        if (gesture || event.isPrimary === false || event.button !== 0
            || !(event.pointerType === 'touch' || event.pointerType === 'pen')) return;
        // 手机端手柄已被 `display:none` 彻底隐藏（AGENTS §24 修订），热区交给行内长按；
        // 桌面仍可从手柄即时拖动。
        const target = event.target && typeof event.target.closest === 'function' ? event.target : null;
        const handle = target?.closest?.('.wbo-drag-handle, .wbo-group-drag-handle') || null;
        // 分组标题那行的"名字/箭头"本身就是一个 <button>（.wbo-group-toggle），
        // 之前一律排除 → 按在组名上永远起不了手，看起来就是"有概率拖不动"（用户 2026-11-30）。
        // 现在：按钮默认排除，但 `.wbo-group-toggle` 例外——长按能起手，起手后吞掉那次 click，
        // 所以短按仍然是"折叠/展开"。
        const actionable = target ? target.closest('button, input, select, textarea, a, label, .wbo-book-actions') : null;
        const groupToggle = target?.closest?.('.wbo-group-toggle') || null;
        const rowLike = !handle && target && (!actionable || groupToggle)
            ? target.closest('.wbo-book-row[data-book], .wbo-group-header[data-drag-group-id]')
            : null;
        const source = handle || rowLike;
        if (!source || !modal.contains(source)) return;
        gesture = { source, pointerId: event.pointerId, x: event.clientX, y: event.clientY,
            clientX: event.clientX, clientY: event.clientY, active: false, holdTimer: 0,
            overTraced: false, fromRow: !handle };
        trace('down');
        if (handle) {
            // 手柄：按下就 preventDefault + 抓指针，但**第一次移动超过 6px 才真正起手**
            // （轻点手柄不该算一次拖动）。
            event.preventDefault();
            try { modal.setPointerCapture?.(event.pointerId); } catch { /* ignore */ }
            return;
        }
        // 行内长按：这里**不** preventDefault、也**不**抓指针（否则更容易被 pointercancel 吃掉）。
        gesture.holdTimer = setTimeout(arm, 260);
    };
    const move = (event) => {
        if (gesture?.pointerId !== event.pointerId) return;
        gesture.clientX = event.clientX;
        gesture.clientY = event.clientY;
        const dist = Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y);
        if (!gesture.active) {
            if (gesture.holdTimer) {
                // 行内长按还没到点：位移 > 8px 就认定用户想滚动，老老实实让位。
                // < 3px（乃至 < 8px）一律继续等长按到点（用户要求：几乎不动就必须能起手）。
                if (dist > 8) {
                    clearHold(gesture);
                    gesture = null;
                    trace('cancel-move');
                }
                return;
            }
            // 手柄起手：等第一次明显移动才真正开始（轻点手柄不算拖动）。
            if (dist < 6) return;
            gesture.active = true;
            start(makeEvent(gesture.source, event));
            trace('start');
            if (typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(scrollAtEdge);
        }
        event.preventDefault();
        if (!gesture.overTraced) {
            gesture.overTraced = true;
            trace('over');
        }
        // 落点即时计算，但**落点元素没变就不重算、不改 class**：
        // 拖动时手指在同一行内移动会触发几十次事件，重复改 class 才是卡顿的来源（用户 2026-11-30）。
        const hitNow = updateTarget(event);
        if (hitNow !== gesture.lastHit) {
            gesture.lastHit = hitNow;
            over(makeEvent(hitNow, event));
        }
    };

    /**
     * 非被动 `touchmove`：长按成功后用它真正阻止 iOS 的滚动接管。
     * pointer 事件的 `preventDefault()` 对滚动无效，只有 touchmove 能拦。
     */
    const onTouchMove = (event) => {
        if (!gesture?.active) return;
        if (event.cancelable) event.preventDefault();
    };
    const blockHandleMenu = (event) => {
        if (event.target.closest?.('.wbo-drag-handle, .wbo-group-drag-handle')) event.preventDefault();
    };
    const onVisibility = () => {
        if (doc?.hidden) cancelGesture('cancel-hidden');
    };
    const listeners = [['pointerdown', down], ['pointermove', move], ['pointerup', finish],
        ['pointercancel', finish], ['lostpointercapture', finish], ['contextmenu', blockHandleMenu],
        ['selectstart', blockHandleMenu]];
    for (const [type, handler] of listeners) modal.addEventListener(type, handler);
    modal.addEventListener('touchmove', onTouchMove, { passive: false });
    doc?.addEventListener?.('visibilitychange', onVisibility);
    return () => {
        cancelGesture('cancel-dispose');
        for (const [type, handler] of listeners) modal.removeEventListener(type, handler);
        modal.removeEventListener('touchmove', onTouchMove);
        doc?.removeEventListener?.('visibilitychange', onVisibility);
    };
}
