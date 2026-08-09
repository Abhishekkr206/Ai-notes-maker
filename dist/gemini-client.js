"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.GeminiClient = void 0;
const genai_1 = require("@google/genai");
const config_1 = require("./config");
class GeminiClient {
    ai;
    constructor() {
        if (!config_1.CONFIG.geminiApiKey) {
            console.warn('WARNING: GEMINI_API_KEY is not set in environment variables.');
        }
        this.ai = new genai_1.GoogleGenAI({ apiKey: config_1.CONFIG.geminiApiKey });
    }
    async generateNotesForPdf(pdfText, pageRangeLabel) {
        const promptPayload = `नीचे दिया गया पाठ पीडीएफ का मुख्य स्रोत है।
आपका कार्य इस पीडीएफ के आधार पर हिंदी में विस्तृत और सटीक अध्ययन नोट्स तैयार करना है।

=== PAGE RANGE LABEL ===
${pageRangeLabel}

=== PDF SOURCE TEXT ===
${pdfText}

निर्देश:
- पीडीएफ की जानकारी को प्राथमिक स्रोत मानें।
- यदि पीडीएफ में कोई तथ्य मौजूद है, तो उसे बदलें नहीं; वही तथ्य रखें।
- किसी भी नाम, संगठन, संक्षेप या उचित संज्ञा को स्रोत के अनुसार अक्षर-दर-अक्षर कॉपी करें। उन्हें परफ्रेज़ या अलग वर्तनी से न बदलें।
      - सामान्य ज्ञान बिल्कुल न जोड़ें, भले ही OCR पाठ अधूरा या असामान्य लगे।
      - यदि कोई तथ्य OCR पाठ में स्पष्ट रूप से उपलब्ध नहीं है, तो उसे छोड़ें या [अस्पष्ट स्रोत: सत्यापन आवश्यक] लिखें।
      - किसी भी तथ्य के लिए दूसरा संभावित मान, अनुमानित मान, या अपनी ओर से सुधार न लिखें।
      - स्रोत में [PDF NATIVE NUMERIC REFERENCE] दिखाई दे तो उसमें दिए गए अंक, दशमलव और राशियों को प्राथमिक/अधिकृत मानें। इस संदर्भ टैग को अंतिम नोट्स में न लिखें।
- किसी अन्य पीडीएफ या बाहरी दस्तावेज़ का संदर्भ न लें।
- शीर्षक/उपशीर्षक केवल स्रोत सामग्री के आधार पर बनाएं।
- मुख्य दस्तावेज़ शीर्षक, कवर पेज, या बैनर न बनाएं।
- आउटपुट पूरी तरह हिंदी में होना चाहिए।
- भाषा हिंदी रहे, लेकिन सभी अंक केवल अंग्रेज़ी/Arabic digits 0-9 में लिखें। उदाहरण: 2026, 100, ₹15,000। देवनागरी अंक ०-९ का उपयोग बिल्कुल न करें।`;
        return this.executeWithBackoff(async () => {
            const systemInstr = [
                config_1.PDF_NOTES_SYSTEM_PROMPT,
                config_1.PDF_NOTES_NEGATIVE_EXAMPLE,
                config_1.PDF_NOTES_HEADING_GUIDELINES,
                config_1.PDF_NOTES_REQUIRED_CATEGORIES,
                config_1.PDF_NOTES_EXHAUSTIVENESS,
                config_1.PDF_NOTES_STRICT_EXTRACTION,
                config_1.PDF_NOTES_AMBIGUITY_SAFETY,
                config_1.PDF_NOTES_COMPACTNESS,
            ].join('\n\n');
            const response = await this.ai.models.generateContent({
                model: config_1.CONFIG.modelName,
                contents: promptPayload,
                // Set deterministic sampling and include the strengthened system prompt.
                config: {
                    systemInstruction: systemInstr,
                    // Force deterministic decoding as much as the API allows
                    temperature: 0,
                    // Request a single candidate
                    candidateCount: 1,
                    // Increase maximum output tokens to allow exhaustive outputs per PDF
                    maxOutputTokens: config_1.CONFIG.maxOutputTokens,
                },
            });
            const normalized = (0, config_1.normalizeArabicNumerals)(response.text || '');
            return this.guardUnsupportedNumbers(normalized, pdfText);
        });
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
