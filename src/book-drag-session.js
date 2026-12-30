// A drag belongs to one host document. The manager releases it on drop, dragend or disposal.
const sessions = new WeakMap();

export function beginBookDrag(owner, names) {
    sessions.set(owner, [...names]);
}

export const readBookDrag = owner => sessions.get(owner);
export const endBookDrag = owner => sessions.delete(owner);
