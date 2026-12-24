# Archtech

Archtech is a visual software architecture editor with drag-and-drop components, deterministic connection validation, suggested connection fixes, server-side reviews, guest project storage, and read-only share links.

**Status:** Full-stack beta / production-hardening candidate. This repository does **not** yet provide user accounts, recoverable identity, collaborative editing, or production service guarantees. Read [Production readiness and release gates](docs/PRODUCTION_RELEASE.md) before a public launch.

## Stack

- Frontend: original HTML, CSS, vanilla JavaScript, SVG editor. Optional light/dark theme.
- Shared deterministic rules: `shared/engine.js` used by browser and Node.js. Its rule logic is unchanged by this patch.
- Server: dependency-free Node.js HTTP API (Node 22.13+).
- Persistence: `node:sqlite` in a **single-instance** process with a persistent database volume.
- Guest identity: random `sdc_sid` HttpOnly cookie; no sign-in or recovery yet.
- Testing: Node.js `node:test` integration/unit tests, GitHub Actions CI.

## Local use (no dependency installation)

With Node.js >=22.13 already installed:

```bash
npm start
# http://localhost:3000
npm test
npm run check
npm run preflight
```

The default database is `./data/app.sqlite`, which is ignored by Git. Your browser's original `system-design-checker-v1` draft key remains supported.

## Editor

- Add components, drag or select them to connect, inspect refusals, and apply supported suggestions.
- Use **Starter templates** to start from typical designs, or keep a custom canvas.
- **Review design** checks the full graph on the server and opens a detailed report. Download results as JSON.
- **Save project** persists the current diagram to the browser's guest workspace. **My saved projects** reopens projects in this browser. A selected project remains selected after refreshing the page.
- **Project history** reads earlier saved revisions and loads a snapshot. Saving it makes a *new* revision. Concurrent stale updates receive HTTP 409 instead of silently overwriting a newer version.
- **Share read-only** creates an unguessable link. **Unshare** revokes it. Shared diagrams can be forwarded by recipients: do not include secrets.
- **Export JSON** creates an editable interchange file. **Import JSON** opens a new, unsaved project. **Export SVG/PNG** generates static images (these are diagram exports, not pixel-perfect browser screenshots).
- **New** starts a separate unsaved project; **Delete saved** intentionally removes the active project and its history.

## API

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/health` | Health check |
| GET | `/api/session` | Create/reuse guest workspace |
| GET / POST | `/api/projects` | List/create guest projects |
| GET / PUT / DELETE | `/api/projects/:id` | Read/update/delete project |
| GET | `/api/projects/:id/revisions` | List previous revisions |
| GET | `/api/projects/:id/revisions/:number` | Read a prior snapshot |
| POST / DELETE | `/api/projects/:id/share` | Share/revoke |
| GET | `/api/shared/:token` | Public read-only design |
| POST | `/api/validate` | Validate a graph |

For updates, `PUT /api/projects/:id` accepts optional `expectedRevision` alongside `{title,diagram}`. Stale clients receive a 409 `REVISION_CONFLICT`. The field is optional to preserve compatibility with earlier clients; current frontend always sends it when known.

## Storage and upgrades

Existing `app.sqlite` guest sessions, projects, share tokens and draft keys are kept. SQLite schema version 1 adds a `revision` column and a `project_revisions` table without dropping or rewriting existing projects. The app migrates at startup; **backup before running a new version on a real database**. Guest workspaces can become inaccessible if users lose their cookie; no recovery is implemented yet.

Manual consistent backup (place the output in separate storage for actual disaster recovery):

```bash
npm run backup -- /path/to/archtech-backup.sqlite
```

Full deployment preparation, operational gates, data safety and rollback details: [docs/PRODUCTION_RELEASE.md](docs/PRODUCTION_RELEASE.md).

## Deployment status

The existing Dockerfile and Railway configuration remain available for a future **single-process** persistent-volume beta deployment. This patch does not deploy, create cloud resources, create credentials, install dependencies, or change GitHub. Public deployment needs a separate authorized rollout and the release gates above. Do not advertise this version as a security-certified production SaaS.

## Updated workspace UI

The workspace now uses a compact three-panel design: a searchable component library,
central architecture canvas, and live inspector. Components and connections still use
the original shared rule engine. In the inspector, selecting a node reveals its name,
which can be edited without changing its type or connections. Double-clicking a node
focuses that name field. The Actions menu holds portable exports and project-management
tasks, while Save, Share, and Review remain visible. Canvas grid visibility is a local
preference; nothing about the persisted diagram schema has changed.

Shortcuts: `/` focuses component search, `Escape` clears search or selection,
`Ctrl/⌘ + Z` undoes a canvas change, and `Ctrl/⌘ + S` saves to the guest workspace
when online. On narrow screens, open the component library using the menu icon and
swipe horizontally within the canvas to see all architecture layers.

This is a UI refresh, not an identity/authentication upgrade. The production checklist
at `docs/PRODUCTION_RELEASE.md` still applies.
