import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const apiTarget = process.env.VITE_API_TARGET ?? 'http://localhost:8090'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { outDir: '../server/public', emptyOutDir: true },
  server: {
    port: 5173,
    host: true,
    allowedHosts: true,
    proxy: Object.fromEntries(['/api', '/healthz', '/mcp', '/hooks', '/status'].map((p) => [p, { target: apiTarget, changeOrigin: true }])),
  },
})
