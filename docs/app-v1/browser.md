# Browser pane

Status: implemented on 2026-12-20.

Browser is built into the shell, not a mod. Choose **Browser** in a Workspace pane's
menu to open web pages beside tasks and terminals, such as a dev server on
`localhost`. It is one page per pane; split the pane for another page.

**Settings → Mods → Documentation** opens a new Workspace tab with a Browser
pane showing the installed app's bundled reference. It works offline and
reopens at the last saved reference section. The external browser button is
disabled there.

## Using it

- The toolbar has Back, Forward, Reload (Stop while loading), the address bar,
  and **Open in your browser**.
- Typed addresses without a scheme open over http for local hosts (`localhost`,
  `*.localhost`, `127.x.x.x`, `0.0.0.0`, `[::1]`) and over https otherwise.
  `:3000` is short for `localhost:3000`. Text without a dot or port, such as a
  search, is refused; there is no search engine.
- `file:///` addresses open files on this computer, such as
  `file:///Users/me/site/index.html`. Files on a network host are refused. **Open in
  your browser** opens the file in its default app, or shows it in the file manager
  if opening it would run something.
- Previewable `.html` and `.htm` links in task activity and the Bottleneck agent
  conversation open in Browser beside the conversation. Relative paths resolve
  from the task's checkout.
- Web links in task activity, the Bottleneck agent conversation, Markdown files, and epic notes
  open in a split pane, or in your default browser if you choose that in **Settings → General**.
  Cmd/Ctrl+click always uses your browser. Right-click one, or press Shift+F10 on it, for **Open
  in split pane**, **Open in your browser**, and **Copy link**. The split opens beside the pane with
  the link, or focuses a pane already on that page. The board's epic page has no panes, so it
  leaves it out and always uses the browser. An epic open in a workspace tab has them.
- File links open in a split pane when Bottleneck can preview them, or always in their default
  app if you choose that in **Settings → General**. The menu lists your choice first.
- Right-click a file link for **Open in split pane**, **Open in default app**, **Show in Finder**
  (**Show in file manager** on other systems), and **Copy path**. For `.html` and `.htm` files,
  **Open in split pane** shows the rendered page, and **Open source in Files** shows its text.
  Files that would run something are shown in their folder instead of opened.
- Only http, https, and local file pages open. Links that would open a new window open in the
  same pane. Popups that need their opener, as some sign-in flows do, don't work.
- The address bar follows redirects even when focused. Typing takes precedence
  until submission, Escape, or leaving the field.
- A failed load shows the error with **Try again**.
- Each pane's last page is saved in its Workspace layout (`ui.workspaceTabs.<tabId>`
  or `ui.taskWorkspace.<taskId>`) and opens again on the next launch. Back and
  forward history is not saved. A redirect beyond the 8,192-character IPC limit
  leaves that pane blank on restore. The rest of the layout is preserved.
- Pages share one persistent session (`persist:browser`), separate from the
  app's, so sign-ins and cookies last across launches.

With the page focused, Cmd/Ctrl+R reloads it, Cmd/Ctrl+Shift+R reloads without
the cache, Cmd/Ctrl+Alt+I opens its developer tools, and Cmd/Ctrl+L focuses the
address bar. The shell's own Cmd/Ctrl shortcuts still work: `[` and `]` with or
without Shift, 1–9, `,`, B, J, K, N, P, T, U, D, and Shift+D. Editing keys such as
copy, paste, undo, and find stay with the page. Cmd/Ctrl+J opens a journal note
only when the experimental journal is on, and
closing the note returns the keyboard to the page. While the journal is off, the shell
still takes the key from the page and does nothing.
Cmd/Ctrl+W closes the pane through the app menu.
In development, Cmd/Ctrl+Shift+B rebuilds and restarts Bottleneck while idle.

## How it works

Main owns each page as an Electron `WebContentsView` in the app window
([`browser.ts`](../../app/src/main/browser.ts)). Electron recommends it over
`<webview>`, and its `webContents` can later be driven through the debugger for
agent control. The app window keeps `webviewTag: false`.

