window.__GOOFY = {
  ALT_TEXT_TO_EMOJI: {
    "(Y)": "👍",
    "❤": "❤️",
  },

  // Snippets that mean the latest message is your own. Facebook localizes the
  // "You: " prefix, so English alone misses non-English accounts (issue #519).
  // Add your language here if your own messages still trigger notifications.
  IGNORED_SNIPPET_PREFIXES: [
    "You sent ", // "You sent an attachment.", "You sent a photo.", ...
    "You: ", // English
    "Ty: ", // Polish
    "Du: ", // German
    "Vous : ", // French
    "Vous: ",
    "Tú: ", // Spanish
    "Tu: ", // Italian, Portuguese (Portugal)
    "Você: ", // Portuguese (Brazil)
    "Jij: ", // Dutch
  ],

  // Facebook ships auto-generated CSS class names that change when Facebook
  // updates its site. Every such class Goofy depends on lives here, so when
  // notifications or the badge break, this is the one place to update.
  // Run window.__GOOFY.checkSelectors() in the Web Inspector to see which
  // ones still match.
  SELECTORS: {
    threadList: '[role="navigation"] [role="grid"]',
    threadLink: '[role="navigation"] [role="row"] a',
    firstTab: '[role="tablist"] [role="tab"]',
    threadName: "span.xlyipyv",
    snippet: "div.xi81zsa span",
    unreadDot: '[role="button"] .x1spa7qu',
    mutedIcon: "svg.x14rh7hd",
    screenReaderOnly: "x1i1rx1s",
  },

  // How long to collect a burst of chat-list changes into one scan.
  SCAN_DELAY_MS: 100,

  // Set to true to send diagnostics to the app's log. Off by default: every
  // log crosses into Swift, and the badge path logs on each scan.
  DEBUG: false,

  threadSnapshots: null,
  lastBadgeCount: null,
  pageReady: false,

  postToNative: function (message) {
    if (
      window.webkit &&
      window.webkit.messageHandlers &&
      window.webkit.messageHandlers.goofy
    ) {
      window.webkit.messageHandlers.goofy.postMessage(message);
    }
  },

  getTextWithImageAlts: function (element) {
    if (!element) return "";

    let result = "";
    for (const node of element.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        result += node.textContent;
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        // Skip screen-reader-only elements (e.g. "Ungelesene Nachricht:")
        if (node.classList.contains(this.SELECTORS.screenReaderOnly)) continue;
        if (node.tagName === "IMG") {
          const alt = node.alt || "";
          result += this.ALT_TEXT_TO_EMOJI[alt] || alt;
        } else {
          result += this.getTextWithImageAlts(node);
        }
      }
    }
    return result;
  },

  log: function (message) {
    if (!this.DEBUG) return;
    const timestamp = new Date().toISOString();
    const logEntry = `[${timestamp}] ${message}`;
    console.log(`[Goofy] ${logEntry}`);
    this.postToNative({ type: "log", message: logEntry });
  },

  // --- Reusable observer that re-attaches when the element is removed ---
  //
  // Facebook's page changes constantly. Watching all of document.body just to
  // notice when the thread list gets replaced made Goofy do work on every
  // change anywhere in the page (issue #509). Instead, we check every few
  // seconds whether the element is still attached, and only scan the thread
  // list once its changes have settled.

  observe: function (selector, callback, options = {}) {
    const {
      subtree = true,
      childList = true,
      characterData = true,
      // Unread dots and tab selection change through attributes, not only
      // added or removed elements, so watch those too.
      attributeFilter = ["class", "aria-selected", "aria-label"],
      findInterval = 300,
      retryInterval = 3000,
      delayMs = this.SCAN_DELAY_MS,
      onSetup = null,
      onRemove = null,
    } = options;

    let contentObserver = null;
    let removalCheck = null;
    let scanTimer = null;

    const setup = () => {
      const element = document.querySelector(selector);
      if (!element) {
        // Poll quickly so the badge and notifications start as soon as
        // Messenger renders the chat list, not up to seconds later.
        setTimeout(setup, findInterval);
        return;
      }

      this.log(`observe(${selector}): attached`);
      if (onSetup) onSetup(element);

      contentObserver?.disconnect();
      // Collect a burst of changes (typing indicators, presence, timestamps)
      // into one scan. The scan runs a fixed delay after the first change, so
      // a page that never stops changing can't postpone it forever.
      contentObserver = new MutationObserver(() => {
        if (scanTimer) return;
        scanTimer = setTimeout(() => {
          scanTimer = null;
          callback(element);
        }, delayMs);
      });
      contentObserver.observe(element, {
        subtree,
        childList,
        characterData,
        attributes: true,
        attributeFilter,
      });

      clearInterval(removalCheck);
      removalCheck = setInterval(() => {
        if (element.isConnected) return;
        this.log(`observe(${selector}): removed, re-attaching`);
        clearInterval(removalCheck);
        clearTimeout(scanTimer);
        scanTimer = null;
        contentObserver?.disconnect();
        if (onRemove) onRemove();
        setup();
      }, retryInterval);
    };

    setup();
  },

  // --- Badge count ---

  // Position of the selected tab above the chat list (0 = All, 1 = Unread,
  // then Groups, Communities...), or -1 if there are no tabs. Uses the
  // position, not the label, so it works in any language.
  selectedTabIndex: function () {
    const tabs = Array.from(document.querySelectorAll(this.SELECTORS.firstTab));
    return tabs.findIndex((tab) => tab.getAttribute("aria-selected") === "true");
  },

  updateBadgeCount: function () {
    // All and Unread both list every unread chat, so either gives the right
    // count. Other tabs (Groups, Communities) show only some chats, so keep
    // the last count until you're back on one of these two.
    if (this.selectedTabIndex() > 1) return;

    const count = this.getThreads().filter((t) => t.isUnread).length;
    if (count === this.lastBadgeCount) return;
    this.lastBadgeCount = count;
    this.postToNative({ type: "badge", count });
    this.log(`Badge count: ${count}`);
  },

  // --- New message detection ---

  getThreads: function () {
    const S = this.SELECTORS;
    return Array.from(document.querySelectorAll(S.threadLink))
      .map((a, index) => ({
        threadKey: a.getAttribute("href"),
        threadName: a.querySelector(S.threadName)?.textContent,
        snippet: this.getTextWithImageAlts(a.querySelector(S.snippet)),
        isUnread: !!a.querySelector(S.unreadDot),
        isMuted: !!a.querySelector(S.mutedIcon),
        position: index,
      }))
      .filter((t) => Boolean(t.threadKey));
  },

  isOwnMessage: function (snippet) {
    // Facebook sometimes uses non-breaking or narrow spaces (e.g. French
    // "Vous : "), so normalize whitespace before comparing.
    const normalized = snippet.replace(/[\u00a0\u202f]/g, " ");
    return this.IGNORED_SNIPPET_PREFIXES.some((prefix) =>
      normalized.startsWith(prefix),
    );
  },

  // A new message always moves its chat to the top of the list. Chats
  // further down can still change on screen (Facebook rebuilds rows as you
  // scroll, and emoji in a preview load separately), and those changes
  // used to resend old notifications.
  NOTIFY_TOP_POSITIONS: 3,

  // Last notification sent per chat, so the same one is never repeated
  lastNotified: new Map(),

  normalizeSnippet: function (snippet) {
    return (snippet || "").replace(/[\s\ufe0f]/g, "");
  },

  checkForNewMessages: function () {
    // Other tabs (Unread, Groups, ...) show a different list in a different
    // order, which would look like chats moving to the top
    if (this.selectedTabIndex() > 0) return;

    const threads = this.getThreads();

    let firstRun = false;
    if (threads.length > 0 && this.threadSnapshots == null) {
      this.threadSnapshots = new Map();
      firstRun = true;
    }

    const readThreadKeys = [];
    threads.forEach((thread) => {
      const prev = this.threadSnapshots.get(thread.threadKey);
      this.threadSnapshots.set(thread.threadKey, thread);

      if (!thread.isUnread) {
        // Read since the last scan: clear its banner from Notification Center
        // (including chats Goofy notified you about that you read from
        // another tab or device while this list wasn't showing)
        if ((prev && prev.isUnread) || this.lastNotified.has(thread.threadKey)) {
          readThreadKeys.push(thread.threadKey);
        }
        this.lastNotified.delete(thread.threadKey);
        return;
      }
      if (thread.isMuted) return;

      let shouldNotify = false;

      if (prev) {
        if (!prev.isUnread) {
          shouldNotify = true;
        } else if (thread.snippet !== prev.snippet) {
          shouldNotify = true;
        }
      } else {
        if (thread.position === 0 && !firstRun) {
          shouldNotify = true;
        }
      }

      if (shouldNotify) {
        if (thread.position >= this.NOTIFY_TOP_POSITIONS) return;
        if (this.isOwnMessage(thread.snippet)) return;

        const key = this.normalizeSnippet(thread.snippet);
        if (this.lastNotified.get(thread.threadKey) === key) return;
        this.lastNotified.set(thread.threadKey, key);

        this.postToNative({
          type: "notification",
          title: thread.threadName,
          body: thread.snippet,
          threadKey: thread.threadKey,
        });
      }
    });

    if (readThreadKeys.length) {
      this.postToNative({ type: "read", threadKeys: readThreadKeys });
    }
  },

  // --- Actions called from Swift ---

  // Called when the app comes to the foreground: recount unread threads so the
  // badge can't stay stale after messages were read (issue #528).
  refresh: function () {
    if (!this.pageReady && this.isReady()) {
      this.pageReady = true;
      this.postToNative({ type: "ready" });
    }
    this.lastBadgeCount = null;
    this.updateBadgeCount();
  },

  // Called from Swift every few seconds. The call itself keeps WebKit from
  // suspending the page while the window is hidden; re-scanning also
  // recovers notifications and the badge if the observer missed a change.
  keepAlive: function () {
    this.checkForNewMessages();
    this.updateBadgeCount();
  },

  // --- Bold and underline (⌘B / ⌘U) ---
  //
  // Messenger messages are plain text, so real formatting can't be sent.
  // Instead, swap letters for look-alike Unicode characters that survive
  // sending: bold uses the "Mathematical Sans-Serif Bold" letters, and
  // underline adds a combining low line (U+0332) after each character.
  //
  // In most fonts that low line is drawn per letter and looks dashed under
  // normal text, but joins into a solid line under the math letters. So
  // underlined text that isn't bold uses the regular-weight "Mathematical
  // Sans-Serif" letters, which look like ordinary sans-serif text.
  //
  // With text selected, the shortcut converts it (or converts it back).
  // With nothing selected, it turns the style on for what you type next,
  // until you press it again or send the message.

  typingStyles: { bold: false, underline: false },

  UNDERLINE_MARK: "\u0332",

  // First code point of A, a and 0 in each look-alike alphabet
  ALPHABETS: {
    bold: { upper: 0x1d5d4, lower: 0x1d5ee, digit: 0x1d7ec },
    sans: { upper: 0x1d5a0, lower: 0x1d5ba, digit: 0x1d7e2 },
  },

  mapChar: function (ch, alphabet) {
    const c = ch.codePointAt(0);
    const a = this.ALPHABETS[alphabet];
    if (c >= 65 && c <= 90) return String.fromCodePoint(a.upper + c - 65);
    if (c >= 97 && c <= 122) return String.fromCodePoint(a.lower + c - 97);
    if (c >= 48 && c <= 57) return String.fromCodePoint(a.digit + c - 48);
    return ch;
  },

  // Turns any look-alike letter back into the ordinary one
  toPlainChar: function (ch) {
    const c = ch.codePointAt(0);
    for (const a of Object.values(this.ALPHABETS)) {
      if (c >= a.upper && c < a.upper + 26) return String.fromCharCode(65 + c - a.upper);
      if (c >= a.lower && c < a.lower + 26) return String.fromCharCode(97 + c - a.lower);
      if (c >= a.digit && c < a.digit + 10) return String.fromCharCode(48 + c - a.digit);
    }
    return ch;
  },

  isBoldChar: function (ch) {
    const c = ch.codePointAt(0);
    const a = this.ALPHABETS.bold;
    return (
      (c >= a.upper && c < a.lower + 26) || (c >= a.digit && c < a.digit + 10)
    );
  },

  // Styles plain text (no look-alike letters or underline marks)
  applyStyles: function (text, styles) {
    let out = "";
    for (const ch of text) {
      let styled = ch;
      if (styles.bold) styled = this.mapChar(ch, "bold");
      else if (styles.underline) styled = this.mapChar(ch, "sans");
      // Spaces get no mark: under a space it's drawn out of place
      if (styles.underline && !/\s/.test(ch)) styled += this.UNDERLINE_MARK;
      out += styled;
    }
    return out;
  },

  toggleStyleOnText: function (text, style) {
    const mark = this.UNDERLINE_MARK;
    const chars = Array.from(text);
    const current = {
      bold: chars.some((ch) => this.isBoldChar(ch)),
      underline:
        text.includes(mark) &&
        chars.every((ch, i) => ch === mark || /\s/.test(ch) || chars[i + 1] === mark),
    };
    const plain = chars
      .filter((ch) => ch !== mark)
      .map((ch) => this.toPlainChar(ch))
      .join("");
    return this.applyStyles(plain, { ...current, [style]: !current[style] });
  },

  composerFor: function (node) {
    const el = node && (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement);
    return el ? el.closest('[contenteditable="true"]') : null;
  },

  insertText: function (text) {
    // Goes through the editor's normal typing path, so Messenger keeps its
    // own state in sync (undo, draft, send button)
    document.execCommand("insertText", false, text);
  },

  handleFormatShortcut: function (style) {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return false;
    if (!this.composerFor(selection.anchorNode)) return false;

    const selected = selection.toString();
    if (selected) {
      const replacement = this.toggleStyleOnText(selected, style);
      this.insertText(replacement);
      this.reselectBeforeCaret(replacement);
    } else {
      this.typingStyles[style] = !this.typingStyles[style];
    }
    return true;
  },

  // Selects the text just typed before the caret, so the next shortcut can
  // apply another style to it without selecting it again.
  reselectBeforeCaret: function (text) {
    // Count what the caret steps over: an underlined or bold letter is one
    // step even though it's several code units
    const steps =
      typeof Intl !== "undefined" && Intl.Segmenter
        ? Array.from(new Intl.Segmenter().segment(text)).length
        : Array.from(text).filter((ch) => ch !== this.UNDERLINE_MARK).length;

    // Let Messenger's editor finish updating the page first
    setTimeout(() => {
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0) return;
      selection.collapseToEnd();
      for (let i = 0; i < steps; i++) {
        selection.modify("extend", "backward", "character");
      }
    }, 0);
  },

  trackFormatting: function () {
    document.addEventListener(
      "keydown",
      (event) => {
        const inComposer = this.composerFor(event.target);

        if (event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
          const key = event.key.toLowerCase();
          const style = key === "b" ? "bold" : key === "u" ? "underline" : null;
          if (style && inComposer && this.handleFormatShortcut(style)) {
            event.preventDefault();
            event.stopImmediatePropagation();
          }
          return;
        }

        if (!inComposer || event.isComposing) return;
        const styles = this.typingStyles;
        if (!styles.bold && !styles.underline) return;

        // Sending the message ends the styled run
        if (event.key === "Enter" && !event.shiftKey) {
          styles.bold = false;
          styles.underline = false;
          return;
        }

        // Replace each typed character with its styled version
        if (event.key.length === 1 && !event.metaKey && !event.ctrlKey) {
          event.preventDefault();
          event.stopImmediatePropagation();
          this.insertText(this.applyStyles(event.key, styles));
        }
      },
      true,
    );
  },

  // --- Is it safe to reload? ---
  //
  // Reloading throws away an unsent draft and can strand a message that's
  // still sending, so the app asks first.

  RECENT_ACTIVITY_MS: 30 * 1000,
  MAX_SENDING_MS: 2 * 60 * 1000,
  lastComposerActivity: 0,

  trackComposerActivity: function () {
    const note = (event) => {
      const el = event.target instanceof Element ? event.target : null;
      // [role="main"] holds the open chat: message box, send, photo and
      // voice buttons
      if (el?.closest('[role="main"]')) this.lastComposerActivity = Date.now();
    };
    for (const type of ["keydown", "click", "paste", "drop"]) {
      document.addEventListener(type, note, true);
    }
  },

  // Why the page shouldn't be reloaded right now, or null if it's fine
  reloadBlocker: function () {
    const boxes = document.querySelectorAll('[role="textbox"][contenteditable="true"]');
    for (const box of boxes) {
      if (box.textContent.replace(/[\s\u200b\ufeff]/g, "")) return "unsent draft";
    }
    const idle = Date.now() - this.lastComposerActivity;
    if (idle < this.RECENT_ACTIVITY_MS) return "recent activity in the chat";
    // Status text under a message (English only; the check above covers other
    // languages). Stop waiting after a while: a message stuck on "Sending"
    // is better off with a fresh page.
    if (idle < this.MAX_SENDING_MS) {
      const main = document.querySelector('[role="main"]');
      if (main && /(^|\n)Sending(\.{3}|…)?($|\n)/.test(main.innerText)) return "message sending";
    }
    return null;
  },

  // --- Right-click downloads ---
  //
  // WebKit's "Download Image" menu item doesn't say which image was clicked,
  // so remember what was under the pointer when the menu opened.

  lastContextMenu: null,

  trackContextMenu: function () {
    document.addEventListener(
      "contextmenu",
      (event) => {
        // Facebook often lays a transparent layer over photos and videos,
        // so look at everything under the pointer, not just the top element.
        const stack = document.elementsFromPoint(event.clientX, event.clientY);
        const find = (selector) => {
          for (const el of stack) {
            const match = el.closest(selector);
            if (match) return match;
          }
          return null;
        };
        const img = find("img");
        const media = find("video, audio");
        const link = find("a[href]");
        this.lastContextMenu = {
          image: img ? img.currentSrc || img.src : null,
          media: media ? media.currentSrc || media.src : null,
          link: link ? link.href : null,
        };
      },
      true,
    );
  },

  contextMenuURL: function (kind) {
    const target = this.lastContextMenu;
    if (!target) return null;
    return target[kind] || target.image || target.media || target.link || null;
  },

  // Saves a blob: or data: URL that only the page can read.
  saveURL: function (url) {
    const a = document.createElement("a");
    a.href = url;
    a.download = "";
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
  },

  // --- Keep page controls out from under the window buttons ---
  //
  // The red/yellow/green window buttons sit on top of the page's top-left
  // corner. Messenger's normal layout leaves that corner empty, but some
  // screens (such as Marketplace chats) put a back arrow there, where it
  // can't be seen or clicked. Nudge any such control to the right.

  // In window points. Must match GoofyWebView.trafficLightsWidth.
  TRAFFIC_LIGHTS: { width: 80, height: 52 },
  zoom: 1,

  setZoom: function (zoom) {
    this.zoom = zoom > 0 ? zoom : 1;
    this.updateTopLeft();
  },

  updateTopLeft: function () {
    this.avoidTrafficLights();
    this.reportDragAreaControls();
  },

  // The empty space right of the window buttons drags the window. Tell the
  // app where controls sit inside it, so those stay clickable while
  // everything around them drags.

  DRAG_AREA: { width: 250, height: 55 }, // must match GoofyWebView.dragArea
  lastDragAreaControls: "[]",

  reportDragAreaControls: function () {
    const z = this.zoom;
    const found = new Set();
    for (let x = this.TRAFFIC_LIGHTS.width + 2; x < this.DRAG_AREA.width; x += 10) {
      for (let y = 4; y < this.DRAG_AREA.height; y += 10) {
        const control = document
          .elementFromPoint(x / z, y / z)
          ?.closest(
            'a, button, input, [role="button"], [role="link"], [role="tab"], [contenteditable="true"]',
          );
        if (control) found.add(control);
      }
    }
    const rects = Array.from(found, (control) => {
      const r = control.getBoundingClientRect();
      return [r.left * z, r.top * z, r.width * z, r.height * z].map(Math.round);
    });
    const key = JSON.stringify(rects);
    if (key === this.lastDragAreaControls) return;
    this.lastDragAreaControls = key;
    this.postToNative({ type: "dragAreaControls", rects });
  },

  avoidTrafficLights: function () {
    const w = this.TRAFFIC_LIGHTS.width / this.zoom;
    const h = this.TRAFFIC_LIGHTS.height / this.zoom;
    const points = [
      [w * 0.25, h * 0.5],
      [w * 0.5, h * 0.5],
      [w * 0.8, h * 0.5],
      [w * 0.5, h * 0.3],
      [w * 0.5, h * 0.75],
    ];
    for (const [x, y] of points) {
      const target = document
        .elementFromPoint(x, y)
        ?.closest('a, button, [role="button"], [role="link"]');
      if (!target || target.dataset.goofyMoved) continue;
      const rect = target.getBoundingClientRect();
      // Skip large things like whole chat rows; only small controls.
      if (rect.width > w * 2 || rect.height > h * 2) continue;
      if (rect.left >= w) continue;
      const current = parseFloat(getComputedStyle(target).marginLeft) || 0;
      target.style.setProperty(
        "margin-left",
        `${current + Math.ceil(w - rect.left)}px`,
        "important",
      );
      target.dataset.goofyMoved = "1";
      this.log("Moved a control out from under the window buttons");
    }
  },

  // Debug helper: reports how many elements each selector matches. A count of
  // 0 while chats are visible means Facebook changed that class name.
  checkSelectors: function () {
    const S = this.SELECTORS;
    const result = {};
    for (const [name, selector] of Object.entries(S)) {
      const css = name === "screenReaderOnly" ? `.${selector}` : selector;
      result[name] = document.querySelectorAll(css).length;
    }
    console.table(result);
    return result;
  },

  navigateToThread: function (threadKey) {
    // Only ever go to a Messenger chat on this site
    const url = new URL(threadKey, window.location.href);
    if (url.origin !== window.location.origin || !url.pathname.startsWith("/messages/")) {
      return;
    }
    const link = Array.from(document.querySelectorAll("a[href]")).find(
      (a) => a.getAttribute("href") === threadKey,
    );
    if (link) {
      link.click();
    } else {
      window.location.href = threadKey;
    }
  },

  newMessage: function () {
    const link = document.querySelector('a[href="/messages/new/"]');
    if (link) {
      link.click();
    } else {
      window.location.href = "/messages/new/";
    }
  },

  focusSearch: function () {
    const input = document.querySelector(
      '[role="navigation"] input[type="search"]',
    );
    if (input) {
      input.click();
      input.focus();
    }
  },

  // True once Messenger's chat list is on screen; tells the app to hide its
  // loading screen.
  isReady: function () {
    return !!document.querySelector(this.SELECTORS.threadList);
  },

  // --- Init ---

  init: function () {
    this.log("Initializing Goofy");

    this.observe(this.SELECTORS.threadList, () => {
      this.checkForNewMessages();
      this.updateBadgeCount();
    }, {
      onSetup: () => {
        if (!this.pageReady) {
          this.pageReady = true;
          this.postToNative({ type: "ready" });
        }
        // Record the chats as they are now, so the first change is compared
        // against them (no notifications are sent for this first look)
        this.checkForNewMessages();
        this.lastBadgeCount = null;
        this.updateBadgeCount();
      },
      onRemove: () => { this.threadSnapshots = null; },
    });

    this.trackContextMenu();
    this.trackFormatting();
    this.trackComposerActivity();

    // Recount when the window comes back into view, and after the page is
    // restored from the back/forward cache.
    window.addEventListener("focus", () => this.refresh());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") this.refresh();
    });
    window.addEventListener("pageshow", (event) => {
      if (!event.persisted) return;
      this.pageReady = false;
      this.threadSnapshots = null;
      this.refresh();
    });

    // Cheap (a few hit tests), and only while the window is visible.
    setInterval(() => {
      if (document.visibilityState === "visible") this.updateTopLeft();
    }, 1000);
  },
};

window.__GOOFY.init();
