import {test} from 'node:test';
import assert from 'node:assert/strict';
import {tallyVoucherMetadata} from '../src/tally-sales-documents.js';

test('invoice classification preserves the explicit Tally flag rather than inferring from a display name',()=>{
 assert.equal(tallyVoucherMetadata({VOUCHERTYPENAME:'Sales 1',ISINVOICE:{'#text':'Yes'}}).is_invoice,'Yes');
 assert.equal(tallyVoucherMetadata({VOUCHERTYPENAME:'Sales Order',ISINVOICE:'No'}).is_invoice,'No');
 assert.equal(tallyVoucherMetadata({VOUCHERTYPENAME:'Sales Invoice'}).is_invoice,null);
});
