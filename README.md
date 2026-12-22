# System Design Checker — full-stack beta

A visual software-architecture editor with real-time connection checks, server-side validation, SQLite persistence and shareable read-only designs. This version preserves the original drag-and-drop editor and adds a small full-stack workspace. **Public guest beta** — not an account-based SaaS yet.

## Stack

- **Frontend:** original HTML, CSS, vanilla JavaScript, SVG canvas.
- **Shared rule engine:** `shared/engine.js` is loaded by the browser and by Node.js. The registered types and rules have one source of truth.
- **Backend:** dependency-free Node.js HTTP API (Node 22.13+).
- **Database:** SQLite (`node:sqlite`); single-instance deployment with a persistent disk/volume.
- **Authentication:** randomly generated 256-bit bearer cookie, stored only as a SHA-256 hash on the server. `HttpOnly`, `SameSite=Lax`, `Secure` under HTTPS. There are **no login accounts** yet.
- **Sharing:** unguessable, revocable read-only URL `/s/<token>`.
- **Tests:** built-in `node:test`; GitHub Actions CI.

## Run locally

Requirements: Node.js 22.13 or newer. No `npm install` required.

```bash
npm start
```

Open `http://localhost:3000` (or set `PORT` first). The database is created at `./data/app.sqlite`. This folder is git-ignored.

```bash
npm test
npm run check
```

### Using the editor

1. Add components and draw connections as before. Local edits are saved as a browser draft.
2. Click **Review design** to request a complete server-side architecture check.
3. Change the project title and click **Save project** to store it in the server database.
4. Choose **My saved projects** to reopen your designs from this browser.
5. Click **Share read-only** to create a link to a snapshot of the saved project. Saving subsequent changes updates what that link shows. **Unshare** immediately revokes the link.
6. To create another project click **New**; to remove one from the server click **Delete saved**.

## API

All JSON endpoints live under `/api`. Saved projects are scoped to the session cookie and cannot be enumerated by another guest.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | `/api/health` | Health check |
| GET | `/api/session` | Create / use the guest cookie |
| GET | `/api/projects` | List current guest projects |
| POST | `/api/projects` | Save a new project `{title,diagram}` |
| GET | `/api/projects/:id` | Load a private project |
| PUT | `/api/projects/:id` | Update a project `{title,diagram}` |
| DELETE | `/api/projects/:id` | Delete a private project |
| POST | `/api/projects/:id/share` | Create or return read-only share path |
| DELETE | `/api/projects/:id/share` | Revoke read-only sharing |
| GET | `/api/shared/:token` | Read a shared project without login |
| POST | `/api/validate` | Return `{valid,errors,warnings,summary}` for a diagram |

The server bounds request size, component count and node fields, uses parameterized SQL, checks browser request origins, rejects unsupported methods, avoids open CORS, sends common security headers, and implements a basic in-memory rate limit.

## Railway deployment — recommended for this SQLite beta

**Prerequisite:** publish this project's files into a new GitHub repository you own, then connect it to Railway. This version is intentionally a *single container* with a *persistent volume*; **do not scale to multiple instances** with this SQLite architecture.

1. Create a new Railway project and add a service from that GitHub repository.
2. Railway auto-detects the root `Dockerfile`. `railway.toml` specifies `/api/health` as the deployment health check.
3. **Create and attach a persistent Railway volume to the app service at `/data`.** The Docker entrypoint allows the unprivileged Node user to write to this directory. Without this step the database is lost when the container is replaced.
4. In service variables set `DATA_DIR=/data` and `NODE_ENV=production` (these defaults are also in the Dockerfile). Railway injects `PORT` automatically.
5. Generate a public HTTPS domain in the service Networking settings. Visit `/api/health`, load the editor, save a design, refresh, then test it in another guest browser. Check share/revoke behavior.
6. Configure backups/restore testing for the attached volume, set resource-use alerts, and add error monitoring before marketing the site broadly.

See Railway's [Dockerfile](https://docs.railway.com/builds/dockerfiles), [Volumes](https://docs.railway.com/volumes) and [Healthchecks](https://docs.railway.com/deployments/healthchecks) documentation. A Railway service can consume paid resources depending on the plan and usage; review plan settings before deploying.

## Production limitations / next milestones

- **Guest-only identity:** If the user deletes the cookie, changes browser, or waits until the cookie expires, they lose access to those saved projects (but the server may still retain the data). No recovery flow, email login or account sync is implemented.
- **Data handling:** Tell users not to save company secrets or confidential architecture. Shared URLs may be forwarded. Add a privacy policy, terms, retention policy and support email before a wide release.
- **Database:** This beta uses one SQLite file on one instance. Plan migration to managed PostgreSQL when account management, concurrency or multi-region scaling is needed.
- **Security and availability:** Code has basic browser/API protections but has not received an independent security review, load testing, automated DB backups or abuse monitoring. The checker itself verifies registered architecture patterns, not complete production correctness.
- **Schema evolution:** Current initialization creates a schema if absent; add versioned migrations before modifying existing tables.
- **Future:** authentication, account recovery, project history, explicit export/import, collaborative editing, contextual architecture reports, and public template gallery.

## Project files

```text
public/
  index.html          UI and project toolbar
  styles.css          Original design plus workspace styles
  app.js              Canvas, interactions, project saving/sharing
shared/engine.js      Shared component types, rules, validation
server/index.js       Node HTTP API, session handling, SQLite
server/entrypoint.sh  Secure volume ownership + user privilege drop
Dockerfile            Production container
railway.toml          Railway build and healthcheck configuration
tests/app.test.js     Unit and integration tests
.github/workflows/    CI
```