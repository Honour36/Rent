// Run from server with Node 22.18+ or Node 24: node --test tests/rental-register.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  parseMoney,
  parseDate,
  classifyMonthCell,
  compareRegister,
  periods,
  receiptNumbers,
} = require('../src/services/rental-register.ts');
const { rentTotal } = require('../src/services/rent-total.ts');

const source = {
  row: 5,
  address: '10 Sample Road',
  owner: 'Owner',
  tenant: 'A',
  rent: 500,
  currency: 'USD',
  expiry: '31/12/2026',
  months: [{ year: 2026, month: 4, status: { kind: 'paid', amount: 500 } }],
};
const payment = (amount_paid) => ({
  currency: 'USD',
  status: 'partial',
  period_year: 2026,
  period_month: 4,
  amount_paid,
});
const tenancy = {
  tenant: { full_name: 'A' },
  rent_amount: '500',
  currency: 'USD',
  lease_start: new Date('2026-01-01'),
  lease_end: new Date('2026-12-31'),
  payments: [payment('199.99'), payment('300.01')],
};
const property = (...tenancies) => ({
  address: ' 10 SAMPLE  Road ',
  name: 'Example',
  owner: { full_name: 'Owner' },
  units: [{ tenancies }],
});

test('one explicit amount or paid marker is accepted', () => {
  for (const value of ['PAID', 'paid ', 'p', 500, 'paid500', 'paid $500.00']) {
    assert.deepEqual(classifyMonthCell(value, 500), { kind: 'paid', amount: 500 });
  }
  assert.equal(parseMoney('USD 1,200.00'), 1200);
  assert.deepEqual(classifyMonthCell('paid 80', 500), { kind: 'partial', amount: 80 });
});

test('balances, combined amounts and typos are never payments', () => {
  for (const value of [
    'paid 300 (50)',
    '200 bal 100',
    'balance 25',
    'paid $200 + 30',
    'pid',
    '-250',
    '1,2',
    'owner',
  ]) {
    assert.equal(classifyMonthCell(value, 500).kind, 'review');
  }
  assert.equal(classifyMonthCell('paid', null).kind, 'review');
  assert.equal(classifyMonthCell('', 500).kind, 'blank');
  assert.equal(classifyMonthCell('OUT', 500).kind, 'vacant');
});

test('calendar dates never roll into the next month', () => {
  assert.equal(parseDate('31/04/2026'), null);
  assert.equal(parseDate('2026-02-29'), null);
  assert.equal(parseDate('29/2/24').toISOString(), '2024-02-29T00:00:00.000Z');
  assert.equal(parseDate('2025-07-01T00:00:00.000Z').getUTCMonth(), 6);
  assert.equal(periods({ 3: 12 }, 2026)[0].year, 2026);
  assert.deepEqual(
    periods({ 3: 12, 4: 1, 15: 12 }, 2026).map((p) => p.year),
    [2025, 2026, 2026],
  );
});

test('only an unambiguous address and tenant can match, even with several units', () => {
  const b = { ...tenancy, tenant: { full_name: 'B' } };
  assert.equal(compareRegister([source], [property(b, tenancy)])[0].status, 'matched');
  assert.equal(compareRegister([source], [property(b)])[0].status, 'review');
  assert.equal(compareRegister([source], [property(tenancy, tenancy)])[0].status, 'review');
  assert.equal(compareRegister([source], [property()])[0].status, 'review');
  assert.equal(compareRegister([source], [])[0].status, 'new');
  assert.equal(compareRegister([], [property(tenancy)])[0].status, 'account-only');
  assert.deepEqual(
    compareRegister([source, { ...source, row: 6 }], []).map((r) => r.status),
    ['review', 'review'],
  );
});

test('differences are flagged without treating blank cells as debt', () => {
  const rows = compareRegister(
    [source],
    [property({ ...tenancy, rent_amount: '550', lease_end: null, payments: [] })],
  );
  assert.equal(rows[0].status, 'review');
  assert.equal(rows[0].details.length, 3);
  assert.match(rows[0].details.join(), /2026-04/);
  const blank = { ...source, months: [{ month: 4, year: 2026, status: { kind: 'blank' } }] };
  assert.equal(compareRegister([blank], [property(tenancy)])[0].status, 'matched');
  assert.equal(
    compareRegister([source], [property({ ...tenancy, lease_start: new Date('2026-05-01') })])[0].status,
    'review',
  );
});

