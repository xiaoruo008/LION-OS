/**
 * Brand/product fidelity regression fixture.
 *
 * A full-frame meanAbsDiff is retained as a broad render-corruption signal.
 * These tests prove why it cannot be the only brand-truth signal: a local
 * logo substitution can be diluted by the background, while a background-only
 * change can make the global score large although the product is unchanged.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { pythonExe } from '../apps/desktop/electron/paths.ts';
import {
  evaluateFidelityQaGate,
  REALITY_DELTA_REJECT_THRESHOLD,
  REALITY_DELTA_REVIEW_THRESHOLD,
} from '../apps/desktop/electron/loop32-qa-gate.ts';

type CaseMetrics = {
  globalMeanAbsDiff: number;
  productMeanAbsDiff: number;
  logoMeanAbsDiff: number;
  componentMeanAbsDiff: number;
  globalCandidate: string;
  productCandidate: string;
  logoCandidate: string;
};

type FixtureReport = {
  schema: string;
  synthetic: boolean;
  dimensions: { width: number; height: number; format: string };
  cases: Record<string, CaseMetrics>;
};

test('1080x1920 synthetic brand fixture separates local product truth from background changes', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const script = path.join(repoRoot, 'tools', 'loop32_brand_fidelity.py');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lion-brand-fidelity-'));
  try {
    const output = execFileSync(pythonExe(), [script, '--out', tempDir], {
      encoding: 'utf8',
      timeout: 120_000,
    });
    assert.match(output, /lion\.brand-fidelity\.synthetic\.v1/);
    const report = JSON.parse(fs.readFileSync(path.join(tempDir, 'results.json'), 'utf8')) as FixtureReport;
    assert.equal(report.synthetic, true);
    assert.deepEqual(report.dimensions, { width: 1080, height: 1920, format: 'RGBA PNG' });

    const same = report.cases.frp_to_frp;
    assert.equal(same.globalMeanAbsDiff, 0);
    assert.equal(same.productMeanAbsDiff, 0);
    assert.equal(same.logoMeanAbsDiff, 0);

    const logoChanged = report.cases.frp_to_frc;
    assert.ok(logoChanged.globalMeanAbsDiff < REALITY_DELTA_REVIEW_THRESHOLD,
      `global score should show the logo edit is diluted, got ${logoChanged.globalMeanAbsDiff}`);
    assert.ok(logoChanged.logoMeanAbsDiff >= REALITY_DELTA_REVIEW_THRESHOLD,
      `logo ROI must detect the substitution, got ${logoChanged.logoMeanAbsDiff}`);
    assert.equal(logoChanged.logoCandidate, 'AI_REALITY_DEVIATION');

    const missingLogo = report.cases.logo_missing;
    assert.ok(missingLogo.logoMeanAbsDiff >= REALITY_DELTA_REVIEW_THRESHOLD);
    assert.equal(missingLogo.logoCandidate, 'AI_REALITY_DEVIATION');

    const component = report.cases.part_change;
    assert.ok(component.componentMeanAbsDiff >= REALITY_DELTA_REVIEW_THRESHOLD);
    assert.ok(component.productMeanAbsDiff < REALITY_DELTA_REVIEW_THRESHOLD,
      `the component edit is diluted by the whole-product ROI, got ${component.productMeanAbsDiff}`);

    const color = report.cases.color_error;
    assert.ok(color.productMeanAbsDiff >= REALITY_DELTA_REJECT_THRESHOLD);
    assert.equal(color.productCandidate, 'AI_REALITY_DEVIATION');

    const background = report.cases.background_only;
    assert.ok(background.globalMeanAbsDiff >= REALITY_DELTA_REJECT_THRESHOLD,
      `large background change should remain visible globally, got ${background.globalMeanAbsDiff}`);
    assert.ok(background.productMeanAbsDiff < 1,
      `unchanged product should remain unchanged in its ROI, got ${background.productMeanAbsDiff}`);
    assert.equal(background.productCandidate, 'REAL_TRACE');

    const compression = report.cases.normal_compression_motion_blur;
    assert.ok(compression.globalMeanAbsDiff < REALITY_DELTA_REJECT_THRESHOLD,
      `normal delivery perturbation should not be an automatic hard reject, got ${compression.globalMeanAbsDiff}`);

    // Show the current gate's intended limitation explicitly. Feeding only the
    // global logo score would pass a logo substitution, while the product ROI
    // supplies the evidence needed to route it to review.
    const common = {
      ruleCount: 1,
      ruleSignature: 'synthetic-product-rule:v1',
      lineageVerified: true,
      referenceAvailable: true,
      qaExecuted: true,
    } as const;
    assert.equal(evaluateFidelityQaGate({
      ...common,
      meanAbsDiff: logoChanged.globalMeanAbsDiff,
      candidate: logoChanged.globalCandidate,
    }).verdict, 'PASS');
    assert.equal(evaluateFidelityQaGate({
      ...common,
      meanAbsDiff: logoChanged.logoMeanAbsDiff,
      candidate: logoChanged.logoCandidate,
    }).verdict, 'REJECT');
    assert.equal(evaluateFidelityQaGate({
      ...common,
      meanAbsDiff: background.globalMeanAbsDiff,
      candidate: background.globalCandidate,
    }).verdict, 'REJECT');
    assert.equal(evaluateFidelityQaGate({
      ...common,
      meanAbsDiff: background.productMeanAbsDiff,
      candidate: background.productCandidate,
    }).verdict, 'PASS');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
