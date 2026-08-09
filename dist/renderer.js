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
        const sanitizedMarkdown = (0, config_1.normalizeArabicNumerals)(markdown.trim());
        const heading = `# ${pageRangeLabel}\n\n`;
        const finalMarkdown = sanitizedMarkdown.startsWith(`# ${pageRangeLabel}`)
            ? sanitizedMarkdown
            : `${heading}${sanitizedMarkdown}`;
        const outputMarkdownPath = path_1.default.join(config_1.CONFIG.outputDir, `${path_1.default.basename(outputPdfPath, '.pdf')}.md`);
        fs_1.default.writeFileSync(outputMarkdownPath, finalMarkdown, 'utf-8');
        console.log(`📝 Saved Markdown notes: ${outputMarkdownPath}`);
        const bodyHtml = (await marked_1.marked.parse(finalMarkdown));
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
                    top: '20mm',
                    right: '18mm',
                    bottom: '20mm',
                    left: '18mm',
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
        font-size: 11pt;
        line-height: 1.7;
      }

      body {
        padding: 24px 28px;
      }

      h1, h2, h3, h4, h5, h6 {
        font-family: 'Noto Sans Devanagari', sans-serif;
        color: #111827;
        margin-top: 1.4em;
        margin-bottom: 0.45em;
        line-height: 1.25;
        page-break-after: avoid;
      }

      p, li {
        font-family: 'Noto Sans Devanagari', sans-serif;
        color: #1f2937;
        margin: 0.5em 0;
      }

      ul, ol {
        margin: 0.6em 0 0.6em 1.2em;
      }

      table {
        border-collapse: collapse;
        width: 100%;
        margin: 0.8em 0;
      }

      table, th, td {
        border: 1px solid #cbd5e1;
      }

      th, td {
        padding: 0.55em 0.75em;
        text-align: left;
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
        font-size: 18pt;
        border-bottom: 2px solid #0f172a;
        padding-bottom: 6px;
        margin-top: 2em;
      }

      h2 {
        font-size: 14pt;
        color: #1e293b;
        border-bottom: 1px solid #cbd5e1;
        padding-bottom: 4px;
      }

      h3 {
        font-size: 12pt;
        color: #334155;
      }

      a {
        color: #1d4ed8;
        text-decoration: underline;
        font-weight: 500;
      }

      blockquote {
        margin: 1.2em 0;
        padding: 0.8em 1.2em;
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
        margin-bottom: 1em;
        padding-left: 1.4em;
      }

      li {
        margin-bottom: 0.35em;
      }

      th, td {
        padding: 8px 12px;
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
        margin: 2em 0;
      }
    `;
    }
}
exports.StudyGuideRenderer = StudyGuideRenderer;
