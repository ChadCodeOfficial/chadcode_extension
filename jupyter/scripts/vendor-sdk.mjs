// Copies the Node plugin SDK (not published yet) into vendor/plugin-sdk/.
// Re-run after the SDK changes:
//   node scripts/vendor-sdk.mjs [path/to/chad-code/sdk/plugin-typescript]
// Default source: ../../chad-code/sdk/plugin-typescript (a sibling checkout),
// or $CHAD_SDK.
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sdk = resolve(process.argv[2] ?? process.env.CHAD_SDK ?? join(root, '..', '..', 'chad-code', 'sdk', 'plugin-typescript'));
const src = join(sdk, 'src');
if (!existsSync(join(src, 'index.ts'))) {
  console.error(`no SDK at ${sdk} (pass its path)`);
  process.exit(1);
}
const out = join(root, 'vendor', 'plugin-sdk');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const files = readdirSync(src).filter((f) => f.endsWith('.ts'));
for (const f of files) copyFileSync(join(src, f), join(out, f));
writeFileSync(join(out, 'VENDORED.txt'), `Copied from chad-code sdk/plugin-typescript/src by scripts/vendor-sdk.mjs.\nDon't edit: re-run the script.\nFiles: ${files.join(', ')}\n`);
console.log(`vendored ${files.length} files into vendor/plugin-sdk/`);
