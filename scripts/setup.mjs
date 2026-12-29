import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {createInterface} from 'node:readline/promises';
import {parseArgs} from 'node:util';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=new URL('..',import.meta.url);
const read=file=>readFileSync(new URL(file,root),'utf8');
// The storage rules in spec/service.blastospec describe these options. scripts/validate-repo.mjs compares them.
export const storage={
  recommended:{cloudflare:'hyperdrive',node:'mysql'},
  cloudflare:{
    hyperdrive:{engine:'mysql',main:'worker/hyperdrive.ts',table:'hyperdrive',binding:'HYPERDRIVE',id:'id'},
    d1:{main:'worker/index.ts',table:'d1_databases',binding:'DB',id:'database_id'}
  },
  node:{mysql:{url:'DATABASE_URL'},sqlite:{path:'SQLITE_PATH'},postgres:{url:'DATABASE_URL'}},
  compatibility_flags:{
    fetch_redirect_error:{options:['hyperdrive','d1'],default_from:'2026-12-22'},
    nodejs_compat:{options:['hyperdrive'],default_from:'2026-08-04'}
  }
};
const hex='[0-9a-f]';
const resources={
  hyperdrive:{
    pattern:new RegExp(`^${hex}{32}$`,'i'),format:'32 hex digits',
    // Hyperdrive caches reads by default. Tenant state must never come from that cache.
    command:'npx wrangler hyperdrive create command-center --connection-string="$MYSQL_URL" --caching-disabled'
  },
  d1:{
    pattern:new RegExp(`^${hex}{8}(-${hex}{4}){3}-${hex}{12}$`,'i'),format:'UUID',
    command:'npx wrangler d1 create command-center'
  }
};
const example='mysql://user:password@db.example.com:3306/command_center';

function replace(source,pattern,line,missing){
  if(pattern.test(source)) return source.replace(pattern,()=>line);
  return missing(source);
}
/** Update wrangler.toml text for a Workers database. Leaves other settings and bindings in place. */
export function configureWorker(source,database,id){
  const option=storage.cloudflare[database];
  if(!option||!resources[database].pattern.test(id)) throw Error('Invalid database settings');
  const fail=name=>()=>{throw Error('Missing '+name+' in the Wrangler configuration');};
  source=replace(source,/^main\s*=.*$/m,`main = "${option.main}"`,fail('main'));
  source=replace(source,/^STORAGE_BACKEND\s*=.*$/m,`STORAGE_BACKEND = "${database}"`,
    s=>replace(s,/^\[vars\][^\n]*$/m,`[vars]\nSTORAGE_BACKEND = "${database}"`,fail('[vars]')));
  const date=/^compatibility_date\s*=\s*["']([\d-]+)/m.exec(source)?.[1]||'';
  for(const [flag,{options,default_from}] of Object.entries(storage.compatibility_flags)){
    if(!options.includes(database)||date>=default_from) continue;
    const flags=/^compatibility_flags\s*=\s*\[([^\]]*)\]/m;
    const current=flags.exec(source)?.[1].match(/"[^"]*"|'[^']*'/g)?.map(s=>s.slice(1,-1))||[];
    if(current.includes(flag)) continue;
    const line=`compatibility_flags = ${JSON.stringify([...current,flag])}`;
    source=replace(source,flags,line,s=>s.replace(/^main\s*=.*$/m,main=>main+'\n'+line));
  }
  const header=`[[${option.table}]]`;
  const line=`${option.id} = "${id}"`;
  let found=false;
  source=source.replace(/^\[\[(\w+)\]\][^\n]*\n(?:[ \t]*\w+[ \t]*=[^\n]*(?:\n|$))*/gm,(block,table)=>{
    if(table!==option.table||!new RegExp(`^\\s*binding\\s*=\\s*["']${option.binding}["']`,'m').test(block)) return block;
    found=true;
    return block.replace(new RegExp(`^[ \\t]*${option.id}[ \\t]*=[^\\n]*(?:\\n|$)`,'m'),'')
      .replace(/\n/,()=>'\n'+line+'\n');
  });
  if(found) return source;
  const name=database==='d1'?'database_name = "command-center"\n':'';
  return source.trimEnd()+`\n${header}\nbinding = "${option.binding}"\n${name}${line}\n`;
}
/** Update .env text for a Node database. Never handles the connection secret. */
export function configureNode(source,database){
  if(!storage.node[database]) throw Error('Invalid database settings');
  const line='STORAGE_BACKEND='+database;
  return replace(source,/^STORAGE_BACKEND=.*$/m,line,s=>(s&&!s.endsWith('\n')?s+'\n':s)+line+'\n');
}

async function main(){
  const {values:args}=parseArgs({options:Object.fromEntries(['runtime','database','id','locale','file'].map(k=>[k,{type:'string'}]))});
  const locale=(args.locale||process.env.LC_ALL||process.env.LANG||'').toLowerCase().startsWith('es')?'es':'en';
  const messages=JSON.parse(read(`shared/locales/${locale}.json`));
  const t=(key,data={})=>messages['setup_'+key].replace(/\{(\w+)\}/g,(_,name)=>data[name]);
  const invalid=(name,values)=>Error(t('invalid',{name:'--'+name,values}));
  const terminal=process.stdin.isTTY?createInterface({input:process.stdin,output:process.stdout}):null;
  async function choose(name,options,recommended){
    let value=args[name];
    if(value===undefined&&terminal){
      console.log('\n'+t(name));
      options.forEach((option,i)=>{
        const hint=messages['setup_'+option+'_hint'];
        const label=t(option)+(name==='database'&&option===recommended?` (${t('recommended')})`:'');
        console.log(`  ${i+1}. ${label} [${option}]`+(hint?'\n     '+hint:''));
      });
      const answer=(await terminal.question(t('choice',{value:recommended})+' ')).trim();
      value=answer===''?recommended:options[Number(answer)-1]??answer;
    }
    if(!options.includes(value)) throw invalid(name,options.join(', '));
    return value;
  }
  try{
    const runtime=await choose('runtime',['cloudflare','node'],'cloudflare');
    const options=Object.keys(storage[runtime]);
    const recommended=storage.recommended[runtime];
    let database=args.database??recommended;
    if(!options.includes(database)) throw invalid('database',options.join(', '));
    const worker=runtime==='cloudflare';
    const file=args.file?pathToFileURL(args.file):new URL(worker?'web/wrangler.toml':'.env',root);
    const exists=existsSync(file);
    const source=exists?readFileSync(file,'utf8'):worker?'':read('.env.example');
    const previous=exists&&/^STORAGE_BACKEND\s*=\s*["']?(\w+)/m.exec(source)?.[1];
    let output;
    if(worker){
      const {pattern,format,command}=resources[database];
      let id=args.id;
      if(id===undefined&&terminal){
        console.log('\n'+t('create')+'\n  '+command);
        id=(await terminal.question(t('id')+' ')).trim();
      }
      if(!pattern.test(id||'')) throw invalid('id',format);
      output=configureWorker(source,database,id);
    }else output=configureNode(source,database);
    writeFileSync(file,output,{mode:0o600});
    const path=fileURLToPath(file);
    console.log('\n'+t('saved',{value:database,file:path}));
    if(storage[runtime][database].url)
      console.log(t('url',{file:path,value:database==='mysql'?example:example.replace('mysql:','postgresql:').replace('3306','5432')}));
    if(previous&&previous!==database) console.log(t('switch',{value:previous}));
  }finally{terminal?.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  main().catch(e=>{console.error(e.message);process.exitCode=1;});
