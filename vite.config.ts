import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Relative base: the build works from any static host or subfolder.
export default defineConfig({ base: './', plugins: [react()], worker: { format: 'es' } })
