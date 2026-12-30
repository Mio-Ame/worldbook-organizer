import assert from 'node:assert/strict';
import test from 'node:test';
import { splitPriority, priorityRow } from '../src/native-filter/picker-priority.js';

test('R16 real deep rows precede gap fill without losing or duplicating any names', () => {
    for (const size of [477,4466]) {
        const books = Array.from({length:size},(_,realName)=>({realName}));
        for (const name of [180,350,471,size-1]) {
            const {head,start,end} = splitPriority(books,180,{name});
            assert.equal(head + end - start,180);
            assert.ok(start <= name && name < end);
            assert.deepEqual([...books.slice(0,head),...books.slice(head,start),...books.slice(start,end),...books.slice(end)],books);
        }
        assert.equal(splitPriority(books,180,{name:80}),null);
        assert.equal(splitPriority(books,180,{name:'removed'}),null);
        assert.equal(priorityRow({}, {saved:3108,anchor:{name:90}}),null);
    }
});
