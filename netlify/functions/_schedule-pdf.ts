/**
 * Pulls the text pieces, with their positions, out of a schedule PDF using pdf.js.
 * The parsing itself is in _schedule-parse.ts.
 */
import * as pdfjsWorker from "pdfjs-dist/legacy/build/pdf.worker.mjs";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { PageText, TextItem } from "./_schedule-parse";

// Run pdf.js's worker code in this process (there are no web workers in a Netlify function).
(globalThis as any).pdfjsWorker = pdfjsWorker;

export const MAX_SCHEDULE_PDF_BYTES = 5 * 1024 * 1024;
const MAX_PAGES = 30;

export function looksLikePdf(bytes: Uint8Array) {
  return bytes.length > 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d; // %PDF-
}

/** Every page's text pieces. y is measured from the top of the page (to the text's baseline). */
export async function extractPdfText(bytes: Uint8Array): Promise<PageText[]> {
  const doc = await getDocument({
    data: new Uint8Array(bytes), // pdf.js takes ownership of the buffer
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: true,
    verbosity: 0,
  }).promise;
  try {
    if (doc.numPages > MAX_PAGES) throw new Error(`The PDF has ${doc.numPages} pages. A weekly schedule should have only a few.`);
    const pages: PageText[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      const items: TextItem[] = [];
      for (const raw of tc.items as any[]) {
        if (typeof raw?.str !== "string" || !raw.str.trim()) continue;
        const [a, b, , , e, f] = raw.transform as number[];
        if (Math.abs(b) > 0.01 || a <= 0) continue; // rotated text isn't part of the template's table
        // Convert to page coordinates from the top-left, whatever the page's origin is.
        const [x, y] = vp.convertToViewportPoint(e, f);
        items.push({ str: raw.str, x, y, w: raw.width || 0, h: raw.height || 0 });
      }
      pages.push({ page: n, width: vp.width, height: vp.height, items });
      page.cleanup();
    }
    return pages;
  } finally {
    await doc.destroy();
  }
}
