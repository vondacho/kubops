/** CPU in millicores: "45m", "1.2 cores". */
export function formatCpu(m: number | null | undefined): string {
  if (m === null || m === undefined) return '–';
  if (m < 1000) return `${Math.round(m)}m`;
  const cores = m / 1000;
  return `${cores < 10 ? cores.toFixed(1).replace(/\.0$/, '') : Math.round(cores)} ${cores === 1 ? 'core' : 'cores'}`;
}

/** Bytes in binary units: "210 MiB", "1.4 GiB". */
export function formatBytes(b: number | null | undefined): string {
  if (b === null || b === undefined) return '–';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let v = b;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const digits = i >= 3 && v < 10 ? 1 : 0;
  return `${v.toFixed(digits).replace(/\.0$/, '')} ${units[i]}`;
}

/** Share of a limit (or request) in percent, or null when either side is unknown. */
export function percentOf(used: number | null, of: number | null): number | null {
  return used === null || !of ? null : Math.round((100 * used) / of);
}

/** good below 80 %, warn up to 95 %, bad above. */
export function usageTone(pct: number | null): 'good' | 'warn' | 'bad' | '' {
  if (pct === null) return '';
  return pct > 95 ? 'bad' : pct >= 80 ? 'warn' : 'good';
}
