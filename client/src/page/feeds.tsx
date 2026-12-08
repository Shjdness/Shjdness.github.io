import { useEffect, useState } from 'react';
import { Helmet } from 'react-helmet';
import { Link, Redirect, useSearch } from 'wouter';
import { useTranslation } from 'react-i18next';
import { FeedCard } from '../components/feed_card';
import { Waiting } from '../components/loading';
import { client } from '../main';
import { headersWithAuth } from '../utils/auth';
import { siteName } from '../utils/constants';
import { tryInt } from '../utils/int';

export function FeedsPage() {
    const query = new URLSearchParams(useSearch());
    if (query.get('type') === 'draft') return <Redirect to="/blog/notes/article-drafts" />;
    return <ArticleList page={tryInt(1, query.get('page'))} limit={tryInt(10, query.get('limit'), process.env.PAGE_SIZE)} />;
}

function ArticleList({ page, limit }: {page:number;limit:number}) {
    const { t } = useTranslation();
    const [status, setStatus] = useState<'loading'|'idle'>('loading');
    const [feeds, setFeeds] = useState({ size:0, data:[] as any[], hasNext:false });
    useEffect(() => {
        let active = true;
        setStatus('loading');
        void client.feed.get({ query:{ page, limit, type:'normal', contentType:'normal' }, headers:headersWithAuth() })
            .then(({ data }) => {
                if (active && data && typeof data !== 'string') setFeeds(data);
            })
            .catch(() => undefined)
            .finally(() => { if (active) setStatus('idle'); });
        return () => { active = false; };
    }, [page, limit]);
    return <>
        <Helmet>
            <title>{`${t('article.title')} - ${process.env.NAME}`}</title>
            <meta property="og:site_name" content={siteName} />
            <meta property="og:title" content={t('article.title')} />
            <meta property="og:image" content={process.env.AVATAR} />
            <meta property="og:type" content="article" />
            <meta property="og:url" content={document.URL} />
        </Helmet>
        <Waiting for={feeds.size > 0 || status === 'idle'}>
            <main className="mb-8">
                <section className="article-library-content">
                    <div className="wauto text-start text-black dark:text-white py-4 text-4xl font-bold">
                        <p>{t('article.title')}</p>
                        <details className="article-archive-links text-sm font-normal mt-4">
                            <summary>归档</summary>
                            <Link href="/blog/timeline">按年份和标签浏览</Link>
                            <Link href="/blog/gallery">影集</Link>
                        </details>
                        <p className="text-sm mt-4 text-neutral-500 font-normal">
                            {t('article.total$count', { count:feeds.size })}
                        </p>
                    </div>
                    <Waiting for={status === 'idle'}>
                        <div className="wauto flex flex-col ani-show">
                            {feeds.data.map(({ id, ...feed }) => <FeedCard key={id} id={id} {...feed} />)}
                        </div>
                        <div className="wauto flex flex-row items-center mt-4 ani-show">
                            {page > 1 && <Link href={`/blog/articles?page=${page - 1}&limit=${limit}`}
                                className="text-sm font-normal rounded-full px-4 py-2 text-white bg-theme">{t('previous')}</Link>}
                            <div className="flex-1" />
                            {feeds.hasNext && <Link href={`/blog/articles?page=${page + 1}&limit=${limit}`}
                                className="text-sm font-normal rounded-full px-4 py-2 text-white bg-theme">{t('next')}</Link>}
                        </div>
                    </Waiting>
                </section>
            </main>
        </Waiting>
    </>;
}
