import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // DB-backed tests are skipped unless DATABASE_URL is present; see tests/helpers.
    testTimeout: 20_000,
    /**
     * Not the default `forks` pool.
     *
     * On this machine (Node 24.22.1) every test file fails collection under
     * `forks`, `threads` and `no-isolate` with "Vitest failed to find the current
     * suite" — the worker state is never installed, so the first `describe`/`it`
     * throws. It reproduces on a three-line test file and survives a clean
     * reinstall and a vitest major bump, so it is the environment rather than
     * this repo. `vmForks` runs every file in its own VM context and is
     * unaffected; isolation is at least as strong as `forks`.
     *
     * Re-test the default pool when Node is upgraded: the reason to prefer
     * `forks` is startup speed, not correctness.
     */
    pool: 'vmForks',
  },
})
