import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // DB-backed tests are skipped unless DATABASE_URL is present; see tests/helpers.
    testTimeout: 20_000,
  },
})
