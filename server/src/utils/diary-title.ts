export function diaryTitle(day:string){
    const date=new Date(day+'T00:00:00Z');
    if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==day)return '';
    const weekday=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][date.getUTCDay()];
    return 'op.'+day.slice(2,4)+' vol.'+day.slice(5,7)+' pp.'+day.slice(8)+' '+weekday+'.';
}

export function retitleDiary<T extends {day:string;kind:string;title:string}>(form:T,next:Partial<Pick<T,'day'|'kind'>>){
    const result={...form,...next};
    if(!form.title.trim()||(form.kind==='diary'&&form.title===diaryTitle(form.day))){
        result.title=result.kind==='diary'?diaryTitle(result.day):'';
    }
    return result;
}
