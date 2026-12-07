export const DOCUMENT_MAIL_TYPES={
 QUOTATION:{label:'Approved quotation',department:'SALES',permission:'quotations.read'},
 SALES_ORDER:{label:'Sales-order confirmation',department:'SALES',permission:'orders.read'},
 SUPPLIER_RFQ:{label:'Supplier RFQ',department:'OPERATIONS',permission:'purchasing.read'},
 SUPPLIER_PO:{label:'Supplier purchase order',department:'OPERATIONS',permission:'purchasing.read'},
 DISPATCH:{label:'Dispatch update',department:'OPERATIONS',permission:'logistics.read'},
 INVOICE:{label:'Issued invoice — staff-prepared document email',department:'ACCOUNTS',permission:'collections.read'},
 PAYMENT_REMINDER:{label:'Verified outstanding-payment reminder',department:'ACCOUNTS',permission:'collections.read'},
 PAYMENT_CONFIRMATION:{label:'Confirmed payment allocation',department:'ACCOUNTS',permission:'collections.read'},
 SUPPORT_UPDATE:{label:'Reviewed complaint, warranty or return update',department:'CUSTOMER_SUPPORT',permission:'operations.read'}
};
