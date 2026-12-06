// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { CONTEXT_REASONS, FEEDBACK_CONTEXTS, FEEDBACK_OUTCOMES, FEEDBACK_REASONS, PRICE_BANDS, DETAIL_MAX } from '../../lib/feedback-codes';

/**
 * The drop-off questionnaire's table (design of 6 Dec 2026), run against a real Postgres (PGlite): the check constraints, the insert-only row-level
 * security for signed-in people, the column-level grant, the 10-rows-a-day limit and the cascade. All data is fictional.
 */
const MIGRATION = 'supabase/migrations/20261206090000_jobvance_feedback_responses.sql';
let db: PGlite, sql = '';
const owner = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';

async function asUser(id: string | null) {
  await db.exec('RESET ROLE; SET ROLE authenticated;');
  await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [id ?? '']);
}
const row = (over: Record<string, unknown> = {}) => ({ context: 'onboarding_leave', step: 'roles', outcome: 'submitted', reason: 'no_fit_jobs', price_band: null, detail: null, contact_ok: false, app_version: null, session_id: null, ...over });
async function insert(values: Record<string, unknown> = {}) {
  const v = row(values);
  return db.query('INSERT INTO public.jobvance_feedback_responses(context,step,outcome,reason,price_band,detail,contact_ok,app_version,session_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [v.context, v.step, v.outcome, v.reason, v.price_band, v.detail, v.contact_ok, v.app_version, v.session_id]);
}
const asOwnerCount = async () => { await db.exec('RESET ROLE;'); return Number((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM public.jobvance_feedback_responses')).rows[0].n); };
const list = (text: string) => [...text.matchAll(/'([a-z0-9_]+)'/g)].map(match => match[1]);
/** The values of `<column> ... IN (...)` in the migration, or of the first IN list on the column's line. */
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
  it('contexts, reasons, outcomes and price chips match the check constraints', () => {
    expect(constraintValues('context').sort()).toEqual([...FEEDBACK_CONTEXTS].sort());
    expect(constraintValues('outcome').sort()).toEqual([...FEEDBACK_OUTCOMES].sort());
    expect(constraintValues('price_band').sort()).toEqual(PRICE_BANDS.map(item => item.code).sort());
    const reasonLine = sql.split('\n').find(line => /^\s*reason text/.test(line)) ?? '';
    expect(list(reasonLine.match(/IN \(([^)]*)\)/)?.[1] ?? '').sort()).toEqual([...FEEDBACK_REASONS].sort());
    expect(sql).toContain(`BETWEEN 1 AND ${DETAIL_MAX}`);
  });
  it('every context offers only reasons the table accepts', () => {
    for (const context of FEEDBACK_CONTEXTS) for (const reason of CONTEXT_REASONS[context]) expect(FEEDBACK_REASONS).toContain(reason);
  });
});

describe('the table accepts what the client sends and refuses the rest', () => {
  it('stores a submitted answer and a dismissal, with the server filling id, time and owner', async () => {
    await insert();
    await insert({ context: 'pricing_leave', step: '/pricing', outcome: 'dismissed', reason: null });
    await insert({ context: 'pricing_leave', step: '/pricing', reason: 'price', price_band: 'up_to_5', detail: null, contact_ok: true });
    await db.exec('RESET ROLE;');
    const rows = (await db.query<{ user_id: string; created_at: Date; id: string; outcome: string }>('SELECT * FROM public.jobvance_feedback_responses ORDER BY created_at, outcome')).rows;
    expect(rows).toHaveLength(3);
    for (const stored of rows) { expect(stored.user_id).toBe(owner); expect(stored.id).toMatch(/^[0-9a-f-]{36}$/); expect(stored.created_at).toBeInstanceOf(Date); }
  });
  it('rejects unknown codes and out-of-range text', async () => {
    await expect(insert({ context: 'checkout' })).rejects.toThrow(/check constraint/);
    await expect(insert({ outcome: 'later' })).rejects.toThrow(/check constraint/);
    await expect(insert({ reason: 'bored' })).rejects.toThrow(/check constraint/);
    await expect(insert({ price_band: 'cheap' })).rejects.toThrow(/check constraint/);
    await expect(insert({ detail: 'x'.repeat(DETAIL_MAX + 1) })).rejects.toThrow(/check constraint/);
    await expect(insert({ detail: '' })).rejects.toThrow(/check constraint/);
    await expect(insert({ detail: ' padded ' })).rejects.toThrow(/check constraint/);
    await expect(insert({ app_version: 'v'.repeat(41) })).rejects.toThrow(/check constraint/);
    await expect(insert({ session_id: 's'.repeat(65) })).rejects.toThrow(/check constraint/);
    await insert({ detail: 'x'.repeat(DETAIL_MAX) });
  });
  it('requires a reason for a submitted answer, and allows none for a dismissal', async () => {
    await expect(insert({ outcome: 'submitted', reason: null })).rejects.toThrow(/jobvance_feedback_reason_when_submitted/);
    await insert({ outcome: 'dismissed', reason: null });
  });
  it('keeps a query string or fragment out of step', async () => {
    await expect(insert({ step: '/pricing?plan=x' })).rejects.toThrow(/check constraint/);
    await expect(insert({ step: '/pricing#passes' })).rejects.toThrow(/check constraint/);
    await expect(insert({ step: 'two words' })).rejects.toThrow(/check constraint/);
    await insert({ step: null });
    await insert({ step: '/pricing' });
  });
  it('defaults the contact choice to no', async () => {
    await db.query("INSERT INTO public.jobvance_feedback_responses(context,outcome,reason) VALUES('manual','submitted','other')");
    await db.exec('RESET ROLE;');
    expect((await db.query<{ contact_ok: boolean }>('SELECT contact_ok FROM public.jobvance_feedback_responses')).rows[0].contact_ok).toBe(false);
  });
});

describe('only the signed-in owner can add a row, and nobody but the server side can read one', () => {
  it('lets a person insert their own row but not another person\'s, and sets nothing the server owns', async () => {
    await asUser(owner);
    await expect(db.query('INSERT INTO public.jobvance_feedback_responses(user_id,context,outcome,reason) VALUES($1,\'manual\',\'submitted\',\'other\')', [other])).rejects.toThrow(/permission denied/);
    await expect(db.query('INSERT INTO public.jobvance_feedback_responses(created_at,context,outcome,reason) VALUES(now(),\'manual\',\'submitted\',\'other\')')).rejects.toThrow(/permission denied/);
    await expect(db.query('INSERT INTO public.jobvance_feedback_responses(id,context,outcome,reason) VALUES(gen_random_uuid(),\'manual\',\'submitted\',\'other\')')).rejects.toThrow(/permission denied/);
  });
  it('gives people no select, update or delete', async () => {
    await insert();
    await expect(db.query('SELECT * FROM public.jobvance_feedback_responses')).rejects.toThrow(/permission denied/);
    await expect(db.query('UPDATE public.jobvance_feedback_responses SET reason=\'other\'')).rejects.toThrow(/permission denied/);
    await expect(db.query('DELETE FROM public.jobvance_feedback_responses')).rejects.toThrow(/permission denied/);
    expect(await asOwnerCount()).toBe(1);
  });
  it('refuses a signed-out insert and any anonymous access', async () => {
    await db.exec('RESET ROLE; SET ROLE anon;');
    await expect(insert()).rejects.toThrow(/permission denied/);
    await expect(db.query('SELECT * FROM public.jobvance_feedback_responses')).rejects.toThrow(/permission denied/);
    await asUser(null);
    await expect(insert()).rejects.toThrow(/null value|row-level security|violates/);
  });
  it('has row-level security on, one insert-only policy, and the three indexes', async () => {
    await db.exec('RESET ROLE;');
    expect((await db.query<{ relrowsecurity: boolean }>("SELECT relrowsecurity FROM pg_class WHERE oid='public.jobvance_feedback_responses'::regclass")).rows[0].relrowsecurity).toBe(true);
    const policies = (await db.query<{ policyname: string; cmd: string; roles: string }>("SELECT policyname,cmd,roles::text AS roles FROM pg_policies WHERE tablename='jobvance_feedback_responses'")).rows;
    expect(policies).toHaveLength(1);
    expect(policies[0]).toMatchObject({ policyname: 'jobvance_feedback_owner_insert', cmd: 'INSERT' });
    expect(policies[0].roles).toContain('authenticated');
    const indexes = (await db.query<{ indexdef: string }>("SELECT indexdef FROM pg_indexes WHERE tablename='jobvance_feedback_responses'")).rows.map(item => item.indexdef.replace(/\s+/g, ' '));
    expect(indexes.some(def => /\(created_at\)$/.test(def))).toBe(true);
    expect(indexes.some(def => /\(context, reason\)$/.test(def))).toBe(true);
  });
  it('cascades when the account is deleted', async () => {
    await insert();
    await db.exec('RESET ROLE;');
    await db.query('DELETE FROM auth.users WHERE id=$1', [owner]);
    expect(await asOwnerCount()).toBe(0);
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
    for (let index = 0; index < 10; index += 1) await db.query("INSERT INTO public.jobvance_feedback_responses(user_id,created_at,context,outcome,reason) VALUES($1, now() - interval '25 hours','manual','submitted','other')", [owner]);
    await asUser(owner);
    await insert();
    await db.exec('RESET ROLE;');
    for (let index = 0; index < 9; index += 1) await db.query("INSERT INTO public.jobvance_feedback_responses(user_id,created_at,context,outcome,reason) VALUES($1, now() - interval '23 hours','manual','submitted','other')", [owner]);
    await asUser(owner);
    await expect(insert()).rejects.toThrow(/FEEDBACK_RATE_LIMIT/);
  });
  it('is a definer function with an empty search path that people cannot call', async () => {
    await db.exec('RESET ROLE;');
    const fn = (await db.query<{ prosecdef: boolean; proconfig: string[] }>("SELECT prosecdef, proconfig FROM pg_proc WHERE proname='jobvance_feedback_rate_limit'")).rows[0];
    expect(fn.prosecdef).toBe(true);
    expect(fn.proconfig).toContain('search_path=""');
    await asUser(owner);
    await expect(db.query('SELECT public.jobvance_feedback_rate_limit()')).rejects.toThrow(/permission denied/);
  });
});
