import express from 'express'
import helmet from 'helmet'
import cors from 'cors'
import {check,visible,preferences,updatePrefs,register,revoke} from './repository.js'
import {normalizeUuid as uuid,ALLOWED_CATEGORIES,AppError} from './utils/errors.js'
import {createHash} from 'node:crypto'
import {syncScoped} from './service.js'
import {tick} from './worker.js'

export function app({db,authenticate,authorize,origin=false,interval=3000,vault,delivery}){
    const api=express()
    api.use(helmet(),cors({origin}),express.json({limit:'16kb'}))
    api.get('/health',(_,res)=>res.json({ok:true}))
    const router=express.Router()
    api.use('/notifications',router)
    router.use(async(req,res,next)=>{
        res.set('Cache-Control','private, no-store')
        const token=/^Bearer (\S+)$/.exec(req.headers.authorization)?.[1]
        check(token,401)
        const id=await authenticate(token)
        check(id,401)
        req.id=uuid(id)
        req.feed=(q,user)=>visible(q,user,(recipient,row)=>authorize(recipient,row,token),
            authorize.batch && (rows=>authorize.batch(user,rows,token)),req.path!=='/')
        let initial=true
        req.run=async fn=>{
            if(!initial)check(await authenticate(token)===req.id,401)
            initial=false
            const active=await db.service(async q=>(await q('SELECT status FROM account_lifecycle_state WHERE user_id=$1',[req.id]))[0])
            check(!active||active.status==='ACTIVE',403)
            if(authorize.batch && fn===req.feed){
                await db.service(q=>syncScoped(q,req.id,token,authorize))
                if(delivery){
                    const verify=Object.assign((id,n)=>authorize(id,n,token),{offline:authorize.offline})
                    await tick(db,'jobs',{...delivery,userId:req.id,authorize:verify})
                }
            }
            return db.user(req.id,q=>fn(q,req.id))
        }
        next()
    })
    const count=rows=>rows.filter(n=>!n.is_read).length
    router.get('/',async(req,res)=>{
        const {category,cursor}=req.query,limit=Number(req.query.limit??25)
        check(Number.isInteger(limit)&&limit>=1&&limit<=100&&(!category||ALLOWED_CATEGORIES.has(category)))
        const all=await req.run(req.feed)
        const rows=all.filter(n=>!category||n.category===category)
        const pos=cursor?rows.findIndex(n=>n.id===uuid(cursor))+1:0
        check(!cursor||pos,400)
        const items=rows.slice(pos,pos+limit)
        res.json({items,unread:count(all),next:rows.length>pos+limit?items.at(-1).id:null})
    })
    router.get('/unread',async(req,res)=>res.json({unread:count(await req.run(req.feed))}))
    router.get('/stream',async(req,res)=>{
        let previous,timer
        res.type('text/event-stream')
        res.once('close',()=>clearTimeout(timer))
        async function poll(){
            const rows=await req.run(req.feed)
            if(res.destroyed)return
            const revision=createHash('sha256').update(rows.map(n=>n.id+Number(n.is_read)).join('')).digest('hex')
            res.write(previous===revision?': heartbeat\n\n':'data: '+JSON.stringify({revision,unread:count(rows)})+'\n\n')
            previous=revision
            timer=setTimeout(()=>poll().catch(()=>res.end()),interval)
            timer.unref()
        }
        await poll()
    })
    for(const op of ['read-all',':id/read',':id/archive']){
        router.post('/'+op,async(req,res)=>{
            const target=req.params.id?uuid(req.params.id):null
            const ids=await req.run(async(q,id)=>{
                const allowed=(await req.feed(q,id)).filter(n=>!target||target===n.id).map(n=>n.id)
                check(!target||allowed.length,404)
                const set=op.endsWith('archive')?'is_archived=true,archived_at=now()':'is_read=true,read_at=coalesce(read_at,now())'
                return q('UPDATE notifications SET '+set+' WHERE recipient_user_id=$1 AND id=ANY($2::uuid[]) RETURNING id',[id,allowed])
            })
            res.json({updated:ids.length})
        })
    }
    router.get('/preferences',async(req,res)=>res.json(await req.run(preferences)))
    router.patch('/preferences',async(req,res)=>res.json(await req.run((q,id)=>updatePrefs(q,id,req.body))))
    router.post('/subscriptions',async(req,res)=>res.json(await req.run((q,id)=>register(q,id,req.body,vault))))
    router.delete('/subscriptions/:id',async(req,res)=>{
        check((await req.run((q,id)=>revoke(q,id,uuid(req.params.id)))).length,404)
        res.sendStatus(204)
    })
    api.use((err,req,res,next)=>{
        if(res.headersSent)return next(err)
        res.status(err instanceof AppError?err.statusCode:err.type==='entity.parse.failed'?400:500).json({error:'Request failed'})
    })
    return api
}
