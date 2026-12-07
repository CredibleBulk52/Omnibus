# Omnibus

**A self-hosted library for comics, ebooks and audiobooks, for you and your household.** Omnibus scans your folders, matches what it finds to Comic Vine, Open Library and Hardcover, and gives everyone a fast reader, an audiobook player, reading orders worth following and a book club. It runs as one Docker container.

![Home page](docs/screenshots/home.png)

---

## What it does

Omnibus has two sides, **Comics** and **Books**, with one sign-in, one set of accounts and one book club across both.

**Comics**
- A built-in reader for CBZ, CBR, CB7 and CBT, with swipe and keyboard navigation, right-to-left manga, and progress that follows you between devices.
- **Essentials:** hand-picked character journeys (where to start with Batman, Wonder Woman and so on), grouped into shelves by collection.
- **Top Shelf:** acclaimed, award-winning and screen-adapted runs, with Eisner and Harvey award data.
- **Timeline:** crossover events in reading order, each issue marked Essential, Recommended, Tie-in or Aftermath.
- **Reading lists and comic boxes:** build your own, share them, and follow other readers' lists. Every list knows what you own, what you've read and what's missing.
- Library scanning with Comic Vine matching, ComicInfo tagging, series descriptions and genres; monitored series, weekly releases and a personal **Pull Box** for new issues.
- Optional [Specials shelves](docs/SPECIALS_SHELVES.md) that move event tie-ins and one-shots onto the series they belong to.

**Books and audiobooks**
- Fiction and Non-fiction libraries arranged like a bookshop: genre shelves, subjects, series in reading order, and authors.
- A reader for EPUB, PDF, MOBI and AZW3 with highlights, notes and bookmarks.
- An audiobook player for M4B and MP3 books with chapters, speed, a sleep timer and a notepad. It keeps playing in a small player while you browse. A book you have as both ebook and audiobook shows how far you are in each.
- Metadata from Open Library, Hardcover and Google Books; books are renamed and filed into tidy folders.
- **My Shelves** (your own lists, or shelves that fill themselves by rule), a **Nightstand** of what you're reading, **Top Shelf** prize winners and adaptations, and **Discover** for books you don't have yet.

**On both sides**
- **Book club:** nominate books (comics too), choose by wheel or vote, set meetings and say who's coming, and rate each read afterwards.
- **Offline:** save single issues, whole series, reading lists and events, books, and audiobooks to a phone or tablet. Progress made offline is sent back when you reconnect.
- **Downloads (optional):** follow series and authors, and fetch what's missing through Prowlarr, SABnzbd and qBittorrent, with post-processing into your folders.
- Separate accounts with their own progress and lists; admin and reader roles; each person can be given Comics, Books or both; optional single sign-on (OIDC).
- Achievements with a household leaderboard, app themes, and nightly database backups with in-app restore.

**AI helpers** (optional, need an AI key)
- **Comic Book Guy** on the Comics side and **the bookseller** on the Books side answer questions, recommend what you own, build lists, and write spoiler-aware recaps up to where you are.
- AI also drafts Timeline events and Top Shelf runs, and sorts new books into genres and subjects, for an admin to review. Admins see the cost of every request.

## Screenshots

Shown with public-domain comics from the 1940s and 1950s, and public-domain novels in plain demonstration covers.

**Comics**

| | |
|---|---|
| ![Series page](docs/screenshots/series.png) | ![Reader](docs/screenshots/reader.png) |
| ![Essentials](docs/screenshots/essentials.png) | ![Timeline event](docs/screenshots/timeline.png) |
| ![Achievements](docs/screenshots/achievements.png) | ![All series](docs/screenshots/series-list.png) |

**Books**

