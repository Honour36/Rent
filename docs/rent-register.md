# Rent register and corrections

## Account years

Sign in with your usual email and password to open the current rent register. The year changes automatically at midnight in Zimbabwe. On 1 January 2027 the register opens to January 2027.

To switch years, click your **profile icon** in the top right or the profile at the bottom of the sidebar. Open **Account year** and choose a previous year, **Year view** for this year, or **Preview** for next year’s advances. Choose **Current register** from the same menu or use **Back to current register** to resume work.

Each annual view is read-only. Search payments by property, tenant or receipt. Choose a month or payment type to narrow the results. Currency totals are separate. A December payment for January rent appears in January, with the original December payment date. Voids stay out of the totals. Staff can also review leases and dated activity. Managers can check statement status and trust entries.

The views use existing records. A blank year means there are no matching records in that section. No spreadsheet entries are posted automatically. Properties, users, live leases, unresolved work and outstanding balances continue across years. The year selector does not create duplicate accounts or freeze a copy of tenant names. Corrections made from the live payment history are reflected in the year they cover. Use **All years** in that history to locate an earlier receipt.

An occupied unit without a linked tenant appears under **Review**. Check the signed lease before linking anyone. Editing a property to assign a tenant starts a lease today. Use the actual start date for an existing lease.

## Collecting rent

Sign in to open **Rent**. Choose the month and method, then search for the tenant, unit or property. **Confirm** records the displayed balance for the current month, dated today in Harare. The selected method starts at Cash. Check it before confirming. The receipt number is automatic.

If the rent is $400 and $300 is already recorded, the button shows **Confirm $100**. If a colleague records the balance first, the register refreshes and the second confirmation is rejected. **No entry** means no payment was found for that period. It does not establish a debt.

Use **Other** for a partial payment, paper receipt, non-USD payment, earlier month or advance. Allocate advances to the correct months. The register shows current tenants. Use **History** to investigate earlier tenants. Check the signed rate and dates for any row marked **Review**.

Quick confirmation creates a pending collection and a receipt. It does not send an automatic email. Open the receipt for sharing. The original detailed payment workflow remains available.

## Corrections and review

- Staff can undo their own most recent quick payment for five minutes while it remains unedited and unsent. A scheduled collection blocks reversal.
- Managers and administrators can correct or void a payment from History. A reason is required. Voiding keeps the payment and original receipt number, removes it from active totals and invalidates further receipt retrieval. A previously delivered copy cannot be recalled.
- **Reports → Payment review** checks numeric receipt references by account, year, month and payment type. It also flags payments recorded by users outside that account. A single payment can appear in both checks. Inspect the source receipt before changing anything. The history shows up to 100 corrections for payments in the selected year.
- The preview compares the selected spreadsheet with the signed-in account. Administrators alone can commit selected new records. Historical payment import is off by default. If enabled, it uses estimated month-start dates and treats a plain paid mark as the spreadsheet rate. Verify evidence first. New imports start automatic arrears tracking the following month.
- The legacy August and September batches are archived. Do not replay older copies. No tenant, account, receipt or balance is hard-coded into the repair workflow.

## Release order

The year selector uses the existing schema. Deploy the server before the client. For a first installation of the payment register, follow the steps below.

1. Back up the database and check migration history on a staging copy. The additive [payment corrections migration](../server/prisma/migrations/20261224_payment_corrections/migration.sql) must precede the new server. Review any other pending migrations separately, especially legacy data changes. The audit table uses row-level security with no public API policies. Check read and write access from the server database role.
2. In `server`, install locked dependencies, run `npx prisma generate`, then `npm run build`. In `client`, install locked dependencies and run `npm run build`.
3. Test on staging with two staff sessions. Confirm the same balance concurrently, verify one receipt, undo once, then check the register, history, statement and pending collection. Confirm that a junior agent cannot change someone else's payment or open manager reports.
4. Compare the register and monthly totals before making any corrections. Obtain original receipts and leases for conflicts. Do not translate every missing spreadsheet mark into arrears or post unmatched references in bulk.
5. Deploy the server before the client. If reverting after voids exist, pause payment entry and keep void filtering in place. An older server unaware of voids would count them again.

## Local verification

Run `node --test tests/rental-register.test.cjs` in `server` with Node 24. The integration tests use the compiled server with a disposable local PostgreSQL database named `rent_test` on 127.0.0.1. Point `DATABASE_URL` at that database only. Initialise an empty test database with the current Prisma schema. Set `RUN_REGISTER_DB_TESTS=1` and run `node --test tests/*.test.cjs`. Fixtures use synthetic accounts and clean up their records.

Do not commit private workbooks, tenant details, database exports or credentials.
