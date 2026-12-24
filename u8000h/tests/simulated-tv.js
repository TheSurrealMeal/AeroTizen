// A simulated Samsung TV in its own time, so an evening takes a fraction of a second. It drives the real, packaged helper
// through random evenings: switching on and off, apps, Home, the Source menu, the PS5. The launcher page is only imitated
// here; page-ps5.js runs the real one.
// usage: node u8000h/tests/simulated-tv.js build/u8000h/package/service <first seed> <evenings> --real --no-boot --wakes --new-page
//   --real        the timing of a real U8000H, from its own logs
//   --wakes       the PS5 also wakes the TV
//   --new-page    the page of 3.7.105 or later; leave it out for an older package
//   --no-boot     no power cuts; leave it out to have them
//   --boots --real-boot   many power cuts, after which the TV starts the helper about a minute late, like a U8000H
//   --silent-start        with these two: the TV answers nothing for up to 75 seconds after the helper has started (it
//                 was 28 on a 2025 Frame), and somebody opens the launcher and an app from it meanwhile
//   --ends        the TV ends the launcher page about 40 seconds after a big app has opened, and each helper every ten
//                 minutes without that page, like a real U8000H. It starts a helper again by itself
//   --asked=breaks|fine   breaks: not one that it was asked to start while it was already running
//   --restarts=0.8        with this chance each time
//   --appcontrol=works|never   whether AppControl starts a helper that is not running
//   --page-stays=0.3      with this chance, the TV leaves the launcher page open behind an app, but frozen. Later it ends the
//                 page and every helper at once and starts nothing again, like a real U8000H behind YouTube
//   --one-process         the helpers share one process, so the TV always ends them together
//   --same-start          the TV starts both helpers at the same moment, like a real U8000H after an installation
//   --cold-page   a launcher page that was closed takes seconds until it is on screen, and longer after an hour in an app.
//                 A second launch meanwhile makes it load from the beginning, as in Tizen's web runtime
//   --movies      mostly apps that stay open for up to two hours, and the TV switched off with one on screen
//   --new-start   the page of 3.7.107 or later, which starts a helper another way and waits for the spare one first
//   --no-cec-on   the TV does not switch by itself to a PS5 that comes on while the launcher is on screen
//   --cec=last|always|stay   which input the TV shows when the PS5 wakes it
//   --drops=N     how often the PS5 loses its picture for a moment
//   --trace --hist=12        one evening line by line, with what the helper thought; use a seed from the result
//   --json        numbers only
// The result lists what the launcher covered while it was in use, and for everything that a person does, how often it
// worked, how long it took, and the seeds of the evenings on which it did not.
"use strict";
const vm = require("vm"),
  fs = require("fs"),
  path = require("path"),
  url = require("url"),
  { EventEmitter } = require("events");
const args = process.argv.slice(2),
  flags = args.filter((a) => a.startsWith("--")),
  [dirArg, seedArg, countArg] = args.filter((a) => !a.startsWith("--"));
const STATE = flags.includes("--state");
const DIR = path.resolve(dirArg),
  OLD = flags.includes("--old"),
  TRACE = flags.includes("--trace");
const flag = (n, d) => {
  const f = flags.find((f) => f.startsWith("--" + n + "="));
  return f ? f.split("=")[1] : d;
};
const SELFSAYS = flag("self", "ok"),
  BLIND = flag("inputs", "ok") === "blind",
  SLOW = Number(flag("slow", "0")),
  LOST = Number(flag("lost", "0.1")),
  SWITCH = !flags.includes("--no-switch");
const HIST = Number(flag("hist", "0"));
const REAL = flags.includes("--real"),
  NOBOOT = flags.includes("--no-boot"),
  NORESTART = flags.includes("--no-restart"),
  KEEP = flags.includes("--keepalive"),
  WAKES = flags.includes("--wakes"),
  REQ = flags.includes("--req"),
  REALBOOT = flags.includes("--real-boot"),
  SILENT = flags.includes("--silent-start"),
  BOOTS = flags.includes("--boots");
const VIEWER = Number(flag("viewer", "0.3")),
  STALLS = Number(flag("stalls", "1")),
  LATEPS5 = Number(flag("late-ps5", "0.4")),
  PRESS = Number(flag("press", "0.3")),
  QUIET = flags.includes("--quiet-tv"),
  HANDOVER = !flags.includes("--no-handover");
const CEC = flag("cec", "last"),
  CECON = !flags.includes("--no-cec-on"),
  OLDPAGE = flags.includes("--old-page"),
  PS5WAKES = Number(flag("ps5-wakes", "0.2")),
  FAILS = Number(flag("fails", "0.05"));
const NEWPAGE = flags.includes("--new-page"),
  BLOCK = !flags.includes("--no-block"),
  DROPS = Number(flag("drops", "0.4"));
const ENDS = flags.includes("--ends"),
  ASKED = flag("asked", "breaks"),
  RESTARTS = Number(flag("restarts", "1")),
  APPCONTROL = flag("appcontrol", "works"),
  NEWSTART = flags.includes("--new-start"),
  STAYS = Number(flag("page-stays", "0")),
  ONEPROCESS = flags.includes("--one-process"),
  SAMESTART = flags.includes("--same-start"),
  COLDPAGE = flags.includes("--cold-page"),
  FROZENAFTER = 10000,
  MOVIES = flags.includes("--movies");
const MAIN = "DclHome001.Watcher",
  SPARE = "DclHome001.Spare",
  HELPER_PORT = 47790;
const HOMEAPI = (flags.find((f) => f.startsWith("--home=")) || "").split("=")[1];
const SELF = "DclHome001.Home",
  YT = "111299001912",
  HOMEIDS = ["com.samsung.tv.csfs", "com.samsung.tv.home.mainhub"];
const STORE = ["3201907018807", YT, "3201910019365", "3201901017640", "3201512006963", "3202302030097"];
const TIZENIDS = ["kIciSQlYEM.plex", "OGLLvqej7u.CrunchyrollWebApp", "ab12CD34ef.Crave"];
const OTHERS = Array.from({ length: REAL && !flags.includes("--many") ? 15 : 30 }, (_, i) => String(3202000000001 + i)),
  OTHERIDS = Array.from(
    { length: REAL && !flags.includes("--many") ? 8 : 35 },
    (_, i) => "Pk" + String(i).padStart(8, "0") + ".App",
  );
