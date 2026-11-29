# Runbook: mandatory-audit activation, write fence, recovery and unknown outcomes

**Status:** S0-06 WP-05. Written for the Investigation State-change Audit. **Nothing in this runbook has been executed in a shared or production environment.** The mechanisms were verified only on disposable PostgreSQL databases and a disposable restore server; the procedures that depend on an operator, a secret store or a network are not tested and are marked **UNTESTED PROCEDURE**.

Normative sources: [specification](../specs/S0-06-authentication-audit-foundation.md) 6.2 to 6.5, register decisions D6, D7, C15 (SI-1 to SI-10) and C16 (UI-1 to UI-8), OBL-AUD-1.

## 1. What is executable and tested, and what is not

| Item                                                                                   | Status                                                      | Where it is proven                                                                 |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Atomic audit in the same transaction; rollback leaves nothing                          | **Executable, tested**                                      | `audit-atomicity.integration.test.ts`, `investigation-service.spec.ts`             |
| Audit schema check at startup and before every unit of work                            | **Executable, tested**                                      | `investigation-audit.integration.test.ts` (apps/api)                               |
| Fence statements, effective-privilege check, activation gate, WRITE HOLD               | **Executable, tested**                                      | `infrastructure/operations/fence.ts`, `activation.ts`, `fence.integration.test.ts` |
| Completeness query (detection only)                                                    | **Executable, tested**                                      | `completeness.ts`, `fence.integration.test.ts` (item 5)                            |
| Credential-isolation check **of an operator-supplied inventory**                       | Executable, tested; **the inventory is operator knowledge** | `activation.ts`; it cannot discover secrets                                        |
| Restore isolation by access rules outside the restored data, and the release procedure | **Executable, tested** on a separate disposable server      | `restore-isolation.ts`, `restore-isolation.integration.test.ts`                    |
| UNKNOWN classification rule and the read-only candidate search                         | **Executable, tested**                                      | `application/unknown-outcome.ts`, `candidate-search.ts`                            |
| Stopping legacy processes, scheduled jobs, workers, CI jobs                            | **UNTESTED PROCEDURE**                                      | Operational hygiene; the fence, not the stop, is the control                       |
| Placing the writer credential where only audit-capable deployments read it             | **UNTESTED PROCEDURE**                                      | Depends on the secret store of the target environment                              |
| Network placement or firewall in front of a restore server                             | **UNTESTED PROCEDURE**                                      | Only the server's own access rules are tested                                      |
| Incident record, escalation to the Engineering Owner                                   | **UNTESTED PROCEDURE**                                      | Document outside the database                                                      |

There is **no command-line tool** in WP-05. The functions above are library code verified by tests; an operator applies the statements in section 4 with a privileged SQL client, and a future task may wrap them.

## 2. Limits that no step of this runbook removes

- **F1 does not stop a legacy build that is handed a valid writer credential** (specification 6.2, tested as the documented limit). Credential isolation is therefore required. F2 (database-enforced audit presence) is not implemented; it needs an Owner decision.
- The completeness query **detects** unaudited rows that exist. It cannot prove that no bypass happened, and it never back-fills audit rows.
- The audit table is **not tamper-evident**. Owner, superuser, `DISABLE TRIGGER`, `DROP TABLE` and file-level access bypass it. The startup check does not verify the body of the trigger functions. **OBL-AUD-1 stays open** (privilege separation in production, DDL restriction, tamper-evidence decision) and **OBL-SEC-1 stays open**.
- Administrative paths (`db:seed`, `db:reset`, migrations) run as the owner or migration role by design and are outside the audit guarantee.
- `application_name` is an observability label chosen by the client. It is never evidence of a fence.

## 3. Activation prerequisites

1. PostgreSQL **16 or later** (the effective-privilege check reads role membership options).
2. Migrations `0001` to `0003` applied. Verify the schema (columns, four checks, key, three triggers) with the startup check: `assertStartupReady()` on the composed module rejects with `Investigation audit schema is not ready.` when it is wrong. Repair a faulty schema with a **forward migration** (`0004` or later); never edit `0003` after it was applied anywhere shared.
3. A **non-login owner role** for the schema, tables and trigger functions. The local development database has a single owning role (`sdris_local`); that split is a **precondition** of F1. Without it the fence cannot be demonstrated against a legacy writer that connects as the owner, and **writes stay held**.
4. An inventory of every launch path that can write Investigation tables: processes, restarts, overlapping deployments, scheduled jobs, CI jobs, scripts, workers. Record how each is covered (section 5).
5. The audited writer's credential, generated and stored only where audit-capable deployments can read it.

