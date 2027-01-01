// A color of its own for each workspace and person, always the same for the same id.
const COLORS = [['#34D399', '#047857'], ['#FBBF24', '#C2570C'], ['#7DD3FC', '#0369A1'], ['#C4B5FD', '#6D28D9'], ['#FDA4AF', '#BE123C'], ['#5EEAD4', '#0F766E']] as const;

export function gradientOf(id: string): string {
  let sum = 0;
  for (const sign of id) sum = (sum * 31 + sign.charCodeAt(0)) >>> 0;
  const [from, to] = COLORS[sum % COLORS.length]!;
  return `linear-gradient(145deg, ${from}, ${to} 78%)`;
}
