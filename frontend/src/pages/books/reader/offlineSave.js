import * as api from './readerApi';
import * as store from './offlineBooks';

// Saving a book on this device from anywhere: the reader, the book page's Manage menu (2026-12-01). The file, the
// cover, the reader's place, notes and settings, and the reader's engine files (so the service worker has them).
export const FOLIATE = '/foliate/';
export const ENGINE_FILES = ['view.js', 'paginator.js', 'fixed-layout.js', 'epub.js', 'epubcfi.js', 'mobi.js', 'fb2.js', 'comic-book.js', 'overlayer.js',
  'progress.js', 'search.js', 'text-walker.js', 'footnotes.js', 'vendor/zip.js', 'vendor/fflate.js'];
// PDFs also need PDF.js's two stylesheets and its standard fonts (for PDFs that use them without embedding them).
// Its CJK character maps (1.7 MB) are left to the first online read of such a book.
const PDF_FONTS = ['FoxitDingbats.pfb', 'FoxitFixed.pfb', 'FoxitFixedBold.pfb', 'FoxitFixedBoldItalic.pfb', 'FoxitFixedItalic.pfb',
  'FoxitSerif.pfb', 'FoxitSerifBold.pfb', 'FoxitSerifBoldItalic.pfb', 'FoxitSerifItalic.pfb', 'FoxitSymbol.pfb',
  'LiberationSans-Bold.ttf', 'LiberationSans-BoldItalic.ttf', 'LiberationSans-Italic.ttf', 'LiberationSans-Regular.ttf'];
// And its decoders for JPEG 2000 and JBIG2 images and colour profiles (2026-12-02): a scanned book is all such images.
const PDF_DECODERS = ['openjpeg.wasm', 'jbig2.wasm', 'qcms_bg.wasm'];
export const PDF_FILES = ['pdf.js', 'vendor/pdfjs/pdf.mjs', 'vendor/pdfjs/pdf.worker.mjs', 'vendor/pdfjs/text_layer_builder.css', 'vendor/pdfjs/annotation_layer_builder.css',
  ...PDF_FONTS.map(f => `vendor/pdfjs/standard_fonts/${f}`), ...PDF_DECODERS.map(f => `vendor/pdfjs/wasm/${f}`)];

export const cacheEngine = format => Promise.allSettled([...ENGINE_FILES, ...(format === 'pdf' ? PDF_FILES : [])].map(f => fetch(FOLIATE + f)));
export async function fetchCover(id, hasCover) {
  if (!hasCover) return null;
  try { const r = await fetch(`/api/bookshelf/covers/${encodeURIComponent(id)}`); return r.ok ? await r.blob() : null; } catch { return null; }
}
// → the saved meta. Throws with the reason when it cannot.
export async function saveForOffline(id) {
  if (!store.offlineSupported()) throw new Error(store.whyUnsupported());
  const d = await api.getReading(id);
  const [blob, cover] = await Promise.all([api.getFile(d.copy.id), fetchCover(id, d.book.hasCover)]);
  await store.saveBook(id, { blob, format: d.copy.format, copyId: d.copy.id, cover,
    snapshot: { book: d.book, copies: d.copies, place: d.place, annotations: d.annotations, prefs: d.prefs } });
  await cacheEngine(d.copy.format);
  return store.savedMeta(id);
}
