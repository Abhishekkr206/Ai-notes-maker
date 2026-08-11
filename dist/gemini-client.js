"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.GeminiClient = void 0;
const genai_1 = require("@google/genai");
const config_1 = require("./config");
class GeminiClient {
    apiKeys;
    failedKeyIndexes = new Set();
    constructor(apiKeys) {
        this.apiKeys = apiKeys?.length ? [...apiKeys] : (0, config_1.getGeminiApiKeyPool)();
        if (this.apiKeys.length === 0) {
            console.warn('WARNING: GEMINI_API_KEY is not set in environment variables.');
        }
    }
    async generateNotesForPdf(pdfText, pageRangeLabel) {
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
        console.log('Generating compact, source-grounded notes draft...');
        const draft = (0, config_1.normalizeArabicNumerals)(await this.requestModel(this.getGenerationSystemInstruction(), promptPayload, pdfText, 'notes-draft'));
        console.log('Verifying notes against extracted source facts...');
        const verified = (0, config_1.normalizeArabicNumerals)(await this.requestModel(this.getVerificationSystemInstruction(), this.buildVerificationPrompt(pdfText, draft, pageRangeLabel), pdfText, 'fact-verification'));
        return this.guardUnsupportedNumbers(verified, pdfText);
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
    async requestModel(systemInstruction, contents, sourceText, stage) {
        if (this.apiKeys.length === 0) {
            throw new Error('No Gemini API keys are configured.');
        }
        let lastError = 'unknown API error';
        for (let keyIndex = 0; keyIndex < this.apiKeys.length; keyIndex += 1) {
            if (this.failedKeyIndexes.has(keyIndex))
                continue;
            const maxOutputTokens = this.getOutputTokenBudget(sourceText);
            console.log(`Gemini ${stage} request: sourceText.length=${sourceText.length}, ` +
                `max_output_tokens=${maxOutputTokens}.`);
            console.log(`Trying Gemini API key ${keyIndex + 1}/${this.apiKeys.length}.`);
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
                        'The generated notes may be truncated.');
                }
                const text = response.text || '';
                if (!text.trim()) {
                    throw new Error('AI returned an empty notes response.');
                }
                console.log(`Gemini API key ${keyIndex + 1}/${this.apiKeys.length} succeeded.`);
                return text;
            }
            catch (error) {
                this.failedKeyIndexes.add(keyIndex);
                lastError = this.redactKeyValues(error?.message || String(error));
                console.warn(`Gemini API key ${keyIndex + 1}/${this.apiKeys.length} failed; trying the next configured key.`);
            }
        }
        throw new Error(`All configured Gemini API keys failed. Last error: ${lastError}`);
    }
    redactKeyValues(message) {
        return this.apiKeys.reduce((redacted, key) => redacted.split(key).join('[redacted]'), message);
    }
    getOutputTokenBudget(sourceText) {
        // A source-aware ceiling discourages article-sized answers while leaving
        // enough room for fact-dense 20-40 page PDFs. It is a ceiling, not a fixed
        // output target, so the model may return shorter notes.
        const sourceAwareBudget = Math.ceil(sourceText.length * 0.55);
        return Math.min(config_1.CONFIG.maxOutputTokens, Math.max(4096, sourceAwareBudget));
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
