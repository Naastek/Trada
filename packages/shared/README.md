# @trada/shared

Shared code that is safe to use across Trada apps belongs here.

Current responsibilities include the machine-readable App manifest and generated App metadata, module-access helpers, runtime topology, release versions, browser transport, HTTP navigation, and navigation-state utilities.

Do not put app-specific business data, permissions, operation logs, backups, signatures, phone numbers, warehouses, products, customers, or database credentials in this package.

`src/app-manifest.json` is the source of truth for registered Apps. After changing it, run these commands from the repository root:

```bash
npm run generate:app-manifest
npm run verify:architecture
```
