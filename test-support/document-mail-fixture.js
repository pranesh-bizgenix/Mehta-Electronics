import {randomUUID} from 'node:crypto';
import {documentSettings,saveDocumentSettings,savePurchaseDocument,actPurchaseDocument} from '../src/purchase-documents.js';
import {saveVendor} from '../src/procurement.js';

// Only called by the explicit, uncommittable RDS rollback verifier. Every value
// is labelled TEST; none is a commercial default or retained company setting.
export async function documentMailFixture(db,maker,checker,reason){
 const settings=await documentSettings(db),permission={create:'purchasing.write',approve:'purchasing.approve',download:'purchasing.read',send:'purchasing.write',allowDraftDownload:false};
 await saveDocumentSettings(db,{version:settings.version,reason,value:{name:'ZZTEST document mail company',gstin:'33ZZZZZ0003Z1Z5',stateCode:'33',address:'ZZTEST rollback-only address',contact:'ZZTEST contact',showListPriceDiscount:true,logoBase64:'',footer:'ZZTEST only',purchasingTerms:'ZZTEST terms',taxWithholdingLine:'',documents:{RFQ:{...permission,prefix:'ZZTEST_RFQ'},PO:{...permission,prefix:'ZZTEST_PO'}}}},maker);
 const vendor=await saveVendor(db,null,{name:reason,stateCode:'33',gstin:'33ZZZZZ0004Z1Z5',email:'test-supplier@example.test',phone:'',address:'ZZTEST supplier address',status:'ACTIVE',reason},maker);
 // Same-year dates avoid dependence on the workstation's locale/timezone.
 const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 let document=await savePurchaseDocument(db,null,{kind:'PO',requestKey:randomUUID(),vendorId:vendor.id,date,deliveryDate:date,billTo:'ZZTEST buyer',shipTo:'ZZTEST store',paymentTerms:'ZZTEST payment',freightPacking:'ZZTEST freight',signatory:'ZZTEST signatory',terms:'ZZTEST verification only',roundToRupee:false,lines:[{partCode:'ZZTEST-MAIL-PART',description:'ZZTEST document mail item',make:'ZZTEST',uom:'NOS',hsn:'8536',quantity:'1',unitPrice:'100',discountPercent:'0',taxPercent:'18'}],reason},maker);
 document=await actPurchaseDocument(db,document.id,{action:'SUBMIT',version:document.version,reason},maker);
 return actPurchaseDocument(db,document.id,{action:'APPROVE',version:document.version,reason},checker);
}
