import { classifyMonthCell, compareRegister, Comparison, key, parseDate, parseMoney, periods } from './rental-register';
import * as XLSX from 'xlsx';
import { prisma } from '../db/prisma';
import { TokenPayload } from '../middleware/auth.middleware';
import {
  MIGRATION_FIELDS, MigrationField, matchHeaderToField, matchHeaderExact, matchHeaderFuzzy,
  matchMonthColumn, normalizeHeader,
} from '../config/migration-fields';
import { notificationsService } from './notifications.service';
import { sendMigrationSummaryEmail } from '../emails/email-service';

class AppError extends Error {
  constructor(public message: string, public statusCode: number) {
    super(message);
  }
}

export interface ParsedPreview {
  headers: string[];
  mapping: Record<number, MigrationField | null>;
  monthMapping: Record<number, number>; // column index -> month number 1-12
  inferredYear: number;
  rows: unknown[][];
  totalRows: number;
  sheetName: string;
  sheetNames: string[];
  rowNumbers: number[];
  warnings: string[];
}

export interface RowResult {
  row: number; // 1-based, matching what the user would count in their spreadsheet
  status: 'created' | 'matched' | 'skipped';
  detail: string;
  warnings: string[];
}

export interface CommitSummary {
  ownersCreated: number;
  ownersMatched: number;
  propertiesCreated: number;
  propertiesMatched: number;
  tenantsCreated: number;
  tenantsMatched: number;
  tenanciesCreated: number;
  paymentsImported: number;
  rowsSkipped: number;
  results: RowResult[];
}

// ─── Value parsing - all lenient, all "warn don't crash" ────────────────────
//
// With `raw: true`, a cell SheetJS recognizes as a genuine Excel date comes
// through as an actual JS Date object - use it directly, no reparsing
// needed. A cell that's just typed text (including text someone typed to
// *look* like a date) comes through as a string, which we then parse as
// D/M/Y (the locale actually used when someone types a date by hand here),
// not the US M/D/Y format SheetJS would have produced had we asked it to
// reformat dates into strings itself.

function cellRaw(row: unknown[], mapping: Record<number, MigrationField | null>, field: MigrationField): unknown {
  const idx = Object.entries(mapping).find(([, f]) => f === field)?.[0];
  if (idx === undefined) return null;
  const raw = row[Number(idx)];
  return raw === undefined ? null : raw;
}

function cellText(row: unknown[], mapping: Record<number, MigrationField | null>, field: MigrationField): string {
  const raw = cellRaw(row, mapping, field);
  if (raw === null || raw === undefined) return '';
  if (raw instanceof Date) return raw.toISOString();
  return String(raw).trim();
}

function normalizeZimPhone(str: string): string {
  // Any country code already present (+263, +27, +44, +91, whatever) means
  // leave it alone - only bare local-format numbers (no + at all) get the
  // Zimbabwe assumption applied, since that's the only locale this data
  // realistically comes from without an explicit code.
  if (str.startsWith('+')) return str;
  if (str.startsWith('0')) return `+263${str.slice(1)}`;
  return str; // unrecognized shape - leave as-is rather than guess wrong
}

function parsePhone(raw: unknown): string | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined;
  // Numeric phone "numbers" (Excel stored the column as Number, not Text)
  // silently lose a leading zero - "774097734" instead of "0774097734".
  // Zimbabwean mobile numbers are 9 digits without the leading 0, so add
  // it back for the common case rather than importing a broken number.
  let str = String(raw).trim();
  if (typeof raw === 'number' && /^7\d{8}$/.test(str)) str = `0${str}`;
  // "0716165908/0772572113" - two numbers separated by "/". Only the first
  // is imported; there's no second phone field on Tenant/Owner to put it.
  str = str.split('/')[0].trim();
  return str ? normalizeZimPhone(str) : undefined;
}

function isVacancyMarker(value: string): boolean {
  return /^(vacant|out|none|-|n\/?a)$/i.test(value.trim());
}

