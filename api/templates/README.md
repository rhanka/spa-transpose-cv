# Templates layout

`api/templates/tenants/`
- development seeds loaded by the local storage backend (`TENANT_STORAGE_BACKEND=local`) and by the dev MinIO seed
- each tenant owns its `config.json` and `theme.css`; the template is referenced by `templateKey`
- `_default` is the neutral template; `client-a` and `draft` are fictitious fixtures for tests and local runs

Rules:
- production tenant configs, themes, templates and logos live only in the private tenant bucket, never in git
- raw customer files, supplier examples and private references must stay out of git
- `scripts/migrate-tenants-to-s3.ts` uploads the seed `registry.json` only with `--registry`; never use that flag against production
