import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const dirname = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  plugins: [react()],
  base: "/static/",
  test: {
    environment: "jsdom",
    include: ["tests/**/*.test.{js,jsx}"],
    setupFiles: ["./tests/setup.js"],
    restoreMocks: true,
    // 整套并行运行时，个别重型组件测试在慢机上会超过默认 5s；放宽上限避免偶发超时。
    testTimeout: 15000,
    hookTimeout: 15000,
  },
  build: {
    outDir: resolve(dirname, "../static"),
    emptyOutDir: true,
    assetsDir: "assets",
    manifest: false,
    rollupOptions: {
      output: {
        entryFileNames: "app.js",
        chunkFileNames: "[name].js",
        assetFileNames: "[name][extname]",
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (/node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return "vendor-react";
          return "vendor";
        },
      },
    },
  },
});
