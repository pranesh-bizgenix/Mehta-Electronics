import {withAuthorizedRdsRollbackVerification} from '../test-support/transaction.js';
import {verifyStockBookingWorkflow} from '../test-support/stock-booking-verification.js';
import {verifyQuotationBooking} from '../test-support/quotation-booking-verification.js';
const args=process.argv.slice(2);if(args.some(a=>!['--receipt-only','--quotation-only'].includes(a))||args.length>1)throw new Error('Use at most one optional segment: --receipt-only or --quotation-only.');
// Keep the operational CLI alive until the managed rollback has settled, even
// when the driver's reserved socket is temporarily unreferenced. All database,
// statement/lock/idle timeouts and rollback guards remain unchanged.
const verificationHandle=setInterval(()=>{},1000);
try{await withAuthorizedRdsRollbackVerification(async db=>{
 const ready=await db.prepare("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='crm_quote_reservations' AND column_name='sales_order_line_id') AS ready").get();
 if(!ready.ready)throw new Error('Migration 0089 must pass the existing backup guard before workflow verification. No test fixtures were created.');
 const report=name=>console.log('PASS',name);
 const result=args.includes('--quotation-only')?await verifyQuotationBooking(db,report):await verifyStockBookingWorkflow(db,report,{receiptOnly:args.includes('--receipt-only'),progress:name=>console.log('PHASE',name)});
 console.log(JSON.stringify(result));
},{productionTransactions:true});}finally{clearInterval(verificationHandle);}
