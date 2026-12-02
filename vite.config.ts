import { defineConfig } from "vite"

export default defineConfig({
  base: "./",
  server: {
    proxy: { "/api": "http://127.0.0.1:8787" },
    fs: {
      deny: [
        ".env", ".env.*", "*.{crt,pem,key,p12,pfx,cer,der}", ".npmrc", ".yarnrc.yml", "**/.git/**",
        ".dev.vars", ".dev.vars.*", "**/.wrangler/**"
      ]
    }
  }
})
