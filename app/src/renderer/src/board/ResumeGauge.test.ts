import { expect, test } from "vitest";
import { resumeGaugeLabel, resumeDetail } from "./ResumeGauge";
test("expiry changes only the prefix", () => {
  const cache = { contextTokens: 225000, recacheTokens: 200000, expiresAt: 42 * 60000 };
  expect(resumeGaugeLabel(cache, 0)).toBe("Cache 42m · 225K context");
  expect(resumeGaugeLabel(cache, cache.expiresAt)).toBe("Cache expired · 225K context");
  expect(resumeDetail(cache, cache.expiresAt)).toContain("200K tokens to recache");
  expect(resumeGaugeLabel({ ...cache, expiresAt: null }, 0)).toBe("225K context");
});
test("Codex reports historical hits only in the tooltip", () => {
  const cache = { contextTokens: 210000, cachedTokens: 186000, observedAt: 0, expiresAt: null };
  expect(resumeGaugeLabel(cache, 0)).toBe("210K context");
  expect(resumeDetail(cache, 10800000)).toContain("186K of 210K input tokens were cached 3h ago");
});
