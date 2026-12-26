import { useEffect, useState } from 'react';

/** A successful registration alone does not mean the writing modules are available. */
export function OfflineReady() {
    const [message, setMessage] = useState('');
    useEffect(() => {
        if (!import.meta.env.PROD) return;
        const unavailable = '离线编辑尚未就绪，请联网打开一次笔记后再离线使用。';
        if (!('serviceWorker' in navigator)) {
            setMessage('当前浏览器不支持离线打开笔记。');
            return;
        }
        const worker = navigator.serviceWorker;
        let channel: MessageChannel | undefined;
        let timer: number;
        const check = () => {
            channel?.port1.close();
            clearTimeout(timer);
            if (!worker.controller) setMessage(navigator.onLine ? '正在准备离线编辑，请稍候再断网。' : unavailable);
            timer = window.setTimeout(() => setMessage(unavailable), 12000);
            if (!worker.controller) return;
            channel = new MessageChannel();
            channel.port1.onmessage = ({data}) => {
                clearTimeout(timer);
                setMessage(data === true ? '' : unavailable);
            };
            worker.controller.postMessage('writing-ready', [channel.port2]);
        };
        check();
        worker.addEventListener('controllerchange', check);
        window.addEventListener('offline', check);
        return () => {
            worker.removeEventListener('controllerchange', check);
            window.removeEventListener('offline', check);
            clearTimeout(timer);
            channel?.port1.close();
        };
    }, []);
    return message ? <p className="workspace-muted" role="status">{message}</p> : null;
}
