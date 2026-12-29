import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig, loadEnv } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const LEGAL_CLEAN_ROUTES: Record<string, string> = {
  '/privacy': 'privacy.html',
  '/terms': 'terms.html',
  '/guidelines': 'guidelines.html',
  '/safety': 'safety.html',
  '/merchant-terms': 'merchant-terms.html',
  '/copyright': 'copyright.html',
};

function serveCleanLegalPages() {
  const middleware = (req: any, res: any, next: () => void) => {
    const pathname = String(req.url || '').split('?')[0].replace(/\/+$/, '') || '/';
    const htmlFile = LEGAL_CLEAN_ROUTES[pathname];
    if (!htmlFile) return next();
    const filePath = path.resolve(__dirname, 'public', htmlFile);
    if (!fs.existsSync(filePath)) return next();
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    fs.createReadStream(filePath).pipe(res);
  };
  return {
    name: 'rada-clean-legal-pages',
    configureServer(server: any) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server: any) {
      server.middlewares.use(middleware);
    },
  };
}

export default defineConfig(({ mode }) => {
  // The public address of the site, used for share previews (og:image, canonical). Set VITE_PUBLIC_URL when you get a custom domain.
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const publicUrl = String(process.env.VITE_PUBLIC_URL || env.VITE_PUBLIC_URL || 'https://radaa.app').replace(/\/+$/, '');
  const appEnv = String(process.env.VITE_APP_ENV || env.VITE_APP_ENV || '').trim().toLowerCase();
  const isProdGtmEnabled =
    mode === 'production' &&
    appEnv !== 'staging' &&
    /^https:\/\/(www\.)?radaa\.app$/i.test(publicUrl) &&
    process.env.VITE_DISABLE_GTM !== 'true' &&
    env.VITE_DISABLE_GTM !== 'true';
  return {
    plugins: [
      react(),
      tailwindcss(),
      serveCleanLegalPages(),
      {
        name: 'rada-public-url',
        transformIndexHtml: (html: string) => {
          let out = html.replace(/__PUBLIC_URL__/g, publicUrl);
          if (!isProdGtmEnabled) {
            out = out
              .replace(/\s*<!-- Google Tag Manager -->[\s\S]*?<!-- End Google Tag Manager -->/g, '')
              .replace(/\s*<!-- Google Tag Manager \(noscript\) -->[\s\S]*?<!-- End Google Tag Manager \(noscript\) -->/g, '');
          }
          return out;
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      target: 'es2020',
      cssCodeSplit: true,
      rollupOptions: {
        output: {
          // Stable vendor chunks cache well and keep the first screen's JavaScript small.
          manualChunks(id: string) {
            if (!id.includes('node_modules')) return undefined;
            if (id.includes('@supabase')) return 'vendor-supabase';
            if (id.includes('lucide-react')) return 'vendor-icons';
            if (id.includes('/motion') || id.includes('framer-motion')) return 'vendor-motion';
            if (id.includes('react')) return 'vendor-react';
            return undefined;
          },
        },
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true,
    },
  };
});
