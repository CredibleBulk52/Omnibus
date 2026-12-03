# foliate-js (vendored for the Books reader)

The e-book engine behind the Books reader (`frontend/src/pages/books/reader/`): EPUB, MOBI, KF8/AZW3 and PDF.

- Source: https://github.com/johnfactotum/foliate-js, commit 78914aef4466eb960965702401634c2cb348e9b1 (2026-05-01).
- Licence: MIT (`LICENSE` here). Its vendored libraries: zip.js (BSD-3-Clause, `vendor/zip.js.LICENSE`), fflate (MIT,
  `vendor/fflate.LICENSE`), PDF.js (Apache-2.0, `vendor/pdfjs/LICENSE`). The three licence files were added here from the
  packages' npm releases (@zip.js/zip.js 2.7.52, fflate 0.8.2, pdfjs-dist 5.5.207), as the minified files carry none.
- Served as plain ES modules from `/foliate/` (no build step) and loaded by the reader with a dynamic import.

Taken: the modules the viewer loads (view, paginator, fixed-layout, epub, epubcfi, mobi, fb2, comic-book, pdf, overlayer,
progress, search, text-walker, footnotes, tts) and `vendor/` (zip.js, fflate, PDF.js with its cmaps, standard fonts and,
since 2026-12-02, its `wasm/` decoders: OpenJPEG for JPEG 2000 images with its plain-JavaScript fallback, JBIG2, and QCMS
for colour profiles; from pdfjs-dist 5.5.207 with their licence files).
Left out: the demo reader, `ui/`, tests, build files, OPDS, dictionary and quote-image modules, source maps.

Changes from upstream:
- `epub.js`: a plain-JavaScript SHA-1 when Web Crypto is missing (plain HTTP), for IDPF-obfuscated fonts.
- PDF.js: the `sourceMappingURL` lines removed (the maps are not shipped).
- `pdf.js`: `wasmUrl` given to PDF.js (`vendor/pdfjs/wasm/`). Without the decoders a scanned book whose pages are
  JPEG 2000 pictures (the Internet Archive's PDFs) showed blank white pages (2026-12-02).

Security: books can contain scripts. The app's pages are served with a Content Security Policy that allows only the
app's own scripts (backend/server.js, `contentSecurityPolicy`), which the reader's book frames inherit, so a book's
scripts never run.

To update: copy the same files from a newer commit (and `wasm/` from the matching pdfjs-dist release), reapply the
changes, and run the reader tests.
