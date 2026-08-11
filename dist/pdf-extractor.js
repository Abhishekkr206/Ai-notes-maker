"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.PdfExtractor = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const url_1 = require("url");
const pdf_parse_1 = __importDefault(require("pdf-parse"));
const puppeteer_1 = __importDefault(require("puppeteer"));
const puppeteer_compat_1 = require("./puppeteer-compat");
const tesseract_js_1 = require("tesseract.js");
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const napiCanvas = require('@napi-rs/canvas');
const moduleLoader = require('module');
const originalModuleLoad = moduleLoader._load;
moduleLoader._load = function (request, parent, isMain) {
    return request === 'canvas'
        ? napiCanvas
        : originalModuleLoad.call(this, request, parent, isMain);
};
const pdfjs = require('pdfjs-dist/legacy/build/pdf.js');
class PdfExtractor {
    async extractNativeNumericReferences(pdfPath) {
        const dataBuffer = fs_1.default.readFileSync(pdfPath);
        const pageTexts = [];
        await (0, pdf_parse_1.default)(dataBuffer, {
            pagerender: async (pageData) => {
                const textContent = await pageData.getTextContent();
                const items = textContent.items.map((item) => ({
                    str: String(item.str || ''),
                    x: Number(item.transform?.[4] || 0),
                    y: Number(item.transform?.[5] || 0),
                    width: Number(item.width || 0),
                    height: Number(item.height || 0),
                }));
                const pageText = this.buildLayoutAwarePageText(items, 18, 2.5);
                pageTexts.push(pageText.trim());
                return pageText.trim();
            },
        });
        return pageTexts.map((page) => page.split(/\r?\n/).filter((line) => /\d/.test(line)).join('\n'));
    }
    /**
     * Extracts text page by page from a PDF file buffer.
     * Returns an array of strings where array index 0 corresponds to Page 1.
     */
    async extractPages(pdfPath) {
        if (!fs_1.default.existsSync(pdfPath)) {
            throw new Error(`PDF file not found at path: ${pdfPath}`);
        }
        const dataBuffer = fs_1.default.readFileSync(pdfPath);
        const pagesText = [];
        const pageDimensions = [];
        const customPagerender = async (pageData) => {
            const viewport = pageData.getViewport({ scale: 1 });
            pageDimensions.push({ width: viewport.width, height: viewport.height });
            const textContent = await pageData.getTextContent();
            const items = textContent.items.map((item) => ({
                str: String(item.str || ''),
                x: Number(item.transform?.[4] || 0),
                y: Number(item.transform?.[5] || 0),
                width: Number(item.width || 0),
                height: Number(item.height || 0),
            }));
            const pageText = this.buildLayoutAwarePageText(items, 18, 2.5);
            const pageTextTrimmed = pageText.trim();
            pagesText.push(pageTextTrimmed);
            return pageTextTrimmed;
        };
        const parseResult = await (0, pdf_parse_1.default)(dataBuffer, { pagerender: customPagerender });
        if (process.env.DEBUG_PDF_EXTRACT === 'true') {
            const debugPath = path_1.default.join(process.cwd(), `${path_1.default.basename(pdfPath)}.extracted.txt`);
            fs_1.default.writeFileSync(debugPath, pagesText.map((page, index) => `--- PAGE ${index + 1} ---\n${page}\n`).join('\n'));
        }
        if (this.needsOcrFallback(pagesText)) {
            console.warn('Suspicious Devanagari spacing/encoding detected; running Hindi OCR fallback.');
            const ocrPages = await this.extractPagesWithNodeOcr(pdfPath, parseResult.numpages);
            if (ocrPages.length === parseResult.numpages) {
                // Keep OCR for Hindi glyphs, but preserve the PDF text layer's numeric
                // readings. The native layer is much more reliable for digits, commas,
                // decimals, and currency values than image OCR.
                return ocrPages.map((ocrPage, index) => {
                    const nativeNumericLines = pagesText[index]
                        .split(/\r?\n/)
                        .filter((line) => /\d/.test(line))
                        .join('\n');
                    if (!nativeNumericLines)
                        return ocrPage;
                    return `${ocrPage}\n\n[PDF NATIVE NUMERIC REFERENCE]\n${nativeNumericLines}`;
                });
            }
        }
        return pagesText;
    }
    needsOcrFallback(pagesText) {
        const suspiciousFragments = [
            /मरिकस/, /गिरार/, /उद्यममता/, /पदरर/, /शिद्/, /ब्रिक्स/, /पदरषद/
        ];
        const mojibakeDetected = pagesText.some((text) => suspiciousFragments.some((pattern) => pattern.test(text)));
        if (mojibakeDetected)
            return true;
        // PDF.js can emit valid Devanagari code points with whitespace inserted
        // between a vowel sign/virama and the rest of the word. A single match can
        // also be a legitimate word boundary (for example, "की प्रमुख"), so use
        // a per-line score and require repeated evidence before invoking OCR.
        const devanagariMark = '[\\u093E-\\u094C\\u094E-\\u094F\\u0955-\\u0957\\u0962-\\u0963\\u094D]';
        const devanagari = '[\\u0900-\\u097F]';
        const splitAfterMark = new RegExp(`${devanagariMark}\\s+${devanagari}`);
        const splitBeforeMark = new RegExp(`${devanagari}\\s+${devanagariMark}`);
        return pagesText.some((text) => {
            const suspiciousLines = text
                .split(/\r?\n/)
                .filter((line) => splitAfterMark.test(line) || splitBeforeMark.test(line)).length;
            return suspiciousLines >= 2;
        });
    }
    /**
     * Converts positioned PDF/OCR words into plain lines, while marking only
     * repeated multi-column rows as tables. This does not depend on visible
     * borders, so borderless tables can survive extraction too.
     */
    buildLayoutAwarePageText(items, columnGap, rowTolerance) {
        const rows = this.groupLayoutRows(items, columnGap, rowTolerance);
        const tableRanges = this.findTableRanges(rows, columnGap);
        const tableStarts = new Map();
        const tableEnds = new Set();
        for (const range of tableRanges) {
            tableStarts.set(range.start, range.end);
            tableEnds.add(range.end);
        }
        const lines = [];
        for (let index = 0; index < rows.length; index += 1) {
            const tableEnd = tableStarts.get(index);
            if (tableEnd !== undefined)
                lines.push('[TABLE START]');
            if (tableEnd !== undefined || tableRanges.some((range) => index >= range.start && index <= range.end)) {
                const cells = rows[index].cells.map((cell) => cell.text).filter(Boolean);
                lines.push(`[TABLE ROW] ${cells.join(' || ')}`);
                if (tableEnds.has(index))
                    lines.push('[TABLE END]');
            }
            else {
                const line = rows[index].cells.map((cell) => cell.text).filter(Boolean).join(' ').trim();
                if (line)
                    lines.push(line);
            }
        }
        return lines.join('\n');
    }
    groupLayoutRows(items, columnGap, rowTolerance) {
        const sortedItems = items
            .filter((item) => item.str.trim())
            .sort((a, b) => Math.abs(b.y - a.y) > rowTolerance ? b.y - a.y : a.x - b.x);
        const rows = [];
        for (const item of sortedItems) {
            const row = rows[rows.length - 1];
            if (!row || Math.abs(row[0].y - item.y) > rowTolerance) {
                rows.push([item]);
            }
            else {
                row.push(item);
            }
        }
        return rows.map((row) => {
            const cells = [];
            const sortedRow = row.sort((a, b) => a.x - b.x);
            for (const item of sortedRow) {
                const previous = cells[cells.length - 1];
                const previousRight = previous ? previous.x + previous.text.length * 4 : 0;
                const gap = previous ? item.x - previousRight : Number.POSITIVE_INFINITY;
                if (previous && gap <= columnGap) {
                    previous.text += item.str;
                }
                else {
                    cells.push({ text: item.str, x: item.x });
                }
            }
            return { y: row[0]?.y || 0, cells };
        });
    }
    findTableRanges(rows, columnGap) {
        const ranges = [];
        let index = 0;
        while (index < rows.length) {
            if (rows[index].cells.length < 2) {
                index += 1;
                continue;
            }
            const start = index;
            while (index + 1 < rows.length && rows[index + 1].cells.length >= 2)
                index += 1;
            const end = index;
            if (end - start + 1 >= 2 && this.hasRepeatedColumnAnchors(rows.slice(start, end + 1), columnGap)) {
                ranges.push({ start, end });
            }
            index += 1;
        }
        return ranges;
    }
    hasRepeatedColumnAnchors(rows, columnGap) {
        const requiredRows = Math.max(2, Math.ceil(rows.length / 2));
        const anchorCounts = new Map();
        for (const row of rows) {
            const anchors = new Set(row.cells.map((cell) => Math.round(cell.x / Math.max(8, columnGap))));
            for (const anchor of anchors)
                anchorCounts.set(anchor, (anchorCounts.get(anchor) || 0) + 1);
        }
        return [...anchorCounts.values()].filter((count) => count >= requiredRows).length >= 2;
    }
    async extractPagesWithNodeOcr(pdfPath, pageCount) {
        // Tesseract.js can deadlock while loading several copies of the large
        // Hindi model. Keep one deterministic OCR pair; this preserves quality.
        const workerCount = 1;
        const hindiWorkers = [];
        let numericWorker;
        let numericQueue = Promise.resolve();
        const pagesText = new Array(pageCount);
        const renderedPages = [];
        const debugDir = path_1.default.join(process.cwd(), 'notes_outputs');
        const pdfData = new Uint8Array(fs_1.default.readFileSync(pdfPath));
        const loadingTask = pdfjs.getDocument({
            data: pdfData,
            disableWorker: true,
            verbosity: 0,
        });
        const documentHandle = await loadingTask.promise;
        try {
            // Render sequentially first. PDF.js is not reliable when several page
            // render operations share one document concurrently; OCR is parallelized
            // only after all page images are ready.
            const renderScale = Number(process.env.OCR_RENDER_SCALE || '4');
            const scale = Number.isFinite(renderScale) && renderScale > 0 ? renderScale : 4;
            for (let pageIndex = 0; pageIndex < pageCount; pageIndex += 1) {
                const pageNumber = pageIndex + 1;
                const pdfPage = await documentHandle.getPage(pageNumber);
                const viewport = pdfPage.getViewport({ scale });
                const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
                const context = canvas.getContext('2d');
                await pdfPage.render({ canvasContext: context, viewport }).promise;
                const rawPng = canvas.toBuffer('image/png');
                const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
                for (let i = 0; i < pixels.data.length; i += 4) {
                    const luminance = 0.299 * pixels.data[i] +
                        0.587 * pixels.data[i + 1] +
                        0.114 * pixels.data[i + 2];
                    const value = luminance < 190 ? 0 : 255;
                    pixels.data[i] = value;
                    pixels.data[i + 1] = value;
                    pixels.data[i + 2] = value;
                    pixels.data[i + 3] = 255;
                }
                context.putImageData(pixels, 0, 0);
                const processedPng = canvas.toBuffer('image/png');
                renderedPages[pageIndex] = { raw: rawPng, processed: processedPng };
                if (process.env.DEBUG_OCR_IMAGES === 'true') {
                    fs_1.default.mkdirSync(debugDir, { recursive: true });
                    fs_1.default.writeFileSync(path_1.default.join(debugDir, 'ocr_debug_page_' + pageNumber + '_raw.png'), rawPng);
                    fs_1.default.writeFileSync(path_1.default.join(debugDir, 'ocr_debug_page_' + pageNumber + '_processed.png'), processedPng);
                }
                console.log('Rendered OCR image ' + pageNumber + '/' + pageCount + '.');
            }
            for (let index = 0; index < workerCount; index += 1) {
                const hindi = await (0, tesseract_js_1.createWorker)({
                    logger: () => { },
                    langPath: path_1.default.join(process.cwd(), 'ocr_data_best'),
                });
                await hindi.loadLanguage('hin');
                await hindi.initialize('hin');
                hindiWorkers.push(hindi);
            }
            numericWorker = await (0, tesseract_js_1.createWorker)({
                logger: () => { },
                langPath: path_1.default.join(process.cwd(), 'ocr_data_best'),
            });
            await numericWorker.loadLanguage('eng');
            await numericWorker.initialize('eng');
            const processPage = async (pageIndex) => {
                const pageNumber = pageIndex + 1;
                const hindi = hindiWorkers[pageIndex % workerCount];
                const { raw: rawPng, processed: processedPng } = renderedPages[pageIndex];
                const imageVariants = [
                    { name: 'processed', image: processedPng },
                    { name: 'raw', image: rawPng },
                ];
                const modes = pageNumber === 1 ? [4, 6] : [6];
                let bestResult;
                await hindi.setParameters({
                    preserve_interword_spaces: '1',
                    tessedit_char_whitelist: '',
                    tessedit_pageseg_mode: 6,
                });
                for (const variant of imageVariants) {
                    for (const mode of modes) {
                        await hindi.setParameters({
                            preserve_interword_spaces: '1',
                            tessedit_pageseg_mode: mode,
                        });
                        const candidate = await hindi.recognize(variant.image);
                        const confidence = Number(candidate.data.confidence);
                        if (!bestResult || confidence > Number(bestResult.data.confidence)) {
                            bestResult = candidate;
                        }
                        if (pageNumber === 1) {
                            console.log('Hindi OCR ' + variant.name + ' PNG PSM ' + mode +
                                ': confidence ' + confidence.toFixed(1) + '.');
                        }
                    }
                }
                let releaseNumeric;
                const previousNumericJob = numericQueue;
                numericQueue = new Promise((resolve) => { releaseNumeric = resolve; });
                let correctedText;
                await previousNumericJob;
                try {
                    correctedText = await this.correctNumericTokens(numericWorker, rawPng, bestResult);
                }
                finally {
                    releaseNumeric?.();
                }
                const ocrTableLayout = this.buildOcrTableLayout(bestResult?.data?.words);
                if (ocrTableLayout) {
                    correctedText += `\n\n${ocrTableLayout}`;
                    console.log('OCR table layout preserved on page ' + pageNumber + '.');
                }
                bestResult.data.text = correctedText;
                const confidence = Number(bestResult.data.confidence);
                if (Number.isFinite(confidence) && confidence < 45) {
                    console.warn('Low Hindi OCR confidence on page ' + pageNumber + ': ' + confidence.toFixed(1) + '.');
                }
                console.log('OCR page ' + pageNumber + '/' + pageCount + ' best confidence: ' + confidence.toFixed(1) + '.');
                pagesText[pageIndex] = String(bestResult.data.text || '').trim();
                console.log('OCR completed page ' + pageNumber + '/' + pageCount + '.');
            };
            for (let pageIndex = 0; pageIndex < pageCount; pageIndex += 1) {
                await processPage(pageIndex);
            }
        }
        finally {
            await Promise.allSettled(hindiWorkers.map((worker) => worker.terminate()));
            if (numericWorker) {
                try {
                    await numericWorker.terminate();
                }
                catch (e) { /* ignore */ }
            }
            try {
                await documentHandle.destroy();
            }
            catch (e) { /* ignore */ }
        }
        return pagesText;
    }
    async correctNumericTokens(worker, rawPng, ocrResult) {
        const words = Array.isArray(ocrResult?.data?.words) ? ocrResult.data.words : [];
        if (words.length === 0)
            return String(ocrResult?.data?.text || '');
        const numericPattern = /[0-9०-९]/;
        const numericWords = words.filter((word) => numericPattern.test(String(word.text || '')));
        if (numericWords.length === 0)
            return String(ocrResult.data.text || '');
        const image = await loadImage(rawPng);
        const corrections = [];
        const whitelist = '0123456789,.-/%₹';
        // Recognize the whole page with a digit-only model first. This preserves
        // surrounding layout and is more reliable for dropped leading digits than
        // recognizing a narrow crop around an already-misread Hindi word.
        await worker.setParameters({
            tessedit_char_whitelist: whitelist,
            tessedit_pageseg_mode: 6,
            preserve_interword_spaces: '1',
        });
        const pageNumericResult = await worker.recognize(rawPng);
        const pageNumericWords = Array.isArray(pageNumericResult?.data?.words)
            ? pageNumericResult.data.words.filter((candidate) => /[0-9]/.test(String(candidate.text || '')))
            : [];
        for (const word of numericWords) {
            const original = String(word.text || '').trim();
            const box = word.bbox || {};
            const originalX = (Number(box.x0 ?? box.left ?? 0) + Number(box.x1 ?? (box.left || 0) + (box.width || 0))) / 2;
            const originalY = (Number(box.y0 ?? box.top ?? 0) + Number(box.y1 ?? (box.top || 0) + (box.height || 0))) / 2;
            const pageCandidate = pageNumericWords
                .map((candidate) => {
                const candidateBox = candidate.bbox || {};
                const candidateX = (Number(candidateBox.x0 ?? candidateBox.left ?? 0) + Number(candidateBox.x1 ?? (candidateBox.left || 0) + (candidateBox.width || 0))) / 2;
                const candidateY = (Number(candidateBox.y0 ?? candidateBox.top ?? 0) + Number(candidateBox.y1 ?? (candidateBox.top || 0) + (candidateBox.height || 0))) / 2;
                return { candidate, distance: Math.abs(candidateX - originalX) + Math.abs(candidateY - originalY) * 3 };
            })
                .filter((entry) => entry.distance < 350)
                .sort((a, b) => a.distance - b.distance)[0]?.candidate;
            const pageCorrected = String(pageCandidate?.text || '').replace(/\s+/g, '');
            const pageConfidence = Number(pageCandidate?.confidence ?? 0);
            if (pageCorrected &&
                /[0-9]/.test(pageCorrected) &&
                Number.isFinite(pageConfidence) &&
                pageConfidence >= 45 &&
                pageCorrected !== original) {
                corrections.push({ original, corrected: pageCorrected, confidence: pageConfidence });
                continue;
            }
            const x0 = Math.max(0, Math.floor(Number(box.x0 ?? box.left ?? 0) - 32));
            const y0 = Math.max(0, Math.floor(Number(box.y0 ?? box.top ?? 0) - 12));
            const rawX1 = box.x1 !== undefined ? box.x1 : Number(box.left || 0) + Number(box.width || 0);
            const rawY1 = box.y1 !== undefined ? box.y1 : Number(box.top || 0) + Number(box.height || 0);
            const x1 = Math.min(image.width, Math.ceil(Number(rawX1) + 32));
            const y1 = Math.min(image.height, Math.ceil(Number(rawY1) + 12));
            if (x1 <= x0 || y1 <= y0)
                continue;
            const crop = createCanvas(x1 - x0, y1 - y0);
            const cropContext = crop.getContext('2d');
            cropContext.drawImage(image, x0, y0, x1 - x0, y1 - y0, 0, 0, x1 - x0, y1 - y0);
            await worker.setParameters({
                tessedit_char_whitelist: whitelist,
                tessedit_pageseg_mode: 7,
                preserve_interword_spaces: '1',
            });
            const numericResult = await worker.recognize(crop.toBuffer('image/png'));
            const corrected = String(numericResult.data.text || '').replace(/\s+/g, '');
            const confidence = Number(numericResult.data.confidence);
            if (corrected &&
                numericPattern.test(corrected) &&
                Number.isFinite(confidence) &&
                confidence >= 45 &&
                corrected !== original) {
                corrections.push({ original, corrected, confidence });
            }
        }
        let text = String(ocrResult.data.text || '');
        let searchFrom = 0;
        for (const correction of corrections) {
            const index = text.indexOf(correction.original, searchFrom);
            if (index === -1)
                continue;
            text = text.slice(0, index) + correction.corrected + text.slice(index + correction.original.length);
            searchFrom = index + correction.corrected.length;
        }
        if (corrections.length > 0) {
            console.log('Numeric OCR corrections applied: ' + corrections.length + '.');
        }
        return text;
    }
    buildOcrTableLayout(words) {
        if (!Array.isArray(words) || words.length === 0)
            return '';
        const items = words
            .map((word) => {
            const box = word?.bbox || {};
            const x = Number(box.x0 ?? box.left ?? 0);
            const y0 = Number(box.y0 ?? box.top ?? 0);
            const y1 = Number(box.y1 ?? (box.top || 0) + (box.height || 0));
            return {
                str: String(word?.text || ''),
                x,
                // OCR coordinates grow downward; negate y for the PDF-style row sorter.
                y: -((y0 + y1) / 2),
                width: Math.max(0, Number(box.x1 ?? x + (box.width || 0)) - x),
                height: Math.max(0, y1 - y0),
            };
        })
            .filter((item) => item.str.trim());
        const layout = this.buildLayoutAwarePageText(items, 45, 12);
        return layout.includes('[TABLE START]') ? `[OCR TABLE LAYOUT]\n${layout}` : '';
    }
    async extractPagesWithOcr(pdfPath, pageCount, pageDimensions) {
        const worker = await (0, tesseract_js_1.createWorker)({ logger: () => { }, langPath: process.cwd() });
        let browser;
        let renderPage;
        let preprocessPage;
        const pagesText = [];
        const debugDir = path_1.default.join(process.cwd(), 'notes_outputs');
        const pdfBase64 = fs_1.default.readFileSync(pdfPath).toString('base64');
        const pdfJsPath = path_1.default.join(process.cwd(), 'node_modules', 'pdf-parse', 'lib', 'pdf.js', 'v1.10.100', 'build', 'pdf.js');
        const pdfWorkerPath = path_1.default.join(process.cwd(), 'node_modules', 'pdf-parse', 'lib', 'pdf.js', 'v1.10.100', 'build', 'pdf.worker.js');
        try {
            // Initialize tesseract worker properly. The project includes a local
            // `hin.traineddata` file so point the worker at the repo root via `langPath`.
            // Note: some tesseract.js versions provide pre-loaded cores so `load()`
            // may be deprecated; avoid calling it to silence warnings.
            await worker.loadLanguage('hin');
            await worker.initialize('hin');
            // Tweak parameters to improve Devanagari recognition
            try {
                await worker.setParameters({
                    preserve_interword_spaces: '1',
                    tessedit_pageseg_mode: 6,
                });
            }
            catch (e) {
                // ignore if setParameters not available for this worker build
            }
            browser = await puppeteer_1.default.launch({
                protocolTimeout: 900000,
                args: ['--no-sandbox', '--disable-setuid-sandbox'],
            });
            renderPage = await browser.newPage();
            preprocessPage = await browser.newPage();
            (0, puppeteer_compat_1.ensurePageWaitForTimeout)(renderPage);
            await renderPage.setViewport({ width: 2000, height: 2600, deviceScaleFactor: 3 });
            await renderPage.addScriptTag({ path: pdfJsPath });
            await renderPage.evaluate(async (encodedPdf, workerSrc) => {
                const bytes = Uint8Array.from(atob(encodedPdf), (char) => char.charCodeAt(0));
                const pdfjs = window.pdfjsLib || window.pdfjsDistBuildPdf;
                if (!pdfjs)
                    throw new Error('Bundled pdf.js failed to load in the renderer page.');
                if (pdfjs.PDFJS) {
                    pdfjs.PDFJS.disableWorker = true;
                    pdfjs.PDFJS.workerSrc = workerSrc;
                }
                window.__ocrPdfDocument = await pdfjs
                    .getDocument({ data: bytes, disableWorker: true })
                    .promise;
            }, pdfBase64, (0, url_1.pathToFileURL)(pdfWorkerPath).href);
            for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
                const screenshotDataUrl = await renderPage.evaluate(async (currentPage) => {
                    const documentHandle = window.__ocrPdfDocument;
                    const pdfPage = await documentHandle.getPage(currentPage);
                    // Direct pdf.js rasterization is the meaningful resolution control;
                    // 2x avoids pathological memory/render time on image-heavy pages.
                    const viewport = pdfPage.getViewport({ scale: 2 });
                    const canvas = document.createElement('canvas');
                    canvas.width = Math.ceil(viewport.width);
                    canvas.height = Math.ceil(viewport.height);
                    const context = canvas.getContext('2d');
                    if (!context)
                        throw new Error('Unable to create PDF rendering canvas.');
                    await pdfPage.render({ canvasContext: context, viewport }).promise;
                    return canvas.toDataURL('image/png');
                }, pageNumber);
                const screenshot = Buffer.from(String(screenshotDataUrl).split(',')[1], 'base64');
                const processedScreenshot = await this.preprocessForHindiOcr(preprocessPage, screenshot);
                if (pageNumber === 1) {
                    fs_1.default.mkdirSync(debugDir, { recursive: true });
                    fs_1.default.writeFileSync(path_1.default.join(debugDir, 'ocr_debug_page_1_raw.png'), screenshot);
                    fs_1.default.writeFileSync(path_1.default.join(debugDir, 'ocr_debug_page_1_processed.png'), processedScreenshot);
                }
                const modes = pageNumber === 1 ? [4, 6] : [6];
                let bestResult;
                for (const mode of modes) {
                    await worker.setParameters({
                        preserve_interword_spaces: '1',
                        tessedit_pageseg_mode: mode,
                    });
                    const candidate = await worker.recognize(processedScreenshot);
                    const candidateConfidence = Number(candidate.data.confidence);
                    if (!bestResult || candidateConfidence > Number(bestResult.data.confidence)) {
                        bestResult = candidate;
                    }
                    if (pageNumber === 1) {
                        console.log('Hindi OCR PSM ' + mode + ': confidence ' + candidateConfidence.toFixed(1) + '.');
                    }
                }
                const text = bestResult.data.text || '';
                const confidence = Number(bestResult.data.confidence);
                if (Number.isFinite(confidence) && confidence < 45) {
                    console.warn(`Low Hindi OCR confidence on page ${pageNumber}: ${confidence.toFixed(1)}.`);
                }
                pagesText.push(text.trim());
            }
        }
        finally {
            if (browser) {
                try {
                    await browser.close();
                }
                catch (e) { /* ignore */ }
            }
            try {
                await worker.terminate();
            }
            catch (e) { /* ignore */ }
        }
        return pagesText;
    }
    async preprocessForHindiOcr(preprocessPage, screenshot) {
        const imageData = 'data:image/png;base64,' + screenshot.toString('base64');
        await preprocessPage.setContent('<html><body style="margin:0;background:white"><img id="source" src="' + imageData + '"></body></html>', { waitUntil: 'load' });
        const processedDataUrl = await preprocessPage.evaluate(async () => {
            const image = document.getElementById('source');
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = image.naturalWidth;
            canvas.height = image.naturalHeight;
            const context = canvas.getContext('2d');
            if (!context)
                throw new Error('Unable to create OCR preprocessing canvas.');
            context.drawImage(image, 0, 0);
            const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
            for (let i = 0; i < pixels.data.length; i += 4) {
                const luminance = 0.299 * pixels.data[i] + 0.587 * pixels.data[i + 1] + 0.114 * pixels.data[i + 2];
                const value = luminance < 190 ? 0 : 255;
                pixels.data[i] = value;
                pixels.data[i + 1] = value;
                pixels.data[i + 2] = value;
                pixels.data[i + 3] = 255;
            }
            context.putImageData(pixels, 0, 0);
            return canvas.toDataURL('image/png');
        });
        return Buffer.from(String(processedDataUrl).split(',')[1], 'base64');
    }
}
exports.PdfExtractor = PdfExtractor;
