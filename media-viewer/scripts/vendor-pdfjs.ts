// Copies the parts of Mozilla's PDF.js the PDF page uses into web/vendor/pdfjs.
//   bun scripts/vendor-pdfjs.ts
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const VERSION = '6.5.438';
const WANTED = ['LICENSE', 'build/pdf.min.mjs', 'build/pdf.worker.min.mjs', 'web/pdf_viewer.mjs', 'web/pdf_viewer.css', 'web/images', 'cmaps', 'standard_fonts', 'wasm', 'iccs'];

const out = join(import.meta.dir, '../web/vendor/pdfjs');
const download = mkdtempSync(join(tmpdir(), 'pdfjs-'));
await Bun.$`npm pack pdfjs-dist@${VERSION} --silent && tar -xzf pdfjs-dist-${VERSION}.tgz`.cwd(download);
rmSync(out, { recursive: true, force: true });
for (const file of WANTED) {
  mkdirSync(dirname(join(out, file)), { recursive: true });
  cpSync(join(download, 'package', file), join(out, file), { recursive: true });
}
rmSync(download, { recursive: true });
console.log(`PDF.js ${VERSION} is in web/vendor/pdfjs`);
