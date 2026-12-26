import {hasMarkdown,renderMarkdown} from './markdown-render.js'

export function Markdown({text,className}:{text:string,className?:string}){
  return <div className={className?'markdown '+className:'markdown'}
    dangerouslySetInnerHTML={{__html:renderMarkdown(text)}}/>
}

export function MarkdownBody({text}:{text:string}){
  return hasMarkdown(text)?<Markdown text={text}/>:<p>{text}</p>
}
