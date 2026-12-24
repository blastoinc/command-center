import { createHash } from "node:crypto";
import { mkdirSync, chmodSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

// Use BLASTO_BIN or blasto on PATH only; never a fixed /tmp location.
const compiler = process.env.BLASTO_BIN || "blasto";
const target = ["--target", "wasm32-wasip1"];
process.env.PATH = join(homedir(), ".cargo/bin") + delimiter + process.env.PATH;

// CI checks each source and module pair without a Blasto compiler.
function checksums(source, output) {
  const sources = readdirSync(source).filter(name => name.endsWith(".blasto")).sort();
  return [...sources.map(name => source + "/" + name), output].map(path =>
    createHash("sha256").update(readFileSync(path)).digest("hex") + "  " + path + "\n").join("");
}

function run(...args) {
  const result = spawnSync(compiler, args, { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

for (const source of ["blasto", "blasto/profile"]) {
  const entry = source + "/main.blasto";
  const directory = "generated/" + source;
  const output = directory + "/program.wasm";
  const manifest = directory + "/SHA256SUMS";
  if (process.argv.includes("--check")) {
    if (readFileSync(manifest, "utf8") !== checksums(source, output)) {
      throw new Error(source + " changed. Run npm run build:blasto and commit generated/blasto.");
    }
  } else if (process.argv.includes("--test-only")) {
    run("test", entry);
    run("test", entry, ...target);
  } else {
    mkdirSync(directory, { recursive: true });
    run("build", entry, ...target, "--release", "-o", output);
    chmodSync(output, 0o644);
    writeFileSync(manifest, checksums(source, output));
  }
}
