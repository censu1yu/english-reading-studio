import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5178, strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3188', changeOrigin: false,
        configure(proxy) {
          proxy.on('proxyReq', (proxyReq, req) => proxyReq.setHeader('Host', req.headers.host));
        },
      },
    },
  },
});
