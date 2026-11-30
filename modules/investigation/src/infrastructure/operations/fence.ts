import { executorOf, type PersistenceHandle } from '@sdris/database';
import { sql } from 'drizzle-orm';

/**
 * The F1 write fence (S0-06 specification 6.2): a persistent credential and privilege fence in the database
 * catalogue. This file holds the executable parts: the statements that establish the fence, the effective-privilege
 * check that judges it, and the activation gate that holds writes whenever the evidence is not clean. Nothing here
 * starts or stops a process, reads a secret store or decides anything for an operator; those are runbook
 * procedures (docs/runbooks/audit-activation-and-recovery.md) and are not claimed as tested mechanisms.
 *
 * Everything here runs as a privileged administrator (the migration or recovery role), never as the audited writer.
 */
export const PROTECTED_TABLES = [
  'uut',
  'test_attempt',
  'investigation_case',
  'case_test_attempt_link',
  'audit_record',
] as const;
export const DOMAIN_TABLES = PROTECTED_TABLES.filter((t) => t !== 'audit_record');
const SCHEMA = 'investigation';

export interface FenceConfig {
  /** The dedicated audited-writer login role (proposed name `sdris_investigation_writer`). */
  readonly writerRole: string;
  /** The non-login role that owns the schema, tables and trigger functions (the migration owner). */
  readonly ownerRole: string;
  /** Every legacy login role that must stop working. Their credentials are made unusable. */
  readonly legacyLoginRoles: readonly string[];
  /** Roles that bypass by design (superuser and the like). Listed, never silently accepted. */
  readonly documentedBypassRoles: readonly string[];
}

export type FenceFindingCode =
  | 'unsupported_server_version'
  | 'protected_tables_missing'
  | 'writer_role_invalid'
  | 'writer_login_disabled'
  | 'owner_role_invalid'
  | 'owner_can_login'
  | 'schema_not_owned_by_owner'
  | 'table_not_owned_by_owner'
  | 'function_not_owned_by_owner'
  | 'legacy_login_enabled'
  | 'effective_write_path'
  | 'writer_role_membership'
  | 'ownership_path'
  | 'public_write_grant'
  | 'default_privilege_write'
  | 'security_definer_write_path'
  | 'undocumented_bypass_attribute'
  | 'writer_overprivileged'
  | 'writer_underprivileged';

export interface FenceFinding {
  readonly code: FenceFindingCode;
  readonly role?: string;
  /** The assumable or inherited role through which the path exists. */
  readonly via?: string;
  readonly table?: string;
  readonly privilege?: string;
  readonly detail?: string;
}

export interface FenceReport {
  readonly ok: boolean;
  readonly findings: readonly FenceFinding[];
  /** Roles with an effective write path that the check accepts: the writer role plus documented bypass roles. */
  readonly effectiveWriters: readonly string[];
  /** Sessions of legacy roles seen now. Observability only: never evidence of a fence. */
  readonly legacySessions: number;
}

const ROLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;
export function assertRoleName(name: string): string {
  if (typeof name !== 'string' || !ROLE_NAME.test(name)) {
    throw new Error('A role name must be lower-case letters, digits and underscores (max 63).');
  }
  return name;
}
const q = (identifier: string): string => `"${assertRoleName(identifier)}"`;
const table = (name: string): string => `${SCHEMA}.${name}`;

/**
 * The statements that establish F1 (specification 6.2 steps 2 and 3), in order. They are idempotent and never
 * contain a password: the writer's credential is set separately and only from a secret scope. Applying them is the
 * administrator's act; the tests apply them to a disposable database.
 */
