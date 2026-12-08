import { strToU8, zipSync } from 'fflate';
import type { PrivateNote } from '../services/notes';

const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkg = 'http://schemas.openxmlformats.org/package/2006/relationships';
const xml = (value: string | number) => String(value)
    .replace(/_x[0-9a-f]{4}_/gi, match => '_x005F_' + match.slice(1))
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, c => '_x' + c.charCodeAt(0).toString(16).padStart(4,'0') + '_')
    .replace(/[&<>"'\r]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;','\r':'&#13;'}[c]!));

/** Lower than both Excel's per-cell character and line-feed limits. */
export function noteBodySegments(content: string) {
    const parts: string[] = [];
    let part = '';
    let lines = 0;
    for (const char of content) {
        if (part.length + char.length > 12000 || lines >= 200) { parts.push(part); part=''; lines=0; }
        part += char;
        if (char === '\n') lines++;
    }
    if (part || !parts.length) parts.push(part);
    return parts;
}

const sheetXml = (rows: (string|number)[][]) => `<worksheet xmlns="${ns}"><sheetData>${rows.map((row,index)=>
    `<row r="${index+1}">${row.map((value,column)=>
        `<c r="${String.fromCharCode(65+column)}${index+1}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`
    ).join('')}</row>`).join('')}</sheetData></worksheet>`;

const iso = (seconds:number) => new Date(seconds*1000).toISOString();

export function buildNotesWorkbook(rows: PrivateNote[], capturedAt: string) {
    const names = ['笔记','标签','长正文','附件清单','备份信息','文章草稿'];
    const headings = ['记录 ID','类型','标题','创建时间 UTC','更新时间 UTC','草稿','置顶','Markdown 正文','正文段数','旧链接别名','摘要'];
    const notes: (string|number)[][] = [headings];
    const articles: (string|number)[][] = [headings];
    const kinds = {diary:'日记',memo:'备忘录',article:'文章',essay:'随笔'};
    const tags: (string|number)[][] = [['记录 ID','标签']];
    const bodies: (string|number)[][] = [['记录 ID','段号','Markdown 正文']];
    const assets: (string|number)[][] = [['记录 ID','图片引用','原文件副本']];
    for (const row of rows) {
        const parts = noteBodySegments(row.content);
        const table = row.kind==='diary'||row.kind==='memo' ? notes : articles;
        table.push([row.id,kinds[row.kind],row.title??'',iso(row.created_at),iso(row.updated_at),row.draft?'是':'否',row.top?'是':'否',parts.length===1?parts[0]:'见长正文',parts.length,row.alias??'',row.summary]);
        if (parts.length>1) parts.forEach((part,index)=>bodies.push([row.id,index+1,part]));
        for (const name of JSON.parse(row.tags) as string[]) tags.push([row.id,name]);
        for (const match of row.content.matchAll(/!\[[^\]\r\n]*\]\(\s*<?([^\s)>]{1,4096})/g)) {
            assets.push([row.id,match[1],'仅引用']);
            if (assets.length>25000) throw new Error('Too many image references in note backup');
        }
    }
    const about = [['格式版本','2'],['快照时间 UTC', capturedAt],['记录数',rows.length],['范围','已同步的日记、备忘录和未发布的文章草稿'],['附件','清单记录可识别的内联 Markdown 图片，保留原正文引用']];
    const files: Record<string,Uint8Array> = {
        '[Content_Types].xml': strToU8(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${names.map((_,i)=>`<Override PartName="/xl/worksheets/sheet${i+1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`),
        '_rels/.rels': strToU8(`<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
        'xl/workbook.xml': strToU8(`<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets>${names.map((name,i)=>`<sheet name="${name}" sheetId="${i+1}" r:id="rId${i+1}"/>`).join('')}</sheets></workbook>`),
        'xl/_rels/workbook.xml.rels':strToU8(`<Relationships xmlns="${pkg}">${names.map((_,i)=>`<Relationship Id="rId${i+1}" Type="${rel}/worksheet" Target="worksheets/sheet${i+1}.xml"/>`).join('')}</Relationships>`),
    };
    [notes,tags,bodies,assets,about,articles].forEach((table,index)=>{files[`xl/worksheets/sheet${index+1}.xml`]=strToU8(sheetXml(table));});
    return zipSync(files, {level: 1,mtime:new Date('2000-01-01T00:00:00Z')});
}
