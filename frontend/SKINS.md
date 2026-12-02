# Frontend presentation

Current reference, reviewed October 26, 2026. Comic is the only supported skin. Comic (OLD), Wood and Panel and their legacy page branches have been retired.

## Theme and styles

The desktop and mobile comics navigation share the same admin Library badge. It refreshes on library fixes and every two minutes.

- [theme.js](src/theme.js) keeps `data-theme="comic"` on the document for existing CSS selectors and removes the old browser skin preference. It is not a skin picker.
- [App.css](src/App.css) defines shared colors and base styles. Prefer its CSS variables over repeated literal colors.
- Page and component stylesheets live beside the other styles under `src/`. Scope page-specific rules to their page; shared changes affect all consumers.
- Inline values remain appropriate for dynamic colors, positions and measurements. Repeated static styling belongs in reusable classes or components.

## Books pages

Pasting an Anna’s Archive record starts an automatic transfer. Queue shows the partner wait, scheduled retries, transferred bytes, and checksum verification. Transient failures get three scheduled retries; a server's longer retry delay takes precedence. Browser verification or an exhausted retry budget brings the job back for review.

When a completed ebook needs identification, Queue lists its retained files and their embedded titles and authors. Confirming one imports that exact copy as the requested book. Retry import rechecks the original completed location. Release details distinguish manual and automatic selection. Direct downloads can resume a partial file and try other links for the selected release. The final file must match the release checksum.

The ebook release picker groups choices by delivery method when several are available. Torrent rows show the indexer's seeder and leecher counts, and NZBs show posting age. Wanted puts requests that need a decision first and gives the next search time for scheduled requests. Queue shows the client's transfer progress and keeps import review separate from an active download.

In Connections → Ebook downloads, either LibGen or Anna’s Archive can be enabled by entering its HTTPS mirror. Direct transfers follow public HTTPS file hosts and verify the release checksum. Free Anna’s Archive transfers respect the partner countdown. When verification is required, Releases links to the archive search and accepts a record URL and format. A paused archive transfer in Queue links to its record and accepts the browser-downloaded file for verification and normal import.

The Manage library badge refreshes after catalog edits, on scan completion reported by the admin page, and every two minutes for background changes. Ordinary navigation reuses the current count.

The Books view has an always-visible shelf switch for All books, Fiction, Non-fiction and Unclassified. An explicit classification takes precedence over a genre-derived shelf. Filters beside search opens an inline panel for genre, tag, format, language, publication year, publisher and audience. Active choices remain visible below the binding and can be removed individually. Each filter draws its choices from books matching the shelf, search and other filters. The URL retains these selections. Clear filters resets the search and metadata choices while keeping the shelf and sort order.

Book pages keep Overview, Details and Files below the cover. The synopsis expands in place. The series name links to the series page, and adjacent titles include their series positions when available. Details groups edition, series, classification, reading and library facts, with identifiers under a disclosure. The former metadata tab URL still opens Details. Format names beside Read open Files. Readers see filenames, formats and sizes, and admins can copy a library-relative path. Manage book opens the editor, lookup and writing tools. Identifier removal and restoration are in the editor. Reset metadata has its own disclosure and confirmation. Delete from library removes the catalog record and excludes its current copy paths from future scans. The ebook files stay on disk.

Overview shows the book’s series shelves. For a book without a series, it shows other titles in its publishing line in volume order. More like this shows up to ten other books in the selected library, starting with shared authors and then the most shared tags. When neither yields a match, it uses shared genres. Each recommendation names the matching tags or genres when available. It skips books in the same series or publishing line and displays a message if no related titles qualify.

The Books sidebar marks each section with a cherry-stained wood heading and the selected destination with green cloth and a brass edge. Use `Bookcase` for multi-row collections and `WoodShelf` for horizontal shelves. Both supply the shared `bks-shelf-frame` with a cherry finish on the fluted sides, stepped crown and molded ledges. The backing behind covers is dark. Pass `showTitles` to `Bookcase` for warm parchment slips in brass corner frames. Each jacket and its two-line slip form one link. Continue Reading uses the same frame around green cloth and a percentage ribbon. More like this has an open back and a shallower ledge. Top Shelf uses brass collection labels.

Framed green page banners have a fine bronze edge and a continuous inset gilt rule. In the catalog the frame ends below the tabs, including when search wraps into its own row. The full-width book detail header has a single gilt baseline.

