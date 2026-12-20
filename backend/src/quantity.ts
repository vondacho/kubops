/**
 * Kubernetes resource quantities ("250m", "1.5", "128Mi", "1G", "123456n"...).
 * See https://kubernetes.io/docs/reference/kubernetes-api/common-definitions/quantity/
 */

const BINARY: Record<string, number> = { Ki: 2 ** 10, Mi: 2 ** 20, Gi: 2 ** 30, Ti: 2 ** 40, Pi: 2 ** 50, Ei: 2 ** 60 };
const DECIMAL: Record<string, number> = { n: 1e-9, u: 1e-6, m: 1e-3, '': 1, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18 };

/** A quantity as a plain number (cores for CPU, bytes for memory). Throws on an unknown format. */
export function parseQuantity(q: string | number): number {
  if (typeof q === 'number') return q;
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)([a-zA-Z]*)$/.exec(q.trim());
  if (!m) throw new Error(`invalid quantity "${q}"`);
  const [, num, suffix] = m;
  const factor = BINARY[suffix] ?? DECIMAL[suffix];
  if (factor === undefined) throw new Error(`invalid quantity suffix in "${q}"`);
  return Number(num) * factor;
}

/** CPU in millicores, rounded. */
export function parseCpu(q: string | number): number {
  return Math.round(parseQuantity(q) * 1000);
}

/** Memory in bytes, rounded. */
export function parseMemory(q: string | number): number {
  return Math.round(parseQuantity(q));
}
