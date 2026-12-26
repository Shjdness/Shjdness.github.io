import { defineConfig, loadEnv, type Manifest, type Plugin } from 'vite'
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'

const manifestPath = 'offline/build.json';

function offlineWorker(): Plugin {
  return {
    name: 'offline-worker',
    apply: 'build',
    writeBundle({dir}) {
      if (!dir) throw new Error('Missing build directory');
      const manifest: Manifest = JSON.parse(readFileSync(resolve(dir, manifestPath), 'utf8'));
      const files = new Set([
        'index.html','manifest.webmanifest','orbital-hammer.svg','orbital-hammer.png',
        'avatar-thumb.jpg','guest-avatar-thumb.jpg','stellar-orbit.svg','deep-space.svg'
      ]);
      // Chinese translations are compiled into the entry. Avoid prefetching
      // optional diagram engines and formula fonts on every installation.
      function include(key: string) {
        const chunk = manifest[key];
        if (files.has(chunk.file)) return;
        files.add(chunk.file);
        chunk.css?.forEach(file => files.add(file));
        chunk.imports?.forEach(include);
        chunk.dynamicImports?.forEach(id => {
          const name = manifest[id].name;
          // Shared entry points can lose their src key when Rollup merges facades.
          if (id.startsWith('src/') && name !== 'math-render' ||
              name && /^(?:notes?|notes?-.+|backup|media-backup|reminder-host|sync-host|life|rss|feed|feeds|gallery|timeline|code-highlight|index|picture-view)$/.test(name)) include(id);
        });
      }
      include('index.html');
      const assets = Object.fromEntries(Array.from(files).sort().map(file => [
        '/' + file, 'sha256-' + createHash('sha256').update(new Uint8Array(readFileSync(resolve(dir,file)))).digest('base64')
      ]));
      const source = readFileSync(resolve('public/sw.js'),'utf8');
      const version = createHash('sha256').update(source).update(JSON.stringify(assets)).digest('hex').slice(0,20);
      writeFileSync(resolve(dir,'sw.js'),source.replace('/*__OFFLINE_BUILD__*/ null',JSON.stringify({version,assets})));
    }
  };
}

// https://vitejs.dev/config/
export default defineConfig(async ({ mode,command }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const branding = JSON.parse(readFileSync(resolve('public/manifest.webmanifest'), 'utf8'));
  // Only these values may be embedded in the public GitHub Pages bundle.
  const publicEnv = Object.fromEntries(
    ['API_URL', 'AVATAR', 'PAGE_SIZE']
      .map(key => [key, env[key] || ''])
  );
  publicEnv.NAME = env.NAME || branding.name;
  publicEnv.DESCRIPTION = env.DESCRIPTION || branding.description;
  return {
    define: {
      'process.env': JSON.stringify(publicEnv)
    },
    build: { manifest: manifestPath },
    // The React plugin uses this same esbuild transform in production. Only dev uses SWC.
    ...(command==='build' ? {
      plugins:[offlineWorker()],
      esbuild:{jsx:'automatic' as const,jsxImportSource:'react',tsconfigRaw:{compilerOptions:{useDefineForClassFields:true}}}
    } : {plugins:[(await import('@vitejs/plugin-react-swc')).default()]}),
  }
})
