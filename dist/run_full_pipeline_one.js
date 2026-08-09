"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const pdf_extractor_1 = require("./pdf-extractor");
const gemini_client_1 = require("./gemini-client");
const renderer_1 = require("./renderer");
const config_1 = require("./config");
async function main() {
    const pdfPath = path_1.default.resolve(process.cwd(), 'pdf1_3-20.pdf');
    if (!fs_1.default.existsSync(pdfPath)) {
        console.error('PDF not found at', pdfPath);
        process.exit(1);
    }
    fs_1.default.mkdirSync(config_1.CONFIG.outputDir, { recursive: true });
    const extractor = new pdf_extractor_1.PdfExtractor();
    const gemini = new gemini_client_1.GeminiClient();
    const renderer = new renderer_1.StudyGuideRenderer();
    const rawPath = path_1.default.join(config_1.CONFIG.outputDir, 'pdf1_3-20.raw.for_gemini.txt');
    const latestExtractionPath = path_1.default.join(config_1.CONFIG.outputDir, 'pdf1_3-20.extracted.new.txt');
    let pdfText;
    if (process.env.REUSE_LATEST_EXTRACTION === 'true' && fs_1.default.existsSync(latestExtractionPath)) {
        console.log('Using latest OCR extraction from', latestExtractionPath);
        pdfText = fs_1.default.readFileSync(latestExtractionPath, 'utf-8');
        const nativeReferences = await extractor.extractNativeNumericReferences(pdfPath);
        const pageBlocks = pdfText.split(/(?=--- PAGE \d+ ---)/g);
        pdfText = pageBlocks.map((block, index) => {
            const reference = nativeReferences[index - 1] || '';
            return reference ? `${block.trimEnd()}\n\n[PDF NATIVE NUMERIC REFERENCE]\n${reference}\n` : block;
        }).join('\n');
        fs_1.default.writeFileSync(rawPath, pdfText, 'utf-8');
    }
    else if (process.env.REUSE_EXTRACTED_TEXT === 'true' && fs_1.default.existsSync(rawPath)) {
        console.log('Reusing extracted text from', rawPath);
        pdfText = fs_1.default.readFileSync(rawPath, 'utf-8');
    }
    else {
        console.log('Extracting pages...');
        const pages = await extractor.extractPages(pdfPath);
        pdfText = pages.map((t, i) => `--- PAGE ${i + 1} ---\n${t}`).join('\n\n');
        fs_1.default.writeFileSync(rawPath, pdfText, 'utf-8');
    }
    console.log('Wrote raw text for Gemini to', rawPath);
    console.log('Calling Gemini to generate notes (this may take a while)...');
    const notes = await gemini.generateNotesForPdf(pdfText, 'Pages 3-20');
    const mdPath = path_1.default.join(config_1.CONFIG.outputDir, 'notes_pdf1_3-20.regen.md');
    fs_1.default.writeFileSync(mdPath, notes, 'utf-8');
    console.log('Wrote regenerated Markdown to', mdPath);
    const outPdf = path_1.default.join(config_1.CONFIG.outputDir, 'notes_pdf1_3-20.regen.pdf');
    console.log('Rendering PDF...');
    await renderer.renderPdf(notes, outPdf, 'Pages 3-20');
    console.log('Rendered PDF to', outPdf);
}
main().catch((e) => { console.error('Pipeline error:', e); process.exit(1); });
