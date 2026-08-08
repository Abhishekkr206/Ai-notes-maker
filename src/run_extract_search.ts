import path from 'path';
import fs from 'fs';
import { PdfExtractor } from './pdf-extractor';

async function main() {
  const uploadsDir = path.resolve(process.cwd(), 'uploads');
  const files = fs.readdirSync(uploadsDir).filter((f) => f.toLowerCase().endsWith('.pdf'));
  const extractor = new PdfExtractor();

  const fingerprints = [
    'प्रधानमंत्री नरेंद्र मोदरी',
    'शिद्ारमैया',
    'ब्रिक्स युवा परिषद',
  ];

  for (const f of files) {
    const full = path.join(uploadsDir, f);
    console.log('Testing:', f);
    try {
      const pages = await extractor.extractPages(full);
      const combined = pages.join('\n');
      const found = fingerprints.filter((p) => combined.includes(p));
      const outPath = path.join(process.cwd(), 'notes_outputs', `${f}.extracted.txt`);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, pages.map((p, i) => `--- PAGE ${i+1} ---\n${p}\n`).join('\n'), 'utf-8');
      if (found.length > 0) {
        console.log('MATCH FOUND in', f, '->', found);
        console.log('Wrote extracted dump to', outPath);
        return;
      }
      console.log('No fingerprint match in', f);
    } catch (err) {
      console.error('Error processing', f, err);
    }
  }

  console.log('Search complete. No matching file found in uploads.');
}

main().catch((e) => { console.error(e); process.exit(1); });
