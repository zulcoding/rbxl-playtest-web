/**
 * Minimal BLAKE3 (hash mode, XOF truncated) for verifying .rbx resource
 * hashes declared as BLAKE3-128 (ADR-0011). No new dependency; node:crypto
 * has no BLAKE3. Verified against known vectors in test/rbx-import.test.ts
 * (empty input -> af1349b9f5f9a1a6a0404dea36dcc949...).
 */
const IV = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);
const MSG_PERMUTATION = [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8];
const CHUNK_START = 1 << 0;
const CHUNK_END = 1 << 1;
const PARENT = 1 << 2;
const ROOT = 1 << 3;
const CHUNK_LEN = 1024;
const BLOCK_LEN = 64;

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function g(state: Uint32Array, a: number, b: number, c: number, d: number, mx: number, my: number): void {
  state[a] = (state[a]! + state[b]! + mx) | 0;
  state[d] = rotr(state[d]! ^ state[a]!, 16);
  state[c] = (state[c]! + state[d]!) | 0;
  state[b] = rotr(state[b]! ^ state[c]!, 12);
  state[a] = (state[a]! + state[b]! + my) | 0;
  state[d] = rotr(state[d]! ^ state[a]!, 8);
  state[c] = (state[c]! + state[d]!) | 0;
  state[b] = rotr(state[b]! ^ state[c]!, 7);
}

function round(state: Uint32Array, m: Uint32Array): void {
  g(state, 0, 4, 8, 12, m[0]!, m[1]!);
  g(state, 1, 5, 9, 13, m[2]!, m[3]!);
  g(state, 2, 6, 10, 14, m[4]!, m[5]!);
  g(state, 3, 7, 11, 15, m[6]!, m[7]!);
  g(state, 0, 5, 10, 15, m[8]!, m[9]!);
  g(state, 1, 6, 11, 12, m[10]!, m[11]!);
  g(state, 2, 7, 8, 13, m[12]!, m[13]!);
  g(state, 3, 4, 9, 14, m[14]!, m[15]!);
}

function permute(m: Uint32Array): Uint32Array {
  const out = new Uint32Array(16);
  for (let i = 0; i < 16; i++) out[i] = m[MSG_PERMUTATION[i]!]!;
  return out;
}

interface Output {
  inputCv: Uint32Array;
  blockWords: Uint32Array;
  counter: number;
  blockLen: number;
  flags: number;
}

function compress(cv: Uint32Array, blockWords: Uint32Array, counter: number, blockLen: number, flags: number): Uint32Array {
  const state = new Uint32Array(16);
  state.set(cv, 0);
  state.set(IV.subarray(0, 4), 8);
  state[12] = counter | 0; // low 32 bits (inputs here are < 4 GiB chunks)
  state[13] = Math.floor(counter / 0x100000000);
  state[14] = blockLen;
  state[15] = flags;
  let m = blockWords;
  round(state, m);
  for (let r = 0; r < 6; r++) {
    m = permute(m);
    round(state, m);
  }
  const out = new Uint32Array(16);
  for (let i = 0; i < 8; i++) {
    out[i] = state[i]! ^ state[i + 8]!;
    out[i + 8] = state[i + 8]! ^ cv[i]!;
  }
  return out;
}

function wordsFromBlock(block: Uint8Array): Uint32Array {
  const words = new Uint32Array(16);
  const view = new DataView(block.buffer, block.byteOffset, BLOCK_LEN);
  for (let i = 0; i < 16; i++) words[i] = view.getUint32(i * 4, true);
  return words;
}

function outputCv(out: Output): Uint32Array {
  return compress(out.inputCv, out.blockWords, out.counter, out.blockLen, out.flags).subarray(0, 8);
}

function chunkOutput(chunk: Uint8Array, counter: number): Output {
  let cv: Uint32Array = IV.slice();
  const blocks = Math.max(1, Math.ceil(chunk.length / BLOCK_LEN));
  for (let b = 0; b < blocks; b++) {
    const start = b * BLOCK_LEN;
    const slice = chunk.subarray(start, Math.min(start + BLOCK_LEN, chunk.length));
    const block = new Uint8Array(BLOCK_LEN);
    block.set(slice);
    const flags = (b === 0 ? CHUNK_START : 0) | (b === blocks - 1 ? CHUNK_END : 0);
    const out: Output = {
      inputCv: cv,
      blockWords: wordsFromBlock(block),
      counter,
      blockLen: slice.length,
      flags,
    };
    if (b === blocks - 1) return out;
    cv = outputCv(out);
  }
  throw new Error("unreachable");
}

function parentOutput(leftCv: Uint32Array, rightCv: Uint32Array): Output {
  const blockWords = new Uint32Array(16);
  blockWords.set(leftCv, 0);
  blockWords.set(rightCv, 8);
  return { inputCv: IV.slice(), blockWords, counter: 0, blockLen: BLOCK_LEN, flags: PARENT };
}

/** BLAKE3 hash of `input`, truncated/extended to `outLen` bytes (XOF). */
export function blake3(input: Uint8Array, outLen = 32): Uint8Array {
  const chunks: Output[] = [];
  if (input.length === 0) {
    chunks.push(chunkOutput(input, 0));
  } else {
    for (let off = 0, counter = 0; off < input.length; off += CHUNK_LEN, counter++) {
      chunks.push(chunkOutput(input.subarray(off, Math.min(off + CHUNK_LEN, input.length)), counter));
    }
  }
  // Binary tree merge, largest power-of-two grouping (reference algorithm:
  // merge chunk CVs pairwise left-to-right with stack discipline).
  const stack: Uint32Array[] = [];
  let root: Output | null = null;
  for (let i = 0; i < chunks.length; i++) {
    const isLast = i === chunks.length - 1;
    if (isLast) {
      // Fold stack into the last chunk output.
      let out = chunks[i]!;
      while (stack.length > 0) {
        out = parentOutput(stack.pop()!, outputCv(out));
      }
      root = out;
    } else {
      let cv = outputCv(chunks[i]!);
      let totalChunks = i + 1;
      while (totalChunks % 2 === 0) {
        cv = outputCv(parentOutput(stack.pop()!, cv));
        totalChunks = Math.floor(totalChunks / 2);
      }
      stack.push(cv);
    }
  }
  const result = new Uint8Array(outLen);
  let written = 0;
  for (let counter = 0; written < outLen; counter++) {
    const words = compress(root!.inputCv, root!.blockWords, counter, root!.blockLen, root!.flags | ROOT);
    const bytes = new Uint8Array(64);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < 16; i++) view.setUint32(i * 4, words[i]!, true);
    const take = Math.min(64, outLen - written);
    result.set(bytes.subarray(0, take), written);
    written += take;
  }
  return result;
}

export function blake3Hex(input: Uint8Array, outLen = 32): string {
  return [...blake3(input, outLen)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
