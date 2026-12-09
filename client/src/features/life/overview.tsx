import { useContext,useEffect,useState } from 'react';
import { Link } from 'wouter';
import { ProfileContext } from '../../state/profile';
import { usePomodoro } from '../../state/pomodoro';
import { DailyBasicsPlanner } from './daily-planner';
import { TodayHabits } from './habits';
import { LifeBackupButton } from './backup';
import { LifeLayout } from './layout';
import { shanghaiDay } from './model';
import { TodoBoard } from './todos';

export function LifeOverview() {
    const profile=useContext(ProfileContext);
    const {timer,running,clock}=usePomodoro();
    const [day,setDay]=useState(shanghaiDay);
    useEffect(()=>{
        const refresh=()=>setDay(shanghaiDay());
        const interval=window.setInterval(refresh,60000);
        document.addEventListener('visibilitychange',refresh);
        return ()=>{window.clearInterval(interval);document.removeEventListener('visibilitychange',refresh);};
    },[]);
    return <LifeLayout section="life" title="今天">
        <div className="life-today-date"><time dateTime={day}>{new Date(day+'T12:00:00+08:00').toLocaleDateString('zh-CN',
            {timeZone:'Asia/Shanghai',month:'long',day:'numeric',weekday:'long'})}</time>
            {profile?.role==='owner'&&<Link href="/life/check-in">记录今天</Link>}
        </div>
        <div className="life-today-grid">
            <div>
                <DailyBasicsPlanner />
                <section className="life-today-block">
                    <header><h2>临期待办</h2><Link href="/life/todos">全部待办</Link></header>
                    <TodoBoard />
                </section>
            </div>
            <aside aria-label="今天的习惯和专注">
                <TodayHabits date={day} />
                <section className="life-today-block life-today-focus">
                    <header><h2>专注</h2><Link href="/life/pomodoro">{running?'打开计时':'打开番茄钟'}</Link></header>
                    <div><strong>{running||timer.startedAt?clock:'待开始'}</strong>{timer.taskName.trim()&&<span>{timer.taskName}</span>}</div>
                    <Link href="/life/focus-history">专注历史</Link>
                </section>
            </aside>
        </div>
        <details id="life-data" className="workspace-details"><summary>数据备份</summary><LifeBackupButton /></details>
    </LifeLayout>;
}
