import Lightbox, { type SlideImage } from 'yet-another-react-lightbox';
import Counter from 'yet-another-react-lightbox/plugins/counter';
import Download from 'yet-another-react-lightbox/plugins/download';
import Zoom from 'yet-another-react-lightbox/plugins/zoom';
import 'yet-another-react-lightbox/styles.css';

export default function PictureView({index, slides, close, gallery}: {
    index:number; slides?:SlideImage[]; close:()=>void; gallery?:boolean;
}) {
    return <Lightbox open index={index} slides={slides} close={close}
        plugins={[Download, Zoom, Counter]} {...(gallery ? {
            carousel:{finite:true}, controller:{closeOnBackdropClick:true},
            animation:{fade:280,swipe:360}, zoom:{maxZoomPixelRatio:4,scrollToZoom:true}
        } : {})} />;
}
