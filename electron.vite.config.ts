import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
// Everything is bundled: the packaged app ships no node_modules.
export default defineConfig({
  main: { build: { externalizeDeps: false } },
  preload: { build: { externalizeDeps: false, rollupOptions: { output: { format: 'cjs', entryFileNames: 'index.cjs' } } } },
  renderer: { plugins: [react()] }
})