The Series tab pairs an illustrated spread for the largest collection with an alphabetical index of jackets, contributors and local book counts. Filtering goes directly to matching index entries.

The ebook routes under `/books` use the Reading Room's green cloth, cream paper and brass rule. Use `BkTitle` from `src/pages/books/ui.jsx` for section and catalog headings. Its optional back link, note and section icon sit inside the binding. In the Library, the seal sits beside the title. In Books, the three view links sit beside the title and the shelf choices occupy the lower edge. At narrow widths the search and sort controls move below the binding. The homepage and book detail use the same binding colors around their featured artwork. Reserve wooden shelves for browsable books and use paper cards for planned collections.

## Reuse before adding another implementation

| Need | Existing implementation |
| --- | --- |
| Dialogs and confirmations | [Modal](src/components/Modal.jsx), [ConfirmProvider / useConfirm](src/components/Confirm.jsx) |
| Loading, empty and error states | [StateMessage](src/components/StateMessage.jsx) |
| Back navigation and history | [BackLink](src/components/BackLink.jsx), [navTrail](src/components/navTrail.js) |
| Management menus and admin actions | [ManageMenu](src/components/ManageMenu.jsx), [AdminBar](src/components/AdminBar.jsx) |
| Collection/list presentation | [ReadingOrderHero](src/components/ReadingOrderHero.jsx), [CuratedMast](src/components/CuratedMast.jsx) |
| Comic titles and shelves | [ComicInkTitle](src/components/ComicInkTitle.jsx), [ReadingListShelf](src/components/ReadingListShelf.jsx), [ShelfScroller](src/components/ShelfScroller.jsx) |
| Curated-list editing | [ListEditor](src/components/listEditor/ListEditor.jsx) and its adapters |
| Missing issue cards | [MissingCover](src/components/MissingCover.jsx) stacks Get or Request above Find. Series, reading orders, Essentials, Timeline and Top Shelf share the reading-order [Find in Library dialog](src/components/MatchModal.jsx). Selecting a result saves the match. |

Library → Libraries & scanning includes **Fill missing Comic Vine IDs**. Scans check local metadata. The nightly and manual lookup search Comic Vine in batches and cache exact-issue cover URLs for greyed-out missing cards.

Inspect each component's props and existing uses before extending it. Reuse should retain focus behavior, responsive layouts, permissions and confirmation behavior.

## Character and cover palettes

[ReadingTheme](src/components/ReadingTheme.jsx) uses recognized title identities from [readingPalettes.js](src/themes/readingPalettes.js), otherwise [useCoverPalette](src/components/useCoverPalette.js) supplies cover-derived colors. [seriesPalette.mjs](src/themes/seriesPalette.mjs) implements the regional sampling logic. These are display choices, not metadata corrections.

Preserve intentional cover variation and neutral fallbacks. Ambiguous names should not be forced into an unrelated character palette. The account Appearance menu controls app colors and whether reading pages use character/cover colors.

## Verification and history

Use the relevant component/helper tests and a production build for behavioral changes. Check responsive layouts, keyboard focus and reduced-motion behavior when altering presentation. Do not report fixture tests as live-browser or deployed validation.

The former skin-preservation log and completed palette audit are preserved locally under `_backups/docs-archive/markdown-cleanup-2026-10-26/frontend/` and in Git history. They describe historical decisions, not instructions to restore retired features. Keep future design references concise; put dated session reports in the ignored archive.

## Optional shared branding

PublisherLogo replaces display labels in Timeline publisher controls, catalog publisher headings, Series hero badges and event detail metadata. It preserves readable text when no upload is available. CharacterSymbol uses the existing unambiguous palette identity independently of the page-color setting; Series and the shared ReadingOrderHero display it only when an asset exists. Same-color identities remain separate; aliases within one identity share a symbol.

Library → Publishers & weekly releases → publisher → Branding manages publisher images and aliases. Library → Character symbols manages identity uploads. No upload affordances or empty slots appear on reader pages. Images retain their aspect ratio within context-specific bounds; display size can be reduced in settings. PNG/JPEG uploads are validated and converted to bounded PNGs; artwork and aliases persist in the database branding_assets table and database backups. Endpoints require authentication; mutations require admin. Do not modify library metadata when changing branding.

