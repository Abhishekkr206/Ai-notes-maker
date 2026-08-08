"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const pdf_extractor_1 = require("./pdf-extractor");
async function main() {
    const uploadsDir = path_1.default.resolve(process.cwd(), 'uploads');
    const files = fs_1.default.readdirSync(uploadsDir).filter((f) => f.toLowerCase().endsWith('.pdf'));
    const extractor = new pdf_extractor_1.PdfExtractor();
    const fingerprints = [
        'प्रधानमंत्री नरेंद्र मोदरी',
        'शिद्ारमैया',
        'ब्रिक्स युवा परिषद',
    ];
    for (const f of files) {
        const full = path_1.default.join(uploadsDir, f);
        console.log('Testing:', f);
        try {
            const pages = await extractor.extractPages(full);
            const combined = pages.join('\n');
            const found = fingerprints.filter((p) => combined.includes(p));
            const outPath = path_1.default.join(process.cwd(), 'notes_outputs', `${f}.extracted.txt`);
            fs_1.default.mkdirSync(path_1.default.dirname(outPath), { recursive: true });
            fs_1.default.writeFileSync(outPath, pages.map((p, i) => `--- PAGE ${i + 1} ---\n${p}\n`).join('\n'), 'utf-8');
            if (found.length > 0) {
                console.log('MATCH FOUND in', f, '->', found);
                console.log('Wrote extracted dump to', outPath);
                return;
            }
            console.log('No fingerprint match in', f);
        }
        catch (err) {
            console.error('Error processing', f, err);
        }
    }
    console.log('Search complete. No matching file found in uploads.');
}
main().catch((e) => { console.error(e); process.exit(1); });
