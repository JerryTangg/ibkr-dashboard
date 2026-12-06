// One-time deployment provisioning. The secret is supplied by the Site owner
// through production configuration, never by a visitor or a source migration.
export async function provisionHostedAccess(request: Request, env: Cloudflare.Env, actor: string) {
  if (!env.ACCESS_PROVISIONING || !env.DB) return;
  const db = env.DB;
  if (await db.prepare('SELECT id FROM access_config WHERE id=1').first()) return;
  const input: unknown = JSON.parse(env.ACCESS_PROVISIONING);
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('INVALID_ACCESS_PROVISIONING');
  const value = input as Record<string, unknown>;
  const hash = /^scrypt\$32768\$8\$3\$[a-f0-9]{64}\$[a-f0-9]{64}$/;
  if (typeof value.origin !== 'string' || new URL(value.origin).origin !== value.origin || !value.origin.startsWith('https://') ||
      typeof value.owner_id !== 'string' || !value.owner_id || value.owner_id === 'local_owner' ||
      typeof value.password_hash !== 'string' || !hash.test(value.password_hash) ||
      typeof value.answer_hash !== 'string' || !hash.test(value.answer_hash) || value.password_hash === value.answer_hash ||
      typeof value.question !== 'string' || !value.question.trim() || value.question.length > 200 ||
      typeof value.version !== 'string' || !/^[a-f0-9]{64}$/.test(value.version)) throw Error('INVALID_ACCESS_PROVISIONING');
  if (env.LOCAL_DEVELOPMENT === '1' || actor !== value.owner_id || new URL(request.url).origin !== value.origin) return;
  // Never reopen initialization after deletion or overwrite a reset password.
  if (await db.prepare('SELECT id FROM access_bootstrap WHERE id=1').first()) {
    if (await db.prepare('SELECT id FROM access_config WHERE id=1').first()) return;
    throw Error('ACCESS_PROVISIONING_CLOSED');
  }
  const claim = crypto.randomUUID();
  await db.batch([
    db.prepare('INSERT OR IGNORE INTO access_bootstrap(id,claim) VALUES(1,?)').bind(claim),
    db.prepare('INSERT OR IGNORE INTO access_config(id,owner_id,password_hash,answer_hash,question,version) SELECT 1,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM access_bootstrap WHERE id=1 AND claim=?)')
      .bind(value.owner_id, value.password_hash, value.answer_hash, value.question.trim(), value.version, claim),
  ]);
  const saved = await db.prepare('SELECT owner_id FROM access_config WHERE id=1').first<{owner_id: string}>();
  if (saved?.owner_id !== actor) throw Error('ACCESS_PROVISIONING_FAILED');
}
