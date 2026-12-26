import { lazy, Suspense } from 'react';
import type { ComponentProps } from 'react';

const PictureView = lazy(() => import('./picture-view').catch(() => ({
  default: ({close}: {close:()=>void}) => <button onClick={close} type="button">大图暂时无法打开，返回正文</button>
})));

export function PictureDialog(props:ComponentProps<typeof import('./picture-view').default>) {
    if (props.index < 0) return null;
    return <Suspense fallback={<button type="button" onClick={props.close}>正在打开大图，取消</button>}>
        <PictureView {...props} />
    </Suspense>;
}
