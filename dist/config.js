"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.PDF_NOTES_AMBIGUITY_SAFETY = exports.PDF_NOTES_COMPACTNESS = exports.PDF_NOTES_STRICT_EXTRACTION = exports.PDF_NOTES_EXHAUSTIVENESS = exports.PDF_NOTES_REQUIRED_CATEGORIES = exports.PDF_NOTES_HEADING_GUIDELINES = exports.PDF_NOTES_NEGATIVE_EXAMPLE = exports.PDF_NOTES_SYSTEM_PROMPT = exports.CONFIG = void 0;
exports.getGeminiApiKeyPool = getGeminiApiKeyPool;
exports.normalizeArabicNumerals = normalizeArabicNumerals;
const dotenv_1 = __importDefault(require("dotenv"));
const path_1 = __importDefault(require("path"));
dotenv_1.default.config();
exports.CONFIG = {
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    modelName: process.env.GEMINI_MODEL || 'gemini-3.6-flash',
    outputDir: path_1.default.resolve(process.cwd(), 'notes_outputs'),
    throttleMs: 5000,
    backoff429Ms: 36000,
    maxRetries: 10,
    requestRetries: parseInt(process.env.GEMINI_REQUEST_RETRIES || '3', 10),
    maxOutputTokens: parseInt(process.env.MAX_OUTPUT_TOKENS || '65536', 10),
};
function uniqueKeys(keys) {
    const seen = new Set();
    return keys
        .map((key) => String(key || '').trim())
        .filter((key) => {
        if (!key || seen.has(key))
            return false;
        seen.add(key);
        return true;
    });
}
function getGeminiApiKeyPool(websiteKey) {
    return uniqueKeys([
        websiteKey,
        process.env.GEMINI_API_KEY_1,
        process.env.GEMINI_API_KEY_2,
        process.env.GEMINI_API_KEY_3,
        exports.CONFIG.geminiApiKey,
    ]);
}
exports.PDF_NOTES_SYSTEM_PROMPT = `You create Hindi competitive-exam revision notes from one supplied PDF source.

The source is the only factual authority. Never use general knowledge, memory, or likely-looking corrections.

Keep high-value exam facts: names, dates, numbers, statistics, percentages, ranks, winners, titles, organisations, places, schemes, acts, policies, definitions, comparisons, and important list members. Compress or remove generic introductions, repeated context, decorative prose, and long background explanations.

Preserve a kept fact exactly: never change, substitute, infer, repair, or invent a name, date, number, ranking, recipient, title, location, or organisation. If OCR text is uncertain, keep its visible wording only when useful; otherwise omit that uncertain item. Never create an alternate value or a guessed correction.`;
// Add a short negative-example to discourage the model from "correcting" or substituting
// source proper nouns with its internal knowledge. This will be appended by clients
// that send system instructions alongside user prompts.
exports.PDF_NOTES_NEGATIVE_EXAMPLE = `
Negative example (strict): If the source text contains the exact proper noun "शिद्ारमैया",
the assistant MUST output it exactly as "शिद्ारमैया" and MUST NOT replace it with any
other name (for example, do NOT output "बसवराज बोम्मई"). Treat the source as ground truth.
`;
exports.PDF_NOTES_HEADING_GUIDELINES = `
Markdown structure:
- Start with ` + '## विषय-सूची' + ` and list only the major H2 topics. Keep it short; never list individual bullets.
- Use H2 headings for broad study topics only. Use H3 only for a real source subsection containing several related facts.
- Do not create a heading for one fact, one scheme, one date, or one list item.
- Preserve every source table marked with '[TABLE START]'/'[TABLE END]'; do not turn a table into a summary that loses rows, columns, or cell relationships.
- Use a Markdown table when the detected columns are readable. For a very wide table, use compact key-value rows while preserving every original cell and row relationship.
- Never copy '[TABLE START]', '[TABLE ROW]', '[TABLE END]', or '[OCR TABLE LAYOUT]' markers into the final notes.
- Do not add a cover page, banner, generic introduction, conclusion, or per-bullet source citations.
`;
// Recommended category buckets. The generator SHOULD place facts under these H2 headings
// where they belong. If a fact doesn't clearly belong, put it under ` + '## अन्य' + `.
exports.PDF_NOTES_REQUIRED_CATEGORIES = `
Suggested H2 categories (use only when applicable):
- राष्ट्रीय
- अंतरराष्ट्रीय
- बिहार विशेष
- खेल
- विज्ञान एवं प्रौद्योगिकी
- आर्थिक
- सामाजिक और सांस्कृतिक
- अन्य

Rules:
- Put each kept fact in one best-fit category. Never duplicate a fact in another category.
- If the PDF provides explicit section titles, prefer those titles over the default category names.
`;
// Reinforce exhaustive retention
exports.PDF_NOTES_EXHAUSTIVENESS = `
Exam-value retention (MANDATORY):
- Keep every high-priority exam fact and the relationships within important source lists/tables.
- Treat every marked table row and cell as factual source data; preserve all meaningful rows, names, numbers, and relationships.
- Do not reduce a list to only its count when the listed people, titles, values, or places are exam-relevant.
- Low-priority explanation may be compressed aggressively or omitted; compress presentation, never alter a kept fact.
`;
exports.PDF_NOTES_STRICT_EXTRACTION = `
Strict extraction policy (MANDATORY):
- You are a strict data extractor. Only summarize facts explicitly stated in the provided text.
- Do not add outside knowledge, make predictions, or invent any programs, schemes, dates, or figures not present in the source.
- Copy proper nouns, titles, dates, figures, ranks, and named relationships exactly as given in the source.
- When table markers are present, preserve their row/cell structure in Markdown or compact key-value form; do not merge unrelated cells.
- If the exact detail is missing, unclear, damaged, or contradictory in the source, do not guess or replace it with a plausible value.
`;
exports.PDF_NOTES_COMPACTNESS = `
Compact revision format (MANDATORY — this is a short-notes task, not a textbook rewrite):
- Scale the output to the source document. Never target a fixed page count: a short PDF should yield short notes, and a 20-30 page PDF may legitimately yield 10-12+ pages.
- Retain all source facts and data, while removing only repetition, decorative prose, generic introductions, and non-exam explanation. The reduction must come from presentation, not from deleting names, dates, numbers, lists, or factual relationships.
- Write each retained record in the fewest faithful words. Merge related question, answer, date, place, people, figures, and result into one bullet.
- Convert prose to short bullets, key-value forms, compact comparisons, or tables. Do not turn short source lines into full prose sentences.
- Do not add introductions, conclusions, transitions, generic labels, repeated framing, or explanatory background unless it is itself exam-relevant.
- Prefer semicolons and compact labels inside a bullet over several bullets or subheadings.
- Do not repeat the same fact in multiple categories.
`;
exports.PDF_NOTES_AMBIGUITY_SAFETY = `
Ambiguity safety rule (MANDATORY):
- Treat every number, date, unit, acronym, and proper noun as source data, not as a fact to be corrected from memory.
- If the extracted source makes a number or name unclear, damaged, contradictory, or potentially misread, do not silently choose a value.
- Preserve the visible source text only if the fact is still useful; otherwise omit it. Do not manufacture an alternate reading.
- Never convert an uncertain value into a confident value merely because another value seems more likely.
`;
// Keep Hindi text, but use universally readable Arabic numerals in every output.
function normalizeArabicNumerals(text) {
    return text.replace(/[०-९]/g, (digit) => String('०१२३४५६७८९'.indexOf(digit)));
}
