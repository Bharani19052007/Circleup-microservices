// Run from member-app with an isolated Chrome installation and a fresh CU_TEST_PORT.
import {createServer} from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import {createRequire} from 'node:module'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {app} from '../../../services/notification-service/src/controller.js'
import {repository} from '../../../services/notification-service/src/repository.js'
import {runMigrations} from '../../../services/notification-service/src/config/migrate.js'
import {submit} from '../../../services/notification-service/src/service.js'
import {tick} from '../../../services/notification-service/src/worker.js'
const require=createRequire(import.meta.url)
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core')
const pg=createRequire(new URL('../../../services/notification-service/package.json',import.meta.url))('pg')
if(!process.env.CU_TEST_PORT)throw Error('Disposable port required')
const cfg={host:'127.0.0.1',user:'postgres',password:'fixture-only',database:'cu13_disposable',port:Number(process.env.CU_TEST_PORT)}
const admin=new pg.Client(cfg)
await admin.connect()
cfg.database='cu1311_ui_'+process.pid
await admin.query('CREATE DATABASE '+cfg.database)
await admin.end()
const pool=new pg.Pool(cfg)
const runtime=new pg.Pool({...cfg,options:'-c role=notification_app'})
const db=repository(runtime)
const user=randomUUID(),group=randomUUID()
let active=true,api,web,browser
const authorize=async(id,row)=>active && id===user && row.group_id===group
try{
    const c=await pool.connect()
    try{await runMigrations(c)}finally{c.release()}
    for(const type of ['expense.created','payment.requested','messaging.new_message']){
        await db.service(q=>submit(q,{event_id:randomUUID(),source_service:type.split('.')[0]+'-service',
            event_type:type,resource_type:'expense',resource_id:randomUUID(),group_id:group,recipient_user_ids:[user],
            occurred_at:new Date().toISOString(),schema_version:'1.0'}))
        await tick(db,'events',{authorize})
    }
    api=app({db,authenticate:async token=>token==='synthetic' && active?user:null,authorize,interval:150,origin:true})
        .listen(0,'127.0.0.1')
    await once(api,'listening')
    process.env.VITE_NOTIFICATION_URL='http://127.0.0.1:'+api.address().port
    process.env.VITE_NOTIFICATION_VAPID_PUBLIC_KEY='denied-fixture'
    web=await createServer({configFile:false,envDir:false,plugins:[react(),tailwind(),{
        name:'notification-fixture',
        resolveId(id){if(id==='/fixture.jsx')return id},
        load(id){if(id==='/fixture.jsx')return `
          import React from 'react'
          import {createRoot} from 'react-dom/client'
          import {QueryClient,QueryClientProvider} from '@tanstack/react-query'
          import {AppShellLayout} from '/src/layouts/AppShellLayout'
          import {NotificationCenter} from '/src/features/notifications/NotificationCenter'
          import {destination} from '/src/features/notifications/destination'
          import {useAuthStore} from '/src/store/authStore'
          import {useUiStore} from '/src/store/uiStore'
          import '/src/index.css'
          const groups=[{id:'${group}',name:'Fixture group'}]
          useAuthStore.setState({accessToken:'synthetic'})
          window.logout=()=>useAuthStore.setState({accessToken:null})
          function Fixture(){
            const [count,setCount]=React.useState(0)
            const open=useUiStore(s=>s.activeRailTab)==='notifications'
            return <AppShellLayout user={{full_name:'Fixture'}} unread={count}>
                <NotificationCenter userId="${user}" setCount={setCount} open={open} groups={groups}
                    navigate={row=>{window.target=destination(row,groups,[]);return !!window.target}}/>
            </AppShellLayout>
          }
          createRoot(document.querySelector('#root')).render(<QueryClientProvider client={new QueryClient()}><Fixture/></QueryClientProvider>)
        `},
        configureServer(server){server.middlewares.use(async(req,res,next)=>{
            if(req.url!=='/fixture')return next()
            res.setHeader('Content-Type','text/html')
            res.end(await server.transformIndexHtml('/fixture','<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/fixture.jsx"></script></body></html>'))
        })}
    }],server:{host:'127.0.0.1',port:5189}})
    await web.listen()
    const origin='http://127.0.0.1:'+web.httpServer.address().port
    browser=await chromium.launch({channel:'chrome',headless:true,chromiumSandbox:true})
    async function device(mobile){
        const page=await browser.newPage({viewport:mobile?{width:393,height:851}:{width:1440,height:900},isMobile:mobile,hasTouch:mobile})
        page.setDefaultTimeout(12000)
        await page.route('**/*',route=>[origin,process.env.VITE_NOTIFICATION_URL].includes(new URL(route.request().url()).origin)?route.continue():route.abort())
        await page.addInitScript(()=>{Object.defineProperty(Notification,'requestPermission',{value:async()=> 'denied'})})
        page.on('pageerror',e=>console.error(e.name,e.message.slice(0,120)))
        await page.goto(origin+'/fixture')
        const bell=page.locator('button:visible').filter({hasText:mobile?'Alerts':'3'}).first()
        await bell.click()
        await page.locator('article').nth(2).waitFor()
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth && document.querySelector('section').scrollWidth<=document.querySelector('section').clientWidth))
        return page
    }
    const desktop=await device(false),mobile=await device(true)
    console.log('PASS bell, unread badge and inbox at both viewports')
    const category=desktop.getByLabel('Category')
    await category.selectOption('expenses')
    await desktop.waitForFunction(()=>document.querySelectorAll('article').length===1)
    await desktop.getByText('New Expense Added').click()
    assert.equal(await desktop.evaluate(()=>window.target.drawer),'expenses')
    await mobile.waitForFunction(()=>document.querySelectorAll('[aria-label="Mark read"]').length===2)
    await mobile.getByLabel('Mark read',{exact:true}).first().click()
    await mobile.waitForFunction(()=>document.querySelectorAll('[aria-label="Mark read"]').length===1)
    await desktop.getByText('Mark all read').click()
    await mobile.waitForFunction(()=>!document.querySelector('[aria-label="Mark read"]'))
    await desktop.getByLabel('Dismiss').click()
    await mobile.waitForFunction(()=>document.querySelectorAll('article').length===2)
    console.log('PASS filter, expense destination, read, read-all and cross-device dismissal')
    await mobile.getByLabel('Preferences',{exact:true}).click()
    await mobile.getByText('Register browser').click()
    await mobile.getByText(/registration failed/).waitFor()
    await mobile.getByText(/quiet hours enabled/i).click()
    await mobile.getByText('Timezone').waitFor()
    await mobile.getByText('Fixture group').click()
    await mobile.waitForFunction(()=>[...document.querySelectorAll('label')].find(l=>l.textContent.includes('Fixture group')).querySelector('input').checked)
    await desktop.getByLabel('Preferences',{exact:true}).click()
    await desktop.getByText('Timezone').waitFor()
    assert(await desktop.getByText('Fixture group').locator('input').isChecked())
    console.log('PASS mock permission denial, timezone and muted group persistence')
    await mobile.evaluate(()=>window.logout())
    await mobile.locator('section').waitFor({state:'detached'})
    active=false
    await desktop.getByText(/Disconnected/).waitFor()
    assert.equal(await desktop.locator('fieldset').count(),0)
    console.log('PASS logout and revoked session')
}finally{
    await browser?.close()
    await web?.close()
    api?.closeAllConnections()
    api?.close()
    await Promise.all([pool.end(),runtime.end()])
}
