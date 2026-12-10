import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Tauri expects a fixed dev port and leaves the console for its own output.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  build: {
    target: "chrome105",
    minify: "esbuild",
    cssMinify: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        // Split the dependencies and the locale bundles into their own chunks
        // so the entry chunk stays well below the 500 kB warning threshold.
        manualChunks(id) {
          const module = id.replace(/\\/g, "/");
          if (module.includes("/i18n/locales/")) return "locales";
          if (module.includes("/node_modules/@tauri-apps/")) return "tauri-vendor";
          if (module.includes("/node_modules/")) return "vendor";
          return undefined;
        },
      },
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
});
