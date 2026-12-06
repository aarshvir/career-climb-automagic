// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { CONTEXT_REASONS, FEEDBACK_CONTEXTS, FEEDBACK_OUTCOMES, FEEDBACK_REASONS, JOB_FAMILIES, PRICE_BANDS, followUpFor } from '../../lib/feedback-codes';

/**
 * The drop-off questionnaire's table (design of 6 Dec 2026, corrected after review), run against a real Postgres engine (PGlite, one in-process connection): the
 * check constraints and the dismissal and answer contract, the unique submission id, the insert-only row-level security for signed-in people, the column-level
 * grants, the 10-rows-a-day limit and the cascade. All data is fictional.
 *
 * What this harness cannot prove: true concurrency between two database connections (PGlite runs one query at a time, so "two concurrent inserts" here are two
 * requests queued back to back; the advisory lock is checked to be in the function but its blocking behaviour is not exercised), Supabase's PostgREST layer and its
 * JWT-to-role handling (the JWT claim and the roles are simulated with SET ROLE and a setting), and deletion through the real Supabase Auth service (the cascade is
 * checked against a stand-in auth.users table).
 *
 * Round 3 adds the signer binding: the row names the person who answered (user_id) and the table accepts it only from a request signed by that account, both for a fresh
 * write and for an exact retry of an answer that already exists. The signed-in account is simulated by the `request.jwt.claim.sub` setting that the stand-in auth.uid() reads.
 */
const MIGRATION = 'supabase/migrations/20261206090000_jobvance_feedback_responses.sql';
let db: PGlite, sql = '';
const owner = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';

