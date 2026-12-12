import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {initialReplyOwner} from '../src/modules/outbound/delivery-ownership.js';
const manifest=JSON.parse(fs.readFileSync(new URL('../docs/make-crm-integration.json',import.meta.url))),api=JSON.parse(fs.readFileSync(new URL('../docs/api/openapi.json',import.meta.url)));
test('New Make handover uses only existing documented machine routes and scopes',()=>{
 for(const route of manifest.routes){const op=api.paths[route.path]?.[route.method];assert.ok(op,route.path);assert.equal(op['x-machine-scope'],route.scope,route.path);}
 assert.equal(manifest.authorization.tokenValue,'');assert.equal(manifest.jointLiveAcceptance.startsWith('PENDING'),true);
});
test('New Make handover cannot contradict current initial-reply ownership',()=>{
 for(const department of ['SALES','OPERATIONS','CUSTOMER_SUPPORT'])assert.equal(manifest.initialReplyOwners[department],initialReplyOwner({department,row:{}}));
 assert.equal(manifest.initialReplyOwners.ACCOUNTS_INVOICE_COPY,initialReplyOwner({department:'ACCOUNTS',row:{category:'INVOICE',source:{action:'REQUEST_INVOICE_COPY'}}}));
 assert.equal(manifest.initialReplyOwners.ACCOUNTS_OTHER,initialReplyOwner({department:'ACCOUNTS',row:{category:'CREDIT_NOTE'}}));
});
