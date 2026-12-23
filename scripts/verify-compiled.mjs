// Verify that customer packages contain compiled output only. CI runs this after the web build.
// Pass directories as arguments to check more build output.
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const extra=process.argv.slice(2).map(path=>resolve(path));
process.chdir(fileURLToPath(new URL('..',import.meta.url)));
const read=file=>readFileSync(file,'utf8');
const {transformSync}=createRequire(resolve('web/package.json'))('esbuild');

// Minifying compiled output again saves almost nothing. Raw or unminified source shrinks well past 5%.
// Count each escape as one character, because esbuild may escape text that the input did not.
const size=code=>code.trim().replace(/\\(?:x[\da-f]{2}|u[\da-f]{4}|u\{[\da-f]+\})/gi,'.').length;
function verifyMinified(file){
  const code=read(file);
  assert(code.trim(),file+' is empty');
  assert(size(transformSync(code,{minify:true}).code)>=size(code)*0.95,file+' is not minified');
}

function verifyOutput(directory){
  const files=readdirSync(directory,{recursive:true,withFileTypes:true}).filter(entry=>entry.isFile());
  assert(files.some(entry=>/\.m?js$/.test(entry.name)),directory+' has no compiled JavaScript');
  for(const entry of files){
    const file=join(entry.parentPath,entry.name);
    assert(!/\.(map|[cm]?tsx?)$/i.test(entry.name),file+' must not be distributed');
    assert(!read(file).includes('sourceMappingURL'),file+' references a source map');
    if(/\.[cm]?js$/i.test(entry.name)) verifyMinified(file);
  }
}

const stages=read('Dockerfile').replace(/\\\r?\n/g,' ').split(/^(?=FROM\s)/m).filter(stage=>stage.startsWith('FROM'));
assert(stages.length>1,'Dockerfile must use a multi-stage build');
const build=stages.find(stage=>/^FROM\s+\S+\s+AS\s+build\s*$/im.test(stage));
assert(build,'Dockerfile needs a build stage');
assert.match(build,/\bnpm run build\b/,'Dockerfile must build web/dist');
const bundle=/\besbuild\s+worker\/server\.ts\b[^\n]*?(?=\s&&|\n|$)/.exec(build)?.[0]||'';
assert.match(bundle,/\s--minify(\s|$)/,'Dockerfile must minify server.mjs');
assert.match(bundle,/\s--outfile=server\.mjs(\s|$)/,'Dockerfile must build server.mjs');
assert.doesNotMatch(bundle,/\s--sourcemap/,'Dockerfile must not create source maps');
assert.match(build,/\bfind dist -name '\*\.map' -delete\b/,'Dockerfile must remove source maps');
const runtime=stages.at(-1);
assert.match(runtime,/^FROM\s+node:/,'The runtime stage must start from a clean Node image');
assert.deepEqual(runtime.match(/^(COPY|ADD)\s.*$/gim)?.map(line=>line.trim().replace(/\s+/g,' ')),[
  'COPY --from=build /app/web/dist ./dist',
  'COPY --from=build /app/web/server.mjs ./'
],'The runtime stage must copy only dist and server.mjs');

assert.match(read('web/vite.config.ts'),/\bsourcemap\s*:\s*false\b/,'Vite must set sourcemap: false');
const workers=['web/wrangler.toml','identity/wrangler.toml'];
for(const config of workers){
  const wrangler=read(config).split(/^\s*\[/m)[0];
  assert.match(wrangler,/^upload_source_maps\s*=\s*false\s*(#.*)?$/m,config+' must set upload_source_maps = false');
  assert.match(wrangler,/^minify\s*=\s*true\s*(#.*)?$/m,config+' must set minify = true');
  assert.doesNotMatch(wrangler,/^no_bundle\s*=\s*true\b/m,config+' must not set no_bundle, which uploads raw source');
}

verifyOutput('web/dist');
for(const config of workers){
  const output=mkdtempSync(join(tmpdir(),'command-center-worker-'));
  try{
    // Wrangler is installed in web/.
    execFileSync('npx',['wrangler','deploy','--dry-run','--minify','--config',resolve(config),'--outdir',output],
      {cwd:'web',stdio:'inherit',env:{...process.env,WRANGLER_SEND_METRICS:'false'}});
    verifyOutput(output);
  }finally{rmSync(output,{recursive:true,force:true});}
}
extra.forEach(verifyOutput);
console.log('Verified compiled-only output for the web and identity Workers, web frontend and Docker image definition.');
