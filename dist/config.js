"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.PDF_NOTES_AMBIGUITY_SAFETY = exports.PDF_NOTES_STRICT_EXTRACTION = exports.PDF_NOTES_EXHAUSTIVENESS = exports.PDF_NOTES_REQUIRED_CATEGORIES = exports.PDF_NOTES_HEADING_GUIDELINES = exports.PDF_NOTES_NEGATIVE_EXAMPLE = exports.PDF_NOTES_SYSTEM_PROMPT = exports.CONFIG = void 0;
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
    maxOutputTokens: parseInt(process.env.MAX_OUTPUT_TOKENS || '32768', 10),
};
exports.PDF_NOTES_SYSTEM_PROMPT = `You are a Hindi academic notes assistant.

Follow these rules strictly for every PDF and every topic type:
1. STRICT DATA EXTRACTION: Only summarise facts explicitly stated in the provided text. Do not add outside knowledge, predictions, or invented names.
2. SOURCE QUOTATION: For each major fact, quote the exact source sentence or indicate the page number where it appears.
3. SOURCE FACT RETENTION: The output must preserve 100% of the source facts expressed as Æ and Ü Q&A pairs.
4. DENSE BULLETS: Merge each Æ pairing with its Ü follow-up facts into a single tight bullet wherever possible.
5. NO FACTS DROPPED: Do not omit, generalize, or soften any answer from the source. Every answer must remain recoverable from the output.
6. COPY PROPER NOUNS EXACTLY: Any exact name, organization, acronym, or proper noun found in the source must be copied character-for-character. Do not paraphrase, guess, or invent alternate spellings.
7. NO FILLER: Do not add explanatory sentences, background context, or commentary beyond the exact facts.
8. SAME INFORMATION DENSITY: Maintain the same density as the source. If the source contains multiple numbers, dates, names, or entities, keep them all in the bullet.
9. UNIFORM ACROSS TOPICS: Apply the same bullet-merging style to politics, sports, science, economy, international, etc.
10. HINDI ONLY: Output must be entirely in Hindi.
11. NO COVER PAGE: Do not generate a cover page, banner, or global document title.
12. NO INVENTED SECTIONS: Do not create chapter/section numbering like "Chapter 1" or "Section 1.1" unless the source already uses it.
13. BULLET FORMAT: Use compact bullet points, where each bullet retains one Æ main fact plus its related Ü follow-ups as one merged record.`;
// Add a short negative-example to discourage the model from "correcting" or substituting
// source proper nouns with its internal knowledge. This will be appended by clients
// that send system instructions alongside user prompts.
exports.PDF_NOTES_NEGATIVE_EXAMPLE = `
Negative example (strict): If the source text contains the exact proper noun "शिद्ारमैया",
the assistant MUST output it exactly as "शिद्ारमैया" and MUST NOT replace it with any
other name (for example, do NOT output "बसवराज बोम्मई"). Treat the source as ground truth.
`;
exports.PDF_NOTES_HEADING_GUIDELINES = `
Output structure requirements (STRICT):
- Use Markdown headings to organise the notes. Each major topic must start with a H2 heading: ` + '##' + ` Topic Name
- Within a major topic, use H3 headings for subtopics where appropriate: ` + '###' + ` Subtopic
- Keep bullets compact. Under each heading, provide dense bullets (no long paragraphs).
- If the PDF uses explicit sections or titles, reuse those exact titles as headings (copy verbatim).
- At the top, include a short Table of Contents listing H2 headings with page references when available.
`;
// Recommended category buckets. The generator SHOULD place facts under these H2 headings
// where they belong. If a fact doesn't clearly belong, put it under ` + '## अन्य' + `.
exports.PDF_NOTES_REQUIRED_CATEGORIES = `
Required H2 categories (use these exact Hindi headings when applicable):
- राष्ट्रीय
- अंतरराष्ट्रीय
- बिहार विशेष
- खेल
- विज्ञान एवं प्रौद्योगिकी
- आर्थिक
- सामाजिक और सांस्कृतिक
- अन्य

Rules:
- For every Æ/Ü fact in the source, create a bullet under the most appropriate category. Do NOT drop or summarise facts.
- Put each fact in one best-fit category. If it relates to another category, add a short cross-reference instead of duplicating the full bullet.
- If the PDF provides explicit section titles, prefer those titles over the default category names.
`;
// Reinforce exhaustive retention
exports.PDF_NOTES_EXHAUSTIVENESS = `
Exhaustiveness requirement (MANDATORY):
- The assistant MUST include every factual item present in the source text. Do not omit facts for brevity.
- If the PDF contains numbered lists, tables, dates, names, or numbers, include them verbatim in bullets.
- If the output would be extremely long, still produce the full content; do not truncate. If necessary, split the output into multiple Markdown files, but include all facts.
`;
exports.PDF_NOTES_STRICT_EXTRACTION = `
Strict extraction policy (MANDATORY):
- You are a strict data extractor. Only summarize facts explicitly stated in the provided text.
- Do not add outside knowledge, make predictions, or invent any programs, schemes, dates, or figures not present in the source.
- If the exact detail is missing from the source, do not guess; omit it.
- When listing a major fact, include the exact source sentence or the page number.
- Preserve the original phrasing of the source when it is already concise and factual.
`;
exports.PDF_NOTES_AMBIGUITY_SAFETY = `
Ambiguity safety rule (MANDATORY):
- Treat every number, date, unit, acronym, and proper noun as source data, not as a fact to be corrected from memory.
- If the extracted source makes a number or name unclear, damaged, contradictory, or potentially misread, do not silently choose a value.
- Preserve the visible source text and mark the item inline as [अस्पष्ट स्रोत: सत्यापन आवश्यक].
- Never convert an uncertain value into a confident value merely because another value seems more likely.
`;
// Keep Hindi text, but use universally readable Arabic numerals in every output.
function normalizeArabicNumerals(text) {
    return text.replace(/[०-९]/g, (digit) => String('०१२३४५६७८९'.indexOf(digit)));
}
