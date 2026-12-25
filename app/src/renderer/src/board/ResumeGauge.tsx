import { useEffect, useState } from "react";

import type { ResumeProvider, ResumeEstimate } from "../../../shared/ipc";
import styles from "../App.module.css";

const tokens = new Intl.NumberFormat("en", { notation: "compact", maximumSignificantDigits: 3 });

export function useResumeEstimate(
  taskId: string,
  updatedAt: number,
  provider: ResumeProvider | null,
) {
  const key = provider ? `${provider}:${taskId}:${updatedAt}` : null;
  const [result, setResult] = useState<{
    key: string;
    estimate: ResumeEstimate | null;
  } | null>(null);
  useEffect(() => {
    if (!key || !provider) return;
    let request = 0;
    const refresh = () => {
      const current = ++request;
      void window.bottleneck.resumeEstimate(taskId, provider).then(
        (estimate) => {
          if (request === current) setResult({ key, estimate });
        },
        () => {
          if (request === current) setResult(null);
        },
      );
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      request++;
      window.removeEventListener("focus", refresh);
    };
  }, [key, taskId, provider]);
  return result?.key === key ? result.estimate : null;
}

type Cache = ResumeEstimate["cache"];
export function resumeGaugeLabel(cache: Cache, now: number) {
  const context = tokens.format(cache.contextTokens) + " context";
  if (cache.expiresAt === null) return context;
  const minutes = Math.ceil((cache.expiresAt - now) / 60000);
  return (minutes > 0 ? "Cache " + minutes + "m" : "Cache expired") + " · " + context;
}

export function resumeDetail(cache: Cache, now: number) {
  if ("cachedTokens" in cache) {
    const minutes = Math.max(0, Math.floor((now - cache.observedAt) / 60000));
    const age =
      minutes < 1
        ? "just now"
        : minutes < 60
          ? minutes + "m ago"
          : minutes < 1440
            ? Math.floor(minutes / 60) + "h ago"
            : Math.floor(minutes / 1440) + "d ago";
    const input = tokens.format(cache.contextTokens) + " input tokens";
    return cache.cachedTokens === null
      ? "Last request used " + input + " " + age + "."
      : tokens.format(cache.cachedTokens) +
          " of " +
          input +
          " were cached " +
          age +
          ". Current cache status is unknown.";
  }
  if (cache.expiresAt === null) return "Last request’s input size. Cache lifetime unknown.";
  const size = tokens.format(cache.recacheTokens);
  return cache.expiresAt <= now
    ? "Estimated expiry reached. About " + size + " tokens to recache."
    : "About " +
        size +
        " tokens cached. Estimated expiry " +
        new Date(cache.expiresAt).toLocaleTimeString() +
        ".";
}

export function ResumeGauge({ id, cache }: { id: string; cache: Cache }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let timeout: number | undefined;
    function tick() {
      const current = Date.now();
      setNow(current);
      const remaining = cache.expiresAt === null ? 0 : cache.expiresAt - current;
      if (remaining > 0) timeout = window.setTimeout(tick, remaining % 60000 || 60000);
      else if ("observedAt" in cache)
        timeout = window.setTimeout(
          tick,
          60000 - (Math.max(0, current - cache.observedAt) % 60000),
        );
    }
    tick();
    return () => window.clearTimeout(timeout);
  }, [cache]);
  return (
    <span
      id={id}
      className={styles.resumeGauge}
      data-cold={cache.expiresAt !== null && cache.expiresAt <= now ? "" : undefined}
      title={resumeDetail(cache, now)}
    >
      {resumeGaugeLabel(cache, now)}
    </span>
  );
}

/** Prompt caches belong to one model, so a switch sends the whole context again uncached. */
export function ModelSwitchNotice({ model, cache }: { model: string; cache: Cache | null }) {
  const size = cache ? `about ${tokens.format(cache.contextTokens)} tokens of` : "the task’s";
  const expired = cache?.expiresAt != null && cache.expiresAt <= Date.now();
  return (
    <p className={styles.help} role="status">
      {expired
        ? `The next turn switches to ${model}. The cache has already expired, so ${size} context must be recached on either model.`
        : `The next turn switches to ${model} and recaches ${size} context, because models can’t share a cache. Running /compact first makes this smaller.`}
    </p>
  );
}
