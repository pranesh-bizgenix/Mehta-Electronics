import {hasPermission} from '../../rbac.js';

// Membership uses the existing staff department, with existing role defaults for
// older accounts whose department has not yet been populated.
const defaults={EXECUTIVE:'SALES',MANAGER:'SALES',ACCOUNTS:'ACCOUNTS',OPERATIONS_COORDINATOR:'OPERATIONS',CUSTOMER_SUPPORT:'CUSTOMER_SUPPORT'};
export function replyDepartment(staff){
 const value=staff?.department?.trim().toUpperCase().replace(/[ -]+/g,'_');
 return value||defaults[staff?.role]||null;
}
export function replyAdministrator(actor){
 return actor?.role==='OWNER'||actor?.role==='ADMIN'&&hasPermission(actor,'outbound.read')&&hasPermission(actor,'outbound.approve');
}
export function assignedReplyMember(staff,source){
 return staff?.status==='ACTIVE'&&replyDepartment(staff)===source.department&&[source.row.assigned_to,source.row.backup_owner_id].includes(staff.id);
}