const scripts = {};
for (const f of fs.readdirSync(DIR))
  scripts[f] = new vm.Script(
    "(function(module,exports,require,Date,setTimeout,clearTimeout,setInterval,clearInterval,tizen,process){" +
      fs.readFileSync(path.join(DIR, f), "utf8") +
      "\n})",
    { filename: f },
  );
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function evening(seed, stats) {
  const r2 = rng(seed ^ 0x5bd1e995),
    r = rng(seed),
    pick = (a) => a[Math.floor(r() * a.length)],
    span = (a, b) => a + r() * (b - a),
    chance = (p) => r() < p;
  // --- clocks: mono drives timers and stops in standby, wall keeps going
  let mono = 1e6,
    skew = 1.79e12,
    serial = 0;
  const wall = () => Math.round(mono + skew);
  const heap = [];
  const push = (e) => {
    let i = heap.push(e) - 1;
    while (i) {
      const p = (i - 1) >> 1;
      if (heap[p].at < e.at || (heap[p].at === e.at && heap[p].n < e.n)) break;
      heap[i] = heap[p];
      i = p;
    }
    heap[i] = e;
  };
  const pop = () => {
    const top = heap[0],
      e = heap.pop();
    if (heap.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= heap.length) break;
        if (
          c + 1 < heap.length &&
          (heap[c + 1].at < heap[c].at || (heap[c + 1].at === heap[c].at && heap[c + 1].n < heap[c].n))
        )
          c++;
        if (e.at < heap[c].at || (e.at === heap[c].at && e.n < heap[c].n)) break;
        heap[i] = heap[c];
        i = c;
      }
      heap[i] = e;
    }
    return top;
  };
  const at = (ms, fn, owner) => {
    const e = { at: mono + Math.max(0, ms), n: ++serial, fn, owner, live: true };
    push(e);
    return e;
  };
  const run = (until) => {
    while (heap.length && heap[0].at <= until) {
      const e = pop();
      if (!e.live || (e.owner && e.owner.dead)) continue;
      if (e.owner && e.owner.block > e.at) {
        e.at = e.owner.block;
        push(e);
        continue;
      }
      mono = Math.max(mono, e.at);
      e.live = false;
      e.fn();
    }
    mono = Math.max(mono, until);
  };
  // --- the TV
  const homeApi = HOMEAPI || (REAL ? "none" : pick(["none", "none", "works", "always", "never"]));
  const tv = {
    power: "on",
    screen: { kind: "home" },
    under: { kind: "home" },
    bootId: seed * 1000,
    bootAt: 0,
    hdmi: {
      1: { name: "PlayStation 5", on: false },
      2: pick([null, null, { name: "Cable box", on: true }, { name: "HDMI2", on: false }]),
    },
    running: new Set(),
    shown: new Map(),
    pageAlive: false,
    pageLoaded: false,
    files: new Map(),
    source: "TV",
    presses: 0,
    owner: null,
    copies: [],
    services: {},
    stall: 0,
    silent: 0,
    groggy: 0,
    requests: 0,
    lastUser: "",
    excuse: 0,
  };
  const log = [];
  const note = (...m) => {
    if (STATE && TRACE && /^(screen|user|PS5)/.test(m[0])) {
      const b = brief();
      if (b)
        m.push(
          "  [" +
            (b.leaving ? "leaving " : "") +
            (b.input ? JSON.stringify(b.input) : "") +
            " " +
            (b.watched || "") +
            (b.seen ? " seen" : "") +
            "] " +
            (b.hist || []).slice(-2).join(" | "),
        );
    }
    if (TRACE) console.log(((wall() - 1.79e12 - 1e6) / 1000).toFixed(1).padStart(9) + "s ", ...m);
    log.push(m.join(" "));
  };
  const scr = () => tv.screen.kind + (tv.screen.id ? ":" + tv.screen.id : "");
  const listing = () =>
    "/inputs?list=" +
    encodeURIComponent(
      JSON.stringify(
        [1, 2]
          .filter((k) => tv.hdmi[k])
          .map((k) => ({ type: "HDMI", number: k, editName: tv.hdmi[k].name, on: tv.hdmi[k].on })),
      ),
    ) +
    (OLDPAGE ? "" : "&main=" + (tv.source === "TV" ? "TV" : "HDMI%3A" + tv.source));
  const show = (screen, why) => {
    if (tv.waking) {
      if (screen.kind === "launcher" && tv.screen.kind !== "launcher") tv.waking.shown = mono;
      if (tv.screen.kind === "launcher" && screen.kind !== "launcher") tv.waking.covers++;
    }
    if (screen.kind === "launcher") tv.touched = false;
    if (tv.screen.kind === "launcher" && screen.kind !== "launcher" && tv.pageAlive && !chance(LOST))
      at(span(2, 60), () => page("/hidden"));
    if (screen.kind === "hdmi") tv.source = screen.id;
    else if (screen.kind === "tv") tv.source = "TV";
    if (tv.screen.kind === "app" && mono - tv.since > 3600000) tv.tired = mono + 60000;
    if (screen.kind === "hdmi" && screen.id === 1 && tv.hdmi[1].on) tv.ps5At = mono;
    tv.screen = screen;
    tv.since = mono;
    note("screen →", scr(), "(" + why + ")");
    if (screen.kind === "home" && !tv.running.has(YT) && chance(0.5))
      at(span(200, 1800), () => {
        if (tv.power === "on") {
          tv.running.add(YT);
          tv.shown.set(YT, Infinity);
          note("Samsung Home preloads YouTube");
        }
      });
    if (ENDS && (screen.kind === "app" || screen.kind === "unknown")) leaveLauncher();
    if (screen.kind === "launcher") {
      if (ENDS && !tv.pageAlive) startPage();
      else if (!tv.pageAlive) {
        tv.pageAlive = true;
        at(span(300, 1500), () => {
          page("/apps?ids=" + [...STORE, ...TIZENIDS, ...OTHERS, ...OTHERIDS].join(","));
          page(tv.screen.kind === "launcher" ? "/shown" : "/hidden");
          page(listing());
        });
      }
      if (NEWPAGE && tv.slept)
        at(span(20, 150), () => {
          if (tv.screen.kind === "launcher") expectConsole(30000);
        });
      tv.slept = false;
      at(span(50, 400), () => {
        if (tv.screen.kind !== "launcher") return;
        const again = !NEWPAGE && heldUp() > 1500 ? span(300, 1500) : 0;
        askLater("/home", (reply) =>
          at(again, () => {
            if (tv.screen.kind !== "launcher" || tv.giving) return;
            page(listing());
            if (HANDOVER && reply && reply.awaitConsoleMs) {
              if (NEWPAGE && reply.consoleDelayMs) return expectAgain(reply.awaitConsoleMs, reply.consoleDelayMs);
              if (!OLDPAGE && reply.consoleOn === "HDMI:1")
                at(span(5, 60), () => {
                  if (tv.screen.kind === "launcher" && !tv.touched) giveConsole("the helper says it is on");
                });
              else expectConsole(reply.awaitConsoleMs);
            }
          }),
        );
      });
    }
  };
  const pageRead = () => (REAL && mono < tv.groggy ? span(200, 1500) : span(50, 400));
  const giveConsole = (why) => {
    if (tv.giving) return;
    tv.giving = true;
    stats.handover = (stats.handover || 0) + 1;
    note("the launcher opens the PS5:", why);
    const go = (n) =>
      viaService(
        "/leave?input=HDMI%3A1" + (NEWPAGE && tv.hdmi[1].on ? "&on=1" : ""),
        () =>
          at(span(200, 1200), () => {
            if (tv.screen.kind !== "launcher" || tv.power !== "on") {
              tv.giving = false;
              return;
            }
            if (chance(FAILS) && n < 3) {
              note("   the TV does not do it");
              page("/home");
              at(2000, () => {
                if (tv.screen.kind === "launcher" && tv.hdmi[1].on) go(n + 1);
                else tv.giving = false;
              });
              return;
            }
            tv.giving = false;
            const c = tv.coveredPs5;
            if (c && mono - c.at < 20000) {
              stats.covers--;
              stats[c.key]--;
              stats.gaveConsole = (stats.gaveConsole || 0) + 1;
              stats.gaveMs = (stats.gaveMs || 0) + mono - c.at;
            }
            tv.coveredPs5 = null;
            show({ kind: "hdmi", id: 1 }, "opened by the launcher");
          }),
        true,
      );
    go(1);
  };
  const expectAgain = (ms, delay) => {
    const until = mono + ms,
      shownAt = tv.since;
    let onSince = 0;
    const gone = () => tv.screen.kind !== "launcher" || tv.since !== shownAt || tv.touched || tv.power !== "on";
    const look = () => {
      if ((mono > until && !onSince) || gone()) return;
      if (!tv.hdmi[1].on) {
        onSince = 0;
        at(1000, look);
        return;
      }
      onSince = onSince || mono;
      if (mono - onSince >= delay) giveConsole("it was only off for a moment");
      else at(500, look);
    };
    at(300, look);
  };
  const oldExpect = (ms) => {
    const until = mono + ms,
      shownAt = tv.since;
    const look = () => {
      if (mono > until || tv.screen.kind !== "launcher" || tv.since !== shownAt || tv.touched) return;
      if (tv.hdmi[1].on) {
        at(2000, () => {
          if (tv.screen.kind !== "launcher" || tv.since !== shownAt || tv.touched || !tv.hdmi[1].on) return;
          giveConsole("it switched the TV on");
        });
        return;
      }
      at(500, look);
    };
    at(300, look);
  };
  const expectConsole = (ms) => {
    if (OLDPAGE) return oldExpect(ms);
    const until = mono + ms,
      shownAt = tv.since;
    const look = () => {
      if (mono > until || tv.screen.kind !== "launcher" || tv.since !== shownAt || tv.touched) return;
      if (tv.hdmi[1].on) return giveConsole("it switched the TV on");
      at(chance(0.5) ? span(100, 600) : NEWPAGE ? 1200 : 5000, look);
    };
    at(pageRead(), look);
  };
  const appVisible = (id) =>
    tv.power === "on" &&
    tv.screen.kind === "app" &&
    tv.screen.id === id &&
    mono >= (tv.shown.get(id) || 0) &&
    !(tv.flicker && mono < tv.flicker);
  const status = (id) => {
    if (id === SELF) {
      if (SELFSAYS === "unknown") return null;
      if (SELFSAYS === "never") return { running: true, visible: false };
      if (SELFSAYS === "always") return { running: true, visible: true };
      return {
        running: tv.pageAlive || !!tv.pageStarts,
        visible: tv.power === "on" && tv.screen.kind === "launcher",
      };
    }
    if (OTHERS.includes(id)) return { running: false, visible: false };
    if (STORE.includes(id)) return { running: tv.running.has(id), visible: appVisible(id) };
    if (HOMEIDS.includes(id)) {
      if (homeApi === "none" || id !== HOMEIDS[0]) return null;
      if (homeApi === "always") return { running: true, visible: true };
      if (homeApi === "never") return { running: true, visible: false };
      return { running: true, visible: tv.power === "on" && tv.screen.kind === "home" };
    }
    return null;
  };
  // --- one service process
  const boot = (id = MAIN, kind = "service") => {
    const p = { dead: false, frozen: false, id, kind };
    const later = (fn, ms, every) => {
      const h = { live: true, ev: null };
      const arm = () => {
        h.ev = at(
          ms || 0,
          () => {
            if (!h.live) return;
            if (every) arm();
            else h.live = false;
            fn();
          },
          p,
        );
      };
      arm();
      return h;
    };
    const clear = (h) => {
      if (h && h.live !== undefined) {
        h.live = false;
        if (h.ev) h.ev.live = false;
      }
    };
    const http = {
      // On a real U8000H, this closes the launcher page and leaves the helpers alone.
      request({ path }, cb) {
        const req = Object.assign(new EventEmitter(), { setTimeout() {}, destroy() {} });
        req.end = () =>
          at(
            span(60, 900),
            () => {
              const shown = tv.pageAlive && tv.screen.kind === "launcher";
              note("launcher page closed by the helper", shown ? "!!!! ON SCREEN" : "", REQ ? path : "");
              stats.closed = (stats.closed || 0) + 1;
              if (shown) stats.closedOnScreen = (stats.closedOnScreen || 0) + 1;
              tv.pageAlive = false;
              tv.pageStarts = null;
              endPageCopies(100);
              if (shown) show(chance(0.5) ? tv.under : { kind: "home" }, "the launcher has been closed");
              cb(Object.assign(new EventEmitter(), { statusCode: 200, resume() {} }));
            },
            p,
          );
        return req;
      },
      get(o, cb) {
        const req = new EventEmitter();
        if (o.port === HELPER_PORT) {
          at(
            1 + r2() * 4,
            () => {
              const to = tv.owner;
              if (!to || to.dead) return req.emit("error", new Error("refused"));
              const res = new EventEmitter();
              const end = (body) => (cb(res), res.emit("data", body), res.emit("end"));
              to.server.handler({ method: "GET", url: o.path, headers: {} }, { writeHead() {}, end });
            },
            p,
          );
          return req;
        }
        let gone = false;
        req.destroy = () => {
          if (REQ && !gone) note("      ✗", o.path.slice(8));
          gone = true;
        };
        tv.requests++;
        if (REQ) note("      →", o.path.slice(8));
        const slow =
          REAL && mono < tv.groggy
            ? span(120, 900)
            : mono < tv.stall
              ? span(500, 2500)
              : SLOW
                ? span(SLOW * 0.7, SLOW * 1.3)
                : REAL
                  ? chance(0.1)
                    ? span(180, 410)
                    : span(10, 55)
                  : span(4, 60);
        const receive = (code, body) => {
          if (gone) return;
          if (REQ) note("      ←", o.path.slice(8));
          const res = Object.assign(new EventEmitter(), { statusCode: code });
          cb(res);
          res.emit("data", JSON.stringify(body));
          res.emit("end");
        };
        // The TV answers what is true then, also when something holds up the helper, which reads the answer later.
        const answer = () => {
          if (gone || mono < tv.silent) return;
          let body,
            code = 200;
          if (o.path === "/api/v2/")
            body = {
              device: {
                FrameTVSupport: "false",
                PowerState: tv.power === "on" ? "on" : "standby",
                modelName: "UN55U8000H",
              },
            };
          else {
            const id = decodeURIComponent(o.path.split("/").pop()),
              s = status(id);
            if (s) body = Object.assign({ id }, s);
            else {
              code = 404;
              body = {};
            }
          }
          at(0, () => receive(code, body), p);
        };
        at(1, () => at(slow, answer), p);
        return req;
      },
      createServer(handler) {
        const server = new EventEmitter();
        server.handler = handler;
        server.listen = () => {
          at(
            1,
            () => {
              if (tv.owner && !tv.owner.dead)
                server.emit("error", Object.assign(new Error("in use"), { code: "EADDRINUSE" }));
              else {
                tv.owner = p;
                p.server = server;
                server.emit("listening");
              }
            },
            p,
          );
        };
        server.close = () => {
          if (tv.owner === p) tv.owner = null;
        };
        return server;
      },
    };
    const enoent = () => Object.assign(new Error("missing"), { code: "ENOENT" });
    const F = tv.files;
    const fds = new Map();
    let fd = 3;
    const vfs = {
      stat(f, cb) {
        cb(enoent());
      },
      statSync(f) {
        if (!F.has(f)) throw enoent();
        return { size: F.get(f).length };
      },
      readFileSync(f) {
        if (f === "/proc/sys/kernel/random/boot_id")
          return "00000000-0000-4000-8000-" + String(tv.bootId).padStart(12, "0") + "\n";
        if (!F.has(f)) throw enoent();
        return F.get(f);
      },
      openSync(f) {
        fds.set(++fd, f);
        return fd;
      },
      writeFileSync(d, v) {
        F.set(typeof d === "number" ? fds.get(d) : d, v);
      },
      fsyncSync() {},
      closeSync(d) {
        fds.delete(d);
      },
      renameSync(a, b) {
        F.set(b, F.get(a));
        F.delete(a);
      },
      unlinkSync(f) {
        if (!F.has(f)) throw enoent();
        F.delete(f);
      },
      writeFile(f, v, o, cb) {
        const d = typeof o === "function" ? o : cb;
        at(
          5 + r2() * (REAL && mono < tv.groggy ? 895 : 115),
          () => {
            F.set(f, v);
            d(null);
          },
          p,
        );
      },
      rename(a, b, cb) {
        at(
          1 + r2() * (REAL && mono < tv.groggy ? 299 : 29),
          () => {
            if (!F.has(a)) return cb(enoent());
            F.set(b, F.get(a));
            F.delete(a);
            cb(null);
          },
          p,
        );
      },
      unlink(f, cb) {
        at(
          2,
          () => {
            F.delete(f);
            cb(null);
          },
          p,
        );
      },
    };
    const DateV = { now: wall };
    let questions = 0;
    const tizen = {
      ApplicationControl: function () {},
      filesystem: {
        resolve(n, ok) {
          questions += 1;
          // A helper that the TV runs by itself asks three times as it starts. On a real U8000H, the second question leads
          // to nothing and the third one is answered. The first one may lead to nothing too.
          if (ENDS && kind === "service" && questions <= 2) return;
          at(span(5, 200), () => ok({ toURI: () => "file:///private" }), p);
        },
      },
      application: {
        getCurrentApplication: () => ({ exit: () => endsItself(p) }),
        launchAppControl(control, id, ok) {
          at(span(20, 100), () => ok(), p);
          if (APPCONTROL === "works") tvStarts(id);
        },
        launch(id, ok) {
          if (id !== SELF) {
            const store = {
              "org.tizen.netflix-app": STORE[0],
              "9Ur5IzDKqV.TizenYouTube": YT,
              "org.tizen.primevideo": STORE[2],
              "MCmYXNxgcu.DisneyPlus": STORE[3],
            }[id];
            at(
              span(300, 900),
              () => {
                ok && ok();
                if (tv.power !== "on") return;
                const c = tv.covered;
                if (c && c.id === store && mono - c.at < 8000) {
                  stats.covers--;
                  stats[c.key]--;
                  stats.flash = (stats.flash || 0) + 1;
                  stats.flashMs = (stats.flashMs || 0) + mono - c.at;
                } else if (tv.screen.kind !== "app") {
                  stats.wrongApp = (stats.wrongApp || 0) + 1;
                  note("!! opened an app nobody asked for", store);
                }
                tv.covered = null;
                tv.running.add(store);
                tv.shown.set(store, mono);
                show({ kind: "app", id: store }, "given back");
              },
              p,
            );
            return;
          }
          at(
            REAL ? (mono < tv.groggy ? span(700, 2300) : span(300, 900)) : span(80, 700),
            () => {
              const wait = onLaunch() || 0;
              if (wait) at(wait, () => ok && ok(), p);
              else ok && ok();
            },
            p,
          );
        },
      },
      systeminfo: {
        getCapability: (k) => (k === "http://tizen.org/feature/platform.version" ? "10.0" : ""),
        getPropertyValue(n, ok, no) {
          if (REQ) note("      inputs?");
          let after = REAL ? span(300, 500) : span(3, 60);
          if (REAL && mono < tv.groggy - 7000) {
            if (chance(0.3)) {
              mono += span(1800, 2500);
              after = 1;
            } else after = span(500, 2200);
          }
          at(
            after,
            () => {
              if (BLIND || chance(0.01)) return no();
              const c = [],
                d = [];
              for (const k of [1, 2]) {
                const x = tv.hdmi[k];
                if (x) (x.on ? c : d).push({ type: "HDMI", number: k, editName: x.name });
              }
              ok({ connected: c, disconnected: d });
            },
            p,
          );
        },
      },
    };
    const cache = {};
    const req = (name) => {
      if (name === "http") return http;
      if (name === "url") return url;
      if (name === "fs") return vfs;
      if (name === "os") return { uptime: () => (wall() - tv.bootAt) / 1000 };
      if (name === "./diagnostics-store")
        return (t, ready) => (ENDS ? t.filesystem.resolve("wgt-private", () => ready(null)) : ready(null));
      if (name === "./ip-control")
        return (t) => {
          if (ENDS) t.filesystem.resolve("wgt-private", () => {});
          return () => {};
        };
      const f = name.replace("./", "") + ".js";
      if (!scripts[f]) throw new Error("no module " + name);
      if (cache[f]) return cache[f].exports;
      const m = (cache[f] = { exports: {} });
      scripts[f].runInThisContext()(
        m,
        m.exports,
        req,
        DateV,
        (fn, ms) => later(fn, ms),
        clear,
        (fn, ms) => later(fn, ms, true),
        clear,
        tizen,
        { hrtime: () => [Math.floor(mono / 1000), 0], arch: "arm", exit: () => endsItself(p) },
      );
      return m.exports;
    };
    p.api = req(id === SPARE ? "./spare" : "./index");
    p.api.onStart();
    tv.copies.push(p);
    note(
      "service copy started",
      tv.copies.length,
      id === SPARE ? "(spare)" : "",
      kind === "page" ? "(by the page)" : "",
    );
    return p;
  };
  const kill = (p, why) => {
    if (p.dead) return;
    p.dead = true;
    if (tv.owner === p) tv.owner = null;
    tv.copies = tv.copies.filter((x) => x !== p);
    note("service copy killed", why || "");
  };
  // --- how a real U8000H treats the page and the helpers (--ends)
  const service = (id) => (tv.services[id] = tv.services[id] || { p: null, starting: false, asked: false });
  const tvStarts = (id, ms = span(1200, 3500)) => {
    const s = service(id);
    if (s.p && !s.p.dead) {
      s.asked = true;
      if (s.p.api.onRequest) s.p.api.onRequest();
      return;
    }
    if (s.starting) return;
    s.starting = true;
    at(ms, () => {
      s.starting = false;
      if (tv.power === "off") return;
      s.asked = false;
      s.p = boot(id);
      tvLooks(s, s.p);
    });
  };
  const startsAgain = (id) => {
    if ((ASKED === "breaks" && service(id).asked) || !chance(RESTARTS)) {
      stats.notRestarted = (stats.notRestarted || 0) + 1;
      note("   and it does not start it again");
    } else tvStarts(id, span(800, 2500));
  };
  const endsItself = (p) => {
    if (p.dead) return;
    kill(p, "by itself");
    stats.left = (stats.left || 0) + 1;
    startsAgain(p.id);
  };
  const tvLooks = (s, p) =>
    at(600000, () => {
      if (p.dead) return;
      if (tv.pageAlive) return tvLooks(s, p);
      if (chance(0.5)) p.api.onExit();
      for (const c of ONEPROCESS ? tv.copies.filter((x) => x.kind !== "page") : [p]) {
        kill(c, "by the TV after ten minutes without the launcher page");
        stats.ended = (stats.ended || 0) + 1;
        startsAgain(c.id);
      }
      if (!tv.copies.some((x) => x.kind !== "page")) stats.nobody = (stats.nobody || 0) + 1;
    });
  // `wrt:service` starts one copy that goes away with the launcher, and has the TV start one that stays.
  const pageStarts = (id) => {
    at(span(3500, 4500), () => tv.pageAlive && boot(id, "page"));
    at(span(4800, 5800), () => tvStarts(id, 0));
  };
  const endPageCopies = (ms) => {
    for (const c of tv.copies.filter((x) => x.kind === "page"))
      at(span(0, ms), () => kill(c, "by the TV, as the launcher goes to the background"));
  };
  const endTogether = (since) =>
    at(span(10, 40) * 60000, () => {
      if (!tv.pageAlive || tv.since !== since) return;
      tv.pageAlive = false;
      note("the TV ends the launcher page and every helper at once");
      stats.together = (stats.together || 0) + 1;
      for (const c of [...tv.copies]) kill(c, "together with the page");
    });
  const leaveLauncher = () => {
    endPageCopies(500);
    const since = mono;
    at(span(20, 90) * 1000, () => {
      if (!tv.pageAlive || tv.since !== since) return;
      if (!chance(STAYS ? 1 - STAYS : 0.7)) {
        if (STAYS) endTogether(since);
        return;
      }
      tv.pageAlive = false;
      note("launcher page closed by the TV");
      endPageCopies(100);
    });
  };
  const helperReady = () => {
    tv.answered = true;
    page("/apps?ids=" + [...STORE, ...TIZENIDS, ...OTHERS, ...OTHERIDS].join(","));
    page(tv.screen.kind === "launcher" ? "/shown" : "/hidden");
    page(listing());
    if (tv.screen.kind === "launcher") page("/home");
  };
  const needHelper = (life = tv.life) => {
    if (tv.asking === life || !tv.pageAlive) return;
    tv.asking = life;
    const t0 = mono;
    let asked = 0,
      other = false;
    const look = () => {
      if (!tv.pageAlive || tv.life !== life) return;
      if (tv.owner && !tv.owner.dead) {
        tv.asking = 0;
        return helperReady();
      }
      if (!asked && mono - t0 >= (NEWSTART && tv.answered ? 2000 : 0)) {
        asked = mono;
        stats.starts = (stats.starts || 0) + 1;
        if (!NEWSTART) pageStarts(MAIN);
        else if (APPCONTROL === "works") tvStarts(MAIN);
      } else if (asked && NEWSTART && !other && mono - asked >= 7000) {
        other = true;
        pageStarts(MAIN);
      }
      if (mono - t0 < 30000) at(200, look);
      else tv.asking = 0;
    };
    look();
  };
  const isFrozen = () => tv.screen.kind !== "launcher" && mono - tv.since > FROZENAFTER;
  const startPage = () => {
    const life = (tv.life = (tv.life || 0) + 1);
    tv.pageAlive = true;
    tv.answered = false;
    const alive = () => tv.pageAlive && tv.life === life && !(STAYS && isFrozen());
    const check = () => alive() && (tv.owner && !tv.owner.dead ? null : needHelper(life));
    at(span(1200, 1800), () => alive() && (tv.owner && !tv.owner.dead ? helperReady() : needHelper(life)));
    // Its IP control asks for a helper a few times, also when the launcher has gone to the background by then.
    for (let i = 1; i <= 4; i++) at(1800 + i * 4000, check);
    const keep = () => {
      if (!tv.pageAlive || tv.life !== life) return;
      if (alive() && tv.screen.kind !== "launcher") {
        check();
        page("/");
      }
      at(30000, keep);
    };
    at(30000, keep);
  };
  const bootByPage = () => {
    if (ENDS) return;
    boot();
    at(400, () => {
      page("/apps?ids=" + [...STORE, ...TIZENIDS, ...OTHERS, ...OTHERIDS].join(","));
      page(tv.screen.kind === "launcher" ? "/shown" : "/hidden");
      page(listing());
      if (tv.screen.kind === "launcher") page("/home");
    });
  };
  const ask = (pathq, done) => {
    const o = tv.owner;
    if (!o || o.dead) {
      done && done(null);
      return;
    }
    let body = null;
    o.server.handler(
      { method: "GET", url: pathq, headers: {} },
      {
        writeHead() {},
        end(v) {
          body = v;
        },
      },
    );
    done && done(body && JSON.parse(body));
  };
  const heldUp = () => {
    const o = tv.owner;
    return o && !o.dead && o.block > mono ? o.block - mono : 0;
  };
  const askLater = (q, done) => {
    const w = heldUp();
    if (w) at(w + 1, () => askLater(q, done));
    else ask(q, done);
  };
  const page = (q) => {
    if (tv.pageAlive && tv.power === "on")
      ask(q, (reply) => {
        if (!ENDS || !NEWSTART || !reply || reply.spare !== "failed" || tv.askedSpare === tv.life) return;
        tv.askedSpare = tv.life;
        pageStarts(SPARE);
      });
  };
  const viaService = (q, go, auto) => {
    const t0 = mono;
    let sent = false,
      told = false;
    const once = () => {
      if (!sent) {
        sent = true;
        go();
      }
    };
    const poll = () => {
      if (told || (tv.screen.kind !== "launcher" && !OLD)) return;
      if (tv.owner && !tv.owner.dead) {
        told = true;
        askLater(q, () => at(span(10, 120), once));
      } else if (mono - t0 < 30000) {
        if (ENDS) needHelper();
        at(200, poll);
      }
    };
    if (ENDS && chance(0.5)) endPageCopies(200);
    poll();
    if (!OLD) at(auto && NEWPAGE ? 400 : 4000, once);
  };
  // --- what a relaunch means for the person watching
  // Measured on a real U8000H: the TV needs 1 to 2 seconds until the page runs its first script, and 9 after three hours
  // in an app. The page then loads for 1 to 2 seconds. Until the first script, a second launch gets no answer.
  const startAnew = () => {
    const tired = mono < (tv.tired || 0),
      groggy = REAL && mono < tv.groggy;
    if (tired) return span(3000, 8000);
    return groggy ? span(1000, 2500) : span(600, 1300);
  };
  const onLaunch = () => {
    stats.launches++;
    if (BLOCK && REAL && mono < tv.groggy) {
      const ms = span(1500, 3000);
      note("   (the helper answers nobody for " + (ms / 1000).toFixed(1) + "s)");
      for (const c of tv.copies) c.block = Math.max(c.block || 0, mono + ms);
    }
    if (tv.power !== "on") {
      stats.standby = (stats.standby || 0) + 1;
      note("!! launch in standby");
      return;
    }
    if (!COLDPAGE || tv.pageAlive || tv.screen.kind === "launcher") return appear();
    const again = tv.pageStarts;
    if (again) {
      note("   a second launch, so the page loads from the beginning");
      stats.reloads = (stats.reloads || 0) + 1;
    }
    const start = (tv.pageStarts = { ready: again ? Math.max(again.ready, mono) : mono + startAnew() });
    at(start.ready - mono + span(1300, 2200), () => {
      if (tv.pageStarts !== start) return;
      tv.pageStarts = null;
      if (tv.power === "on") appear();
    });
    return again && start.ready - mono;
  };
  const appear = () => {
    const s = tv.screen,
      k = s.kind;
    const inUse = k === "app" || k === "unknown" || k === "tv" || (k === "hdmi" && tv.hdmi[s.id] && tv.hdmi[s.id].on);
    if (inUse && !tv.expected) {
      const kind = k === "hdmi" ? "hdmi" + s.id : k;
      const key = "cover:" + kind + " (" + tv.lastUser + ")";
      stats[key] = (stats[key] || 0) + 1;
      stats.covers++;
      (stats.seeds[key] = stats.seeds[key] || []).push(seed);
      if (k === "app") tv.covered = { id: s.id, key, at: mono };
      if (k === "hdmi" && s.id === 1) tv.coveredPs5 = { key, at: mono };
      note("!!!! COVERED", scr(), "after", tv.lastUser, "service:", JSON.stringify(brief()));
    } else if (k === "launcher") stats.redundant = (stats.redundant || 0) + 1;
    if (TRACE && HIST) note("   hist", JSON.stringify(brief()));
    if (k === "launcher") return;
    tv.under = s;
    show({ kind: "launcher" }, "watcher");
  };
  const brief = () => {
    let b;
    ask("/", (v) => (b = v));
    return (
      b && {
        watched: b.watched,
        seen: b.seen,
        leaving: b.leaving,
        input: b.input,
        last: b.last,
        hist: (b.guard.history || [])
          .slice(-(HIST || 6))
          .map((h) => ((h.at - 1.79e12 - 1e6) / 1000).toFixed(1) + " " + h.kind + ":" + h.detail),
      }
    );
  };
  // --- waits in simulated time
  const wait = (ms) => run(mono + ms);
  const awaitLauncher = (ms, key) => {
    const t0 = mono;
    let up = 0;
    while (tv.screen.kind !== "launcher" && up < ms) {
      run(mono + 50);
      if (ENDS || (tv.owner && !tv.owner.dead)) up += 50;
    }
    const ok = tv.screen.kind === "launcher";
    const s = (stats.returns[key] = stats.returns[key] || { n: 0, ok: 0, sum: 0, max: 0, late: [] });
    s.n++;
    if (ok) {
      s.ok++;
      s.sum += mono - t0;
      s.max = Math.max(s.max, mono - t0);
    } else {
      s.late.push(seed);
      note("!! never returned:", key, JSON.stringify(brief()));
    }
    if (!ok) {
      wait(500);
      show({ kind: "launcher" }, "user opens AeroTizen from Samsung Home");
      wait(span(800, 3000));
    }
    return ok;
  };
  // --- the TV restarting services behind the scenes
  const churn = () => {
    at(span(60, 900) * 1000, () => {
      if (tv.power === "on" && tv.screen.kind !== "launcher" && tv.copies.length) {
        for (const c of [...tv.copies]) if (chance(0.8)) kill(c, "by the TV");
        if (NORESTART) {
          if (KEEP)
            at(span(30000, 75000), () => {
              if (tv.power === "on" && tv.pageAlive && !tv.copies.length) bootByPage();
            });
          return churn();
        }
        at(span(500, 20000), () => {
          if (tv.power !== "off") {
            boot();
            if (chance(0.5)) at(span(10, 3000), () => boot());
          }
        });
        if (chance(0.4)) {
          tv.pageAlive = false;
          note("launcher page closed by the TV");
        }
      }
      churn();
    });
  };
  const press = (why) => {
    tv.touched = true;
    tv.presses++;
    tv.lastUser = why;
    note("user:", why);
  };
  // --- what people do
  const openApp = (id, how) => {
    press(how + " " + (STORE.includes(id) ? id : "unknown app"));
    const start = () => {
      if (chance(0.3)) tv.stall = mono + span(500, 5000);
      const warm = tv.running.has(id);
      tv.running.add(id);
      const splash = span(200, 900);
      tv.shown.set(id, mono + splash + (warm ? span(0, 300) : span(0, 3500)));
      at(splash, () => {
        show(STORE.includes(id) ? { kind: "app", id } : { kind: "unknown", id }, "opens");
        if (chance(0.3)) {
          const f = mono + span(1500, 5000);
          at(f - mono, () => {
            tv.flicker = mono + span(200, 1200);
          });
        }
      });
    };
    if (how === "tile") {
      const wanted = id === STORE[4] ? TIZENIDS[0] : id === STORE[5] ? TIZENIDS[1] : id;
      viaService("/watch?id=" + wanted, start);
    } else start();
    wait(span(4500, 6000));
  };
  const ps5 = (on) => {
    tv.hdmi[1].on = on;
    note("PS5", on ? "on" : "off");
    if (!on && tv.power === "on" && tv.source === 1 && CEC !== "stay") {
      tv.source = "TV";
      tv.ps5Off = mono;
      if (tv.screen.kind === "hdmi" && tv.screen.id === 1)
        at(span(100, 800), () => {
          if (tv.screen.kind === "hdmi" && tv.screen.id === 1 && !tv.hdmi[1].on)
            show({ kind: "home" }, "antenna input, the PS5 is off");
        });
    }
    if (tv.screen.kind === "launcher") {
      const since = tv.since;
      at(span(50, 5000), () => {
        if (tv.screen.kind !== "launcher") return;
        page(listing());
        if (!on || OLDPAGE || tv.since !== since) return;
        const n = tv.presses;
        at(3000, () => {
          if (tv.screen.kind === "launcher" && tv.since === since && tv.presses === n && tv.hdmi[1].on)
            giveConsole("it came on");
        });
      });
    }
  };
  const session = () => {
    const roll = r();
    if (roll < 0.34) {
      const id = pick([...STORE, TIZENIDS[2]]);
      openApp(id, "tile");
      stay();
      if (SWITCH && tv.screen.kind === "app" && chance(0.4)) {
        const next = pick(STORE.slice(0, 4).filter((x) => x !== id));
        openApp(next, "other app's button in " + (id === YT ? "YouTube" : "an app") + ":");
        if (tv.screen.kind !== "app") return settle();
        stay();
        return home("Home in an app opened from another app");
      }
      return home(STORE.includes(id) ? "Home in an app" : "Home in an app the TV cannot identify");
    }
    if (roll < 0.46) {
      const id = pick(STORE.slice(0, 5));
      openApp(id, "remote button");
      if (tv.screen.kind !== "app") return settle();
      stay();
      return home("Home in an app opened with the remote");
    }
    if (roll < 0.66) {
      press("PS5 tile");
      let shown = false;
      viaService(OLD ? "/leave" : "/leave?input=HDMI%3A1" + (NEWPAGE && tv.hdmi[1].on ? "&on=1" : ""), () =>
        at(span(200, 1200), () => {
          shown = true;
          show({ kind: "hdmi", id: 1 }, "tile");
        }),
      );
      while (!shown) wait(100);
      if (!tv.hdmi[1].on) {
        const t = span(1000, 20000);
        at(t, () => ps5(true));
        wait(t + span(500, 3000));
      }
      stay();
      return leavePs5();
    }
    if (roll < 0.82) {
      if (tv.hdmi[1].on) {
        let n = 0;
        tv.expected = true;
        do {
          press("Source menu to the PS5");
          show({ kind: "hdmi", id: 1 }, "Source menu");
          wait(span(3000, 6000));
          n++;
        } while (tv.screen.kind === "launcher" && n < 4);
        tv.expected = false;
        const k = "Source menu to a PS5 that is already on, tries needed",
          s = (stats.returns[k] = stats.returns[k] || { n: 0, ok: 0, sum: 0, max: 0, late: [] });
        s.n++;
        if (tv.screen.kind === "hdmi") {
          s.ok++;
          s.sum += n * 1000;
          s.max = Math.max(s.max, n * 1000);
        } else s.late.push(seed);
        if (tv.screen.kind === "launcher") return;
      } else {
        press("PS button");
        wait(span(500, 3000));
        const b0 = mono;
        ps5(true);
        if (CECON) {
          wait(span(300, 12000));
          if (tv.screen.kind !== "hdmi") show({ kind: "hdmi", id: 1 }, "CEC");
        } else {
          const k = "PS button on the launcher, on a TV that does not switch by itself",
            q = (stats.returns[k] = stats.returns[k] || { n: 0, ok: 0, sum: 0, max: 0, late: [] });
          q.n++;
          while (tv.screen.kind !== "hdmi" && mono - b0 < 20000) wait(100);
          if (tv.screen.kind === "hdmi") {
            q.ok++;
            q.sum += mono - b0;
            q.max = Math.max(q.max, mono - b0);
          } else {
            q.late.push(seed);
            ps5(false);
            return;
          }
        }
      }
      stay();
      return leavePs5();
    }
    if (roll < 0.88) {
      press("Home while on the launcher");
      show({ kind: "home" }, "Home");
      awaitLauncher(tv.hdmi[1].on ? 12000 : 20000, "Home while on the launcher" + (tv.hdmi[1].on ? ", PS5 on" : ""));
      wait(span(800, 5000));
      return;
    }
    if (roll < 0.93) {
      press("Live TV tile");
      let shown = false;
      viaService(OLD ? "/leave" : "/leave?input=TV", () =>
        at(span(200, 1200), () => {
          shown = true;
          show({ kind: "tv" }, "tile");
        }),
      );
      while (!shown) wait(100);
      stay();
      return home("Home in Live TV");
    }
    press("idle");
    wait(span(5, 600) * 1000);
  };
  const movie = () => {
    openApp(pick(STORE.slice(0, 4)), "tile");
    wait(span(5, 110) * 60000);
    if (chance(0.3)) return realStandby();
    home("Home after a movie");
  };
  const settle = () => {
    if (tv.screen.kind !== "launcher") {
      press("Home");
      show({ kind: "home" }, "Home");
      awaitLauncher(20000, "after a problem");
    }
  };
  const drop = () => {
    if (!(tv.screen.kind === "hdmi" && tv.screen.id === 1 && tv.hdmi[1].on)) return;
    const ms = chance(0.9) ? span(300, 3000) : span(3000, 7000);
    tv.hdmi[1].on = false;
    note("the PS5 drops its signal for", (ms / 1000).toFixed(1) + "s");
    stats.drops = (stats.drops || 0) + 1;
    const before = stats.launches;
    at(ms, () => {
      tv.hdmi[1].on = true;
      if (stats.launches !== before) stats.dropCovers = (stats.dropCovers || 0) + 1;
      if (tv.screen.kind === "launcher" && !OLDPAGE)
        at(span(50, 5000) + 3000, () => {
          if (tv.screen.kind === "launcher") giveConsole("it is back");
        });
    });
  };
  const stay = () => {
    if (chance(DROPS) && tv.screen.kind === "hdmi" && tv.screen.id === 1) at(span(2000, 20000), drop);
    const long = chance(0.25);
    wait((long ? span(600, 5400) : span(2, 240)) * 1000);
    // someone covered by the launcher goes back once
    if (tv.screen.kind === "launcher") note("(covered while in use)");
  };
  const home = (key) => {
    if (tv.screen.kind === "launcher") {
      wait(1000);
      return;
    }
    press("Home");
    show({ kind: "home" }, "Home");
    if (chance(0.3)) tv.stall = mono + span(500, 3000);
    awaitLauncher(20000, key);
    wait(span(1, 20) * 1000);
  };
  const leavePs5 = () => {
    if (tv.screen.kind !== "hdmi") {
      wait(1000);
      return;
    }
    if (REAL && chance(0.4)) {
      note("(the TV is switched off in the middle of a game)");
      return realStandby();
    }
    const q = r();
    if (q < 0.4) {
      press("PS5 switched off");
      ps5(false);
      awaitLauncher(
        tv.hdmi[2] && tv.hdmi[2].on ? 1 : 30000,
        tv.hdmi[2] && tv.hdmi[2].on ? "PS5 switched off while a cable box is on (not expected)" : "PS5 switched off",
      );
      wait(span(1, 20) * 1000);
      return;
    }
    if (q < 0.7) {
      home(
        "Home on the PS5, TV " +
          {
            works: "reports Samsung Home",
            none: "does not report Samsung Home",
            always: "does not report Samsung Home",
            never: "does not report Samsung Home",
          }[homeApi],
      );
      if (chance(0.5)) {
        ps5(false);
        wait(span(1, 60) * 1000);
      }
      return;
    }
    if (q < 0.85) {
      openApp(pick(STORE.slice(0, 4)), "remote button");
      wait(span(60, 900) * 1000);
      if (chance(0.6)) ps5(false);
      wait(span(20, 900) * 1000);
      if (tv.screen.kind === "app") home("Home in an app opened with the remote from the PS5");
      return;
    }
    if (chance(0.5) && tv.hdmi[2] && tv.hdmi[2].on) {
      press("Source menu to the cable box");
      show({ kind: "hdmi", id: 2 }, "Source menu");
      wait(span(60, 900) * 1000);
      if (chance(0.6)) ps5(false);
      wait(span(60, 900) * 1000);
      if (tv.screen.kind === "hdmi") home("Home on a cable box picked in the Source menu (not expected)");
      return;
    }
    home(
      "Home on the PS5, TV " +
        {
          works: "reports Samsung Home",
          none: "does not report Samsung Home",
          always: "does not report Samsung Home",
          never: "does not report Samsung Home",
        }[homeApi],
    );
  };
  const realStandby = () => {
    press("TV off");
    tv.power = "standby";
    note("TV off");
    wait(span(3, 25) * 1000);
    const short = chance(0.35);
    if (short) {
      note("(a short standby, nothing is suspended)");
      at(span(0, 2000), () => {
        tv.hdmi[1].on = false;
      });
      wait(span(15, 100) * 1000);
    }
    const night = short ? 0 : span(60, 36000) * 1000;
    tv.slept = night > 0;
    tv.hdmi[1].on = false;
    skew += night;
    const killAll = NORESTART || ENDS ? false : chance(0.1);
    if (killAll) {
      for (const c of [...tv.copies]) kill(c, "in standby");
      tv.pageAlive = chance(0.5);
    }
    tv.groggy = mono + span(11000, 15000);
    const t0 = mono;
    tv.wokeAt = mono;
    const lag = span(0, 900);
    at(lag, () => {
      tv.power = "on";
    });
    if (killAll) at(span(1000, 8000), () => boot());
    const stall = (from, ms) =>
      at(from, () => {
        note("   (the TV stalls for " + (ms / 1000).toFixed(1) + "s)");
        for (const c of tv.copies) c.block = Math.max(c.block || 0, mono + ms);
      });
    for (let i = 0, n = Math.round(STALLS * pick(QUIET ? [0, 0, 0, 1] : [0, 1, 2, 2])); i < n; i++)
      stall(span(1500, 9000), span(1500, 3500));
    if (chance(0.6)) {
      const id = pick([STORE[0], YT, STORE[2]]);
      at(span(500, 6000), () => {
        if (!tv.running.has(id) && tv.power === "on") {
          tv.running.add(id);
          tv.shown.set(id, Infinity);
          note("   the TV starts", id, "in the background");
        }
      });
    }
    tv.coveredPs5 = null;
    tv.giving = false;
    if (CEC !== "always" && tv.source !== "TV")
      show({ kind: "hdmi", id: tv.source }, "the TV comes back on this input");
    else show({ kind: "home" }, "antenna input");
    const how = PS5WAKES ? (chance(PS5WAKES) ? 0.9 : 0.1) : r();
    const late = chance(VIEWER) ? span(1500, 5000) : 0;
    if (how < 0.5) {
      press("power button");
      note("TV on");
      tv.waking = { t0, shown: 0, covers: 0 };
      if (late)
        at(late, () => {
          if (tv.screen.kind === "launcher") show({ kind: "home" }, "the TV's own screen comes up late");
        });
      const early = chance(PRESS);
      const k = killAll ? "power button, helper restarted by the TV" : "power button";
      if (early) {
        const id = pick([STORE[0], STORE[2], STORE[3], YT]);
        wait(span(3000, 14000));
        press("app button right after switching on");
        const pressedAt = mono,
          upAtPress = tv.screen.kind === "launcher";
        const warm = tv.running.has(id);
        tv.running.add(id);
        const splash = span(300, 1200);
        tv.shown.set(id, mono + splash + (warm ? span(0, 300) : span(300, 2200)));
        at(splash, () => show({ kind: "app", id }, "app button"));
        wait(25000);
        const kk = "app button right after switching on: the app stays",
          q = (stats.returns[kk] = stats.returns[kk] || { n: 0, ok: 0, sum: 0, max: 0, late: [] });
        q.n++;
        (q.all = q.all || []).push([
          Math.round(pressedAt - t0),
          upAtPress ? 1 : 0,
          tv.screen.kind === "app" ? 1 : 0,
          seed,
        ]);
        if (tv.screen.kind === "app") q.ok++;
        else q.late.push(seed);
        tv.waking = null;
        if (tv.screen.kind === "app") home("Home in an app opened with its button right after switching on");
        else if (tv.screen.kind !== "launcher") awaitLauncher(20000, "after a problem");
        return;
      }
      awaitLauncher(40000, k);
      wait(span(12, 60) * 1000);
      const w = tv.waking;
      tv.waking = null;
      if (tv.screen.kind !== "launcher") {
        awaitLauncher(20000, "power button, settled");
        return;
      }
      if (w && !killAll) {
        const q = (stats.returns["launcher up for good after the power button"] = stats.returns[
          "launcher up for good after the power button"
        ] || { n: 0, ok: 0, sum: 0, max: 0, late: [], all: [] });
        q.n++;
        q.ok++;
        q.sum += w.shown - t0;
        q.max = Math.max(q.max, w.shown - t0);
        q.all.push(Math.round(w.shown - t0));
        stats.flicker = (stats.flicker || 0) + (w.covers ? 1 : 0);
      }
      return;
    }
    if (how < 0.8) {
      const id = pick([STORE[0], STORE[2], STORE[3], YT]);
      press("app button wakes the TV");
      const warm = tv.running.has(id);
      at(span(200, 2600), () => {
        tv.running.add(id);
        const splash = span(200, 900);
        tv.shown.set(id, mono + splash + (warm ? span(0, 300) : span(500, 3500)));
        at(splash, () => show({ kind: "app", id }, "app button"));
      });
      wait(30000);
      const k = "app button wakes the TV and the app stays" + (warm ? " (app was in memory)" : " (cold)");
      const q = (stats.returns[k] = stats.returns[k] || { n: 0, ok: 0, sum: 0, max: 0, late: [] });
      q.n++;
      if (tv.screen.kind === "app") q.ok++;
      else q.late.push(seed);
      if (tv.screen.kind === "app") home("Home in an app opened with its button from standby");
      return;
    }
    press("PS5 wakes the TV");
    const signal = chance(LATEPS5) ? span(500, 7000) : 0;
    if (signal) at(signal, () => ps5(true));
    else tv.hdmi[1].on = true;
    const wasOn = tv.source === 1;
    const w0 = mono;
    tv.ps5At = wasOn && tv.hdmi[1].on ? mono : 0;
    if (CEC === "always") at(span(300, 4000), () => show({ kind: "hdmi", id: 1 }, "CEC"));
    wait(40000);
    {
      const k = "PS5 wakes the TV and gets the screen" + (wasOn ? " (it was the last input)" : " (another input was)"),
        q = (stats.returns[k] = stats.returns[k] || { n: 0, ok: 0, sum: 0, max: 0, late: [] });
      q.n++;
      if (tv.screen.kind === "hdmi" && tv.screen.id === 1) {
        q.ok++;
        const ms = Math.max(0, (tv.ps5At || w0) - w0);
        q.sum += ms;
        q.max = Math.max(q.max, ms);
      } else {
        q.late.push(seed);
        note("!! the PS5 is not on screen", JSON.stringify(brief()));
      }
    }
    if (tv.screen.kind === "hdmi") {
      press("PS5 switched off");
      ps5(false);
      awaitLauncher(
        tv.hdmi[2] && tv.hdmi[2].on ? 1 : 30000,
        tv.hdmi[2] && tv.hdmi[2].on ? "PS5 switched off while a cable box is on (not expected)" : "PS5 switched off",
      );
    } else ps5(false);
    wait(5000);
  };
  const standby = () => {
    if (REAL) return realStandby();
    press("TV off");
    const last = tv.screen;
    tv.power = "standby";
    note("TV off");
    at(span(1000, 8000), () => {
      if (tv.power === "standby") tv.hdmi[1].on = false;
    });
    wait(span(2, chance(0.5) ? 8 : 120) * 1000);
    const night = span(60, 36000) * 1000;
    tv.hdmi[1].on = false;
    const killAll = chance(0.4);
    if (killAll) for (const c of [...tv.copies]) kill(c, "in standby");
    skew += night;
    if (killAll) tv.pageAlive = false;
    const byPs5 = chance(0.35);
    tv.power = "on";
    tv.stall = mono + span(0, 3000);
    if (byPs5) {
      press("PS5 wakes the TV");
      tv.hdmi[1].on = true;
      note("TV on");
      const flash = chance(0.5);
      if (flash) {
        show(last.kind === "hdmi" ? { kind: "hdmi", id: last.id } : chance(0.5) ? last : { kind: "home" }, "wake");
      } else show({ kind: "hdmi", id: 1 }, "wake");
      if (killAll)
        at(span(300, 8000), () => {
          boot();
          if (chance(0.5)) at(500, () => boot());
        });
      if (flash) {
        wait(span(300, 6000));
        show({ kind: "hdmi", id: 1 }, "CEC");
      }
      stay();
      return leavePs5();
    }
    press("remote wakes the TV");
    note("TV on");
    const back = chance(0.5)
      ? { kind: "home" }
      : last.kind === "tv" || last.kind === "unknown"
        ? { kind: "home" }
        : last;
    show(back, "wake");
    if (back.kind === "app") {
      tv.shown.set(back.id, mono + span(0, 2500));
    }
    if (killAll)
      at(span(300, 8000), () => {
        boot();
        if (chance(0.5)) at(500, () => boot());
      });
    if (back.kind === "app") {
      wait(span(20, 300) * 1000);
      if (tv.screen.kind === "app") home("Home in an app after standby");
      return;
    }
    if (back.kind === "launcher") {
      wait(5000);
      return;
    }
    if (back.kind === "hdmi" && back.id === 2) return home("Home on a cable box after standby (not expected)");
    awaitLauncher(
      tv.hdmi[2] && tv.hdmi[2].on && back.kind === "hdmi" ? 1 : 40000,
      back.kind === "hdmi"
        ? tv.hdmi[2] && tv.hdmi[2].on
          ? "remote wakes the TV on the PS5 input, cable box on (not expected)"
          : "remote wakes the TV on the PS5 input"
        : "remote wakes the TV on Samsung Home",
    );
  };
  const powerCut = () => {
    press("power cut");
    for (const c of [...tv.copies]) kill(c, "power cut");
    tv.pageAlive = false;
    tv.power = "off";
    tv.running.clear();
    tv.hdmi[1].on = false;
    skew += span(5, 3600) * 1000;
    tv.bootId++;
    coldBoot();
  };
  // Somebody opened the launcher by hand, and opens an app from it while the helper cannot ask the TV anything yet.
  const tileAtBoot = () => {
    while (!tv.copies.length) wait(100);
    tv.silent = mono + span(2000, 75000);
    wait(span(500, 12000));
    if (tv.screen.kind !== "launcher") awaitLauncher(20000, "cold boot, settled");
    openApp(pick(STORE.slice(0, 5)), "tile");
    const known = Math.max(0, tv.silent - mono);
    // The TV has to have shown the app to the helper before Home, or nothing tells the two apart.
    wait(known + (chance(0.5) ? span(3000, 9000) : span(50000, 120000)));
    tally("cold boot: app opened from the launcher stays", tv.screen.kind === "app");
    if (tv.screen.kind === "app") home("Home in an app opened from the launcher during a cold boot");
  };
  const tally = (k, ok) => {
    const q = (stats.returns[k] = stats.returns[k] || { n: 0, ok: 0, sum: 0, max: 0, late: [] });
    q.n++;
    if (ok) q.ok++;
    else q.late.push(seed);
  };
  const realBoot = () => {
    const warm = span(35000, 75000);
    tv.groggy = mono + warm + span(0, 20000);
    tv.pageAlive = false;
    tv.running.clear();
    if (chance(0.5)) (tv.running.add(YT), tv.shown.set(YT, Infinity));
    if (chance(0.4)) {
      tv.running.add(STORE[0]);
      tv.shown.set(STORE[0], Infinity);
    }
    const twice = chance(0.5);
    at(warm, () => {
      if (ENDS) return tvStarts(MAIN, 0);
      boot();
      if (twice) at(span(5, 2500), () => boot());
    });
    show({ kind: "home" }, "Samsung TV Plus after power-on");
    const how = SILENT ? 1 : r();
    if (how < 0.4) {
      press("cold boot, nobody touches anything");
      wait(warm);
      awaitLauncher(40000, "cold boot: launcher after the helper started");
      wait(span(5, 60) * 1000);
      if (tv.screen.kind !== "launcher") awaitLauncher(20000, "cold boot, settled");
      return;
    }
    if (how < 0.75) {
      const id = pick([STORE[0], STORE[2], STORE[3], YT, STORE[4], STORE[5]]);
      const when = span(6000, warm + 6000);
      const late = when > warm - 3000;
      at(when, () => {
        if (tv.screen.kind === "launcher") return;
        press("app opened during a cold boot" + (late ? " (as the helper starts)" : ""));
        tv.running.add(id);
        const splash = span(200, 900);
        tv.shown.set(id, mono + splash + span(500, 6000));
        at(splash, () => show({ kind: "app", id }, "opened by hand"));
      });
      wait(warm + 25000);
      if (tv.lastUser.startsWith("app opened")) {
        tally(
          "cold boot: app opened meanwhile stays" + (late ? " (opened as the helper starts)" : ""),
          tv.screen.kind === "app",
        );
        if (tv.screen.kind === "app") home("Home in an app opened during a cold boot");
      }
      return;
    }
    if (how < 0.9) {
      press("PS5 switches the TV on, cold boot");
      tv.hdmi[1].on = true;
      at(span(3000, 12000), () => show({ kind: "hdmi", id: 1 }, "CEC"));
      wait(warm + 30000);
      tally("cold boot: PS5 stays", tv.screen.kind === "hdmi");
      if (tv.screen.kind === "hdmi") {
        press("PS5 switched off");
        ps5(false);
        awaitLauncher(
          tv.hdmi[2] && tv.hdmi[2].on ? 1 : 30000,
          tv.hdmi[2] && tv.hdmi[2].on ? "PS5 switched off while a cable box is on (not expected)" : "PS5 switched off",
        );
      } else ps5(false);
      wait(5000);
      return;
    }
    press("AeroTizen opened by hand during a cold boot");
    const t = span(8000, warm);
    wait(t);
    show({ kind: "launcher" }, "user opens AeroTizen");
    at(span(3000, 6000), () => {
      if (!tv.copies.length) bootByPage();
    });
    if (SILENT) return tileAtBoot();
    wait(warm - t + 15000);
    tally("cold boot: launcher opened by hand stays", tv.screen.kind === "launcher");
    if (tv.screen.kind !== "launcher") awaitLauncher(20000, "cold boot, settled");
  };
  const coldBoot = () => {
    if (REALBOOT) {
      tv.power = "on";
      tv.bootAt = wall();
      if (!tv.installed) {
        tv.installed = true;
        show({ kind: "home" }, "power-on");
        wait(300000);
        show({ kind: "launcher" }, "opened after installing");
        at(span(5000, 7000), () => bootByPage());
        wait(20000);
        return;
      }
      return realBoot();
    }
    tv.power = "on";
    tv.bootAt = wall();
    show({ kind: "home" }, "power-on");
    if (NOBOOT) {
      wait(span(20000, 60000));
      show({ kind: "launcher" }, "user opens AeroTizen");
      at(span(5000, 7000), () => bootByPage());
      wait(12000);
      return;
    }
    wait(span(4000, 20000));
    boot();
    if (chance(0.6)) at(span(5, 2500), () => boot());
    if (chance(0.3))
      at(span(4000, 15000), () => {
        if (tv.screen.kind === "launcher") show({ kind: "home" }, "Samsung Home finishes loading");
      });
    awaitLauncher(40000, "power-on");
    wait(span(1, 30) * 1000);
    awaitLauncher(20000, "power-on, settled");
  };
  at(1, () => {});
  if (SAMESTART) for (const id of [MAIN, SPARE]) tvStarts(id, 1000);
  coldBoot();
  if (!ENDS) churn();
  const n = 6 + Math.floor(r() * 10);
  for (let i = 0; i < n; i++) {
    if (BOOTS && chance(0.75) && tv.screen.kind === "launcher") {
      wait(span(5, 40) * 1000);
      powerCut();
      continue;
    }
    if (WAKES && chance(0.75) && tv.screen.kind === "launcher") {
      wait(span(5, 40) * 1000);
      realStandby();
      continue;
    }
    wait(span(700, 3000));
    if (tv.screen.kind !== "launcher") {
      press("Home");
      show({ kind: "home" }, "Home");
      awaitLauncher(20000, "after a problem");
      wait(span(700, 2000));
    }
    if (MOVIES && chance(0.75)) {
      movie();
      continue;
    }
    const q = r();
    if (q < 0.12) standby();
    else if (q < 0.15) powerCut();
    else session();
  }
  stats.evenings++;
  stats.hours += (mono - 1e6) / 3.6e6;
  stats.requests += tv.requests;
}
const stats = { evenings: 0, hours: 0, launches: 0, covers: 0, requests: 0, returns: {}, seeds: {} };
const first = Number(seedArg || 1),
  count = Number(countArg || 20);
