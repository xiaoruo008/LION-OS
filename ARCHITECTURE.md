# Where a request goes

![Architecture](media/architecture.png)

| Responsibility | Entry point | Trace |
|---|---|---|
| Capture intent | [CreationWorkspace](apps/desktop/src/CreationWorkspace.tsx) | Text and selected files determine the route |
| Cross the desktop boundary | [Contract](packages/core/src/ipc/contract.ts) and [main](apps/desktop/electron/main.ts) | Preload channel, session, project scope |
| Coordinate catalog processing | [Catalog controller](apps/desktop/electron/catalog-work.ts) | Task ID, local folder, worker budget and control file |
| Inspect files | [Batch worker](services/worker/catalog_batch.py) | Checkpoint, image digests, product records and draft HTML |
| Persist and reopen | [Works repository](apps/desktop/electron/works-repo.ts) | SQLite records and per-task assets |

The controller passes the selected directory to an isolated Python process. The renderer receives a view of progress. A restart reconstructs the project from Works and the files in its task directory. Copying the database alone loses the associated files.

For media, trace [finalization](apps/desktop/electron/native-video-finalize.ts) and [worker](services/worker/worker.py). A timeline describes ranges, rendering produces bytes and QA records the checks. A human decision is separate from a successful render.
