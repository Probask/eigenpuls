import { defineConfig } from 'vitest/config'
import { viteSingleFile } from 'vite-plugin-singlefile'

// Alles landet in einer einzigen HTML-Datei, damit die App ohne Server per Doppelklick startet.
export default defineConfig({
  base: './',
  plugins: [viteSingleFile()],
  build: { assetsInlineLimit: 10_000_000 },
  test: { environment: 'node' },
})
