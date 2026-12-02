# PSPBA Knowledge Management System & Website

Plateau State Peacebuilding Agency (PSPBA) — Knowledge Management System, public website (pspba.org), and admin. Built from [doc/PRD.md](doc/PRD.md) and [_bmad-output/planning-artifacts/epics.md](_bmad-output/planning-artifacts/epics.md). Email system upgrade is out of scope for this phase.

## Stack

- **Backend:** Node.js, Express, PostgreSQL
- **Frontend:** React (Vite), React Router
- **Scope:** Website, admin (KMS dashboards, CMS, content approval), backend (repository, conflict data, map, application portal)

## Prerequisites

- Node.js 18+
- PostgreSQL (local or remote)

## Setup

1. **Install**
   ```bash
   npm install
   ```

2. **Database**
   - Start PostgreSQL: `docker compose up -d postgres`
   - Copy `backend/.env.example` to `backend/.env`. Its `DATABASE_URL` matches the local Docker database (`postgresql://pspba:pspba@localhost:5432/pspba`). For another PostgreSQL server, set its connection details instead.
   - Workspace commands load `backend/.env`, so a root `.env` alone is not sufficient.

3. **Migrations** (run once)
   ```bash
   npm run db:migrate
   ```

4. **Seed admin (dev only)**
   ```bash
   curl -X POST http://localhost:4000/api/auth/seed
   ```
   Then log in at http://localhost:3000/admin/login with `admin@pspba.org` / `admin123`.

5. **Seed demo data (optional)** — Populate all pages with dummy content:
   ```bash
   npm run seed:demo
   ```
   Creates news, events, galleries, documents, content pages (team, partners, etc.), conflict incidents, peacebuilding actors, partners, contact messages, and sample applications. The script prints application IDs for testing the status lookup at `/application-status`.

5. **Start app**
   ```bash
   npm run dev
   ```
   Starts API (port 4000) and frontend (port 3000). Public site: http://localhost:3000 · Admin: http://localhost:3000/admin

## Scripts

| Command | Description |
|---------|--------------|
| `npm run dev` | Start API + frontend (one command) |
| `npm run dev:api` | Start API only (port 4000) |
| `npm run dev:web` | Start frontend only (port 3000) |
| `npm run db:migrate` | Run database migrations |
| `npm run build` | Build frontend for production |
| `npm run build:api` | Build backend |
| `npm run start:api` | Run API (after build) |
| `npm run start:web` | Preview production frontend |
| `npm run health-check` | Hit `/api/health`; exit 0 if DB ok (set `API_URL` for remote) |
| `npm run backup` | Backup DB + uploads (NFR-R1); needs `DATABASE_URL`, `pg_dump` in PATH |
| `npm run test` | Run backend API tests (Node built-in test runner; requires PostgreSQL + `npm run db:migrate`) |

## CI

GitHub Actions workflow (`.github/workflows/ci.yml`) runs on push/PR to `main` or `master`: install, migrate, test, build.

## Documentation

- **[Operational manual](doc/OPERATIONAL-MANUAL.md)** — For PSPBA staff: how to use the admin, upload documents, manage content, and process applications.
- **[Deployment](DEPLOYMENT.md)** — Production checklist, env vars, Docker.

## Implementation status

- **Epic 1 (KMS):** Document upload to Cloudinary, metadata/versioning, department dashboards, RBAC, search/facets, analytics.
- **Epic 2 (Conflict data):** Incidents, peacebuilding actors, map (17 LGAs), trend analysis; public map.
- **Epic 3 (Website):** Content pages, news, events, contact form, newsletter, public repository, publish-from-KMS, 301 redirect.
- **Epic 4 (Applications):** Volunteer, intern, consultant forms; admin Applications list; confirmation message (email out of scope).
- **Epic 3.5 (Galleries):** Photo galleries; admin CRUD; public /galleries.

## Docker (optional)

**Local dev (API + Postgres only):**
```bash
docker compose up -d
```
- API: http://localhost:4000 · Postgres: localhost:5432 (user/pass `pspba`, db `pspba`)
- Migrations run on API start. Seed admin: `curl -X POST http://localhost:4000/api/auth/seed`
- Run frontend locally: `npm run dev:web` (proxies `/api` to API)

**Production-style (API + Postgres + Frontend):**
```bash
export POSTGRES_PASSWORD=your-secure-password
export JWT_SECRET=your-jwt-secret-at-least-32-characters
docker compose -f docker-compose.prod.yml up -d
```
- Site: http://localhost (frontend on port 80; `/api` proxied to API). Create admin user separately; do not use `/api/auth/seed` in production.

## Environment

- `backend/.env`: `PORT`, `DATABASE_URL`, `JWT_SECRET`, and the Cloudinary credentials below. No local upload or backup directory is required for new uploads.
- Set `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET` from your Cloudinary product environment before uploading files. `CLOUDINARY_FOLDER` defaults to `pspba`. Keep credentials on the backend. For Docker Compose, set the same keys in the root `.env` or shell environment.
- All new uploads use the shared `uploadToCloudinary` helper in `backend/src/lib/cloudinary.js`. Images, videos, and other files are supported. Gallery/news/team images use public URLs; documents and application attachments use authenticated storage with five-minute signed download links after the existing access checks. Document uploads do not write local backup copies.
- Bundled images in `backend/uploads` have been migrated to public Cloudinary URLs; `backend/cloudinary-upload-manifest.json` records each source file, URL, and checksum. Local copies remain available. Run `node backend/scripts/migrate-uploads-to-cloudinary.js` to resume the migration or upload additional files; completed files with matching checksums are skipped. Legacy local uploads remain supported through `UPLOAD_DIR`. Upload limits remain 50 MB for documents, 10 MB for application attachments/gallery/news, and 5 MB for team photos.
- Cloudinary may block PDF delivery by default; enable PDF delivery in your Cloudinary security settings if needed. See the [Cloudinary upload documentation](https://cloudinary.com/documentation/node_image_and_video_upload).

## Deployment

See [DEPLOYMENT.md](DEPLOYMENT.md) for production checklist, env vars, frontend build, health-check, and optional Docker/nginx notes.
