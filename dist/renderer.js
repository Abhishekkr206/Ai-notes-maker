"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.StudyGuideRenderer = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const os_1 = __importDefault(require("os"));
const marked_1 = require("marked");
const puppeteer_1 = __importDefault(require("puppeteer"));
const puppeteer_compat_1 = require("./puppeteer-compat");
const config_1 = require("./config");
class StudyGuideRenderer {
    async renderPdf(markdown, outputPdfPath, pageRangeLabel) {
        if (!fs_1.default.existsSync(config_1.CONFIG.outputDir)) {
            fs_1.default.mkdirSync(config_1.CONFIG.outputDir, { recursive: true });
        }
        console.log(`\n📄 Rendering PDF for ${path_1.default.basename(outputPdfPath)}...`);
        const finalMarkdown = (0, config_1.normalizeArabicNumerals)(markdown.trim());
        const outputMarkdownPath = path_1.default.join(config_1.CONFIG.outputDir, `${path_1.default.basename(outputPdfPath, '.pdf')}.md`);
        fs_1.default.writeFileSync(outputMarkdownPath, finalMarkdown, 'utf-8');
        console.log(`📝 Saved Markdown notes: ${outputMarkdownPath}`);
        const bodyHtml = (await marked_1.marked.parse(finalMarkdown, { gfm: true, breaks: false }));
        const fullHtml = `<html lang="hi"><head><meta charset="utf-8"><style>${this.getCss()}</style></head><body>${bodyHtml}</body></html>`;
        console.log('🌐 Launching Puppeteer headless browser for PDF rendering...');
        const profileDir = fs_1.default.mkdtempSync(path_1.default.join(os_1.default.tmpdir(), 'pdf-notes-chrome-'));
        let browser;
        try {
            browser = await puppeteer_1.default.launch({
                headless: true,
                timeout: 120000,
                userDataDir: profileDir,
                args: [
                    '--no-sandbox',
                    '--disable-setuid-sandbox',
                    '--disable-dev-shm-usage',
                    '--no-first-run',
                    '--no-default-browser-check',
                ],
            });
            const page = await browser.newPage();
            (0, puppeteer_compat_1.ensurePageWaitForTimeout)(page);
            await page.setContent(fullHtml, { waitUntil: 'domcontentloaded' });
            await page.pdf({
                path: outputPdfPath,
                format: 'A4',
                margin: {
                    top: '12mm',
                    right: '13mm',
                    bottom: '12mm',
                    left: '13mm',
                },
                printBackground: true,
            });
            console.log(`✨ PDF saved to: ${outputPdfPath}`);
        }
        finally {
            if (browser) {
                try {
                    await browser.close();
                }
                catch (error) {
                    console.warn('Chrome close warning:', error);
                }
            }
            try {
                fs_1.default.rmSync(profileDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
            }
            catch (error) {
                console.warn('Temporary Chrome profile cleanup warning:', error);
            }
        }
    }
    getCss() {
        return `
      @import url('https://fonts.googleapis.com/css2?family=Noto+Sans+Devanagari:wght@400;500;600;700&display=swap');

      html, body {
        margin: 0;
        padding: 0;
        font-family: 'Noto Sans Devanagari', sans-serif;
        color: #111827;
        background: #ffffff;
        font-size: 10.5pt;
        line-height: 1.42;
      }

      body {
        padding: 0;
      }

      h1, h2, h3, h4, h5, h6 {
        font-family: 'Noto Sans Devanagari', sans-serif;
        color: #111827;
        margin-top: 1em;
        margin-bottom: 0.3em;
        line-height: 1.25;
        page-break-after: avoid;
      }

      p, li {
        font-family: 'Noto Sans Devanagari', sans-serif;
        color: #1f2937;
        margin: 0.2em 0;
      }

      ul, ol {
        margin: 0.25em 0 0.35em 1.1em;
      }

      table {
        border-collapse: collapse;
        width: 100%;
        max-width: 100%;
        margin: 0.45em 0;
        table-layout: auto;
        font-size: 0.94em;
      }

      table, th, td {
        border: 1px solid #cbd5e1;
      }

      th, td {
        padding: 0.3em 0.45em;
        text-align: left;
        vertical-align: top;
        overflow-wrap: anywhere;
        word-break: normal;
        min-width: 0;
      }

      thead {
        display: table-header-group;
      }

      tr {
        page-break-inside: avoid;
        break-inside: avoid;
      }

      pre {
        background: #f8fafc;
        padding: 0.9em;
        overflow-x: auto;
      }

      code {
        font-family: 'Noto Sans Devanagari', monospace;
      }

      h1 {
        font-size: 15pt;
        border-bottom: 2px solid #0f172a;
        padding-bottom: 3px;
        margin-top: 0;
      }

      h2 {
        font-size: 13pt;
        color: #1e293b;
        border-bottom: 1px solid #cbd5e1;
        padding-bottom: 2px;
      }

      h3 {
        font-size: 11.5pt;
        color: #334155;
      }

      a {
        color: #1d4ed8;
        text-decoration: underline;
        font-weight: 500;
      }

      blockquote {
        margin: 0.5em 0;
        padding: 0.4em 0.7em;
        background-color: #f8fafc;
        border-left: 4px solid #0f172a;
        color: #334155;
        font-style: italic;
        border-radius: 0 4px 4px 0;
      }

      blockquote p {
        margin: 0;
      }

      ul, ol {
        margin-top: 0;
        margin-bottom: 0.4em;
        padding-left: 1.2em;
      }

      li {
        margin-bottom: 0.15em;
      }

      th, td {
        padding: 4px 6px;
        border: 1px solid #cbd5e1;
        text-align: left;
      }

      th {
        background-color: #f1f5f9;
        font-weight: 600;
        color: #0f172a;
      }

      tr:nth-child(even) {
        background-color: #f8fafc;
      }

      hr {
        border: 0;
        height: 1px;
        background: #cbd5e1;
        margin: 0.8em 0;
      }
    `;
    }
}
exports.StudyGuideRenderer = StudyGuideRenderer;
