export function ensurePageWaitForTimeout(page: any) {
  if (typeof page.waitForTimeout !== 'function') {
    // Provide a Promise-based fallback for environments where
    // `page.waitForTimeout` was removed or is not available.
    page.waitForTimeout = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  }
}
