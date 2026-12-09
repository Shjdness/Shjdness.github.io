import { Link } from 'wouter';
import type { LifeSection } from './model';
import '../../styles/workspaces.css';

export type LifeArea='today'|'plan'|'review'|'rss';
export function lifeArea(section:LifeSection):LifeArea {
    if(section==='todos'||section==='calendar'||section==='plans')return 'plan';
    if(section==='reports'||section==='year'||section==='focus-history')return 'review';
    return section==='rss'?'rss':'today';
}

type Item={section:LifeSection;label:string;href:string};
const plans:Item[]=[
    {section:'todos',label:'清单',href:'/life/todos'},
    {section:'calendar',label:'日历',href:'/life/calendar'},
    {section:'plans',label:'周期',href:'/life/plans'},
];
const review:Item[]=[
    {section:'reports',label:'日报与周报',href:'/life/reports'},
    {section:'year',label:'年度活动',href:'/life/year'},
    {section:'focus-history',label:'专注历史',href:'/life/focus-history'},
];

export function LifeWorkspaceTabs({section,canReport}:{section:LifeSection;canReport:boolean}) {
    const area=lifeArea(section);
    const items=area==='plan'?plans:area==='review'?review.filter(item=>item.section!=='reports'||canReport):[];
    if(!items.length)return null;
    return <nav className="workspace-tabs life-workspace-tabs" aria-label={area==='plan'?'计划视图':'回顾视图'}>
        {items.map(item=><Link key={item.section} href={item.href} aria-current={item.section===section?'page':undefined}>{item.label}</Link>)}
    </nav>;
}
