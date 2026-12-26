import { shanghaiDay } from '../features/life/model';

const digits='〇一二三四五六七八九';
function dayName(n:number) {
    if(n<10)return digits[n];
    return (n<20?'十':n===20?'二十':n<30?'廿':'三十')+(n%10?digits[n%10]:'');
}

export function StellarIntro({ title, subtitle }: { title?:string; subtitle?:string }) {
    return <header className="stellar-intro">
        <div>
            <h1>{title}</h1>
            {subtitle && <p>{subtitle}</p>}
        </div>
        <img className="stellar-art" src="/stellar-orbit.svg" alt="" width="960" height="320" />
    </header>;
}

export function StellarDate({ day=shanghaiDay() }: { day?:string }) {
    const [year,month,date]=day.split('-').map(Number);
    return <header className="stellar-date">
        <h1>{dayName(month)}月{dayName(date)}</h1>
        <time dateTime={day}>
            {String(year).split('').map(n=>digits[Number(n)]).join('')}年
            <span>星期{'日一二三四五六'[new Date(day+'T12:00:00Z').getUTCDay()]}</span>
        </time>
    </header>;
}
