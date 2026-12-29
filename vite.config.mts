import { defineConfig } from 'vite';
export default defineConfig({
  plugins: [
    {
      name: 'enforce-client-boundaries',
      generateBundle() {
        for (const id of this.getModuleIds()) {
          if (!id.includes('/node_modules/') && /\/(server|probes)\//.test(id))
            this.error('Unexpected server code in client bundle');
        }
      },
    },
  ],
  build: {
    rollupOptions: {
      output: { entryFileNames: 'app.js', assetFileNames: 'style[extname]' },
    },
  },
});
