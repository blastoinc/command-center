import { readFileSync } from "node:fs";

export default new WebAssembly.Module(
  readFileSync(new URL("../generated/blasto/services/program.wasm", import.meta.url)),
);
