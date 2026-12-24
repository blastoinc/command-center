import { readFileSync } from "node:fs";

const bytes = readFileSync(
  new URL("../generated/blasto/program.wasm", import.meta.url),
);
export default new WebAssembly.Module(bytes);
export const profile = new WebAssembly.Module(
  readFileSync(new URL("../generated/blasto/profile/program.wasm", import.meta.url)),
);
