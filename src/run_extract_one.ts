import path from 'path';
import fs from 'fs';
import { PdfExtractor } from './pdf-extractor';

async function main() {
  const pdfPath = path.resolve(process.cwd(), 'pdf1_3-20.pdf');
  if (!fs.existsSync(pdfPath)) {
    console.error('PDF not found at', pdfPath);
    process.exit(1);
  }

  const extractor = new PdfExtractor();
  console.log('Extracting pages from', pdfPath);
  const pages = await extractor.extractPages(pdfPath);
  const outPath = path.join(process.cwd(), 'notes_outputs', 'pdf1_3-20.extracted.new.txt');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, pages.map((p, i) => `--- PAGE ${i+1} ---\n${p}\n`).join('\n'), 'utf-8');
  console.log('Wrote extracted pages to', outPath);
}

main().catch((e) => { console.error(e); process.exit(1); });
