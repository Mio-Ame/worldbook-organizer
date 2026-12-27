#!/usr/bin/env node
/**
 * Independent synthetic diagnostic for large worldbook and entry workloads.
 * This file is intentionally outside the default node:test glob and has no pass/fail time gate.
 */
import { findUnboundCharacterNameMatches } from '../src/core/bindings.js';
import { libraryCase, tiers as stressTiers } from '../tests/library-cases.mjs';
import assert from 'node:assert/strict';
import * as bindingApi from '../src/core/classify.js';
import { availableParallelism } from 'node:os';
import { classifyWorldbooks, normalizeSettings } from '../src/core.js';
import { managerPillSections } from '../src/panel-manager-list.js';
import { applyDraftToggleEntries } from '../src/stitch-draft.js';

const WARMUP_ROUNDS = 5;
const SAMPLE_ROUNDS = 15;
const GROUP_COUNT = 20;
const pad = (value, width = 4) => String(value).padStart(width, '0');

function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function sample(work) {
    let result;
    for (let index = 0; index < WARMUP_ROUNDS; index += 1) result = work();
    const milliseconds = [];
    for (let index = 0; index < SAMPLE_ROUNDS; index += 1) {
        const start = process.hrtime.bigint();
        result = work();
        milliseconds.push(Number(process.hrtime.bigint() - start) / 1e6);
    }
    return {
        medianMs: Number(median(milliseconds).toFixed(3)),
        sampleMs: milliseconds.map((value) => Number(value.toFixed(3))),
        result,
    };
}

function makeLibraryCase(bookCount) {
    const worldNames = Array.from({ length: bookCount }, (_, index) => `benchmark-book-${pad(index)}`);
    const groups = Array.from({ length: GROUP_COUNT }, (_, index) => ({
        id: `benchmark-group-${pad(index, 2)}`,
        name: `Benchmark Group ${pad(index, 2)}`,
    }));
    const assignments = Object.fromEntries(worldNames.map((name, index) => [name, groups[index % groups.length].id]));
    const settings = normalizeSettings({ groups, assignments });
    const bindingMap = new Map();
    for (let index = 0; index < worldNames.length; index += 25) {
        bindingMap.set(worldNames[index], [{
            avatar: `benchmark-character-${pad(index)}`,
            charName: `Benchmark Character ${pad(index)}`,
            source: 'primary',
            orphan: false,
        }]);
    }
    const query = worldNames[Math.floor(worldNames.length / 2)];
    return { worldNames, settings, bindingMap, query };
}

function runLibraryPass(input) {
    const classification = classifyWorldbooks({
        worldNames: input.worldNames,
        bindingMap: input.bindingMap,
        settings: input.settings,
    });
    const sections = managerPillSections(input.settings, classification);
    const matches = sections.flatMap((section) => section.books)
        .filter((book) => book.searchableText.includes(input.query));
    return {
        books: classification.byName.size,
        sections: sections.length,
        searchMatches: matches.length,
    };
}

function makeEntryCase(entryCount) {
    const payload = { entries: {} };
    const uids = [];
    for (let index = 0; index < entryCount; index += 1) {
        const uid = String(index);
        uids.push(uid);
        payload.entries[uid] = {
            uid: index,
            comment: `Benchmark entry ${pad(index)}`,
            content: 'Synthetic body text for batch toggle diagnostics. '.repeat(8),
            disable: true,
        };
    }
    return { payload, uids };
}

function scalingRows(rows) {
    return rows.map((row, index) => {
        if (index === 0) return { ...row, previousScale: null, medianRatio: null, medianPerItemMs: null };
        const previous = rows[index - 1];
        const sizeScale = row.workItems / previous.workItems;
        const medianRatio = row.medianMs / previous.medianMs;
        return {
            ...row,
            previousScale: Number(sizeScale.toFixed(3)),
            medianRatio: Number(medianRatio.toFixed(3)),
            medianPerItemMs: Number((row.medianMs / row.workItems).toFixed(6)),
        };
    });
}

