import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export type PipelineStage = 'extracted' | 'draft' | 'verified' | 'english' | 'rendered';

export interface PipelineJobManifest {
  version: 1;
  jobId: string;
  sourceHash: string;
  originalName: string;
  pageCount: number;
  pageRangeLabel: string;
  stage: PipelineStage;
  createdAt: string;
  updatedAt: string;
  sourceTextFile: string;
  draftFile?: string;
  verifiedFile?: string;
  englishFile?: string;
  hindiPdfFile?: string;
  englishPdfFile?: string;
  lastError?: string;
}

export class PipelineCache {
  private readonly rootDir = path.resolve(process.cwd(), 'cache', 'pipeline-jobs');

  constructor() {
    fs.mkdirSync(this.rootDir, { recursive: true });
  }

  public createJob(pdfPath: string, originalName: string, pageRangeLabel: string): PipelineJobManifest {
    const sourceHash = this.hashFile(pdfPath);
    const jobId = sourceHash;
    const existing = this.getJob(jobId);
    if (existing) return existing;

    const now = new Date().toISOString();
    const manifest: PipelineJobManifest = {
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

  public saveExtracted(job: PipelineJobManifest, sourceText: string, pageCount: number): PipelineJobManifest {
    this.writeAtomic(job.sourceTextFile, sourceText);
    for (const downstreamFile of [job.draftFile, job.verifiedFile, job.englishFile, job.hindiPdfFile, job.englishPdfFile]) {
      if (downstreamFile && fs.existsSync(downstreamFile)) fs.unlinkSync(downstreamFile);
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

  public updateForExtraction(job: PipelineJobManifest, pageRangeLabel: string): PipelineJobManifest {
    return this.update(job, { pageRangeLabel });
  }

  public saveDraft(job: PipelineJobManifest, draft: string): PipelineJobManifest {
    const draftFile = this.filePath(job.jobId, 'draft.md');
    this.writeAtomic(draftFile, draft);
    return this.update(job, { draftFile, stage: 'draft', lastError: undefined });
  }

  public saveVerified(job: PipelineJobManifest, verified: string): PipelineJobManifest {
    const verifiedFile = this.filePath(job.jobId, 'verified.md');
    this.writeAtomic(verifiedFile, verified);
    return this.update(job, { verifiedFile, stage: 'verified', lastError: undefined });
  }

  public saveEnglish(job: PipelineJobManifest, english: string): PipelineJobManifest {
    const englishFile = this.filePath(job.jobId, 'english.md');
    this.writeAtomic(englishFile, english);
    return this.update(job, { englishFile, stage: 'english', lastError: undefined });
  }

  public markRendered(job: PipelineJobManifest, hindiPdfFile: string, englishPdfFile?: string): PipelineJobManifest {
    return this.update(job, { stage: 'rendered', hindiPdfFile, englishPdfFile, lastError: undefined });
  }

  public markError(job: PipelineJobManifest, error: unknown): PipelineJobManifest {
    return this.update(job, { lastError: String((error as any)?.message || error) });
  }

  public readSource(job: PipelineJobManifest): string {
    return fs.readFileSync(job.sourceTextFile, 'utf-8');
  }

  public readDraft(job: PipelineJobManifest): string | undefined {
    return job.draftFile && fs.existsSync(job.draftFile) ? fs.readFileSync(job.draftFile, 'utf-8') : undefined;
  }

  public readVerified(job: PipelineJobManifest): string | undefined {
    return job.verifiedFile && fs.existsSync(job.verifiedFile) ? fs.readFileSync(job.verifiedFile, 'utf-8') : undefined;
  }

  public readEnglish(job: PipelineJobManifest): string | undefined {
    return job.englishFile && fs.existsSync(job.englishFile) ? fs.readFileSync(job.englishFile, 'utf-8') : undefined;
  }

  public getJob(jobId: string): PipelineJobManifest | undefined {
    const manifestPath = this.manifestPath(jobId);
    if (!fs.existsSync(manifestPath)) return undefined;
    try {
      const value = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as PipelineJobManifest;
      if (value.version !== 1 || value.jobId !== jobId) return undefined;
      return value;
    } catch {
      return undefined;
    }
  }

  public listJobs(): PipelineJobManifest[] {
    return fs.readdirSync(this.rootDir)
      .filter((entry) => fs.existsSync(path.join(this.rootDir, entry, 'manifest.json')))
      .map((entry) => this.getJob(entry))
      .filter((job): job is PipelineJobManifest => Boolean(job))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  private update(job: PipelineJobManifest, changes: Partial<PipelineJobManifest>): PipelineJobManifest {
    const updated = { ...job, ...changes, updatedAt: new Date().toISOString() };
    if (updated.lastError === undefined) delete updated.lastError;
    this.writeManifest(updated);
    return updated;
  }

  private writeManifest(manifest: PipelineJobManifest): void {
    this.writeAtomic(this.manifestPath(manifest.jobId), JSON.stringify(manifest, null, 2));
  }

  private writeAtomic(filePath: string, contents: string): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(temporaryPath, contents, 'utf-8');
    fs.renameSync(temporaryPath, filePath);
  }

  private manifestPath(jobId: string): string {
    return this.filePath(jobId, 'manifest.json');
  }

  private filePath(jobId: string, filename: string): string {
    return path.join(this.rootDir, jobId, filename);
  }

  private hashFile(filePath: string): string {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  }
}
