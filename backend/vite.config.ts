import {defineConfig} from 'vite';
import {resolve} from 'node:path';
import {sites} from '../build/sites-vite-plugin';
export default defineConfig({root:resolve(import.meta.dirname,'..'),plugins:[sites({mockAuth:false})],ssr:{noExternal:true,external:['cloudflare:workers']},build:{ssr:'backend/src/index.ts',outDir:'dist/server',emptyOutDir:true,rollupOptions:{external:['cloudflare:workers'],output:{entryFileNames:'index.js'}},minify:true}});
