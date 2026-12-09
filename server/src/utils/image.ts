export function extractImage(content: string) {
    const img_reg = /!\[.*?\]\((.*?)\)/;
    const img_match = img_reg.exec(content);
    let avatar: string | undefined = undefined;
    if (img_match) {
        avatar = img_match[1];
    }
    return avatar;
}

export function publicGalleryImages(content:string, legacyOrigin:string, assetOrigin?:string) {
    const images=new Set<string>();
    const candidates=/!\[[^\]\r\n]{0,4096}\]\(<?([^\s)>]{1,2048})>?(?:\s+["'][^"']{0,2048}["'])?\)|<img\b[^>\r\n]{0,4096}?\bsrc=["']([^"']{1,2048})["'][^>\r\n]{0,4096}>/gi;
    for(const match of content.matchAll(candidates)) {
        const source=match[1]??match[2];
        if(!source||source.length>2048||/[\u0000-\u001f\u007f\\]/.test(source))continue;
        if(source.startsWith('/')&&!source.startsWith('//')) {
            const path=new URL(source,'https://relative.invalid').pathname;
            if(!/^\/(?:notes(?:-backups)?|blog\/notes|life|private-media|storage)(?:\/|$)/.test(path))images.add(source);
            continue;
        }
        try {
            const url=new URL(source);
            if((url.protocol!=='https:'&&url.protocol!=='http:')||url.username||url.password)continue;
            images.add(url.origin===legacyOrigin&&assetOrigin?assetOrigin+url.pathname+url.search+url.hash:source);
        } catch { /* Only public web image references belong in the gallery. */ }
    }
    return [...images];
}
