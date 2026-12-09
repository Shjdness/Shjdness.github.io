import { useContext } from 'react';
import { Link } from 'wouter';
import { getCookie } from 'typescript-cookie';
import { accountIdFromToken } from '../data/local-first';
import { ProfileContext } from '../state/profile';
import { CalendarView } from '../features/life/calendar';
import { HabitView } from '../features/life/habits';
import { LifeDenied } from '../features/life/layout';
import { mayAccessLife, type LifeSection } from '../features/life/model';
import { TodoView } from '../features/life/todos';
import { PomodoroView } from '../features/life/pomodoro';
import { RssView } from '../features/life/rss';
import { CheckinArchive,LifeData,ReportArchive } from '../features/life/archive';
import { NotesPage } from './notes';

export function PrivateLifePage({ section }: { section: LifeSection }) {
  const profile = useContext(ProfileContext);
  if (!profile || !mayAccessLife(profile.role) || profile.id !== accountIdFromToken(getCookie('token'))) return <LifeDenied />;
  return <LifeSectionPage key={profile.id} section={section} owner={profile.id} canReadArchive={profile.role==='owner'} />;
}

function LifeSectionPage({section,owner,canReadArchive}:{section:LifeSection;owner:number;canReadArchive:boolean}) {
  if (section === 'reports') return canReadArchive?<ReportArchive owner={owner}/>:<LifeDenied/>;
  if (section === 'check-in') return canReadArchive?<CheckinArchive owner={owner}/>:<LifeDenied/>;
  if (section === 'data') return <LifeData owner={canReadArchive}/>;
  if (section === 'plans') return <><nav className="workspace-filters"><Link href="/life/calendar">返回日历</Link></nav><NotesPage view="memo" isPlans /></>;
  if (section === 'todos') return <TodoView />;
  if (section === 'habits') return <HabitView />;
  if (section === 'calendar') return <CalendarView />;
  if (section === 'pomodoro') return <PomodoroView />;
  return <RssView />;
}
