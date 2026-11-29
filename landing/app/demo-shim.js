/* Osmo landing-page demo shim.
 * Loaded before the real Osmo client. Answers the client's API calls from responses recorded
 * off a real Symphony server (demo-fixtures.js), so the real UI runs without a backend.
 * Timestamps are moved so the sample workspace is always "today" for the visitor.
 * Nothing here changes how Osmo renders: theme, layout and components are the shipped build. */
(function () {
  var F = window.__OSMO_FIXTURES__;
  var fx = F.fixtures;
  var nowS = Date.now() / 1000;
  var deltaS = nowS - F.recordedAt;
  var DAY = 86400000;

  // Shift every createdAt / updatedAt / modified so threads and runs read as recent.
  function shiftTimes(v) {
    if (Array.isArray(v)) return v.map(shiftTimes);
    if (v && typeof v === "object") {
      var o = {};
      for (var k in v) {
        o[k] = (k === "createdAt" || k === "updatedAt" || k === "modified" || k === "since") && typeof v[k] === "number" && v[k] > 1e9
          ? v[k] + deltaS : shiftTimes(v[k]);
      }
      return o;
    }
    return v;
  }

  // ---- calendar: replay recorded occurrences on the visitor's own week, in their own time zone
  var recDay = new Date(F.recordedDay + "T00:00:00"); // the day the sample was recorded, as a local date
  var today = new Date(); today.setHours(0, 0, 0, 0);
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function iso(d) {
    var off = -d.getTimezoneOffset(), s = off >= 0 ? "+" : "-"; off = Math.abs(off);
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "T" + pad(d.getHours()) + ":" +
      pad(d.getMinutes()) + ":00" + s + pad(Math.floor(off / 60)) + ":" + pad(off % 60);
  }
  // A recorded wall-clock time ("2026-11-28T11:00:00-08:00") -> same day-offset from today, same wall clock, local zone.
  function moveWall(str) {
    var m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)/.exec(str);
    var dayOff = Math.round((new Date(+m[1], +m[2] - 1, +m[3]) - recDay) / DAY);
    var d = new Date(today.getTime() + dayOff * DAY); d.setHours(+m[4], +m[5], 0, 0);
    return d;
  }
  var pool = [], seen = {}, events = {};
  Object.keys(fx).forEach(function (k) {
    if (k.indexOf("/api/calendar/events?") !== 0) return;
    var body = JSON.parse(fx[k].body);
    body.occurrences.forEach(function (o) {
      if (o.rrule) return; // recurring ones are regenerated below
      var key = o.eventId + o.start; if (seen[key]) return; seen[key] = 1;
      pool.push(o);
    });
    body.events.forEach(function (e) { events[e.id || e.title] = e; });
  });
  var recurring = []; // weekly events: [eventId, title, weekdays (0=Sun), h, m, minutes]
  Object.keys(fx).forEach(function (k) {
    if (k.indexOf("/api/calendar/events?") !== 0) return;
    JSON.parse(fx[k].body).occurrences.forEach(function (o) {
      if (!o.rrule || recurring.some(function (r) { return r.id === o.eventId; })) return;
      var by = (/BYDAY=([A-Z,]+)/.exec(o.rrule) || [, ""])[1].split(",");
      var map = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
      var s = /T(\d\d):(\d\d)/.exec(o.start), mins = (Date.parse(o.end) - Date.parse(o.start)) / 60000;
      recurring.push({ id: o.eventId, title: o.title, rrule: o.rrule, location: o.location, days: by.map(function (d) { return map[d]; }), h: +s[1], m: +s[2], mins: mins });
    });
  });
  function calendar(url) {
    var start = new Date(url.searchParams.get("start")), end = new Date(url.searchParams.get("end"));
    var out = [];
    pool.forEach(function (o) {
      var s = moveWall(o.start), e = moveWall(o.end);
      if (s < end && e > start) out.push({ eventId: o.eventId, title: o.title, start: iso(s), end: iso(e), rrule: null, location: o.location });
    });
    for (var t = new Date(start); t < end; t = new Date(t.getTime() + DAY)) {
      recurring.forEach(function (r) {
        if (r.days.indexOf(t.getDay()) < 0) return;
        var s = new Date(t); s.setHours(r.h, r.m, 0, 0);
        out.push({ eventId: r.id, title: r.title, start: iso(s), end: iso(new Date(s.getTime() + r.mins * 60000)), rrule: r.rrule, location: r.location });
      });
    }
    out.sort(function (a, b) { return Date.parse(a.start) - Date.parse(b.start); });
    var evs = Object.keys(events).map(function (k) {
      var e = Object.assign({}, events[k]);
      e.start = iso(moveWall(e.start)); e.end = iso(moveWall(e.end));
      return e;
    });
    return { occurrences: out, events: evs, ticks: [] };
  }

  // ---- in-memory edits so the demo feels alive for the session
  var noteEdits = {}, newThreads = [];

  function json(body, status) {
    return Promise.resolve(new Response(JSON.stringify(body), { status: status || 200, headers: { "content-type": "application/json" } }));
  }
  function lookup(path, search) {
    var exact = fx[path + search];
    if (exact) return JSON.parse(exact.body);
    // Polling endpoints with a moving query (runs?since=...) fall back to their first recording.
    var first = Object.keys(fx).filter(function (k) { return k.split("?")[0] === path; })[0];
    return first ? JSON.parse(fx[first].body) : undefined;
  }

  var realFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    var raw = typeof input === "string" ? input : input.url;
    var url = new URL(raw, location.href);
    var p = url.pathname;
    if (!/^\/(api|providers|voice-models|agent-model)(\/|$)/.test(p)) return realFetch(input, init);
    var method = ((init && init.method) || (input && input.method) || "GET").toUpperCase();

    if (method === "GET") {
      if (p === "/api/calendar/events") return json(calendar(url));
      if (p === "/api/runs" && url.searchParams.get("since") !== "0") return json({ runs: [], approvals: [], phases: {} });
      if (p === "/api/threads") {
        var list = shiftTimes(lookup(p, ""));
        list.threads = newThreads.concat(list.threads);
        return json(list);
      }
      var nt = newThreads.filter(function (t) { return p === "/api/threads/" + t.id; })[0];
      if (nt) return json({ thread: nt, messages: [], runs: [] });
      if (p === "/api/vault/note") {
        var key = url.searchParams.get("path");
        var note = shiftTimes(lookup(p, url.search) || lookup(p, "?vault=notes&path=" + encodeURIComponent(key).replace(/%20/g, "+")));
        if (note && noteEdits[key] != null) note.text = noteEdits[key];
        return note ? json(note) : json({ detail: "not in the demo" }, 404);
      }
      var body = lookup(p, url.search);
      return body !== undefined ? json(shiftTimes(body)) : json({ detail: "not available in the demo" }, 404);
    }

    // Writes: keep them in memory so the session behaves, never leave the page.
    return Promise.resolve(init && init.body).then(function (b) {
      var data = {}; try { data = b ? JSON.parse(b) : {}; } catch (e) {}
      if (p === "/api/vault/note" && method === "PUT") {
        noteEdits[data.path] = data.text;
        return json(Object.assign({ vault: "notes", title: data.path, backlinks: [], tags: [], modified: Date.now() / 1000 }, data));
      }
      if (p === "/api/threads" && method === "POST") {
        var t = { id: "t-demo-" + Math.random().toString(16).slice(2, 10), title: data.title || "New conversation", createdAt: Date.now() / 1000, updatedAt: Date.now() / 1000, forkedFrom: null };
        newThreads.unshift(t); return json(t, 201);
      }
      return json({ ok: true, demo: true });
    });
  };

  // The voice socket: say "connected" like the real server, ignore everything sent.
  function DemoSocket(url) {
    var self = this;
    this.url = url; this.readyState = 0; this.binaryType = "blob"; this.protocol = ""; this.bufferedAmount = 0;
    this._l = {};
    setTimeout(function () {
      self.readyState = 1;
      self._emit("open", new Event("open"));
      self._emit("message", new MessageEvent("message", { data: JSON.stringify({ type: "connected" }) }));
    }, 30);
  }
  DemoSocket.CONNECTING = 0; DemoSocket.OPEN = 1; DemoSocket.CLOSING = 2; DemoSocket.CLOSED = 3;
  DemoSocket.prototype = {
    CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3,
    send: function () {},
    close: function () { this.readyState = 3; this._emit("close", new CloseEvent("close", { code: 1000 })); },
    addEventListener: function (t, f) { (this._l[t] = this._l[t] || []).push(f); },
    removeEventListener: function (t, f) { this._l[t] = (this._l[t] || []).filter(function (g) { return g !== f; }); },
    _emit: function (t, ev) {
      var h = this["on" + t]; if (typeof h === "function") h.call(this, ev);
      (this._l[t] || []).forEach(function (f) { f.call(this, ev); }, this);
    }
  };
  window.WebSocket = DemoSocket;
  window.__OSMO_DEMO__ = true;

  // Messages from the landing page, for hosts where the frame can't share localStorage with it.
  window.addEventListener("message", function (e) {
    var d = e.data || {};
    if (d.osmoTheme === "light" || d.osmoTheme === "dark") {
      try { localStorage.setItem("osmo.appearance.v1", d.osmoTheme); } catch (err) {}
      var el = document.documentElement;
      el.classList.toggle("light", d.osmoTheme === "light");
      el.classList.toggle("dark", d.osmoTheme === "dark");
    }
    if (typeof d.osmoOpen === "string") {
      var tries = 0;
      (function open() {
        var all = document.querySelectorAll("body *");
        for (var i = 0; i < all.length; i++) {
          var n = all[i];
          if (n.children.length === 0 && n.textContent.trim().indexOf(d.osmoOpen) === 0) {
            n.click();
            // On phones the thread list lives in a sheet: close it again once the thread is open.
            setTimeout(function () {
              if (document.querySelector('[data-mobile="true"]'))
                window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", ctrlKey: true, metaKey: true, bubbles: true }));
            }, 250);
            return;
          }
        }
        // Phone layout: the sidebar isn't rendered until it's opened (shadcn's Ctrl/Cmd+B).
        if (tries === 6) window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", ctrlKey: true, metaKey: true, bubbles: true }));
        if (++tries < 50) setTimeout(open, 100);
      })();
    }
  });
})();
