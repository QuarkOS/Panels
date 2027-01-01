import { describe, expect, it } from 'vitest';
import { getLayerMapGradientCss, layerStepToMapColor } from '../imageProcessor';

describe('layerStepToMapColor and getLayerMapGradientCss', () => {
  it('maps 0 to deep slate-black backing and maxStep to bright white', () => {
    expect(layerStepToMapColor(0, 10)).toEqual([18, 22, 29]);
    expect(layerStepToMapColor(10, 10)).toEqual([250, 252, 252]);
  });

  it('builds a linear-gradient CSS string matching layerStepToMapColor stops', () => {
    const css = getLayerMapGradientCss();
    expect(css).toContain('linear-gradient(90deg,');
    expect(css).toContain('rgb(18, 22, 29) 0%');
    expect(css).toContain('rgb(40, 97, 197) 33%');
    expect(css).toContain('rgb(58, 197, 232) 66%');
    expect(css).toContain('rgb(250, 252, 252) 100%');
  });
});
