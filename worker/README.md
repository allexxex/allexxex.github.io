# Personal site admin backend

Dependency-free Cloudflare Worker, using Web Crypto and the Fetch API. It serves the static admin UI through the `ASSETS` binding and implements owner-only GitHub login, configuration writes, public repository discovery, and Pages workflow status.

## Deployment integration

Copy `wrangler.example.toml` to the real deployment configuration, fill the GitHub App identifiers and exact Worker origin, and configure these Worker secrets without committing their values:

- `GITHUB_CLIENT_SECRET`
- `GITHUB_PRIVATE_KEY` — GitHub's downloaded PKCS#1 PEM or a PKCS#8 PEM is supported.
- `SESSION_SECRET` — a cryptographically random secret of at least 32 bytes.

Other required variables are `GITHUB_OWNER`, `GITHUB_REPO`, `GITHUB_APP_ID`, `GITHUB_CLIENT_ID`, `GITHUB_INSTALLATION_ID`, `ALLOWED_USER_ID`, `APP_ORIGIN`, and `PUBLIC_SITE_URL`. `APP_ORIGIN` must be an HTTPS origin with no trailing slash or path. The allowed GitHub numeric user ID for allexxex is `90551365`.

Install the GitHub App only on `allexxex/allexxex.github.io`. Its repository permissions must be **Contents: read and write** and **Actions: read-only**. Metadata read access is implicit. The OAuth callback is `${APP_ORIGIN}/auth/callback`. The Worker deliberately requests installation tokens restricted to that one repository and those permissions. It does not require access to private project repositories.

Assets must exist in `../admin/`, with `index.html`, `styles.css`, and `app.js`. API and auth routes must run the Worker before asset fallback; the example config includes this rule. Keep the admin UI and backend on this same origin.

The site repository must contain a valid v1 config at `content/site.json` before edits can be saved. No API permits arbitrary file paths, branches, workflow edits, or force pushes.

## Endpoints

| Endpoint | Behavior |
|---|---|
| `GET /auth/login` | Redirects to GitHub with a signed 10-minute state cookie. |
| `GET /auth/callback` | Exchanges the code, checks the numeric account ID, and sets an 8-hour signed session. |
| `POST /auth/logout` | Clears the session cookie; requires same-origin and CSRF checks. |
| `GET /api/state` | Returns `{config, sha, repositories, user, csrfToken, musicStorage, musicStorageProvider, publicSiteUrl}`. |
| `PUT /api/music/files` | Accepts raw audio up to 30 MiB or a cover up to 4 MiB. Returns `{key,url}` for a new or reused GitHub file. |
| `GET /media/<key>` or `HEAD /media/<key>` | Public redirect to the repository's raw media file for editor previews. |
| `GET /api/status` | Returns Pages workflow status and public artifact verification fields. |
| `POST /api/config` | Saves `{config, sha}` with optimistic locking and removes previously referenced media no longer in use. |
| `POST /api/sync` | Accepts `{}`; sends a `repository_dispatch` event named `site-sync`, returning HTTP 202. |

Every `/api/` endpoint requires a valid signed session. POST and PUT also require an exact `Origin` match and `X-CSRF-Token` matching the session. JSON requests are bounded to 256 KiB. Session and OAuth cookies use `Secure; HttpOnly; SameSite=Lax; Path=/` with the `__Host-` prefix. OAuth and installation tokens are never returned to the browser.

Errors use `{error:{code,message}}`. An expired or absent session returns 401. Stale configuration or a conflicting GitHub write returns 409 `CONFIG_CONFLICT`; the client must keep its unsaved draft and resolve it rather than silently overwriting. A blocked branch rule is not bypassed.

Project overrides may contain only the fields being edited. Missing display strings normalize to empty strings, missing `featured` to `false`, and missing `order` to `1000`. Missing `hidden` stays absent: it means follow `sync.autoPublish`, whereas explicit `hidden:false` opts that project into publication. This prevents a title-only draft edit from silently publishing a new project while automatic publication is disabled.

`repositories` uses a public-only field whitelist: `id` (string), `name`, `full_name`, `html_url`, `description`, `language`, `stargazers_count`, `forks_count`, `updated_at`, `pushed_at`, `archived`, `fork`, `homepage`, `topics`, and `visibility`. Pagination failure fails the whole response. The admin receives all public owned repositories so it can edit filters; public-site visibility rules remain the build pipeline's responsibility.

`user` contains `{id, login, name, avatarUrl}`. All text stays JSON data. The admin must render content with `textContent` or equivalent escaping, never interpolate it into HTML. Config links and image URLs are limited to HTTPS. The backend never fetches user-supplied asset URLs.

## Workflow and publishing contract

Uploads are individual commits to the public repository under `media/<sha256>.<ext>` on `main`. The Worker validates the file type and computes the key. Keep media uploads outside the workflow push filters so only the final configuration save with the playlist and lyrics triggers publication. The build verifies and copies only files referenced by the enabled playlist. When a previously saved track loses its last reference to a local file, the Worker commits its removal and the configuration together with a fast-forward update to main. Disabling playback preserves all tracks. History and files uploaded before an interrupted save are retained.

The Pages workflow must be `.github/workflows/pages.yml`, on the default branch, and accept `repository_dispatch` with type `site-sync`. A config save uses a GitHub App installation token, so its push can trigger the existing Pages workflow. Save does not send another dispatch.

Cloudflare Cron runs every 30 minutes. The Worker reads `config.sync.minutes`; 60-minute mode runs on UTC hour boundaries and 360-minute mode on UTC 00:00, 06:00, 12:00, and 18:00. The dispatch asks Actions to sync, build, and deploy in one run. HTTP 202 means accepted for processing, never “published”. Manual requests have a best-effort 30-second in-memory debounce.

The public site build should include `deployment.json`:

```json
{"commitSha":"full checkout SHA","builtAt":"ISO timestamp","syncedAt":"ISO timestamp"}
```

`GET /api/status` only queries the `pages.yml` workflow, returning:

```text
run: null | {id,status,conclusion,url,event,headSha,createdAt,updatedAt}
publicSiteUrl: string
deployedCommitSha: null | string
builtAt: null | ISO timestamp
syncedAt: null | ISO timestamp
lastPublishedAt: null | ISO timestamp
```

`deployedCommitSha`, `builtAt`, and `syncedAt` are read from the publicly reachable `deployment.json`, not inferred from an accepted dispatch. `builtAt` is a build timestamp, not an exact deployment timestamp. `lastPublishedAt` is only populated from a successful Pages run whose revision and execution interval match the live manifest. It is that workflow's completion time, not a promise about every CDN cache. The client can compare the returned live SHA with the save result's `commitSha`.

## Tests

Run `node --test` from this directory with Node.js 22 or newer. Tests mock all upstream HTTP requests and never create GitHub commits, credentials, or deployments. They cover schema validation, OAuth state and account allowlisting, signed cookie tampering and expiry, CSRF and origin checks, public repository pagination, scoped installation tokens, SHA races, request size limits, scheduling, and truthful publication status.
