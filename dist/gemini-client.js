"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.GeminiClient = void 0;
const genai_1 = require("@google/genai");
const config_1 = require("./config");
class GeminiClient {
    apiKeys;
    constructor(apiKeys) {
        this.apiKeys = apiKeys?.length ? [...apiKeys] : (0, config_1.getGeminiApiKeyPool)();
        if (this.apiKeys.length === 0) {
            console.warn('WARNING: GEMINI_API_KEY is not set in environment variables.');
        }
    }
    async generateNotesForPdf(pdfText, pageRangeLabel, callbacks = {}, existingDraft) {
        const promptPayload = `नीचे दिया गया पाठ पीडीएफ का मुख्य स्रोत है।
आपका कार्य इस पीडीएफ के आधार पर हिंदी में संक्षिप्त, सटीक और पूर्ण revision notes तैयार करना है।

=== PAGE RANGE LABEL ===
${pageRangeLabel}

=== PDF SOURCE TEXT ===
${pdfText}

निर्देश:
- पीडीएफ की जानकारी को प्राथमिक स्रोत मानें।
- सभी source facts और data रखें, लेकिन उनकी व्याख्या/दोहराव को हटाकर compact revision format में लिखें।
- किसी भी नाम, संगठन, संक्षेप, title, date, number, rank या relationship को स्रोत के अनुसार ही रखें।
- सामान्य ज्ञान बिल्कुल न जोड़ें, भले ही OCR पाठ अधूरा या असामान्य लगे।
- यदि कोई तथ्य OCR पाठ में स्पष्ट नहीं है, तो अनुमान न लगाएं और दूसरा संभावित मान न लिखें।
- स्रोत में [PDF NATIVE NUMERIC REFERENCE] दिखाई दे तो उसमें दिए गए अंक, दशमलव और राशियों को प्राथमिक/अधिकृत मानें। इस संदर्भ टैग को अंतिम नोट्स में न लिखें।
- किसी अन्य पीडीएफ या बाहरी दस्तावेज़ का संदर्भ न लें।
- शीर्षक/उपशीर्षक केवल स्रोत सामग्री के आधार पर बनाएं।
- मुख्य दस्तावेज़ शीर्षक, कवर पेज, या बैनर न बनाएं।
- fixed page target न बनाएं; document की length के अनुपात में output रखें।
- हर तथ्य को सबसे छोटे faithful bullet में लिखें। संबंधित आंकड़े, तारीख, नाम और परिणाम को एक ही bullet में जोड़ें।
- छोटे source points को full prose में expand न करें।
- स्रोत में '[TABLE START]' और '[TABLE END]' के बीच की हर row/cell रखें; columns और उनके संबंध न मिलाएं। readable हो तो Markdown table बनाएं, बहुत wide हो तो compact key-value format अपनाएं, लेकिन कोई cell/fact न हटाएं।
- '[TABLE START]', '[TABLE ROW]', '[TABLE END]', और '[OCR TABLE LAYOUT]' जैसे extraction markers को अंतिम notes में न लिखें।
- व्याख्यात्मक भाषा हिंदी रखें, लेकिन source में English proper nouns, book/work titles, acronyms, और official names हों तो उन्हें source की original spelling में ही रखें।
- भाषा हिंदी रहे, लेकिन सभी अंक केवल अंग्रेज़ी/Arabic digits 0-9 में लिखें। उदाहरण: 2026, 100, ₹15,000। देवनागरी अंक ०-९ का उपयोग बिल्कुल न करें।`;
        let draft;
        if (existingDraft?.trim()) {
            draft = (0, config_1.normalizeArabicNumerals)(existingDraft);
            console.log('Reusing saved Gemini notes draft; skipping notes-generation request.');
        }
        else {
            console.log('Generating compact, source-grounded notes draft...');
            draft = (0, config_1.normalizeArabicNumerals)(await this.requestModel(this.getGenerationSystemInstruction(), promptPayload, pdfText, 'notes-draft'));
            await callbacks.onDraft?.(draft);
        }
        console.log('Verifying notes against extracted source facts...');
        const verified = (0, config_1.normalizeArabicNumerals)(await this.requestModel(this.getVerificationSystemInstruction(), this.buildVerificationPrompt(pdfText, draft, pageRangeLabel), pdfText, 'fact-verification'));
        const guarded = this.guardUnsupportedNumbers(verified, pdfText);
        await callbacks.onVerified?.(guarded);
        return guarded;
    }
    async verifySavedDraft(pdfText, draft, pageRangeLabel) {
        return this.generateNotesForPdf(pdfText, pageRangeLabel, {}, draft);
    }
    /**
     * Translate only the already verified Hindi Markdown. This deliberately does
     * not revisit OCR/source text, so translation cannot replace the Hindi
     * pipeline's factual authority or change its established behavior.
     */
    async translateVerifiedNotesToEnglish(hindiMarkdown) {
        console.log('Translating verified Hindi notes into English...');
        const protectedSource = this.protectNumericTokens(hindiMarkdown);
        let translated = (0, config_1.normalizeArabicNumerals)(await this.requestModel(this.getEnglishTranslationSystemInstruction(), this.buildEnglishTranslationPrompt(protectedSource.text), protectedSource.text, 'english-translation'));
        let missingPlaceholders = this.findMissingNumericPlaceholders(protectedSource.values, translated);
        for (let repairAttempt = 1; repairAttempt <= 2 && missingPlaceholders.length > 0; repairAttempt += 1) {
            console.warn(`English translation is missing ${missingPlaceholders.length} numeric placeholder(s); ` +
                `running source-grounded repair pass ${repairAttempt}/2.`);
            translated = (0, config_1.normalizeArabicNumerals)(await this.requestModel(this.getEnglishTranslationRepairSystemInstruction(), this.buildEnglishTranslationRepairPrompt(protectedSource, translated, missingPlaceholders), protectedSource.text, 'english-translation-repair'));
            missingPlaceholders = this.findMissingNumericPlaceholders(protectedSource.values, translated);
        }
        missingPlaceholders = this.findMissingNumericPlaceholders(protectedSource.values, translated);
        if (missingPlaceholders.length > 0) {
            console.warn(`English translation still lacks ${missingPlaceholders.length} numeric placeholder(s) after repair; ` +
                'adding source-preserved numeric facts before finalization.');
            translated = this.appendMissingNumericFacts(translated, missingPlaceholders);
        }
        const restoredTranslation = this.restoreNumericPlaceholders(translated, protectedSource.values);
        return this.verifyEnglishTranslation(restoredTranslation);
    }
    getGenerationSystemInstruction() {
        return [
            config_1.PDF_NOTES_SYSTEM_PROMPT,
            config_1.PDF_NOTES_NEGATIVE_EXAMPLE,
            config_1.PDF_NOTES_HEADING_GUIDELINES,
            config_1.PDF_NOTES_REQUIRED_CATEGORIES,
            config_1.PDF_NOTES_EXHAUSTIVENESS,
            config_1.PDF_NOTES_STRICT_EXTRACTION,
            config_1.PDF_NOTES_AMBIGUITY_SAFETY,
            config_1.PDF_NOTES_COMPACTNESS,
        ].join('\n\n');
    }
    getVerificationSystemInstruction() {
        return `You are the final source-only fact verifier for Hindi competitive-exam notes.

The supplied PDF extraction is the sole authority. Do not use outside knowledge. Internally make a checklist of every source name, date, number, percentage, amount, ranking, winner/recipient, title, organisation, location, scheme/act/policy, definition, and important list relationship. Then revise the draft notes against that checklist.

Return only the complete corrected Markdown notes. Keep all supported source facts and important list members. Remove invented, unsupported, substituted, or conflicting claims. When a source-supported high-value fact is missing, restore it as a compact bullet. Preserve exact source values and relationships; never replace uncertain OCR with a likely-looking value. Keep the result concise by removing explanation and repetition, not by dropping factual data.`;
    }
    getEnglishTranslationSystemInstruction() {
        return `You translate verified Hindi competitive-exam revision notes into English.

The supplied Hindi Markdown is the complete authority. Translate text faithfully, but never summarize, omit, expand, reorganize, add facts, or correct facts from outside knowledge. Preserve Markdown structure exactly where practical: heading order, bullet order, bold emphasis, numbered lists, and every Markdown table row/column. Keep all numbers, dates, percentages, currency amounts, ranks, acronyms, official names, existing English text, and proper nouns exactly as written unless a direct English translation is explicitly present in the Hindi text.

Return only English Markdown. Do not add translation notes, explanations, a cover page, or any commentary.`;
    }
    getEnglishTranslationRepairSystemInstruction() {
        return `You repair a translated English Markdown study guide using the verified Hindi Markdown as the only authority.

Return the complete corrected English Markdown only. Preserve the English draft's structure and wording wherever it is already faithful. Restore every listed missing numeric value exactly as digits in its correct corresponding fact, date, table cell, bullet, or list. Never spell numeric values out as words, never summarize, and never add outside knowledge.`;
    }
    buildVerificationPrompt(sourceText, draft, pageRangeLabel) {
        return `Verify and finalize the draft notes below.

Required checks:
1. Check every name, date, number, statistic, percentage, currency amount, year, award/winner, work title, organisation, place, ranking, section/list item, and named relationship against the source.
2. If the draft conflicts with the source, replace only that value/relationship with the source-supported one.
3. If an important source fact is missing, restore it compactly. Do not drop a correct source fact merely because it is difficult or uncommon.
4. If a draft claim has no support in the source, remove it. Do not add an ambiguity value, alternative, explanation, or external correction.
5. Keep all source facts/data while making presentation compact. Do not expand the notes into an article. Use the same document-size-aware length principle; no fixed page-count target.
6. Keep the clean विषय-सूची and major-topic Markdown structure. Return Markdown only, with no audit commentary.

=== PAGE RANGE LABEL ===
${pageRangeLabel}

=== EXTRACTED PDF SOURCE (ONLY AUTHORITY) ===
${sourceText}

=== DRAFT NOTES TO VERIFY ===
${draft}`;
    }
    buildEnglishTranslationPrompt(hindiMarkdown) {
        return `Translate the verified Hindi notes below into English Markdown.

Mandatory preservation rules:
1. Keep the same major headings, heading order, bullets, tables, table rows, table columns, and key-value relationships.
2. Preserve every number, date, year, percentage, currency amount, ranking, acronym, organisation, proper noun, title, and existing English phrase exactly. Do not translate or alter numeric formatting.
3. Translate Hindi explanatory text into simple, exam-friendly English only.
4. Do not summarize, omit data, combine bullets, add facts, or use outside knowledge.
5. Return Markdown only; do not state that this is a translation.

Numeric preservation protocol:
- Every token like [[VALUE_A]] is a protected source number.
- Copy every protected token exactly, without changing its letters, digits, brackets, or order within its fact.
- Never remove, combine, split, translate, or renumber protected tokens.

=== VERIFIED HINDI MARKDOWN ===
${hindiMarkdown}`;
    }
    buildEnglishTranslationRepairPrompt(protectedSource, englishMarkdown, missingPlaceholders) {
        const missingDetails = missingPlaceholders
            .map((item) => `${item.placeholder} = ${item.value}\nSource context: ${item.sourceLine}`)
            .join('\n');
        return `Repair the English translation below. The following protected numeric tokens are present in the source but missing from the English draft:

${missingDetails}

Restore each exact placeholder in the matching source fact. Preserve every other protected placeholder too. Return the complete repaired English Markdown, not a patch or explanation.

=== VERIFIED HINDI MARKDOWN ===
${protectedSource.text}

=== ENGLISH DRAFT TO REPAIR ===
${englishMarkdown}`;
    }
    async requestModel(systemInstruction, contents, sourceText, stage) {
        if (this.apiKeys.length === 0) {
            throw new Error('No Gemini API keys are configured.');
        }
        let lastError = 'unknown API error';
        // Key failures are request-specific. A key that failed for draft generation
        // must still be available for the independent verification request.
        const failedKeyIndexes = new Set();
        for (let keyIndex = 0; keyIndex < this.apiKeys.length; keyIndex += 1) {
            if (failedKeyIndexes.has(keyIndex))
                continue;
            const maxOutputTokens = this.getOutputTokenBudget(sourceText, stage);
            console.log(`Gemini ${stage} request: sourceText.length=${sourceText.length}, ` +
                `max_output_tokens=${maxOutputTokens}.`);
            console.log(`Trying Gemini API key ${keyIndex + 1}/${this.apiKeys.length}.`);
            let attempt = 0;
            while (attempt < config_1.CONFIG.requestRetries) {
                attempt += 1;
                try {
                    const ai = new genai_1.GoogleGenAI({ apiKey: this.apiKeys[keyIndex] });
                    const response = await ai.models.generateContent({
                        model: config_1.CONFIG.modelName,
                        contents,
                        config: {
                            systemInstruction,
                            temperature: 0,
                            candidateCount: 1,
                            maxOutputTokens,
                        },
                    });
                    const finishReason = String(response.candidates?.[0]?.finishReason || 'UNKNOWN');
                    if (finishReason !== 'STOP') {
                        console.warn(`Gemini ${stage} response did not stop normally: finishReason=${finishReason}, ` +
                            `sourceText.length=${sourceText.length}, max_output_tokens=${maxOutputTokens}. ` +
                            'The generated response may be truncated.');
                    }
                    const text = response.text || '';
                    if (!text.trim())
                        throw new Error('AI returned an empty notes response.');
                    console.log(`Gemini API key ${keyIndex + 1}/${this.apiKeys.length} succeeded on attempt ${attempt}.`);
                    return text;
                }
                catch (error) {
                    lastError = this.redactKeyValues(error?.message || String(error));
                    const permanent = this.isPermanentApiError(error);
                    if (permanent || attempt >= config_1.CONFIG.requestRetries)
                        break;
                    const sleepMs = Math.min(30000, 2000 * Math.pow(2, attempt - 1));
                    console.warn(`Gemini ${stage} key ${keyIndex + 1}/${this.apiKeys.length} attempt ${attempt} failed ` +
                        `(${lastError}); retrying in ${sleepMs / 1000}s.`);
                    await this.sleep(sleepMs);
                }
            }
            failedKeyIndexes.add(keyIndex);
            console.warn(`Gemini API key ${keyIndex + 1}/${this.apiKeys.length} failed for ${stage}; trying the next configured key.`);
        }
        throw new Error(`All configured Gemini API keys failed. Last error: ${lastError}`);
    }
    isPermanentApiError(error) {
        const message = String(error?.message || error || '').toLowerCase();
        const status = Number(error?.status || error?.statusCode || 0);
        return status === 400 || status === 401 || status === 403 ||
            message.includes('permission_denied') || message.includes('api key not valid') ||
            message.includes('invalid argument');
    }
    redactKeyValues(message) {
        return this.apiKeys.reduce((redacted, key) => redacted.split(key).join('[redacted]'), message);
    }
    getOutputTokenBudget(sourceText, stage) {
        if (stage === 'english-translation' || stage === 'english-translation-repair') {
            return config_1.CONFIG.maxOutputTokens;
        }
        // A source-aware ceiling discourages article-sized answers while leaving
        // enough room for fact-dense 20-40 page PDFs. Note generation and
        // verification remain compact, unlike the full-fidelity translation step.
        const sourceAwareBudget = Math.ceil(sourceText.length * 0.55);
        return Math.min(config_1.CONFIG.maxOutputTokens, Math.max(4096, sourceAwareBudget));
    }
    verifyEnglishTranslation(englishMarkdown) {
        const englishTableRows = this.countMarkdownTableRows(englishMarkdown);
        const englishBullets = this.countMarkdownBullets(englishMarkdown);
        if (englishTableRows === 0 && englishBullets === 0) {
            throw new Error('English translation returned no usable Markdown content.');
        }
        return englishMarkdown;
    }
    appendMissingNumericFacts(translated, missingPlaceholders) {
        const lines = missingPlaceholders
            .map((item) => `- ${item.sourceLine}`)
            .join('\n');
        return `${translated.trimEnd()}\n\n### Source-preserved numeric facts\n${lines}`;
    }
    findMissingNumericTokens(source, translated) {
        const tokenPattern = /₹?\d[\d,]*(?:\.\d+)?%?/g;
        // Repeated years (for example, 2025 in several bullets) may be safely
        // consolidated by a faithful translation. Require each distinct factual
        // value to survive, while structural table/bullet warnings catch broader
        // presentation changes separately.
        const sourceTokens = new Set((0, config_1.normalizeArabicNumerals)(source).match(tokenPattern) || []);
        const translatedTokens = new Set((0, config_1.normalizeArabicNumerals)(translated).match(tokenPattern) || []);
        return [...sourceTokens].filter((token) => !translatedTokens.has(token));
    }
    protectNumericTokens(markdown) {
        const normalized = (0, config_1.normalizeArabicNumerals)(markdown);
        const tokenPattern = /(?:\u20B9)?\d[\d,]*(?:\.\d+)?%?/g;
        const values = [];
        let counter = 0;
        const text = normalized.replace(tokenPattern, (value) => {
            counter += 1;
            const placeholder = `[[VALUE_${this.toAlphabeticToken(counter)}]]`;
            values.push({ placeholder, value, sourceLine: '' });
            return placeholder;
        });
        const lines = text.split(/\r?\n/);
        values.forEach((item) => {
            item.sourceLine = lines.find((line) => line.includes(item.placeholder))?.trim() || item.value;
        });
        return { text, values };
    }
    toAlphabeticToken(value) {
        let number = value;
        let token = '';
        while (number > 0) {
            number -= 1;
            token = String.fromCharCode(65 + (number % 26)) + token;
            number = Math.floor(number / 26);
        }
        return token || 'A';
    }
    findMissingNumericPlaceholders(values, translated) {
        return values.filter((item) => !translated.includes(item.placeholder));
    }
    restoreNumericPlaceholders(translated, values) {
        return values.reduce((output, item) => output.split(item.placeholder).join(item.value), translated);
    }
    countMarkdownTableRows(markdown) {
        return markdown
            .split(/\r?\n/)
            .filter((line) => /^\s*\|.*\|\s*$/.test(line))
            .filter((line) => !/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line))
            .length;
    }
    countMarkdownBullets(markdown) {
        return markdown
            .split(/\r?\n/)
            .filter((line) => /^\s*(?:[-*+]\s+|\d+[.)]\s+)/.test(line))
            .length;
    }
    /**
     * Prevent the model from presenting a number that is not present on the
     * source page it cited as a confident fact. This is deliberately conservative:
     * it only guards bullets with an explicit page citation and leaves uncited
     * prose untouched rather than guessing where it came from.
     */
    guardUnsupportedNumbers(notes, sourceText) {
        const pages = new Map();
        const pagePattern = /--- PAGE (\d+) ---([\s\S]*?)(?=--- PAGE \d+ ---|$)/g;
        let pageMatch;
        while ((pageMatch = pagePattern.exec(sourceText)) !== null) {
            pages.set(Number(pageMatch[1]), (0, config_1.normalizeArabicNumerals)(pageMatch[2]));
        }
        let guarded = 0;
        const output = notes.split('\n').map((line) => {
            const citation = line.match(/[\[(]?पृष्ठ\s*(\d+)[\])]?/);
            if (!citation)
                return line;
            const sourcePage = pages.get(Number(citation[1]));
            if (!sourcePage)
                return line;
            const nativeReference = sourcePage.match(/\[PDF NATIVE NUMERIC REFERENCE\]([\s\S]*)/);
            const authoritativeSource = nativeReference ? nativeReference[1] : sourcePage;
            const sourceNumbers = new Set(authoritativeSource.match(/\d[\d,]*(?:\.\d+)?%?/g) || []);
            const citationStart = citation.index ?? -1;
            const citationEnd = citationStart + citation[0].length;
            const numericPattern = /₹?\d[\d,]*(?:\.\d+)?%?/g;
            return line.replace(numericPattern, (token, offset) => {
                if (offset >= citationStart && offset < citationEnd)
                    return token;
                const plain = token.replace(/^₹/, '');
                const isYear = /^(19|20)\d{2}$/.test(plain);
                const needsGuard = !isYear &&
                    (plain.length >= 3 || /[,%.]/.test(plain) || /₹/.test(token)) &&
                    !sourceNumbers.has(plain);
                if (!needsGuard)
                    return token;
                guarded += 1;
                return '[अस्पष्ट स्रोत: सत्यापन आवश्यक]';
            });
        }).join('\n');
        if (guarded > 0) {
            console.warn(`Source numeric guard flagged ${guarded} unsupported value(s).`);
        }
        return output;
    }
    async executeWithBackoff(apiFn) {
        let attempt = 0;
        while (attempt < config_1.CONFIG.maxRetries) {
            try {
                return await apiFn();
            }
            catch (error) {
                attempt++;
                const errorMessage = error?.message || String(error);
                const isRateLimit = errorMessage.includes('429') ||
                    errorMessage.includes('RESOURCE_EXHAUSTED') ||
                    errorMessage.includes('Too Many Requests') ||
                    error?.status === 429;
                if (isRateLimit) {
                    let sleepMs = config_1.CONFIG.backoff429Ms;
                    const retryMatch = errorMessage.match(/retry in ([\d\.]+)s/i) || errorMessage.match(/retryDelay"?:\s*"(\d+)s"/i);
                    if (retryMatch && retryMatch[1]) {
                        sleepMs = (Math.ceil(parseFloat(retryMatch[1])) + 2) * 1000;
                    }
                    console.warn(`\n⚠️ Rate limit hit (429 Too Many Requests). Pausing execution for ${sleepMs / 1000}s before retry (Attempt ${attempt}/${config_1.CONFIG.maxRetries})...`);
                    await this.sleep(sleepMs);
                }
                else {
                    // `fetch failed` is usually a transient DNS/TLS/socket issue. Give
                    // the connection time to recover instead of retrying every 5s.
                    const sleepMs = Math.min(60000, 5000 * Math.pow(2, attempt - 1));
                    console.error(`\n❌ API Error encountered: ${errorMessage}. Retrying in ${sleepMs / 1000}s (Attempt ${attempt}/${config_1.CONFIG.maxRetries})...`);
                    await this.sleep(sleepMs);
                }
                if (attempt >= config_1.CONFIG.maxRetries) {
                    throw new Error(`Failed API request after ${config_1.CONFIG.maxRetries} attempts. Error: ${errorMessage}`);
                }
            }
        }
        throw new Error('Unexpected execution flow in API backoff wrapper.');
    }
    sleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }
}
exports.GeminiClient = GeminiClient;
