const { test } = require('node:test');
const assert = require('node:assert/strict');
const { currentPeriod, yearBounds, overviewKey } = require('../src/services/account-year.ts');
const { leaseBalance } = require('../src/services/lease-balance.ts');
const { accountPath, accountYear, harareDate } = require('../../client/src/lib/account-year.ts');

test('client and server roll over together at midnight in Harare', () => {
  const dec = new Date('2026-12-31T21:59:59.999Z');
  const jan = new Date('2026-12-31T22:00:00Z');
  assert.deepEqual(currentPeriod(dec), { year: 2026, month: 12 });
  assert.deepEqual(currentPeriod(jan), { year: 2027, month: 1 });
  assert.equal(accountYear(dec), 2026);
  assert.equal(accountYear(jan), 2027);
  assert.equal(harareDate(jan), '2027-01-01');
  assert.equal(accountPath('current'), '/dashboard/rent');
  assert.equal(accountPath('2026'), '/years/2026');
  assert.equal(accountPath('../2026'), '/dashboard/rent');
  assert.notEqual(overviewKey('one', currentPeriod(dec)), overviewKey('one', currentPeriod(jan)));
  assert.notEqual(overviewKey('one'), overviewKey('two'));
  assert.equal(+yearBounds(2026).events.lt, +jan);
  assert.equal(+yearBounds(2027).events.gte, +jan);
  assert.equal(yearBounds(2027).dates.gte.toISOString(), '2027-01-01T00:00:00.000Z');
});

test('switching years keeps December debt and counts January advances only once', () => {
  const lease = {
    lease_start: new Date('2026-12-01'),
    lease_end: null,
    rent_amount: 400,
    rent_due_day: 1,
    currency: 'USD',
    arrears_tracking_start: null,
    payments: [
      { period_month: 1, period_year: 2027, payment_type: 'rent', amount_paid: 400, currency: 'USD' },
    ],
  };
  assert.equal(leaseBalance(lease, new Date('2026-12-30')).computedBalance, 400);
  assert.equal(leaseBalance(lease, new Date('2027-01-01')).computedBalance, 400);
});
