# Community operating plan

Start with Q&A, reproducible workflows, proposals and announcements. Put bug reports in Issues. Use private security reporting for sensitive findings. Moderators should remove personal information, request a minimal reproduction and separate commercial inquiries from support.

Proposed weekly rhythm: triage new issues, label good first tasks, review translations and publish a short changelog when changes are ready. Monthly, summarize voluntary reproduction counts, time to first draft and recurring failures. Avoid collecting customer material or product telemetry by default.

For stable sync, export an audited allowlist outside the development tree. Compare hashes against a frozen manifest. Apply reviewed differences on a community branch. Rebuild from a second checkout, inspect the archive, review licenses and request maintainer sign-off. Never connect the development branch to a publication job.
