import { describe, expect, it } from 'vitest';
import type { FunctionItem, Parameter } from './types.js';
import { applyPswToNetto, decodeCurrentPsw } from './decode.js';

/**
 * Two-byte FSW at offset 4 with mask `0xFF 0x0F` — owns the whole low nibble of byte 5
 * but not the high nibble (which a sibling FSW would own).
 */
function fixture(): { fn: FunctionItem; off: Parameter; on: Parameter } {
  const off: Parameter = {
    psw: 0x00,
    pswKeyword: 'nicht_aktiv',
    data: Uint8Array.from([0x00, 0x00]),
  };
  const on: Parameter = {
    psw: 0x01,
    pswKeyword: 'aktiv',
    data: Uint8Array.from([0xa5, 0x03]),
  };
  const fn: FunctionItem = {
    kind: 'function',
    fsw: 0x025f,
    fswKeyword: 'KEYCARDREADER',
    block: 0,
    address: 4,
    length: 2,
    mask: Uint8Array.from([0xff, 0x0f]),
    parameters: [off, on],
  };
  return { fn, off, on };
}

describe('decodeCurrentPsw', () => {
  it('matches the all-zeros PSW against a fresh buffer', () => {
    const { fn, off } = fixture();
    const netto = new Uint8Array(8);
    expect(decodeCurrentPsw(fn, netto)).toBe(off);
  });

  it("matches the active PSW when the FSW's masked bytes line up", () => {
    const { fn, on } = fixture();
    const netto = new Uint8Array(8);
    netto[4] = 0xa5;
    netto[5] = 0x03;
    expect(decodeCurrentPsw(fn, netto)).toBe(on);
  });

  it('ignores bits outside the mask — sibling FSW changes do not flip our decode', () => {
    const { fn, on } = fixture();
    const netto = new Uint8Array(8);
    netto[4] = 0xa5;
    netto[5] = 0xf3; // high nibble owned by sibling FSW; should be ignored
    expect(decodeCurrentPsw(fn, netto)).toBe(on);
  });

  it("returns null when no PSW's masked bytes match (custom/unknown coding)", () => {
    const { fn } = fixture();
    const netto = new Uint8Array(8);
    netto[4] = 0xc0;
    netto[5] = 0x09;
    expect(decodeCurrentPsw(fn, netto)).toBe(null);
  });

  it('returns null when the buffer is too short to cover the FSW slot', () => {
    const { fn } = fixture();
    const netto = new Uint8Array(4); // address=4, length=2 needs at least 6 bytes
    expect(decodeCurrentPsw(fn, netto)).toBe(null);
  });
});

describe('applyPswToNetto', () => {
  it('writes the PSW data into the FSW slot, preserving out-of-mask bits', () => {
    const { fn, on } = fixture();
    const netto = new Uint8Array(8);
    netto[5] = 0xf0; // sibling FSW's high nibble
    const out = applyPswToNetto(fn, on, netto);
    expect(out[4]).toBe(0xa5);
    expect(out[5]).toBe(0xf3); // high nibble preserved, low nibble overwritten
  });

  it('does not mutate the input buffer', () => {
    const { fn, on } = fixture();
    const netto = new Uint8Array(8);
    const copy = Uint8Array.from(netto);
    applyPswToNetto(fn, on, netto);
    expect(Array.from(netto)).toEqual(Array.from(copy));
  });

  it('round-trips: apply then decode returns the same Parameter', () => {
    const { fn, on } = fixture();
    const after = applyPswToNetto(fn, on, new Uint8Array(8));
    expect(decodeCurrentPsw(fn, after)).toBe(on);
  });

  it('pads the output when the input is shorter than address+length', () => {
    const { fn, on } = fixture();
    const out = applyPswToNetto(fn, on, new Uint8Array(2));
    expect(out.length).toBe(6);
    expect(out[4]).toBe(0xa5);
    expect(out[5]).toBe(0x03);
  });

  it('rejects a Parameter that does not belong to this FunctionItem', () => {
    const { fn } = fixture();
    const stranger: Parameter = { psw: 0x99, pswKeyword: 'x', data: Uint8Array.from([0, 0]) };
    expect(() => applyPswToNetto(fn, stranger, new Uint8Array(8))).toThrow(
      /not a member/,
    );
  });
});

describe('block-qualified addressing', () => {
  /**
   * R50 regression: BC1.C07 declares 8 blocks of 31 bytes each, so two FSWs can share
   * the same in-block `address` and differ only by `block`. Addressing the netto buffer
   * with `address` alone folds block 6 onto block 0 — which is how a full 248-byte read
   * collapsed to 31 bytes.
   */
  function blockFixture(block: number): { fn: FunctionItem; off: Parameter; on: Parameter } {
    const off: Parameter = { psw: 0x00, pswKeyword: 'nicht_aktiv', data: Uint8Array.from([0x00]) };
    const on: Parameter = { psw: 0x01, pswKeyword: 'aktiv', data: Uint8Array.from([0x01]) };
    const fn: FunctionItem = {
      kind: 'function',
      fsw: 0x0f02,
      fswKeyword: 'KOMFORTOEFFNUNG_SCHLOSS',
      block,
      address: 0x0f,
      length: 1,
      mask: Uint8Array.from([0x02]),
      parameters: [off, on],
    };
    return { fn, off, on };
  }

  it('reads the byte from its own block, not from block 0', () => {
    const { fn } = blockFixture(6);
    const netto = new Uint8Array(0x800);
    netto[0x60f] = 0x02; // active in block 6
    netto[0x00f] = 0x00; // block 0 stays clear
    expect(decodeCurrentPsw(fn, netto)?.pswKeyword).toBe('aktiv');
  });

  it('does not confuse two FSWs that share an in-block address', () => {
    const inBlock0 = blockFixture(0).fn;
    const inBlock6 = blockFixture(6).fn;
    const netto = new Uint8Array(0x800);
    netto[0x60f] = 0x02;
    expect(decodeCurrentPsw(inBlock6, netto)?.pswKeyword).toBe('aktiv');
    expect(decodeCurrentPsw(inBlock0, netto)?.pswKeyword).toBe('nicht_aktiv');
  });

  it('splices an edit into the block-qualified byte', () => {
    const { fn, on } = blockFixture(6);
    const netto = new Uint8Array(0x800);
    netto[0x60f] = 0x89; // real BC1 byte before the comfort-open change
    const out = applyPswToNetto(fn, on, netto);
    expect(out[0x60f]).toBe(0x8b); // measured value after NCS Expert wrote it
    expect(out[0x00f]).toBe(0x00); // block 0 untouched
  });
})
