"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.PipelineCache = void 0;
const crypto_1 = __importDefault(require("crypto"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
class PipelineCache {
    rootDir = path_1.default.resolve(process.cwd(), 'cache', 'pipeline-jobs');
    constructor() {
        fs_1.default.mkdirSync(this.rootDir, { recursive: true });
    }
    createJob(pdfPath, originalName, pageRangeLabel) {
        const sourceHash = this.hashFile(pdfPath);
        const jobId = sourceHash;
        const existing = this.getJob(jobId);
        if (existing)
            return existing;
        const now = new Date().toISOString();
        const manifest = {
            version: 1,
            jobId,
            sourceHash,
            originalName,
            pageCount: 0,
            pageRangeLabel,
            stage: 'extracted',
            createdAt: now,
            updatedAt: now,
            sourceTextFile: this.filePath(jobId, 'source.txt'),
        };
        this.writeManifest(manifest);
        return manifest;
    }
    saveExtracted(job, sourceText, pageCount) {
        this.writeAtomic(job.sourceTextFile, sourceText);
        for (const downstreamFile of [job.draftFile, job.verifiedFile, job.englishFile, job.hindiPdfFile, job.englishPdfFile]) {
            if (downstreamFile && fs_1.default.existsSync(downstreamFile))
                fs_1.default.unlinkSync(downstreamFile);
        }
        return this.update(job, {
            pageCount,
            stage: 'extracted',
            draftFile: undefined,
            verifiedFile: undefined,
            englishFile: undefined,
            hindiPdfFile: undefined,
            englishPdfFile: undefined,
            lastError: undefined,
        });
    }
    updateForExtraction(job, pageRangeLabel) {
        return this.update(job, { pageRangeLabel });
    }
    saveDraft(job, draft) {
        const draftFile = this.filePath(job.jobId, 'draft.md');
        this.writeAtomic(draftFile, draft);
        return this.update(job, { draftFile, stage: 'draft', lastError: undefined });
    }
    saveVerified(job, verified) {
        const verifiedFile = this.filePath(job.jobId, 'verified.md');
        this.writeAtomic(verifiedFile, verified);
        return this.update(job, { verifiedFile, stage: 'verified', lastError: undefined });
    }
    saveEnglish(job, english) {
        const englishFile = this.filePath(job.jobId, 'english.md');
        this.writeAtomic(englishFile, english);
        return this.update(job, { englishFile, stage: 'english', lastError: undefined });
    }
    markRendered(job, hindiPdfFile, englishPdfFile) {
        return this.update(job, { stage: 'rendered', hindiPdfFile, englishPdfFile, lastError: undefined });
    }
    markError(job, error) {
        return this.update(job, { lastError: String(error?.message || error) });
    }
    readSource(job) {
        return fs_1.default.readFileSync(job.sourceTextFile, 'utf-8');
    }
    readDraft(job) {
        return job.draftFile && fs_1.default.existsSync(job.draftFile) ? fs_1.default.readFileSync(job.draftFile, 'utf-8') : undefined;
    }
    readVerified(job) {
        return job.verifiedFile && fs_1.default.existsSync(job.verifiedFile) ? fs_1.default.readFileSync(job.verifiedFile, 'utf-8') : undefined;
    }
    readEnglish(job) {
        return job.englishFile && fs_1.default.existsSync(job.englishFile) ? fs_1.default.readFileSync(job.englishFile, 'utf-8') : undefined;
    }
    getJob(jobId) {
        const manifestPath = this.manifestPath(jobId);
        if (!fs_1.default.existsSync(manifestPath))
            return undefined;
        try {
            const value = JSON.parse(fs_1.default.readFileSync(manifestPath, 'utf-8'));
            if (value.version !== 1 || value.jobId !== jobId)
                return undefined;
            return value;
        }
        catch {
            return undefined;
        }
    }
    listJobs() {
        return fs_1.default.readdirSync(this.rootDir)
            .filter((entry) => fs_1.default.existsSync(path_1.default.join(this.rootDir, entry, 'manifest.json')))
            .map((entry) => this.getJob(entry))
            .filter((job) => Boolean(job))
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }
    update(job, changes) {
        const updated = { ...job, ...changes, updatedAt: new Date().toISOString() };
        if (updated.lastError === undefined)
            delete updated.lastError;
        this.writeManifest(updated);
        return updated;
    }
    writeManifest(manifest) {
        this.writeAtomic(this.manifestPath(manifest.jobId), JSON.stringify(manifest, null, 2));
    }
    writeAtomic(filePath, contents) {
        fs_1.default.mkdirSync(path_1.default.dirname(filePath), { recursive: true });
        const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
        fs_1.default.writeFileSync(temporaryPath, contents, 'utf-8');
        fs_1.default.renameSync(temporaryPath, filePath);
    }
    manifestPath(jobId) {
        return this.filePath(jobId, 'manifest.json');
    }
    filePath(jobId, filename) {
        return path_1.default.join(this.rootDir, jobId, filename);
    }
    hashFile(filePath) {
        return crypto_1.default.createHash('sha256').update(fs_1.default.readFileSync(filePath)).digest('hex');
    }
}
exports.PipelineCache = PipelineCache;
