// @vitest-environment jsdom
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {act} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {escapeHtml,hasMarkdown,markdownElement,renderMarkdown} from '../src/markdown-render.js'
import {Markdown,MarkdownBody} from '../src/markdown'
import {BugQueue,FeatureRequestQueue} from '../src/intake'

const en=JSON.parse(readFileSync(resolve(process.cwd(),'../shared/locales/en.json'),'utf8')) as Record<string,string>
const t=(key:string)=>en[key]??key
const sample=[
  '# Title',
  '',
  'A **bold** and *italic* and ~~struck~~ word with `code`.',
  '',
  '- one',
  '- two',
  '',
  '1. first',
  '2. second',
  '',
  '> quoted',
  '',
  '```',
  'const x = 1',
  '```',
  '',
  'See [docs](https://example.com/docs) and [mail](mailto:help@example.com).',
  '',
  '| Name | Role |',
  '| --- | --- |',
  '| Ada | Owner |'
].join('\n')

let root:Root
const find=<T extends HTMLElement=HTMLElement>(selector:string)=>document.querySelector<T>(selector)!

beforeEach(async()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  vi.stubGlobal('CSS',{escape:(value:string)=>value})
  vi.stubGlobal('matchMedia',()=>({matches:true,addEventListener(){}}))
  document.body.innerHTML='<div id="root"></div><aside hidden></aside>'
  // @ts-ignore The vendored kit is a classic script without exports.
  await import('../src/blasto-ui/blasto-ui.js')
  // @ts-ignore
  await import('../src/panels.js')
  root=createRoot(find('#root'))
})
afterEach(()=>{
  act(()=>root.unmount())
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('escapes raw HTML before any Markdown markup is applied',()=>{
  expect(escapeHtml('<script>alert(1)</script>')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;')
  const html=renderMarkdown('Hello <img src=x onerror=alert(1)> **world**')
  expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  expect(html).toContain('<strong>world</strong>')
  expect(html).not.toContain('<img')
  expect(html).not.toContain('<script')
})

it('renders headings, emphasis, lists, quotes, code, links and tables',()=>{
  const html=renderMarkdown(sample)
  expect(html).toContain('<h1>Title</h1>')
  expect(html).toContain('<strong>bold</strong>')
  expect(html).toContain('<em>italic</em>')
  expect(html).toContain('<del>struck</del>')
  expect(html).toContain('<code>code</code>')
  expect(html).toContain('<ul><li>one</li><li>two</li></ul>')
  expect(html).toContain('<ol><li>first</li><li>second</li></ol>')
  expect(html).toContain('<blockquote><p>quoted</p></blockquote>')
  expect(html).toContain('<pre><code>const x = 1</code></pre>')
  expect(html).toContain('<a href="https://example.com/docs" target="_blank" rel="noopener noreferrer">docs</a>')
  expect(html).toContain('<a href="mailto:help@example.com" target="_blank" rel="noopener noreferrer">mail</a>')
  expect(html).toContain('<table>')
  expect(html).toContain('<th>Name</th>')
  expect(html).toContain('<td>Ada</td>')
})

it('keeps only http, https and mailto links clickable',()=>{
  const html=renderMarkdown([
    '[ok](http://example.com)',
    '[js](javascript:alert(1))',
    '[data](data:text/html,hi)',
    '[vb](vbscript:msgbox)',
    '[rel](/local)',
    '[proto](//evil.test)',
    '[mail](mailto:ok@example.com)'
  ].join('\n\n'))
  expect(html).toContain('href="http://example.com/"')
  expect(html).toContain('href="mailto:ok@example.com"')
  expect(html).not.toContain('href="javascript:')
  expect(html).not.toContain('href="data:')
  expect(html).not.toContain('href="vbscript:')
  expect(html).not.toContain('href="/local"')
  expect(html).not.toContain('href="//evil.test"')
  expect(html).toContain('[js](javascript:alert(1))')
})

it('keeps balanced parentheses in link destinations and escaped pipes in tables',()=>{
  const html=renderMarkdown([
    '[entry](https://en.wikipedia.org/wiki/Function_(mathematics))',
    '',
    '| Name | Value |',
    '| --- | --- |',
    '| a \\| b | Either value |'
  ].join('\n'))
  expect(html).toContain('href="https://en.wikipedia.org/wiki/Function_(mathematics)"')
  expect(html).toContain('>entry</a>')
  expect(html).not.toContain('Function_(mathematics</a>')
  expect(html).toContain('<td>a | b</td>')
  expect(html).toContain('<td>Either value</td>')
})

it('does not treat Markdown markers inside code as markup',()=>{
  const html=renderMarkdown('Use `**not bold**` and\n\n```\n# not a heading\n```')
  expect(html).toContain('<code>**not bold**</code>')
  expect(html).toContain('<pre><code># not a heading</code></pre>')
  expect(html).not.toContain('<strong>not bold</strong>')
  expect(html).not.toContain('<h1>')
})

it('detects Markdown and leaves plain descriptions unchanged',()=>{
  expect(hasMarkdown('Export CSV')).toBe(false)
  expect(hasMarkdown('**Export** CSV')).toBe(true)
  expect(hasMarkdown('This is *important*')).toBe(true)
  expect(hasMarkdown('This is _important_')).toBe(true)
  expect(hasMarkdown('file_name stays plain')).toBe(false)
  act(()=>root.render(<MarkdownBody text="This is *important*"/>))
  expect(find('#root em').textContent).toBe('important')
  act(()=>root.render(<MarkdownBody text="Export CSV"/>))
  expect(find('#root p').textContent).toBe('Export CSV')
  expect(find('#root .markdown')).toBeNull()
  act(()=>root.render(<Markdown text={'**Safe** <b>no</b>'}/>))
  expect(find('#root strong').textContent).toBe('Safe')
  expect(find('#root').innerHTML).toContain('&lt;b&gt;no&lt;/b&gt;')
  expect(find('#root b')).toBeNull()
})

it('builds a DOM tree without interpreting HTML',()=>{
  const node=markdownElement('<script>alert(1)</script>\n\n**Hi**')
  document.body.append(node)
  expect(node.querySelector('script')).toBeNull()
  expect(node.textContent).toContain('<script>alert(1)</script>')
  expect(node.querySelector('strong')!.textContent).toBe('Hi')
})

it('renders Help, Chief of Staff replies and history as Markdown',async()=>{
  const home={
    me:{permissions:[]},
    history:[{prompt:'Status?',text:'**Ready** <i>now</i>'}]
  }
  const drawer=find('aside')
  const panels=(globalThis as any).createPanels(drawer,async()=>({text:'# Done\n\nSee [site](https://blasto.dev)'}),
    async()=>true,()=>home,t,null,{explain:(error:unknown)=>error as Error})
  panels.help('## Start\n\nRead **this**.\n\n<script>alert(1)</script>')
  expect(drawer.querySelector('.markdown h2')!.textContent).toBe('Start')
  expect(drawer.querySelector('.markdown strong')!.textContent).toBe('this')
  expect(drawer.querySelector('script')).toBeNull()
  expect(drawer.textContent).toContain('<script>alert(1)</script>')
  panels.history()
  expect(drawer.querySelector('.markdown strong')!.textContent).toBe('Ready')
  expect(drawer.querySelector('i')).toBeNull()
  expect(drawer.textContent).toContain('<i>now</i>')
  await panels.run('/chief-of-staff/turn',{prompt:'Go'})
  expect(drawer.querySelector('.reply h1')!.textContent).toBe('Done')
  expect(drawer.querySelector<HTMLAnchorElement>('.reply a')!.href).toBe('https://blasto.dev/')
})

it('renders Markdown in bug and feature descriptions and keeps unsafe HTML inert',async()=>{
  const request=vi.fn(async(_method:string,path:string)=>{
    if(path==='/intake/bugs') return {bugs:[{
      id:'x',title:'Inbox',description:'**Broken** <img src=x onerror=alert(1)>',severity:85,source:'cloudflare',
      status:'open',repo:'a/b',occurrences:1,blast_radius:'1 store',blastospec_violation:false,stack_trace:'',repro:'',pr_url:''
    }]}
    if(path==='/intake/feature-requests') return {feature_requests:[{
      id:'f1',title:'Export',description:'Need [CSV](javascript:alert(1)) and `code`',scope:'CSV',target_repo:'a/b',
      state:'ready',scores:{completeness:32,product_fit:30,blastospec_alignment:25},score:87,demand_count:1,
      duplicate_count:0,missing:'',screenshots:[],pr_url:''
    }]}
    return {}
  })
  const props={request,t,lang:'en',manage:false}
  await act(async()=>root.render(<BugQueue {...props}/>))
  expect(find('#root .markdown strong').textContent).toBe('Broken')
  expect(find('#root img')).toBeNull()
  expect(find('#root').innerHTML).toContain('&lt;img src=x onerror=alert(1)&gt;')
  await act(async()=>root.render(<FeatureRequestQueue {...props}/>))
  expect(find('#root .markdown code').textContent).toBe('code')
  expect(find('#root a')).toBeNull()
  expect(find('#root').textContent).toContain('[CSV](javascript:alert(1))')
})

it('keeps emphasis around code spans, angled destinations and nested list continuations',()=>{
  const html=renderMarkdown([
    '**Run `a**b` now**',
    '',
    '[docs](<https://example.com/guide>)',
    '',
    '- Parent',
    '  - Child A',
    '    still A',
    '  - Child B'
  ].join('\n'))
  expect(html).toContain('<strong>Run <code>a**b</code> now</strong>')
  expect(html).toContain('href="https://example.com/guide"')
  expect(html).toContain('>docs</a>')
  expect(html).toContain('<li>Child A still A</li>')
  expect(html).toContain('<li>Child B</li>')
  expect(html).not.toContain('<p>still A</p>')
})

it('keeps very deep quotes as text instead of failing',()=>{
  const html=renderMarkdown('> '.repeat(8000)+'end')
  expect(html.match(/<blockquote>/g)).toHaveLength(12)
  expect(html).toContain('end')
  expect(renderMarkdown('> > inner')).toBe('<blockquote><blockquote><p>inner</p></blockquote></blockquote>')
})

it('keeps balanced parentheses in bare links',()=>{
  const wiki='https://en.wikipedia.org/wiki/Function_(mathematics)'
  expect(renderMarkdown(`See (${wiki}).`)).toContain(`>${wiki}</a>).</p>`)
  expect(renderMarkdown('**Visit https://example.org/a**')).toContain('>https://example.org/a</a></strong>')
})

it('keeps code blocks inside the list item they belong to',()=>{
  const code='npm ci\n\n  npm test'
  for(const gap of ['','\n']){
    const html=renderMarkdown('1. Install\n'+gap+'   ```sh\n   npm ci\n\n     npm test\n   ```\n2. Apply')
    expect(html).toBe('<ol><li>Install<pre><code>'+code+'</code></pre></li><li>Apply</li></ol>')
    const box=markdownElement('1. Install\n'+gap+'   ```sh\n   npm ci\n\n     npm test\n   ```\n2. Apply','')
    expect(box.querySelectorAll('ol > li')).toHaveLength(2)
    expect(box.querySelector('li pre code')!.textContent).toBe(code)
  }
  expect(renderMarkdown('- Run\n  ```\n  a')).toBe('<ul><li>Run<pre><code>a</code></pre></li></ul>')
  expect(renderMarkdown('- Run:\n    ```sh\n    echo one\n    echo two\n    ```')).toBe(
    '<ul><li>Run:<pre><code>echo one\necho two</code></pre></li></ul>')
  expect(renderMarkdown('- One\n\nText')).toBe('<ul><li>One</li></ul><p>Text</p>')
})

it('keeps line breaks that the author asked for',()=>{
  expect(renderMarkdown('First  \nsecond\nthird')).toBe('<p>First<br>second third</p>')
  expect(renderMarkdown('First\\\nsecond')).toBe('<p>First<br>second</p>')
  expect(renderMarkdown('- First  \n  second')).toBe('<ul><li>First<br>second</li></ul>')
  expect(renderMarkdown('Last  ')).toBe('<p>Last</p>')
  expect(markdownElement('First  \nsecond','').querySelector('p')!.childNodes).toHaveLength(3)
  expect(hasMarkdown('First  \nsecond')).toBe(true)
})

it('shows escaped Markdown characters as plain text',()=>{
  expect(renderMarkdown('\\*literal\\* and \\[x](https://example.org)')).toContain('<p>*literal* and [x](')
  expect(renderMarkdown('**a \\*\\* b**')).toBe('<p><strong>a ** b</strong></p>')
  expect(renderMarkdown('`\\*`')).toBe('<p><code>\\*</code></p>')
  expect(renderMarkdown('\\<b>no</b> \\& \\a')).toBe('<p>&lt;b&gt;no&lt;/b&gt; &amp; \\a</p>')
  expect(markdownElement('\\<img src=x>','').querySelector('img')).toBeNull()
  expect(hasMarkdown('\\*literal\\*')).toBe(true)
  expect(hasMarkdown('\\\\server\\share')).toBe(false)
})

it('keeps nested emphasis and does not nest links inside a label',()=>{
  expect(renderMarkdown('**bold and *italic***')).toBe('<p><strong>bold and <em>italic</em></strong></p>')
  expect(renderMarkdown('*a **bold** word*')).toBe('<p><em>a <strong>bold</strong> word</em></p>')
  expect(renderMarkdown('***both***')).toBe('<p><em><strong>both</strong></em></p>')
  expect(renderMarkdown('**bold** and *italic*')).toBe('<p><strong>bold</strong> and <em>italic</em></p>')
  const nested=renderMarkdown('[https://example.com](https://example.com/docs)')
  expect(nested).toBe('<p><a href="https://example.com/docs" target="_blank" rel="noopener noreferrer">https://example.com</a></p>')
  expect(nested.match(/<a /g)).toHaveLength(1)
  expect(renderMarkdown('[**docs**](https://example.com/docs)')).toContain('<strong>docs</strong>')
  const box=markdownElement('[https://example.com](https://example.com/docs)','')
  expect(box.querySelectorAll('a')).toHaveLength(1)
  expect(box.querySelector('a')!.getAttribute('href')).toBe('https://example.com/docs')
  expect(box.querySelector('a a')).toBeNull()
})

it('detects a table without outer pipes',()=>{
  const table='Name | State\n--- | :---:\nAda | done'
  expect(hasMarkdown(table)).toBe(true)
  expect(renderMarkdown(table)).toContain('<td>Ada</td>')
  expect(hasMarkdown('a | b\nplain')).toBe(false)
})

it('stays fast when emphasis never closes',()=>{
  const started=performance.now()
  for(const text of ['***a *b **c ','*a ***b **c ','_a ___b __c ','**a ','*a* *b ','a'+'*'.repeat(100)]) expect(renderMarkdown(text.repeat(300))).toContain('a')
  expect(performance.now()-started).toBeLessThan(2000)
})

it('keeps signs between spaces and underscores inside words',()=>{
  for(const text of ['x * y * z','2 ** 3 ** 4','file_name and other_','a__b_ c'])
    expect(renderMarkdown(text)).toBe('<p>'+text+'</p>')
  expect(renderMarkdown('*a *b* c*')).toBe('<p><em>a <em>b</em> c</em></p>')
  expect(renderMarkdown('*open *b*')).toBe('<p>*open <em>b</em></p>')
  expect(renderMarkdown('_snake_case_')).toBe('<p><em>snake_case</em></p>')
})

it('keeps items with blank lines between them in one list',()=>{
  expect(renderMarkdown('1. First\n\n1. Second\n\n1. Third'))
    .toBe('<ol><li>First</li><li>Second</li><li>Third</li></ol>')
  expect(renderMarkdown('- A\n\n  - B\n\n- C\n\nText'))
    .toBe('<ul><li>A<ul><li>B</li></ul></li><li>C</li></ul><p>Text</p>')
  expect(renderMarkdown('- A\n\n1. B')).toBe('<ul><li>A</li></ul><ol><li>B</li></ol>')
})

it('closes a code span only with a run of the same length',()=>{
  expect(renderMarkdown('Use `a `` b` here')).toBe('<p>Use <code>a `` b</code> here</p>')
  expect(renderMarkdown('Use ``a ` b`` here')).toBe('<p>Use <code>a ` b</code> here</p>')
  expect(renderMarkdown('Use ``a` here')).toBe('<p>Use ``a` here</p>')
})

it('Link labels can hold brackets',()=>{
  expect(renderMarkdown('[Read [v2] docs](https://e.test/)')).toBe('<p>'+'<a href="https://e.test/" target="_blank" rel="noopener noreferrer">Read [v2] docs</a></p>')
  expect(renderMarkdown('[a [b](https://e.test/)')).toBe('<p>[a '+'<a href="https://e.test/" target="_blank" rel="noopener noreferrer">b</a></p>')
})

it('accepts blockquote markers without a following space',()=>{
  expect(renderMarkdown('>quoted')).toBe('<blockquote><p>quoted</p></blockquote>')
  expect(renderMarkdown('>> nested')).toBe('<blockquote><blockquote><p>nested</p></blockquote></blockquote>')
  expect(renderMarkdown('>quoted\n>still')).toBe('<blockquote><p>quoted still</p></blockquote>')
  expect(hasMarkdown('>quoted')).toBe(true)
  expect(hasMarkdown('>> nested')).toBe(true)
})

it('A new block ends a table',()=>{
  const table='Name | Value\n--- | ---\na | b\n'
  const html='<table><thead><tr><th>Name</th><th>Value</th></tr></thead><tbody><tr><td>a</td><td>b</td></tr></tbody></table>'
  expect(renderMarkdown(table+'## Yes | No')).toBe(html+'<h2>Yes | No</h2>')
  expect(renderMarkdown(table+'> q | r')).toBe(html+'<blockquote><p>q | r</p></blockquote>')
  expect(renderMarkdown(table+'- x | y')).toBe(html+'<ul><li>x | y</li></ul>')
})

it('reads a table whose divider has single dashes',()=>{
  const html='<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>'
  expect(renderMarkdown('|a|b|\n|-|-|\n|1|2|')).toBe(html)
  expect(hasMarkdown('|a|b|\n|-|-|\n|1|2|')).toBe(true)
  expect(renderMarkdown('a\n- b')).toBe('<p>a</p><ul><li>b</li></ul>')
})

it('Code can open right after a list marker',()=>{
  expect(renderMarkdown('- ```sh\n  echo first\n  ```\n- Next')).toBe('<ul><li><pre><code>echo first</code></pre></li><li>Next</li></ul>')
  expect(renderMarkdown('1. ~~~\n   x\n\n     y\n   ~~~\n   more\n2. Next')).toBe('<ol><li><pre><code>x\n\n  y</code></pre><p>more</p></li><li>Next</li></ol>')
})

it('The indentation of a code fence is not part of the code',()=>{
  expect(renderMarkdown('  ```sh\n  npm ci\n    npm test\n  ```')).toBe('<pre><code>npm ci\n  npm test</code></pre>')
})

it('Code left open in a list item ends with the item',()=>{
  expect(renderMarkdown('- Run:\n  ```\n  echo one\n- Verify')).toBe('<ul><li>Run:<pre><code>echo one</code></pre></li><li>Verify</li></ul>')
  expect(renderMarkdown('- ```\n  a\n\n  b\n\n# Next')).toBe('<ul><li><pre><code>a\n\nb</code></pre></li></ul><h1>Next</h1>')
  expect(renderMarkdown('- a\n  - b\n    ```\n    x\n  - c\n- d')).toBe('<ul><li>a<ul><li>b<pre><code>x</code></pre></li><li>c</li></ul></li><li>d</li></ul>')
})

it('Marks inside a link do not close emphasis around it',()=>{
  const link=(href: string,label: string)=>'<a href="'+href+'" target="_blank" rel="noopener noreferrer">'+label+'</a>'
  expect(renderMarkdown('_Get [build](https://e.test/release_) here_')).toBe('<p><em>Get '+link('https://e.test/release_','build')+' here</em></p>')
  expect(renderMarkdown('~~a [b](https://e.test/ "t~~") c~~')).toBe('<p><del>a '+link('https://e.test/','b')+' c</del></p>')
  expect(renderMarkdown('**a [b**](https://e.test/x) c**')).toBe('<p><strong>a '+link('https://e.test/x','b**')+' c</strong></p>')
})

it('Indented code keeps its lines',()=>{
  expect(renderMarkdown('Run:\n\n    npm ci\n      npm test\n\n    x\n\nThen')).toBe('<p>Run:</p><pre><code>npm ci\n  npm test\n\nx</code></pre><p>Then</p>')
  expect(renderMarkdown('# H\n\ta <b>\n\tc')).toBe('<h1>H</h1><pre><code>a &lt;b&gt;\nc</code></pre>')
  expect(renderMarkdown('- a\n\n      npm ci\n      npm test\n- b')).toBe('<ul><li>a<pre><code>npm ci\nnpm test</code></pre></li><li>b</li></ul>')
  expect(renderMarkdown('text\n    more')).toBe('<p>text more</p>')
  expect(hasMarkdown('Run\n\n    npm ci')).toBe(true)
})

it('Indented lines that look like a list are code after a blank line',()=>{
  expect(renderMarkdown('    - first\n    - second')).toBe('<pre><code>- first\n- second</code></pre>')
  expect(renderMarkdown('- a\n\n      1. x\n- b')).toBe('<ul><li>a<pre><code>1. x</code></pre></li><li>b</li></ul>')
  expect(renderMarkdown('Steps:\n    - a\n    - b')).toBe('<p>Steps:</p><ul><li>a</li><li>b</li></ul>')
  expect(renderMarkdown('- a\n\n    - b\n\n        - c')).toBe('<ul><li>a<ul><li>b<ul><li>c</li></ul></li></ul></li></ul>')
})

it('A slightly indented marker starts the next item',()=>{
  expect(renderMarkdown('1. First\n 1. Second\n1. Third')).toBe('<ol><li>First</li><li>Second</li><li>Third</li></ol>')
  expect(renderMarkdown('  - a\n - b\n\n- c')).toBe('<ul><li>a</li><li>b</li><li>c</li></ul>')
  expect(renderMarkdown('1. a\n   - x\n  2. b\n3. c')).toBe('<ol><li>a<ul><li>x</li></ul></li><li>b</li><li>c</li></ol>')
  expect(renderMarkdown('1. a\n  - b\n2. c')).toBe('<ol><li>a<ul><li>b</li></ul></li><li>c</li></ol>')
  expect(renderMarkdown('- a\n\t- b\n- c')).toBe('<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>')
})
