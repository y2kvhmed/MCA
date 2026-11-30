import type { IncomingMessage, ServerResponse } from 'http';
import { createClient } from '@supabase/supabase-js';

// Extend Node HTTP types to match Vercel Serverless Function signatures
interface VercelApiRequest extends IncomingMessage {
  query: Record<string, string | string[] | undefined>;
  body?: any;
}

interface VercelApiResponse extends ServerResponse {
  status: (code: number) => VercelApiResponse;
  json: (body: any) => void;
  send: (body: any) => void;
}

const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL || '';

// Deleting storage objects and touching RLS-protected rows requires the service role.
// This key must never reach the client.
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

// Vercel Cron sends `Authorization: Bearer <CRON_SECRET>` when this env var is set.
// When it is missing the endpoint still works but is publicly callable, so set it.
const CRON_SECRET = process.env.CRON_SECRET || '';

// Submission attachments are purged once they are this many days old. The submission
// row itself is kept so reports still show the student submitted.
const RETENTION_DAYS = Number(process.env.SUBMISSION_RETENTION_DAYS || '2');

const BUCKET = 'submissions';
const PAGE_SIZE = 200;
const STORAGE_BATCH = 100;

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

function json(res: VercelApiResponse, code: number, body: any) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** Every storage object referenced by a submission row (multi-file array + legacy single file). */
function objectPaths(row: any): string[] {
  const paths: string[] = [];
  if (Array.isArray(row.files)) {
    for (const entry of row.files) {
      const p = typeof entry === 'string' ? entry : entry?.path;
      if (p) paths.push(String(p));
    }
  }
  if (row.file_path) paths.push(String(row.file_path));
  return Array.from(new Set(paths));
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export default async function handler(req: VercelApiRequest, res: VercelApiResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return json(res, 405, { error: 'Method not allowed' });
  }

  if (CRON_SECRET && req.headers['authorization'] !== `Bearer ${CRON_SECRET}`) {
    return json(res, 401, { error: 'Unauthorized' });
  }

  if (!SERVICE_ROLE_KEY) {
    return json(res, 500, { error: 'Missing SUPABASE_SERVICE_ROLE_KEY' });
  }

  const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();

  let scanned = 0;
  let filesDeleted = 0;
  let rowsCleared = 0;
  const errors: string[] = [];

  try {
    while (true) {
      const { data: rows, error } = await admin
        .from('submissions')
        .select('id, files, file_path')
        .lt('submitted_at', cutoff)
        .not('file_path', 'is', null)
        .order('submitted_at', { ascending: true })
        .limit(PAGE_SIZE);

      if (error) throw error;
      if (!rows || rows.length === 0) break;

      scanned += rows.length;

      const pathSet = new Set<string>();
      for (const row of rows) {
        for (const p of objectPaths(row)) pathSet.add(p);
      }

      const deletedPaths = new Set<string>();
      for (const batch of chunk(Array.from(pathSet), STORAGE_BATCH)) {
        const { error: removeError } = await admin.storage.from(BUCKET).remove(batch);
        if (removeError) {
          errors.push(`storage remove failed: ${removeError.message}`);
          continue;
        }
        batch.forEach((p) => deletedPaths.add(p));
      }

      // Clear the file pointers so deleted attachments never render as broken links.
      // The row keeps its submitted status; the original file name/size/type stay too.
      const ids = rows.map((r) => r.id);
      const { error: updateError } = await admin
        .from('submissions')
        .update({ files: [], file_path: null, file_url: null })
        .in('id', ids);

      if (updateError) errors.push(`row update failed: ${updateError.message}`);

      filesDeleted += deletedPaths.size;
      rowsCleared += ids.length;

      // Cleared rows drop out of the next page (file_path is now null), so a short
      // page means we have caught up.
      if (rows.length < PAGE_SIZE) break;
    }

    return json(res, 200, {
      ok: true,
      retentionDays: RETENTION_DAYS,
      cutoff,
      scanned,
      filesDeleted,
      rowsCleared,
      errors,
    });
  } catch (e: any) {
    return json(res, 500, {
      ok: false,
      error: e?.message || 'cleanup failed',
      scanned,
      filesDeleted,
      rowsCleared,
      errors,
    });
  }
}
