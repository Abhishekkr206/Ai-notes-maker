"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const multer_1 = __importDefault(require("multer"));
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const util_1 = __importDefault(require("util"));
const archiver = require('archiver');
const config_1 = require("./config");
const pdf_extractor_1 = require("./pdf-extractor");
const gemini_client_1 = require("./gemini-client");
const renderer_1 = require("./renderer");
const pipeline_cache_1 = require("./pipeline-cache");
const app = (0, express_1.default)();
const PORT = process.env.PORT || 3000;
const nativeConsoleLog = console.log.bind(console);
const nativeConsoleWarn = console.warn.bind(console);
const nativeConsoleError = console.error.bind(console);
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
// Setup upload directory
const uploadDir = path_1.default.resolve(process.cwd(), 'uploads');
if (!fs_1.default.existsSync(uploadDir)) {
    fs_1.default.mkdirSync(uploadDir, { recursive: true });
}
const storage = multer_1.default.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadDir),
    filename: (_req, file, cb) => cb(null, `input_${Date.now()}${path_1.default.extname(file.originalname)}`),
});
const upload = (0, multer_1.default)({
    storage,
    fileFilter: (_req, file, cb) => {
        if (file.mimetype !== 'application/pdf') {
            return cb(null, false);
        }
        cb(null, true);
    },
});
app.use(express_1.default.static(path_1.default.resolve(process.cwd(), 'public')));
app.use(express_1.default.json());
// Server-Sent Events subscribers for live logs
const logSubscribers = [];
function broadcastLog(log, status = 'RUNNING', outputs = [], timings = []) {
    nativeConsoleLog(log);
    const data = { log, status, outputs, timings };
    logSubscribers.forEach((res) => res.write(`data: ${JSON.stringify(data)}\n\n`));
}
app.get('/api/logs', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    logSubscribers.push(res);
    req.on('close', () => {
        const idx = logSubscribers.indexOf(res);
        if (idx !== -1)
            logSubscribers.splice(idx, 1);
    });
});
const uploadHandler = upload.any();
async function processCachedJob(initialJob, cache, geminiClient, renderer, generateEnglish, outputFiles, timingResults) {
    const fileStartedAt = Date.now();
    let job = initialJob;
    try {
        const pdfText = cache.readSource(job);
        let markdownNotes = cache.readVerified(job);
        if (!markdownNotes) {
            const savedDraft = cache.readDraft(job);
            markdownNotes = await geminiClient.generateNotesForPdf(pdfText, job.pageRangeLabel, {
                onDraft: (draft) => {
                    job = cache.saveDraft(job, draft);
                    broadcastLog(`Saved Gemini draft checkpoint for ${job.originalName}.`);
                },
                onVerified: (verified) => {
                    job = cache.saveVerified(job, verified);
                    broadcastLog(`Saved verified-notes checkpoint for ${job.originalName}.`);
                },
            }, savedDraft);
        }
        else {
            broadcastLog(`Reusing saved verified notes for ${job.originalName}; skipping Gemini notes generation.`);
        }
        const outputFileName = `notes_${job.originalName}`;
        const outputPdfPath = path_1.default.join(config_1.CONFIG.outputDir, outputFileName);
        await renderer.renderPdf(markdownNotes, outputPdfPath, job.pageRangeLabel);
        if (!outputFiles.includes(outputFileName))
            outputFiles.push(outputFileName);
        job = cache.markRendered(job, outputPdfPath, job.englishPdfFile);
        broadcastLog(`Saved output PDF: ${outputFileName}`);
        if (generateEnglish) {
            try {
                let englishNotes = cache.readEnglish(job);
                if (englishNotes) {
                    broadcastLog(`Reusing saved English notes for ${job.originalName}.`);
                }
                else {
                    broadcastLog(`Translating verified Hindi notes to English for ${job.originalName}...`);
                    englishNotes = await geminiClient.translateVerifiedNotesToEnglish(markdownNotes);
                    job = cache.saveEnglish(job, englishNotes);
                }
                const englishOutputFileName = `notes_${path_1.default.basename(job.originalName, path_1.default.extname(job.originalName))}_english.pdf`;
                const englishOutputPdfPath = path_1.default.join(config_1.CONFIG.outputDir, englishOutputFileName);
                await renderer.renderPdf(englishNotes, englishOutputPdfPath, `${job.pageRangeLabel} · English`);
                if (!outputFiles.includes(englishOutputFileName))
                    outputFiles.push(englishOutputFileName);
                job = cache.markRendered(job, outputPdfPath, englishOutputPdfPath);
                broadcastLog(`Saved English output PDF: ${englishOutputFileName}`);
            }
            catch (translationError) {
                broadcastLog(`English translation skipped for ${job.originalName}: ${translationError.message || String(translationError)}. Hindi PDF is available.`);
            }
        }
        const fileDuration = formatDuration(Date.now() - fileStartedAt);
        timingResults.push({ file: job.originalName, milliseconds: Date.now() - fileStartedAt, formatted: fileDuration });
        broadcastLog(`⏱ ${job.originalName} completed in ${fileDuration}.`);
    }
    catch (error) {
        cache.markError(job, error);
        throw error;
    }
}
app.post('/api/transcode', (req, res, next) => {
    uploadHandler(req, res, (err) => {
        if (err) {
            return next(err);
        }
        next();
    });
}, async (req, res) => {
    const allUploadedFiles = req.files;
    const uploadedFiles = allUploadedFiles?.filter((file) => file.mimetype === 'application/pdf');
    if (!uploadedFiles || uploadedFiles.length === 0) {
        res.status(400).json({ error: 'No PDF files uploaded.' });
        return;
    }
    const userApiKey = req.body.apiKey;
    const generateEnglish = req.body.generateEnglish === 'true';
    if (req.body.modelName) {
        config_1.CONFIG.modelName = req.body.modelName;
    }
    const apiKeyPool = (0, config_1.getGeminiApiKeyPool)(typeof userApiKey === 'string' ? userApiKey : undefined);
    if (apiKeyPool.length === 0) {
        res.status(400).json({ error: 'GEMINI_API_KEY is missing. Please set it in .env or provide it in the form.' });
        return;
    }
    res.json({ message: 'Pipeline started successfully.' });
    (async () => {
        const previousConsoleLog = console.log;
        const previousConsoleWarn = console.warn;
        const previousConsoleError = console.error;
        const forwardPipelineLog = (...args) => {
            const message = util_1.default.format(...args);
            broadcastLog(message);
        };
        console.log = forwardPipelineLog;
        console.warn = (...args) => {
            const message = util_1.default.format(...args);
            broadcastLog(message);
        };
        console.error = (...args) => {
            const message = util_1.default.format(...args);
            broadcastLog(message);
        };
        try {
            broadcastLog('Starting Humanities Textbook Transcoder Pipeline...');
            broadcastLog(`Selected AI Model: ${config_1.CONFIG.modelName}`);
            broadcastLog(`Configured Gemini API fallback keys: ${apiKeyPool.length}.`);
            broadcastLog(`English PDF generation: ${generateEnglish ? 'enabled' : 'disabled'}.`);
            broadcastLog(`Uploading ${uploadedFiles.length} PDF file(s) for processing.`);
            const pdfExtractor = new pdf_extractor_1.PdfExtractor();
            const geminiClient = new gemini_client_1.GeminiClient(apiKeyPool);
            const renderer = new renderer_1.StudyGuideRenderer();
            const cache = new pipeline_cache_1.PipelineCache();
            const outputFiles = [];
            const timingResults = [];
            const failedFiles = [];
            const batchStartedAt = Date.now();
            for (const file of uploadedFiles) {
                const fileStartedAt = Date.now();
                let job;
                try {
                    broadcastLog(`Processing file: ${file.originalname}`);
                    const pageRangeHint = `Pages ${path_1.default.basename(file.originalname).match(/(\d+[-–]\d+)/)?.[1] ?? 'pending'}`;
                    job = cache.createJob(file.path, file.originalname, pageRangeHint);
                    const pageTexts = await pdfExtractor.extractPages(file.path);
                    broadcastLog(`Extracted ${pageTexts.length} pages from ${file.originalname}.`);
                    const pageRangeLabel = `Pages ${path_1.default.basename(file.originalname).match(/(\d+[-–]\d+)/)?.[1] ?? `1-${pageTexts.length}`}`;
                    const pdfText = pageTexts.map((text, idx) => `--- PAGE ${idx + 1} ---\n${text}`).join('\n\n');
                    job = cache.updateForExtraction(job, pageRangeLabel);
                    job = cache.saveExtracted(job, pdfText, pageTexts.length);
                    broadcastLog(`Saved OCR extraction checkpoint for ${file.originalname}.`);
                    if (process.env.DEBUG_PDF_RAW === 'true') {
                        const debugFileName = `${path_1.default.basename(file.originalname, path_1.default.extname(file.originalname))}.raw.txt`;
                        const debugFilePath = path_1.default.join(config_1.CONFIG.outputDir, debugFileName);
                        fs_1.default.mkdirSync(config_1.CONFIG.outputDir, { recursive: true });
                        fs_1.default.writeFileSync(debugFilePath, pdfText, 'utf-8');
                    }
                    await processCachedJob(job, cache, geminiClient, renderer, generateEnglish, outputFiles, timingResults);
                }
                catch (fileError) {
                    if (job) {
                        cache.markError(job, fileError);
                        broadcastLog(`Saved resumable job for ${file.originalname}; Gemini/PDF processing can be resumed later.`);
                    }
                    failedFiles.push(file.originalname);
                    const milliseconds = Date.now() - fileStartedAt;
                    timingResults.push({ file: file.originalname, milliseconds, formatted: formatDuration(milliseconds) });
                    broadcastLog(`PDF failed without stopping the batch: ${file.originalname} - ${fileError.message || String(fileError)}`);
                }
            }
            const batchDuration = formatDuration(Date.now() - batchStartedAt);
            broadcastLog(`⏱ Total time for ${uploadedFiles.length} PDF(s): ${batchDuration}.`);
            if (failedFiles.length > 0) {
                broadcastLog(`${failedFiles.length} PDF(s) need resume: ${failedFiles.join(', ')}. Other files continued normally.`, 'PARTIAL', outputFiles, timingResults);
            }
            else {
                broadcastLog('All PDFs have been processed successfully.', 'COMPLETE', outputFiles, timingResults);
            }
        }
        catch (err) {
            broadcastLog(`Pipeline Error: ${err.message || String(err)}`, 'ERROR');
        }
        finally {
            console.log = previousConsoleLog;
            console.warn = previousConsoleWarn;
            console.error = previousConsoleError;
        }
    })();
});
app.get('/api/resumable-jobs', (_req, res) => {
    const cache = new pipeline_cache_1.PipelineCache();
    res.json(cache.listJobs().filter((job) => fs_1.default.existsSync(job.sourceTextFile)));
});
app.post('/api/resume/:jobId', (req, res) => {
    const cache = new pipeline_cache_1.PipelineCache();
    const job = cache.getJob(String(req.params.jobId));
    if (!job || !fs_1.default.existsSync(job.sourceTextFile)) {
        res.status(404).json({ error: 'Saved extraction not found for this job.' });
        return;
    }
    const userApiKey = req.body?.apiKey;
    const generateEnglish = req.body?.generateEnglish === true || req.body?.generateEnglish === 'true';
    if (req.body?.modelName)
        config_1.CONFIG.modelName = String(req.body.modelName);
    const apiKeyPool = (0, config_1.getGeminiApiKeyPool)(typeof userApiKey === 'string' ? userApiKey : undefined);
    if (apiKeyPool.length === 0) {
        res.status(400).json({ error: 'GEMINI_API_KEY is missing. Please set it in .env or provide it in the form.' });
        return;
    }
    res.json({ message: 'Saved pipeline job resumed successfully.' });
    (async () => {
        const previousConsoleLog = console.log;
        const previousConsoleWarn = console.warn;
        const previousConsoleError = console.error;
        const forwardPipelineLog = (...args) => broadcastLog(util_1.default.format(...args));
        console.log = forwardPipelineLog;
        console.warn = forwardPipelineLog;
        console.error = forwardPipelineLog;
        try {
            broadcastLog(`Resuming ${job.originalName} from saved ${job.stage} checkpoint.`);
            const geminiClient = new gemini_client_1.GeminiClient(apiKeyPool);
            const renderer = new renderer_1.StudyGuideRenderer();
            const outputFiles = [];
            const timingResults = [];
            await processCachedJob(job, cache, geminiClient, renderer, generateEnglish, outputFiles, timingResults);
            broadcastLog('Saved pipeline job completed successfully.', 'COMPLETE', outputFiles, timingResults);
        }
        catch (error) {
            broadcastLog(`Resume Error: ${error.message || String(error)}`, 'ERROR');
        }
        finally {
            console.log = previousConsoleLog;
            console.warn = previousConsoleWarn;
            console.error = previousConsoleError;
        }
    })();
});
app.get('/download/all', (req, res) => {
    if (!fs_1.default.existsSync(config_1.CONFIG.outputDir)) {
        res.status(404).send('No output files available.');
        return;
    }
    const outputFiles = fs_1.default.readdirSync(config_1.CONFIG.outputDir).filter((file) => file.endsWith('.pdf'));
    if (outputFiles.length === 0) {
        res.status(404).send('No PDF outputs available.');
        return;
    }
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="all_notes_pdfs.zip"');
    const archiveInstance = archiver('zip', { zlib: { level: 9 } });
    archiveInstance.pipe(res);
    archiveInstance.on('error', (err) => {
        res.status(500).send({ error: err.message });
    });
    for (const file of outputFiles) {
        const filePath = path_1.default.join(config_1.CONFIG.outputDir, file);
        archiveInstance.file(filePath, { name: file });
    }
    archiveInstance.finalize();
});
app.get('/download/zip/:language', (req, res) => {
    const language = String(req.params.language).toLowerCase();
    if (language !== 'hindi' && language !== 'english') {
        res.status(400).send('Language must be hindi or english.');
        return;
    }
    if (!fs_1.default.existsSync(config_1.CONFIG.outputDir)) {
        res.status(404).send('No output files available.');
        return;
    }
    const requestedFiles = typeof req.query.files === 'string'
        ? String(req.query.files).split(',').map((file) => path_1.default.basename(file)).filter(Boolean)
        : undefined;
    const outputFiles = (requestedFiles || fs_1.default.readdirSync(config_1.CONFIG.outputDir))
        .filter((file) => fs_1.default.existsSync(path_1.default.join(config_1.CONFIG.outputDir, file)))
        .filter((file) => file.endsWith('.pdf'))
        .filter((file) => language === 'english'
        ? file.endsWith('_english.pdf')
        : !file.endsWith('_english.pdf'));
    if (outputFiles.length === 0) {
        res.status(404).send(`No ${language} PDF outputs available.`);
        return;
    }
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${language}_notes_pdfs.zip"`);
    const archiveInstance = archiver('zip', { zlib: { level: 9 } });
    archiveInstance.pipe(res);
    archiveInstance.on('error', (err) => res.status(500).send({ error: err.message }));
    outputFiles.forEach((file) => archiveInstance.file(path_1.default.join(config_1.CONFIG.outputDir, file), { name: file }));
    archiveInstance.finalize();
});
app.get('/download/pdf/:filename', (req, res) => {
    const fileName = String(req.params.filename);
    const fullPath = path_1.default.join(config_1.CONFIG.outputDir, fileName);
    if (fs_1.default.existsSync(fullPath)) {
        res.download(fullPath);
    }
    else {
        res.status(404).send('PDF file not found.');
    }
});
app.use((err, _req, res, _next) => {
    if (err && err.name === 'MulterError') {
        res.status(400).json({ error: err.message });
        return;
    }
    console.error('Unhandled server error:', err);
    res.status(500).json({ error: 'Internal server error.' });
});
app.listen(PORT, () => {
    console.log(`\n====================================================`);
    console.log(`🚀 Humanities Transcoder Web Dashboard is running!`);
    console.log(`🌐 Open in Browser: http://localhost:${PORT}`);
    console.log(`====================================================\n`);
});
