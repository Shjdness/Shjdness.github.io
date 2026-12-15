import {getEnv} from '../utils/di';
import Elysia, { t } from "elysia";
import { setup } from "../setup";
import { ClientConfig, PublicCache, ServerConfig } from "../utils/cache";

export function ConfigService() {
    return new Elysia({ aot: false })
        .use(setup())
        .get('/site-avatar',async({set})=>{
            set.headers['Cache-Control']='no-store';
            const image=await getEnv().DB.prepare("SELECT value FROM info WHERE key='site-avatar:v1'").first<string>('value');
            return {image:image??null};
        })
        .post('/site-avatar',async({set,admin,body})=>{
            set.headers['Cache-Control']='private, no-store';
            if(!admin){set.status=403;return 'Forbidden';}
            const db=getEnv().DB;
            if(body.image===null){
                await db.prepare("DELETE FROM info WHERE key='site-avatar:v1'").run();
            }else{
                const base64=body.image.slice('data:image/jpeg;base64,'.length);
                let bytes='';
                try{bytes=atob(base64)}catch{/* invalid base64 */}
                if(!body.image.startsWith('data:image/jpeg;base64,')||bytes.length<16||bytes.length>96*1024||
                    !bytes.startsWith('\xff\xd8\xff')||!bytes.endsWith('\xff\xd9')||btoa(bytes)!==base64){
                    set.status=400;return 'Invalid avatar';
                }
                await db.prepare("INSERT INTO info(key,value) VALUES('site-avatar:v1',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(body.image).run();
            }
            return {saved:true};
        },{body:t.Object({image:t.Union([t.Null(),t.String({maxLength:131100})])})})
        .group('/config', (group) =>
            group
                .get('/:type', async ({ set, admin, params: { type } }) => {
                    if (type !== 'server' && type !== 'client') {
                        set.status = 400;
                        return 'Invalid type';
                    }
                    if (type === 'server' && !admin) {
                        set.status = 401;
                        return 'Unauthorized';
                    }
                    const config = type === 'server' ? ServerConfig() : ClientConfig();
                    const all = await config.all();
                    return Object.fromEntries(all);
                })
                .post('/:type', async ({ set, admin, body, params: { type } }) => {
                    if (type !== 'server' && type !== 'client') {
                        set.status = 400;
                        return 'Invalid type';
                    }
                    if (!admin) {
                        set.status = 401;
                        return 'Unauthorized';
                    }
                    const config = type === 'server' ? ServerConfig() : ClientConfig();
                    for (const key in body) {
                        await config.set(key, body[key], false);
                    }
                    await config.save();
                    return 'OK';
                }, {
                    body: t.Record(t.String(), t.Any())
                })
                .delete('/cache', async ({ set, admin }) => {
                    if (!admin) {
                        set.status = 401;
                        return 'Unauthorized';
                    }
                    await PublicCache().clear();
                    return 'OK';
                })
        )
}