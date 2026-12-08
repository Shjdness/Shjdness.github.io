import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react-swc'
import { readFileSync } from 'node:fs'

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const branding = JSON.parse(readFileSync(new URL('./public/manifest.webmanifest', import.meta.url), 'utf8'));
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
    plugins: [react()],
  }
})
