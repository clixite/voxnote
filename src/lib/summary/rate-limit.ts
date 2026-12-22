/**
 * Frein best-effort par IP pour `POST /api/summary`, en mémoire du process
 * (mêmes limites que `src/lib/transcription/rate-limit.ts`). Plus strict : un
 * résumé coûte bien plus de quota qu'un segment.
 */

const WINDOW_MS = 10 * 60 * 1000;
export const MAX_SUMMARIES_PER_WINDOW = 10;
const MAX_TRACKED_IPS = 5000;

const buckets = new Map<string, { count: number; windowStart: number }>();

export function isSummaryRateLimited(ip: string): boolean {
  const now = Date.now();
  for (const [key, bucket] of buckets) {
    if (now - bucket.windowStart > WINDOW_MS) buckets.delete(key);
  }
  const bucket = buckets.get(ip);
  if (bucket) {
    bucket.count += 1;
    return bucket.count > MAX_SUMMARIES_PER_WINDOW;
  }
  buckets.set(ip, { count: 1, windowStart: now });
  if (buckets.size > MAX_TRACKED_IPS) {
    const oldest = buckets.keys().next().value;
    if (oldest !== undefined) buckets.delete(oldest);
  }
  return false;
}

export function resetSummaryRateLimitForTests(): void {
  buckets.clear();
}
