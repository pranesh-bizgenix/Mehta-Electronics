import {SalesIntakeService} from '../src/modules/sales-intake/service.js';
import {AvailabilityService} from '../src/modules/sales-intake/availability.js';
import {orderStockReceipt} from './order-stock-fixture.js';

/** Existing services and independent reviewers, always inside the caller's rollback. */
export async function approveFixtureAvailability(db,f,quotationId){
 const reason='VERIFY- independent quotation warehouse check',policy=new SalesIntakeService({db});
 const old=await policy.policy(f.company);
 await policy.savePolicy(f.owner,f.company,{version:old.version,value:{...old.value,locationStock:{balancesPointer:'/WAREHOUSES',namePointer:'/NAME',quantityPointer:'/QTY',reservedPointer:'/RESERVEDQTY',reservationsPointer:'/RESERVATIONS'}},reason});
 await orderStockReceipt(db,f,{warehouses:[{NAME:'VERIFY-quote-bay',QTY:'24 NOS',RESERVEDQTY:'0 NOS',RESERVATIONS:[]}]});
 const service=new AvailabilityService({db});let request=await service.forQuote(f.executive,quotationId);
 request=await service.command(f.owner,request.id,f.company,{action:'ASSIGN',version:request.version,assignedStoreId:f.owner.id,reason});
 request=await service.command(f.owner,request.id,f.company,{action:'CHECK',version:request.version,lines:request.lines.map(l=>({id:l.id,quantity:l.quantity,warehouse:'VERIFY-quote-bay',evidence:reason})),reason});
 return service.command(f.customerReviewer,request.id,f.company,{action:'APPROVE',version:request.version,reason});
}
