import path from 'node:path';
import type { NextConfig } from 'next';

const backendUrl = process.env.MEHTA_API_URL || 'http://127.0.0.1:3000';
const parsedBackendUrl = new URL(backendUrl);
if (!['http:', 'https:'].includes(parsedBackendUrl.protocol) || parsedBackendUrl.pathname !== '/' || parsedBackendUrl.search || parsedBackendUrl.hash || parsedBackendUrl.username || parsedBackendUrl.password) {
  throw new Error('MEHTA_API_URL must be an HTTP(S) origin without credentials, path, query, or fragment.');
}

const nextConfig: NextConfig = {
  agentRules: false,
  // Bound static-page workers so builds do not exhaust shared desktop/CI RAM.
  // This changes build concurrency only, not request handling or permissions.
  experimental: { cpus: 2 },
  env: { NEXT_PUBLIC_EMAIL_AUTOMATION_ENABLED: process.env.EMAIL_AUTOMATION_ENABLED === 'true' ? 'true' : 'false' },
  // Verification builds use a separate directory so they never disturb a running dev server.
  distDir: process.env.NEXT_DIST_DIR || '.next',
  poweredByHeader: false,
  // The repository root, so the shared quotation maths in /public can be imported (and the ambient pnpm-workspace is ignored).
  turbopack: { root: path.resolve(process.cwd(), '../..') },
  async rewrites() {
    // The combined server dispatches API requests directly. An explicit origin
    // remains available for isolated UI verification builds only.
    return process.env.MEHTA_API_URL ? [{ source: '/api/:path*', destination: `${parsedBackendUrl.origin}/api/:path*` }] : [];
  }
};

export default nextConfig;
