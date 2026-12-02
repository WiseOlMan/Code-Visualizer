/** Small changed-file badge drawn on top of a ba11f31 circle. Not a node size. */
export function drawDiffBadge(ctx, n, k, alpha) {
  if (!n?.gitChanged || n.isEndpoint) return;
  const r = n.r || 6;
  const s = Math.min(r * 0.55, 6.5 / Math.max(k, 0.2));
  if (s < 1.25) return;
  const x = n.x + r * 0.35 - s / 2;
  const y = n.y - r * 0.35 - s / 2;
  ctx.save();
  ctx.globalAlpha = Math.min(1, Math.max(alpha, 0.85));
  if (n.gitStatus === 'D') {
    ctx.fillStyle = '#FF4D5E';
    ctx.fillRect(x, y, s, s);
  } else if (n.gitStatus === 'M') {
    ctx.fillStyle = '#FF4D5E';
    ctx.fillRect(x, y, s, s / 2);
    ctx.fillStyle = '#2EFF7A';
    ctx.fillRect(x, y + s / 2, s, s / 2);
  } else {
    ctx.fillStyle = '#2EFF7A';
    ctx.fillRect(x, y, s, s);
  }
  ctx.restore();
}
