import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient } from '@supabase/supabase-js';
import webpush from 'web-push';

// Server-side sender for "new assignment" notifications.
// Called by:
//   1. The web app right after a teacher creates an assignment (immediate).
//   2. A Postgres trigger on assignments INSERT via pg_net (robust — fires even
//      if the teacher's browser is closed).
// Both paths hit this endpoint; the notification_dispatches table makes it
// idempotent so students only ever get ONE notification per assignment.

const SUPABASE_URL =
  process.env.EXPO_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

// VAPID keys — public key is safe to expose; private key should be a Vercel env var.
const VAPID_PUBLIC_KEY =
  process.env.VAPID_PUBLIC_KEY ||
  'BMielYSm9OzuBzBkjpVsQqO2JMWrUncgpkGkEqUWfV-2oC8FcJlz9OTYAnaj5WBrDb58OULNLEyUnOCMlQ2MfsU';
const VAPID_PRIVATE_KEY =
  process.env.VAPID_PRIVATE_KEY ||
  'LAGyiOim0zSfuQCEyLvIPekk7ncrkHFUHi4ph3dFyc8';
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:admin@physics-learning.app';

if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
    return res.status(500).json({ error: 'Missing Supabase server configuration' });
  }

  try {
    const body = (req.body || {}) as any;
    // Accept both { assignment_id } and the Supabase database-webhook shape.
    const assignmentId: string | undefined =
      body.assignment_id || body.record?.id || body.id;

    if (!assignmentId) {
      return res.status(400).json({ error: 'assignment_id is required' });
    }

    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // --- Idempotency: claim this dispatch. Only the first caller wins. ---
    const dedupeKey = `assignment:${assignmentId}`;
    const { error: claimError } = await admin
      .from('notification_dispatches')
      .insert({ dedupe_key: dedupeKey });

    if (claimError) {
      if (claimError.code === '23505') {
        // Already dispatched by the client or the trigger.
        return res.status(200).json({ skipped: true, reason: 'already_sent' });
      }
      if (claimError.code !== '42P01') {
        // 42P01 = table missing (SQL not run yet) -> continue without de-dupe.
        console.error('dispatch claim failed:', claimError.message);
      }
    }

    // --- Load the assignment (never trust the payload beyond the id). ---
    const { data: assignment, error: aErr } = await admin
      .from('assignments')
      .select('id, title, school_id, is_published')
      .eq('id', assignmentId)
      .maybeSingle();

    if (aErr) {
      return res.status(500).json({ error: aErr.message });
    }
    if (!assignment) {
      return res.status(404).json({ error: 'Assignment not found' });
    }
    if (assignment.is_published === false) {
      return res.status(200).json({ skipped: true, reason: 'not_published' });
    }

    const schoolId = assignment.school_id;
    if (!schoolId) {
      return res.status(200).json({ sent: 0, reason: 'no_school' });
    }

    // --- Recipients: active students in the same school. ---
    const { data: students, error: sErr } = await admin
      .from('app_users')
      .select('id, push_token')
      .eq('school_id', schoolId)
      .eq('role', 'student')
      .eq('is_active', true);

    if (sErr) {
      return res.status(500).json({ error: sErr.message });
    }

    const studentIds = (students || []).map((s: any) => s.id);
    if (studentIds.length === 0) {
      return res.status(200).json({ sent: 0, reason: 'no_students' });
    }

    const title = 'New Assignment';
    const message = `New assignment: ${assignment.title}`;
    const url = `/assignment-details?assignmentId=${assignment.id}`;

    // --- Web push (works on Android Chrome + iOS Home Screen, even when closed). ---
    const { data: subs } = await admin
      .from('push_subscriptions')
      .select('endpoint, p256dh_key, auth_key')
      .in('user_id', studentIds);

    let sent = 0;
    const expired: string[] = [];
    if (subs && subs.length > 0) {
      const payload = JSON.stringify({
        title,
        body: message,
        data: { type: 'assignment', entityId: assignment.id, url },
      });
      await Promise.allSettled(
        subs.map(async (s: any) => {
          try {
            await webpush.sendNotification(
              { endpoint: s.endpoint, keys: { p256dh: s.p256dh_key, auth: s.auth_key } },
              payload
            );
            sent++;
          } catch (err: any) {
            const sc = err?.statusCode;
            if (sc === 410 || sc === 404) expired.push(s.endpoint);
          }
        })
      );
      if (expired.length > 0) {
        await admin.from('push_subscriptions').delete().in('endpoint', expired);
      }
    }

    // --- Native Expo push (only if tokens exist; harmless otherwise). ---
    const expoTokens = (students || [])
      .map((s: any) => s.push_token)
      .filter((t: string) => t && !String(t).startsWith('http'));

    if (expoTokens.length > 0) {
      const messages = expoTokens.map((t: string) => ({
        to: t,
        sound: 'default',
        title,
        body: message,
        data: { type: 'assignment', entityId: assignment.id },
      }));
      for (let i = 0; i < messages.length; i += 100) {
        try {
          await fetch('https://exp.host/--/api/v2/push/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(messages.slice(i, i + 100)),
          });
        } catch (err) {
          console.error('expo push batch failed:', err);
        }
      }
    }

    // --- In-app inbox rows (bell/badge). `message` is NOT NULL in the schema. ---
    const rows = studentIds.map((uid: string) => ({
      user_id: uid,
      title,
      message,
      body: message,
      type: 'assignment',
      entity_id: assignment.id,
      is_read: false,
    }));
    const { error: insErr } = await admin.from('notifications').insert(rows);
    if (insErr) {
      console.error('notifications insert failed:', insErr.message);
    }

    return res.status(200).json({
      sent,
      subscriptions: subs?.length || 0,
      students: studentIds.length,
      expiredEndpoints: expired,
    });
  } catch (error: any) {
    console.error('notify-assignment error:', error);
    return res.status(500).json({ error: error?.message || 'Failed to notify' });
  }
}
