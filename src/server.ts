import express, { Request, Response } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import util from 'util';
const archiver = require('archiver') as any;
import { CONFIG, getGeminiApiKeyPool } from './config';
import { PdfExtractor } from './pdf-extractor';
import { GeminiClient } from './gemini-client';
import { StudyGuideRenderer } from './renderer';
import { PipelineCache, PipelineJobManifest } from './pipeline-cache';

const app = express();
const PORT = process.env.PORT || 3000;
const nativeConsoleLog = console.log.bind(console);
const nativeConsoleWarn = console.warn.bind(console);
const nativeConsoleError = console.error.bind(console);

function formatDuration(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.round(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

// Setup upload directory
const uploadDir = path.resolve(process.cwd(), 'uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir),
  filename: (_req, file, cb) => cb(null, `input_${Date.now()}${path.extname(file.originalname)}`),
});
const upload = multer({
  storage,
  fileFilter: (_req, file, cb) => {
    if (file.mimetype !== 'application/pdf') {
      return cb(null, false);
    }
    cb(null, true);
  },
});

app.use(express.static(path.resolve(process.cwd(), 'public')));
app.use(express.json());

// Server-Sent Events subscribers for live logs
const logSubscribers: Response[] = [];

function broadcastLog(
  log: string,
  status: 'RUNNING' | 'COMPLETE' | 'PARTIAL' | 'ERROR' = 'RUNNING',
  outputs: string[] = [],
  timings: Array<{ file: string; milliseconds: number; formatted: string }> = [],
) {
  nativeConsoleLog(log);
  const data = { log, status, outputs, timings };
  logSubscribers.forEach((res) => res.write(`data: ${JSON.stringify(data)}\n\n`));
}

app.get('/api/logs', (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  logSubscribers.push(res);

  req.on('close', () => {
    const idx = logSubscribers.indexOf(res);
    if (idx !== -1) logSubscribers.splice(idx, 1);
  });
});

const uploadHandler = upload.any();

async function processCachedJob(
  initialJob: PipelineJobManifest,
  cache: PipelineCache,
  geminiClient: GeminiClient,
  renderer: StudyGuideRenderer,
  generateEnglish: boolean,
  outputFiles: string[],
  timingResults: Array<{ file: string; milliseconds: number; formatted: string }>,
): Promise<void> {
  const fileStartedAt = Date.now();
  let job = initialJob;
  try {
    const pdfText = cache.readSource(job);
    let markdownNotes = cache.readVerified(job);

    if (!markdownNotes) {
      const savedDraft = cache.readDraft(job);
      markdownNotes = await geminiClient.generateNotesForPdf(
        pdfText,
        job.pageRangeLabel,
        {
          onDraft: (draft) => {
            job = cache.saveDraft(job, draft);
            broadcastLog(`Saved Gemini draft checkpoint for ${job.originalName}.`);
          },
          onVerified: (verified) => {
            job = cache.saveVerified(job, verified);
            broadcastLog(`Saved verified-notes checkpoint for ${job.originalName}.`);
          },
        },
        savedDraft,
      );
    } else {
      broadcastLog(`Reusing saved verified notes for ${job.originalName}; skipping Gemini notes generation.`);
    }

    const outputFileName = `notes_${job.originalName}`;
    const outputPdfPath = path.join(CONFIG.outputDir, outputFileName);
    await renderer.renderPdf(markdownNotes, outputPdfPath, job.pageRangeLabel);
    if (!outputFiles.includes(outputFileName)) outputFiles.push(outputFileName);
    job = cache.markRendered(job, outputPdfPath, job.englishPdfFile);
    broadcastLog(`Saved output PDF: ${outputFileName}`);

    if (generateEnglish) {
      try {
        let englishNotes = cache.readEnglish(job);
        if (englishNotes) {
          broadcastLog(`Reusing saved English notes for ${job.originalName}.`);
        } else {
          broadcastLog(`Translating verified Hindi notes to English for ${job.originalName}...`);
          englishNotes = await geminiClient.translateVerifiedNotesToEnglish(markdownNotes);
          job = cache.saveEnglish(job, englishNotes);
        }
        const englishOutputFileName = `notes_${path.basename(job.originalName, path.extname(job.originalName))}_english.pdf`;
        const englishOutputPdfPath = path.join(CONFIG.outputDir, englishOutputFileName);
        await renderer.renderPdf(englishNotes, englishOutputPdfPath, `${job.pageRangeLabel} · English`);
        if (!outputFiles.includes(englishOutputFileName)) outputFiles.push(englishOutputFileName);
        job = cache.markRendered(job, outputPdfPath, englishOutputPdfPath);
        broadcastLog(`Saved English output PDF: ${englishOutputFileName}`);
      } catch (translationError: any) {
        broadcastLog(
          `English translation skipped for ${job.originalName}: ${translationError.message || String(translationError)}. Hindi PDF is available.`,
        );
      }
    }

    const fileDuration = formatDuration(Date.now() - fileStartedAt);
    timingResults.push({ file: job.originalName, milliseconds: Date.now() - fileStartedAt, formatted: fileDuration });
    broadcastLog(`⏱ ${job.originalName} completed in ${fileDuration}.`);
  } catch (error) {
    cache.markError(job, error);
    throw error;
  }
}

app.post('/api/transcode', (req: Request, res: Response, next: Function) => {
  uploadHandler(req, res, (err: any) => {
    if (err) {
      return next(err);
    }
    next();
  });
}, async (req: Request, res: Response) => {
  const allUploadedFiles = req.files as Express.Multer.File[] | undefined;
  const uploadedFiles = allUploadedFiles?.filter((file) => file.mimetype === 'application/pdf');
  if (!uploadedFiles || uploadedFiles.length === 0) {
    res.status(400).json({ error: 'No PDF files uploaded.' });
    return;
  }

  const userApiKey = req.body.apiKey;
  const generateEnglish = req.body.generateEnglish === 'true';
  if (req.body.modelName) {
    CONFIG.modelName = req.body.modelName;
  }

  const apiKeyPool = getGeminiApiKeyPool(typeof userApiKey === 'string' ? userApiKey : undefined);
  if (apiKeyPool.length === 0) {
    res.status(400).json({ error: 'GEMINI_API_KEY is missing. Please set it in .env or provide it in the form.' });
    return;
  }

  res.json({ message: 'Pipeline started successfully.' });

  (async () => {
    const previousConsoleLog = console.log;
    const previousConsoleWarn = console.warn;
    const previousConsoleError = console.error;
    const forwardPipelineLog = (...args: any[]) => {
      const message = util.format(...args);
      broadcastLog(message);
    };
    console.log = forwardPipelineLog;
    console.warn = (...args: any[]) => {
      const message = util.format(...args);
      broadcastLog(message);
    };
    console.error = (...args: any[]) => {
      const message = util.format(...args);
      broadcastLog(message);
    };

    try {
      broadcastLog('Starting Humanities Textbook Transcoder Pipeline...');
      broadcastLog(`Selected AI Model: ${CONFIG.modelName}`);
      broadcastLog(`Configured Gemini API fallback keys: ${apiKeyPool.length}.`);
      broadcastLog(`English PDF generation: ${generateEnglish ? 'enabled' : 'disabled'}.`);
      broadcastLog(`Uploading ${uploadedFiles.length} PDF file(s) for processing.`);

      const pdfExtractor = new PdfExtractor();
      const geminiClient = new GeminiClient(apiKeyPool);
      const renderer = new StudyGuideRenderer();
      const cache = new PipelineCache();
      const outputFiles: string[] = [];
      const timingResults: Array<{ file: string; milliseconds: number; formatted: string }> = [];
      const failedFiles: string[] = [];
      const batchStartedAt = Date.now();

      for (const file of uploadedFiles) {
        const fileStartedAt = Date.now();
        let job: PipelineJobManifest | undefined;
        try {
        broadcastLog(`Processing file: ${file.originalname}`);

        const pageRangeHint = `Pages ${path.basename(file.originalname).match(/(\d+[-–]\d+)/)?.[1] ?? 'pending'}`;
        job = cache.createJob(file.path, file.originalname, pageRangeHint);
        const pageTexts = await pdfExtractor.extractPages(file.path);
        broadcastLog(`Extracted ${pageTexts.length} pages from ${file.originalname}.`);

        const pageRangeLabel = `Pages ${path.basename(file.originalname).match(/(\d+[-–]\d+)/)?.[1] ?? `1-${pageTexts.length}`}`;
        const pdfText = pageTexts.map((text, idx) => `--- PAGE ${idx + 1} ---\n${text}`).join('\n\n');
        job = cache.updateForExtraction(job, pageRangeLabel);
        job = cache.saveExtracted(job, pdfText, pageTexts.length);
        broadcastLog(`Saved OCR extraction checkpoint for ${file.originalname}.`);

        if (process.env.DEBUG_PDF_RAW === 'true') {
          const debugFileName = `${path.basename(file.originalname, path.extname(file.originalname))}.raw.txt`;
          const debugFilePath = path.join(CONFIG.outputDir, debugFileName);
          fs.mkdirSync(CONFIG.outputDir, { recursive: true });
          fs.writeFileSync(debugFilePath, pdfText, 'utf-8');
        }

        await processCachedJob(job, cache, geminiClient, renderer, generateEnglish, outputFiles, timingResults);
        } catch (fileError: any) {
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
        broadcastLog(
          `${failedFiles.length} PDF(s) need resume: ${failedFiles.join(', ')}. Other files continued normally.`,
          'PARTIAL',
          outputFiles,
          timingResults,
        );
      } else {
        broadcastLog('All PDFs have been processed successfully.', 'COMPLETE', outputFiles, timingResults);
      }
    } catch (err: any) {
      broadcastLog(`Pipeline Error: ${err.message || String(err)}`, 'ERROR');
    } finally {
      console.log = previousConsoleLog;
      console.warn = previousConsoleWarn;
      console.error = previousConsoleError;
    }
  })();
});

app.get('/api/resumable-jobs', (_req: Request, res: Response) => {
  const cache = new PipelineCache();
  res.json(cache.listJobs().filter((job) => fs.existsSync(job.sourceTextFile)));
});

app.post('/api/resume/:jobId', (req: Request, res: Response) => {
  const cache = new PipelineCache();
  const job = cache.getJob(String(req.params.jobId));
  if (!job || !fs.existsSync(job.sourceTextFile)) {
    res.status(404).json({ error: 'Saved extraction not found for this job.' });
    return;
  }

  const userApiKey = req.body?.apiKey;
  const generateEnglish = req.body?.generateEnglish === true || req.body?.generateEnglish === 'true';
  if (req.body?.modelName) CONFIG.modelName = String(req.body.modelName);
  const apiKeyPool = getGeminiApiKeyPool(typeof userApiKey === 'string' ? userApiKey : undefined);
  if (apiKeyPool.length === 0) {
    res.status(400).json({ error: 'GEMINI_API_KEY is missing. Please set it in .env or provide it in the form.' });
    return;
  }

  res.json({ message: 'Saved pipeline job resumed successfully.' });
  (async () => {
    const previousConsoleLog = console.log;
    const previousConsoleWarn = console.warn;
    const previousConsoleError = console.error;
    const forwardPipelineLog = (...args: any[]) => broadcastLog(util.format(...args));
    console.log = forwardPipelineLog;
    console.warn = forwardPipelineLog;
    console.error = forwardPipelineLog;
    try {
      broadcastLog(`Resuming ${job.originalName} from saved ${job.stage} checkpoint.`);
      const geminiClient = new GeminiClient(apiKeyPool);
      const renderer = new StudyGuideRenderer();
      const outputFiles: string[] = [];
      const timingResults: Array<{ file: string; milliseconds: number; formatted: string }> = [];
      await processCachedJob(job, cache, geminiClient, renderer, generateEnglish, outputFiles, timingResults);
      broadcastLog('Saved pipeline job completed successfully.', 'COMPLETE', outputFiles, timingResults);
    } catch (error: any) {
      broadcastLog(`Resume Error: ${error.message || String(error)}`, 'ERROR');
    } finally {
      console.log = previousConsoleLog;
      console.warn = previousConsoleWarn;
      console.error = previousConsoleError;
    }
  })();
});

app.get('/download/all', (req: Request, res: Response) => {
  if (!fs.existsSync(CONFIG.outputDir)) {
    res.status(404).send('No output files available.');
    return;
  }

  const outputFiles = fs.readdirSync(CONFIG.outputDir).filter((file) => file.endsWith('.pdf'));
  if (outputFiles.length === 0) {
    res.status(404).send('No PDF outputs available.');
    return;
  }

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="all_notes_pdfs.zip"');

  const archiveInstance = archiver('zip', { zlib: { level: 9 } });
  archiveInstance.pipe(res);

  archiveInstance.on('error', (err: Error) => {
    res.status(500).send({ error: err.message });
  });

  for (const file of outputFiles) {
    const filePath = path.join(CONFIG.outputDir, file);
    archiveInstance.file(filePath, { name: file });
  }

  archiveInstance.finalize();
});

app.get('/download/zip/:language', (req: Request, res: Response) => {
  const language = String(req.params.language).toLowerCase();
  if (language !== 'hindi' && language !== 'english') {
    res.status(400).send('Language must be hindi or english.');
    return;
  }
  if (!fs.existsSync(CONFIG.outputDir)) {
    res.status(404).send('No output files available.');
    return;
  }

  const requestedFiles = typeof req.query.files === 'string'
    ? String(req.query.files).split(',').map((file) => path.basename(file)).filter(Boolean)
    : undefined;
  const outputFiles = (requestedFiles || fs.readdirSync(CONFIG.outputDir))
    .filter((file) => fs.existsSync(path.join(CONFIG.outputDir, file)))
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
  archiveInstance.on('error', (err: Error) => res.status(500).send({ error: err.message }));
  outputFiles.forEach((file) => archiveInstance.file(path.join(CONFIG.outputDir, file), { name: file }));
  archiveInstance.finalize();
});

app.get('/download/pdf/:filename', (req: Request, res: Response) => {
  const fileName = String(req.params.filename);
  const fullPath = path.join(CONFIG.outputDir, fileName);
  if (fs.existsSync(fullPath)) {
    res.download(fullPath);
  } else {
    res.status(404).send('PDF file not found.');
  }
});

app.use((err: any, _req: Request, res: Response, _next: Function) => {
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
