import {useEffect,useRef} from 'react';
import {Markdown} from '../components/markdown';

export default function NoteMarkdown({content,owner,token}:{content:string;owner:number;token:string}) {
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
    return <div ref={host}><Markdown content={content} owner={owner} token={token} /></div>;
}
