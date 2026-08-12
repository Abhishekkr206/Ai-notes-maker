"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const config_1 = require("./config");
const pdf_extractor_1 = require("./pdf-extractor");
const gemini_client_1 = require("./gemini-client");
const renderer_1 = require("./renderer");
function derivePageRangeLabel(filePath, pageCount) {
    const basename = path_1.default.basename(filePath, path_1.default.extname(filePath));
    const rangeMatch = basename.match(/(\d+[-–]\d+)/);
    if (rangeMatch) {
        return `Pages ${rangeMatch[1]}`;
    }
    return `Pages 1-${pageCount}`;
}
function formatDuration(milliseconds) {
    const totalSeconds = Math.max(0, Math.round(milliseconds / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    if (hours > 0)
        return `${hours}h ${minutes}m ${seconds}s`;
    if (minutes > 0)
        return `${minutes}m ${seconds}s`;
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
    if (!fs_1.default.existsSync(config_1.CONFIG.outputDir)) {
        fs_1.default.mkdirSync(config_1.CONFIG.outputDir, { recursive: true });
    }
    try {
        const pdfExtractor = new pdf_extractor_1.PdfExtractor();
        const geminiClient = new gemini_client_1.GeminiClient();
        const renderer = new renderer_1.StudyGuideRenderer();
        const generateEnglish = process.env.GENERATE_ENGLISH_NOTES === 'true';
        const batchStartedAt = Date.now();
        for (const rawPath of args) {
            const fileStartedAt = Date.now();
            const pdfInputPath = path_1.default.resolve(rawPath);
            if (!fs_1.default.existsSync(pdfInputPath)) {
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
            const outputFileName = `notes_${path_1.default.basename(pdfInputPath)}`;
            const outputPdfPath = path_1.default.join(config_1.CONFIG.outputDir, outputFileName);
            await renderer.renderPdf(markdownNotes, outputPdfPath, pageRangeLabel);
            if (generateEnglish) {
                console.log('Translating verified Hindi notes to English...');
                const englishNotes = await geminiClient.translateVerifiedNotesToEnglish(markdownNotes);
                const englishOutputFileName = `notes_${path_1.default.basename(pdfInputPath, path_1.default.extname(pdfInputPath))}_english.pdf`;
                const englishOutputPdfPath = path_1.default.join(config_1.CONFIG.outputDir, englishOutputFileName);
                await renderer.renderPdf(englishNotes, englishOutputPdfPath, `${pageRangeLabel} · English`);
                console.log(`   English PDF Output: ${englishOutputPdfPath}`);
            }
            console.log(`\n✅ Completed notes for ${path_1.default.basename(pdfInputPath)}.`);
            console.log(`   PDF Output: ${outputPdfPath}`);
            console.log(`   ⏱ Processing time: ${formatDuration(Date.now() - fileStartedAt)}`);
        }
        console.log(`⏱ Total batch time: ${formatDuration(Date.now() - batchStartedAt)}`);
        console.log('\n====================================================');
        console.log('🎉 PIPELINE COMPLETED SUCCESSFULLY!');
        console.log(`📁 Output directory: ${config_1.CONFIG.outputDir}`);
        console.log('====================================================');
    }
    catch (error) {
        console.error('\n❌ Fatal Pipeline Failure:', error.message || error);
        process.exit(1);
    }
}
main();
