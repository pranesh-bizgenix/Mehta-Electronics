import { s } from '../../core/schema.js';
import {DEPARTMENTS,PHASES,CLARIFICATION_FIELDS} from './reply-content.js';

const category = s.string({ min: 3, max: 60, pattern: /^[a-z][a-z0-9_]+$/ });

/** Outbound drafts: list, create, edit, approve, reject, gate status, send. */
export class OutboundController {
  constructor({ outbound }) { this.outbound = outbound; }
  routes() {
    const o = this.outbound;
    const content = { recipients: s.array(s.email(), { min: 1, max: 20 }), cc: s.array(s.email(), { max: 20 }).default(() => []), subject: s.string({ min: 1, max: 300,pattern:/^[^\r\n]+$/,trim:false }), body: s.string({min:1,max:50000,trim:false}) };
    return [
      {method:'GET',path:'/api/v1/messages/recipient-exclusions',permission:'outbound.checklist.manage',handler:async({user})=>({data:await o.replies.exclusions(user)})},
      {method:'POST',path:'/api/v1/messages/recipient-exclusions',permission:'outbound.checklist.manage',body:s.object({address:s.email(),active:s.bool(),reason:s.reason()}),handler:async({user,body})=>({data:await o.replies.setExclusion(user,body)})},
      {method:'GET',path:'/api/v1/messages/reply-sources',permission:'outbound.read',query:s.object({department:s.enum(DEPARTMENTS),companyId:s.uuid()}),handler:async({user,query})=>({data:await o.replies.sources(user,query.department,query.companyId)})},
      {method:'POST',path:'/api/v1/messages/reply-drafts',permission:'outbound.read',body:s.object({department:s.enum(DEPARTMENTS),companyId:s.uuid(),intakeId:s.uuid(),phase:s.enum(PHASES),kind:s.enum(['STANDARD','MISSING_INFORMATION']).optional(),missingFields:s.array(s.enum(CLARIFICATION_FIELDS),{min:1,max:23}).optional(),proposal:s.string({min:1,max:50000,trim:false}).optional(),standardize:s.bool().optional(),reason:s.reason()}),handler:async({user,body})=>({data:await o.replies.create(user,body)})},
      {method:'POST',path:'/api/v1/messages/drafts/:id/refresh-source',permission:'outbound.read',body:s.object({reason:s.reason()}),handler:async({user,params,body})=>({data:await o.replies.refresh(user,params.id,body.reason)})},
      {
        method: 'GET', path: '/api/v1/messages/drafts', permission: 'outbound.read',
        query: s.object({ page: s.int({ min: 1 }).default(1), pageSize: s.int({ min: 1, max: 100 }).default(25), status: s.enum(['DRAFT', 'APPROVED', 'SENDING', 'SENT', 'REJECTED']).optional(), customerId: s.id().optional() }),
        handler: async ({ user, query }) => ({ body: await o.list(user, query) })
      },
      {
        method: 'POST', path: '/api/v1/messages/drafts', permission: 'outbound.read', idempotency: 'optional',
        body: s.object({ customerId: s.id(), category, enquiryId: s.id().optional(), quotationId: s.id().optional(), ...content }),
        handler: async ({ user, body }) => ({ status: 201, data: await o.createDraft(user, body) })
      },
      { method: 'GET', path: '/api/v1/messages/drafts/:id', permission: 'outbound.read', handler: async ({ user, params }) => ({ data: await o.gateStatus(user, params.id) }) },
      {
        method: 'PUT', path: '/api/v1/messages/drafts/:id', permission: 'outbound.read',
        body: s.object({ ...content, reason: s.reason(),expectedFingerprint:s.string({pattern:/^[a-f0-9]{64}$/}).optional(),standardize:s.bool().optional() }),
        handler: async ({ user, params, body }) => ({ data: await o.editDraft(user, params.id, body) })
      },
      { method: 'POST', path: '/api/v1/messages/drafts/:id/approve', permission: 'outbound.approve', body: s.object({ reason: s.reason(),expectedFingerprint:s.string({pattern:/^[a-f0-9]{64}$/}).optional() }), handler: async ({ user, params, body }) => ({ data: await o.approve(user, params.id, body.reason,body.expectedFingerprint) }) },
      { method: 'POST', path: '/api/v1/messages/drafts/:id/reject', permission: 'outbound.approve', body: s.object({ reason: s.reason() }), handler: async ({ user, params, body }) => ({ data: await o.reject(user, params.id, body.reason) }) },
      {
        method: 'POST', path: '/api/v1/messages/send', permission: 'outbound.approve',
        body: s.object({ draftId: s.uuid(),expectedFingerprint:s.string({pattern:/^[a-f0-9]{64}$/}).optional() }),
        handler: async ({ user, body, req }) => ({ data: await o.send(user, body.draftId, req.headers['idempotency-key'],body.expectedFingerprint) })
      },
      { method: 'GET', path: '/api/v1/customers/:id/message-checklist', permission: 'outbound.read', handler: async ({ user, params }) => ({ data: await o.checklist(user, Number(params.id)) }) },
      {
        method: 'PUT', path: '/api/v1/customers/:id/message-checklist/:category', permission: 'outbound.checklist.manage',
        body: s.object({ ticked: s.bool(), reason: s.reason() }),
        handler: async ({ user, params, body }) => ({ data: await o.setChecklist(user, Number(params.id), params.category, body.ticked, body.reason) })
      }
    ].map(definition => definition.path.includes('/messages/drafts/:id') ? {...definition, params: s.object({id: s.uuid()})} : definition);
  }
}
