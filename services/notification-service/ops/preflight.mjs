import {direct,inventory} from './direct.mjs'
let client
try{
    const db=await direct()
    client=db.client
    console.log(JSON.stringify(db.status))
    const result=await inventory(client)
    result.ledgers.auth={count:result.ledgers.auth?.length,latest:result.ledgers.auth?.at(-1)?.version}
    console.log(JSON.stringify(result))
    const details=(await client.query(`SELECT
      (SELECT count(*) FROM public.account_lifecycle_outbox) lifecycle_events,
      (SELECT count(*) FROM public.account_lifecycle_deliveries) lifecycle_deliveries,
      (SELECT count(*) FROM expense_service.expense_event_outbox) expense_events,
      (SELECT count(*) FROM payment_service.payment_event_outbox) payment_events,
      (SELECT count(*) FROM expense_service.expense_settlements) settlements,
      (SELECT count(*) FROM payment_service.payment_transactions) payments,
      (SELECT count(*) FROM pg_class WHERE relname='notification_destinations') prior_capture_tables,
      (SELECT count(*) FROM pg_roles WHERE rolname LIKE 'notification_relay_%') prior_relay_roles,
      (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgrelid='auth.users'::regclass) gotrue_triggers,
      (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgrelid='public.profiles'::regclass) profile_triggers,
      (SELECT count(*) FROM pg_class WHERE relname='notification_matches') prior_matches`)).rows
    console.log(JSON.stringify(details))
}catch(e){console.error('Direct preflight failed',e.code||e.name);process.exitCode=1}
finally{await client?.end()}
