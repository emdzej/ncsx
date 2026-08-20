import type { FunctionListItem } from './types.js';

/**
 * Byte address of an item inside the netto buffer, qualified by its memory block.
 *
 * CABD carries `BLOCKNR` and `WORTADR` as separate fields, and NCSEXPER addresses a
 * byte as `BLOCKNR<<8 | WORTADR` — the same packing `@emdzej/ncsx-trace`'s
 * `writeNettodataTrace` emits into `NETTODAT.TRC`. Chassis whose SGs declare a single
 * block (`block === 0` everywhere, e.g. E46) are unaffected: the expression collapses
 * to `address`. Multi-block SGs are not: R50's BC1.C07 spans 8 blocks of 31 bytes, so
 * ignoring `block` folds all 248 bytes onto the 31 addresses of block 0.
 *
 * The result indexes a sparse byte buffer — block N starts at `N*256` regardless of how
 * many bytes the block actually declares.
 */
export function nettoAddress(item: { block?: number; address: number }): number {
  return ((item.block ?? 0) << 8) + item.address;
}

/** Whether every item sits in block 0 — i.e. the netto buffer is a single flat region. */
export function isSingleBlock(items: readonly FunctionListItem[]): boolean {
  return items.every((it) => (it.block ?? 0) === 0);
}
