import {defineConfig, loadEnv} from "vite";
import {collectionsApi} from "./server/collections.js";

export default defineConfig(({mode}) => {
  const {DATABASE_URL} = loadEnv(mode, process.cwd(), "DATABASE_URL");
  return {plugins: [collectionsApi(DATABASE_URL?.trim())]};
});
