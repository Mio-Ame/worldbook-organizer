import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MIN_NODE_MAJOR = 22;
export const MIN_NODE_MINOR = 12;

export function parseNodeVersion(version = process.versions.node) {
    const clean = String(version ?? '').trim().replace(/^v/i, '');
    const [majorRaw = '0', minorRaw = '0', patchRaw = '0'] = clean.split('.');
    return {
        major: Number.parseInt(majorRaw, 10) || 0,
        minor: Number.parseInt(minorRaw, 10) || 0,
        patch: Number.parseInt(patchRaw, 10) || 0,
        raw: clean || String(version ?? ''),
    };
}

export function isSupportedNodeVersion(version = process.versions.node) {
    const { major, minor } = parseNodeVersion(version);
    return major > MIN_NODE_MAJOR || (major === MIN_NODE_MAJOR && minor >= MIN_NODE_MINOR);
}

export function formatUnsupportedNodeMessage(version = process.versions.node) {
    const { raw } = parseNodeVersion(version);
    return [
        `[worldbook-organizer] 当前 Node.js 版本为 v${raw}，不满足测试运行要求（需要 Node.js >= ${MIN_NODE_MAJOR}.${MIN_NODE_MINOR}）。`,
        '较低版本缺少全局 File 等 Web API，会导致测试误报 "File is not defined"。',
        `请升级到 Node.js ${MIN_NODE_MAJOR}.${MIN_NODE_MINOR}+（推荐 Node 22 LTS 或 24 LTS）后重新运行 npm test。`,
    ].join('\n');
}

const DEFAULT_TEST_ARGS = [
    '--max-old-space-size=2048',
    '--test',
    '--test-concurrency=1',
    'tests/*.test.mjs',
    'tests/integration/*.test.mjs',
    'tests/repro/character-card-png-metadata.mjs',
    'tests/repro/worldbook-io.mjs',
];

function main() {
    const args = process.argv.slice(2);
    const checkArg = args.find((arg) => arg.startsWith('--check-node='));
    const versionToCheck = checkArg ? checkArg.slice('--check-node='.length) : process.versions.node;
    if (!isSupportedNodeVersion(versionToCheck)) {
        console.error(formatUnsupportedNodeMessage(versionToCheck));
        process.exit(1);
    }
    if (checkArg || args.includes('--check-version')) {
        process.exit(0);
    }
    const result = spawnSync(
        process.execPath,
        [...DEFAULT_TEST_ARGS, ...args],
        { stdio: 'inherit', shell: false },
    );
    if (result.error) {
        console.error(result.error);
        process.exit(1);
    }
    process.exit(result.status ?? 1);
}

const isEntrypoint = process.argv[1]
    && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) {
    main();
}
