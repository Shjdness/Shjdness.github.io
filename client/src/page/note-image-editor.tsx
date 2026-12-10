import {forwardRef,useEffect,useImperativeHandle,useRef,useState} from 'react';
import {Compartment,EditorState,RangeSet,type Range} from '@codemirror/state';
import {Decoration,EditorView,keymap,ViewPlugin,WidgetType,type DecorationSet,type ViewUpdate} from '@codemirror/view';
import {markdown} from '@codemirror/lang-markdown';
import {syntaxTree} from '@codemirror/language';
import {defaultKeymap,history,historyKeymap} from '@codemirror/commands';
import {loadNoteImage} from './note-media';

export type ImageInEditor={src:string;alt:string;from:number;to:number};
export type PictureEditorHandle={selection:()=>{start:number;end:number};focus:()=>void;select:(start:number,end:number)=>void};
type Props={value:string;owner:number;token:string;source:boolean;disabled:boolean;onChange:(value:string)=>void;
    onFile:(file:File)=>void;onUrl:(url:string)=>void;onImage:(image:ImageInEditor)=>void};

class ImageWidget extends WidgetType {
    private controller?:AbortController;
    private temporary?:string;
    constructor(readonly image:ImageInEditor,readonly owner:number,readonly token:string,readonly open:(image:ImageInEditor)=>void){super();}
    eq(other:ImageWidget){return this.image.src===other.image.src&&this.image.alt===other.image.alt&&this.image.from===other.image.from&&this.image.to===other.image.to;}
    toDOM(){
        const button=document.createElement('button');button.type='button';button.className='note-picture-widget';
        button.setAttribute('aria-label','图片选项：'+(this.image.alt||'未命名图片'));
        const label=document.createElement('span');label.textContent=this.image.alt||'图片';
        button.append(label);button.addEventListener('click',()=>this.open(this.image));
        const controller=new AbortController();this.controller=controller;
        void loadNoteImage(this.image.src,this.owner,this.token,true,controller.signal).then(result=>{
            if(controller.signal.aborted){if(result.temporary&&result.url)URL.revokeObjectURL(result.url);return;}
            if(!result.url){label.textContent=(this.image.alt||'图片')+' · 暂不可用';return;}
            if(result.temporary)this.temporary=result.url;
            const img=document.createElement('img');img.alt=this.image.alt;img.decoding='async';img.referrerPolicy='no-referrer';
            img.addEventListener('error',()=>{img.remove();label.textContent=(this.image.alt||'图片')+' · 暂不可用';},{once:true});
            img.src=result.url;button.prepend(img);
        }).catch(()=>{if(!controller.signal.aborted)label.textContent=(this.image.alt||'图片')+' · 暂不可用';});
        return button;
    }
    ignoreEvent(){return true;}
    destroy(){this.controller?.abort();if(this.temporary)URL.revokeObjectURL(this.temporary);}
}

function pictureExtension(props:React.MutableRefObject<Props>) {
    const decorate=(view:EditorView)=>{
        const ranges:Range<Decoration>[]=[];
        for(const {from,to} of view.visibleRanges)syntaxTree(view.state).iterate({from,to,enter(node){
            if(node.name!=='Image')return;
            const url=node.node.getChild('URL');
            if(!url)return false;
            const src=view.state.sliceDoc(url.from,url.to).replace(/^<|>$/g,'');
            const markup=view.state.sliceDoc(node.from,node.to);
            const alt=/^!\[([^\]]*)\]/.exec(markup)?.[1]??'';
            const image={src,alt,from:node.from,to:node.to};
            const widget=new ImageWidget(image,props.current.owner,props.current.token,value=>props.current.onImage(value));
            ranges.push(Decoration.replace({widget}).range(node.from,node.to));
            return false;
        }});
        return RangeSet.of(ranges,true);
    };
    const plugin=ViewPlugin.fromClass(class {
        decorations:DecorationSet;
        constructor(view:EditorView){this.decorations=decorate(view);}
        update(update:ViewUpdate){
            if(update.docChanged||update.viewportChanged||syntaxTree(update.startState)!==syntaxTree(update.state))this.decorations=decorate(update.view);
        }
    },{decorations:value=>value.decorations});
    return [plugin,EditorView.atomicRanges.of(view=>view.plugin(plugin)?.decorations??Decoration.none)];
}

