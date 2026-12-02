import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  // The database client is a singleton pool; keeping it out of the bundler's
  // module graph is what lets transactions share connections between routes.
  serverExternalPackages: ['pg'],

  // Connection strings and role passwords are read by src/db/env.ts, which
  // supports both .env and .env.local. Next's own loader would only read .env,
  // so the scaffold leaves secrets out of the bundle entirely: nothing here is
  // prefixed NEXT_PUBLIC_.
  env: {},
}

export default nextConfig