## 4. Establishing the fence (F1)

Run as a privileged administrator. Role names below are the proposed defaults; the statements are produced by `fenceStatements()` and are idempotent. Replace `<legacy_login_role>` once for every legacy login role.

```sql
do $$ begin if not exists (select 1 from pg_roles where rolname = 'sdris_migration_owner') then create role "sdris_migration_owner" nologin; end if; end $$;
do $$ begin if not exists (select 1 from pg_roles where rolname = 'sdris_investigation_writer') then create role "sdris_investigation_writer" login nosuperuser nocreatedb nocreaterole noinherit nobypassrls; end if; end $$;
alter schema investigation owner to "sdris_migration_owner";
alter table investigation.uut owner to "sdris_migration_owner";
alter table investigation.test_attempt owner to "sdris_migration_owner";
alter table investigation.investigation_case owner to "sdris_migration_owner";
alter table investigation.case_test_attempt_link owner to "sdris_migration_owner";
alter table investigation.audit_record owner to "sdris_migration_owner";
-- every function of the schema (the trigger functions) is moved to the same owner:
do $$ declare f record; begin for f in select p.oid::regprocedure as fn from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'investigation' loop execute format('alter function %s owner to %I', f.fn, 'sdris_migration_owner'); end loop; end $$;
revoke all on schema investigation from public;
revoke all on investigation.uut, investigation.test_attempt, investigation.investigation_case, investigation.case_test_attempt_link, investigation.audit_record from public;
alter default privileges for role "sdris_migration_owner" in schema investigation revoke all on tables from public;
-- for each legacy login role:
revoke all on all tables in schema investigation from "<legacy_login_role>";
revoke "sdris_investigation_writer" from "<legacy_login_role>";
alter role "<legacy_login_role>" nologin;
-- least privileges of the audited writer (SI-8):
grant usage on schema investigation to "sdris_investigation_writer";
grant select, insert on investigation.uut, investigation.test_attempt, investigation.investigation_case, investigation.case_test_attempt_link to "sdris_investigation_writer";
grant update (version) on investigation.investigation_case to "sdris_investigation_writer";
grant insert on investigation.audit_record to "sdris_investigation_writer";
-- end the sessions that exist now (a catalogue change does not disconnect them):
select pg_terminate_backend(pid) from pg_stat_activity where usename = '<legacy_login_role>' and pid <> pg_backend_pid();
```

The writer's password is set separately, from the secret scope, and is never written to a script, template, image, repository or a secret a legacy build can read: `alter role "sdris_investigation_writer" password '<from the secret store>'`.

The statements are the same ones the tests apply to a disposable database. Their effect on a shared database is **not tested**.

## 5. Verification before and after activation

1. **Effective-privilege check** (`verifyFence`). For every login role other than the writer, and for every configured legacy role even if it is `NOLOGIN`, it evaluates what the role can effectively do to the five tables: direct and `PUBLIC` grants, table and column privileges, inherited roles, roles reachable by `SET ROLE` (transitively), ownership, membership of the owner role, membership of the writer role, default privileges, `SECURITY DEFINER` functions that the role, or any role it can assume, can execute, and superuser, `BYPASSRLS` and `CREATEROLE` attributes. The set of effective writers must equal the writer role plus the **documented bypass roles** passed by the operator. Anything else is a finding and **writes are held**. It also checks that the writer holds exactly the least privileges and no more.
2. **Credential isolation** (`checkCredentialIsolation`): given the inventory, no legacy deployment may carry the writer credential or connect as the writer role. It is only as good as the inventory (**UNTESTED PROCEDURE**: building and trusting it).
3. **Activation gate** (`activateOrHold`): runs 1 and 2. If a check fails, or anything fails once activation has begun (a grant, the final verification, an exception), it takes the hold path and **reports what it then observed**. The grants are applied first and the writer's login is enabled **last**, so a failure while granting leaves a writer that cannot connect. A result is one of:
   - `READY`: every check passed after the grants.
   - `WRITE_HOLD` with `enforcement: 'target_isolated'`: the configured writer is **verified suspended** (login disabled, no membership, no write privilege, no session, each observed in the catalogue) **and** the fence check, run after the hold, finds no other effective write path.
   - `WRITE_HOLD` with `enforcement: 'writer_suspended_only'`: the writer is verified suspended but another effective write path (`openWritePaths`, for example a legacy role) remains. **This is not target-wide isolation.**
   - `WRITE_HOLD` with `enforcement: 'incomplete'`: something could not be applied or observed (a failed statement, a surviving session, a failed verification; see `enforcementFailures`). **The database must not be treated as safe.**
     `WRITE_HOLD` alone only means the hold was requested. For anything other than `target_isolated` the target must not be released or activated, `escalation` applies, and the Engineering Owner is told. The gate never closes a legacy path by itself: it only holds the writer.