function parsePropertyType(raw: unknown): 'residential' | 'commercial' {
  return normalizeHeader(String(raw ?? '')) === 'COMMERCIAL' ? 'commercial' : 'residential';
}

function parseCurrency(raw: unknown): 'USD' | 'ZiG' {
  return normalizeHeader(String(raw ?? '')) === 'ZIG' ? 'ZiG' : 'USD';
}

/** Best-guess year for a sheet's month columns, from the sheet name or any
 * title text above the header row (e.g. "list 2025", "RENTAL LIST 2024"). */
function inferYear(sheetName: string, titleRows: unknown[][]): number | null {
  const years = (text: string): number | null => {
    const matches = text.match(/20\d{2}/g);
    return matches?.length ? Number(matches[matches.length - 1]) : null;
  };
  const fromName = years(sheetName);
  if (fromName) return fromName;
  for (const row of titleRows) {
    for (const cell of row) {
      const year = years(String(cell ?? ''));
      if (year) return year;
    }
  }
  return null;
}

// ─── Parsing an uploaded file into a previewable, editable shape ────────────

export class MigrationsService {
  parseFile(buffer: Buffer, _filename: string, requestedSheet?: string): ParsedPreview {
    let workbook: XLSX.WorkBook;
    try {
      workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
    } catch {
      throw new AppError('Could not read this file. Please upload a valid .xlsx or .csv file.', 400);
    }

    const sheets = [];
    for (const sheetName of workbook.SheetNames) {
      const sheet = workbook.Sheets[sheetName];
      if (!sheet?.['!ref']) continue;
      const range = XLSX.utils.decode_range(sheet['!ref']);
      const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, blankrows: true });
      const headers = rows.slice(0, 10).map((row, i) => {
        const fields = new Set(row.map(c => matchHeaderToField(String(c ?? ''))).filter(Boolean));
        return { i, score: fields.size, register: fields.has('property_address') && fields.has('owner_name') };
      }).sort((a, b) => Number(b.register) - Number(a.register) || b.score - a.score);
      const header = headers[0];
      if (!header || header.score < 2) continue;
      const year = inferYear(sheetName, rows.slice(0, header.i));
      sheets.push({ sheetName, rows, header, year, offset: range.s.r });
    }
    // A historical register may have extra optional columns. Prefer the newest
    // dated register with both required fields, and let the user switch sheets.
    sheets.sort((a, b) => Number(b.header.register) - Number(a.header.register)
      || (b.year ?? 0) - (a.year ?? 0) || b.header.score - a.header.score);
    const best = requestedSheet ? sheets.find(s => s.sheetName === requestedSheet) : sheets[0];
    if (!best) throw new AppError('No usable sheet. Check the property address and owner headers.', 422);
    const headerRow = Array.from(best.rows[best.header.i], h => String(h ?? '').trim());
    const dataRows: unknown[][] = [];
    const rowNumbers: number[] = [];
    best.rows.forEach((row, i) => {
      if (i <= best.header.i || !row.some(c => c !== 0 && String(c ?? '').trim())) return;
      dataRows.push(row);
      rowNumbers.push(best.offset + i + 1);
    });

    const mapping: Record<number, MigrationField | null> = {};
    const usedFields = new Set<MigrationField>();

    // Pass 1: exact matches, across every column, before any fuzzy match is
    // allowed to claim anything.
    headerRow.forEach((h, i) => {
      const match = matchHeaderExact(h);
      if (match && !usedFields.has(match)) {
        mapping[i] = match;
        usedFields.add(match);
      } else {
        mapping[i] = null;
      }
    });
    // Pass 2: fuzzy matches, only for columns still unmapped and fields still unclaimed.
    headerRow.forEach((h, i) => {
      if (mapping[i] !== null) return;
      const match = matchHeaderFuzzy(h);
      if (match && !usedFields.has(match)) {
        mapping[i] = match;
        usedFields.add(match);
      }
    });

    const warnings: string[] = [];
    const requiredFields = MIGRATION_FIELDS.filter(f => f.required).map(f => f.field);
    for (const f of requiredFields) {
      if (!Object.values(mapping).includes(f)) {
        warnings.push(`Couldn't find a column for "${MIGRATION_FIELDS.find(d => d.field === f)!.label}" (required) - map it manually below, or rows without it will be skipped.`);
      }
    }

    const monthMapping: Record<number, number> = {};
    headerRow.forEach((h, i) => {
      const m = matchMonthColumn(h);
      if (m) monthMapping[i] = m;
    });
    const inferredYear = best.year ?? new Date().getFullYear();
    if (sheets.length > 1) warnings.push('This workbook contains several registers. Check the selected sheet and year.');
    if (Object.keys(monthMapping).length > 0) {
      warnings.push(`Check the ${inferredYear} payments. Blanks do not establish arrears. Mixed amounts need review.`);
    }

    return {
      headers: headerRow,
      mapping,
      monthMapping,
      inferredYear,
      rows: dataRows,
      totalRows: dataRows.length,
      sheetName: best.sheetName,
      sheetNames: sheets.map(sheet => sheet.sheetName),
      rowNumbers,
      warnings,
    };
  }

  async compare(
    rows: unknown[][], mapping: Record<number, MigrationField | null>,
    monthMapping: Record<number, number>, year: number, rowNumbers: number[], user: TokenPayload
  ): Promise<Comparison[]> {
    const account_id = user.accountId;
    const now = new Date();
    const calendar = periods(monthMapping, year).filter(p => Date.UTC(p.year, p.month - 1) <= now.getTime());
    const accountUsers = await prisma.user.findMany({ where: { account_id }, select: { id: true } });
    const properties = await prisma.property.findMany({
      where: { account_id, owner: { account_id } },
      select: {
        name: true, address: true, owner: { select: { full_name: true } },
        units: { where: { account_id }, select: {
          tenancies: { where: { account_id, status: 'active', tenant: { account_id } }, select: {
            tenant: { select: { full_name: true } }, rent_amount: true, currency: true,
            lease_start: true, lease_end: true,
            payments: {
              where: { account_id, voided_at: null, payment_type: 'rent', period_year: { in: [year - 1, year] } },
              select: {
                period_year: true, period_month: true, amount_paid: true, currency: true,
                recorded_by: true, reference: true,
                receipts: { where: { account_id }, select: { receipt_number: true } },
              },
            },
          } },
        } },
      },
    });
    return compareRegister(rows.map((row, i) => {
      const rent = parseMoney(cellRaw(row, mapping, 'rent_amount'));
      const tenant = cellText(row, mapping, 'tenant_name');
      return {
        row: rowNumbers[i], address: cellText(row, mapping, 'property_address'),
        owner: cellText(row, mapping, 'owner_name'), tenant: isVacancyMarker(tenant) ? '' : tenant,
        currency: parseCurrency(cellRaw(row, mapping, 'currency')), rent,
        expiry: cellText(row, mapping, 'lease_end'), start: cellText(row, mapping, 'lease_start'),
        months: calendar.map(p => ({ ...p, status: classifyMonthCell(row[p.colIndex], rent) })),
      };
    }), properties, new Set(accountUsers.map(u => u.id)));
  }

  private async findOrCreateOwner(
    tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
    accountId: string,
    name: string,
    phone?: string,
    email?: string
  ): Promise<{ id: string; created: boolean }> {
    const or: any[] = [];
    if (email) or.push({ email: { equals: email, mode: 'insensitive' } });
    if (phone) or.push({ phone });
    if (or.length === 0) or.push({ full_name: { equals: name, mode: 'insensitive' } });

    const matches = await tx.owner.findMany({
      where: { account_id: accountId, OR: or }, take: 2, select: { id: true, full_name: true },
    });
    if (matches.length > 1 || (matches[0] && key(matches[0].full_name) !== key(name))) {
      throw new AppError('Check the owner name and contact. Several records match or the name differs.',409);
    }
    if (matches[0]) return { id: matches[0].id, created: false };

    const created = await tx.owner.create({
      data: { account_id: accountId, full_name: name, phone, email },
    });
    return { id: created.id, created: true };
  }

  private async findOrCreateProperty(
    tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
    accountId: string,
    ownerId: string,
    address: string,
    suburb: string | undefined,
    city: string | undefined,
    type: 'residential' | 'commercial',
    notes: string | undefined
  ): Promise<{ id: string; unitId: string }> {
    const property = await tx.property.create({
      data: { account_id: accountId, owner_id: ownerId, name: address, address, suburb, city, type, notes },
    });
    const unit = await tx.unit.create({
      data: { account_id: accountId, property_id: property.id, unit_number: 'Main Unit', currency: 'USD', status: 'vacant' },
    });
    return { id: property.id, unitId: unit.id };
  }

  private async findOrCreateTenant(
    tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
    accountId: string,
    name: string,
    phone?: string,
    email?: string
  ): Promise<{ id: string; created: boolean }> {
    const or: any[] = [];
    if (email) or.push({ email: { equals: email, mode: 'insensitive' } });
    if (phone) or.push({ phone });
    if (or.length === 0) or.push({ full_name: { equals: name, mode: 'insensitive' } });

    const matches = await tx.tenant.findMany({
      where: { account_id: accountId, OR: or }, take: 2, select: { id: true, full_name: true },
    });
    if (matches.length > 1 || (matches[0] && key(matches[0].full_name) !== key(name))) {
      throw new AppError('Check the tenant name and contact. Several records match or the name differs.',409);
    }
    if (matches[0]) return { id: matches[0].id, created: false };

    const created = await tx.tenant.create({ data: { account_id: accountId, full_name: name, phone, email } });
    return { id: created.id, created: true };
  }

  async commitImport(
    rows: unknown[][],
    mapping: Record<number, MigrationField | null>,
    monthMapping: Record<number, number>,
    year: number,
    user: TokenPayload,
    rowNumbers?: number[],
    importPayments = false
  ): Promise<CommitSummary> {
    const summary: CommitSummary = {
      ownersCreated: 0, ownersMatched: 0,
      propertiesCreated: 0, propertiesMatched: 0,
      tenantsCreated: 0, tenantsMatched: 0,
      tenanciesCreated: 0, paymentsImported: 0, rowsSkipped: 0,
      results: [],
    };

    const now = new Date();
    let rowsNeedingReview = 0;

    const monthPeriods = periods(monthMapping, year);
    const createdHere = new Set<string>();
    const imported = new Set<string>();

    for (let i = 0; i < rows.length; i++) {
      const rowNum = rowNumbers?.[i] ?? i + 1;
      const row = rows[i];
      const warnings: string[] = [];
      let needsReview = false;

      const address = cellText(row, mapping, 'property_address');
      const ownerName = cellText(row, mapping, 'owner_name');

      if (!address || !ownerName) {
        summary.rowsSkipped++;
        summary.results.push({
          row: rowNum, status: 'skipped',
          detail: !address ? 'No property address' : 'No owner (lessor) name',
          warnings: [],
        });
        continue;
      }

      // "VACANT" typed directly in the tenant name column, instead of a
      // month cell, also means no current tenant.
      const tenantNameRaw = cellText(row, mapping, 'tenant_name');
      const tenantNameIsVacancyMarker = isVacancyMarker(tenantNameRaw);
      const tenantName = tenantNameIsVacancyMarker ? '' : tenantNameRaw;

      const counts = { ...summary, results: summary.results.length, rowsNeedingReview };
      const identity = JSON.stringify([key(address), key(tenantName)]);
      try {
        // Recheck inside the transaction so concurrent uploads and retries
        // cannot clone an existing address. Distinct units in this batch
        // remain independent properties, even with an identical address.
        const createdId = await prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${user.accountId}::uuid FOR UPDATE`;
          const actor = await tx.user.findFirst({
            where: { id: user.sub, account_id: user.accountId, is_active: true, role: 'admin' }, select: { id: true },
          });
          if (!actor) throw new AppError('Current user is not active in this account.', 403);
          const prior = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM properties WHERE account_id = ${user.accountId}::uuid AND
              (lower(btrim(regexp_replace(address, '[[:space:]]+', ' ', 'g'))) = ${key(address)}
               OR lower(btrim(regexp_replace(name, '[[:space:]]+', ' ', 'g'))) = ${key(address)})`;
          if (imported.has(identity) || prior.some(p => !createdHere.has(p.id))) {
            throw new AppError('Address already exists or the row is repeated. Compare the register before adding another unit.', 409);
          }
          const owner = await this.findOrCreateOwner(
            tx, user.accountId, ownerName, parsePhone(cellRaw(row, mapping, 'owner_phone')), cellText(row, mapping, 'owner_email') || undefined
          );
          owner.created ? summary.ownersCreated++ : summary.ownersMatched++;
          if (!parsePhone(cellRaw(row, mapping, 'owner_phone')) && !cellText(row, mapping, 'owner_email')) needsReview = true;

          const property = await this.findOrCreateProperty(
            tx, user.accountId, owner.id, address,
            cellText(row, mapping, 'property_suburb') || undefined,
            cellText(row, mapping, 'property_city') || undefined,
            parsePropertyType(cellRaw(row, mapping, 'property_type')),
            cellText(row, mapping, 'property_notes') || undefined
          );
          summary.propertiesCreated++;

          const rentAmount = parseMoney(cellRaw(row, mapping, 'rent_amount'));
          const currency = parseCurrency(cellRaw(row, mapping, 'currency'));
          if (rentAmount) {
            await tx.unit.update({ where: { id: property.unitId }, data: { rent_amount: rentAmount, currency } });
          } else {
            needsReview = true;
          }

          // Classify every month cell up front so we can both (a) find the
          // most recent status to decide if this unit is currently
          // occupied or vacant, and (b) import a Payment for each month
          // that was actually paid (in part or in full).
          const monthStatuses = monthPeriods
            .filter(p => Date.UTC(p.year, p.month - 1) <= now.getTime())
            .map(p => ({ ...p, status: classifyMonthCell(row[p.colIndex], rentAmount) }));

          // The named tenant may only have moved in after the last vacancy.
          for (const m of monthStatuses) {
            if (m.status.kind === 'review') warnings.push(`Skipped unclear payment for ${m.year}-${m.month}. Check the source cell.`);
          }
          const lastVacancy = monthStatuses.reduce((last, m, index) => m.status.kind === 'vacant' ? index : last, -1);
          const currentMonths = monthStatuses.slice(lastVacancy + 1);
          if (monthStatuses.slice(0, lastVacancy + 1).some(m => 'amount' in m.status)) {
            warnings.push('Payments before a vacancy need a separate tenancy and were skipped.');
          }
          if (warnings.length) needsReview = true;
          const firstPaymentSignal = currentMonths.find(m => m.status.kind === 'paid' || m.status.kind === 'partial');
          const lastNonBlank = [...monthStatuses].reverse().find(m => 'amount' in m.status || m.status.kind === 'vacant');

          // NOTE: a trailing run of blank months used to also mark a unit
          // vacant here, on the theory that "blank after paid means the
          // tenant has since moved out." Cross-checked against a real
          // receipt book, that produced far more false positives than
          // correct calls - properties with a single blank month (just
          // this month's entry not typed in yet) and even one with 4
          // straight blank months were still actively paying tenants,
          // confirmed by dated receipts. A blank month almost always just
          // means the spreadsheet hasn't been updated yet, not that the
          // tenant left - so only an *explicit* vacant/out marker (or no
          // tenant name and no activity at all) means vacant now.
          const currentlyVacant = tenantNameIsVacancyMarker || (!tenantName && !lastNonBlank)
            || lastNonBlank?.status.kind === 'vacant';

          let tenancyCreated = 0;
          let paymentsForRow = 0;

          if (tenantName && !currentlyVacant) {
            const tenant = await this.findOrCreateTenant(
              tx, user.accountId, tenantName, parsePhone(cellRaw(row, mapping, 'tenant_phone')), cellText(row, mapping, 'tenant_email') || undefined
            );
            tenant.created ? summary.tenantsCreated++ : summary.tenantsMatched++;
            if (!parsePhone(cellRaw(row, mapping, 'tenant_phone'))) needsReview = true;

            const activeTenancy = await tx.tenancy.findFirst({ where: { account_id: user.accountId, unit_id: property.unitId, status: 'active' }, select: { id: true } });
            let tenancyId = activeTenancy?.id;

            if (!activeTenancy && rentAmount) {
              let leaseStart = parseDate(cellRaw(row, mapping, 'lease_start'));
              if (!leaseStart && cellText(row, mapping, 'lease_start')) {
                throw new AppError('Invalid lease start. Check the original lease.', 422);
              }
              if (!leaseStart && firstPaymentSignal) {
                leaseStart = new Date(Date.UTC(firstPaymentSignal.year, firstPaymentSignal.month - 1, 1));
                warnings.push(`No lease start date in the spreadsheet - inferred ${leaseStart.toLocaleDateString('en-GB')} from the first month with a recorded payment. Confirm this against the tenant's actual lease.`);
                needsReview = true;
              } else if (!leaseStart) {
                leaseStart = new Date();
                warnings.push("No lease start date in the spreadsheet - defaulted to today. Update it from the tenant's lease.");
                needsReview = true;
              }
              const leaseEnd = parseDate(cellRaw(row, mapping, 'lease_end'));
              if ((!leaseEnd && cellText(row, mapping, 'lease_end')) || (leaseEnd && leaseEnd < leaseStart)) {
                throw new AppError('Missing or inconsistent lease dates. Verify the original lease.', 422);
              }
              if (importPayments && currentMonths.some(m => 'amount' in m.status && (
                Date.UTC(m.year, m.month, 1) <= leaseStart.getTime() ||
                (leaseEnd && Date.UTC(m.year, m.month - 1, 1) > leaseEnd.getTime())
              ))) throw new AppError('A payment falls outside the lease. Verify the dates before importing.', 422);
              const depositAmount = parseMoney(cellRaw(row, mapping, 'deposit_amount'));

              const newTenancy = await tx.tenancy.create({
                data: {
                  account_id: user.accountId, unit_id: property.unitId, tenant_id: tenant.id,
                  lease_start: leaseStart, lease_end: leaseEnd, rent_amount: rentAmount, currency,
                  deposit_amount: depositAmount, status: 'active',
                  // Imported months include this month. Charging it again
                  // while excluding its earlier payments invents a debt.
                  arrears_tracking_start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
                },
              });
              await tx.unit.update({ where: { id: property.unitId }, data: { status: 'occupied' } });
              tenancyId = newTenancy.id;
              tenancyCreated = 1;
              summary.tenanciesCreated++;

              // A required amount alone is not evidence of collection.
              if (depositAmount !== null) {
                await tx.deposit.create({
                  data: {
                    account_id: user.accountId, tenancy_id: tenancyId,
                    required_amount: depositAmount, currency, status: 'pending',
                  },
                });
                warnings.push('Deposit requirement saved. Verify collection separately.');
                needsReview = true;
              }
            } else if (!activeTenancy && !rentAmount) {
              warnings.push(`Tenant "${tenantName}" found but no rent amount was given, so no tenancy or payment history was imported - add a rent amount and try again, or add the tenancy manually.`);
            } else if (activeTenancy) {
              warnings.push('This unit already has an active tenant - the tenant on this row was matched/created but not linked to a new tenancy.');
            }

            if (tenancyId && firstPaymentSignal && !importPayments) {
              warnings.push('Payment history left for receipt review.');
              needsReview = true;
            }
            if (tenancyId && importPayments) {
              for (const m of currentMonths) {
                if (m.status.kind !== 'paid' && m.status.kind !== 'partial') continue;
                // eslint-disable-next-line no-await-in-loop
                const existingPayment = await tx.payment.findFirst({
                  where: { account_id: user.accountId, tenancy_id: tenancyId, voided_at: null, payment_type: 'rent', period_month: m.month, period_year: m.year },
                  select: { id: true },
                });
                if (existingPayment) continue; // already recorded (e.g. re-running an import)

                // eslint-disable-next-line no-await-in-loop
                await tx.payment.create({
                  data: {
                    account_id: user.accountId, tenancy_id: tenancyId,
                    period_month: m.month, period_year: m.year,
                    amount_paid: m.status.amount, currency,
                    method: 'other', status: m.status.kind === 'paid' ? 'paid' : 'partial',
                    payment_date: new Date(Date.UTC(m.year, m.month - 1, 1)),
                    reference: `Register row ${rowNum} • estimated date for ${m.year}-${m.month}`,
                    recorded_by: user.sub,
                  },
                });
                paymentsForRow++;
              }
              summary.paymentsImported += paymentsForRow;
            }
          }

          if (currentlyVacant) {
            await tx.unit.update({ where: { id: property.unitId }, data: { status: 'vacant' } });
          }

          if (needsReview) rowsNeedingReview++;

          summary.results.push({
            row: rowNum,
            status: 'created',
            detail: `${address} - ${owner.created ? 'owner created' : 'owner matched'}` +
              (tenancyCreated ? ', tenancy created' : '') +
              (paymentsForRow > 0 ? `, ${paymentsForRow} payment${paymentsForRow === 1 ? '' : 's'} imported` : '') +
              (currentlyVacant ? ', marked vacant' : ''),
            warnings,
          });
          return property.id;
        });
        createdHere.add(createdId);
        imported.add(identity);
      } catch (err: unknown) {
        // Prisma rolled back the row. Do not report tentative writes as saved.
        const { results, rowsNeedingReview: previousReviews, ...totals } = counts;
        Object.assign(summary, totals);
        summary.results.length = results;
        rowsNeedingReview = previousReviews;
        summary.rowsSkipped++;
        summary.results.push({ row: rowNum, status: 'skipped', detail: err instanceof AppError ? err.message : 'Could not save this row', warnings: [] });
      }
    }

    if (rowsNeedingReview > 0) {
      await notificationsService.create({
        accountId: user.accountId,
        type: 'import_needs_review',
        title: 'Imported properties need a few details',
        body: `${rowsNeedingReview} propert${rowsNeedingReview === 1 ? 'y needs' : 'ies need'} details added from your recent import - missing rent, contact info, or lease dates. Check the affected properties and tenants when you have a moment.`,
        entityType: 'migration',
      });
    }

    return summary;
  }

  /**
   * Called once by the frontend after every commit batch has finished (not
   * per-batch - a large import is several /commit calls, and this would
   * otherwise fire one email per batch). Never throws - a failed send here
   * must not turn a successful import into an error response.
   */
  async sendSummaryEmail(summary: CommitSummary, user: TokenPayload): Promise<{ sent: boolean }> {
    try {
      const dbUser = await prisma.user.findUnique({
        where: { id: user.sub },
        select: { email: true, full_name: true, account: { select: { name: true, email: true } } },
      });
      const to = dbUser?.email || dbUser?.account?.email;
      if (!to) return { sent: false };

      const skippedRows = summary.results
        .filter(r => r.status === 'skipped')
        .map(r => ({ row: r.row, detail: r.detail }));

      await sendMigrationSummaryEmail({
        to,
        name: dbUser?.full_name || 'there',
        accountName: dbUser?.account?.name || 'Rental',
        ownersCreated: summary.ownersCreated,
        ownersMatched: summary.ownersMatched,
        propertiesCreated: summary.propertiesCreated,
        propertiesMatched: summary.propertiesMatched,
        tenantsCreated: summary.tenantsCreated,
        tenantsMatched: summary.tenantsMatched,
        tenanciesCreated: summary.tenanciesCreated,
        paymentsImported: summary.paymentsImported,
        skippedRows,
      });
      return { sent: true };
    } catch (err) {
      console.error('[MigrationsService/sendSummaryEmail] Failed to send migration summary email:', err);
      return { sent: false };
    }
  }
}

export const migrationsService = new MigrationsService();