export function fenceStatements(config: FenceConfig): string[] {
  const writer = q(config.writerRole);
  const owner = q(config.ownerRole);
  const statements: string[] = [
    // The non-login owner (precondition F1.3). Created only if missing.
    `do $$ begin if not exists (select 1 from pg_roles where rolname = '${config.ownerRole}') then create role ${owner} nologin; end if; end $$`,
    `do $$ begin if not exists (select 1 from pg_roles where rolname = '${config.writerRole}') then create role ${writer} login nosuperuser nocreatedb nocreaterole noinherit nobypassrls; end if; end $$`,
    `alter schema ${SCHEMA} owner to ${owner}`,
    ...PROTECTED_TABLES.map((t) => `alter table ${table(t)} owner to ${owner}`),
    `do $$ declare f record; begin for f in select p.oid::regprocedure as fn from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = '${SCHEMA}' loop execute format('alter function %s owner to %I', f.fn, '${config.ownerRole}'); end loop; end $$`,
    // Nothing is public, and no future table is public either.
    `revoke all on schema ${SCHEMA} from public`,
    ...PROTECTED_TABLES.map((t) => `revoke all on ${table(t)} from public`),
    `alter default privileges for role ${owner} in schema ${SCHEMA} revoke all on tables from public`,
    // Every legacy login role: no write privilege, no login (catalogue changes, so they persist across restarts).
    ...config.legacyLoginRoles.flatMap((role) => [
      `revoke all on all tables in schema ${SCHEMA} from ${q(role)}`,
      `revoke ${writer} from ${q(role)}`,
      `alter role ${q(role)} nologin`,
    ]),
    ...writerGrantStatements(config),
    // End the sessions that already exist: a catalogue change does not disconnect them.
    ...config.legacyLoginRoles.map(
      (role) =>
        `select pg_terminate_backend(pid) from pg_stat_activity where usename = '${assertRoleName(role)}' and pid <> pg_backend_pid()`,
    ),
  ];
  return statements;
}

/** The least privileges of the audited writer (specification 6.2 F1.1, SI-8): exactly what the adapters use. */
export function writerGrantStatements(config: FenceConfig): string[] {
  const writer = q(config.writerRole);
  return [
    `grant usage on schema ${SCHEMA} to ${writer}`,
    ...DOMAIN_TABLES.map((t) => `grant select, insert on ${table(t)} to ${writer}`),
    `grant update (version) on ${table('investigation_case')} to ${writer}`,
    `grant insert on ${table('audit_record')} to ${writer}`,
    // The login is enabled LAST: a failure while granting leaves a writer that still cannot connect.
    `alter role ${writer} login`,
  ];
}

/** Suspends the writer's write grants (WRITE HOLD, part (a)). The fence itself is untouched. */
export function suspendWriterStatements(config: FenceConfig): string[] {
  const writer = q(config.writerRole);
  return [
    ...PROTECTED_TABLES.map(
      (t) => `revoke insert, update, delete, truncate on ${table(t)} from ${writer}`,
    ),
    `revoke update (version) on ${table('investigation_case')} from ${writer}`,
  ];
}

/**
 * WRITE HOLD for the writer (specification 6.2 step 7(a)) as an EFFECTIVE block. Suspending the writer's own grants is
 * not enough: privileges inherited from a group, or reachable with SET ROLE, remain. So the hold also removes every
 * membership of the writer, disables its login and ends its sessions. The fence for every other role is untouched.
 */
export function holdWriterStatements(config: FenceConfig): string[] {
  const writer = q(config.writerRole);
  return [
    // Closing the login first stops a reconnect while the rest is applied; ending sessions comes last for the same reason.
    `alter role ${writer} nologin`,
    `do $$ declare m record; begin for m in select pg_get_userbyid(roleid) as grp from pg_auth_members where member = '${config.writerRole}'::regrole loop execute format('revoke %I from %I', m.grp, '${config.writerRole}'); end loop; end $$`,
    ...suspendWriterStatements(config),
    `select pg_terminate_backend(pid) from pg_stat_activity where usename = '${config.writerRole}' and pid <> pg_backend_pid()`,
  ];
}