4. **Negative checks, repeated.** After the legacy writers are stopped, for each enumerated legacy credential a connection attempt must fail at login (`28000`) or its writes must fail with `42501`; repeat the effective-privilege check; repeat the negative connection checks **again after all other checks have passed**, because an old writer that reconnects after the first clean verification is the case to exclude (tested for a restart, a reconnect, an overlapping deployment, a scheduled job and a worker).
5. **Baseline and completeness.** Record the baseline with `captureBaseline` after the fence. After activation run `findUnauditedRows`: every row not in the baseline must have its audit row, matched by **id and subject, not by timestamp**. A returned row is an unaudited mutation for an operator to reconcile; never back-fill an audit row.
6. In a **synthetic** environment run one canary command per action and confirm its audit row. Production runs no canaries.
7. A `pg_stat_activity` snapshot may be attached as observability. It is not evidence.

## 6. Activation failure and WRITE HOLD

**WRITE HOLD** has two required parts: (a) no audited writer is active, or the writer is **effectively** held (`holdWriterStatements()`: its own grants are suspended, every membership of the writer is removed, its login is disabled and its sessions are ended, because privileges inherited from a group or reachable with `SET ROLE` survive a grant revoke), **and** (b) no legacy path is open: the F1 fence stays in force and, for a restored target, the isolation of section 8 stays in force. Stopping the audited writer alone is **not** a hold. Reads continue only where they cannot reach an unverified restored target.

WRITE HOLD applies when any check in section 5 fails or cannot be produced, when no audit-capable build is available, and after a crash of unknown state (repeat sections 5.1 to 5.5, then resume). **Nothing restores write access to any other role.** There is no exception for an Owner decision, an incident record or reconciliation.

## 7. Recovery

| Situation                                                      | Action                                                                                                                                                    |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An audit-capable build is faulty                               | Hold writes. Deploy a fixed audit-capable build. Repeat section 5 before accepting writes. If none is available, WRITE HOLD continues.                    |
| Audit schema or metadata failure                               | The startup check fails and writes are held. Repair with a forward migration.                                                                             |
| Rolling back or redeploying a pre-activation (unaudited) build | **Not a recovery path and not permitted.** The build is a legacy writer: it holds no writer credential, is refused at login, and may run read paths only. |
| Safe audited writes cannot be restored                         | WRITE HOLD with escalation to the Engineering Owner.                                                                                                      |

## 8. Restore and PITR isolation (SI-10)

**Selected mechanism (WP-05, under D6):** restore into a **separate server** whose client-authentication rules are supplied **from outside the restored data directory** (for PostgreSQL, `-c hba_file=<path outside the data directory>`) and which admit **only the named recovery administrator**. **Unix sockets are covered explicitly:** the rules never use `trust` for local connections; the administrator needs a password on the socket as well and every other local connection is rejected, so another process on the restore host cannot connect as a restored role or impersonate the administrator. The release rules keep the same local restriction. The rules are evaluated before any role attribute or password, so a restored legacy `LOGIN` role, its password and its grants cannot reopen the window. The rejection is observable and distinct (`pg_hba.conf rejects connection`). Rationale and rejected alternatives (`ALLOW_CONNECTIONS`, connection limits) are in `restore-isolation.ts`.

