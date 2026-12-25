(() => {
  if (globalThis.bottleneckReview) return;

  const tools = {
    pin: "Click where you want to leave a comment.",
    highlight: "Drag over the area you want to highlight.",
    draw: "Draw over the screenshot.",
  };
  const icon = (paths) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
  const icons = {
    pin: icon('<path d="M20 10c0 5-5.5 10.2-7.4 11.8a1 1 0 0 1-1.2 0C9.5 20.2 4 15 4 10a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>'),
    highlight: icon('<path d="M5 3a2 2 0 0 0-2 2M19 3a2 2 0 0 1 2 2M21 19a2 2 0 0 1-2 2M5 21a2 2 0 0 1-2-2M9 3h1M14 3h1M9 21h1M14 21h1M3 9v1M3 14v1M21 9v1M21 14v1"/>'),
    draw: icon('<path d="M21.2 6.8a2.8 2.8 0 0 0-4-4L3.8 16.2a2 2 0 0 0-.5.8L2 21.4a.5.5 0 0 0 .6.6l4.4-1.3a2 2 0 0 0 .8-.5ZM15 5l4 4"/>'),
    page: icon('<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>'),
    delete: icon('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
    save: icon('<path d="M12 19V5M5 12l7-7 7 7"/>'),
    hide: icon('<path d="M18 6 6 18M6 6l12 12"/>'),
  };
  // The mark from brand/logo/mark.svg, inlined so page content policies cannot block it.
  const logo = `<svg class="brand" viewBox="4 4 56 56" role="img" aria-label="Bottleneck"><path d="M14 10q14 22 0 44M50 10q-14 22 0 44"/></svg>`;
  const notes = [];
  let nextNote = 1;
  let nextFrame = 1;
  let host, toolbar, strip, stage, canvas, hint, review, reviewItems, reviewEmpty, copy, copyFallback;
  let editor, form, comment;
  let project, queue, queueStatus, imageLimit, reconnect;
  let frame, tool, drawing, moving, draft;
  let overlayRoot;
  // Where the toolbar sits in the free space, from 0 (left, top) to 1 (right, bottom).
  let position = { x: 0.5, y: 0 };
  let drag;
  // Space kept clear of the screenshot when the toolbar is against the top or bottom edge.
  let reserved = { top: 0, bottom: 0 };
  const margin = 12;
  let placementEvents;
  let capturing = false;
  let visible = false;
  let revision = 0;
  let submitting = false;
  let submission;
  let projectsReady = false;
  let connecting = false;

  globalThis.bottleneckReview = {
    toggle(styles) {
      if (!host) mount(styles);
      visible = !visible;
      host.style.setProperty("display", visible ? "block" : "none", "important");
      if (visible) {
        placeOverlay();
        watchPlacement();
      } else {
        placementEvents.abort();
        host.hidePopover?.();
      }
    },
  };

  const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

  function activeModal() {
    // The browser makes everything outside the active modal inert, including top-layer popovers.
    // Follow focus through shadow roots so the review remains interactive inside that modal.
    let focused = document.activeElement;
    let modal = null;
    while (focused) {
      modal = focused.closest("dialog:modal") ?? modal;
      if (focused === host || !(focused instanceof HTMLElement)) break;
      focused = (focused.shadowRoot ?? chrome.dom?.openOrClosedShadowRoot(focused))?.activeElement;
    }
    const root = host.getRootNode();
    return modal
      ?? (root instanceof ShadowRoot ? [...root.querySelectorAll("dialog:modal")].at(-1) : null)
      ?? [...document.querySelectorAll("dialog:modal")].at(-1);
  }

  function placeOverlay(raise = false) {
    const parent = activeModal() ?? document.documentElement;
    const moving = host.parentNode !== parent;
    const focused = overlayRoot.activeElement;
    const open = host.showPopover && host.matches(":popover-open");
    if (open && (moving || raise)) host.hidePopover();
    if (moving) parent.append(host);
    if (!open || moving || raise) {
      host.showPopover?.();
      focused?.focus({ preventScroll: true });
    }
    return parent;
  }

  function watchPlacement() {
    placementEvents = new AbortController();
    const { signal } = placementEvents;
    let pending = false;
    let raise = false;
    function refresh(moveToFront = false) {
      raise ||= moveToFront;
      if (pending) return;
      pending = true;
      queueMicrotask(() => {
        pending = false;
        const moveToFront = raise;
        raise = false;
        if (!signal.aborted) observePlacement(placeOverlay(moveToFront));
      });
    }

    document.addEventListener("focusin", () => refresh(), { signal });
    document.addEventListener("fullscreenchange", () => refresh(true), { signal });
    document.addEventListener("toggle", (event) => {
      const target = event.target;
      if (target === host || event.newState !== "open" || !(target instanceof HTMLElement)) return;
      if (target.matches("dialog:modal") || (host.showPopover && target.matches(":popover-open"))) refresh(true);
    }, { capture: true, signal });
    const observer = new MutationObserver((records) => {
      if (!host.isConnected || records.some(({ type, target }) => type === "attributes" && target.localName === "dialog")) {
        refresh();
      }
    });
    let observedRoot;
    function observePlacement(parent) {
      const root = parent.getRootNode();
      if (root === observedRoot) return;
      observedRoot = root;
      observer.disconnect();
      const options = { childList: true, subtree: true, attributes: true, attributeFilter: ["open"] };
      observer.observe(document, options);
      if (root !== document) observer.observe(root, options);
    }
    observePlacement(host.parentNode);
    signal.addEventListener("abort", () => observer.disconnect(), { once: true });
  }

  function mount(styles) {
    host = document.createElement("div");
    host.popover = "manual";
    for (const [name, value] of Object.entries({
      position: "fixed", inset: "0", margin: "0", padding: "0",
      width: "auto", height: "auto", border: "0", background: "transparent", overflow: "visible",
      "z-index": "2147483647", "pointer-events": "none",
    })) host.style.setProperty(name, value, "important");
    const root = host.attachShadow({ mode: "closed" });
    overlayRoot = root;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(styles);
    root.adoptedStyleSheets = [sheet];
    root.innerHTML = `
      <div class="stage" hidden><canvas aria-label="Captured page to annotate"></canvas></div>
      <div class="toolbar" role="group" aria-label="Bottleneck page review">
        ${logo}
        <span class="divider"></span>
        <button data-tool="pin" class="icon" aria-pressed="false" aria-label="Pin a comment">${icons.pin}</button>
        <button data-tool="highlight" class="icon" aria-pressed="false" aria-label="Highlight an area or selected text">${icons.highlight}</button>
        <button data-tool="draw" class="icon" aria-pressed="false" aria-label="Draw">${icons.draw}</button>
        <button id="page" class="icon" aria-label="Back to page" hidden>${icons.page}</button>
        <span class="divider"></span>
        <button id="review" class="primary" aria-expanded="false">Done <span class="count" hidden></span></button>
        <button id="hide" class="icon" aria-label="Hide Bottleneck controls">${icons.hide}</button>
      </div>
      <div class="strip" role="group" aria-label="Screenshots" hidden></div>
      <div class="hint" role="status" hidden></div>
      <div class="panel" aria-label="Review notes" hidden>
        <div class="row">
          <h2>Review notes</h2>
          <span class="row">
            <button id="copy">Copy checklist</button>
            <button id="close-review" class="icon" aria-label="Close review notes">${icons.hide}</button>
          </span>
        </div>
        <div class="panel-body">
          <div class="destination">
            <label for="project">Project on this Mac</label>
            <div class="row">
              <select id="project" disabled><option value="">Select a project</option></select>
              <button id="queue" class="primary" disabled>Create &amp; Queue</button>
            </div>
            <p id="queue-status" role="status" hidden></p>
            <p id="image-limit" role="status" hidden>Use up to 10 screenshots per task. Several notes can share one screenshot.</p>
            <button id="reconnect" hidden>Retry connection</button>
          </div>
          <p id="empty">Add a pin, highlight, or drawing to start your review.</p>
          <textarea id="copy-fallback" aria-label="Markdown checklist" rows="7" readonly hidden></textarea>
          <ul class="review-list"></ul>
        </div>
      </div>
      <div class="shade" hidden>
        <form class="editor" role="dialog" aria-modal="true" aria-label="Comment">
          <textarea id="comment" rows="1" maxlength="4000" aria-label="Comment"></textarea>
          <button id="delete" type="button" class="icon" aria-label="Delete note">${icons.delete}</button>
          <button id="cancel" type="button" class="icon" aria-label="Cancel">${icons.hide}</button>
          <button id="save" type="submit" class="icon primary" aria-label="Save comment">${icons.save}</button>
        </form>
      </div>`;
    toolbar = root.querySelector(".toolbar");
    strip = root.querySelector(".strip");
    stage = root.querySelector(".stage");
    canvas = root.querySelector("canvas");
    hint = root.querySelector(".hint");
    review = root.querySelector(".panel");
    reviewItems = root.querySelector(".review-list");
    reviewEmpty = root.querySelector("#empty");
    copy = root.querySelector("#copy");
    copyFallback = root.querySelector("#copy-fallback");
    project = root.querySelector("#project");
    queue = root.querySelector("#queue");
    queueStatus = root.querySelector("#queue-status");
    imageLimit = root.querySelector("#image-limit");
    reconnect = root.querySelector("#reconnect");
    editor = root.querySelector(".shade");
    form = root.querySelector("form");
    comment = root.querySelector("#comment");

    toolbar.addEventListener("mousedown", (event) => {
      // Keep the page's text selection, and the focus in an open comment, while the toolbar moves.
      const button = event.target.closest("button");
      if (!button || (button.dataset.tool === "highlight" && !frame)) event.preventDefault();
    });
    toolbar.addEventListener("pointerdown", startDrag);
    toolbar.addEventListener("pointermove", moveToolbar);
    toolbar.addEventListener("lostpointercapture", endDrag);
    toolbar.addEventListener("click", (event) => {
      if (drag?.moved) event.stopPropagation();
      // Commit first so the button acts on a finished note.
      else if (draft && event.target.closest("button")) leaveEditor();
    }, true);
    for (const button of toolbar.querySelectorAll("[data-tool]")) {
      button.addEventListener("click", () => void chooseTool(button.dataset.tool));
    }
    root.querySelector("#page").onclick = returnToPage;
    root.querySelector("#review").onclick = () => showReview(review.hidden);
    root.querySelector("#close-review").onclick = () => {
      showReview(false);
      toolbar.querySelector("[aria-pressed=true], #review").focus();
    };
    root.querySelector("#hide").onclick = () => globalThis.bottleneckReview.toggle();
    root.querySelector("#cancel").onclick = closeEditor;
    root.querySelector("#delete").onclick = () => {
      const entry = draft;
      closeEditor();
      removeNote(entry);
    };
    copy.onclick = () => void copyChecklist();
    queue.onclick = (event) => { if (event.isTrusted) void queueReview(); };
    project.onchange = () => { setQueueStatus(""); updateQueue(); };
    reconnect.onclick = (event) => { if (event.isTrusted) void loadProjects(); };
    form.onsubmit = (event) => {
      event.preventDefault();
      saveNote();
    };
    comment.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      form.requestSubmit();
    });
    editor.addEventListener("pointerdown", (event) => {
      if (event.target !== editor) return;
      event.preventDefault();
      leaveEditor();
      // Go straight to another mark. Anywhere else, the click only finishes this note.
      if (markAt(event)) startMark(event);
    });
    comment.addEventListener("input", () => comment.setCustomValidity(""));

    const controlsPlacement = new ResizeObserver(placeControls);
    for (const element of [host, toolbar, strip, hint]) controlsPlacement.observe(element);
    const editorPlacement = new ResizeObserver(placeEditor);
    for (const element of [canvas, form]) editorPlacement.observe(element);
    void restorePosition();
    strip.addEventListener("wheel", (event) => {
      event.preventDefault();
      strip.scrollLeft += event.deltaX + event.deltaY;
    }, { passive: false });
    stage.addEventListener("wheel", (event) => event.preventDefault(), { passive: false });
    editor.addEventListener("wheel", (event) => {
      if (event.target !== comment) event.preventDefault();
    }, { passive: false });
    canvas.addEventListener("pointerdown", startMark);
    canvas.addEventListener("pointermove", moveMark);
    canvas.addEventListener("pointerup", finishMark);
    canvas.addEventListener("pointercancel", cancelMark);
    canvas.addEventListener("lostpointercapture", cancelMark);
    // The page sees these as coming from a plain <div>, so its shortcuts would run while typing.
    for (const type of ["click", "keydown", "keypress", "keyup"]) {
      root.addEventListener(type, (event) => event.stopPropagation());
    }
    window.addEventListener("keydown", onKeyDown, true);
  }

  async function restorePosition() {
    toolbar.style.visibility = "hidden";
    try {
      const { toolbarPosition: saved } = await chrome.storage.local.get("toolbarPosition");
      if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) {
        position = { x: clamp(saved.x, 0, 1), y: clamp(saved.y, 0, 1) };
      }
    } catch {
      // The default position works without storage.
    }
    toolbar.style.visibility = "";
    placeControls();
  }

  /** Place the toolbar, then the screenshot strip, hint, notes, and open screenshot around it. */
  function placeControls() {
    const { width, height } = host.getBoundingClientRect();
    if (!width || !height) return;
    const left = margin + position.x * Math.max(0, width - 2 * margin - toolbar.offsetWidth);
    const top = margin + position.y * Math.max(0, height - 2 * margin - toolbar.offsetHeight);
    const bottom = top + toolbar.offsetHeight;
    const center = left + toolbar.offsetWidth / 2;
    const above = top > height - bottom;
    const centered = (size) => `${clamp(center - size / 2, margin, Math.max(margin, width - size - margin))}px`;
    toolbar.style.left = `${left}px`;
    toolbar.style.top = `${top}px`;
    toolbar.classList.toggle("above", above);
    strip.style.left = centered(strip.offsetWidth);
    strip.style.top = `${above ? top - 6 - strip.offsetHeight : bottom + 6}px`;
    const stripSpace = strip.hidden ? 0 : strip.offsetHeight + 6;
    hint.style.left = centered(hint.offsetWidth);
    hint.style.top = `${above ? top - 6 - stripSpace - hint.offsetHeight : bottom + 6 + stripSpace}px`;
    const panelWidth = Math.min(450, width - 2 * margin);
    review.style.width = `${panelWidth}px`;
    review.style.left = centered(panelWidth);
    review.style.top = above ? "auto" : `${bottom + 6}px`;
    review.style.bottom = above ? `${height - top + 6}px` : "auto";
    review.style.maxHeight = `${(above ? top : height - bottom) - 6 - margin}px`;
    // Wait for the drop so the screenshot does not resize during a drag.
    if (!drag?.moved) {
      const edge = 2 * margin;
      reserved = {
        top: top <= edge ? bottom + 38 + stripSpace : margin,
        bottom: top > edge && height - bottom <= edge ? height - top + 38 + stripSpace : margin,
      };
      stage.style.paddingTop = `${reserved.top}px`;
      stage.style.paddingBottom = `${reserved.bottom}px`;
    }
    placeEditor();
  }

  function startDrag(event) {
    if (event.button !== 0) return;
    const rect = toolbar.getBoundingClientRect();
    drag = {
      pointer: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      moved: false,
    };
    // Capture on the pressed element so a press without a drag still clicks its button.
    event.target.setPointerCapture(event.pointerId);
  }

  function moveToolbar(event) {
    if (drag?.pointer !== event.pointerId) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) return;
    drag.moved = true;
    toolbar.classList.add("dragging");
    const area = host.getBoundingClientRect();
    const fraction = (value, free) => (free > 0 ? clamp((value - margin) / free, 0, 1) : 0);
    position = {
      x: fraction(event.clientX - drag.offsetX - area.left, area.width - 2 * margin - toolbar.offsetWidth),
      y: fraction(event.clientY - drag.offsetY - area.top, area.height - 2 * margin - toolbar.offsetHeight),
    };
    placeControls();
  }

  function endDrag(event) {
    if (drag?.pointer !== event.pointerId) return;
    const { moved } = drag;
    toolbar.classList.remove("dragging");
    // Keep the drag until the click that follows the release, so the click does not press a button.
    setTimeout(() => {
      drag = null;
      if (!moved) return;
      placeControls();
      if (draft) comment.focus({ preventScroll: true });
      void savePosition();
    });
  }

  async function savePosition() {
    try {
      await chrome.storage.local.set({ toolbarPosition: position });
    } catch {
      // The position still applies until this page reloads.
    }
  }

  function onKeyDown(event) {
    // While composing text, keys such as Esc belong to the input method.
    if (!visible || event.isComposing) return;
    if (event.key === "Tab" && draft) {
      const buttons = [...form.querySelectorAll("textarea, button:not([hidden])")];
      const index = buttons.indexOf(form.getRootNode().activeElement);
      if (index === -1 || (event.shiftKey ? index === 0 : index === buttons.length - 1)) {
        event.preventDefault();
        buttons[event.shiftKey ? buttons.length - 1 : 0].focus();
      }
      return;
    }
    if (event.key !== "Escape" || (!draft && review.hidden && !frame)) return;
    event.preventDefault();
    event.stopPropagation();
    if (moving) cancelMove();
    else if (draft) closeEditor();
    else if (!review.hidden) showReview(false);
    else returnToPage();
  }

  function setHint(message) {
    hint.textContent = message;
    hint.hidden = !message;
  }

  function viewport() {
    const visual = window.visualViewport;
    return {
      url: location.href,
      width: visual?.width ?? innerWidth,
      height: visual?.height ?? innerHeight,
      left: visual?.offsetLeft ?? 0,
      top: visual?.offsetTop ?? 0,
      x: scrollX,
      y: scrollY,
    };
  }

  function selectedHighlight(view) {
    const selection = window.getSelection();
    const quote = selection?.toString().trim().slice(0, 500);
    if (!quote || !selection.rangeCount) return null;
    const boxes = [...selection.getRangeAt(0).getClientRects()].map((rect) => {
      const left = Math.max(rect.left - view.left, 0);
      const top = Math.max(rect.top - view.top, 0);
      const right = Math.min(rect.right - view.left, view.width);
      const bottom = Math.min(rect.bottom - view.top, view.height);
      return [left / view.width, top / view.height, (right - left) / view.width, (bottom - top) / view.height];
    }).filter(([, , width, height]) => width > 0 && height > 0);
    if (!boxes.length) return null;
    selection.removeAllRanges();
    return { kind: "highlight", boxes, point: boxes[0].slice(0, 2), quote };
  }

  async function chooseTool(kind) {
    if (capturing || draft) return;
    showReview(false);
    let selected;
    if (!frame) {
      capturing = true;
      const view = viewport();
      selected = kind === "highlight" ? selectedHighlight(view) : null;
      host.style.setProperty("visibility", "hidden", "important");
      try {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const response = await chrome.runtime.sendMessage({ type: "capture-review-viewport" });
        if (response?.error || !response?.image) {
          throw new Error(response?.error ?? "Could not capture the page.");
        }
        const current = viewport();
        if (document.hidden || Object.keys(view).some((key) => view[key] !== current[key])) {
          throw new Error("The page moved during capture. Try again.");
        }
        const image = new Image();
        image.src = response.image;
        await image.decode();
        frame = { id: nextFrame++, image, view, title: document.title };
      } catch (error) {
        setHint(error.message);
        return;
      } finally {
        host.style.removeProperty("visibility");
        capturing = false;
      }
    }
    showFrame(frame, kind);
    if (selected) openEditor({ frame, mark: selected });
  }

  function updateToolbar() {
    stage.hidden = !frame;
    toolbar.querySelector("#page").hidden = !frame;
    for (const button of toolbar.querySelectorAll("[data-tool]")) {
      button.setAttribute("aria-pressed", String(button.dataset.tool === tool));
    }
    setHint(frame ? tools[tool] : "");
    renderStrip();
  }

  function tile(capture, label, ...content) {
    const element = button("", () => (capture ? openFrame(capture) : openLivePage()), label);
    element.className = "tile";
    element.title = label;
    if (capture === (frame ?? null)) element.setAttribute("aria-current", "true");
    element.append(...content);
    return element;
  }

  /** List the live page and every screenshot, so none is lost when another one opens. */
  function renderStrip() {
    strip.hidden = !notes.length;
    if (strip.hidden) {
      strip.replaceChildren();
      return;
    }
    const focused = strip.contains(overlayRoot.activeElement);
    const listed = [...captures().add(frame ?? notes[0].frame)].sort((a, b) => a.id - b.id);
    strip.replaceChildren(tile(null, "Live page", "Live page"), ...listed.map((capture) => {
      const size = notes.filter((entry) => entry.frame === capture).length;
      const thumbnail = document.createElement("canvas");
      // Twice the displayed height, for sharp thumbnails on high-density screens.
      thumbnail.height = 88;
      thumbnail.width = Math.round(88 * capture.image.naturalWidth / capture.image.naturalHeight);
      paint(thumbnail, capture, false);
      const count = document.createElement("span");
      count.className = "count";
      count.textContent = size;
      return tile(capture, `Screenshot ${capture.id}, ${size} ${size === 1 ? "note" : "notes"}`, thumbnail, count);
    }));
    const current = strip.querySelector("[aria-current]");
    strip.scrollLeft = clamp(
      strip.scrollLeft,
      current.offsetLeft + current.offsetWidth + 6 - strip.clientWidth,
      current.offsetLeft - 6,
    );
    if (focused) current.focus({ preventScroll: true });
  }

  /** Reopen a screenshot with its marks, ready for more. */
  function openFrame(capture) {
    if (capturing) return;
    if (draft) leaveEditor();
    showReview(false);
    showFrame(capture, tool ?? "pin");
  }

  function openLivePage() {
    if (capturing) return;
    if (draft) leaveEditor();
    showReview(false);
    returnToPage();
  }

  function showFrame(capture, kind) {
    frame = capture;
    tool = kind;
    canvas.width = capture?.image.naturalWidth ?? 1;
    canvas.height = capture?.image.naturalHeight ?? 1;
    updateToolbar();
    renderCanvas();
  }

  function returnToPage() {
    drawing = null;
    showFrame(null, null);
  }

  function pointOnCanvas(event) {
    const rect = canvas.getBoundingClientRect();
    return [
      clamp((event.clientX - rect.left) / rect.width, 0, 1),
      clamp((event.clientY - rect.top) / rect.height, 0, 1),
    ];
  }

  function startMark(event) {
    if (!frame || !tool || drawing || moving || draft || event.button !== 0) return;
    event.preventDefault();
    showReview(false);
    const entry = markAt(event);
    if (entry) {
      moving = { pointer: event.pointerId, entry, origin: entry.mark, x: event.clientX, y: event.clientY, moved: false };
      canvas.setPointerCapture(event.pointerId);
      return;
    }
    const point = pointOnCanvas(event);
    if (tool === "pin") {
      openEditor({ frame, mark: { kind: tool, point } });
      return;
    }
    drawing = { pointer: event.pointerId, kind: tool, points: [point, point] };
    canvas.setPointerCapture(event.pointerId);
  }

  /** The saved note whose number is under the pointer, topmost first. */
  function markAt(event) {
    if (!frame) return undefined;
    const rect = canvas.getBoundingClientRect();
    const scale = rect.width / canvas.width;
    return notes.findLast(({ frame: capture, mark }) => {
      if (capture !== frame) return false;
      const { x, y, radius } = numberBadge(mark, canvas.width, canvas.height);
      const distance = Math.hypot(event.clientX - rect.left - x * scale, event.clientY - rect.top - y * scale);
      return distance <= Math.max(radius * scale, 12);
    });
  }

  /** Move a whole mark, keeping all of it on the screenshot. */
  function shiftMark({ point, boxes, points, ...mark }, dx, dy) {
    const corners = [
      point,
      ...(points ?? []),
      ...(boxes ?? []).flatMap(([x, y, width, height]) => [[x, y], [x + width, y + height]]),
    ];
    const limit = (delta, values) => clamp(delta, -Math.min(...values), 1 - Math.max(...values));
    const x = limit(dx, corners.map(([value]) => value));
    const y = limit(dy, corners.map(([, value]) => value));
    const shift = ([left, top, ...size]) => [left + x, top + y, ...size];
    return {
      ...mark,
      point: shift(point),
      ...(boxes && { boxes: boxes.map(shift) }),
      ...(points && { points: points.map(shift) }),
    };
  }

  function dragNote(event) {
    const { entry, origin, x, y } = moving;
    const dx = event.clientX - x;
    const dy = event.clientY - y;
    // A quote belongs to the exact text under it, so that highlight stays in place.
    if (origin.quote || (!moving.moved && Math.hypot(dx, dy) < 4)) return;
    moving.moved = true;
    canvas.style.cursor = "grabbing";
    const rect = canvas.getBoundingClientRect();
    entry.mark = shiftMark(origin, dx / rect.width, dy / rect.height);
    renderCanvas();
  }

  function dropNote() {
    const { entry, moved } = moving;
    moving = null;
    canvas.style.cursor = "";
    if (!moved) {
      openEditor(entry);
      return;
    }
    revision++;
    refreshReview();
  }

  function cancelMove() {
    moving.entry.mark = moving.origin;
    moving = null;
    canvas.style.cursor = "";
    renderCanvas();
  }

  function moveMark(event) {
    if (moving) {
      if (moving.pointer === event.pointerId) dragNote(event);
      return;
    }
    if (!drawing) {
      const entry = markAt(event);
      canvas.style.cursor = entry ? "pointer" : "";
      canvas.title = entry ? (entry.mark.quote ? "Click to edit" : "Click to edit, drag to move") : "";
      return;
    }
    if (drawing.pointer !== event.pointerId) return;
    const point = pointOnCanvas(event);
    if (drawing.kind === "draw") drawing.points.push(point);
    else drawing.points[1] = point;
    renderCanvas();
  }

  function markFromStroke({ kind, points }) {
    if (kind === "draw") return { kind, points, point: points[0] };
    const [[x1, y1], [x2, y2]] = points;
    const point = [Math.min(x1, x2), Math.min(y1, y2)];
    return { kind, point, boxes: [[...point, Math.abs(x2 - x1), Math.abs(y2 - y1)]] };
  }

  function finishMark(event) {
    if (moving?.pointer === event.pointerId) {
      dragNote(event);
      dropNote();
      return;
    }
    if (drawing?.pointer !== event.pointerId) return;
    moveMark(event);
    const mark = markFromStroke(drawing);
    drawing = null;
    if (mark.kind === "highlight" && mark.boxes[0].slice(2).some((size) => size < 0.002)) {
      renderCanvas();
      return;
    }
    openEditor({ frame, mark });
  }

  function cancelMark(event) {
    if (moving?.pointer === event.pointerId) {
      cancelMove();
      return;
    }
    if (drawing?.pointer !== event.pointerId) return;
    drawing = null;
    renderCanvas();
  }

  function openEditor(entry) {
    draft = entry;
    comment.required = entry.mark.kind === "pin";
    comment.placeholder = comment.required ? "Add a comment" : "Add a comment (optional)";
    comment.setCustomValidity("");
    comment.value = entry.text ?? "";
    form.querySelector("#delete").hidden = !entry.id;
    editor.hidden = false;
    setHint("Enter to save. Shift + Enter for a new line.");
    placeEditor();
    comment.focus({ preventScroll: true });
    renderCanvas();
  }

  function removeNote(entry) {
    notes.splice(notes.indexOf(entry), 1);
    revision++;
    refreshReview();
    renderCanvas();
  }

  /** The area a mark and its number cover, relative to the overlay. */
  function markBounds(mark, area) {
    const { boxes = [], points = [] } = mark;
    const rect = canvas.getBoundingClientRect();
    const scale = rect.width / canvas.width;
    const badge = numberBadge(mark, canvas.width, canvas.height);
    const radius = (badge.radius + 1) * scale;
    const badgeX = rect.left - area.left + badge.x * scale;
    const badgeY = rect.top - area.top + badge.y * scale;
    const x = (value) => rect.left - area.left + value * rect.width;
    const y = (value) => rect.top - area.top + value * rect.height;
    const corners = [...points, ...boxes.flatMap(([left, top, width, height]) => [[left, top], [left + width, top + height]])];
    const xs = corners.map(([value]) => x(value));
    const ys = corners.map(([, value]) => y(value));
    return {
      left: Math.min(badgeX - radius, ...xs),
      top: Math.min(badgeY - radius, ...ys),
      right: Math.max(badgeX + radius, ...xs),
      bottom: Math.max(badgeY + radius, ...ys),
    };
  }

  /** Put the comment box on the side of the mark where it hides the least of it and avoids the toolbar. */
  function placeEditor() {
    if (!draft || !visible) return;
    const gap = 8;
    const area = editor.getBoundingClientRect();
    const mark = markBounds(draft.mark, area);
    const { offsetWidth: width, offsetHeight: height } = form;
    const controls = [toolbar, strip, hint].map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        left: rect.left - area.left,
        top: rect.top - area.top,
        right: rect.right - area.left,
        bottom: rect.bottom - area.top,
      };
    });
    // Below and above come first because they keep the marked line of text readable.
    const sides = [
      () => [mark.left, mark.bottom + gap],
      (tall) => [mark.left, mark.top - gap - tall],
      () => [mark.right + gap, mark.top],
      () => [mark.left - gap - width, mark.top],
    ].map((side) => (tall) => {
      const [left, top] = side(tall);
      return [clamp(left, margin, area.width - width - margin), clamp(top, reserved.top, area.height - tall - reserved.bottom)];
    });
    // Compare sides at full height so the box does not jump to another side while typing.
    const tallest = Math.max(height, 132);
    const hidden = sides.map((side) => {
      const [left, top] = side(tallest);
      const overlap = (box) => Math.max(0, Math.min(left + width, box.right) - Math.max(left, box.left))
        * Math.max(0, Math.min(top + tallest, box.bottom) - Math.max(top, box.top));
      // The toolbar sits on top, so hiding behind it is worse than covering part of the mark.
      return overlap(mark) + 10 * controls.reduce((sum, box) => sum + overlap(box), 0);
    });
    const [left, top] = sides[hidden.indexOf(Math.min(...hidden))](height);
    form.style.left = `${left}px`;
    form.style.top = `${top}px`;
  }

  function saveNote() {
    const text = comment.value.trim();
    if (!text && comment.required) {
      comment.setCustomValidity("Enter a comment for this pin.");
      comment.reportValidity();
      return;
    }
    if (!draft.id) notes.push({ ...draft, id: nextNote++, text });
    if (!draft.id || draft.text !== text) revision++;
    if (draft.id) draft.text = text;
    closeEditor();
    refreshReview();
  }

  /** Clicking away keeps the note. Only a pin without a comment is dropped. */
  function leaveEditor() {
    if (comment.value.trim() || !comment.required) saveNote();
    else closeEditor();
  }

  function closeEditor() {
    draft = null;
    editor.hidden = true;
    updateToolbar();
    renderCanvas();
    toolbar.querySelector("[aria-pressed=true]")?.focus();
  }

  function renderCanvas() {
    if (!frame) return;
    paint(canvas, frame, true);
  }

  function paint(surface, capture, preview) {
    const ctx = surface.getContext("2d");
    const { width, height } = surface;
    ctx.drawImage(capture.image, 0, 0, width, height);
    for (const entry of notes) {
      if (entry.frame === capture) paintMark(ctx, width, height, entry.mark, entry.id);
    }
    if (!preview) return;
    if (draft?.frame === capture && !draft.id) paintMark(ctx, width, height, draft.mark, nextNote);
    if (drawing) paintMark(ctx, width, height, markFromStroke(drawing));
  }

  /** Where a mark's number is drawn, kept fully inside the surface. */
  function numberBadge({ point }, width, height) {
    const unit = Math.max(1, Math.min(width, height) / 380);
    const radius = 11 * unit;
    const inside = (value, size) => clamp(value * size, radius + 1, size - radius - 1);
    return { unit, radius, x: inside(point[0], width), y: inside(point[1], height) };
  }

  function paintMark(ctx, width, height, mark, id) {
    const { unit, radius, x: badgeX, y: badgeY } = numberBadge(mark, width, height);
    if (mark.boxes) {
      for (const [x, y, w, h] of mark.boxes) {
        ctx.fillStyle = "#ffd34c66";
        ctx.fillRect(x * width, y * height, w * width, h * height);
        ctx.lineWidth = unit;
        ctx.strokeStyle = "#9b6500";
        ctx.strokeRect(x * width, y * height, w * width, h * height);
      }
    }
    if (mark.points) {
      ctx.beginPath();
      for (const [x, y] of mark.points) ctx.lineTo(x * width, y * height);
      ctx.lineCap = ctx.lineJoin = "round";
      ctx.strokeStyle = "#202020";
      ctx.lineWidth = 6 * unit;
      ctx.stroke();
      ctx.strokeStyle = "#ffd34c";
      ctx.lineWidth = 3 * unit;
      ctx.stroke();
    }
    if (!id) return;
    ctx.beginPath();
    ctx.arc(badgeX, badgeY, radius, 0, 2 * Math.PI);
    ctx.fillStyle = "#202020";
    ctx.fill();
    ctx.strokeStyle = "#ffd34c";
    ctx.lineWidth = 1.5 * unit;
    ctx.stroke();
    ctx.fillStyle = "#fff5d6";
    ctx.font = `bold ${11 * unit}px system-ui`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(id), badgeX, badgeY);
  }

  function showReview(open) {
    review.hidden = !open;
    toolbar.querySelector("#review").setAttribute("aria-expanded", String(open));
    if (open) {
      refreshReview();
      if (!projectsReady && !submitting) void loadProjects();
    }
  }

  function button(text, action, description) {
    const element = document.createElement("button");
    element.textContent = text;
    if (description) element.setAttribute("aria-label", description);
    element.onclick = action;
    return element;
  }

  const filename = ({ id }) => `bottleneck-review-${String(id).padStart(2, "0")}.png`;
  const captures = () => new Set(notes.map(({ frame }) => frame).sort((a, b) => a.id - b.id));
  const maxImages = 10;

  function setQueueStatus(message) {
    queueStatus.textContent = message;
    queueStatus.hidden = !message;
  }

  function updateQueue() {
    imageLimit.hidden = captures().size <= maxImages;
    project.disabled = submitting || !projectsReady;
    queue.disabled = submitting || !project.value || !notes.length || !imageLimit.hidden;
    queue.textContent = submitting ? "Sending…" : "Create & Queue";
  }

  async function requestBrowserReview(message) {
    const reload = "Reload Bottleneck Page Review on the browser’s Extensions page. Then refresh this tab and reopen the toolbar.";
    let reply;
    try {
      if (!chrome.runtime.getManifest().permissions.includes("nativeMessaging")) throw new Error(reload);
      reply = await chrome.runtime.sendMessage(message);
    } catch (error) {
      if (/extension context invalidated|receiving end does not exist/i.test(error.message)) throw new Error(reload);
      throw error;
    }
    if (!reply) throw new Error(reload);
    return reply;
  }

  async function loadProjects() {
    if (connecting) return;
    connecting = true;
    reconnect.hidden = true;
    setQueueStatus("Connecting to Bottleneck…");
    try {
      const result = await requestBrowserReview({ type: "browser-review-projects" });
      if (!result.ok) throw new Error(result.error);
      project.replaceChildren(new Option("Select a project", ""));
      for (const { id, name } of result.projects) project.add(new Option(name, id));
      if (result.projects.length === 1) project.value = result.projects[0].id;
      else if (result.projects.some(({ id }) => id === result.projectId)) project.value = result.projectId;
      projectsReady = true;
      setQueueStatus(result.projects.length ? "Uses your saved agent, model, and effort defaults." : "Add a project folder in Bottleneck first.");
    } catch (error) {
      setQueueStatus(error.message);
      reconnect.hidden = false;
    } finally {
      connecting = false;
      updateQueue();
    }
  }

  function submissionId() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  async function queueReview() {
    if (queue.disabled || submitting) return;
    submitting = true;
    updateQueue();
    const projectName = project.selectedOptions[0].textContent;
    setQueueStatus(`Sending to ${projectName}…`);
    try {
      if (submission?.revision !== revision || submission.projectId !== project.value) {
        const frames = [...captures()];
        const siteTitle = frames[0].title.trim() || new URL(frames[0].view.url).hostname;
        const images = frames.map((capture) => {
          const image = renderExport(capture, true);
          const png = image.toDataURL("image/png");
          if (png.length <= 2_800_000) return { filename: filename(capture), dataUrl: png };
          return { filename: filename(capture).replace(/\.png$/, ".jpg"), dataUrl: image.toDataURL("image/jpeg", 0.93) };
        });
        const fileByCapture = new Map(frames.map((capture, index) => [capture, images[index].filename]));
        submission = {
          revision,
          projectId: project.value,
          notes: notes.map((entry) => ({ entry, text: entry.text, mark: entry.mark })),
          payload: {
            submissionId: submissionId(),
            projectId: project.value,
            title: `Page review — ${siteTitle}`.slice(0, 200),
            body: checklist((capture) => fileByCapture.get(capture)),
            images,
          },
        };
      }
      const sending = submission;
      const result = await requestBrowserReview({ type: "browser-review-submit", review: sending.payload });
      if (!result.ok || !result.taskId) throw new Error(result.error ?? "Bottleneck did not confirm the review. Retry to check the submission.");
      submission = null;
      clearSent(sending.notes);
      setQueueStatus(`Queued in ${projectName}.`);
    } catch (error) {
      setQueueStatus(error.message);
    } finally {
      submitting = false;
      updateQueue();
    }
  }

  /** Remove queued notes so the next task does not repeat them. Notes changed while sending stay. */
  function clearSent(sent) {
    for (const { entry, text, mark } of sent) {
      const editing = draft === entry || moving?.entry === entry;
      const index = notes.indexOf(entry);
      if (index !== -1 && !editing && entry.text === text && entry.mark === mark) notes.splice(index, 1);
    }
    revision++;
    refreshReview();
    renderCanvas();
  }

  function refreshReview() {
    const count = toolbar.querySelector(".count");
    count.textContent = notes.length;
    count.hidden = !notes.length;
    copy.textContent = "Copy checklist";
    copyFallback.hidden = true;
    copy.disabled = notes.length === 0;
    reviewEmpty.hidden = notes.length > 0;
    updateQueue();
    renderStrip();
    reviewItems.replaceChildren();
    for (const capture of captures()) {
      const header = document.createElement("li");
      header.className = "row";
      const name = document.createElement("strong");
      name.textContent = `Screenshot ${capture.id}`;
      const captureActions = document.createElement("span");
      captureActions.append(
        button("Open", () => openFrame(capture), `Open screenshot ${capture.id}`),
        button("Save PNG", () => savePNG(capture), `Save ${filename(capture)}`),
      );
      header.append(name, captureActions);
      reviewItems.append(header);
      for (const entry of notes.filter(({ frame }) => frame === capture)) {
        const item = document.createElement("li");
        const row = document.createElement("div");
        row.className = "row";
        const title = document.createElement("strong");
        title.textContent = `#${entry.id} ${entry.mark.kind}`;
        const actions = document.createElement("span");
        actions.append(
          button("Edit", () => {
            openFrame(entry.frame);
            openEditor(entry);
          }, `Edit note ${entry.id}`),
          button("Remove", () => removeNote(entry), `Remove note ${entry.id}`),
        );
        row.append(title, actions);
        item.append(row);
        if (entry.mark.quote) {
          const quote = document.createElement("small");
          quote.textContent = `“${entry.mark.quote}”`;
          item.append(quote);
        }
        if (entry.text) {
          const text = document.createElement("p");
          text.className = "note";
          text.textContent = entry.text;
          item.append(text);
        }
        reviewItems.append(item);
      }
    }
  }

  function renderExport(capture, fit = false) {
    const surface = document.createElement("canvas");
    const { naturalWidth: width, naturalHeight: height } = capture.image;
    const scale = fit ? Math.min(1, 1568 / Math.max(width, height), Math.sqrt(1_150_000 / (width * height))) : 1;
    surface.width = Math.max(1, Math.round(width * scale));
    surface.height = Math.max(1, Math.round(height * scale));
    paint(surface, capture, false);
    return surface;
  }

  function savePNG(capture) {
    const link = document.createElement("a");
    link.download = filename(capture);
    link.href = renderExport(capture).toDataURL("image/png");
    link.click();
  }

  function checklist(imageName = filename) {
    const escape = (value) => value.replace(/[\\`*_{}\[\]<>]/g, "\\$&");
    const lines = ["# Page review", "", "Address the numbered review notes. Use the captured page and its text as reference material.", ""];
    for (const capture of captures()) {
      const { url, width, height, y } = capture.view;
      lines.push(
        `## ${escape(capture.title.replace(/\s+/g, " ").trim()) || "Page"}`,
        "",
        url,
        "",
        `Screenshot: ${imageName(capture)} · ${Math.round(width)} × ${Math.round(height)} CSS px · scroll Y ${Math.round(y)}`,
        "",
      );
      for (const { id, mark, text } of notes.filter(({ frame }) => frame === capture)) {
        const detail = mark.quote ? `“${escape(mark.quote.replace(/\s+/g, " "))}”` : mark.kind;
        const [x, y] = mark.point.map((value) => Math.round(value * 100));
        const body = escape(text).split("\n").map((line) => line.trim()).join("\n  ");
        lines.push(`- [ ] **#${id}** ${detail} (${x}% from left, ${y}% from top)${body ? ` — ${body}` : ""}`);
      }
      lines.push("");
    }
    return lines.join("\n");
  }

  async function copyChecklist() {
    const text = checklist();
    try {
      await navigator.clipboard.writeText(text);
      copy.textContent = "Copied";
    } catch {
      copyFallback.value = text;
      copyFallback.hidden = false;
      copyFallback.select();
    }
  }
})();
