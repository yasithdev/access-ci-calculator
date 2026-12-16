import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

// The GitHub Pages project path; absolute so nested routes like /delta resolve assets.
export default defineConfig({
  base: "/access-ci-calculator/",
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": decodeURIComponent(new URL("./src", import.meta.url).pathname) } },
})
