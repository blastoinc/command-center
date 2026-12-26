'use strict';
// XSS-safe Markdown. Escape raw HTML first, then emit only a fixed set of tags.

const ESCAPE={
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
};
const UNESCAPE={
  amp:'&',lt:'<',gt:'>',quot:'"','#39':"'"
};

export function escapeHtml(value){
  return String(value??'').replace(/[&<>"']/g,ch=>ESCAPE[ch]);
}

function unescapeHtml(value){
  return String(value??'').replace(/&(?:amp|lt|gt|quot|#39);/g,entity=>UNESCAPE[entity.slice(1,-1)]);
}

function safeHref(raw){
  const href=unescapeHtml(String(raw??'')).trim();
  if(!href||/[\u0000-\u001F\u007F\s<>"'`]/.test(href)) return null;
  try{
    const url=new URL(href);
    if(url.protocol==='http:'||url.protocol==='https:'){
      if(url.username||url.password) return null;
      return url.href;
    }
    if(url.protocol==='mailto:'){
      if(!url.pathname||url.pathname.includes('..')) return null;
      return href;
    }
  }catch{}
  return null;
}

function fence(line){
  const match=/^ {0,3}(`{3,}|~{3,})([^`]*)$/.exec(line);
  return match?{mark:match[1][0],size:match[1].length,info:match[2].trim()}:null;
}

function heading(line){
  const match=/^ {0,3}(#{1,6})(?:\s+|$)(.*)$/.exec(line);
  if(!match) return null;
  return {level:match[1].length,text:match[2].replace(/\s+#+\s*$/,'').trim()};
}

function quote(line){
  const match=/^ {0,3}&gt; ?(.*)$/.exec(line);
  return match?match[1]:null;
}

function bullet(line){
  const match=/^(\s*)([-*+])\s+(.*)$/.exec(line);
  return match?{indent:match[1].length,ordered:false,text:match[3]}:null;
}

function numbered(line){
  const match=/^(\s*)(\d{1,9})\.\s+(.*)$/.exec(line);
  return match?{indent:match[1].length,ordered:true,start:Number(match[2]),text:match[3]}:null;
}

function splitCells(line){
  const cells=[];
  let current='';
  for(let i=0;i<line.length;i++){
    if(line[i]==='\\'&&line[i+1]==='|'){
      current+='|';
      i++;
      continue;
    }
    if(line[i]==='|'){
      cells.push(current);
      current='';
      continue;
    }
    current+=line[i];
  }
  cells.push(current);
  return cells;
}

function tableRow(line){
  const trimmed=line.trim();
  if(!trimmed.includes('|')) return null;
  const cells=splitCells(trimmed);
  if(trimmed.startsWith('|')) cells.shift();
  if(trimmed.endsWith('|')&&!trimmed.endsWith('\\|')) cells.pop();
  return cells.map(cell=>cell.trim());
}

function tableAlign(line){
  const cells=tableRow(line);
  if(!cells||!cells.length) return null;
  const align=[];
  for(const cell of cells){
    if(!/^:?-+:?$/.test(cell)) return null;
    align.push(cell.startsWith(':')&&cell.endsWith(':')?'center':cell.endsWith(':')?'right':cell.startsWith(':')?'left':'');
  }
  return align;
}

function isBlockStart(line,next){
  return !line.trim()||!!fence(line)||!!heading(line)||quote(line)!=null||!!bullet(line)||!!numbered(line)||
    (tableRow(line)&&tableAlign(next||''));
}

// Deeper quotes stay plain text, so a hostile reply cannot exhaust the stack.
const MAX_QUOTES=12;

const CODE_INDENT=/^(?: {4}| {0,3}\t)/;

function parseBlocks(lines,depth=0){
  const blocks=[];
  let i=0;
  while(i<lines.length){
    const line=lines[i];
    if(!line.trim()){i++;continue;}
    // Four spaces or a tab before text make it code, unless it continues a paragraph.
    if(CODE_INDENT.test(line)&&!(lines[i-1]?.trim()&&blocks[blocks.length-1]?.type==='paragraph')){
      const body=[];
      while(i<lines.length&&(!lines[i].trim()||CODE_INDENT.test(lines[i]))) body.push(lines[i++].replace(CODE_INDENT,''));
      while(!body[body.length-1].trim()){body.pop();i--;}
      blocks.push({type:'code',text:body.join('\n')});
      continue;
    }
    const open=fence(line);
    if(open){
      const body=[];
      i++;
      while(i<lines.length){
        if(closes(lines[i],open)){i++;break;}
        body.push(lines[i].slice(Math.min(indentOf(line),indentOf(lines[i]))));
        i++;
      }
      blocks.push({type:'code',text:body.join('\n')});
      continue;
    }
    const head=heading(line);
    if(head){
      blocks.push({type:'heading',level:head.level,text:head.text});
      i++;
      continue;
    }
    if(depth<MAX_QUOTES&&quote(line)!=null){
      const quoted=[];
      while(i<lines.length&&quote(lines[i])!=null){
        quoted.push(quote(lines[i]));
        i++;
      }
      blocks.push({type:'quote',blocks:parseBlocks(quoted,depth+1)});
      continue;
    }
    const item=bullet(line)||numbered(line);
    if(item){
      const ordered=item.ordered;
      const start=item.start||1;
      const items=[];
      while(i<lines.length){
        const next=bullet(lines[i])||numbered(lines[i]);
        if(!next||next.ordered!==ordered) break;
        // Code can open right after the marker. It then belongs to the item like any indented block.
        const code=fence(next.text);
        const width=lines[i].length-next.text.length;
        // A marker of the same kind left of this item's text starts the next item, not a list inside this one.
        const textColumn=columnOf(lines[i])+lines[i].trimStart().length-next.text.length;
        const isNextItem=line=>(bullet(line)||numbered(line))?.ordered===ordered&&columnOf(line)<textColumn;
        const text=code?[]:[next.text];
        const nested=code?[' '.repeat(width)+next.text]:[];
        // Code keeps its blank lines and its own indentation until the fence closes or the item ends.
        const takeCode=open=>{
          while(i<lines.length){
            const close=closes(lines[i].trimStart(),open);
            if(!close&&lines[i].trim()&&indentOf(lines[i])<=next.indent) break;
            nested.push(lines[i]);
            i++;
            if(close) return;
          }
          while(!nested[nested.length-1].trim()){nested.pop();i--;}
        };
        i++;
        if(code) takeCode(code);
        while(!code&&i<lines.length&&lines[i].trim()&&!isBlockStart(lines[i],lines[i+1])&&
          !fence(lines[i].trimStart())&&
          !(bullet(lines[i])||numbered(lines[i]))){
          text.push(lines[i]);
          i++;
        }
        while(i<lines.length){
          const line=lines[i];
          if(!line.trim()){
            // A blank line stays inside the item only when indented content follows it.
            let after=i+1;
            while(after<lines.length&&!lines[after].trim()) after++;
            if(after>=lines.length||indentOf(lines[after])<=next.indent||isNextItem(lines[after])) break;
            while(i<after) nested.push(lines[i++]);
            continue;
          }
          if(indentOf(line)<=next.indent||isNextItem(line)) break;
          const open=fence(line.trimStart());
          nested.push(line);
          i++;
          if(open) takeCode(open);
        }
        items.push({text:joinLines(text),blocks:nested.length?parseBlocks(dedent(nested,width),depth):[]});
        // Blank lines between two items keep them in one list, so the numbering continues.
        let after=i;
        while(after<lines.length&&!lines[after].trim()) after++;
        if(bullet(lines[after]||'')||numbered(lines[after]||'')) i=after;
      }
      blocks.push({type:'list',ordered,start,items});
      continue;
    }
    const align=tableAlign(lines[i+1]||'');
    const header=tableRow(line);
    if(header&&align&&header.length===align.length){
      const rows=[];
      i+=2;
      while(i<lines.length){
        const row=tableRow(lines[i]);
        if(!row||isBlockStart(lines[i])) break;
        rows.push(align.map((_,index)=>row[index]??''));
        i++;
      }
      blocks.push({type:'table',align,header,rows});
      continue;
    }
    const para=[line];
    i++;
    while(i<lines.length&&lines[i].trim()&&!isBlockStart(lines[i],lines[i+1])){
      para.push(lines[i]);
      i++;
    }
    blocks.push({type:'paragraph',text:joinLines(para)});
  }
  return blocks;
}

function closes(line,open){
  const close=fence(line);
  return !!close&&close.mark===open.mark&&close.size>=open.size&&!close.info;
}

/** Two spaces or a backslash at the end of a line ask for a line break. Any other line end is a space. */
function joinLines(lines){
  return lines.map((line,i)=>{
    if(i===lines.length-1) return line.trim();
    return line.endsWith('  ')?line.trim()+'\n':/(^|[^\\])(\\\\)*\\$/.test(line)?line.trim().slice(0,-1)+'\n':line.trim()+' ';
  }).join('');
}

/** Removes the indentation of an item's first block. After a blank line, four more spaces than the item's text needs make code. */
function dedent(lines,width){
  const first=lines.find(line=>line.trim());
  const code=!lines[0].trim()&&indentOf(first)>=width+4&&!fence(first.trimStart());
  const size=code?width:indentOf(first);
  return lines.map(line=>line.slice(Math.min(size,indentOf(line))));
}

/** Like indentOf, but a tab counts as four spaces. */
function columnOf(line){
  return /^\s*/.exec(line)[0].replace(/\t/g,'    ').length;
}

function indentOf(line){
  const match=/^\s*/.exec(line);
  return match?match[0].length:0;
}

/** The end of a backslash escape such as \\* or \\&lt;, or -1. The source is already escaped, so an entity is one character. */
function skipEscape(source,i){
  if(source[i]!=='\\') return -1;
  const mark=/^(?:&(?:amp|lt|gt|quot|#39);|[!-/:-@[-`{-~])/.exec(source.slice(i+1,i+8));
  return mark?i+1+mark[0].length:-1;
}

/** The end of the code span at i, the end of the backtick run when no run of the same length closes it, or -1. */
function skipCode(source,i){
  const size=ticks(source,i);
  if(!size) return -1;
  let at=source.indexOf('`',i+size);
  while(at>=0){
    const run=ticks(source,at);
    if(run===size) return at+size;
    at=source.indexOf('`',at+run);
  }
  return i+size;
}

function ticks(source,i){
  let size=0;
  while(source[i+size]==='`') size++;
  return size;
}

function takeUntil(source,start,mark,links){
  let i=start;
  while(i<source.length){
    const after=Math.max(skipEscape(source,i),skipCode(source,i),skipLink(links,i));
    if(after>i){i=after;continue;}
    if(source.startsWith(mark,i)) return i;
    i++;
  }
  return null;
}

/** Pairs each [ with its own ], so a label can hold brackets. A link inside a label wins over the outer one. */
function bracketEnds(source){
  const ends=new Map();
  let open=[];
  for(let i=0;i<source.length;i++){
    const after=Math.max(skipEscape(source,i),skipCode(source,i));
    if(after>i){i=after-1;continue;}
    if(source[i]==='[') open.push(i);
    else if(source[i]===']'&&open.length){
      const start=open.pop();
      ends.set(start,i);
      if(source[i+1]==='('&&source[start-1]!=='!') open=[];
    }
  }
  return ends;
}

/** Pairs each ( with its own ). A backslash hides the next character. */
function parenEnds(source){
  const ends=new Map();
  const open=[];
  for(let i=0;i<source.length;i++){
    if(source[i]==='\\') i++;
    else if(source[i]==='(') open.push(i);
    else if(source[i]===')'&&open.length) ends.set(open.pop(),i);
  }
  return ends;
}

/** Each [label](address) by where it starts. An address that is not safe has no href. */
function findLinks(source){
  const links=new Map();
  if(!source.includes('](')) return links;
  const parens=parenEnds(source);
  for(const [start,labelEnd] of bracketEnds(source)){
    if(labelEnd===start+1||source[labelEnd+1]!=='(') continue;
    const end=parens.get(labelEnd+1);
    if(end>labelEnd+2) links.set(start,{labelEnd,end,href:safeHref(linkDestination(source.slice(labelEnd+2,end)))});
  }
  return links;
}

/** The end of the link at i, or -1. Marks inside a link never close emphasis outside it. */
function skipLink(links,i){
  const link=links.get(i);
  return link?.href?link.end+1:-1;
}

/** The length of a run of marks. Emphasis never needs more than three, so counting stops there. */
function delimRun(source,i,ch){
  let n=0;
  while(n<3&&source[i+n]===ch) n++;
  return n;
}

const WORD=/[\p{L}\p{N}]/u;

/** Marks open emphasis only before text, so x * y * z keeps its signs. An underscore inside a word never opens. */
function canOpen(source,i,run){
  return /\S/.test(source[i+run]||'')&&!(source[i]==='_'&&WORD.test(source[i-1]||''));
}

/** Marks close emphasis only after text. */
function canClose(source,i,run){
  return /\S/.test(source[i-1]||'')&&!(source[i]==='_'&&WORD.test(source[i+run]||''));
}

// Nested emphasis stays bounded so a hostile reply cannot exhaust the stack.
const MAX_EMPHASIS=12;

// found remembers each search of one text. Without it, unclosed marks repeat the same searches until the page freezes.
function findClose(source,start,ch,need,found,links,depth=0){
  if(depth>MAX_EMPHASIS) return null;
  const key=start+ch+need;
  if(!found.has(key)) found.set(key,searchClose(source,start,ch,need,found,links,depth));
  return found.get(key);
}

function searchClose(source,start,ch,need,found,links,depth){
  let i=start;
  // Marks still open inside this text. Too many ends the search, so unclosed marks cannot each scan the whole text.
  let opened=0,others=0;
  while(i<source.length){
    const after=Math.max(skipEscape(source,i),skipCode(source,i),skipLink(links,i));
    if(after>i){i=after;continue;}
    if(source[i]!==ch){i++;continue;}
    const run=delimRun(source,i,ch);
    const innerNeed=run>=3?3:run>=2?2:1;
    const opens=canOpen(source,i,run);
    if(innerNeed!==need&&opens){
      const inner=findClose(source,i+innerNeed,ch,innerNeed,found,links,depth+1);
      if(inner!=null&&inner>i+innerNeed){
        i=inner+innerNeed;
        continue;
      }
      if(++others>MAX_EMPHASIS) return null;
    }
    if(run>=need){
      // A double delimiter is strong, so italic does not close inside it.
      if(need===1&&run===2){i+=run;continue;}
      if(canClose(source,i,run)){
        if(!opened) return i;
        opened--;
      }else if(opens&&innerNeed===need&&++opened>MAX_EMPHASIS) return null;
    }
    i+=run;
  }
  return null;
}

function linkDestination(raw){
  const text=String(raw??'').trim();
  const angled=text.startsWith('&lt;')?'&lt;':text.startsWith('<')?'<':null;
  if(angled){
    const close=angled==='&lt;'?'&gt;':'>';
    const end=text.indexOf(close,angled.length);
    return end>angled.length?text.slice(angled.length,end):'';
  }
  let i=0;
  while(i<text.length&&!/\s/.test(text[i])) i++;
  return text.slice(0,i).replace(/\\([()])/g,'$1');
}

// Punctuation after a bare address belongs to the sentence. A closing parenthesis stays when the address opened it.
function trimAddress(value){
  let end=value.length;
  let extra=value.split(')').length-value.split('(').length;
  while(end>0){
    if(value[end-1]===')'&&extra>0) extra--;
    else if(!',.;:!?'.includes(value[end-1])) break;
    end--;
  }
  return value.slice(0,end);
}

function parseInline(source,allowLinks=true){
  const nodes=[];
  let i=0;
  const links=allowLinks?findLinks(source):new Map();
  const found=new Map();
  const pushText=text=>{
    if(!text) return;
    const last=nodes[nodes.length-1];
    if(last?.type==='text') last.text+=text;
    else nodes.push({type:'text',text});
  };
  while(i<source.length){
    const escapeEnd=skipEscape(source,i);
    if(escapeEnd>i){
      pushText(source.slice(i+1,escapeEnd));
      i=escapeEnd;
      continue;
    }
    if(source[i]==='\n'){
      nodes.push({type:'br'});
      i++;
      continue;
    }
    const codeEnd=skipCode(source,i);
    if(codeEnd>i){
      const size=ticks(source,i);
      if(codeEnd===i+size) pushText(source.slice(i,codeEnd));
      else nodes.push({type:'code',text:source.slice(i+size,codeEnd-size)});
      i=codeEnd;
      continue;
    }
    if(source.startsWith('~~',i)){
      const end=takeUntil(source,i+2,'~~',links);
      if(end!=null&&end>i+2){
        nodes.push({type:'del',children:parseInline(source.slice(i+2,end),allowLinks)});
        i=end+2;
        continue;
      }
    }
    if(source[i]==='*'||source[i]==='_'){
      const ch=source[i];
      const run=delimRun(source,i,ch);
      if(!canOpen(source,i,run)){
        pushText(source.slice(i,i+run));
        i+=run;
        continue;
      }
      const open=(need,kind)=>{
        if(run<need) return false;
        const end=findClose(source,i+need,ch,need,found,links);
        if(end==null||end<=i+need) return false;
        const child=parseInline(source.slice(i+need,end),allowLinks);
        if(kind==='both') nodes.push({type:'em',children:[{type:'strong',children:child}]});
        else nodes.push({type:kind,children:child});
        i=end+need;
        return true;
      };
      if(open(3,'both')||open(2,'strong')||open(1,'em')) continue;
    }
    const link=links.get(i);
    if(link){
      if(link.href) nodes.push({type:'link',href:link.href,children:parseInline(source.slice(i+1,link.labelEnd),false)});
      else pushText(source.slice(i,link.end+1));
      i=link.end+1;
      continue;
    }
    const auto=allowLinks?/^(https?:\/\/[^\s<]+|mailto:[^\s<]+)/i.exec(source.slice(i)):null;
    if(auto&&(i===0||/[\s(]/.test(source[i-1]))){
      const shown=trimAddress(auto[1]);
      const href=safeHref(shown);
      if(href){
        nodes.push({type:'link',href,children:[{type:'text',text:shown}]});
        i+=shown.length;
        continue;
      }
    }
    pushText(source[i]);
    i++;
  }
  return nodes;
}

function renderInline(nodes){
  return nodes.map(node=>{
    if(node.type==='text') return node.text;
    if(node.type==='br') return '<br>';
    if(node.type==='code') return '<code>'+node.text+'</code>';
    if(node.type==='strong') return '<strong>'+renderInline(node.children)+'</strong>';
    if(node.type==='em') return '<em>'+renderInline(node.children)+'</em>';
    if(node.type==='del') return '<del>'+renderInline(node.children)+'</del>';
    if(node.type==='link')
      return '<a href="'+escapeHtml(node.href)+'" target="_blank" rel="noopener noreferrer">'+renderInline(node.children)+'</a>';
    return '';
  }).join('');
}

function renderBlocks(blocks){
  return blocks.map(block=>{
    if(block.type==='heading') return '<h'+block.level+'>'+renderInline(parseInline(block.text))+'</h'+block.level+'>';
    if(block.type==='paragraph') return '<p>'+renderInline(parseInline(block.text))+'</p>';
    if(block.type==='code') return '<pre><code>'+block.text+'</code></pre>';
    if(block.type==='quote') return '<blockquote>'+renderBlocks(block.blocks)+'</blockquote>';
    if(block.type==='list'){
      const tag=block.ordered?'ol':'ul';
      const start=block.ordered&&block.start!==1?' start="'+block.start+'"':'';
      return '<'+tag+start+'>'+block.items.map(item=>{
        const nested=item.blocks.length?renderBlocks(item.blocks):'';
        return '<li>'+renderInline(parseInline(item.text))+nested+'</li>';
      }).join('')+'</'+tag+'>';
    }
    if(block.type==='table'){
      const cell=(tag,text,align)=>'<'+tag+(align?' align="'+align+'"':'')+'>'+renderInline(parseInline(text))+'</'+tag+'>';
      return '<table><thead><tr>'+block.header.map((text,i)=>cell('th',text,block.align[i])).join('')+
        '</tr></thead><tbody>'+block.rows.map(row=>'<tr>'+row.map((text,i)=>cell('td',text,block.align[i])).join('')+'</tr>').join('')+
        '</tbody></table>';
    }
    return '';
  }).join('');
}

export function renderMarkdown(source){
  const escaped=escapeHtml(source);
  return renderBlocks(parseBlocks(escaped.replace(/\r\n?/g,'\n').split('\n')));
}

export function hasMarkdown(source){
  const text=String(source??'');
  return /(^|\n) {0,3}(#{1,6}\s|[-*+]\s|\d{1,9}\.\s|>|```|~~~|\|.+\|)/.test(text)||
    /(^|\n)[^\n]*\|[^\n]*\n[ \t]*\|?[ \t]*:?-+:?[ \t]*(\||\n|$)/.test(text)||
    /(^|\n[ \t]*\n)( {4}| {0,3}\t)[ \t]*\S/.test(text)||
    /\S( {2,}|\\)\n[ \t]*\S|\\[*_`~#[]/.test(text)||
    /(\*\*|__|~~|`|\[[^\]]+\]\([^)]+\)|https?:\/\/|mailto:)/i.test(text)||
    /(^|[^*])\*[^*\s][^*]*\*(?!\*)/.test(text)||
    /(^|[^A-Za-z0-9])_[^_\s][^_]*_(?![A-Za-z0-9])/.test(text);
}

function appendInline(parent,nodes){
  for(const node of nodes){
    if(node.type==='text') parent.append(document.createTextNode(unescapeHtml(node.text)));
    else if(node.type==='br') parent.append(document.createElement('br'));
    else if(node.type==='code'){
      const code=document.createElement('code');
      code.textContent=unescapeHtml(node.text);
      parent.append(code);
    }else if(node.type==='link'){
      const link=document.createElement('a');
      link.href=node.href;
      link.target='_blank';
      link.rel='noopener noreferrer';
      appendInline(link,node.children);
      parent.append(link);
    }else{
      const tag=node.type==='strong'?'strong':node.type==='em'?'em':'del';
      const el=document.createElement(tag);
      appendInline(el,node.children);
      parent.append(el);
    }
  }
}

function appendBlocks(parent,blocks){
  for(const block of blocks){
    if(block.type==='heading'){
      const el=document.createElement('h'+block.level);
      appendInline(el,parseInline(block.text));
      parent.append(el);
    }else if(block.type==='paragraph'){
      const el=document.createElement('p');
      appendInline(el,parseInline(block.text));
      parent.append(el);
    }else if(block.type==='code'){
      const pre=document.createElement('pre');
      const code=document.createElement('code');
      code.textContent=unescapeHtml(block.text);
      pre.append(code);
      parent.append(pre);
    }else if(block.type==='quote'){
      const el=document.createElement('blockquote');
      appendBlocks(el,block.blocks);
      parent.append(el);
    }else if(block.type==='list'){
      const el=document.createElement(block.ordered?'ol':'ul');
      if(block.ordered&&block.start!==1) el.start=block.start;
      for(const item of block.items){
        const li=document.createElement('li');
        appendInline(li,parseInline(item.text));
        if(item.blocks.length) appendBlocks(li,item.blocks);
        el.append(li);
      }
      parent.append(el);
    }else if(block.type==='table'){
      const table=document.createElement('table');
      const thead=document.createElement('thead');
      const head=document.createElement('tr');
      block.header.forEach((text,i)=>{
        const th=document.createElement('th');
        if(block.align[i]) th.align=block.align[i];
        appendInline(th,parseInline(text));
        head.append(th);
      });
      thead.append(head);
      const tbody=document.createElement('tbody');
      for(const row of block.rows){
        const tr=document.createElement('tr');
        row.forEach((text,i)=>{
          const td=document.createElement('td');
          if(block.align[i]) td.align=block.align[i];
          appendInline(td,parseInline(text));
          tr.append(td);
        });
        tbody.append(tr);
      }
      table.append(thead,tbody);
      parent.append(table);
    }
  }
}

export function markdownElement(source,className){
  const box=document.createElement('div');
  box.className=className?('markdown '+className):'markdown';
  const escaped=escapeHtml(source);
  appendBlocks(box,parseBlocks(escaped.replace(/\r\n?/g,'\n').split('\n')));
  return box;
}
