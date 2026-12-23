# Remembering edits

A catalog title belongs to a project, product identifier and main-image digest. The preview wrote reviewed-titles.json and reopened the same project. A different project or changed main image requires a new review. Reopening the same project alone does not prove cross-tenant isolation.

[Works](apps/desktop/electron/works-repo.ts) stores human corrections. [Reuse rules](apps/desktop/electron/learning-reuse-service.ts) check scope before reuse. Keep private corrections local. A backup needs both the SQLite store and associated assets. Do not publish embeddings, logs or a copied profile.