// The same harness also runs in an exported pre-cache checkout.
const tiers = [];
for (const [cards, books] of [[200, 180], [700, 700], [4000, 2500]]) {
    for (const shared of [false, true]) {
        const library = makeLibraryCase(books);
        const characters = Array.from({ length: cards }, (_, i) => ({
            avatar: `card-${i}.png`, name: `Character ${i}`,
            data: { extensions: { world: library.worldNames[i % books] } },
        }));
        const input = {
            characters,
            worldNamesSet: new Set(library.worldNames),
            charLore: characters.map((_, i) => ({ name: `card-${i}`, extraBooks: [library.worldNames[shared ? 0 : (i + 1) % books]] })),
            cachedCharBindings: {}, includeExtraCharBooks: true, includeEmbeddedNameMatch: true,
        };
        const reader = bindingApi.createBindingReader?.() ?? bindingApi.buildCharacterBindingIndex;
        const expected = bindingApi.buildCharacterBindingIndex(input);
        if (shared) assert.equal(expected.get(library.worldNames[0]).length, cards);
        assert.deepEqual(reader(input), expected);
        const rebuild = sample(() => bindingApi.buildCharacterBindingIndex(input).size);
        const repeat = sample(() => reader(input).size);
        const combined = sample(() => {
            library.bindingMap = reader(input);
            return runLibraryPass(library);
        });
        assert.equal(combined.result.books, books);
        assert.equal(combined.result.searchMatches, 1);
        tiers.push({ cards, books, shared, rebuild, repeat, combined });
    }
}

const adversarial = stressTiers.map(([cards, books, bound]) => {
    const { input, worldNames, settings, hits } = libraryCase(cards, books, bound);
    const read = bindingApi.createBindingReader();
    const classify = bindingMap => classifyWorldbooks({ worldNames, settings, bindingMap });
    const rebuild = sample(() => classify(bindingApi.buildCharacterBindingIndex(input)).characterBooks.length);
    const chat = sample(() => classify(read(input)).byName.size);
    const cls = classify(read(input));
    const search = sample(() => [...cls.byName.values()].filter(book => book.searchableText.includes('检索')).length);
    assert.equal(rebuild.result, bound);
    assert.equal(chat.result, books);
    assert.equal(search.result, hits);
    const unbound = sample(() => findUnboundCharacterNameMatches(worldNames, input.characters).length);
    assert.equal(unbound.result, 0);
    return { cards, books, bound, rebuild, chat, search, unbound };
});

const libraryResults = [];
for (const bookCount of [250, 500, 800, 1000]) {
    const input = makeLibraryCase(bookCount);
    const measured = sample(() => runLibraryPass(input));
    libraryResults.push({
        books: bookCount,
        workItems: bookCount,
        medianMs: measured.medianMs,
        sampleMs: measured.sampleMs,
        result: measured.result,
    });
}

const entryResults = [];
for (const entryCount of [500, 1000, 2000]) {
    const input = makeEntryCase(entryCount);
    const measured = sample(() => {
        const result = applyDraftToggleEntries('worldbook', input.payload, input.uids, true);
        return { ok: result.ok, changedEntries: result.summary?.changedCount ?? 0 };
    });
    entryResults.push({
        entries: entryCount,
        selectedEntries: entryCount,
        workItems: entryCount,
        medianMs: measured.medianMs,
        sampleMs: measured.sampleMs,
        result: measured.result,
    });
}

console.log(JSON.stringify({
    diagnostic: 'large-library-synthetic',
    environment: {
        node: process.version,
        platform: process.platform,
        architecture: process.arch,
        availableParallelism: availableParallelism(),
        execArgv: process.execArgv,
        heapUsedAfterRunBytes: process.memoryUsage().heapUsed,
    },
    conditions: {
        warmupRounds: WARMUP_ROUNDS,
        measuredRounds: SAMPLE_ROUNDS,
        median: 'middle sample after numeric sort',
        timingSource: 'process.hrtime.bigint',
        worldbookWorkload: 'classify 20 synthetic groups, select manager sections, and search one exact book title; data construction excluded',
        entryWorkload: 'toggle every selected entry in one keyed synthetic worldbook draft; payload construction excluded',
        thresholds: 'none; diagnostic only',
    },
    complexityAnalysis: {
        library: 'Expected O(B + sum(Gi log Gi)) from a linear classification/search pass plus per-group comparison sorting; with a fixed group count, observed scaling should be near linearithmic in book count.',
        entryToggle: 'Expected O(E + S) for a shallow keyed-entry copy plus selected UID deduplication and lookups, where E is payload entry count and S is selected UID count.',
        interpretation: 'Compare adjacent median ratios against input-size ratios and inspect per-item medians. These are local Node diagnostics, not performance gates or browser/device measurements.',
    },
    bindingWorkload: 'Round-robin primary books plus one distributed or common extra book for every card. Rebuild, unchanged lookup, and unchanged lookup with classification, manager sections and search.',
    tiers,
    adversarial,
    worldbooks: scalingRows(libraryResults),
    entries: scalingRows(entryResults),
}, null, 2));
