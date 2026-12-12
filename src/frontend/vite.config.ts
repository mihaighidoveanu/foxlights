import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const page = (name: string) => fileURLToPath(new URL(name, import.meta.url));

export default defineConfig({
  build: {
    // three pages: the fan app (with /stage), the organizer view (/organizer -> /organizer.html)
    // and the brand page (/brand?key=... -> /brand.html)
    rollupOptions: { input: { main: page("index.html"), organizer: page("organizer.html"), brand: page("brand.html") } },
  },
  server: {
    proxy: {
      "/api": "http://localhost:3000",
      "/ws": {
        target: "ws://localhost:3000",
        ws: true,
      },
    },
  },
});