| | |
|---|---|
| ![Fiction Library](docs/screenshots/books-library.png) | ![A book's page](docs/screenshots/book.png) |
| ![Audiobook player](docs/screenshots/audiobook.png) | ![Ebook reader](docs/screenshots/ebook-reader.png) |
| ![Book club](docs/screenshots/book-club.png) | |

---

## Before you install

- **It's a hobby project, and it was vibe coded.** One person built Omnibus for their own household, mostly by working with AI coding assistants. It has over 1,000 automated tests, but it has mainly run on one install (Windows with Docker Desktop, about 2,300 comic series and a few hundred books). Expect rough edges, and please report what you find.
- **The AI is optional, and you pay for what you use.** Reading, listening, the libraries, lists, Essentials, Top Shelf, the Timeline, the book club and downloads all work without it. The AI helpers call Anthropic, OpenAI or Google Gemini with your own API key, billed by them. Most questions cost a fraction of a cent.
- **Back up your files first.** Omnibus renames and files comics and ebooks, can write metadata into your archives, and files downloads into your folders. Try it on a copy before pointing it at the real thing.
- **Comic Vine is slow on purpose.** Matching uses the free Comic Vine API, which limits how often you can ask. The first pass over a large library can take hours.
- **It comes with no comics or books.** The download features only connect to services you set up yourself. What you download is your responsibility; follow the law where you live.
- **Keep it private, or put it behind HTTPS.** It has had a [focused security review](docs/SECURITY_REVIEW.md) but no independent audit. Change the admin password, and use a reverse proxy with HTTPS if it's reachable from outside your home.
- **Support is best effort.** Issues and suggestions are welcome. It's MIT-licensed and comes with no warranty.

## Quick start

You need Docker with Docker Compose 2.24 or later. No `.env` file is needed: the secrets make themselves, and keys and services are set in the app.

**1. Get the Compose file**

```bash
mkdir omnibus && cd omnibus
curl -o docker-compose.yml https://raw.githubusercontent.com/CredibleBulk52/Omnibus/main/docker-compose.prod.yml
```

**2. Point it at your folders.** Open `docker-compose.yml` and change the part before the colon on the folder lines you use. Leave out what you don't have; empty folders beside the file are used instead.

```yaml
      - "/mnt/media/comics:/comics"          # Windows: "D:/Comics:/comics"
      - "/mnt/media/books:/books"            # ebooks
      - "/mnt/media/audiobooks:/audiobooks"
      - "/mnt/media/downloads:/downloads"    # where download clients leave finished comics
```

**3. Start it**

```bash
docker network create omnibus-net   # once
docker compose up -d
```

**4. Set it up in the app.** Open `http://localhost:9810` and sign in as `admin` / `admin`.
1. Change the password in **Settings › People**. Home reminds you until you do.
2. **Comics:** go to **Library › Libraries & scanning › + Add Library**, choose a folder under `/comics`, and choose **Add & Scan**.
3. **Books:** switch to Books and choose **Manage library › ⟳ Scan now**. Audiobooks are read after each books scan.
4. **Settings › Connections:** add the services you use, such as Comic Vine (recommended, free), Hardcover, Prowlarr, SABnzbd, qBittorrent and single sign-on. Most cards have a **Test** button.
5. **Settings › AI & Comic Book Guy:** add AI provider keys and choose models, if you want the AI helpers.
6. Keep a private copy of the secrets Omnibus made on first start: `docker cp omnibus:/appdata/secrets.json ./omnibus-secrets.json`. A restored backup needs them to read its saved keys ([why](docs/CONFIGURATION.md#secrets)).

Essentials, Top Shelf and the Timeline start empty. On an empty page, **★ Load the starter pack** adds the reading orders that come with Omnibus, matched to your comics; what you don't own shows as missing. Admins can add more with **+ New** on each page, by hand or drafted by AI, or import one exported from another install.

**Updating:** `docker compose pull && docker compose up -d`. Existing installs can keep their `.env`; its folders and secrets are still used. See [Configuration](docs/CONFIGURATION.md).

**Building from source:**

```bash
git clone https://github.com/CredibleBulk52/Omnibus.git
cd Omnibus
docker network create omnibus-net
docker compose up -d --build
```

Edit the folder lines in `docker-compose.yml` first, as in step 2. Its `HOST_ROOT` (the drive **Settings › Folders** can browse) defaults to `D:/`; on Linux and macOS set it to a folder that exists, for example `HOST_ROOT=/mnt/media docker compose up -d --build`.

On Windows, `.\deploy.ps1` builds and deploys with a health check and automatic rollback, and lets you choose folders in **Settings › Folders**. See [Backups and recovery](docs/BACKUP.md) and [Configuration](docs/CONFIGURATION.md).

---

## Keys and services

| Service | Needed? | What it adds |
|---|---|---|
| [Comic Vine](https://comicvine.gamespot.com/api/) API key | Recommended (free) | Comic matching, issue lists, covers for missing issues, series details |
| Hardcover token | Recommended for Books | Book details, series order, and following series and authors for new releases |
| Google Books key | Optional | More book lookups (Open Library needs no key) |
| Anthropic, OpenAI or Google Gemini key | Optional | The AI helpers, recaps, drafted events and runs, descriptions, genre sorting. See [AI models](docs/AI_MODELS.md). |
| Metron token | Optional | A second opinion on whether a comic series has ended, used by Specials shelves |
| Prowlarr, SABnzbd, qBittorrent | Optional | Searching for and downloading issues and books |
| OIDC provider (Authentik, Keycloak and others) | Optional | Single sign-on alongside local accounts. See [Configuration](docs/CONFIGURATION.md#single-sign-on). |

All of these are entered in **Settings**, where saved keys are encrypted.

## FAQ

**Do I need an AI key?** No. Everything except the AI helpers, recaps and the drafting tools works without one. A typical question costs a fraction of a cent.

**Can I use only Comics, or only Books?** Yes. Each side works on its own, and each person can be given one side or both.

**Where is my data?** Your comics, books and audiobooks stay in your folders. Everything else (accounts, progress, lists, settings) is one SQLite database in the `omnibus-data` Docker volume, backed up every night. See [Backups and recovery](docs/BACKUP.md).

**Can I read and listen on my phone?** Yes. Open the site and add it to your home screen. Save issues, books and audiobooks to the device to read or listen offline.

**What file formats work?** Comics: CBZ, CBR, CB7 and CBT (a `.cbr` that is really a ZIP is read anyway). Books: EPUB, PDF, MOBI and AZW3 in the reader; other formats are listed and can be downloaded. Audiobooks: M4B, MP3, M4A, AAC, Ogg, Opus and FLAC.

**What are Specials shelves?** A way to stop one-shots and event tie-ins crowding the comics series list: a shelved series appears on its home series' Specials tab instead. They are off on a new install. See [Specials shelves](docs/SPECIALS_SHELVES.md).

**Omnibus finds no comics (Windows).** Docker Desktop can't see folders on a mapped network drive: the container gets an empty `/comics`. Check with `docker exec omnibus ls /comics`, and use a folder on a local disk.

**Is it safe to put on the internet?** Change the admin password first, serve it over HTTPS through a [reverse proxy](docs/CONFIGURATION.md#behind-a-reverse-proxy), and keep your copy of `secrets.json` private.

---

## Documentation

- [Documentation index](docs/README.md)
- [Configuration](docs/CONFIGURATION.md): folders, secrets, single sign-on, reverse proxy and environment variables
- [Backups and recovery](docs/BACKUP.md): backups, restore, deploys, logs and health checks
- [Specials shelves](docs/SPECIALS_SHELVES.md): how tie-ins and one-shots are shelved, reviewed and undone
- [AI models](docs/AI_MODELS.md): which tasks use AI, supported providers and recommended models
- [Development and checks](docs/DEVELOPMENT.md): running the tests and building
- [Metadata service](backend/metadata/README.md): how matching and tagging protect your files
- [Contributing](CONTRIBUTING.md): reporting bugs, suggesting ideas and sending changes
- [Security policy](SECURITY.md): how to report a vulnerability privately

## License

Omnibus is released under the [MIT License](LICENSE). Dependencies keep their own licenses ([THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)). Omnibus is a fan project and is not affiliated with Comic Vine, Open Library, Hardcover, any publisher or any AI provider. Character and publisher names belong to their owners; the license grants no rights to third-party comics, books, artwork or trademarks.
