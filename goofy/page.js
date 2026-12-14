// Runs in the page's own JavaScript world at document start, so it can wrap
// browser APIs before Facebook's code uses them. Keep it small: everything
// else lives in content.js, which runs isolated from the page.
//
// Unlike content.js, this runs in every frame: Messenger's hidden helper frame
// loads the same scripts and opens audio of its own.

(function () {
  // --- Don't hold on to the Mac's media keys -------------------------------
  //
  // Messenger plays message sounds through <audio> elements. Once an audio
  // element has played, macOS treats Goofy as the "Now Playing" app, so the
  // play/pause keys and Control Center control Goofy instead of your music.
  //
  // When an audio-only element finishes, unload its source so WebKit drops it
  // from Now Playing. The source is put back just before it plays again, so
  // the next sound (or voice message replay) still works. Paused media is left
  // alone, so a voice message you pause can still be resumed with the keys.

  const RELEASED = "__goofyReleasedSrc";
  const proto = HTMLMediaElement.prototype;
  const originalPlay = proto.play;

  function isAudioOnly(el) {
    return el instanceof HTMLAudioElement || (el.videoWidth === 0 && el.videoHeight === 0);
  }

  function restore(el) {
    const src = el[RELEASED];
    if (src === undefined) return;
    delete el[RELEASED];
    if (!el.getAttribute("src") && !el.querySelector("source")) {
      el.src = src;
    }
  }

  function release(el) {
    try {
      if (!isAudioOnly(el)) return;
      const src = el.currentSrc || el.src;
      if (!src || el.querySelector("source")) return;
      el[RELEASED] = src;
      el.removeAttribute("src");
      el.load();
    } catch (e) {
      // Never break playback because of this.
    }
  }

  const HOOKED = "__goofyEndedHooked";

  proto.play = function () {
    restore(this);
    // Listen on the element itself: Facebook often plays sounds with
    // `new Audio()`, which never joins the page, so a listener on the
    // document wouldn't hear its "ended" event.
    if (!this[HOOKED]) {
      this[HOOKED] = true;
      this.addEventListener("ended", () => release(this));
    }
    return originalPlay.apply(this, arguments);
  };

  // Facebook may also swap in a new source itself; if it does, forget ours.
  const srcDescriptor = Object.getOwnPropertyDescriptor(proto, "src");
  if (srcDescriptor && srcDescriptor.set) {
    Object.defineProperty(proto, "src", {
      configurable: true,
      enumerable: srcDescriptor.enumerable,
      get: srcDescriptor.get,
      set: function (value) {
        delete this[RELEASED];
        srcDescriptor.set.call(this, value);
      },
    });
  }
})();

(function () {
  // --- Let the Mac sleep ---------------------------------------------------
  //
  // A Facebook compatibility script creates an AudioContext at load just to
  // test the browser, and never closes it. A running context keeps the
  // speakers open even in silence, and macOS won't idle-sleep while they are.
  //
  // Suspend any context that has had nothing to play for a few seconds, and
  // resume it when a sound starts. Contexts are left alone during calls.

  const NativeContext = window.AudioContext;
  if (!NativeContext) return;

  const IDLE_CHECK_MS = 3000;
  const contexts = new Map(); // context -> { playing, streams, held, parked }
  const peers = new Set();
  let timer = null;

  const nativeResume = NativeContext.prototype.resume;
  const nativeSuspend = NativeContext.prototype.suspend;

  function inCall() {
    for (const peer of peers) {
      if (peer.connectionState === "closed" || peer.signalingState === "closed") {
        peers.delete(peer);
      }
    }
    return peers.size > 0;
  }

  function isBusy(info) {
    return (
      info.playing.size > 0 ||
      info.held ||
      info.streams.some((stream) => stream.active) ||
      inCall()
    );
  }

  function parkIdle() {
    timer = null;
    let running = false;
    for (const [context, info] of contexts) {
      if (context.state === "closed") {
        contexts.delete(context);
      } else if (context.state === "running") {
        if (isBusy(info)) {
          running = true;
        } else {
          info.parked = true;
          nativeSuspend.call(context).catch(() => {});
        }
      }
    }
    if (running) scheduleCheck();
  }

  function scheduleCheck() {
    if (!timer) timer = setTimeout(parkIdle, IDLE_CHECK_MS);
  }

  function unpark(context, info) {
    if (!info.parked) return; // suspended by the page itself: its call
    info.parked = false;
    nativeResume.call(context).catch(() => {});
  }

  window.AudioContext = new Proxy(NativeContext, {
    construct(target, args, newTarget) {
      const context = Reflect.construct(target, args, newTarget);
      contexts.set(context, { playing: new Set(), streams: [], held: false, parked: false });
      context.addEventListener("statechange", () => {
        if (context.state === "running") scheduleCheck();
      });
      scheduleCheck();
      return context;
    },
  });
  if (window.webkitAudioContext) window.webkitAudioContext = window.AudioContext;

  NativeContext.prototype.resume = function () {
    const info = contexts.get(this);
    if (info) info.parked = false;
    return nativeResume.apply(this, arguments);
  };
  NativeContext.prototype.suspend = function () {
    const info = contexts.get(this);
    if (info) info.parked = false;
    return nativeSuspend.apply(this, arguments);
  };

  const sourceProto = window.AudioScheduledSourceNode?.prototype;
  // AudioBufferSourceNode has its own start(), with an offset and duration
  for (const proto of [sourceProto, window.AudioBufferSourceNode?.prototype]) {
    if (!proto || !Object.prototype.hasOwnProperty.call(proto, "start")) continue;
    const nativeStart = proto.start;
    proto.start = function () {
      const result = nativeStart.apply(this, arguments);
      const info = contexts.get(this.context);
      if (info) {
        info.playing.add(this);
        this.addEventListener("ended", () => {
          info.playing.delete(this);
          scheduleCheck();
        });
        unpark(this.context, info);
        scheduleCheck();
      }
      return result;
    };
  }

  const contextProto = window.BaseAudioContext?.prototype || NativeContext.prototype;
  function onCreate(owner, name, note) {
    const native = owner[name];
    if (!native) return;
    owner[name] = function () {
      const node = native.apply(this, arguments);
      const info = contexts.get(this);
      if (info) {
        note(info, arguments);
        unpark(this, info);
        scheduleCheck();
      }
      return node;
    };
  }
  // Microphone or call audio: busy for as long as the stream is live
  onCreate(NativeContext.prototype, "createMediaStreamSource", (info, args) => {
    info.streams.push(args[0]);
  });
  // Audio routed or generated in ways we can't watch: never suspend these
  const hold = (info) => { info.held = true; };
  onCreate(NativeContext.prototype, "createMediaElementSource", hold);
  onCreate(contextProto, "createScriptProcessor", hold);
  onCreate(NativeContext.prototype, "createMediaStreamDestination", hold);

  if (window.RTCPeerConnection) {
    window.RTCPeerConnection = new Proxy(window.RTCPeerConnection, {
      construct(target, args, newTarget) {
        const peer = Reflect.construct(target, args, newTarget);
        peers.add(peer);
        for (const info of contexts.entries()) unpark(info[0], info[1]);
        return peer;
      },
    });
  }
})();
