import type { Action, PlayerView, TileId } from '@mahjong/engine';

export type GroupKind = 'hu' | 'gang' | 'peng' | 'chi' | 'pass';

export interface Option {
  action: Action;
  /** The tiles to draw for this version (a Chow's run, a Kong's tile, the tile 抢金 drops). */
  tiles: TileId[];
}

export interface Group {
  kind: GroupKind;
  options: Option[];
}

/** Button order: Win first (DESIGN.md: the one accent button), Pass last. */
const ORDER: GroupKind[] = ['hu', 'gang', 'peng', 'chi', 'pass'];
const KIND: Partial<Record<Action['type'], GroupKind>> = {
  hu: 'hu', mingGang: 'gang', anGang: 'gang', jiaGang: 'gang', peng: 'peng', chi: 'chi', pass: 'pass',
};

/** My legal actions as claim-bar buttons, one per kind, each with its versions. Discards stay in the hand. */
export const claimGroups = (v: PlayerView): Group[] => {
  const claimed = v.phase.kind === 'claim' ? v.phase.tile : null;
  const tilesOf = (a: Action): TileId[] => {
    switch (a.type) {
      case 'chi': return [a.tiles[0], claimed!, a.tiles[1]].sort((x, y) => x - y);
      case 'anGang': return [a.tile, a.tile, a.tile, a.tile];
      case 'jiaGang': return [a.tile];
      case 'hu': return a.tile === undefined ? [] : [a.tile];
      default: return [];
    }
  };
  const groups = new Map<GroupKind, Option[]>();
  for (const a of v.legal) {
    const kind = KIND[a.type];
    if (!kind) continue;
    groups.set(kind, [...(groups.get(kind) ?? []), { action: a, tiles: tilesOf(a) }]);
  }
  return ORDER.filter((k) => groups.has(k)).map((kind) => ({ kind, options: groups.get(kind)! }));
};
