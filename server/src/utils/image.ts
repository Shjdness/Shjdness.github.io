import {parser as markdownParser} from '@lezer/markdown';

export const LEGACY_IMAGE_ORIGIN='https://shjdbucket.shjdshy.cc';
export const IMAGE_ID_SOURCE='[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const IMAGE_ID=new RegExp(`^${IMAGE_ID_SOURCE}$`);
const managedPath=new RegExp(`^/media/(${IMAGE_ID_SOURCE})/?$`);
export const maxNoteImages=30;
export function managedImageId(src:string|undefined) {return managedPath.exec(src??'')?.[1];}

// Match the exact asset origin, preserving object names and signed URL syntax.
export function normalizeImageUrl(source:string|undefined,assetOrigin?:string,legacyOrigin=LEGACY_IMAGE_ORIGIN) {
    if(!source||source.length>2048||/[\u0000-\u001f\u007f\\]/.test(source))return;
    try {
        if(source.startsWith('/')&&!source.startsWith('//')) {
            const path=new URL(source,'https://relative.invalid').pathname;
            return /^\/(?:notes(?:-backups)?|blog\/notes|life|private-media|storage|note-files)(?:\/|$)/.test(path)?undefined:source;
        }
        const url=new URL(source);
        if((url.protocol!=='https:'&&url.protocol!=='http:')||url.username||url.password)return;
        return url.origin===legacyOrigin&&assetOrigin?.startsWith('https:')?assetOrigin.replace(/\/$/,'')+url.pathname+url.search+url.hash:source;
    }catch{return;}
}

const imageSyntax=/!\[[^\]\r\n]{0,4096}\]\((?:<([^<>\r\n]{1,2048})>|([^\s)>]{1,2048}))(?:\s+["'][^"']{0,2048}["'])?\)|<img\b[^>\r\n]{0,4096}?\bsrc=["']([^"']{1,2048})["'][^>\r\n]{0,4096}>/gi;
const coverMarker=/^<!-- cover: ([^\s<>]{1,2048}) -->\r?\n?/;

export function setArticleCover(content:string,src:string) {
    const source=normalizeImageUrl(src);
    if(!source||/[\s<>]/.test(source)||source.includes('-->'))return content;
    return `<!-- cover: ${source} -->\n${content.replace(coverMarker,'')}`;
}

export function extractImage(content:string,assetOrigin?:string) {
    const cover=normalizeImageUrl(coverMarker.exec(content)?.[1],assetOrigin);
    if(cover) {
        const images=publicGalleryImages(content,LEGACY_IMAGE_ORIGIN,assetOrigin);
        return images.includes(cover)?cover:images[0];
    }
    return publicGalleryImages(content,LEGACY_IMAGE_ORIGIN,assetOrigin,1)[0];
}

export function publicGalleryImages(content:string, legacyOrigin:string, assetOrigin?:string,limit=Infinity) {
    const images=new Set<string>();
    for(const match of content.matchAll(imageSyntax)) {
        const source=normalizeImageUrl(match[1]??match[2]??match[3],assetOrigin,legacyOrigin);
        if(source)images.add(source);
        if(images.size>=limit)break;
    }
    return [...images];
}

export function articleExcerpt(value:string,limit=140) {
    const cleaned=value.slice(0,8192)
        .replace(coverMarker,' ')
        .replace(imageSyntax,' ')
        .replace(/!\[[^\]\r\n]{0,4096}\](?:\([^\n]*|\[[^\]\n]*\])?/g,' ')
        .replace(/\[([^\]\n]{0,500})\]\([^\n)]{0,2048}\)/g,'$1')
        .replace(/<\/?[a-z][^>]{0,1000}>/gi,' ')
        .replace(/(?:^|\n)[ \t]*(?:#{1,6}|[-*>])[ \t]+/g,' ')
        .replace(/\s+/g,' ').trim();
    return cleaned.length>limit?cleaned.slice(0,limit).trimEnd()+'…':cleaned;
}

/** Only canonical paths in image syntax may grant public delivery. */
export function noteImageIds(content:string) {
    const ids=new Set<string>();
    if(!content.includes('/media/'))return [];
    markdownParser.parse(content).iterate({enter(node){
        if(ids.size>maxNoteImages)return false;
        if(node.name!=='Image')return;
        const url=node.node.getChild('URL');
        const id=url&&managedImageId(content.slice(url.from,url.to).replace(/^<|>$/g,''));
        if(id)ids.add(id);
        return false;
    }});
    return [...ids];
}
