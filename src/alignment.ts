export interface AlignmentNode {
  id: string;
  position: { x: number; y: number };
  width: number;
  height: number;
}

export interface AlignmentResult {
  position: { x: number; y: number };
  vertical?: number;
  horizontal?: number;
}

const validNode = (node: AlignmentNode) =>
  [node.position.x, node.position.y, node.width, node.height].every(Number.isFinite)
  && node.width > 0 && node.height > 0;

/** Align the moving node's edges or center without changing any other node. */
export function snapNodePosition(moving: AlignmentNode, others: AlignmentNode[], threshold: number): AlignmentResult {
  const result: AlignmentResult = { position: { ...moving.position } };
  if (!validNode(moving) || !Number.isFinite(threshold) || threshold <= 0) return result;
  const peers = others.filter(node => node.id !== moving.id && validNode(node))
    .slice().sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

  for (const axis of ['x', 'y'] as const) {
    const dimension = axis === 'x' ? 'width' : 'height';
    let best: { distance: number; preference: number; offset: number; guide: number } | undefined;
    // Prefer matching centers, then matching edges, when distances are equal.
    const anchors = [0.5, 0, 1];
    for (const peer of peers) for (const ownAnchor of anchors) for (const peerAnchor of anchors) {
      const guide = peer.position[axis] + peer[dimension] * peerAnchor;
      const offset = guide - (moving.position[axis] + moving[dimension] * ownAnchor);
      const distance = Math.abs(offset);
      const preference = ownAnchor === peerAnchor ? (ownAnchor === 0.5 ? 0 : 1) : 2;
      if (distance <= threshold && (!best || distance < best.distance - 1e-7
        || (Math.abs(distance - best.distance) <= 1e-7 && preference < best.preference))) {
        best = { distance, preference, offset, guide };
      }
    }
    if (best) {
      result.position[axis] += best.offset;
      if (axis === 'x') result.vertical = best.guide;
      else result.horizontal = best.guide;
    }
  }
  return result;
}
