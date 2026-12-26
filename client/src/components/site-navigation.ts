import { useContext } from 'react';
import { getCookie } from 'typescript-cookie';
import { accountIdFromToken } from '../data/local-first';
import { mayAccessLife } from '../features/life/model';
import { articleFilters, articleLink, articlePath, articleView } from '../page/blog-library';
import { ProfileContext, type Profile } from '../state/profile';
import { writingAccountId } from '../utils/writing-access';
import routes from '../site-routes.json';

type Section = { title: string; href: string; selected?: boolean };
type Space = Section & { description: string; sections: Section[] };
const notesPath = routes.notes;

export function backupLink(path: string, query: URLSearchParams, open: boolean) {
    const next = new URLSearchParams(query);
    if (open) next.set('panel', 'backup');
    else next.delete('panel');
    return path + (next.size ? '?' + next : '');
}

export function siteNavigation(location: string, search: string, profile?: Profile, token?: string) {
    const path = location.replace(/\/+$/, '');
    const canWrite = writingAccountId(profile, token) !== null;
    const canUseLife = profile && profile.id === accountIdFromToken(token) && mayAccessLife(profile.role);
    const inNotes = path === notesPath || path.startsWith(notesPath + '/');
    const query = new URLSearchParams(search);
    // Keep article filters across views, but never carry private query parameters into Blog.
    const libraryQuery = path === articlePath ? query : new URLSearchParams();
    const { tags } = articleFilters(libraryQuery);
    const view = articleView(libraryQuery);
    const articles: Section[] = (['latest', 'archive', 'gallery'] as const).map(key => ({
        title: { latest: '最新', archive: '归档', gallery: '影集' }[key],
        selected: key === view,
        href: articleLink(libraryQuery, {
            view: key === 'latest' ? undefined : key, page: undefined,
            tag: key === 'archive' ? tags : tags.slice(0, 1)
        })
    }));
    if (canWrite) articles.push({ title: '写文章 ↗', href: routes.manuscripts + '?id=new' });
    const spaces: Space[] = [{
        title: 'Blog', description: '公开阅读', href: articlePath,
        selected: path.startsWith(routes.blog + '/') && !inNotes, sections: articles
    }];
    if (canUseLife) {
        const current = [routes.reports, routes.checkIn].includes(path) ? routes.data : path;
        const life = [
            [routes.todos, '待办'], [routes.calendar, '日历'], [routes.habits, '习惯'],
            [routes.plans, '计划'], [routes.rss, 'RSS'], [routes.data, '数据']
        ];
        spaces.push({
            title: 'Life', description: '日常安排', href: routes.todos, selected: path.startsWith(routes.life + '/'),
            sections: life.filter(([href]) => href !== routes.plans || canWrite)
                .map(([href, title]) => ({ title, href, selected: href === current }))
        });
    }
    if (canWrite) {
        const backup = profile?.role === 'owner' && query.get('panel') === 'backup';
        const sections: Section[] = [[notesPath, '全部'], [routes.diary, '日记'], [routes.memo, '备忘录'], [routes.manuscripts, '文稿']]
            .map(([href, title]) => ({ title, href, selected: !backup && path === href }));
        if (profile?.role === 'owner') sections.push({
            title: '云备份', selected: backup,
            href: inNotes ? backupLink(path, query, true) : notesPath + '?panel=backup'
        });
        spaces.push({ title: '笔记', description: '记录与写作', href: notesPath, selected: inNotes, sections });
    }
    return spaces;
}

export function useSiteNavigation(location = '/', search = '') {
    return siteNavigation(location, search, useContext(ProfileContext), getCookie('token'));
}
