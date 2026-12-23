# Source release checklist

- [x] New repository with no upstream history. Compare against the frozen version manifest.
- [x] Exclude orders, assets, historical grants, credentials, runtime bundles and installed packages.
- [x] Clone locally. Install locked packages, build, run 18 basic tests and six security tests.
- [x] Exercise a four-file catalog, save bilingual corrections and reopen the same project.
- [x] Review masthead, real UI captures and demo durations. Check tracked paths and dependency metadata.
- [ ] Verify account and private remote. Confirm remote commit and private visibility.
- [ ] Confirm ownership, Apache grant, asset rights and third-party notices independently.
- [ ] Review untested adapters, legacy assumptions, archive and every change since the last review.
- [ ] Approve Actions runner costs before invoking jobs. Configure private security reports.
- [ ] Confirm final CEO publication decision for this precise revision.
- [ ] After approval only, build docs/build.py and enable Pages from the isolated gh-pages branch, Discussions and a reviewed release. Enable funding only for a verified recipient.

The private archive workflow has read-only repository access. Run docs/build.py with Python and Markdown 3.11.4 in an isolated checkout. Inspect the sibling public-site directory before updating gh-pages. No workflow changes visibility, pushes a tag or publishes a site. For the next release, compare frozen manifests outside this repository, port selected changes via review, repeat independent verification and retain the previous archive for rollback.