export const PictureEditor=forwardRef<PictureEditorHandle,Props>(function PictureEditor(props,ref){
    const host=useRef<HTMLDivElement>(null),editor=useRef<EditorView>(),latest=useRef(props);
    const presentation=useRef(new Compartment()),editable=useRef(new Compartment());
    const [images]=useState(()=>pictureExtension(latest));
    const externalChange=useRef(false);
    latest.current=props;
    useImperativeHandle(ref,()=>({
        selection(){const range=editor.current?.state.selection.main;return {start:range?.from??latest.current.value.length,end:range?.to??latest.current.value.length};},
        focus(){editor.current?.focus();},
        select(start,end){const view=editor.current;if(!view)return;const length=view.state.doc.length;
            view.dispatch({selection:{anchor:Math.min(start,length),head:Math.min(end,length)},scrollIntoView:true});},
    }),[]);
    useEffect(()=>{
        if(!host.current)return;
        const handleFile=(transfer:DataTransfer|null)=>{
            const file=Array.from(transfer?.files??[]).find(item=>item.type.startsWith('image/'));
            if(file&&!latest.current.disabled){latest.current.onFile(file);return true;}
            return false;
        };
        const view=new EditorView({parent:host.current,state:EditorState.create({doc:latest.current.value,extensions:[
            markdown(),history(),keymap.of([...defaultKeymap,...historyKeymap]),EditorView.lineWrapping,
            EditorView.contentAttributes.of({'aria-label':'正文','aria-multiline':'true'}),
            presentation.current.of(latest.current.source?[]:images),editable.current.of(EditorState.readOnly.of(latest.current.disabled)),
            EditorState.transactionFilter.of(tr=>tr.newDoc.length>1_000_000?[]:tr),
            EditorView.updateListener.of(update=>{if(update.docChanged&&!externalChange.current)latest.current.onChange(update.state.doc.toString());}),
            EditorView.domEventHandlers({
                paste(event){
                    if(handleFile(event.clipboardData))return true;
                    const text=event.clipboardData?.getData('text/plain').trim();
                    if(!latest.current.disabled&&text&&/^https:\/\/[^\s]+\.(?:png|jpe?g|gif|webp|avif)(?:[?#][^\s]*)?$/i.test(text)){
                        latest.current.onUrl(text);return true;
                    }
                    return false;
                },
                drop(event,view){
                    if(!latest.current.disabled&&Array.from(event.dataTransfer?.files??[]).some(file=>file.type.startsWith('image/'))){
                        const pos=view.posAtCoords({x:event.clientX,y:event.clientY});
                        if(pos!==null)view.dispatch({selection:{anchor:pos}});
                        return handleFile(event.dataTransfer);
                    }
                    return false;
                },
            }),
        ]})});
        editor.current=view;
        return ()=>{view.destroy();editor.current=undefined;};
    },[]);
    useEffect(()=>{editor.current?.dispatch({effects:presentation.current.reconfigure(props.source?[]:images)});},[props.source,images]);
    useEffect(()=>{editor.current?.dispatch({effects:editable.current.reconfigure(EditorState.readOnly.of(props.disabled))});},[props.disabled]);
    useEffect(()=>{
        const view=editor.current;
        if(!view||view.state.doc.toString()===props.value)return;
        const previous=view.state.doc.toString();
        let start=0,end=previous.length,nextEnd=props.value.length;
        while(start<end&&start<nextEnd&&previous[start]===props.value[start])start++;
        while(end>start&&nextEnd>start&&previous[end-1]===props.value[nextEnd-1]){end--;nextEnd--;}
        externalChange.current=true;
        view.dispatch({changes:{from:start,to:end,insert:props.value.slice(start,nextEnd)}});
        externalChange.current=false;
    },[props.value]);
    return <div className="note-picture-editor" ref={host}/>;
});
