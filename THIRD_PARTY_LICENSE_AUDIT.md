# Third-Party License Audit

Date: 2026-12-25
Repository: https://github.com/xiaoruo008/LION-OS

## Evidence sources

- `LICENSE` declares Apache-2.0 for LION OS first-party contributions.
- `NOTICE` and `THIRD_PARTY.md` are the repository's existing third-party notices.
- `SBOM.json` was generated from `package-lock.json` with CycloneDX npm 7.0.1 and augmented with declared Python and GitHub Actions inventory.
- `requirements.txt` declares Pillow 13.0.0.
- `.github/workflows` declares the GitHub Actions listed in the SBOM.

## First-party

| Component | Version/source | License | Redistributed | Notes |
|---|---|---|---|---|
| LION OS | repository source | Apache-2.0 | Yes | First-party source and documentation |

## Included third-party source and runtimes

| Component | Version/source | License | Redistributed | Status |
|---|---|---|---|---|
| Hermes Agent | `third_party/hermes-agent` | MIT per included upstream license/notice | Yes | Existing repository notice retained |
| npm dependencies | `package-lock.json` | Per CycloneDX component metadata | Yes/indirect | 49 components inventoried by CycloneDX |
| Pillow | `requirements.txt` | Not re-verified in this environment | Declared dependency | Python license evidence requires Python package metadata or upstream license file |
| GitHub Actions | `.github/workflows` | Not re-verified here | CI-only | Pin review and license confirmation remain required |

## License risk classification

- Apache-2.0, MIT and BSD components are generally compatible with the repository's Apache-2.0 distribution when notices are retained.
- GPL, LGPL, AGPL and commercial-restriction components were not asserted from package names. They require package metadata or upstream license evidence before a final compatibility decision.
- No new third-party runtime or binary was added by this governance PR.

## Gaps

A complete SBOM and license PASS is not claimed yet because the environment has no functional Python launcher and the GitHub Actions license metadata was not independently fetched. The generated CycloneDX inventory and this audit are ready for a follow-up verification job.
