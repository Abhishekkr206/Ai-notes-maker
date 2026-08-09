import { GoogleGenAI } from '@google/genai';
import {
  CONFIG,
  PDF_NOTES_SYSTEM_PROMPT,
  PDF_NOTES_NEGATIVE_EXAMPLE,
  PDF_NOTES_HEADING_GUIDELINES,
  PDF_NOTES_REQUIRED_CATEGORIES,
  PDF_NOTES_EXHAUSTIVENESS,
  PDF_NOTES_STRICT_EXTRACTION,
  PDF_NOTES_AMBIGUITY_SAFETY,
  PDF_NOTES_COMPACTNESS,
  normalizeArabicNumerals,
} from './config';

export class GeminiClient {
  private ai: GoogleGenAI;

  constructor() {
    if (!CONFIG.geminiApiKey) {
      console.warn('WARNING: GEMINI_API_KEY is not set in environment variables.');
    }
    this.ai = new GoogleGenAI({ apiKey: CONFIG.geminiApiKey });
  }

  public async generateNotesForPdf(pdfText: string, pageRangeLabel: string): Promise<string> {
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
        PDF_NOTES_SYSTEM_PROMPT,
        PDF_NOTES_NEGATIVE_EXAMPLE,
        PDF_NOTES_HEADING_GUIDELINES,
        PDF_NOTES_REQUIRED_CATEGORIES,
        PDF_NOTES_EXHAUSTIVENESS,
        PDF_NOTES_STRICT_EXTRACTION,
        PDF_NOTES_AMBIGUITY_SAFETY,
        PDF_NOTES_COMPACTNESS,
      ].join('\n\n');
      const response = await this.ai.models.generateContent({
        model: CONFIG.modelName,
        contents: promptPayload,
        // Set deterministic sampling and include the strengthened system prompt.
        config: {
          systemInstruction: systemInstr,
          // Force deterministic decoding as much as the API allows
          temperature: 0,
          // Request a single candidate
          candidateCount: 1,
          // Increase maximum output tokens to allow exhaustive outputs per PDF
          maxOutputTokens: CONFIG.maxOutputTokens,
        } as any,
      });
      const normalized = normalizeArabicNumerals(response.text || '');
      return this.guardUnsupportedNumbers(normalized, pdfText);
    });
  }

  /**
   * Prevent the model from presenting a number that is not present on the
   * source page it cited as a confident fact. This is deliberately conservative:
   * it only guards bullets with an explicit page citation and leaves uncited
   * prose untouched rather than guessing where it came from.
   */
  private guardUnsupportedNumbers(notes: string, sourceText: string): string {
    const pages = new Map<number, string>();
    const pagePattern = /--- PAGE (\d+) ---([\s\S]*?)(?=--- PAGE \d+ ---|$)/g;
    let pageMatch: RegExpExecArray | null;
    while ((pageMatch = pagePattern.exec(sourceText)) !== null) {
      pages.set(Number(pageMatch[1]), normalizeArabicNumerals(pageMatch[2]));
    }

    let guarded = 0;
    const output = notes.split('\n').map((line) => {
      const citation = line.match(/[\[(]?पृष्ठ\s*(\d+)[\])]?/);
      if (!citation) return line;
      const sourcePage = pages.get(Number(citation[1]));
      if (!sourcePage) return line;

      const nativeReference = sourcePage.match(/\[PDF NATIVE NUMERIC REFERENCE\]([\s\S]*)/);
      const authoritativeSource = nativeReference ? nativeReference[1] : sourcePage;
      const sourceNumbers = new Set(
        authoritativeSource.match(/\d[\d,]*(?:\.\d+)?%?/g) || [],
      );
      const citationStart = citation.index ?? -1;
      const citationEnd = citationStart + citation[0].length;
      const numericPattern = /₹?\d[\d,]*(?:\.\d+)?%?/g;
      return line.replace(numericPattern, (token, offset: number) => {
        if (offset >= citationStart && offset < citationEnd) return token;
        const plain = token.replace(/^₹/, '');
        const isYear = /^(19|20)\d{2}$/.test(plain);
        const needsGuard =
          !isYear &&
          (plain.length >= 3 || /[,%.]/.test(plain) || /₹/.test(token)) &&
          !sourceNumbers.has(plain);
        if (!needsGuard) return token;
        guarded += 1;
        return '[अस्पष्ट स्रोत: सत्यापन आवश्यक]';
      });
    }).join('\n');

    if (guarded > 0) {
      console.warn(`Source numeric guard flagged ${guarded} unsupported value(s).`);
    }
    return output;
  }

  private async executeWithBackoff<T>(apiFn: () => Promise<T>): Promise<T> {
    let attempt = 0;
    while (attempt < CONFIG.maxRetries) {
      try {
        return await apiFn();
      } catch (error: any) {
        attempt++;
        const errorMessage = error?.message || String(error);
        const isRateLimit =
          errorMessage.includes('429') ||
          errorMessage.includes('RESOURCE_EXHAUSTED') ||
          errorMessage.includes('Too Many Requests') ||
          error?.status === 429;

        if (isRateLimit) {
          let sleepMs = CONFIG.backoff429Ms;
          const retryMatch = errorMessage.match(/retry in ([\d\.]+)s/i) || errorMessage.match(/retryDelay"?:\s*"(\d+)s"/i);
          if (retryMatch && retryMatch[1]) {
            sleepMs = (Math.ceil(parseFloat(retryMatch[1])) + 2) * 1000;
          }

          console.warn(
            `\n⚠️ Rate limit hit (429 Too Many Requests). Pausing execution for ${sleepMs / 1000}s before retry (Attempt ${attempt}/${CONFIG.maxRetries})...`
          );
          await this.sleep(sleepMs);
        } else {
          // `fetch failed` is usually a transient DNS/TLS/socket issue. Give
          // the connection time to recover instead of retrying every 5s.
          const sleepMs = Math.min(60000, 5000 * Math.pow(2, attempt - 1));
          console.error(
            `\n❌ API Error encountered: ${errorMessage}. Retrying in ${sleepMs / 1000}s (Attempt ${attempt}/${CONFIG.maxRetries})...`
          );
          await this.sleep(sleepMs);
        }

        if (attempt >= CONFIG.maxRetries) {
          throw new Error(`Failed API request after ${CONFIG.maxRetries} attempts. Error: ${errorMessage}`);
        }
      }
    }
    throw new Error('Unexpected execution flow in API backoff wrapper.');
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
