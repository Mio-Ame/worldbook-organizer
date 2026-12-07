/** Match one opening press to its click, even when synchronous host work is slow. */
export function createDrawerOpeningGesture() {
    let pending = false;
    let protectedClicks = new WeakSet();
    return {
        begin(related) { pending = Boolean(related); },
        capture(event, orphan) {
            protectedClicks.delete(event);
            const protect = pending && orphan;
            pending = false;
            if (protect) protectedClicks.add(event);
            return protect;
        },
        protects(event) { return protectedClicks.has(event); },
        reset() { pending = false; protectedClicks = new WeakSet(); },
    };
}
