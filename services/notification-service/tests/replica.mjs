import pg from 'pg'
import {app} from '../src/controller.js'
import {repository} from '../src/repository.js'

// Disposable loopback replica. Accept only fixture identities sent by the parent test.
if (!process.send || !process.env.CU_TEST_PORT) throw Error('Fixture harness required')
const pool=new pg.Pool({
    host:'127.0.0.1',port:Number(process.env.CU_TEST_PORT),database:'cu13_disposable',
    user:'postgres',password:'fixture-only',options:'-c role=notification_app'
})
process.once('message',({a,b,group})=>{
    const listener=app({
        db:repository(pool),
        authenticate:async token=>({a,b})[token],
        authorize:async(id,n)=>id===a && group===n.group_id,
        interval:100
    }).listen(0,'127.0.0.1',()=>process.send(listener.address().port))
    process.once('disconnect',async()=>{
        listener.closeAllConnections()
        listener.close()
        await pool.end()
    })
})
