// esbuild embeds the release binary in the standalone Node server.
import bytes from "../generated/blasto/program.wasm";
export default new WebAssembly.Module(bytes);
