import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export default {
  root: here,
  base: './',
  // The creation workspace does not ship the legacy splash or provider tutorials.
  publicDir: false,
  plugins: [react()],
  server: { port: 5273, strictPort: true },
  build: {
    outDir: path.join(here, 'dist'),
    emptyOutDir: true,
    target: 'chrome124',
    sourcemap: false,
    rollupOptions: {
      input: {
        main: path.join(here, 'index.html'),
      },
    },
  },
};