A native view is drawn above all of the shell's HTML. The pane
([`BrowserPane.tsx`](../../app/src/renderer/src/browser/BrowserPane.tsx)) keeps
the view on its page area and hides it whenever shell UI would otherwise be
behind it:

- A modal dialog is open, or a popover or dropdown overlaps the page area, such
  as a pane menu, a picker in a neighboring pane, or the navbar project filter.
- A task notification card overlaps the page area. Pages outside the cards
  stay live, and an affected page becomes live again without reloading once
  its last overlapping card is dismissed or expires. Click the page snapshot
  to dismiss its overlapping cards and return keyboard and pointer control to
  the live page. The next click or scroll goes to the page.
- A pane is being dragged to a new position.

While hidden for these, a snapshot of the page stands in for it. Large snapshots
are scaled to at most 1,400 pixels on their longest edge before PNG encoding.
The view is also hidden without a snapshot when Workspace isn't shown, and while
the pane has no page or a load error. Closing the pane, or reloading or losing
the shell, closes its pages.

Pages get no preload, Node, or Electron access. They run sandboxed with context
isolation. Their session denies every permission request except writing the
clipboard. Navigation and redirects to schemes other than http and https are
blocked, except that a local file can link to another. Main loads the bundled mod documentation for its reserved address
when the shell opens it. The document has no network or scripting access.

### Local files

By default, Electron lets a `file:` page read any file the user can, through fetch,
frames, workers, and JSON imports, and send the contents elsewhere. Main therefore
serves `file:` for the Browser session itself and adds a Content Security Policy that
limits those requests to the web, `data:`, and `blob:`. Relative styles, scripts, images,
and links work. A page that fetches or frames its own local files, or uses local workers,
needs a dev server. Seeking in local audio and video doesn't work. A local page can still
display an image from any path it can guess, and read its pixels, so open only files you
trust.

### Keyboard focus

Each page has its own native keyboard focus, which the shell can't take back from the
renderer. When main passes on a shell shortcut pressed in a page, or closes a focused
page, it first focuses the shell's own contents. Otherwise the shell would look focused
while the page still received every key. When a page gains focus, the pane blurs the
shell's focused element so it can't reclaim or misreport focus later.

A hidden page gives the keyboard back to the shell, and a pane under a toast or menu doesn't
hand it over. The pane holds focus meanwhile, ignoring unmodified keys other than Escape, and
returns it to the page once uncovered. In case a hidden page still holds
the keyboard, **Show Previous Tab** and **Show Next Tab** are also in the app's Window menu
(Cmd/Ctrl+Shift+`[` and `]`). The menu only receives keys that neither the shell nor a page
used, then focuses the shell and sends it the keys.

Pages don't take focus when they load, reload, or redirect. They get it when their pane
is focused, an address is submitted, or a saved page appears while its address bar has
focus.

### IPC

Two desktop-only channels, defined in [`shared/ipc.ts`](../../app/src/shared/ipc.ts)
and [`shared/browser.ts`](../../app/src/shared/browser.ts):

- `bottleneck:browser`: the trusted shell's requests, checked with
  `browserRequestSchema`. Actions are `open`, `navigate`, `back`, `forward`,
  `reload`, `stop`, `focus`, `external`, `close`, `show` (with bounds in CSS
  pixels, which main scales by the window's zoom), and `hide` (optionally
  returning a PNG snapshot).
- `bottleneck:browser-event`: main's reports of a page's state (URL, title,
  history, loading, error), its focus, and shell shortcuts pressed in it.

Mod frames can't use either channel. There is no mod SDK or public API for the
browser, and the domain API, entity schemas, migrations, and dependencies are
unchanged.

## Not included yet

Tabs within a pane, a navbar page, annotating a page into a task (the Chrome
extension's page review does this outside the
app), agent control through the debugger, device emulation, downloads beyond
Electron's default save dialog, and a search engine in the address bar.
