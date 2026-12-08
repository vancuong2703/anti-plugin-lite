// Display formatters for token counts and estimated cost.
export function formatTokens(n) {
  if (n == null || !Number.isFinite(n)) return '–';
  const a = Math.abs(n);
  if (a >= 1e6 || (a >= 1e3 && Number((a / 1e3).toFixed(1)) >= 1000)) return `${(n / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}

export function formatUsd(n) {
  if (n == null || !Number.isFinite(n)) return '';
  if (n >= 0.01 || n === 0) return `~$${n.toFixed(2)}`;
  return `~$${Number(n.toPrecision(1)).toString()}`;
}
