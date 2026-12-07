# Configuration

Most of Omnibus is set up in the app: services and keys in **Settings › Connections**, AI providers in **Settings › AI & Comic Book Guy**, people and sign-on in **Settings › People** and **Settings › Connections**. This page covers the few things Docker decides before the app starts: which folders Omnibus can see, the two server secrets, and the network around it.

## Folders

Docker decides which folders a container can see, so folders are set where the container is started.

**With the published image** (the [quick start](../README.md#quick-start)), edit the folder lines in `docker-compose.yml`. The part before the colon is the folder on your machine; the part after it is where Omnibus sees it. Change only the part before the colon.

```yaml
      - "/mnt/media/comics:/comics"
      - "/mnt/media/books:/books"
      - "/mnt/media/audiobooks:/audiobooks"
      - "/mnt/media/downloads:/downloads"
```

On Windows, write drive paths with forward slashes, for example `"D:/Comics:/comics"`. Left as they come, the lines use empty folders beside `docker-compose.yml` (`./comics`, `./books` and so on). After a change, run `docker compose up -d` again.

| Inside Omnibus | What goes there | Written to? |
|---|---|---|
| `/comics` | Your comics | Yes: Omnibus renames and files issues, and can write metadata into archives |
| `/books` | Your ebooks | Yes: Omnibus renames and files books |
| `/audiobooks` | Your audiobooks | Only when you delete an audiobook from its page |
| `/downloads` | Where your download clients leave finished comics | Yes |
| `/backups` | Nightly database backups (default `./_backups/db`) | Yes |
| `/backup-copy` | Optional second copy of the backups, on another drive or a NAS | Yes |
| `/logs` | Daily log files (default `./logs`) | Yes |

Where each download client leaves comics, manga and ebooks is chosen in **Settings › Folders › Download folders**, as the client sees it and as Omnibus sees it.

**Existing installs with a `.env` file** keep working: `COMICS_HOST_PATH`, `BOOKS_HOST_PATH`, `AUDIOBOOKS_HOST_PATH`, `DOWNLOADS_HOST_PATH` and the other variables below still fill in those lines.

**Building from source on Windows with `deploy.ps1`**: choose the folders in **Settings › Folders** instead. The drive in `HOST_ROOT` (default `D:/`) is mounted read-only at `/host` so the page can browse it; the next `.\deploy.ps1` mounts each chosen folder where Omnibus expects it. With the published image, `HOST_ROOT` defaults to an empty `./host` folder, so edit `docker-compose.yml` as above instead.

## Secrets

Omnibus has two server secrets: `JWT_SECRET` signs sign-ins, and `OMNIBUS_SECRET` encrypts the API keys and passwords saved in Settings. On first start Omnibus makes both and keeps them in `/appdata/secrets.json` in the `omnibus-data` volume.

The secrets are not in the database backups, on purpose: the key that protects a backup's saved passwords should not travel with it. Keep a private copy:

```bash
docker cp omnibus:/appdata/secrets.json ./omnibus-secrets.json
```

Store that file in a password manager or another safe place. A backup restored on a new install needs the same `OMNIBUS_SECRET` to read its saved keys: before that install's first start, put the two values from the file in a `.env` file beside `docker-compose.yml` (`JWT_SECRET=…` and `OMNIBUS_SECRET=…`, one per line). A value set in the environment or a `.env` file wins and is copied into `secrets.json`, so an existing install keeps its secrets and nobody is signed out.

## Services and keys

Enter service addresses and keys in **Settings › Connections** and AI keys in **Settings › AI & Comic Book Guy**. Saved keys are encrypted with `OMNIBUS_SECRET`. Older installs that set `CV_API_KEY`, `METRON_API_TOKEN`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, the Prowlarr and SABnzbd variables or `FLARESOLVERR_URL` in `.env` have them copied into Settings once at startup; after that, Settings is the place to change them.

## Single sign-on

Set it up in **Settings › Connections › Single sign-on**: the provider's address, client ID and client secret, and the address people use to reach Omnibus. Register the callback address the page shows (`https://your-omnibus-url/api/auth/callback`) with your provider, then use **Test**. No restart is needed.

Omnibus uses fixed paths under the provider's address (`/authorize/`, `/token/`, `/userinfo/`) rather than discovery; an Authentik address looks like `https://auth.yourdomain.com/application/o`. Local sign-in stays available, and new SSO accounts get the user role. **Settings › People › Single sign-on** shows the status and can show only the SSO button on the sign-in page.

## Behind a reverse proxy

Serve Omnibus over HTTPS if it can be reached from outside your home. With Caddy:

```caddy
omnibus.yourdomain.com {
    encode gzip
    reverse_proxy localhost:9810
}
```

## Environment variables

None is needed for a new install. They remain for existing installs and special set-ups.

| Variable | Description |
|---|---|
| `COMICS_HOST_PATH`, `BOOKS_HOST_PATH`, `AUDIOBOOKS_HOST_PATH`, `DOWNLOADS_HOST_PATH` | Host folders for `/comics`, `/books`, `/audiobooks` and `/downloads`, when not written in `docker-compose.yml`. |
| `BOOKS_SAB_HOST_DIR`, `BOOKS_QBT_HOST_DIR` | Older ebook download mounts (read-only); new installs choose these folders in Settings › Folders. |
| `DB_BACKUP_HOST_PATH`, `DB_BACKUP_KEEP` | Where nightly database backups go and how many to keep (default `./_backups/db`, 14). |
| `BACKUP_COPY_HOST_PATH` | A second backup folder on another drive or a NAS. |
| `LOG_HOST_PATH`, `LOG_KEEP_DAYS` | Daily log files (default `./logs`, 14 days). |
| `HOST_ROOT` | The drive Settings › Folders can browse (read-only), for installs that use `deploy.ps1`. |
| `JWT_SECRET`, `OMNIBUS_SECRET` | Override the secrets kept in `/appdata/secrets.json` (see [Secrets](#secrets)). |
| `OIDC_BASE_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OMNIBUS_URL` | Older single sign-on settings; copied into Settings once. |
| `PORT` | Default `9810`. |
| `DB_PATH`, `COMICS_PATH`, `LOG_LEVEL` | Advanced container defaults: `/appdata/omnibus.db`, `/comics` and `info`. |
