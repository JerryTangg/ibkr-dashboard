import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import {resolve} from 'node:path';
export default defineConfig({root:resolve(import.meta.dirname),plugins:[react()],resolve:{alias:{'@':resolve(import.meta.dirname,'src'),'@backend':resolve(import.meta.dirname,'../backend/src')}},build:{outDir:'dist',emptyOutDir:true},server:{proxy:Object.fromEntries(['/api','/signin-with-chatgpt','/signout-with-chatgpt'].map(p=>[p,{target:'http://127.0.0.1:8787',changeOrigin:true}]))}});
