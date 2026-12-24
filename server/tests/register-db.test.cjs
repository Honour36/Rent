// Integration tests require the compiled server and a disposable local PostgreSQL
// database with the current schema. No network services, messages or live keys.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const enabled = process.env.RUN_REGISTER_DB_TESTS === '1';

test('rent register transactions on PostgreSQL', { skip: !enabled }, async (t) => {
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/rent_test');
  assert.equal(url.search, '');
  process.env.SUPABASE_URL = 'http://127.0.0.1:59999';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'local-test-only';
  process.env.REDIS_URL = '';
  process.env.RESEND_API_KEY = 're_mock';
  const { prisma: db } = require('../dist/db/prisma');
  const { paymentsService: service } = require('../dist/services/payments.service');
  const { getRegister, getReview, localDate } = require('../dist/services/monthly-register');
  const { receiptsService } = require('../dist/services/receipts.service');
  const { reportsService } = require('../dist/services/reports.service');
  const { migrationsService } = require('../dist/services/migrations.service');
  const today = localDate();
  const [year, month] = today.split('-').map(Number);
  const start = new Date(Date.UTC(year, month - 1, 1));
  const ids = [randomUUID(), randomUUID()];
  const account_id = ids[0];
  t.after(async () => {
    try {
      for (const table of [
        'trustTransaction',
        'maintenanceRequest',
        'ownerStatement',
        'notification',
        'paymentChange',
        'rentCollectionRequest',
        'receipt',
        'payment',
        'deposit',
        'tenancy',
        'tenant',
        'unit',
        'property',
        'owner',
        'user',
      ]) {
        await db[table].deleteMany({ where: { account_id: { in: ids } } });
      }
      await db.account.deleteMany({ where: { id: { in: ids } } });
    } finally {
      await db.$disconnect();
    }
  });
  for (const id of ids)
    await db.account.create({
      data: {
        id,
        name: 'Test agency',
        address: 'Unit test road',
        email: 'office@example.invalid',
        phone: '0000',
      },
    });
  async function user(role, accountId = account_id) {
    const actor = await db.user.create({
      data: {
        account_id: accountId,
        email: randomUUID() + '@example.invalid',
        role,
        password_hash: 'unused',
      },
    });
    return { sub: actor.id, accountId, role };
  }
  const clerk = await user('junior_agent'),
    senior = await user('senior_agent'),
    admin = await user('admin');
  const other = await user('admin', ids[1]);
  const owner = await db.owner.create({ data: { account_id, full_name: 'Owner' } });
  const prop = await db.property.create({ data: { account_id, name: 'Courtyard', owner_id: owner.id } });
  const unit = await db.unit.create({
    data: {
      account_id,
      property_id: prop.id,
      unit_number: 'One',
      status: 'occupied',
      currency: 'USD',
      rent_amount: 400,
    },
  });
  const tenant = await db.tenant.create({ data: { account_id, full_name: 'Test tenant' } });
  const tenancy = await db.tenancy.create({
    data: {
      account_id,
      unit_id: unit.id,
      tenant_id: tenant.id,
      lease_start: start,
      status: 'active',
      rent_amount: 400,
      currency: 'USD',
    },
  });
  const input = {
    unitId: unit.id,
    tenancyId: tenancy.id,
    tenantId: tenant.id,
    expectedBalance: 40000,
    expectedRent: 40000,
    method: 'cash',
    periodYear: year,
    periodMonth: month,
    currency: 'USD',
  };
  const manual = {
    tenancyId: tenancy.id,
    paymentType: 'rent',
    currency: 'USD',
    method: 'cash',
    amountPaid: 300,
    periodYear: year,
    periodMonth: month,
    paymentDate: new Date(today),
    reference: '9001',
  };
  const row = async () => (await getRegister(clerk)).rows[0];
  const count = () => db.payment.count({ where: { account_id, voided_at: null } });

  await t.test('account and rate conflicts are rejected before posting', async () => {
    assert.equal((await getRegister(other)).rows.length, 0);
    await assert.rejects(service.confirm(input, other), /unavailable/);
    await assert.rejects(service.confirm({ ...input, expectedRent: 41000 }, clerk), /changed/);
    await assert.rejects(service.confirm({ ...input, tenantId: randomUUID() }, clerk), /changed/);
    await assert.rejects(service.confirm({ ...input, periodYear: year - 1 }, clerk), /date changed/);
    await assert.rejects(service.confirm(input, { ...clerk, sub: other.sub }), /access changed/);
    await assert.rejects(getReview(clerk, year), /Manager/);
    assert.equal(await count(), 0);
  });
  let payment;
  await t.test('simultaneous clicks create exactly one payment and receipt', async () => {
    const outcomes = await Promise.allSettled([
      service.confirm(input, clerk),
      service.confirm(input, senior),
    ]);
    assert.equal(outcomes.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(outcomes.find((r) => r.status === 'rejected').reason.statusCode, 409);
    assert.equal(await count(), 1);
    assert.equal(await db.receipt.count({ where: { account_id } }), 1);
    payment = await db.payment.findFirstOrThrow({ where: { account_id } });
    assert.equal((await row()).state, 'Paid');
    assert.equal(await db.rentCollectionRequest.count({ where: { account_id } }), 1);
    const pdf = await receiptsService.generateReceiptPdf(payment.id, clerk);
    assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
  });
  await t.test('only the original clerk can undo. The history and number remain', async () => {
    const actor = payment.recorded_by === clerk.sub ? clerk : senior;
    await assert.rejects(service.change(payment.id, admin, 'undo', undefined, true), /unavailable/);
    await assert.rejects(service.change(payment.id, clerk, 'void'), /Manager/);
    await service.change(payment.id, actor, 'undo', undefined, true);
    assert.equal(await count(), 0);
    assert.equal((await row()).state, 'No entry');
    assert.equal(await db.rentCollectionRequest.count({ where: { account_id } }), 0);
    assert.equal((await service.list(clerk, {})).length, 0);
    assert.equal(await db.receipt.count({ where: { account_id } }), 1);
    await assert.rejects(receiptsService.getReceiptByPaymentId(payment.id, clerk), /not found/);
    assert.equal((await getReview(admin, year)).changes[0].action, 'undo');
  });
  await t.test('partial payments, repeats, stale selections and corrections', async () => {
    const first = await service.create(manual, clerk);
    assert.equal((await row()).balance, 10000);
    await assert.rejects(service.confirm(input, clerk), /changed/);
    await assert.rejects(
      service.create({ ...manual, reference: 'Receipt #9001 - rent', amountPaid: 50 }, clerk),
      /already/,
    );
    const result = await service.confirm({ ...input, expectedBalance: 10000 }, clerk);
    assert.equal((await row()).paid, 40000);
    assert.equal((await reportsService.getArrearsReport(account_id)).length, 0);
    await assert.rejects(service.create(manual, clerk), /exceeds/);
    await service.change(result.receipt.payment_id, admin, 'cash recount', {
      amountPaid: 80,
      reason: 'cash recount',
    });
    assert.equal((await row()).balance, 2000);
    assert.equal((await reportsService.getArrearsReport(account_id))[0].amountOwed, 20);
    await service.change(first.receipt.payment_id, senior, 'wrong unit');
    assert.equal((await row()).paid, 8000);
    assert.equal((await getReview(admin, year)).changes.length, 3);
    assert.equal((await getReview(other, year)).changes.length, 0);
  });
  await t.test('read-only exceptions include deposits and recorder issues', async () => {
    const data = {
      account_id,
      tenancy_id: tenancy.id,
      period_year: year,
      period_month: month,
      payment_type: 'deposit',
      amount_paid: 25,
      currency: 'USD',
      method: 'cash',
      status: 'paid',
      payment_date: start,
    };
    await db.payment.createMany({
      data: [
        { ...data, recorded_by: other.sub, reference: 'Receipt #8080 - deposit' },
        { ...data, recorded_by: clerk.sub, reference: '8080' },
      ],
    });
    const review = await getReview(senior, year);
    assert.equal(review.issues.filter((i) => i.duplicate).length, 2);
    assert.equal(review.issues.filter((i) => i.recorder).length, 1);
    assert.equal((await row()).paid, 8000);
    await db.tenancy.update({
      where: { id: tenancy.id },
      data: { lease_end: new Date(Date.UTC(year - 1, 0, 1)) },
    });
    assert.equal((await row()).state, 'Review');
    await assert.rejects(service.confirm({ ...input, expectedBalance: 32000 }, clerk), /changed/);
  });

  await t.test('imports are opt-in for payment history and retries do not clone a unit', async () => {
    const rows = [['Garden house', 'Owner', 'New tenant', 300, 'paid']];
    const mapping = { 0: 'property_address', 1: 'owner_name', 2: 'tenant_name', 3: 'rent_amount' };
    const args = [rows, mapping, { 4: month }, year, admin, [27]];
    const before = await count();
    const result = await migrationsService.commitImport(...args);
    assert.equal(result.propertiesCreated, 1);
    assert.equal(result.tenanciesCreated, 1);
    assert.equal(result.paymentsImported, 0);
    const second = await migrationsService.commitImport(...args, true);
    assert.equal(second.rowsSkipped, 1);
    assert.equal(await count(), before);
    const third = await migrationsService.commitImport(
      [['New road', 'Owner', 'New person', 400, 'paid']],
      mapping,
      { 4: month },
      year,
      admin,
      [32],
      true,
    );
    assert.equal(third.paymentsImported, 1);
    assert.equal(await count(), before + 1);
    const record = await db.payment.findFirstOrThrow({
      where: { account_id, reference: { startsWith: 'Register row 32' } },
    });
    assert.equal(record.recorded_by, admin.sub);
    assert.equal(Number(record.amount_paid), 400);
  });

  await t.test('years isolate allocated periods, voids, audit history, accounts and roles', async () => {
    const { yearRecords } = require('../dist/services/year-records');
    const y = String(year);
    const prior = String(year - 1);
    const next = String(year + 1);
    const amount = {
      account_id,
      tenancy_id: tenancy.id,
      payment_type: 'rent',
      amount_paid: 75,
      currency: 'USD',
      recorded_by: admin.sub,
      payment_date: start,
      method: 'cash',
      status: 'partial',
    };
    const late = await db.payment.create({ data: { ...amount, period_year: year - 1, period_month: 12 } });
    const early = await db.payment.create({ data: { ...amount, period_year: year + 1, period_month: 1 } });
    const priorPayments = await yearRecords(clerk, prior, 'payments');
    assert.deepEqual(
      priorPayments.payments.map((p) => p.id),
      [late.id],
    );
    assert.equal(priorPayments.manager, false);
    assert.deepEqual(
      (await yearRecords(admin, next, 'payments')).payments.map((p) => p.id),
      [early.id],
    );
    assert.equal((await yearRecords(other, prior, 'payments')).payments.length, 0);
    assert.equal(
      (await yearRecords(clerk, y, 'payments')).payments.some((p) => p.id === payment.id),
      false,
    );
    assert.equal((await getReview(admin, year - 1)).changes.length, 0);
    assert.ok((await getReview(admin, year)).changes.some((c) => c.payment_id === payment.id));
    assert.deepEqual(
      (await service.list(admin, { year: year - 1 })).map((p) => p.id),
      [late.id],
    );
    await assert.rejects(yearRecords(clerk, y, 'reports'), /Manager/);
    await assert.rejects(
      yearRecords({ ...clerk, accountId: other.accountId }, y, 'payments'),
      /access changed/,
    );
    await assert.rejects(yearRecords(admin, '2026junk', 'payments'));
    await assert.rejects(yearRecords(admin, String(year + 2), 'payments'));
    await assert.rejects(yearRecords(admin, y, 'bad-section'));
    const jan = await reportsService.getCollectionRateReport(account_id, undefined, {
      year: year + 1,
      month: 1,
    });
    assert.deepEqual(
      jan.map((m) => [m.year, m.month, m.collected]),
      [[year + 1, 1, 75]],
    );
    const { dashboardService } = require('../dist/services/dashboard.service');
    const home = await dashboardService.getOverview(account_id);
    assert.ok(!home.recentPayments.some((p) => p.id === early.id || p.id === late.id));
    assert.equal(home.kpis.paymentsThisMonthAmount, 480);
    assert.ok(home.chartData.every((r) => r.name.endsWith('/' + y)));
    const boundary = new Date(Date.UTC(year, 0, 1, -2));
    for (const created_at of [new Date(+boundary - 1), boundary]) {
      await db.trustTransaction.create({
        data: { account_id, created_at, type: 'deposit', currency: 'USD', amount: 25 },
      });
      await db.maintenanceRequest.create({
        data: {
          account_id,
          unit_id: unit.id,
          logged_by: admin.sub,
          created_at,
          title: 'Check roof',
          priority: 'high',
          status: 'open',
        },
      });
    }
    await db.ownerStatement.create({
      data: { account_id, owner_id: owner.id, period_year: year - 1, period_month: 12, status: 'draft' },
    });
    const reports = await yearRecords(senior, prior, 'reports');
    assert.equal(reports.statements.length, 1);
    assert.equal(reports.ledger.length, 1);
    assert.equal((await yearRecords(admin, y, 'reports')).statements.length, 0);
    assert.equal((await yearRecords(admin, y, 'reports')).ledger.length, 1);
    assert.equal(
      (await yearRecords(clerk, prior, 'activity')).activity.filter((e) => e.kind === 'Maintenance').length,
      1,
    );
    assert.equal(
      (await yearRecords(clerk, y, 'activity')).activity.filter((e) => e.kind === 'Maintenance').length,
      1,
    );
    await db.tenancy.update({ where: { id: tenancy.id }, data: { status: 'ended' } });
    assert.ok((await yearRecords(clerk, prior, 'leases')).leases.some((l) => l.id === tenancy.id));
    const unlinked = (await getRegister(clerk)).rows.find((r) => r.unitId === unit.id);
    assert.equal(unlinked.state, 'Review');
    assert.equal(unlinked.issue, 'Occupied · link tenant');
    assert.equal(unlinked.propertyId, prop.id);
    await assert.rejects(service.confirm(input, clerk), /changed/);
    await db.unit.update({ where: { id: unit.id }, data: { status: 'vacant' } });
    assert.equal((await getRegister(clerk)).rows.find((r) => r.unitId === unit.id).state, 'Vacant');
  });
});
