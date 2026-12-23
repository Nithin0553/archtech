# Archtech: production readiness and rollout gates

This branch is a **production-hardening candidate, not production-certified software**. It has not been deployed, penetration tested, load tested, or visually tested across supported browsers. There is no login/account recovery or paid service.

## Changes implemented in this patch

- Original drag-and-drop editor and `shared/engine.js` remain in place. Its localStorage draft key `system-design-checker-v1`, the database path/table names, and `sdc_sid` cookie are unchanged.
- Application branding updated to Archtech; light theme panel contrast fixed; optional theme selector and clearer workspace controls.
- Four starter architecture templates; detailed review panel; downloadable review JSON.
- Import/export of editable JSON, and download of standalone SVG / PNG diagrams.
- Persistent active project selection (in browser), while new/imported projects start separately from saved ones.
- SQLite schema **v1 additive migration**, preserving existing guest sessions, project IDs, share URLs, and diagrams. Adds project revision numbers and a revision-history table; project updates snapshot old content and reject stale revision numbers with HTTP 409.
- Consistent security headers, stricter JSON body size/type handling, request timeouts, origin checks, per-client request limits, and HTTPS-only cookies in production.
- Manual, consistent SQLite snapshot command (`node scripts/backup.js`), with protection against overwriting backups.
- New integration/regression tests and a local environment preflight command.

## Before applying these changes to any deployment containing user data

1. Stop planned changes, identify the current deployed commit and note `DATA_DIR` and the actual database path. **Do not delete or reset `/data`, `app.sqlite`, WAL, or SHM files.**
2. Make an independent volume snapshot and an off-volume SQLite backup of `app.sqlite` using a supported consistent backup mechanism. Test the backup by opening it and reading a saved project. Retain a copy in separate storage; backups on the same volume are not disaster recovery.
3. Review source changes, run `npm test`, `npm run check`, and `npm run preflight` with the intended environment. Test the migration on a **copy** of real data first. Any startup with this version will add schema columns/tables to that database.
4. Plan a maintenance window, deploy **one** process only with a persistent volume, then verify an existing guest cookie can still open an existing project and its original read-only share URL. Validate multiple tabs and import/export.
5. If rolling back, stop processes before restoring a snapshot. For a complete backup restore, remove or archive the destination database **including stale `-wal` and `-shm` siblings only after shutdown**, then restore the verified snapshot to the correct path. Never casually copy a live SQLite file.

## Still required before a public production SaaS launch

### Critical blockers

- **Real identity and recovery:** implement a secure authentication provider or reviewed password/passkey solution, verified email, account recovery, session revocation, consent, and an audited path for guests to claim **existing** projects without overwriting the guest rows. No credentials are created by this patch.
- **Backup automation and recovery:** scheduled off-site encrypted backups, retention policy, restore drills, disaster recovery ownership, and volume alerting. `npm run backup` is manual only.
- **Security and abuse:** independent security review; external rate limiting/WAF; bot protections; anti-CSRF and cookie policy review; audit logging (without recording diagram content or share tokens); privacy and data deletion processes. In-memory limits are insufficient against distributed abuse.
- **Legal and user communications:** approved privacy policy, terms, support contact, acceptable use, disclosure that architecture-checker rules are heuristics, explicit storage/retention behavior, and share-link privacy warning. Do not store production secrets in diagrams.
- **Operations:** production HTTPS domain, secret/config management, uptime/error monitoring, structured logs, alerting, on-call/recovery process, performance/load tests, staged rollout, and real-browser accessibility review.
- **Scalability decision:** single instance + persistent SQLite is an intentional beta limitation. For multiple instances, managed multi-writer database and migration plan are required. Do not mount the same SQLite file on multiple application instances.

### Recommended after the first safe launch

- Real-time multi-user collaboration with authorization and version conflict handling.
- Better editor zoom/pan, alignment, mobile pointer testing, undo/redo across imports, autosave state, screenshot/export parity.
- Rich architecture risk reports and context-sensitive suggestions beyond the existing static rules; explain false positives and unsupported patterns.
- Pagination, search, and deletion/retention controls for projects and revisions; consider storage quotas and per-user billing only after account work.
- A production-aware schema migration runner and a PostgreSQL migration when usage merits it.

## Configuration and rollback

Local development still uses `npm start` (Node.js >=22.13, no package install). Production should set `NODE_ENV=production`, `DATA_DIR` to the persistent absolute volume path, `APP_ORIGIN=https://your-real-domain.example` and `TRUST_PROXY=1` **only** when external traffic cannot reach Node directly and the reverse proxy *overwrites* the forwarded IP and scheme headers. Do not copy this example domain literally.

For a manual backup: `npm run backup -- /path/outside/the/app/archtech-backup.sqlite`.

For checks: `npm test`, `npm run check`, `npm run preflight`.

No source code, session cookie name, stored project diagram format, database file path, or existing user data must be reset to adopt this patch. The original server is expected to continue reading legacy columns if rolled back, but the restored version cannot expose the new revision-history UI. Always test rollback with a copy of real data.
