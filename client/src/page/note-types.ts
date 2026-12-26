import type {Kind} from './notes-form';
export type NoteSummary = { id:number; kind:Kind; title:string; excerpt:string; day:string; updatedAt:number; pinned:boolean; tags:string[];draft?:boolean };
export type Result = { notes:NoteSummary[]; next:string|null };
export const noteKindLabels: Record<Kind,string> = {diary:'日记',memo:'备忘录',article:'文章',essay:'随笔'};
