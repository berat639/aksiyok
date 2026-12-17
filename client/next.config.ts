import type { NextConfig } from 'next'
import path from 'path'

// Server-side proxy her zaman localhost:3001 — ngrok sadece client-side (WS/direct) için
const BACKEND_PROXY_URL = process.env.BACKEND_PROXY_URL || 'http://localhost:3001'

const config: NextConfig = {
  distDir: process.env.NEXT_DIST_DIR || (process.env.NODE_ENV === 'development' ? '.next-dev' : '.next'),
  output: process.env.NODE_ENV === 'production' ? 'standalone' : undefined,
  outputFileTracingRoot: path.resolve(__dirname, '..'),

  webpack: (config, { isServer }) => {
    if (!isServer) {
      config.resolve.fallback = {
        ...config.resolve.fallback,
        fs: false,
        path: false,
        crypto: false,
      };
    }
    return config;
  },
}

export default config
