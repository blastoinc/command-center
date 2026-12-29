// esbuild embeds the release binary in the standalone Node server.
import bytes from "../generated/blasto/services/program.wasm";
export default new WebAssembly.Module(bytes);
