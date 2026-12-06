# MVP v1 manual log ingestion: run and demo

Synthetic data only. The import API has **no authentication**: it starts only with `SDRIS_ENV=local` or `test`, `NODE_ENV` not
`production`, and a local development/test database.

## Run

```bash
pnpm install --frozen-lockfile
pnpm db:up                       # PostgreSQL 16 on localhost:5432 (or set SDRIS_POSTGRES_PORT)
cp .env.example .env.local       # contains SDRIS_ENV=local and the synthetic local DATABASE_URL (loaded by the API and the migration CLI, never in production mode)
pnpm db:migrate                  # applies 0001 to 0005
pnpm --filter @sdris/api dev     # API on 127.0.0.1:4000 (loopback only; API_HOST may only be a loopback value)
pnpm --filter @sdris/web dev     # web on 127.0.0.1:3000 (proxies /backend/* to API_URL, default http://127.0.0.1:4000, which must be loopback)
```

## Demo

1. `pnpm mvp:demo` builds `fixtures/synthetic/mvp-v1/out/scenario-{1-dimm,2-nvme}.zip`.
2. Open http://localhost:3000/import.
   - **Scenario 1 (DIMM):** "Multiple files", select the three files in `fixtures/synthetic/mvp-v1/scenario-1-dimm/`. Expect MEMORY findings for `DIMM_A1` (correctable and uncorrectable ECC, CRITICAL) and a failed `memtest86` result; open "Evidence" for the original lines.
   - **Scenario 2 (NVMe):** "ZIP upload", `scenario-2-nvme.zip`. Expect the failed SAT test `fio_nvme_randrw` and STORAGE findings for `nvme0n1`; the page notes the OS name is not a physical SSD identity.
   - **Scenario 3 (raw text):** "Paste text", paste `fixtures/synthetic/mvp-v1/scenario-3-raw-text/paste.txt` with no serial number. Expect unassociated DRAFT findings.
3. Accept or reject a finding; link the batch to a case id (a UUID) and open the case view; repeat an import and see "duplicate content" while the first import is unchanged.
4. Automated live check (API and web running): `pnpm mvp:smoke`.

## Tests

`pnpm --filter @sdris/evidence test` (parsers, ZIP safety, service); `pnpm --filter @sdris/api test:integration` (real PostgreSQL, real
uploads; needs `DATABASE_URL` to a local server).

## Limits

Per file 10 MiB, per batch 50 MiB (enforced while the body is received, also without Content-Length), 50 files, pasted text 2 MiB, ZIP 25 MiB / 200 entries / 10 MiB per entry / 50 MiB expanded, and at most 10,000 derived records per batch (test results, findings, evidence references, unparsed sections) otherwise the import is refused with `ANALYSIS_TOO_LARGE` and nothing is stored.

## Network boundary

The API has no authentication. Both servers bind loopback only, refuse non-loopback `Host`/`Origin`/forwarded values, and refuse to start with a non-loopback `API_HOST` or `API_URL`. Do not expose them through a reverse proxy, tunnel or container port mapping.

## Known limitations

This is a local MVP demo, not a production system. Its acceptance is limited to the demonstrated scope.

- **No production authentication.** The API and the web app have no users, roles or authorization.
- **Local-only operation.** Both servers bind loopback and refuse non-loopback requests; this is a development boundary, not a security control. Never expose them (reverse proxy, tunnel, container port mapping).
- **Raw logs are stored in PostgreSQL** as `bytea`, protected only by immutability triggers. Object storage is not part of MVP v1.
- **No audit trail for finding decisions.** Accepting or rejecting a finding changes its status only; who decided and when is not recorded beyond the timestamp of the change.
- **Case ID links without Investigation integration.** A batch can be linked to a case UUID as a plain reference; the Investigation service is not called and the case is not validated.
- **Parser revision without ParserRun.** Each analysis records the parser revision that produced it (`legacy-unknown` for logs imported before it was recorded), but there is no ParserRun aggregate, parser history view or reprocessing workflow.
- **No production deployment approval.** Nothing here approves production security, audit compliance or deployment.