async function asUser(id: string | null) {
  await db.exec('RESET ROLE; SET ROLE authenticated;');
  await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [id ?? '']);
}
const row = (over: Record<string, unknown> = {}) => ({ submission_id: randomUUID(), context: 'onboarding_leave', step: 'roles', outcome: 'submitted', reason: 'no_fit_jobs', price_band: null, job_family: null, contact_ok: false, app_version: null, session_id: null, ...over });
async function insert(values: Record<string, unknown> = {}) {
  const v = row(values);
  return db.query('INSERT INTO public.jobvance_feedback_responses(submission_id,context,step,outcome,reason,price_band,job_family,contact_ok,app_version,session_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [v.submission_id, v.context, v.step, v.outcome, v.reason, v.price_band, v.job_family, v.contact_ok, v.app_version, v.session_id]);
}
/** An insert that names the person who answered (as the browser now does), whoever signs the request. */
async function insertFor(userId: string, values: Record<string, unknown> = {}) {
  const v = row(values);
  return db.query('INSERT INTO public.jobvance_feedback_responses(user_id,submission_id,context,step,outcome,reason,price_band,job_family,contact_ok,app_version,session_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
    [userId, v.submission_id, v.context, v.step, v.outcome, v.reason, v.price_band, v.job_family, v.contact_ok, v.app_version, v.session_id]);
}
const dismissal = (over: Record<string, unknown> = {}) => ({ outcome: 'dismissed', reason: null, price_band: null, job_family: null, contact_ok: false, ...over });
const asOwnerCount = async () => { await db.exec('RESET ROLE;'); return Number((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM public.jobvance_feedback_responses')).rows[0].n); };
const list = (text: string) => [...text.matchAll(/'([a-z0-9_]+)'/g)].map(match => match[1]);
/** The values of `<column> ... IN (...)` in the migration, from the column's own line. */
function constraintValues(column: string): string[] {
  const line = sql.split('\n').find(candidate => new RegExp(`^\\s*${column} text`).test(candidate));
  const found = line?.match(/IN \(([^)]*)\)/);
  if (!found) throw Error(`no IN list for ${column}`);
  return list(found[1]);
}

beforeAll(async () => {
  sql = await readFile(MIGRATION, 'utf8');
  db = new PGlite();
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY); CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$; GRANT USAGE ON SCHEMA auth TO authenticated; GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;");
  await db.query('INSERT INTO auth.users(id) VALUES($1),($2)', [owner, other]);
  await db.exec(sql);
});
afterAll(async () => { await db?.close(); });
beforeEach(async () => { await db.exec('RESET ROLE; TRUNCATE public.jobvance_feedback_responses;'); await db.query('INSERT INTO auth.users(id) VALUES($1),($2) ON CONFLICT DO NOTHING', [owner, other]); await asUser(owner); });

describe('codes in the client and in the migration are the same lists', () => {
  it('contexts, reasons, outcomes, price chips and job families match the check constraints', () => {
    expect(constraintValues('context').sort()).toEqual([...FEEDBACK_CONTEXTS].sort());
    expect(constraintValues('outcome').sort()).toEqual([...FEEDBACK_OUTCOMES].sort());
    expect(constraintValues('price_band').sort()).toEqual(PRICE_BANDS.map(item => item.code).sort());
    expect(constraintValues('job_family').sort()).toEqual(JOB_FAMILIES.map(item => item.code).sort());
    expect(constraintValues('reason').sort()).toEqual([...FEEDBACK_REASONS].sort());
  });
  it('every context offers only reasons the table accepts, and no free-text column exists', async () => {
    for (const context of FEEDBACK_CONTEXTS) for (const reason of CONTEXT_REASONS[context]) expect(FEEDBACK_REASONS).toContain(reason);
    expect(sql).not.toMatch(/\bdetail\b/);
    await db.exec('RESET ROLE;');
    const columns = (await db.query<{ column_name: string; data_type: string }>("SELECT column_name, data_type FROM information_schema.columns WHERE table_name='jobvance_feedback_responses' ORDER BY column_name")).rows;
    expect(columns.map(column => column.column_name)).toEqual(['app_version', 'contact_ok', 'context', 'created_at', 'id', 'job_family', 'outcome', 'price_band', 'reason', 'session_id', 'step', 'submission_id', 'user_id']);
    expect(columns.filter(column => column.data_type === 'text').map(column => column.column_name)).toEqual(['app_version', 'context', 'job_family', 'outcome', 'price_band', 'reason', 'session_id', 'step']);
  });
  it('the client only builds a follow-up chip for the reason the table accepts it with', () => {
    for (const reason of FEEDBACK_REASONS) {
      const follow = followUpFor(reason);
      if (follow.kind === 'chips') expect(follow.field).toBe(reason === 'price' ? 'price_band' : 'job_family');
    }
  });
});

describe('the table accepts what the client sends and refuses the rest', () => {
  it('stores a submitted answer and a dismissal, with the server filling id, time and owner', async () => {
    await insert();
    await insert({ context: 'pricing_leave', step: '/pricing', ...dismissal() });
    await insert({ context: 'pricing_leave', step: '/pricing', reason: 'price', price_band: 'up_to_5', contact_ok: true });
    await insert({ context: 'loop_no_matches', step: '/loop', reason: 'no_fit_jobs', job_family: 'healthcare' });
    await db.exec('RESET ROLE;');
    const rows = (await db.query<{ user_id: string; created_at: Date; id: string; outcome: string }>('SELECT * FROM public.jobvance_feedback_responses ORDER BY created_at, outcome')).rows;
    expect(rows).toHaveLength(4);
    for (const stored of rows) { expect(stored.user_id).toBe(owner); expect(stored.id).toMatch(/^[0-9a-f-]{36}$/); expect(stored.created_at).toBeInstanceOf(Date); }
  });
  it('accepts every job family and every price chip with the reason that asks for it', async () => {
    for (const family of JOB_FAMILIES) await insert({ reason: 'no_fit_jobs', job_family: family.code });
    expect(await asOwnerCount()).toBe(JOB_FAMILIES.length);
    await db.exec('TRUNCATE public.jobvance_feedback_responses;'); await asUser(owner);
    for (const band of PRICE_BANDS) await insert({ reason: 'price', price_band: band.code });
    expect(await asOwnerCount()).toBe(PRICE_BANDS.length);
  });
  it('rejects unknown codes and out-of-range values', async () => {
    await expect(insert({ context: 'checkout' })).rejects.toThrow(/check constraint/);
    await expect(insert({ outcome: 'later' })).rejects.toThrow(/check constraint/);
    await expect(insert({ reason: 'bored' })).rejects.toThrow(/check constraint/);
    await expect(insert({ price_band: 'cheap', reason: 'price' })).rejects.toThrow(/check constraint/);
    await expect(insert({ job_family: 'plumber' })).rejects.toThrow(/check constraint/);
    await expect(insert({ app_version: 'v'.repeat(41) })).rejects.toThrow(/check constraint/);
    await expect(insert({ session_id: 's'.repeat(65) })).rejects.toThrow(/check constraint/);
  });
  it('requires a reason for a submitted answer', async () => {
    await expect(insert({ outcome: 'submitted', reason: null })).rejects.toThrow(/jobvance_feedback_submitted_has_reason/);
  });
  it('keeps every answer field and the contact choice blank on a dismissal', async () => {
    await insert(dismissal());
    await expect(insert(dismissal({ reason: 'other' }))).rejects.toThrow(/jobvance_feedback_dismissed_is_blank/);
    await expect(insert(dismissal({ reason: 'price', price_band: 'free' }))).rejects.toThrow(/jobvance_feedback_dismissed_is_blank/);
    await expect(insert(dismissal({ reason: 'no_fit_jobs', job_family: 'tech' }))).rejects.toThrow(/jobvance_feedback_dismissed_is_blank/);
    await expect(insert(dismissal({ price_band: 'free' }))).rejects.toThrow(/check constraint/);
    await expect(insert(dismissal({ job_family: 'tech' }))).rejects.toThrow(/check constraint/);
    await expect(insert(dismissal({ contact_ok: true }))).rejects.toThrow(/jobvance_feedback_dismissed_is_blank/);
    expect(await asOwnerCount()).toBe(1);
    await db.exec('RESET ROLE;');
    const stored = (await db.query<{ reason: string | null; price_band: string | null; job_family: string | null; contact_ok: boolean }>('SELECT reason, price_band, job_family, contact_ok FROM public.jobvance_feedback_responses')).rows[0];
    expect(stored).toEqual({ reason: null, price_band: null, job_family: null, contact_ok: false });
  });
  it('allows a price chip only with the price reason and a job family only with "no fit"', async () => {
    await expect(insert({ reason: 'other', price_band: 'free' })).rejects.toThrow(/jobvance_feedback_price_band_needs_price/);
    await expect(insert({ reason: 'no_fit_jobs', price_band: 'free' })).rejects.toThrow(/jobvance_feedback_price_band_needs_price/);
    await expect(insert({ reason: 'other', job_family: 'tech' })).rejects.toThrow(/jobvance_feedback_job_family_needs_no_fit/);
    await expect(insert({ reason: 'price', job_family: 'tech' })).rejects.toThrow(/jobvance_feedback_job_family_needs_no_fit/);
    await expect(insert({ outcome: 'submitted', reason: null, price_band: 'free' })).rejects.toThrow(/check constraint/);
    await insert({ reason: 'price', price_band: 'free' });
    await insert({ reason: 'no_fit_jobs', job_family: 'tech' });
  });
  it('keeps a query string or fragment out of step', async () => {
    await expect(insert({ step: '/pricing?plan=x' })).rejects.toThrow(/check constraint/);
    await expect(insert({ step: '/pricing#passes' })).rejects.toThrow(/check constraint/);
    await expect(insert({ step: 'two words' })).rejects.toThrow(/check constraint/);
    await insert({ step: null });
    await insert({ step: '/pricing' });
  });
  it('defaults the contact choice to no', async () => {
    await db.query("INSERT INTO public.jobvance_feedback_responses(submission_id,context,outcome,reason) VALUES(gen_random_uuid(),'manual','submitted','other')");
    await db.exec('RESET ROLE;');
    expect((await db.query<{ contact_ok: boolean }>('SELECT contact_ok FROM public.jobvance_feedback_responses')).rows[0].contact_ok).toBe(false);
  });
});

describe('a retry is replayed by the table, never accepted on a duplicate-key error', () => {
  const code = async (action: () => Promise<unknown>) => { try { await action(); return null; } catch (error) { return (error as { code?: string }).code ?? 'unknown'; } };
  const message = async (action: () => Promise<unknown>) => { try { await action(); return ''; } catch (error) { return String((error as Error).message); } };
  const inserted = async (values: Record<string, unknown>) => Number((await insert(values) as { affectedRows?: number }).affectedRows ?? -1);
  const priceAnswer = (id: string, over: Record<string, unknown> = {}) => ({ submission_id: id, context: 'pricing_leave', step: '/pricing', reason: 'price', price_band: 'up_to_5', contact_ok: true, ...over });
  it('requires a submission id', async () => {
    await expect(db.query("INSERT INTO public.jobvance_feedback_responses(context,outcome,reason) VALUES('manual','submitted','other')")).rejects.toThrow(/null value in column "submission_id"/);
    await expect(db.query("INSERT INTO public.jobvance_feedback_responses(submission_id,context,outcome,reason) VALUES('not-a-uuid','manual','submitted','other')")).rejects.toThrow(/invalid input syntax for type uuid/);
  });
  it('skips an exact retry from the same person: no error, nothing inserted, one row', async () => {
    const id = randomUUID();
    expect(await inserted(priceAnswer(id))).toBe(1);
    expect(await inserted(priceAnswer(id))).toBe(0);
    expect(await inserted(priceAnswer(id))).toBe(0);
    expect(await asOwnerCount()).toBe(1);
  });
  it('treats a retry as exact whatever the browser metadata, but not a different answer field, in either arrival order', async () => {
    const id = randomUUID();
    await insert(priceAnswer(id, { app_version: 'v1', session_id: 's1' }));
    expect(await inserted(priceAnswer(id, { app_version: 'v2', session_id: 's2' }))).toBe(0);
    // A lost acknowledgement, retried first, then the original write arriving late: the same row either way.
    const late = randomUUID();
    expect(await inserted(priceAnswer(late))).toBe(1);   // the retry reaches the table first
    expect(await inserted(priceAnswer(late))).toBe(0);   // the first write that had stalled arrives afterwards
    expect(await asOwnerCount()).toBe(2);
  });
  it('refuses a retry with any changed field as a conflict, and the stored row keeps what it had', async () => {
    const id = randomUUID();
    await insert(priceAnswer(id));
    const changes: Array<[string, Record<string, unknown>]> = [
      ['context', { context: 'cv_check_limit' }], ['step', { step: '/check' }], ['step to null', { step: null }], ['outcome', { outcome: 'dismissed', reason: null, price_band: null, contact_ok: false }],
      ['reason', { reason: 'other', price_band: null }], ['price_band', { price_band: 'free' }], ['price_band to null', { price_band: null }], ['contact_ok', { contact_ok: false }],
      ['job_family', { reason: 'no_fit_jobs', price_band: null, job_family: 'tech' }],
    ];
    for (const [name, over] of changes) expect(await message(() => insert(priceAnswer(id, over))), name).toMatch(/FEEDBACK_SUBMISSION_CONFLICT/);
    expect(await asOwnerCount()).toBe(1);
    await db.exec('RESET ROLE;');
    expect((await db.query<{ contact_ok: boolean; price_band: string }>('SELECT contact_ok, price_band FROM public.jobvance_feedback_responses')).rows[0]).toEqual({ contact_ok: true, price_band: 'up_to_5' });
  });
  it('treats a dismissal retry the same way: exact is skipped, an answer under the same id is a conflict', async () => {
    const id = randomUUID();
    expect(await inserted({ submission_id: id, ...dismissal() })).toBe(1);
    expect(await inserted({ submission_id: id, ...dismissal() })).toBe(0);
    await expect(insert({ submission_id: id })).rejects.toThrow(/FEEDBACK_SUBMISSION_CONFLICT/);
    expect(await asOwnerCount()).toBe(1);
  });
  it('refuses the same submission id from another person as a conflict and inserts nothing for them', async () => {
    const id = randomUUID();
    await insert(priceAnswer(id));
    await asUser(other);
    expect(await message(() => insert(priceAnswer(id)))).toMatch(/FEEDBACK_SUBMISSION_CONFLICT/);
    expect(await message(() => insert(priceAnswer(id, { contact_ok: false })))).toMatch(/FEEDBACK_SUBMISSION_CONFLICT/);
    expect(await asOwnerCount()).toBe(1);
    await db.exec('RESET ROLE;');
    expect((await db.query<{ user_id: string }>('SELECT user_id FROM public.jobvance_feedback_responses')).rows).toEqual([{ user_id: owner }]);
    await asUser(owner);
    expect(await inserted(priceAnswer(id))).toBe(0);   // and the owner's own exact retry still replays
  });
  it('stores the tenth answer, replays its exact retry at the limit, and refuses an eleventh distinct answer', async () => {
    for (let index = 0; index < 9; index += 1) await insert();
    const tenth = randomUUID();
    expect(await inserted(priceAnswer(tenth))).toBe(1);
    expect(await asOwnerCount()).toBe(10);
    await asUser(owner);
    expect(await inserted(priceAnswer(tenth))).toBe(0);        // the acknowledgement was lost; the exact retry succeeds
    expect(await message(() => insert(priceAnswer(tenth, { contact_ok: false })))).toMatch(/FEEDBACK_SUBMISSION_CONFLICT/);   // a changed retry is a conflict, not a rate limit
    expect(await message(() => insert())).toMatch(/FEEDBACK_RATE_LIMIT/);          // an eleventh distinct answer is refused
    expect(await message(() => insert(priceAnswer(randomUUID())))).toMatch(/FEEDBACK_RATE_LIMIT/);
    expect(await asOwnerCount()).toBe(10);
    await asUser(other);
    await insert();                                                                 // the limit is per person
    expect(await asOwnerCount()).toBe(11);
  });
  it('keeps the unique constraint as a backstop: with the trigger off a repeated id is a 23505, which the client never treats as stored', async () => {
    const id = randomUUID();
    await insert(priceAnswer(id));
    await db.exec('RESET ROLE; ALTER TABLE public.jobvance_feedback_responses DISABLE TRIGGER jobvance_feedback_rate_limit;');
    await asUser(owner);
    expect(await code(() => insert(priceAnswer(id)))).toBe('23505');
    await db.exec('RESET ROLE; ALTER TABLE public.jobvance_feedback_responses ENABLE TRIGGER jobvance_feedback_rate_limit;');
    expect(await asOwnerCount()).toBe(1);
  });
  it('leaves reads private: the replay is decided by a definer function, and people still cannot select', async () => {
    const id = randomUUID();
    await insert(priceAnswer(id));
    expect(await inserted(priceAnswer(id))).toBe(0);
    await expect(db.query('SELECT submission_id FROM public.jobvance_feedback_responses')).rejects.toThrow(/permission denied/);
    await asUser(other);
    await expect(db.query('SELECT submission_id FROM public.jobvance_feedback_responses')).rejects.toThrow(/permission denied/);
  });
});

describe('only the signed-in owner can add a row, and nobody but the server side can read one', () => {
  it('lets a person insert their own row, naming themselves or not, but not another person\'s, and sets nothing else the server owns', async () => {
    await asUser(owner);
    await expect(db.query('INSERT INTO public.jobvance_feedback_responses(submission_id,user_id,context,outcome,reason) VALUES(gen_random_uuid(),$1,\'manual\',\'submitted\',\'other\')', [other])).rejects.toThrow(/FEEDBACK_SIGNER_MISMATCH/);
    await db.query('INSERT INTO public.jobvance_feedback_responses(submission_id,user_id,context,outcome,reason) VALUES(gen_random_uuid(),$1,\'manual\',\'submitted\',\'other\')', [owner]);
    expect(await asOwnerCount()).toBe(1);
    await db.exec('RESET ROLE; TRUNCATE public.jobvance_feedback_responses;'); await asUser(owner);
    await expect(db.query('INSERT INTO public.jobvance_feedback_responses(submission_id,created_at,context,outcome,reason) VALUES(gen_random_uuid(),now(),\'manual\',\'submitted\',\'other\')')).rejects.toThrow(/permission denied/);
    await expect(db.query('INSERT INTO public.jobvance_feedback_responses(submission_id,id,context,outcome,reason) VALUES(gen_random_uuid(),gen_random_uuid(),\'manual\',\'submitted\',\'other\')')).rejects.toThrow(/permission denied/);
    expect(await asOwnerCount()).toBe(0);
  });
  it('stores each row under the account that sent it, never the other one', async () => {
    await insert({ context: 'manual', reason: 'other' });
    await asUser(other);
    await insert({ context: 'pricing_leave', step: '/pricing', reason: 'price' });
    await db.exec('RESET ROLE;');
    const rows = (await db.query<{ user_id: string; context: string }>('SELECT user_id, context FROM public.jobvance_feedback_responses ORDER BY context')).rows;
    expect(rows).toEqual([{ user_id: owner, context: 'manual' }, { user_id: other, context: 'pricing_leave' }]);
  });
  it('gives people no select, update or delete on their own rows or anyone else\'s', async () => {
    await insert();
    await asUser(other);
    await insert();
    for (const who of [owner, other]) {
      await asUser(who);
      await expect(db.query('SELECT * FROM public.jobvance_feedback_responses')).rejects.toThrow(/permission denied/);
      await expect(db.query('SELECT count(*) FROM public.jobvance_feedback_responses')).rejects.toThrow(/permission denied/);
      await expect(db.query('UPDATE public.jobvance_feedback_responses SET reason=\'other\'')).rejects.toThrow(/permission denied/);
      await expect(db.query('DELETE FROM public.jobvance_feedback_responses')).rejects.toThrow(/permission denied/);
    }
    expect(await asOwnerCount()).toBe(2);
  });
  it('refuses a signed-out insert and any anonymous access', async () => {
    await db.exec('RESET ROLE; SET ROLE anon;');
    await expect(insert()).rejects.toThrow(/permission denied/);
    await expect(db.query('SELECT * FROM public.jobvance_feedback_responses')).rejects.toThrow(/permission denied/);
    await asUser(null);
    await expect(insert()).rejects.toThrow(/FEEDBACK_SIGNER_MISMATCH/);   // no signer at all: nothing to compare the row with
    await expect(insertFor(owner)).rejects.toThrow(/FEEDBACK_SIGNER_MISMATCH/);
  });
  it('grants insert on the answer columns only, nothing on the server-set ones, and nothing at all to anon or public', async () => {
    await db.exec('RESET ROLE;');
    const can = async (role: string, privilege: string, column?: string) => (await db.query<{ ok: boolean }>(
      column ? 'SELECT has_column_privilege($1, $2, $3, $4) AS ok' : 'SELECT has_table_privilege($1, $2, $3) AS ok',
      column ? [role, 'public.jobvance_feedback_responses', column, privilege] : [role, 'public.jobvance_feedback_responses', privilege])).rows[0].ok;
    for (const column of ['user_id', 'submission_id', 'context', 'step', 'outcome', 'reason', 'price_band', 'job_family', 'contact_ok', 'app_version', 'session_id']) expect(await can('authenticated', 'INSERT', column), column).toBe(true);
    for (const column of ['id', 'created_at']) expect(await can('authenticated', 'INSERT', column), column).toBe(false);
    for (const privilege of ['SELECT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) expect(await can('authenticated', privilege), privilege).toBe(false);
    for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) expect(await can('anon', privilege), `anon ${privilege}`).toBe(false);
    for (const column of ['id', 'user_id', 'reason', 'contact_ok']) { expect(await can('anon', 'SELECT', column)).toBe(false); expect(await can('authenticated', 'SELECT', column)).toBe(false); expect(await can('authenticated', 'UPDATE', column)).toBe(false); }
    // The migration does not touch service_role's privileges (Supabase grants them by default on new public tables; this stand-in database has no such default, so it is not asserted here).
    expect(sql).not.toMatch(/service_role/);
  });
  it('has row-level security on, one insert-only policy, and the indexes', async () => {
    await db.exec('RESET ROLE;');
    expect((await db.query<{ relrowsecurity: boolean }>("SELECT relrowsecurity FROM pg_class WHERE oid='public.jobvance_feedback_responses'::regclass")).rows[0].relrowsecurity).toBe(true);
    const policies = (await db.query<{ policyname: string; cmd: string; roles: string }>("SELECT policyname,cmd,roles::text AS roles FROM pg_policies WHERE tablename='jobvance_feedback_responses'")).rows;
    expect(policies).toHaveLength(1);
    expect(policies[0]).toMatchObject({ policyname: 'jobvance_feedback_owner_insert', cmd: 'INSERT' });
    expect(policies[0].roles).toContain('authenticated');
    const indexes = (await db.query<{ indexdef: string }>("SELECT indexdef FROM pg_indexes WHERE tablename='jobvance_feedback_responses'")).rows.map(item => item.indexdef.replace(/\s+/g, ' '));
    expect(indexes.some(def => /\(created_at\)$/.test(def))).toBe(true);
    expect(indexes.some(def => /\(context, reason\)$/.test(def))).toBe(true);
    expect(indexes.some(def => /UNIQUE INDEX .*\(submission_id\)$/.test(def))).toBe(true);
  });
  it('cascades when the account is deleted, leaving everyone else\'s rows', async () => {
    await insert();
    await insert(dismissal());
    await asUser(other);
    await insert();
    await db.exec('RESET ROLE;');
    await db.query('DELETE FROM auth.users WHERE id=$1', [owner]);
    expect(await asOwnerCount()).toBe(1);
    expect((await db.query<{ user_id: string }>('SELECT user_id FROM public.jobvance_feedback_responses')).rows[0].user_id).toBe(other);
  });
});

describe('a write is bound to the person who answered (round 3)', () => {
  const message = async (action: () => Promise<unknown>) => { try { await action(); return ''; } catch (error) { return String((error as Error).message); } };
  const code = async (action: () => Promise<unknown>) => { try { await action(); return null; } catch (error) { return (error as { code?: string }).code ?? 'unknown'; } };
  const inserted = async (action: () => Promise<unknown>) => Number((await action() as { affectedRows?: number }).affectedRows ?? -1);
  const answer = (id: string, over: Record<string, unknown> = {}) => ({ submission_id: id, context: 'pricing_leave', step: '/pricing', reason: 'price', price_band: 'up_to_5', contact_ok: true, ...over });
  const rowsFor = async (userId: string) => { await db.exec('RESET ROLE;'); return Number((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM public.jobvance_feedback_responses WHERE user_id=$1', [userId])).rows[0].n); };

  describe('a fresh write', () => {
    it('is stored when the row names the signer, under that account', async () => {
      expect(await inserted(() => insertFor(owner, answer(randomUUID())))).toBe(1);
      expect(await rowsFor(owner)).toBe(1);
      expect(await rowsFor(other)).toBe(0);
    });
    it('is refused when the row names someone other than the signer, and nothing is stored under either account', async () => {
      await asUser(owner);
      expect(await message(() => insertFor(other, answer(randomUUID())))).toMatch(/FEEDBACK_SIGNER_MISMATCH/);
      await asUser(owner);
      expect(await code(() => insertFor(other, answer(randomUUID())))).toBe('42501');   // a privilege refusal, which the client counts as a definite refusal
      await asUser(other);   // the session changed after the browser checked: the row still names the first account
      expect(await message(() => insertFor(owner, answer(randomUUID())))).toMatch(/FEEDBACK_SIGNER_MISMATCH/);
      expect(await rowsFor(owner)).toBe(0);
      expect(await rowsFor(other)).toBe(0);
    });
    it('is refused when nobody is signed in (no account on the request), even with an id named', async () => {
      await asUser(null);
      expect(await message(() => insertFor(owner, answer(randomUUID())))).toMatch(/FEEDBACK_SIGNER_MISMATCH/);
      expect(await rowsFor(owner)).toBe(0);
    });
    it('is refused by the insert policy alone as well: with the trigger off the same mismatch is a row-level security refusal', async () => {
      await db.exec('RESET ROLE; ALTER TABLE public.jobvance_feedback_responses DISABLE TRIGGER jobvance_feedback_rate_limit;');
      await asUser(owner);
      expect(await message(() => insertFor(other, answer(randomUUID())))).toMatch(/row-level security/);
      await asUser(other);
      expect(await message(() => insertFor(owner, answer(randomUUID())))).toMatch(/row-level security/);
      await db.exec('RESET ROLE; ALTER TABLE public.jobvance_feedback_responses ENABLE TRIGGER jobvance_feedback_rate_limit;');
      expect(await rowsFor(owner)).toBe(0);
      expect(await rowsFor(other)).toBe(0);
    });
    it('still defaults to the signer for a client that names nobody, and the daily limit still applies to a named row', async () => {
      await insert(answer(randomUUID()));
      await db.exec('RESET ROLE;');
      expect((await db.query<{ user_id: string }>('SELECT user_id FROM public.jobvance_feedback_responses')).rows).toEqual([{ user_id: owner }]);
      await asUser(owner);
      for (let index = 0; index < 9; index += 1) await insertFor(owner);
      expect(await message(() => insertFor(owner))).toMatch(/FEEDBACK_RATE_LIMIT/);
      expect(await rowsFor(owner)).toBe(10);
    });
  });

  describe('an answer that already exists', () => {
    const seed = async () => { const id = randomUUID(); await insertFor(owner, answer(id)); await asUser(owner); return id; };
    it('is replayed for its owner: the exact retry, named or not, succeeds and inserts nothing', async () => {
      const id = await seed();
      expect(await inserted(() => insertFor(owner, answer(id)))).toBe(0);
      expect(await inserted(() => insert(answer(id)))).toBe(0);
      expect(await rowsFor(owner)).toBe(1);
    });
    it('is not acknowledged to a session that is signed by someone else: the exact payload naming the owner is refused, and the stored answer keeps its reply permission', async () => {
      const id = await seed();
      await asUser(other);   // the session changed between the check and the write
      expect(await message(() => insertFor(owner, answer(id)))).toMatch(/FEEDBACK_SIGNER_MISMATCH/);
      expect(await code(() => insertFor(owner, answer(id)))).toBe('42501');
      expect(await rowsFor(owner)).toBe(1);
      expect(await rowsFor(other)).toBe(0);
      await db.exec('RESET ROLE;');
      expect((await db.query<{ user_id: string; contact_ok: boolean; price_band: string }>('SELECT user_id, contact_ok, price_band FROM public.jobvance_feedback_responses')).rows).toEqual([{ user_id: owner, contact_ok: true, price_band: 'up_to_5' }]);
    });
    it('is refused to its owner\'s signature when the row names someone else, and a changed payload from the wrong signer is a signer refusal, not a conflict', async () => {
      const id = await seed();
      expect(await message(() => insertFor(other, answer(id)))).toMatch(/FEEDBACK_SIGNER_MISMATCH/);
      await asUser(other);
      expect(await message(() => insertFor(owner, answer(id, { contact_ok: false })))).toMatch(/FEEDBACK_SIGNER_MISMATCH/);
      expect(await rowsFor(owner)).toBe(1);
      expect(await rowsFor(other)).toBe(0);
    });
    it('keeps the other protections: another account naming itself under the same id is a conflict, and a changed payload from the owner is a conflict', async () => {
      const id = await seed();
      await asUser(other);
      expect(await message(() => insertFor(other, answer(id)))).toMatch(/FEEDBACK_SUBMISSION_CONFLICT/);
      await asUser(owner);
      expect(await message(() => insertFor(owner, answer(id, { contact_ok: false })))).toMatch(/FEEDBACK_SUBMISSION_CONFLICT/);
      expect(await rowsFor(owner)).toBe(1);
      expect(await rowsFor(other)).toBe(0);
    });
    it('replays the tenth answer for its owner at the limit and still refuses a foreign signature on it', async () => {
      for (let index = 0; index < 9; index += 1) await insertFor(owner);
      const tenth = randomUUID();
      expect(await inserted(() => insertFor(owner, answer(tenth)))).toBe(1);
      expect(await inserted(() => insertFor(owner, answer(tenth)))).toBe(0);
      await asUser(other);
      expect(await message(() => insertFor(owner, answer(tenth)))).toMatch(/FEEDBACK_SIGNER_MISMATCH/);
      expect(await rowsFor(owner)).toBe(10);
    });
    it('shows the signer check is what refuses it: with it removed from the function, a foreign signature on an exact retry would be acknowledged as stored (the replay never reaches the policy)', async () => {
      const id = await seed();
      await db.exec('RESET ROLE;');
      const start = sql.indexOf('CREATE FUNCTION public.jobvance_feedback_rate_limit()');
      const end = sql.indexOf('END $$;', start) + 'END $$;'.length;
      const original = sql.slice(start, end).replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION');
      const weakened = original.replace(/IF auth\.uid\(\) IS NULL OR NEW\.user_id IS DISTINCT FROM auth\.uid\(\) THEN[\s\S]*?END IF;/, '');
      expect(weakened).not.toBe(original);
      expect(weakened).not.toContain('FEEDBACK_SIGNER_MISMATCH');
      await db.exec(weakened);
      try {
        await asUser(other);
        expect(await inserted(() => insertFor(owner, answer(id)))).toBe(0);   // no error: the exact retry is skipped and would be acknowledged to the wrong session
      } finally {
        await db.exec('RESET ROLE;'); await db.exec(original);
      }
      await asUser(other);
      expect(await message(() => insertFor(owner, answer(id)))).toMatch(/FEEDBACK_SIGNER_MISMATCH/);   // the migration's own function refuses it again
    });
  });
});

describe('at most 10 rows per person per rolling day', () => {
  it('accepts ten and refuses the eleventh, per person', async () => {
    for (let index = 0; index < 10; index += 1) await insert({ context: 'manual', reason: 'other' });
    await expect(insert({ context: 'manual', reason: 'other' })).rejects.toThrow(/FEEDBACK_RATE_LIMIT/);
    await asUser(other);
    await insert();
    expect(await asOwnerCount()).toBe(11);
  });
  it('counts only the last 24 hours', async () => {
    await db.exec('RESET ROLE;');
    for (let index = 0; index < 10; index += 1) await db.query("INSERT INTO public.jobvance_feedback_responses(submission_id,user_id,created_at,context,outcome,reason) VALUES(gen_random_uuid(),$1, now() - interval '25 hours','manual','submitted','other')", [owner]);
    await asUser(owner);
    await insert();
    await db.exec('RESET ROLE;');
    for (let index = 0; index < 9; index += 1) await db.query("INSERT INTO public.jobvance_feedback_responses(submission_id,user_id,created_at,context,outcome,reason) VALUES(gen_random_uuid(),$1, now() - interval '23 hours','manual','submitted','other')", [owner]);
    await asUser(owner);
    await expect(insert()).rejects.toThrow(/FEEDBACK_RATE_LIMIT/);
  });
  it('lets exactly one of two requests through at nine rows, however they are queued (PGlite runs them one after the other, not on two connections)', async () => {
    for (let index = 0; index < 9; index += 1) await insert();
    const results = await Promise.allSettled([insert(), insert()]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
    expect(String((results.find(result => result.status === 'rejected') as PromiseRejectedResult).reason)).toMatch(/FEEDBACK_RATE_LIMIT/);
    expect(await asOwnerCount()).toBe(10);
  });
  it('is a definer function with an empty search path, taking the per-person advisory lock, that people cannot call', async () => {
    await db.exec('RESET ROLE;');
    const fn = (await db.query<{ prosecdef: boolean; proconfig: string[]; prosrc: string }>("SELECT prosecdef, proconfig, prosrc FROM pg_proc WHERE proname='jobvance_feedback_rate_limit'")).rows[0];
    expect(fn.prosecdef).toBe(true);
    expect(fn.proconfig).toContain('search_path=""');
    expect(fn.prosrc).toContain('pg_advisory_xact_lock(hashtextextended(NEW.user_id::text, 0))');
    expect(fn.prosrc).toContain('pg_advisory_xact_lock(hashtextextended(NEW.submission_id::text, 1))');
    expect(fn.prosrc.indexOf('FEEDBACK_SUBMISSION_CONFLICT')).toBeLessThan(fn.prosrc.indexOf('FEEDBACK_RATE_LIMIT'));   // the replay check runs before the limit
    expect(fn.prosrc.indexOf('FEEDBACK_SIGNER_MISMATCH')).toBeLessThan(fn.prosrc.indexOf('RETURN NULL'));              // the signer is checked before any replay can return
    expect(fn.prosrc.indexOf('FEEDBACK_SIGNER_MISMATCH')).toBeLessThan(fn.prosrc.indexOf('pg_advisory_xact_lock'));
    await asUser(owner);
    await expect(db.query('SELECT public.jobvance_feedback_rate_limit()')).rejects.toThrow(/permission denied/);
  });
});
