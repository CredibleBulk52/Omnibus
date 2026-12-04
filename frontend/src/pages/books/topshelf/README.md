# Books Top Shelf

Import the default or named TopShelfPage from this directory in BooksShell when the endpoint is ready. Pass the reader's isAdmin flag and an onSuggest(kind) callback returning the suggestion promise. The component handles pending and rejected suggestions. The API and existing router are outside this handoff.

The showcase pairs a lamplit oak display with green cloth and a prize ledger. EntryCard renders the original cover or its cloth fallback, stacked series jackets, award scope and the read count. A circular gilt seal denotes a win, an outlined tab denotes a nomination, and a sash marks recognition for the whole series. Screen adaptations have ticket stubs. Critical notes have paper clippings with separate source links.

useTopShelf calls the existing library-aware getJson helper. The sample is loaded only in Vite development on an identifiable 404. The helper currently discards HTTP status when a response has a custom error message. Preserving error.status in booksApi would allow that 404 variant to use the fixture too. No new payload fields are required.

The award filter applies to the specific prize group. Screen and review entries can use matching award records by entry key. Author read status is inferred from matching group entries because book references on author records do not include read progress.

At phone width the gallery shows a full card and part of the next, with native horizontal scrolling. The showcase keeps its cover and text side by side. Larger content containers step through three, five and seven columns at 570, 930 and 1450 CSS pixels. Two-book groups keep the same card size. The sample includes a 21-entry group, book- and series-level honours, coverless books, a long title, sample review and announced film. The test also exercises an empty library.
