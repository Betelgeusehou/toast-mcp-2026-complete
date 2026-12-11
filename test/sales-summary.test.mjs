// Net sales must match Toast's Sales Summary: the sum of non-voided selection prices.
// Shaped after a real Montrose day (Dec 8 2026): check.amount carried $78.46 of service
// charges and was already net of a $76.40 check discount, so the old math was off both ways.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeSales } from '../dist/tools/reporting.js';

const sel = (pre, price, extra = {}) => ({ preDiscountPrice: pre, price, voided: false, ...extra });
const order = (checks, extra = {}) => ({ voided: false, numberOfGuests: 2, checks, ...extra });
const check = (extra) => ({ voided: false, payments: [], appliedDiscounts: [], appliedServiceCharges: [], ...extra });

test('net sales is selections net of discounts, without service charges', () => {
  const orders = [order([check({
    // $20 check discount is already prorated into the selection prices (40 -> 30, 20 -> 10)
    amount: 55, taxAmount: 4, totalAmount: 59,
    appliedDiscounts: [{ discountAmount: 20 }],
    appliedServiceCharges: [{ chargeAmount: 15, gratuity: true }, { chargeAmount: 1.2, gratuity: false }],
    selections: [sel(40, 30), sel(20, 10), sel(5, 5, { voided: true })],
    payments: [{ tipAmount: 6 }],
  })])];
  const t = summarizeSales(orders);
  assert.equal(t.netSales, 40);
  assert.equal(t.grossSales, 60);
  assert.equal(t.discountAmount, 20);
  assert.equal(t.serviceChargeAmount, 16.2);
  assert.equal(t.gratuityServiceChargeAmount, 15);
  assert.equal(t.serviceFeeAmount, 1.2);
  assert.equal(t.tipAmount, 6);
  assert.equal(t.checkCount, 1);
});

test('voided orders and voided checks do not count as sales', () => {
  const orders = [
    order([check({ totalAmount: 12, selections: [sel(10, 10)] })], { voided: true }),
    order([check({ voided: true, totalAmount: 8, selections: [sel(8, 8)] }), check({ selections: [sel(7, 7)] })]),
  ];
  const t = summarizeSales(orders);
  assert.equal(t.netSales, 7);
  assert.equal(t.voidAmount, 20);
  assert.equal(t.checkCount, 1);
});
