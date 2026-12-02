/**
 * The narrowest a row can be without its grid columns spilling out of it: the fixed widths
 * ("120px") and minimums ("minmax(180px,1fr)") added up, plus the gaps between columns and the
 * row's side padding. Flexible columns without a minimum ("1fr") count as nothing.
 */
export function gridMinWidth(columns: string, gap: number, padding: number): number {
  const tracks = columns.trim().split(/\s+(?![^(]*\))/).filter(Boolean);
  const fixed = tracks.reduce((sum, track) => {
    const px = /^(\d+(?:\.\d+)?)px$/.exec(track) ?? /^minmax\(\s*(\d+(?:\.\d+)?)px\s*,/.exec(track);
    return sum + (px ? Number(px[1]) : 0);
  }, 0);
  return Math.ceil(fixed + Math.max(0, tracks.length - 1) * gap + padding);
}
