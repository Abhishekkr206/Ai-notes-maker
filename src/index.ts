import path from 'path';
import fs from 'fs';
import { CONFIG } from './config';
import { PdfExtractor } from './pdf-extractor';
import { GeminiClient } from './gemini-client';
import { StudyGuideRenderer } from './renderer';

function derivePageRangeLabel(filePath: string, pageCount: number): string {
  const basename = path.basename(filePath, path.extname(filePath));
  const rangeMatch = basename.match(/(\d+[-–]\d+)/);
  if (rangeMatch) {
    return `Pages ${rangeMatch[1]}`;
  }
  return `Pages 1-${pageCount}`;
}

function formatDuration(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.round(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

async function main() {
  console.log('====================================================');
  console.log('       HUMANITIES TEXTBOOK TRANSCODER PIPELINE       ');
  console.log('====================================================');

  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.error('\n❌ Error: No input PDF files provided.');
    console.log('\nUsage:');
    console.log('  npm start -- <path-to-pdf-1> <path-to-pdf-2> ...');
    console.log('Example:');
    console.log('  npm start -- ./pdf1_3-20.pdf ./pdf2_21-58.pdf\n');
    process.exit(1);
  }

  if (!fs.existsSync(CONFIG.outputDir)) {
    fs.mkdirSync(CONFIG.outputDir, { recursive: true });
  }

  try {
    const pdfExtractor = new PdfExtractor();
    const geminiClient = new GeminiClient();
    const renderer = new StudyGuideRenderer();
    const generateEnglish = process.env.GENERATE_ENGLISH_NOTES === 'true';
    const batchStartedAt = Date.now();

    for (const rawPath of args) {
      const fileStartedAt = Date.now();
      const pdfInputPath = path.resolve(rawPath);
      if (!fs.existsSync(pdfInputPath)) {
        throw new Error(`Input PDF file not found: ${pdfInputPath}`);
      }

      console.log(`\n📖 Processing input PDF: ${pdfInputPath}`);
      const pageTexts = await pdfExtractor.extractPages(pdfInputPath);
      console.log(`✅ Extracted ${pageTexts.length} pages.`);

      if (pageTexts.length === 0) {
        throw new Error('PDF extraction returned 0 pages.');
      }

      const pageRangeLabel = derivePageRangeLabel(pdfInputPath, pageTexts.length);
      const pdfText = pageTexts.map((text, idx) => `--- PAGE ${idx + 1} ---\n${text}`).join('\n\n');
      const markdownNotes = await geminiClient.generateNotesForPdf(pdfText, pageRangeLabel);

      const outputFileName = `notes_${path.basename(pdfInputPath)}`;
      const outputPdfPath = path.join(CONFIG.outputDir, outputFileName);
      await renderer.renderPdf(markdownNotes, outputPdfPath, pageRangeLabel);

      if (generateEnglish) {
        console.log('Translating verified Hindi notes to English...');
        const englishNotes = await geminiClient.translateVerifiedNotesToEnglish(markdownNotes);
        const englishOutputFileName = `notes_${path.basename(pdfInputPath, path.extname(pdfInputPath))}_english.pdf`;
        const englishOutputPdfPath = path.join(CONFIG.outputDir, englishOutputFileName);
        await renderer.renderPdf(englishNotes, englishOutputPdfPath, `${pageRangeLabel} · English`);
        console.log(`   English PDF Output: ${englishOutputPdfPath}`);
      }

      console.log(`\n✅ Completed notes for ${path.basename(pdfInputPath)}.`);
      console.log(`   PDF Output: ${outputPdfPath}`);
      console.log(`   ⏱ Processing time: ${formatDuration(Date.now() - fileStartedAt)}`);
    }

    console.log(`⏱ Total batch time: ${formatDuration(Date.now() - batchStartedAt)}`);
    console.log('\n====================================================');
    console.log('🎉 PIPELINE COMPLETED SUCCESSFULLY!');
    console.log(`📁 Output directory: ${CONFIG.outputDir}`);
    console.log('====================================================');
  } catch (error: any) {
    console.error('\n❌ Fatal Pipeline Failure:', error.message || error);
    process.exit(1);
  }
}

main();
