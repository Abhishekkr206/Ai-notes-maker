"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const pdf_extractor_1 = require("./pdf-extractor");
async function main() {
    const pdfPath = path_1.default.resolve(process.cwd(), 'pdf1_3-20.pdf');
    if (!fs_1.default.existsSync(pdfPath)) {
        console.error('PDF not found at', pdfPath);
        process.exit(1);
    }
    const extractor = new pdf_extractor_1.PdfExtractor();
    console.log('Extracting pages from', pdfPath);
    const pages = await extractor.extractPages(pdfPath);
    const outPath = path_1.default.join(process.cwd(), 'notes_outputs', 'pdf1_3-20.extracted.new.txt');
    fs_1.default.mkdirSync(path_1.default.dirname(outPath), { recursive: true });
    fs_1.default.writeFileSync(outPath, pages.map((p, i) => `--- PAGE ${i + 1} ---\n${p}\n`).join('\n'), 'utf-8');
    console.log('Wrote extracted pages to', outPath);
}
main().catch((e) => { console.error(e); process.exit(1); });
