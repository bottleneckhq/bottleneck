chrome.action.onClicked.addListener(async (tab) => {
  try {
    if (!/^https?:\/\//.test(tab.url ?? "")) throw new Error("Unsupported page");
    const css = await fetch(chrome.runtime.getURL("overlay.css")).then((response) => response.text());
    const target = { tabId: tab.id };
    await chrome.scripting.executeScript({ target, files: ["overlay.js"] });
    await chrome.scripting.executeScript({
      target,
      func: (styles) => globalThis.bottleneckReview.toggle(styles),
      args: [css],
    });
    await chrome.action.setBadgeText({ tabId: tab.id, text: "" });
    await chrome.action.setTitle({ tabId: tab.id, title: "Review this page with Bottleneck" });
  } catch {
    await chrome.action.setBadgeText({ tabId: tab.id, text: "!" });
    await chrome.action.setTitle({ tabId: tab.id, title: "Bottleneck Page Review needs a regular web page" });
  }
});

const nativeHost = "dev.bottleneck.browser_review";

async function localReviewRequest(request) {
  try {
    const response = await chrome.runtime.sendNativeMessage(nativeHost, { version: 1, ...request });
    return response ?? { ok: false, error: "Chrome did not receive a reply from Bottleneck. Retry the connection." };
  } catch (error) {
    if (/native messaging host not found|access to the specified native messaging host is forbidden/i.test(error.message)) {
      return { ok: false, error: "In Bottleneck, choose Bottleneck → Connect Browser Extension, then retry here." };
    }
    throw error;
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type !== "browser-review-projects" && message?.type !== "browser-review-submit") return;
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || !sender.tab || !/^https?:\/\//.test(sender.url ?? "")) {
    reply({ ok: false, error: "Reopen Bottleneck Page Review from the extension button on this page." });
    return;
  }
  const site = `review-project:${new URL(sender.url).origin}`;
  (async () => {
    if (message.type === "browser-review-projects") {
      const result = await localReviewRequest({ operation: "projects" });
      if (!result?.ok) return result;
      const saved = await chrome.storage.local.get(site).catch(() => ({}));
      return { ...result, projectId: saved[site] };
    }
    const { submissionId, projectId, title, body, images } = message.review;
    const result = await localReviewRequest({ operation: "submit", submissionId, projectId, title, body, images });
    if (result?.ok) await chrome.storage.local.set({ [site]: projectId }).catch(console.error);
    return result;
  })().then(reply, (error) => reply({ ok: false, error: error.message }));
  return true;
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type !== "capture-review-viewport" || sender.frameId !== 0 || !sender.tab) return;
  const { id, windowId } = sender.tab;

  async function checkActiveTab() {
    const [active] = await chrome.tabs.query({ active: true, windowId });
    if (active?.id !== id || active.url !== sender.url) {
      throw new Error("Return to the review tab and try again.");
    }
  }

  async function capture() {
    await checkActiveTab();
    const image = await chrome.tabs.captureVisibleTab(windowId, { format: "png" });
    await checkActiveTab();
    return { image };
  }

  (async () => {
    try {
      return await capture();
    } catch (error) {
      if (!error.message.includes("MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND")) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1100));
      return capture();
    }
  })().then(reply, (error) => reply({ error: error.message }));

  return true;
});
