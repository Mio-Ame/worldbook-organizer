const newEntryFields = ['title', 'content', 'keys', 'role', 'trigger'];
export function readNewEntryFields(form) {
    return Object.fromEntries(newEntryFields.flatMap((name) => {
        const field = form.querySelector('[data-new-entry-' + name + ']');
        return field ? [[name, field.value]] : [];
    }));
}
export function restoreNewEntryFields(form, fields) {
    for (const [name, value] of Object.entries(fields || {})) {
        const field = form?.querySelector('[data-new-entry-' + name + ']');
        if (field) field.value = value;
    }
}
