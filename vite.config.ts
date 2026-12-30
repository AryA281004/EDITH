import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
          const threeSrc = path.resolve(import.meta.dirname, 'node_modules/three');
          const threeDst = path.resolve(distDir, 'sentinel-head/vendor/three');
          if (fs.existsSync(distDir) && fs.existsSync(threeSrc)) {
            fs.mkdirSync(path.join(threeDst, 'build'), {recursive: true});
            for (const f of ['three.module.js', 'three.core.js']) {
              const p = path.join(threeSrc, 'build', f);
              if (fs.existsSync(p)) fs.cpSync(p, path.join(threeDst, 'build', f), {force: true});
            }
            for (const sub of ['postprocessing', 'shaders', 'loaders', 'math', 'utils']) {
              const sp = path.join(threeSrc, 'examples/jsm', sub);
              if (fs.existsSync(sp)) {
                fs.cpSync(sp, path.join(threeDst, 'examples/jsm', sub), {recursive: true, force: true});
              }
            }
          }
        },
      },
    ],
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      allowedHosts: true as const,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
