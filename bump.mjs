import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const version = String(process.argv[2] ?? '').trim();
if (!/^\d+\.\d+\.\d+$/.test(version)) {
    console.error('Usage: node bump.mjs <major.minor.patch>');
    process.exit(1);
}

const targets = [
    { file: 'manifest.json', pattern: /("version"\s*:\s*")[^"]+(")/ },
    { file: 'src/style-manifest.js', pattern: /(STYLE_ASSET_VERSION\s*=\s*')[^']+(')/ },
    { file: 'src/native-filter.js', pattern: /(PLUGIN_VERSION\s*=\s*')[^']+(')/ },
    { file: 'style.css', pattern: /(\/\* Worldbook Organizer styles v)\d+\.\d+\.\d+( \*\/)/ },
];

for (const { file, pattern } of targets) {
    const path = resolve(root, file);
    const source = readFileSync(path, 'utf8');
    if (!pattern.test(source)) {
        console.error(`Version pattern not found in ${file}`);
        process.exit(1);
    }
    const next = source.replace(pattern, `$1${version}$2`);
    if (next !== source) writeFileSync(path, next, 'utf8');
    console.log(`${file} -> ${version}`);
}
