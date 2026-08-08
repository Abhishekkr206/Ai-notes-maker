"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ensurePageWaitForTimeout = ensurePageWaitForTimeout;
function ensurePageWaitForTimeout(page) {
    if (typeof page.waitForTimeout !== 'function') {
        // Provide a Promise-based fallback for environments where
        // `page.waitForTimeout` was removed or is not available.
        page.waitForTimeout = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    }
}
