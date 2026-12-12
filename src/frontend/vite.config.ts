import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const page = (name: string) => fileURLToPath(new URL(name, import.meta.url));

export default defineConfig({
  build: {
    // two pages: the fan app (with /stage) and the organizer view (/organizer -> /organizer.html)
    rollupOptions: { input: { main: page("index.html"), organizer: page("organizer.html") } },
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