/** Observes whether the hold closed every write path of the writer. Returns the paths still open (empty = enforced). */
export async function verifyWriterHeld(
  persistence: PersistenceHandle,
  config: FenceConfig,
): Promise<string[]> {
  const executor = executorOf(persistence);
  const open: string[] = [];
  const role = (
    await executor.execute<{ oid: number; canlogin: boolean }>(
      sql`select oid::int as oid, rolcanlogin as canlogin from pg_roles where rolname = ${config.writerRole}`,
    )
  ).rows[0];
  if (!role) return ['the writer role does not exist'];
  if (role.canlogin) open.push('the writer role can still log in');
  // Session termination is asynchronous and its result is not trusted: observe that no session of the writer is left.
  let sessions = 0;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    sessions = (
      await executor.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_stat_activity where usename = ${config.writerRole} and pid <> pg_backend_pid()`,
      )
    ).rows[0]!.n;
    if (sessions === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (sessions > 0) open.push(`${sessions} session(s) of the writer are still connected`);
  const memberships = (
    await executor.execute<{ n: number }>(
      sql`select count(*)::int as n from pg_auth_members where member = ${role.oid}::oid`,
    )
  ).rows[0]!.n;
  if (memberships > 0) open.push('the writer still belongs to other roles');
  const privileges = (
    await executor.execute<{ tbl: string; priv: string }>(
      sql`select c.relname::text as tbl, p.priv from pg_class c join pg_namespace n on n.oid = c.relnamespace
          cross join (values ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) p(priv)
          where n.nspname = ${SCHEMA} and c.relkind in ('r', 'p') and has_table_privilege(${role.oid}::oid, c.oid, p.priv)`,
    )
  ).rows;
  for (const p of privileges) open.push(`the writer can still ${p.priv} ${p.tbl}`);
  const columns = (
    await executor.execute<{ tbl: string; col: string }>(
      sql`select c.relname::text as tbl, a.attname::text as col from pg_class c join pg_namespace n on n.oid = c.relnamespace
          join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
          where n.nspname = ${SCHEMA} and c.relkind in ('r', 'p') and has_column_privilege(${role.oid}::oid, c.oid, a.attnum, 'UPDATE')`,
    )
  ).rows;
  for (const c of columns) open.push(`the writer can still UPDATE ${c.tbl}.${c.col}`);
  return open;
}

export async function runStatement(
  persistence: PersistenceHandle,
  statement: string,
): Promise<void> {
  await executorOf(persistence).execute(sql.raw(statement));
}

export async function runStatements(
  persistence: PersistenceHandle,
  statements: readonly string[],
): Promise<void> {
  const executor = executorOf(persistence);
  for (const statement of statements) await executor.execute(sql.raw(statement));
}

interface Row {
  [column: string]: unknown;
}

/** The effective-privilege check (specification 6.2 F1.4, SI-5). Read-only. */
export async function verifyFence(
  persistence: PersistenceHandle,
  config: FenceConfig,
): Promise<FenceReport> {
  const executor = executorOf(persistence);
  const rows = async <T extends Row>(query: ReturnType<typeof sql>): Promise<T[]> =>
    (await executor.execute<T>(query)).rows as T[];
  const findings: FenceFinding[] = [];
  const add = (finding: FenceFinding) => findings.push(finding);
  const bypass = new Set(config.documentedBypassRoles);

  const version = Number(
    (await rows<Row>(sql`select current_setting('server_version_num') as v`))[0]!.v,
  );
  if (version < 160000) {
    add({
      code: 'unsupported_server_version',
      detail: 'role membership options need PostgreSQL 16 or later',
    });
    return { ok: false, findings, effectiveWriters: [], legacySessions: 0 };
  }

  const roles = await rows<{
    oid: number;
    rolname: string;
    rolsuper: boolean;
    rolcreaterole: boolean;
    rolbypassrls: boolean;
    rolcanlogin: boolean;
  }>(
    sql`select oid::int as oid, rolname::text as rolname, rolsuper, rolcreaterole, rolbypassrls, rolcanlogin from pg_roles`,
  );
  const byName = new Map(roles.map((r) => [r.rolname, r]));
  const byOid = new Map(roles.map((r) => [r.oid, r]));
  const edges = await rows<{ roleid: number; member: number }>(
    sql`select roleid::int as roleid, member::int as member from pg_auth_members where set_option or inherit_option`,
  );
  /** Every role `start` can use: inherited or reachable by SET ROLE, transitively. */
  const closure = (start: number): number[] => {
    const seen = new Set<number>();
    const queue = [start];
    while (queue.length) {
      const current = queue.pop()!;
      for (const edge of edges) {
        if (edge.member === current && !seen.has(edge.roleid)) {
          seen.add(edge.roleid);
          queue.push(edge.roleid);
        }
      }
    }
    return [...seen];
  };

  const writer = byName.get(config.writerRole);
  const owner = byName.get(config.ownerRole);
  if (
    writer &&
    !writer.rolcanlogin &&
    !writer.rolsuper &&
    !writer.rolcreaterole &&
    !writer.rolbypassrls
  ) {
    // A held writer is NOLOGIN on purpose (holdWriterStatements); activation re-enables it only after the check passes.
    add({ code: 'writer_login_disabled', role: config.writerRole });
  } else if (!writer || writer.rolsuper || writer.rolcreaterole || writer.rolbypassrls) {
    add({
      code: 'writer_role_invalid',
      role: config.writerRole,
      detail: 'must exist, log in and carry no bypass attribute',
    });
  }
  if (!owner) add({ code: 'owner_role_invalid', role: config.ownerRole, detail: 'does not exist' });
  else if (owner.rolcanlogin) add({ code: 'owner_can_login', role: config.ownerRole });

  const tables = await rows<{ oid: number; relname: string; owner: string }>(
    sql`select c.oid::int as oid, c.relname::text as relname, pg_get_userbyid(c.relowner)::text as owner
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = ${SCHEMA} and c.relkind in ('r', 'p')`,
  );
  const present = new Set(tables.map((t) => t.relname));
  for (const name of PROTECTED_TABLES) {
    if (!present.has(name)) add({ code: 'protected_tables_missing', table: name });
  }
  const protectedTables = tables.filter((t) =>
    (PROTECTED_TABLES as readonly string[]).includes(t.relname),
  );
  for (const t of protectedTables) {
    if (t.owner !== config.ownerRole)
      add({ code: 'table_not_owned_by_owner', table: t.relname, role: t.owner });
  }
  const schemaOwner = (
    await rows<{ owner: string }>(
      sql`select pg_get_userbyid(nspowner)::text as owner from pg_namespace where nspname = ${SCHEMA}`,
    )
  )[0]?.owner;
  if (schemaOwner !== config.ownerRole)
    add({ code: 'schema_not_owned_by_owner', role: schemaOwner });
  for (const fn of await rows<{ fn: string; owner: string }>(
    sql`select p.oid::regprocedure::text as fn, pg_get_userbyid(p.proowner)::text as owner from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = ${SCHEMA}`,
  )) {
    if (fn.owner !== config.ownerRole)
      add({ code: 'function_not_owned_by_owner', role: fn.owner, detail: fn.fn });
  }

  for (const legacy of config.legacyLoginRoles) {
    if (byName.get(legacy)?.rolcanlogin) add({ code: 'legacy_login_enabled', role: legacy });
  }

  // Privilege matrix for every role, table and write privilege, and every column UPDATE. Superuser, ownership,
  // PUBLIC and role inheritance are all folded in by PostgreSQL itself.
  const tableOids = protectedTables.map((t) => t.oid);
  const tableNames = new Map(protectedTables.map((t) => [t.oid, t.relname]));
  const matrix =
    tableOids.length === 0
      ? []
      : await rows<{ role: number; tbl: number; priv: string; allowed: boolean }>(
          sql`select r.oid::int as role, c.oid::int as tbl, p.priv, has_table_privilege(r.oid, c.oid, p.priv) as allowed
        from pg_roles r cross join pg_class c
        cross join (values ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) p(priv)
        where c.oid in (${sql.join(
          tableOids.map((o) => sql`${o}`),
          sql`, `,
        )})`,
        );
  const columns =
    tableOids.length === 0
      ? []
      : await rows<{ role: number; tbl: number; col: string }>(
          sql`select r.oid::int as role, c.oid::int as tbl, a.attname::text as col
        from pg_roles r cross join pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
        where c.oid in (${sql.join(
          tableOids.map((o) => sql`${o}`),
          sql`, `,
        )})
          and has_column_privilege(r.oid, c.oid, a.attnum, 'UPDATE')`,
        );
  const hasWrite = (role: number): Array<{ table: string; privilege: string }> => [
    ...matrix
      .filter((m) => m.role === role && m.allowed)
      .map((m) => ({ table: tableNames.get(m.tbl)!, privilege: m.priv })),
    ...columns
      .filter((c) => c.role === role)
      .map((c) => ({ table: tableNames.get(c.tbl)!, privilege: `UPDATE(${c.col})` })),
  ];
  const ownsProtected = (roleName: string) => protectedTables.some((t) => t.owner === roleName);

  const effectiveWriters = new Set<string>(writer ? [writer.rolname] : []);
  // A configured legacy role is judged as if it could log in: NOLOGIN is one control, and a re-enabled login or a
  // forgotten ALTER ROLE must not reopen a write path.
  const isSubject = (r: { rolcanlogin: boolean; rolname: string }) =>
    r.rolname !== config.writerRole &&
    (r.rolcanlogin || config.legacyLoginRoles.includes(r.rolname));
  for (const login of roles.filter(isSubject)) {
    const reach = closure(login.oid);
    const candidates = [login.oid, ...reach];
    const isBypass = bypass.has(login.rolname);
    for (const candidate of candidates) {
      const candidateRole = byOid.get(candidate)!;
      if (candidate !== login.oid && candidateRole.rolname === config.writerRole) {
        if (!isBypass)
          add({ code: 'writer_role_membership', role: login.rolname, via: candidateRole.rolname });
      }
      for (const w of hasWrite(candidate)) {
        if (isBypass) {
          effectiveWriters.add(login.rolname);
          continue;
        }
        if (candidateRole.rolname === config.writerRole) continue;
        add({
          code: 'effective_write_path',
          role: login.rolname,
          ...(candidate === login.oid ? {} : { via: candidateRole.rolname }),
          table: w.table,
          privilege: w.privilege,
        });
      }
      if (!isBypass && ownsProtected(candidateRole.rolname)) {
        add({
          code: 'ownership_path',
          role: login.rolname,
          ...(candidate === login.oid ? {} : { via: candidateRole.rolname }),
        });
      }
    }
  }
  for (const role of roles.filter(
    (r) => r.rolcanlogin && (r.rolsuper || r.rolbypassrls || r.rolcreaterole),
  )) {
    if (role.rolname !== config.writerRole && !bypass.has(role.rolname)) {
      add({ code: 'undocumented_bypass_attribute', role: role.rolname });
    }
  }
  for (const name of bypass) {
    if (!byName.has(name))
      add({
        code: 'undocumented_bypass_attribute',
        role: name,
        detail: 'documented but not a role',
      });
  }

  // PUBLIC grants (table and column ACLs) and default privileges for tables created later.
  for (const g of await rows<{ relname: string; privilege_type: string }>(
    sql`select c.relname::text as relname, a.privilege_type::text as privilege_type
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
        where n.nspname = ${SCHEMA} and c.relkind in ('r', 'p') and a.grantee = 0
          and a.privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')`,
  )) {
    add({ code: 'public_write_grant', table: g.relname, privilege: g.privilege_type });
  }
  for (const g of await rows<{ relname: string; attname: string }>(
    sql`select c.relname::text as relname, at.attname::text as attname
        from pg_attribute at join pg_class c on c.oid = at.attrelid join pg_namespace n on n.oid = c.relnamespace
        cross join lateral aclexplode(at.attacl) a
        where n.nspname = ${SCHEMA} and a.grantee = 0 and a.privilege_type = 'UPDATE'`,
  )) {
    add({ code: 'public_write_grant', table: g.relname, privilege: `UPDATE(${g.attname})` });
  }
  for (const d of await rows<{ grantee: number; privilege_type: string; creator: string }>(
    sql`select a.grantee::int as grantee, a.privilege_type::text as privilege_type, pg_get_userbyid(d.defaclrole)::text as creator
        from pg_default_acl d
        left join pg_namespace n on n.oid = d.defaclnamespace
        cross join lateral aclexplode(d.defaclacl) a
        where d.defaclobjtype = 'r' and (d.defaclnamespace = 0 or n.nspname = ${SCHEMA})
          and a.privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')`,
  )) {
    const name = d.grantee === 0 ? 'PUBLIC' : byOid.get(d.grantee)?.rolname;
    // A default privilege of the owner to itself is implicit; any other grantee gets write access to future tables.
    if (
      name !== undefined &&
      name !== d.creator &&
      name !== config.writerRole &&
      !bypass.has(name)
    ) {
      add({
        code: 'default_privilege_write',
        role: name,
        privilege: d.privilege_type,
        detail: `created by ${d.creator}`,
      });
    }
  }

  // SECURITY DEFINER functions that a non-writer login role can run and whose owner can write the tables.
  const definers = await rows<{ oid: number; fn: string; owner: number }>(
    sql`select p.oid::int as oid, p.oid::regprocedure::text as fn, p.proowner::int as owner
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where p.prosecdef and n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')`,
  );
  for (const fn of definers) {
    if (hasWrite(fn.owner).length === 0) continue;
    for (const login of roles.filter((r) => isSubject(r) && !bypass.has(r.rolname))) {
      // EXECUTE is judged over the login's own privileges AND every role it can assume: a NOLOGIN group that alone
      // holds EXECUTE, reached with SET ROLE (inherit false), is a path although has_function_privilege(login) is false.
      for (const candidate of [login.oid, ...closure(login.oid)]) {
        const executable = (
          await rows<{ ok: boolean }>(
            sql`select has_function_privilege(${candidate}::oid, ${fn.oid}::oid, 'EXECUTE') as ok`,
          )
        )[0]!.ok;
        if (!executable) continue;
        add({
          code: 'security_definer_write_path',
          role: login.rolname,
          ...(candidate === login.oid ? {} : { via: byOid.get(candidate)!.rolname }),
          detail: fn.fn,
        });
        break;
      }
    }
  }

  // The writer holds exactly the least privileges: nothing more (SI-8) and nothing less (the positive control).
  if (writer) {
    const allowedBy = (priv: string, tbl: string) =>
      matrix.some(
        (m) =>
          m.role === writer.oid && m.priv === priv && tableNames.get(m.tbl) === tbl && m.allowed,
      );
    const writerColumns = columns.filter((c) => c.role === writer.oid);
    const extra = (message: string, tbl?: string, privilege?: string) =>
      add({
        code: 'writer_overprivileged',
        role: writer.rolname,
        ...(tbl ? { table: tbl } : {}),
        ...(privilege ? { privilege } : {}),
        detail: message,
      });
    for (const t of PROTECTED_TABLES) {
      if (!present.has(t)) continue;
      if (allowedBy('DELETE', t)) extra('DELETE is not allowed', t, 'DELETE');
      if (allowedBy('TRUNCATE', t)) extra('TRUNCATE is not allowed', t, 'TRUNCATE');
      if (!allowedBy('INSERT', t))
        add({
          code: 'writer_underprivileged',
          role: writer.rolname,
          table: t,
          privilege: 'INSERT',
        });
    }
    for (const c of writerColumns) {
      if (!(tableNames.get(c.tbl) === 'investigation_case' && c.col === 'version')) {
        extra(
          'UPDATE is allowed on the case version column only',
          tableNames.get(c.tbl),
          `UPDATE(${c.col})`,
        );
      }
    }
    if (
      !writerColumns.some(
        (c) => tableNames.get(c.tbl) === 'investigation_case' && c.col === 'version',
      )
    ) {
      add({
        code: 'writer_underprivileged',
        role: writer.rolname,
        table: 'investigation_case',
        privilege: 'UPDATE(version)',
      });
    }
    const extras = await rows<{ priv: string; tbl: string; allowed: boolean }>(
      sql`select p.priv, c.relname::text as tbl, has_table_privilege(${writer.oid}::oid, c.oid, p.priv) as allowed
          from pg_class c join pg_namespace n on n.oid = c.relnamespace
          cross join (values ('SELECT'), ('REFERENCES'), ('TRIGGER')) p(priv)
          where n.nspname = ${SCHEMA} and c.relkind in ('r', 'p')`,
    );
    for (const e of extras) {
      if (e.priv === 'SELECT') {
        if (e.tbl === 'audit_record' && e.allowed)
          extra('SELECT on audit_record is not used by the adapter', e.tbl, 'SELECT');
        if (
          e.tbl !== 'audit_record' &&
          !e.allowed &&
          (DOMAIN_TABLES as readonly string[]).includes(e.tbl)
        ) {
          add({
            code: 'writer_underprivileged',
            role: writer.rolname,
            table: e.tbl,
            privilege: 'SELECT',
          });
        }
      } else if (e.allowed) extra(`${e.priv} is not allowed`, e.tbl, e.priv);
    }
    const schemaPrivileges = (
      await rows<{ usage: boolean; create: boolean }>(
        sql`select has_schema_privilege(${writer.oid}::oid, ${SCHEMA}, 'USAGE') as usage, has_schema_privilege(${writer.oid}::oid, ${SCHEMA}, 'CREATE') as "create"`,
      )
    )[0]!;
    if (!schemaPrivileges.usage)
      add({ code: 'writer_underprivileged', role: writer.rolname, privilege: 'USAGE on schema' });
    if (schemaPrivileges.create) extra('CREATE on the schema is not allowed', undefined, 'CREATE');
    if (closure(writer.oid).length > 0) extra('the writer role is a member of other roles');
  }

  const legacySessions =
    config.legacyLoginRoles.length === 0
      ? 0
      : Number(
          (
            await rows<Row>(
              sql`select count(*)::int as n from pg_stat_activity where usename in (${sql.join(
                config.legacyLoginRoles.map((r) => sql`${r}`),
                sql`, `,
              )})`,
            )
          )[0]?.n ?? 0,
        );
  return {
    ok: findings.length === 0,
    findings,
    effectiveWriters: [...effectiveWriters].sort(),
    legacySessions,
  };
}
