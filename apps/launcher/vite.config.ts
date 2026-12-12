import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import svgr from "vite-plugin-svgr";

const stripMock: Plugin = {
  name: "strip-mock",
  enforce: "pre",
  apply: "build",
  resolveId(source, importer) {
    if (source === "./mock" && importer && /[\\/]src[\\/]api\.ts$/.test(importer)) return "\0empty-mock";
    return null;
  },
  load(id) {
    if (id === "\0empty-mock") return "export const mock = undefined;";
    return null;
  },
};

export default defineConfig({
  plugins: [stripMock, react(), svgr(), tailwindcss()],
  clearScreen: false,
  server: { host: "127.0.0.1", port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
});
