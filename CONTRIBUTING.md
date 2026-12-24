# Contributing

LION OS is building an open-source operating system for AI employees. Contributions are welcome from engineers, researchers, commerce operators, designers, security reviewers, and technical writers.

## Good first contributions

- Add or improve a role definition.
- Write a tested Skill contract or workflow fixture.
- Improve VLM evidence schemas and evaluation cases.
- Add a provider or local-runtime diagnostic without embedding credentials.
- Improve memory-scope and approval-gate tests.
- Document a real cross-border workflow with synthetic or licensed data.
- Improve installation, accessibility, localization, or troubleshooting.

## Before opening a pull request

1. Read `VISION.md`, `ARCHITECTURE.md`, and `CAPABILITY_AUDIT.md`.
2. Keep changes scoped to one problem.
3. Add or update tests and documentation.
4. Run `npm ci`, `npm run build`, `npm test`, and `python tools/scan.py` when applicable.
5. Do not include API keys, OAuth credentials, customer data, private order records, generated secrets, or assets without redistribution rights.
6. State clearly whether the change is verified, experimental, or planned.

## Pull request expectations

Explain the user or developer problem, the design, the tests run, the security and privacy boundaries, and any known limitations. Screenshots and small reproducible fixtures are more useful than broad claims. A contribution can be small and still be valuable if it is testable and maintainable.

## Skills and roles

A Skill should declare its inputs, outputs, permissions, data handling, failure states, and tests. A role proposal should explain its responsibility, tools, memory scope, approval gates, and collaboration points. Do not create a role that bypasses human approval for irreversible actions.

## License

By contributing original work, you agree that it may be distributed under Apache-2.0 unless the contribution explicitly states another compatible license. Third-party code must retain its original license and notice.
