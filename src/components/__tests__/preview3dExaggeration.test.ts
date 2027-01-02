import { describe, expect, it } from 'vitest';
import {
  applyExaggerationTransforms,
  type ExaggerationTransformTargets,
} from '../Preview3D';

function makeTargets(
  overrides: Partial<ExaggerationTransformTargets> & Pick<ExaggerationTransformTargets, 'mode'>
): ExaggerationTransformTargets {
  return {
    baseZ: 0.48,
    totalZ: 1.28,
    unscaledPocketDepth: 0.4,
    grid: { position: { y: 0 } },
    slabMesh: { scale: { y: 1 } },
    reliefMesh: { scale: { z: 1 } },
    backMesh: { scale: { y: 1 }, position: { y: 0 } },
    pocketMeshes: [
      { scale: { y: 1 }, position: { y: 0 } },
      { scale: { y: 1 }, position: { y: 0 } },
    ],
    seamMeshes: [{ position: { y: 0 } }, { position: { y: 0 } }],
    ...overrides,
  };
}

const EXAGGERATION_STEPS = [1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8];

describe('applyExaggerationTransforms', () => {
  it('maintains exact transform parity across exaggeration 1..8 in face-down-front mode', () => {
    const targets = makeTargets({
      mode: 'face-down-front',
      baseZ: 0.48,
      totalZ: 1.28,
    });

    for (const ex of EXAGGERATION_STEPS) {
      applyExaggerationTransforms(targets, ex);

      const expectedSlab = Math.max(0.6, targets.totalZ * ex);
      expect(targets.slabMesh!.scale.y).toBeCloseTo(expectedSlab, 10);
      for (const seam of targets.seamMeshes) {
        expect(seam.position.y).toBeCloseTo(expectedSlab / 2 + 0.1, 10);
      }
      expect(targets.grid.position.y).toBeCloseTo(-expectedSlab / 2 - 2, 10);
    }
  });

  it('maintains exact transform parity across exaggeration 1..8 in face-down-back mode', () => {
    const targets = makeTargets({
      mode: 'face-down-back',
      baseZ: 0.48,
      totalZ: 1.28,
      unscaledPocketDepth: 0.64,
    });

    for (const ex of EXAGGERATION_STEPS) {
      applyExaggerationTransforms(targets, ex);

      const expectedSlab = Math.max(0.6, targets.totalZ * ex);
      const expectedPocket = Math.max(0.5, targets.unscaledPocketDepth * ex);
      expect(targets.slabMesh!.scale.y).toBeCloseTo(expectedSlab, 10);
      for (const seam of targets.seamMeshes) {
        expect(seam.position.y).toBeCloseTo(expectedSlab / 2 + 0.18, 10);
      }
      for (const pocket of targets.pocketMeshes) {
        expect(pocket.scale.y).toBeCloseTo(expectedPocket, 10);
        expect(pocket.position.y).toBeCloseTo(expectedSlab / 2 - expectedPocket / 2 + 0.12, 10);
      }
      expect(targets.grid.position.y).toBeCloseTo(-expectedSlab / 2 - 2, 10);
    }
  });

  it('maintains exact transform parity across exaggeration 1..8 in face-up mode', () => {
    const targets = makeTargets({
      mode: 'face-up',
      baseZ: 0.48,
      totalZ: 1.28,
    });

    for (const ex of EXAGGERATION_STEPS) {
      applyExaggerationTransforms(targets, ex);

      const expectedSlab = Math.max(0.6, targets.baseZ * ex);
      const expectedSeamY = Math.max(expectedSlab, targets.totalZ * ex) + 0.15;
      expect(targets.reliefMesh!.scale.z).toBeCloseTo(ex, 10);
      expect(targets.backMesh!.scale.y).toBeCloseTo(expectedSlab, 10);
      expect(targets.backMesh!.position.y).toBeCloseTo(-expectedSlab / 2, 10);
      for (const seam of targets.seamMeshes) {
        expect(seam.position.y).toBeCloseTo(expectedSeamY, 10);
      }
      expect(targets.grid.position.y).toBeCloseTo(-expectedSlab / 2 - 2, 10);
    }
  });

  it('enforces slabThickness >= 0.6 and pocketDepth >= 0.5 clamps for thin panels', () => {
    // Face-up with thin baseZ = 0.24 at exaggeration = 1 -> 0.24 < 0.6 clamp
    const faceUp = makeTargets({
      mode: 'face-up',
      baseZ: 0.24,
      totalZ: 0.4,
    });
    applyExaggerationTransforms(faceUp, 1);
    expect(faceUp.backMesh!.scale.y).toBe(0.6);
    expect(faceUp.backMesh!.position.y).toBe(-0.3);
    expect(faceUp.seamMeshes[0].position.y).toBeCloseTo(0.6 + 0.15, 10);
    expect(faceUp.grid.position.y).toBeCloseTo(-0.3 - 2, 10);

    // Face-down-back with thin totalZ = 0.32 and thin unscaledPocketDepth = 0.2 at exaggeration = 1
    const faceDownBack = makeTargets({
      mode: 'face-down-back',
      baseZ: 0.16,
      totalZ: 0.32,
      unscaledPocketDepth: 0.2,
    });
    applyExaggerationTransforms(faceDownBack, 1);
    expect(faceDownBack.slabMesh!.scale.y).toBe(0.6);
    expect(faceDownBack.pocketMeshes[0].scale.y).toBe(0.5);
    expect(faceDownBack.pocketMeshes[0].position.y).toBeCloseTo(0.6 / 2 - 0.5 / 2 + 0.12, 10);
    expect(faceDownBack.seamMeshes[0].position.y).toBeCloseTo(0.6 / 2 + 0.18, 10);
    expect(faceDownBack.grid.position.y).toBeCloseTo(-0.3 - 2, 10);

    // At higher exaggeration, values exceed clamps cleanly
    applyExaggerationTransforms(faceDownBack, 4);
    expect(faceDownBack.slabMesh!.scale.y).toBeCloseTo(1.28, 10);
    expect(faceDownBack.pocketMeshes[0].scale.y).toBeCloseTo(0.8, 10);
  });

  it('produces identical transforms when scrubbed forward and backward without rebuilding', () => {
    const targets = makeTargets({
      mode: 'face-down-back',
      baseZ: 0.48,
      totalZ: 1.28,
      unscaledPocketDepth: 0.48,
    });

    applyExaggerationTransforms(targets, 1.5);
    const snapA = {
      slabY: targets.slabMesh!.scale.y,
      pocketScaleY: targets.pocketMeshes[0].scale.y,
      pocketPosY: targets.pocketMeshes[0].position.y,
      seamPosY: targets.seamMeshes[0].position.y,
      gridPosY: targets.grid.position.y,
    };

    applyExaggerationTransforms(targets, 8);
    applyExaggerationTransforms(targets, 3.5);
    applyExaggerationTransforms(targets, 1.5);

    expect(targets.slabMesh!.scale.y).toBe(snapA.slabY);
    expect(targets.pocketMeshes[0].scale.y).toBe(snapA.pocketScaleY);
    expect(targets.pocketMeshes[0].position.y).toBe(snapA.pocketPosY);
    expect(targets.seamMeshes[0].position.y).toBe(snapA.seamPosY);
    expect(targets.grid.position.y).toBe(snapA.gridPosY);
  });
});