Publisher hero logos use standalone artwork without the Series badge backing. In Series heroes, the publisher sits at the upper right opposite Back navigation, above the reading card. Publication dates, era, status and counts remain in a compact row below the title; the character symbol stays beside the title. The separate year is omitted when already represented in the title or publication dates. Timeline event cards replace their publisher label with larger context-sized logos. Hero symbols sit beside the main ink title; subtitles align with title text, and absent symbols reserve no space. Top Shelf detail resolves publisher identity from linked volume and matched issue/series metadata; conflicting publishers produce no label. Shared branding aliases participate in resolution.

Branding uploads preview before saving, trim fully transparent margins automatically, and offer per-edge cropping for opaque backgrounds. Adjust crop can reprocess existing artwork; cancelled previews do not change shared images. Cropped-out content requires re-uploading the original. Server validates crop bounds after image orientation and retains aspect ratio; no automatic opaque-background removal.
Publisher marks with width/height up to 1.25 receive 30% additional height within the existing width bounds; wide wordmarks and compact filter buttons retain their limits. Shape is detected from loaded artwork, including existing uploads. Character-symbol sizing remains independent. Branding previews label filter, heading and hero contexts.
## Character motif themes

The Appearance gallery offers ten themes from themes/characterThemes.js: Superman, Batman, Green Lantern, Harley Quinn, Joker, Captain America, Iron Man, Hulk, X-Men and Fantastic Four. Old character and era presets are retired from the menu. Existing saved colors remain custom colors; do not migrate or erase them. Reset to default restores undecorated Omnibus.

ThemeMotif renders shared decorative SVG artwork in PageHeader and the gallery previews. Motifs are hidden from accessibility APIs, never intercept input, contain no animation, and do not alter reading-page heroes or metadata. The account stores themeId and decorations independently of color choices, so users can customize colors or turn artwork off. Unknown/retired IDs resolve to no motif. Sign-out clears theme and colors.

The optional action color and bannerText color support bright banners without making small text unreadable. Banner lettering can be purple on Hulk green or deep blue on X-Men yellow while global highlights remain light. Generic buttons choose a contrasting foreground for explicit actions. The optional fields survive server validation, local cache and account reload; missing fields retain legacy behavior. Match selected presets using both identity and colors.

Preserve the existing reading-page palettes in characterColors.js. Their paletteTokens continue to darken banners and select readable foregrounds independently. When character/cover colors are off, the user's action color becomes the reading-action color.
PageHeader motifs measure the free space between the title and right-side information and center their emblem within that gap. ThemeArtwork shares the approved art with preset thumbnails. Resize and content observers update the placement when titles, counts, fonts or width change. Artwork is hidden below 600px, when the free gap is under 180px, or when the information wraps onto a different row; headings and controls retain their layout. Superman’s cape meets the lower edge; Lantern uses an energy burst and trails. Harley has layered diamonds at varied scales and angles. Joker uses custom jagged vector lettering clustered around the mouth with progressively wider spacing toward the edges. Hulk has tapered fractures. Captain America keeps red global highlights and white banner lettering. Saved colors remain unchanged; reselect a preset to apply its revised colors.

## Homepage panels and shared navigation

Home uses a full-width comic-panel composition in homePanels.css. HomePageComic retains the home/v2 and discover selection rules, Continue Reading destinations, event grouping, Hide/Clear behavior, favorites, characters, cover sizes and native wheel scrolling. HomeFeatures presents daily-stable Top Shelf, Essentials and Timeline spotlights with separate item and catalog links. Top Shelf uses the existing global curated catalog; Essentials respects catalog library associations; Timeline follows unambiguous DC/Marvel library names; series and boxes use library-filtered data. The release panel scrolls vertically on desktop/tablet and horizontally below 600px. Empty catalogs retain useful catalog links. No random background or heavy shelf plank is used on Home.

Optional home_tagline (120 characters) and home_description (400 characters) belong to the existing editor Details sections for events, runs and admin-managed Essentials. They save in the existing transactions and version checks; empty values fall back to title and description. There is no separate homepage editor or writing endpoint. Columns are added idempotently at startup; ordinary metadata saves preserve them. Homepage editorial panels use restrained reading-palette tints for runs and Essentials, and the shared Timeline tier color for events, behind halftone dots. Account themes color the page shell, captions, controls and highlights. Artwork columns are bounded on wide screens; Essentials uses the shared cover fan. Continue Reading reads the home API’s top-level page value and metadata page count, with a visible progress track and a separate series/event link. Unknown page totals show the page number without inventing a percentage.

