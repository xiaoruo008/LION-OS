# Brand and product fidelity fixture

`loop32_reality_delta.py` computes a full-frame RGBA `meanAbsDiff`. That
measurement is retained because it is useful for detecting broad render
corruption, but it cannot independently establish brand truth. A small logo
replacement can be averaged away by the background. A background-only edit can
produce a large global score while the product remains unchanged.

Run the dependency-free synthetic fixture from the repository root:

```bash
python tools/loop32_brand_fidelity.py --out /tmp/lion-brand-fidelity
```

The fixture creates 1080x1920 RGBA PNGs for these cases:

- unchanged product (`frp_to_frp`)
- single-letter logo substitution (`frp_to_frc`)
- missing logo
- small perspective shift
- component change
- product color error
- background-only change
- normal compression and motion blur perturbation

`results.json` reports full-frame, product-region, logo-region and component-
region mean absolute differences. The source images are synthetic and must not
be presented as customer FRP/FRC evidence.

The public QA policy should use a layered route:

1. Keep the full-frame metric as a broad corruption signal.
2. Verify product segmentation or a trusted product ROI.
3. Compare the brand/logo ROI against an approved reference asset.
4. Compare known component ROIs and cross-frame tracks.
5. Route low-confidence, missing-brand, and conflicting evidence to review.

This fixture does not implement OCR, segmentation, tracking or a commercial
brand decision. Those are separate adapters that require their own license,
model-weight and hardware review.
