export const planCollection='周期计划';
export const planTags={month:'月度计划',quarter:'季度计划'} as const;
export type Period='month'|'quarter';
export type PlanWindow={period:Period;start:string;end:string};
const validDay=(value:unknown):value is string=>{
    if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
    const date=new Date(value+'T00:00:00Z');
    return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;
};
export function currentWindow(period:Period,day:string):PlanWindow {
    const date=new Date(day+'T00:00:00Z'),year=date.getUTCFullYear();
    const start=period==='quarter'?Math.floor(date.getUTCMonth()/3)*3:date.getUTCMonth();
    return {period,start:new Date(Date.UTC(year,start,1)).toISOString().slice(0,10),
        end:new Date(Date.UTC(year,start+(period==='quarter'?3:1),0)).toISOString().slice(0,10)};
}
export function readWindow(summary?:string):PlanWindow|undefined {
    if(!summary)return;
    try {
        const {period,start,end}=JSON.parse(summary) as PlanWindow;
        if((period==='month'||period==='quarter')&&validDay(start)&&validDay(end))return {period,start,end};
    } catch { /* Ordinary notes may have a plain-text summary. */ }
}
export const planBody='## 周期目标\n\n## 当前里程碑\n- [ ] \n\n## 下一步\n\n## 成果证据\n\n## 周期复盘\n';
export const icPlanBody=`## 周期目标
选定一个 IC 电路模块，月底留下可复跑的原理图、测试台、规格对照和关键波形。

## 当前里程碑
- [ ] 12 月 8–13 日：界定电路范围，确认规格与测试条件，保存标称工作点。
- [ ] 12 月 14–20 日：围绕一个主要问题修改电路，保留同条件的前后对照。
- [ ] 12 月 21–27 日：补关键条件验证，记录通过项与差距。
- [ ] 12 月 28–31 日：复跑已保存状态，整理结果和下一阶段决策。

## 下一步
选定本月只推进的一块电路，列出已知规格、尚未确认的测量条件与第一项仿真。

## 成果证据

## 周期复盘
`;
export function milestones(content:string) {
    const section=content.split(/^## 当前里程碑[ \t]*\r?$/m)[1]?.split(/^## /m)[0]??'';
    const items=[...section.matchAll(/^[ \t]*[-*] \[([ xX])\][ \t]+\S/gm)];
    return {done:items.filter(match=>match[1]!==' ').length,total:items.length};
}
export function nextAction(content:string) {
    return content.match(/^## 下一步[ \t]*\r?\n\s*([^#\r\n][^\r\n]*)/m)?.[1]?.trim().replace(/^[-*] +/,'').slice(0,240);
}