Sidebar and bottom navigation share destination groups. Below 768px the five controls are Home, Browse, Must Reads, My Stuff and More. Group dialogs explain curated destinations; tool access retains existing admin/download permissions. The existing top search remains available. The local implementation preview uses fixture data, not production user progress.

Homepage curated panels allow taller artwork and larger editorial context: actual Top Shelf category labels, Essentials journey progress, and Timeline tier/year/publisher. Essentials fans show up to three distinct covers at their natural aspect ratio. Decorative panels use overflow:clip; the Home shell leaves vertical scrolling to the document while release and cover rails remain independently scrollable.

Home’s Refresh picks control rotates Must Read and Browse selections through eligible loaded catalogs, retaining library filtering and leaving Continue Reading/Recently Released untouched. Initial picks retain the daily/featured preference; manual rotation can discover the rest of the catalog. Continue Reading dismiss controls appear on card hover or keyboard focus; touch devices keep them visible.

Home retains its two-column editorial layout from 600px upward, including portrait tablets; narrower phones stack cards. Top Shelf and Timeline artwork is capped at 290px on wide screens to limit portrait cropping, and full-cover reveal adds only 3% scale. Browse Series clips its cover at rest and permits overflow only during hover/focus on pointer devices.

Home spotlights and manual rotation follow a deterministic shuffled catalog order, avoiding consecutive ID/alphabetical sequences and repeats within a cycle. Essentials glow uses the shared reading-theme highlight token; its foundation retains the primary tint. Home story actions reuse btn/btn-primary and catalog browsing uses btn/btn-secondary.

Homepage feature actions use the compact comic-action treatment from comicSeriesHero.css, with solid ink borders and shadows. Top Shelf and Essentials inherit their shared reading-palette action and foreground tokens; other panels fall back to the account action colors.

## Personal pulls

`PullBox.jsx` reuses reading-order utility buttons, inherited character colors, Confirm and RequestSeriesDialog. Series Manage owns + Reading List and + Box; issue Manage exposes + Reading List to readers while keeping maintenance admin-only. Favorites UI is retired; saved favorites remain available for optional import.

`PullBoxPage` opens the current user's purpose-tagged personal box; viewing an empty state creates nothing. Homepage `ReleasePanel` switches between library-scoped Recently Released and all-library My Pulls, remembers the tab per user, and retains the shared release rail. Pulling does not enable monitoring or downloads.

The Comic Box page lists personal boxes first, with the pull box first. Shared and personal box editors expose optional 140-character Card description; existing description is the fallback. Box scenes measure their available grid cell so phones/tablets retain the artwork without horizontal overflow. Default Pull Box artwork is `/pull-box-art.png`; normal cover uploads can replace it.


## Download workflow and search

Download Manager uses compact, theme-aware operational controls. Wanted groups by series ID, preserving separate volumes with the same title, and distinguishes failed loading from an empty list. Requests separates handled requests from issue availability; Reports supports search and category filters with per-report reply/resolution controls. Existing role checks and action permissions remain in place.

Import separates scanning, match review and results. Only matched, unmonitored folders are eligible; failed or partially failed executions remain visible as errors. Logs retains the latest 500 streamed entries while following is paused; scrolling affects only its own viewport. Filters and copy operate on the retained entries.

Search gives Essentials its own result category. Issue results expose separate reader and series links; metadata-maintenance badges are admin-only. New searches invalidate older responses, including when clearing the query or changing library scope.

On series shelves, event links reuse the angled comic caption above the cover. An ivory face identifies the link and a Timeline tier stripe identifies event scope. An event's home series links to the full order above the Issues grid. Other issue-specific event links open at that book.

Books Downloads uses the Books title bar, cloth jacket placeholders, and brass selected-tab underline. Series and Authors are peer monitoring tabs, followed by Wanted, Queue and admin Logs. Find a book is accessible in the binding on every tab. Follow series and Follow author are contextual actions. Release choices expand beneath their book and actions wrap below the title on narrow screens.

Settings → Connections includes one shared Ebook downloads card. The two client checks use the saved ebook category and folder mapping. Direct-source overrides are under its disclosure.
