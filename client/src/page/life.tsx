import { useContext } from 'react';
import { getCookie } from 'typescript-cookie';
import { accountIdFromToken } from '../data/local-first';
import { ProfileContext } from '../state/profile';
import { CalendarView } from '../features/life/calendar';
import { HabitView } from '../features/life/habits';
import { LifeDenied } from '../features/life/layout';
import { mayAccessLife, type LifeSection } from '../features/life/model';
import { LifeOverview } from '../features/life/overview';
import { TodoView } from '../features/life/todos';
import { PomodoroView } from '../features/life/pomodoro';
import { RssView } from '../features/life/rss';
import { LifeReportsView } from '../features/life/reports';
import { LifeCheckinView } from '../features/life/check-in';
import { NotesPage } from './notes';
import { FocusHistory } from '../features/life/focus-history';
import { LifeWorkspaceTabs } from '../features/life/workspace';

export function PrivateLifePage({ section }: { section: LifeSection }) {
  const profile = useContext(ProfileContext);
  if (!profile || !mayAccessLife(profile.role) || profile.id !== accountIdFromToken(getCookie('token'))) return <LifeDenied />;
  return <LifeSectionPage key={profile.id} section={section} canReport={profile.role==='owner'} />;
}

function LifeSectionPage({ section,canReport }: { section: LifeSection;canReport:boolean }) {
  if (section === 'life') return <LifeOverview />;
  if (section === 'reports') return <LifeReportsView />;
  if (section === 'plans') return <><LifeWorkspaceTabs section="plans" canReport={canReport} /><NotesPage view="memo" isPlans /></>;
  if (section === 'focus-history') return <FocusHistory />;
  if (section === 'check-in') return <LifeCheckinView />;
  if (section === 'todos') return <TodoView />;
  if (section === 'habits') return <HabitView />;
  if (section === 'calendar' || section === 'year') return <CalendarView year={section === 'year'} />;
  if (section === 'pomodoro') return <PomodoroView />;
  return <RssView />;
}
