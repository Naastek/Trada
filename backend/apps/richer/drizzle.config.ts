import { defineConfig } from 'drizzle-kit'

export default defineConfig({
  schema: './server/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.RICHER_DATABASE_URL ?? 'postgresql://richer:richer@127.0.0.1:5432/richer',
  },
})
