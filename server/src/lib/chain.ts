// Reads several contracts at one block through Multicall3, which has the same address on every network used here.
import { config } from '../config.js';
import { fetchJson, UpstreamError } from './http.js';

const MULTICALL = '0xcA11bde05977b3631167028862bE2a173976CA11';
const RPC: Record<number, string> = {
  56: 'https://bsc-rpc.publicnode.com',
  10: 'https://optimism-rpc.publicnode.com',
  137: 'https://polygon-bor-rpc.publicnode.com',
  8453: 'https://base-rpc.publicnode.com',
  42161: 'https://arbitrum-one-rpc.publicnode.com',
};
export type Call = [to: string, data: string];

const word = (n: number | bigint) => n.toString(16).padStart(64, '0');
const bytes = (hex: string) => word(hex.length / 2) + hex.padEnd(Math.ceil(hex.length / 64) * 64, '0');
export const arg = (value: string | number | bigint) =>
  typeof value === 'string' ? value.slice(2).toLowerCase().padStart(64, '0') : word(value);

// aggregate3((address target, bool allowFailure, bytes callData)[])
export function encodeCalls(calls: Call[]) {
  const items = calls.map(([to, data]) => arg(to) + word(1) + word(96) + bytes(data.slice(2)));
  let at = items.length * 32;
  const offsets = items.map((x) => {
    const here = at;
    at += x.length / 2;
    return word(here);
  });
  return '0x82ad56cb' + word(32) + word(items.length) + offsets.join('') + items.join('');
}
/** One answer per call as 32-byte words, or null when that call failed. */
export function decodeCalls(result: string): (bigint[] | null)[] {
  const hex = result.slice(2),
    at = (byte: number) => BigInt('0x' + (hex.slice(byte * 2, byte * 2 + 64) || '0'));
  const count = Number(at(32));
  return Array.from({ length: count }, (_, i) => {
    const item = 64 + Number(at(64 + i * 32)),
      size = Number(at(item + 64));
    if (!at(item) || !size) return null;
    return Array.from({ length: Math.ceil(size / 32) }, (_, w) => at(item + 96 + w * 32));
  });
}
export async function readChain(chainId: number, calls: Call[]) {
  const url = chainId === 1 ? config.ETH_RPC_URL : RPC[chainId];
  if (!url) throw new UpstreamError('no rpc for chain ' + chainId);
  const { result, error } = await fetchJson<{ result?: string; error?: { message: string } }>(url, {
    body: { jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: MULTICALL, data: encodeCalls(calls) }, 'latest'] },
  });
  if (error || !result || result === '0x') throw new UpstreamError('rpc: ' + (error?.message ?? 'empty result'));
  return decodeCalls(result);
}

export const toAddress = (value: bigint) => '0x' + value.toString(16).padStart(40, '0');
/** A string answer: offset, length, then its bytes. Some old tokens answer with 32 bytes instead. */
export function toText(words: bigint[] | null | undefined) {
  if (!words?.length) return '';
  const hex = (list: bigint[]) => list.map(word).join('');
  const raw = words.length > 2 ? hex(words.slice(2)).slice(0, Number(words[1]) * 2) : hex(words.slice(0, 1));
  return Buffer.from(raw, 'hex').toString('utf8').replace(/\0/g, '');
}
