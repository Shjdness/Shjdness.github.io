import { Link } from "wouter";
import { useTranslation } from "react-i18next";
import { timeago } from "../utils/timeago";
import { HashTag } from "./hashtag";
import { useEffect, useRef, useState } from "react";
export function FeedCard({ id, title, avatar, draft, top, kind, summary, hashtags, createdAt, updatedAt, onDelete }:
    {
        id: string, avatar?: string,
        draft?: number, top?: number, kind?: string,
        title: string, summary: string,
        hashtags: { id: number, name: string }[],
        createdAt: Date, updatedAt: Date,
        onDelete?: (id: string) => void
    }) {
    const { t } = useTranslation()
    const cardRef = useRef<HTMLDivElement>(null)
    const [visible, setVisible] = useState(false)

    useEffect(() => {
        const card = cardRef.current
        if (!card) return

        if (!("IntersectionObserver" in window)) {
            setVisible(true)
            return
        }

        const observer = new IntersectionObserver(([entry]) => {
            setVisible(entry.isIntersecting)
        }, {
            threshold: 0.14,
            rootMargin: "0px 0px -6% 0px"
        })

        observer.observe(card)
        return () => observer.disconnect()
    }, [])

    return (
        <div ref={cardRef} className={`feed-scroll-card relative w-full ${visible ? "is-visible" : ""}`}>
            <Link href={draft === 1 ? `/blog/notes/article-drafts?id=${id}` : `/blog/feed/${id}`} target={draft === 1 ? undefined : "_blank"} className="glass-panel block w-full rounded-2xl bg-w my-2 p-6 duration-300 bg-button">
                {avatar &&
                    <div className="flex flex-row items-center mb-2 rounded-xl overflow-clip">
                        <img src={avatar} alt=""
                            className="object-cover object-center w-full max-h-96 hover:scale-105 translation duration-300" />
                    </div>}
                <h1 className="text-xl font-bold text-gray-700 dark:text-white text-pretty overflow-hidden">
                    {title}
                </h1>
                <p className="space-x-2">
                    <span className="text-gray-400 text-sm" title={new Date(createdAt).toLocaleString()}>
                        {createdAt === updatedAt ? timeago(createdAt) : t('feed_card.published$time', { time: timeago(createdAt) })}
                    </span>
                    {createdAt !== updatedAt &&
                        <span className="text-gray-400 text-sm" title={new Date(updatedAt).toLocaleString()}>
                            {t('feed_card.updated$time', { time: timeago(updatedAt) })}
                        </span>
                    }
                </p>
                <p className="space-x-2">
                    {draft === 1 && <span className="text-gray-400 text-sm">草稿</span>}
                    {draft !== 1 && kind === 'essay' && <span className="text-gray-400 text-sm">随笔</span>}
                    {draft !== 1 && kind === 'memo' && <span className="text-gray-400 text-sm">备忘录</span>}
                    {top === 1 && <span className="text-theme text-sm">
                        置顶
                    </span>}
                </p>
                <p className="text-pretty overflow-hidden dark:text-neutral-500">
                    {summary}
                </p>
                {hashtags.length > 0 &&
                    <div className="mt-2 flex flex-row flex-wrap justify-start gap-x-2">
                        {hashtags.map(({ name }, index) => (
                            <HashTag key={index} name={name} />
                        ))}
                    </div>
                }

            </Link>
            {draft === 1 && onDelete &&
                <button
                    type="button"
                    className="draft-card-delete"
                    aria-label="删除草稿"
                    title="删除草稿"
                    onClick={() => onDelete(String(id))}
                >
                    <i className="ri-delete-bin-line" />
                </button>}
        </div>
    )
}
