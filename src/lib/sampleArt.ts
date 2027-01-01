/**
 * Generate a dramatic high-contrast monochrome panoramic illustration onto an
 * offscreen canvas so the 6-panel staggered wall immediately showcases tonal
 * depth, crisp white line work, and smooth grayscale gradients on first load.
 */
export function createSampleArtworkCanvas(): HTMLCanvasElement {
  const width = 1800;
  const height = 780;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  // Deep obsidian background
  ctx.fillStyle = '#050507';
  ctx.fillRect(0, 0, width, height);

  // Subtle vertical mist glow in the center
  const mist = ctx.createRadialGradient(width * 0.5, height * 0.42, 40, width * 0.5, height * 0.5, width * 0.58);
  mist.addColorStop(0, 'rgba(220, 224, 232, 0.22)');
  mist.addColorStop(0.4, 'rgba(130, 134, 145, 0.08)');
  mist.addColorStop(1, 'rgba(5, 5, 7, 0)');
  ctx.fillStyle = mist;
  ctx.fillRect(0, 0, width, height);

  // Architectural Gothic arches receding in background
  ctx.strokeStyle = 'rgba(215, 220, 230, 0.22)';
  for (let i = 0; i < 6; i++) {
    const cx = 150 + i * 300;
    ctx.lineWidth = i === 2 || i === 3 ? 3 : 2;
    ctx.beginPath();
    ctx.moveTo(cx - 115, height);
    ctx.lineTo(cx - 115, 240);
    ctx.quadraticCurveTo(cx - 115, 70, cx, 42);
    ctx.quadraticCurveTo(cx + 115, 70, cx + 115, 240);
    ctx.lineTo(cx + 115, height);
    ctx.stroke();

    // Inner pointed arch
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(cx - 88, height);
    ctx.lineTo(cx - 88, 255);
    ctx.quadraticCurveTo(cx - 88, 108, cx, 78);
    ctx.quadraticCurveTo(cx + 88, 108, cx + 88, 255);
    ctx.lineTo(cx + 88, height);
    ctx.stroke();
  }

  // Radiant moon halo behind center-right
  const moonX = width * 0.5;
  const moonY = height * 0.34;
  const moonGlow = ctx.createRadialGradient(moonX, moonY, 60, moonX, moonY, 320);
  moonGlow.addColorStop(0, 'rgba(255,255,255,0.96)');
  moonGlow.addColorStop(0.28, 'rgba(240,242,248,0.88)');
  moonGlow.addColorStop(0.32, 'rgba(180,185,196,0.38)');
  moonGlow.addColorStop(0.65, 'rgba(90,94,104,0.12)');
  moonGlow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = moonGlow;
  ctx.beginPath();
  ctx.arc(moonX, moonY, 320, 0, Math.PI * 2);
  ctx.fill();

  // Sharp moon disc with subtle dark ridge texture
  ctx.save();
  ctx.beginPath();
  ctx.arc(moonX, moonY, 102, 0, Math.PI * 2);
  ctx.clip();
  const discGrad = ctx.createLinearGradient(moonX - 90, moonY - 90, moonX + 90, moonY + 90);
  discGrad.addColorStop(0, '#ffffff');
  discGrad.addColorStop(0.55, '#e2e5ea');
  discGrad.addColorStop(1, '#8c919c');
  ctx.fillStyle = discGrad;
  ctx.fillRect(moonX - 110, moonY - 110, 220, 220);

  // Delicate ink-style crescent shadow
  ctx.fillStyle = 'rgba(20, 22, 28, 0.14)';
  ctx.beginPath();
  ctx.arc(moonX + 38, moonY - 18, 92, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Six tall stylized sculpted spire/sentinel silhouettes aligned across the 6 panels
  const figures = [
    { x: 165, h: 490, lean: -0.04, crown: 'dome' },
    { x: 455, h: 590, lean: 0.05, crown: 'twin' },
    { x: 750, h: 440, lean: -0.02, crown: 'horns' },
    { x: 1050, h: 615, lean: 0.02, crown: 'tall' },
    { x: 1345, h: 635, lean: -0.03, crown: 'wing' },
    { x: 1630, h: 500, lean: 0.04, crown: 'broken' },
  ];

  // Flowing horizontal silk ribbons connecting all panels
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.6)';
  ctx.lineWidth = 2.2;
  for (let s = 0; s < 5; s++) {
    ctx.globalAlpha = 0.25 + s * 0.12;
    ctx.beginPath();
    ctx.moveTo(0, 470 + s * 32);
    ctx.bezierCurveTo(420, 280 + s * 22, 680, 620 - s * 18, 1080, 340 + s * 28);
    ctx.bezierCurveTo(1380, 180 + s * 34, 1600, 560 - s * 20, width, 410 + s * 18);
    ctx.stroke();
  }
  ctx.restore();

  // Layered mountain / cavern ridges at the bottom
  const layers = [
    { y: 540, amp: 55, freq: 0.0042, shade: '#363942' },
    { y: 600, amp: 45, freq: 0.0065, shade: '#6f7480' },
    { y: 650, amp: 38, freq: 0.0085, shade: '#b5bac4' },
    { y: 700, amp: 24, freq: 0.011, shade: '#101216' },
  ];

  layers.forEach((layer, li) => {
    ctx.beginPath();
    ctx.moveTo(0, height);
    for (let x = 0; x <= width; x += 12) {
      const y =
        layer.y +
        Math.sin(x * layer.freq + li * 1.4) * layer.amp +
        Math.cos(x * layer.freq * 2.1 - li) * (layer.amp * 0.35);
      ctx.lineTo(x, y);
    }
    ctx.lineTo(width, height);
    ctx.closePath();
    ctx.fillStyle = layer.shade;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.65)';
    ctx.lineWidth = 1.6;
    ctx.stroke();
  });

  // Draw bold high-contrast emblem figures (abstract sculpted ink masks + cloaks)
  figures.forEach((f, idx) => {
    ctx.save();
    ctx.translate(f.x, height - 35);
    ctx.rotate(f.lean);

    // Cloak sweep with grayscale gradient
    const cloakGrad = ctx.createLinearGradient(-70, -f.h * 0.6, 70, 0);
    cloakGrad.addColorStop(0, '#f5f7fa');
    cloakGrad.addColorStop(0.45, '#595d68');
    cloakGrad.addColorStop(1, '#090a0d');

    ctx.beginPath();
    ctx.moveTo(0, -f.h * 0.62);
    ctx.quadraticCurveTo(95, -f.h * 0.32, 108, -20);
    ctx.lineTo(52, -55);
    ctx.lineTo(18, -10);
    ctx.lineTo(-24, -48);
    ctx.lineTo(-68, -12);
    ctx.lineTo(-102, -45);
    ctx.quadraticCurveTo(-88, -f.h * 0.3, 0, -f.h * 0.62);
    ctx.closePath();
    ctx.fillStyle = cloakGrad;
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();

    // Inner ink pleats
    ctx.strokeStyle = '#08090c';
    ctx.lineWidth = 3.5;
    for (let p = -2; p <= 2; p++) {
      ctx.beginPath();
      ctx.moveTo(p * 10, -f.h * 0.56);
      ctx.quadraticCurveTo(p * 26, -f.h * 0.28, p * 34, -36);
      ctx.stroke();
    }

    // Bright carved mask head
    const headY = -f.h * 0.72;
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#08090c';
    ctx.lineWidth = 5;

    ctx.beginPath();
    if (f.crown === 'dome') {
      ctx.ellipse(0, headY, 64, 54, 0, Math.PI, Math.PI * 2);
      ctx.lineTo(56, headY + 42);
      ctx.quadraticCurveTo(0, headY + 62, -56, headY + 42);
    } else if (f.crown === 'twin') {
      ctx.moveTo(-48, headY + 46);
      ctx.quadraticCurveTo(-66, headY - 40, -34, headY - 118);
      ctx.quadraticCurveTo(-12, headY - 48, 0, headY - 22);
      ctx.quadraticCurveTo(18, headY - 56, 38, headY - 122);
      ctx.quadraticCurveTo(66, headY - 40, 48, headY + 46);
      ctx.quadraticCurveTo(0, headY + 72, -48, headY + 46);
    } else if (f.crown === 'horns') {
      ctx.moveTo(-54, headY + 34);
      ctx.quadraticCurveTo(-70, headY - 38, -42, headY - 82);
      ctx.quadraticCurveTo(-22, headY - 42, -16, headY - 22);
      ctx.lineTo(16, headY - 22);
      ctx.quadraticCurveTo(22, headY - 42, 42, headY - 82);
      ctx.quadraticCurveTo(70, headY - 38, 54, headY + 34);
      ctx.quadraticCurveTo(0, headY + 68, -54, headY + 34);
    } else if (f.crown === 'tall') {
      ctx.moveTo(-44, headY + 52);
      ctx.quadraticCurveTo(-62, headY - 30, -28, headY - 140);
      ctx.quadraticCurveTo(-6, headY - 58, 0, headY - 30);
      ctx.quadraticCurveTo(6, headY - 58, 28, headY - 140);
      ctx.quadraticCurveTo(62, headY - 30, 44, headY + 52);
      ctx.quadraticCurveTo(0, headY + 80, -44, headY + 52);
    } else if (f.crown === 'wing') {
      ctx.moveTo(-46, headY + 42);
      ctx.quadraticCurveTo(-78, headY - 32, -52, headY - 115);
      ctx.quadraticCurveTo(-20, headY - 62, 0, headY - 48);
      ctx.quadraticCurveTo(20, headY - 62, 52, headY - 115);
      ctx.quadraticCurveTo(78, headY - 32, 46, headY + 42);
      ctx.quadraticCurveTo(0, headY + 66, -46, headY + 42);
    } else {
      ctx.moveTo(-48, headY + 42);
      ctx.quadraticCurveTo(-64, headY - 32, -32, headY - 94);
      ctx.quadraticCurveTo(-12, headY - 46, -6, headY - 20);
      ctx.lineTo(14, headY - 28);
      ctx.quadraticCurveTo(32, headY - 76, 56, headY - 102);
      ctx.quadraticCurveTo(68, headY - 28, 48, headY + 42);
      ctx.quadraticCurveTo(0, headY + 68, -48, headY + 42);
    }
    ctx.closePath();

    const maskGrad = ctx.createLinearGradient(-50, headY - 90, 50, headY + 50);
    maskGrad.addColorStop(0, '#ffffff');
    maskGrad.addColorStop(0.7, '#eef0f4');
    maskGrad.addColorStop(1, '#9ca2ad');
    ctx.fillStyle = maskGrad;
    ctx.fill();
    ctx.stroke();

    // Eyes
    ctx.fillStyle = '#060709';
    ctx.beginPath();
    ctx.ellipse(-20, headY + 8 + (idx % 2) * 3, 12, 18, -0.14, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(20, headY + 8 + (idx % 2) * 3, 12, 18, 0.14, 0, Math.PI * 2);
    ctx.fill();

    // Subtle specular crack on tall & broken masks
    if (f.crown === 'tall' || f.crown === 'broken') {
      ctx.strokeStyle = '#181b20';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(16, headY - 28);
      ctx.lineTo(8, headY - 10);
      ctx.lineTo(22, headY - 2);
      ctx.stroke();
    }

    // Crisp rim needle / blade accent for silhouette drama
    ctx.strokeStyle = '#f8f9fb';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(-64, -f.h * 0.25);
    ctx.lineTo(74, -f.h * 0.52);
    ctx.stroke();

    ctx.restore();
  });

  // Floating luminous dust motes across the dark background
  for (let i = 0; i < 85; i++) {
    const px = ((i * 211) % width);
    const py = ((i * 137 + 50) % (height - 160));
    const r = 1.2 + (i % 5) * 0.9;
    const alpha = 0.22 + (i % 4) * 0.18;
    const g = ctx.createRadialGradient(px, py, 0, px, py, r * 3.2);
    g.addColorStop(0, `rgba(255,255,255,${alpha})`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(px, py, r * 3.2, 0, Math.PI * 2);
    ctx.fill();
  }

  return canvas;
}
