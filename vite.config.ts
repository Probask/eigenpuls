import { defineConfig } from 'vitest/config'
import pkg from './package.json' with { type: 'json' }
import { viteSingleFile } from 'vite-plugin-singlefile'

// Alles landet in einer einzigen HTML-Datei, damit die App ohne Server per Doppelklick startet.
export default defineConfig({
  base: './',
  define: { __VERSION__: JSON.stringify(pkg.version) },
  plugins: [viteSingleFile()],
  build: { assetsInlineLimit: 10_000_000 },
  test: { environment: 'node' },
})
