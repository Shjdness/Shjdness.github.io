import {expect,it} from 'vitest';
import {articleExcerpt,extractImage,LEGACY_IMAGE_ORIGIN,normalizeImageUrl,noteImageIds,setArticleCover} from './image';

it('keeps legacy image object paths and removes image markup before excerpt truncation',()=>{
    const current='https://assets.example';
    const original=LEGACY_IMAGE_ORIGIN+'/images/%E5%A4%8F%E6%97%A5.png?v=1';
    expect(normalizeImageUrl(original,current)).toBe(current+'/images/%E5%A4%8F%E6%97%A5.png?v=1');
    expect(normalizeImageUrl('https://shjdbucket.shjdshy.cc.example/image.png',current)).toBe('https://shjdbucket.shjdshy.cc.example/image.png');
    expect(extractImage(`![夏日](${original})`,current)).toBe(current+'/images/%E5%A4%8F%E6%97%A5.png?v=1');
    expect(articleExcerpt(`## 复活庆祝\n![夏日](${original})\n[正文](https://example.org)`,12)).toBe('复活庆祝 正文');
    expect(articleExcerpt('复活庆祝 ![夏日](https://pub-6b7d')).toBe('复活庆祝');
});

it('approves actual Markdown media only and selects an existing cover',()=>{
    const id='de180568-8e3a-4e34-9b13-b579931bd217',path='/media/'+id;
    const example=`[link](${path})\n\n\`![sample](${path})\`\n\n<!-- ![hidden](${path}) -->`;
    const content=`![首图](https://example.org/a.png)\n\n![封面](<${path}>)`;
    expect(noteImageIds(example)).toEqual([]);
    expect(noteImageIds(content)).toEqual([id]);
    expect(extractImage(setArticleCover(content,path))).toBe(path);
    expect(extractImage(setArticleCover('![首图](https://example.org/a.png)',path))).toBe('https://example.org/a.png');
});
