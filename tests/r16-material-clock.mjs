import assert from 'node:assert/strict';

export async function shellBlur(cdp, desktop) {
    const [ios, coarse] = await cdp.evalFn(() => [
        CSS.supports('-webkit-touch-callout', 'none'), matchMedia('(pointer: coarse)').matches,
    ]);
    return ios ? 'none' : 'blur(' + (coarse ? 14 : desktop) + 'px)';
}

// Only drive the open surface's 15 s CSSOM poll. Keep animation frames and all other timers real.
export async function installMaterialClock(cdp) {
    await cdp.evalFn(() => {
        const set = window.setInterval;
        const clear = window.clearInterval;
        const polls = new Map();
        let next = -1;
        window.setInterval = (fn, ms, ...args) => {
            if (ms !== 15000) return set.call(window, fn, ms, ...args);
            polls.set(--next, () => fn(...args));
            return next;
        };
        window.clearInterval = id => {
            if (!polls.delete(id)) clear.call(window, id);
        };
        window.advanceMaterialPoll = async () => {
            const count = polls.size;
            const mutations = new MutationObserver(() => {});
            mutations.observe(document.body, { childList: true, subtree: true });
            for (const fire of [...polls.values()]) fire();
            const additions = mutations.takeRecords().reduce((n, r) => n + r.addedNodes.length, 0);
            mutations.disconnect();
            for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
            return { count, additions };
        };
    });
    return async (open = true) => {
        const sample = await cdp.evalFn(() => window.advanceMaterialPoll());
        assert.equal(sample.count, open ? 1 : 0, JSON.stringify(sample));
        return sample.additions;
    };
}