const t0 = Date.now();
for (let s = first; s < first + count; s++) {
  if (TRACE) console.log("=== seed", s);
  try {
    evening(s, stats);
  } catch (e) {
    console.log("seed", s, e.stack);
    process.exitCode = 1;
    break;
  }
}
if (flags.includes("--json")) console.log(JSON.stringify(stats));
else {
  console.log(
    `${stats.evenings} evenings, ${stats.hours.toFixed(0)} TV hours, ${stats.launches} returns to the launcher, ${(stats.requests / stats.hours / 3600).toFixed(1)} status requests a second (${((Date.now() - t0) / 1000).toFixed(0)}s)`,
  );
  console.log("Covered something in use:", stats.covers);
  for (const k of Object.keys(stats)
    .filter((k) => k.startsWith("cover:"))
    .sort((a, b) => stats[b] - stats[a]))
    console.log("  ", stats[k], k.slice(6), "seeds", stats.seeds[k].slice(0, 4).join(","));
  if (stats.flash)
    console.log(
      "Covered for a moment, then given back:",
      stats.flash,
      "after",
      (stats.flashMs / stats.flash / 1000).toFixed(1) + "s on average",
    );
  if (stats.gaveConsole)
    console.log(
      "PS5 covered for a moment, then given back:",
      stats.gaveConsole,
      "times, on average",
      (stats.gaveMs / stats.gaveConsole / 1000).toFixed(1) + "s",
    );
  if (stats.drops) console.log("PS5 signal drops:", stats.drops, "- taken for switched off:", stats.dropCovers || 0);
  if (stats.flicker) console.log("Launcher covered again while waking up:", stats.flicker);
  {
    const a = (stats.returns["launcher up for good after the power button"] || {}).all;
    if (a) {
      a.sort((x, y) => x - y);
      console.log(
        "Launcher up for good after switching on: median",
        (a[a.length >> 1] / 1000).toFixed(1) + "s, 10%",
        (a[(a.length * 0.1) | 0] / 1000).toFixed(1) + "s, 90%",
        (a[(a.length * 0.9) | 0] / 1000).toFixed(1) + "s, n",
        a.length,
      );
    }
  }
  if (stats.ended)
    console.log(
      `Helpers ended by the TV: ${stats.ended}, of them with no other one left: ${stats.nobody || 0}, ended by themselves: ${stats.left || 0}, not started again by the TV: ${stats.notRestarted || 0}, page asked for one: ${stats.starts || 0}`,
    );
  if (stats.together) console.log("Page and helpers ended at once, and none started again:", stats.together);
  if (stats.reloads) console.log("Page made to load again before it was on screen:", stats.reloads);
  if (stats.closed)
    console.log(`Page closed by the helper: ${stats.closed}, of them on screen: ${stats.closedOnScreen || 0}`);
  if (stats.wrongApp) console.log("Opened an app nobody asked for:", stats.wrongApp);
  if (stats.standby) console.log("Launches in standby:", stats.standby);
  for (const [k, v] of Object.entries(stats.returns).sort())
    console.log(
      `   ${v.ok}/${v.n}`.padEnd(12),
      k,
      v.ok ? `avg ${(v.sum / v.ok / 1000).toFixed(1)}s max ${(v.max / 1000).toFixed(1)}s` : "",
      v.late.length ? "seeds " + v.late.slice(0, 4).join(",") : "",
    );
}
