# Richer workspace-redesign local fixture

`preview-workspace-redesign.ts` is intentionally limited to a fresh, local PostgreSQL instance named `richer_ux_demo`, owned by `richer_ux_demo`, at `127.0.0.1:15432`. It refuses the normal Richer port and any non-local host, so it cannot seed an existing Richer database through an SSH tunnel.

The root task must reserve the ports and start an isolated PostgreSQL container before running the fixture. The current acceptance container is `richer-ux-demo-01a06f3b-memory`, on `127.0.0.1:15432`, with a 512 MB tmpfs data directory. It is intentionally disposable when stopped and must remain running through the acceptance session. Do not reuse `backend/apps/richer/docker-compose.yml` defaults: its default volume and port are not the UX-demo environment.

```bash
export RICHER_UX_DEMO_PASSWORD="$(openssl rand -hex 24)"
export RICHER_UX_DEMO_DATABASE_URL="postgresql://richer_ux_demo:${RICHER_UX_DEMO_PASSWORD}@127.0.0.1:15432/richer_ux_demo"
export RICHER_UX_DEMO_ROOT=/private/tmp/richer-ux-demo
export NODE_ENV=development
export RICHER_UX_DEMO_WRITE=yes

docker run --name richer-ux-demo-01a06f3b-memory --rm \
  -e POSTGRES_DB=richer_ux_demo \
  -e POSTGRES_USER=richer_ux_demo \
  -e POSTGRES_PASSWORD="$RICHER_UX_DEMO_PASSWORD" \
  -p 127.0.0.1:15432:5432 \
  --tmpfs /var/lib/postgresql/data:rw,size=512m \
  postgres:16

npm --workspace ./backend/apps/richer run preview:workspace-redesign
```

The script migrates only that guarded database, then creates the `RICHER-UX-DEMO` business graph. It does not create PassAuth users. It creates `passauth/actors.json` under the isolated demo root with fixed non-secret actor IDs; the local PassAuth coordinator must provision matching users, grant Richer to admin/finance/sales, and create a separate no-grant account with the supplied unprovisioned ID. Generate local passwords at provisioning time and do not save them in the repository or actor manifest.

The fixture writes a one-page, parseable synthetic PDF with a catalog, page tree, font, content stream, and xref table for contract and cost evidence under `/private/tmp/richer-ux-demo/richer-storage`. Start Richer with `RICHER_STORAGE_DIR` set to that directory, `RICHER_BACKUP_DIR` set to a sibling isolated directory, and the guarded database URL. Start PassAuth with only a directory under `/private/tmp/richer-ux-demo/passauth`; do not point it at a normal local or shared PassAuth SQLite file.

If the process is interrupted after writing fixture facts but before its completion manifest, it refuses to guess whether the partial state is safe. On this already guarded, dedicated database only, set `RICHER_UX_DEMO_RESET=yes` together with the normal write guard to drop the demo database's `public` and `drizzle` schemas and recreate the Richer fixture. This reset never accepts a different host, port, database name, or database user, and it leaves the separate PassAuth fixture untouched.

Cleanup is explicit and must be coordinated after browser acceptance: stop only the named `richer-ux-demo-01a06f3b-memory` container, then remove `/private/tmp/richer-ux-demo`. Its PostgreSQL data disappears with that tmpfs container. The fixture itself does not stop the container or delete data unless its separately documented, guarded recovery mode is explicitly requested.
