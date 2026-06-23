# Online Dual App Selector Deployment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deploy FormDesk and Stoka on the same server with a root system selector that lets users choose which app to log into.

**Architecture:** Keep FormDesk and Stoka as independent apps with independent data and login systems. Put a static selector at `/`, serve FormDesk at `/formdesk/`, serve Stoka at `/stoka/`, and route each app's API through nginx to its own backend. Use Docker Compose for Stoka and systemd for the existing FormDesk service.

**Tech Stack:** React, TypeScript, Vite, Express, SQLite, PostgreSQL, Docker Compose, nginx, systemd, shell deployment, Vitest, ESLint.

---

## Task 1: Prepare Local App Routing

**Files:**
- Create: `apps/platform/static/index.html`
- Create: `apps/platform/static/styles.css`
- Modify as needed: `apps/formdesk/vite.config.ts`
- Modify as needed: `apps/stoka/vite.config.ts`
- Modify as needed: Stoka frontend API helpers in `apps/stoka/src/`

- [x] Create a static selector page with two choices: FormDesk and Stoka.
- [x] Ensure FormDesk can load under `/formdesk/`.
- [x] Ensure Stoka can load under `/stoka/`.
- [x] Ensure Stoka API calls go to `/stoka/api/*`, not root `/api/*`.
- [x] Preserve root `/api/*` compatibility for current FormDesk during rollout.
- [x] Add login-page system switchers in FormDesk and Stoka.

## Task 2: Harden Stoka Production Compose

**Files:**
- Modify: `apps/stoka/docker-compose.yml`
- Modify as needed: `apps/stoka/server/env.ts`
- Modify as needed: `apps/stoka/vite.config.ts`

- [x] Remove public Postgres host port publishing.
- [x] Read Postgres password, session secret, and initial admin password from server `.env`.
- [x] Keep Stoka app reachable only through nginx on localhost or Docker bridge.
- [x] Keep Stoka data in Docker volumes, separate from FormDesk SQLite.

## Task 3: Local Verification

- [x] Run `npm run lint`.
- [x] Run `npm run test`.
- [x] Run `npm run build`.
- [x] Run `docker compose config` for Stoka.
- [x] Confirm no `.env`, private keys, or local-only files are tracked.

## Task 4: Server Prerequisites

- [x] Confirm SSH to `<deploy-user>@<shared-server-host>`.
- [x] Install Docker Engine and Docker Compose plugin if missing.
- [x] Confirm Node 24, nginx, Chrome remain installed for FormDesk.
- [x] Confirm only nginx exposes public HTTP.
- [x] Configure Docker registry mirror for the server because direct Docker Hub access timed out.

## Task 5: Deploy

- [x] Back up current nginx config and FormDesk app/web directories.
- [x] Deploy selector to a versioned server directory.
- [x] Deploy FormDesk to `<legacy-formdesk-app-root>` and `<legacy-formdesk-web-root>`.
- [x] Deploy Stoka to `/opt/stoka`.
- [x] Create `/opt/stoka/.env` with generated production secrets.
- [x] Run `docker compose up -d --build` for Stoka.
- [x] Update nginx routes for `/`, `/formdesk/`, `/formdesk/api/`, `/stoka/`, and `/stoka/api/`.
- [x] Reload nginx and restart FormDesk as needed.

## Task 6: Online Verification

- [x] Verify `/` shows the selector.
- [x] Verify `/formdesk/` loads FormDesk.
- [x] Verify `/formdesk/api/bootstrap` returns the expected unauthenticated response.
- [x] Verify `/stoka/` loads Stoka.
- [x] Verify `/stoka/api/me` or equivalent unauthenticated endpoint returns an expected response.
- [x] Verify `formdesk.service` is active and Stoka containers are healthy.
- [x] Verify FormDesk data remains under `<formdesk-data-root>` and Stoka data remains in Docker volumes.

## Post-Review Fixes

- [x] Add JSON 404 handling for unknown Stoka `/api/*` routes before SPA fallback.
- [x] Give Stoka a dedicated session cookie name.
- [x] Keep Stoka's internal cookie path as `/` and rewrite public cookie path to `/stoka` in nginx.
- [x] Update Stoka deployment documentation to use current Compose env variable names.
- [x] Add a public dual-app verification runbook.
