import {withAuthorizedRdsRollbackVerification} from '../test-support/transaction.js';
import {verifyStockBookingWorkflow} from '../test-support/stock-booking-verification.js';
const args=process.argv.slice(2);if(args.some(a=>a!=='--receipt-only')||args.length>1)throw new Error('Use only the optional --receipt-only verification segment.');
await withAuthorizedRdsRollbackVerification(async db=>{
 const ready=await db.prepare("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='crm_quote_reservations' AND column_name='sales_order_line_id') AS ready").get();
 if(!ready.ready)throw new Error('Migration 0089 must pass the existing backup guard before workflow verification. No test fixtures were created.');
 const result=await verifyStockBookingWorkflow(db,name=>console.log('PASS',name),{receiptOnly:args.includes('--receipt-only')});
 console.log(JSON.stringify(result));
},{productionTransactions:true});
