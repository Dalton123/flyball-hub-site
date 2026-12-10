// Editorial estimates for a modest ranking improvement. These are illustrative CTRs, not observed site data.
export const demandThresholds = {
  recentDays:28,
  queryDays:90,
  nearFirstPosition:8,
  nearLastPosition:20,
  nearMinImpressions:50,
  unknownMinImpressions:20,
  unknownLimit:50,
  decayMinPreviousClicks:10,
  decayMinFraction:0.25,
  maxPositionGain:5,
  bestTargetPosition:5,
  ctrCurve:[
    [1, .25], [3, .10], [5, .05], [8, .025], [10, .015], [15, .008],
    [20, .004], [30, .002], [40, .001], [100, .0005],
  ],
} as const;

export function estimatedCtr(position: number) {
  const curve: ReadonlyArray<readonly [number, number]> = demandThresholds.ctrCurve;
  const upper = curve.findIndex(([rank]) => rank >= position);
  if (upper === 0) return curve[0][1];
  if (upper < 0) return curve[curve.length - 1][1];
  const [start, lowRankCtr] = curve[upper - 1];
  const [end, highRankCtr] = curve[upper];
  return lowRankCtr + (highRankCtr - lowRankCtr) * ((position - start) / (end - start));
}
