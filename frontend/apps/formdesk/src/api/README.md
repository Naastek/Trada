# FormDesk Frontend API

- `client.ts` is browser-only API access for FormDesk pages.
- It must not import `server/`, database, env, or Node-only modules.
- React pages should use this client instead of raw `fetch`.
