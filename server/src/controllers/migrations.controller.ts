import { z } from 'zod';
import { Response } from 'express';
import Busboy from 'busboy';
import * as XLSX from 'xlsx';
import { AuthRequest } from '../middleware/auth.middleware';
import { migrationsService } from '../services/migrations.service';
import { MigrationField, MIGRATION_FIELDS, TEMPLATE_HEADERS, TEMPLATE_EXAMPLE_ROW } from '../config/migration-fields';

const column = z.string().regex(/^(0|[1-9]\d{0,4})$/);
const registerSchema = z.object({
  rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))),
  importPayments: z.boolean().default(false),
  rowNumbers: z.array(z.number().int().positive()).optional(),
  mapping: z.record(column, z.custom<MigrationField>(v => MIGRATION_FIELDS.some(f => f.field === v)).nullable()),
  monthMapping: z.record(column, z.number().int().min(1).max(12)).default({}),
  year: z.number().int().min(2000).max(2100),
}).refine(data => {
  const fields = Object.values(data.mapping).filter(Boolean);
  return fields.includes('property_address') && fields.includes('owner_name')
    && new Set(fields).size === fields.length
    && Object.keys(data.monthMapping).every(col => !data.mapping[col])
    && (!data.rowNumbers || (data.rows.length === data.rowNumbers.length
      && new Set(data.rowNumbers).size === data.rows.length));
});

export const migrationsController = {
  fields(_req: AuthRequest, res: Response) {
    res.json({ success: true, data: MIGRATION_FIELDS });
  },

  template(_req: AuthRequest, res: Response) {
    const sheet = XLSX.utils.aoa_to_sheet([TEMPLATE_HEADERS, TEMPLATE_EXAMPLE_ROW]);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, 'Properties');
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="rental-migration-template.xlsx"');
    res.send(buffer);
  },

  preview(req: AuthRequest, res: Response) {
    const bb = Busboy({ headers: req.headers, limits: { fileSize: 15 * 1024 * 1024 } });
    let fileBuffer: Buffer | null = null;
    let filename = '';
    let tooLarge = false;
    let sheetName: string | undefined;
    bb.on('field', (name, value) => { if (name === 'sheetName') sheetName = value; });

    bb.on('file', (_field, stream, info) => {
      filename = info.filename;
      const chunks: Buffer[] = [];
      stream.on('data', (d: Buffer) => chunks.push(d));
      stream.on('limit', () => { tooLarge = true; });
      stream.on('end', () => { fileBuffer = Buffer.concat(chunks); });
    });

    bb.on('finish', () => {
      if (tooLarge) {
        res.status(413).json({ success: false, error: 'File is too large (max 15MB).' });
        return;
      }
      if (!fileBuffer) {
        res.status(400).json({ success: false, error: 'No file received.' });
        return;
      }
      try {
        const preview = migrationsService.parseFile(fileBuffer, filename, sheetName);
        res.json({ success: true, data: preview });
      } catch (err: any) {
        res.status(err.statusCode || 500).json({ success: false, error: err.message || 'Could not process the file.' });
      }
    });

    req.pipe(bb);
  },

  async compare(req: AuthRequest, res: Response) {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success || !parsed.data.rowNumbers) {
      res.status(422).json({ success: false, error: 'Check the register rows, year and column assignments.' });
      return;
    }
    const { rows, mapping, monthMapping, year, rowNumbers } = parsed.data;
    try {
      const data = await migrationsService.compare(rows, mapping, monthMapping, year, rowNumbers, req.user!);
      res.json({ success: true, data });
    } catch {
      res.status(500).json({ success: false, error: 'Could not compare this register. No changes were made.' });
    }
  },

  async commit(req: AuthRequest, res: Response) {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ success: false, error: 'Check the register rows, year and column assignments.' });
      return;
    }
    const { rows, mapping, monthMapping, year, rowNumbers } = parsed.data;
    try {
      const numbers = rowNumbers ?? rows.map((_, i) => i + 1);
      const review = await migrationsService.compare(rows, mapping, monthMapping, year, numbers, req.user!);
      if (review.some(r => r.row !== null && r.status !== 'new')) {
        res.status(409).json({ success: false, error: 'Rows have changed or require review. Compare again before importing.' });
        return;
      }
      const data = await migrationsService.commitImport(rows, mapping, monthMapping, year, req.user!, numbers, parsed.data.importPayments);
      res.json({ success: true, data });
    } catch {
      res.status(500).json({ success: false, error: 'Import interrupted. Compare the register again before retrying.' });
    }
  },

  async sendSummaryEmail(req: AuthRequest, res: Response) {
    try {
      const summary = req.body ?? {};
      if (!Array.isArray(summary.results)) {
        res.status(422).json({ success: false, error: 'Missing import summary.' });
        return;
      }
      const result = await migrationsService.sendSummaryEmail(summary, req.user!);
      res.json({ success: true, data: result });
    } catch (err: any) {
      // Never surface this as a hard failure to the user - the import itself
      // already succeeded by the time this is called.
      res.json({ success: true, data: { sent: false } });
    }
  },
};
