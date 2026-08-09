import path from 'path';
import fs from 'fs';
import { PdfExtractor } from './pdf-extractor';
import { GeminiClient } from './gemini-client';
import { StudyGuideRenderer } from './renderer';
import { CONFIG } from './config';

async function main() {
  const pdfPath = path.resolve(process.cwd(), 'pdf1_3-20.pdf');
  if (!fs.existsSync(pdfPath)) {
    console.error('PDF not found at', pdfPath);
    process.exit(1);
  }
  fs.mkdirSync(CONFIG.outputDir, { recursive: true });

  const extractor = new PdfExtractor();
  const gemini = new GeminiClient();
  const renderer = new StudyGuideRenderer();

  const rawPath = path.join(CONFIG.outputDir, 'pdf1_3-20.raw.for_gemini.txt');
  const latestExtractionPath = path.join(CONFIG.outputDir, 'pdf1_3-20.extracted.new.txt');
  let pdfText: string;
  if (process.env.REUSE_LATEST_EXTRACTION === 'true' && fs.existsSync(latestExtractionPath)) {
    console.log('Using latest OCR extraction from', latestExtractionPath);
    pdfText = fs.readFileSync(latestExtractionPath, 'utf-8');
    const nativeReferences = await extractor.extractNativeNumericReferences(pdfPath);
    const pageBlocks = pdfText.split(/(?=--- PAGE \d+ ---)/g);
    pdfText = pageBlocks.map((block, index) => {
      const reference = nativeReferences[index - 1] || '';
      return reference ? `${block.trimEnd()}\n\n[PDF NATIVE NUMERIC REFERENCE]\n${reference}\n` : block;
    }).join('\n');
    fs.writeFileSync(rawPath, pdfText, 'utf-8');
  } else if (process.env.REUSE_EXTRACTED_TEXT === 'true' && fs.existsSync(rawPath)) {
    console.log('Reusing extracted text from', rawPath);
    pdfText = fs.readFileSync(rawPath, 'utf-8');
  } else {
    console.log('Extracting pages...');
    const pages = await extractor.extractPages(pdfPath);
    pdfText = pages.map((t, i) => `--- PAGE ${i+1} ---\n${t}`).join('\n\n');
    fs.writeFileSync(rawPath, pdfText, 'utf-8');
  }
  console.log('Wrote raw text for Gemini to', rawPath);

  console.log('Calling Gemini to generate notes (this may take a while)...');
  const notes = await gemini.generateNotesForPdf(pdfText, 'Pages 3-20');
  const mdPath = path.join(CONFIG.outputDir, 'notes_pdf1_3-20.regen.md');
  fs.writeFileSync(mdPath, notes, 'utf-8');
  console.log('Wrote regenerated Markdown to', mdPath);

  const outPdf = path.join(CONFIG.outputDir, 'notes_pdf1_3-20.regen.pdf');
  console.log('Rendering PDF...');
  await renderer.renderPdf(notes, outPdf, 'Pages 3-20');
  console.log('Rendered PDF to', outPdf);
}

main().catch((e) => { console.error('Pipeline error:', e); process.exit(1); });
