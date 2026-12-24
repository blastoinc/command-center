// esbuild embeds the release binary in the standalone Node server.
import bytes from "../generated/blasto/program.wasm";
import profileBytes from "../generated/blasto/profile/program.wasm";
export default new WebAssembly.Module(bytes);
export const profile = new WebAssembly.Module(profileBytes);