test('statements use every instalment and reject a currency mix', () => {
  assert.deepEqual(rentTotal(tenancy.payments, 'USD', 500), { amountCollected: 500, status: 'paid' });
  assert.equal(rentTotal([payment(400)], 'USD', 500).status, 'partial');
  assert.equal(rentTotal([], 'USD', 500).status, 'unpaid');
  assert.equal(rentTotal([{ ...payment(500), status: 'late' }], 'USD', 500).status, 'late');
  assert.equal(rentTotal(tenancy.payments, 'ZiG', 500), null);
});

test('an extra occupant at an already matched address is still visible', () => {
  const extra = { ...tenancy, tenant: { full_name: 'B' } };
  const result = compareRegister([source], [property(tenancy, extra)]);
  assert.equal(result.length, 2);
  assert.equal(result[1].status, 'account-only');
  assert.equal(result[1].tenant, 'B');
  assert.equal(
    compareRegister([{ ...source, address: 'Other road' }], [property(tenancy)])[0].status,
    'review',
  );
});

test('same receipt in two formats is reviewed without disclosing the wrong recorder', () => {
  const original = { ...payment(500), receipts: [{ receipt_number: '1234' }], recorded_by: 'one' };
  const backfill = { ...payment(500), reference: 'Receipt #1234 - April rent', recorded_by: 'other' };
  const a = { ...tenancy, payments: [original] };
  const b = { ...tenancy, tenant: { full_name: 'B' }, payments: [backfill] };
  const rows = compareRegister([source], [property(a, b)], new Set(['one']));
  assert.ok(rows.every((r) => r.details.some((d) => d.includes('repeated rent receipt'))));
  assert.ok(rows[1].details.some((d) => d.includes('payment recorder')));
  assert.ok(!JSON.stringify(rows).includes('other'));
});

test('one receipt can cover multiple periods and may also have an issued number', () => {
  const ref = { ...payment(500), reference: '1234', receipts: [{ receipt_number: '1234' }] };
  const a = { ...tenancy, payments: [ref, { ...ref, period_month: 5 }] };
  assert.equal(compareRegister([source], [property(a)])[0].status, 'matched');
});

test('receipt matching preserves leading zeros and ignores date-like references', () => {
  assert.deepEqual(
    [...receiptNumbers({ reference: 'Receipt #0042 - rent', receipts: [{ receipt_number: '0042' }] })],
    ['0042'],
  );
  assert.deepEqual([...receiptNumbers({ reference: '0042' })], ['0042']);
  assert.deepEqual([...receiptNumbers({ reference: '2026-01-28' })], []);
  assert.deepEqual([...receiptNumbers({ reference: 'Transfer 0042' })], []);
});

test('reversed dates and expired leases are review items even when the amount matches', () => {
  const a = { ...tenancy, lease_end: new Date('2025-12-31') };
  const [row] = compareRegister([source], [property(a)]);
  assert.match(row.details.join(), /ends before/);
  assert.match(row.details.join(), /renewal/);
  assert.equal(compareRegister([{ ...source, start: '01/01/2027' }], [])[0].status, 'review');
});

test('the tenant list and reports respect the import baseline and allocation month', () => {
  const { leaseBalance } = require('../src/services/lease-balance.ts');
  const lease = {
    lease_start: new Date('2024-01-01'),
    lease_end: null,
    arrears_tracking_start: new Date('2026-03-01'),
    currency: 'USD',
    rent_amount: 400,
    rent_due_day: 1,
    payments: [
      { ...payment(300), payment_type: 'rent', period_month: 3 },
      { ...payment(100), payment_type: 'rent', period_month: 3 },
      { ...payment(400), payment_type: 'rent', period_month: 2 },
      { ...payment(400), payment_type: 'rent', period_month: 5 },
    ],
  };
  assert.deepEqual(leaseBalance(lease, new Date('2026-02-10')), { monthsActive: 0, computedBalance: 0 });
  assert.deepEqual(leaseBalance(lease, new Date('2026-04-10')), { monthsActive: 2, computedBalance: 400 });
  assert.equal(
    leaseBalance({ ...lease, lease_end: new Date('2026-03-31') }, new Date('2026-04-10')).computedBalance,
    0,
  );
});
