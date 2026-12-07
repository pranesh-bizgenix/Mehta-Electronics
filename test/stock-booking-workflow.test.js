import {test} from 'node:test';
import {withTestTransaction} from '../test-support/transaction.js';
import {verifyStockBookingWorkflow} from '../test-support/stock-booking-verification.js';
test('stock booking, waiting, procurement receipt, reconciliation and dispatch share the existing workflow',()=>withTestTransaction(verifyStockBookingWorkflow));