Procedure (`isolationRules`, `releaseRules`, `releaseRestoredTarget`):

1. Start the restore server with the isolation rules **before** restoring. Place it on a host or port applications do not use and do not publish it under their name or address. **UNTESTED PROCEDURE:** the placement, the firewall and the redirection of pools and long-lived sessions; only the server's own rules are tested.
2. Only the recovery administrator connects, from a documented source, recorded in the incident record.
3. Restore the data. The restored catalogue may contain legacy login roles; they stay unreachable.
4. Re-apply the F1 statements of section 4 **inside the isolation**, set the writer credential, and run the section 5 checks (effective privileges, credential isolation, completeness against the baseline). The recovery administrator is a documented bypass role.
5. Release `releaseRules()`: the recovery administrator and the audited writer **only**. Repeat the negative checks of section 5.4 after release.
6. If isolation is not demonstrably in force before step 4, if F1 verification fails, if credential isolation is not demonstrated, or if a legacy connection succeeds after release, the procedure re-applies the isolation and **then observes it** (`isolationVerified`). `WRITE_HOLD` with `isolationVerified: false` means the re-isolation failed or could not be verified: the restored target may be reachable, enforcement is **incomplete**, and the target is isolated by hand and escalated; it is never reported as isolated. Verified, the procedure ends in **WRITE HOLD with the target isolated**. No partial release, no read-only release of an unverified target, no override. `releaseRestoredTarget` encodes this order and is tested, including the variant in which the isolation is withdrawn first (the legacy reconnect then succeeds and the unaudited write is detected by the completeness query).

A restored superuser role (the recovery administrator or a restored one) remains a documented bypass role. This is part of OBL-AUD-1.

## 9. Unknown outcomes (lost commit acknowledgment)

A thrown error or a timeout on a create is **UNKNOWN**. **Hold and escalate.** Do not retry or resubmit, automatically or manually, and do not accept a signature, a risk acceptance or an administrative approval as a resolution.

- `linkAttempt` is safe to replay: a stale `expectedVersion` returns `concurrency_conflict`; re-read the case.
- For `registerUut`, `registerTestAttempt` and `openCase`: search read-only with `findCandidates` (action, actor, window, optionally correlation id). The result is **candidates**; the correlation id is a search aid, not an idempotency key. A unique candidate may belong to another operation; a missing row proves nothing.
- Classify with `classifyOutcome`. **COMMITTED** needs the generated entity id from a record of this very request (or independent evidence outside the stored rows) and the matching audit row. **NOT_COMMITTED** needs an **observed rollback of this unit and** evidence that its session and transaction ended. Anything else is **UNKNOWN**, indefinitely. Apparent uniqueness of a serial number or external reference is never evidence.
- Record in the incident record: the command and non-sensitive inputs, the actor, the window and correlation id, the candidate audit ids, the evidence and its class, whether a transaction could still be in flight, and the decision: COMMITTED (use the entity; do not resend), NOT_COMMITTED (a **new** command under the normal contract, linked to the record) or UNKNOWN stands (escalate).
- The code never resubmits. The classification rule and the candidate query perform no write and run under a role that holds only `SELECT` on the audit table (tested).

## 10. Authorized writer release and denial of legacy writers afterwards

Only the audited writer role is released (section 8 step 5, section 5.3). After every release or activation, and after every recovery, rollback or restoration, repeat the negative checks: a legacy credential still fails at login or with `42501`, and the effective-privilege check still passes. Any new login role, credential, scheduled job or deployment that could write the Investigation tables needs an Owner approval and a repeat of sections 4 and 5 before it runs.

## 11. Production obligations that remain outstanding

- **OBL-AUD-1** (open): production privilege separation verified by a catalogue query of effective grants for the application role; DDL on the audit table and its triggers restricted to the owner; an Owner decision on tamper-evidence. Verification of trigger-function-body integrity is **not** implemented.
- **OBL-SEC-1** (open): production authentication.
- Production Security Log retention (Owner decision).
- F2 (database-enforced audit presence), if the Owner wants protection against a leaked writer credential.
- Execution of sections 3 to 10 in a shared or production environment, and a CI job that runs the real-PostgreSQL and restore-server tests (none exists).
