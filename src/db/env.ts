import { existsSync, readFileSync } from 'node:fs'

let loaded = false

/**
 * Minimal .env parser.
 *
 * We do not use process.loadEnvFile because we need deterministic precedence
 * across two files: real environment variables win over everything, and
 * .env.local wins over .env. Neon writes credentials to .env.local, so the
 * ordering is not cosmetic.
 */
function parseEnv(contents: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq === -1) continue
    const key = line.slice(0, eq).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    let value = line.slice(eq + 1).trim()
    const quoted =
      (value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))
    if (quoted && value.length >= 2) value = value.slice(1, -1)
    out.set(key, value)
  }
  return out
}

/** Loads .env then .env.local, without overriding variables already in the environment. */
export function loadEnvFile(): void {
  if (loaded) return
  loaded = true

  const merged = new Map<string, string>()
  for (const file of ['.env', '.env.local']) {
    // turbopackIgnore: the bundler otherwise treats a runtime-scoped path as a
    // signal to trace the entire project into the server output. These two files
    // are read by node scripts at the project root, never at build time.
    if (!existsSync(/* turbopackIgnore: true */ file)) continue
    try {
      for (const [key, value] of parseEnv(readFileSync(/* turbopackIgnore: true */ file, 'utf8'))) {
        merged.set(key, value)
      }
    } catch {
      // Unreadable file: fall through to the real environment.
    }
  }

  for (const [key, value] of merged) {
    if (process.env[key] === undefined) process.env[key] = value
  }
}

export function requireEnv(name: string): string {
  loadEnvFile()
  const value = process.env[name]
  if (!value || value.trim() === '') {
    throw new Error(
      `Missing required environment variable ${name}. Copy .env.example to .env and fill it in.`,
    )
  }
  return value
}
