import {noteFiles,type NoteFileMatch} from '../../../server/src/utils/note-file';
import {formatFileBytes} from './note-files';
import {useCallback,useEffect,useMemo,useRef} from 'react';
import {Markdown} from '../components/markdown';

export default function NoteMarkdown({content,owner,token,onFile}:{content:string;owner:number;token:string;onFile?:(ref:NoteFileMatch)=>void}) {
    const refs=useMemo(()=>new Map(noteFiles(content).map(ref=>['/note-files/'+ref.id,ref])),[content]);
    const links=useRef({refs,onFile});links.current={refs,onFile};
    const renderFile=useCallback((url:string)=>{
        const file=links.current.refs.get(url);
        if(!file||!links.current.onFile)return '私人附件';
        return <button type="button" data-note-file={file.id} className="note-file-widget" onClick={()=>links.current.onFile?.(file)}>
            <span>{file.name}</span><small>{formatFileBytes(file.bytes)}</small>
        </button>;
    },[]);
    const host=useRef<HTMLDivElement>(null);
    useEffect(()=>{
        const nodes=host.current?.querySelectorAll<HTMLElement>('pre.mermaid_default,pre.mermaid_dark');
        if (!nodes?.length) return;
        let cancelled=false;
        void import('mermaid').then(async({default:mermaid})=>{
            if(cancelled)return;
            mermaid.initialize({startOnLoad:false,securityLevel:'strict'});
            await mermaid.run({nodes,suppressErrors:true});
        }).catch(()=>undefined);
        return ()=>{cancelled=true;};
    },[content]);
    return <div ref={host}><Markdown content={content} owner={owner} token={token} renderFile={renderFile} /></div>;
}
