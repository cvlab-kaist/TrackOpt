(function () {
  "use strict";
  var TFO = (window.TFO = window.TFO || {});
  var DATA = (window.TFO_DATA = window.TFO_DATA || {});
  var REDUCE = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var pending = {};
  var cache = {};
  function loadScript(src) {
    return new Promise(function (res, rej) {
      var s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.onload = res;
      s.onerror = function () { rej(new Error("could not load " + src)); };
      document.head.appendChild(s);
    });
  }
  function loadImage(src) {
    return new Promise(function (res, rej) {
      var im = new Image();
      im.onload = function () { res(im); };
      im.onerror = function () { rej(new Error("could not load " + src)); };
      im.src = src;
    });
  }
  function bytes(s) {
    var bin = atob(s), u = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }
  function deq(s, lo, hi) {
    var q = new Int16Array(bytes(s).buffer), out = new Float32Array(q.length);
    for (var i = 0; i < q.length; i += 3) {
      for (var k = 0; k < 3; k++) {
        var v = q[i + k];
        out[i + k] = v === -32768 ? NaN : lo[k] + ((v + 32767) / 65534) * (hi[k] - lo[k]);
      }
    }
    return out;
  }
  function bitsArr(s, n) {
    var u = bytes(s), o = new Uint8Array(n);
    for (var i = 0; i < n; i++) o[i] = (u[i >> 3] >> (i & 7)) & 1;
    return o;
  }
  function f32(s) { return new Float32Array(bytes(s).buffer); }
  function uv16(s) {
    var q = new Int16Array(bytes(s).buffer), o = new Float32Array(q.length);
    for (var i = 0; i < q.length; i++) o[i] = q[i] === -32768 ? NaN : q[i] / 20000;
    return o;
  }
  function hexRgb(h) {
    var n = parseInt(h.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function prepClip(d) {
    var T = d.T, N = d.N, c = { raw: d, id: d.id, T: T, N: N, pos: {}, vis: {}, fps: d.fps };
    Object.keys(d.pos).forEach(function (k) { c.pos[k] = deq(d.pos[k], d.lo, d.hi); });
    Object.keys(d.vis).forEach(function (k) { c.vis[k] = bitsArr(d.vis[k], T * N); });
    c.cams = f32(d.cams);
    c.uv = uv16(d.uv);
    c.rgb = d.colors.map(hexRgb);
    c.pairs = d.pairs;
    var ref = c.pos.gt || c.pos[d.pairs[0].ours];
    c.center = robustCenter(ref, T * N);
    c.radius = robustRadius(ref, T * N, c.center);
    c.floorY = percentileAxis(ref, T * N, 1, 0.93);
    var raw = [];
    for (var t = 0; t < T; t++) {
      var xs = [[], [], []];
      for (var i = 0; i < N; i++) { var j = (t * N + i) * 3; if (!isNaN(ref[j])) for (var k = 0; k < 3; k++) xs[k].push(ref[j + k]); }
      raw.push(xs[0].length ? xs.map(function (a) { a.sort(function (p, q) { return p - q; }); return a[Math.floor(a.length / 2)]; }) : null);
    }
    c.follow = raw.map(function (_, t) {
      var acc = [0, 0, 0], n = 0;
      for (var u = Math.max(0, t - 4); u <= Math.min(T - 1, t + 4); u++) if (raw[u]) { acc[0] += raw[u][0]; acc[1] += raw[u][1]; acc[2] += raw[u][2]; n++; }
      return n ? acc.map(function (v) { return v / n; }) : c.center.slice();
    });
    (function () {
      var p0 = d.pairs[0], B = c.pos[p0.before], O = c.pos[p0.ours], nh = d.n_hi;
      if (!B || !O) return;
      function spread(P, i) {
        var m = [0, 0, 0], n = 0, t, j;
        for (t = 0; t < T; t++) { j = (t * N + i) * 3; if (!isNaN(P[j])) { m[0] += P[j]; m[1] += P[j + 1]; m[2] += P[j + 2]; n++; } }
        if (n < 5) return null;
        m = m.map(function (v) { return v / n; });
        var sxx = 0, sxz = 0, szz = 0, tot = 0;
        for (t = 0; t < T; t++) {
          j = (t * N + i) * 3;
          if (isNaN(P[j])) continue;
          var dx = P[j] - m[0], dy = P[j + 1] - m[1], dz = P[j + 2] - m[2];
          sxx += dx * dx; sxz += dx * dz; szz += dz * dz; tot += dx * dx + dy * dy + dz * dz;
        }
        return { tot: tot / n, sxx: sxx, sxz: sxz, szz: szz };
      }
      var rows = [];
      for (var i = 0; i < nh; i++) { var so = spread(O, i), sb = spread(B, i); if (so && sb) rows.push([so.tot, sb]); }
      if (rows.length < 4) return;
      rows.sort(function (a, b) { return a[0] - b[0]; });
      var A = 0, Bx = 0, C = 0;
      rows.slice(0, Math.ceil(rows.length / 2)).forEach(function (r) { A += r[1].sxx; Bx += r[1].sxz; C += r[1].szz; });
      var ang = 0.5 * Math.atan2(2 * Bx, A - C), dx = Math.cos(ang), dz = Math.sin(ang);
      var b0 = (Math.atan2(-dz, dx) * 180) / Math.PI, best = b0, bd = 1e9;
      [b0, b0 + 180, b0 - 180].forEach(function (y) { var dd = Math.abs(((y + 40 + 540) % 360) - 180); if (dd < bd) { bd = dd; best = y; } });
      c.driftYaw = best;
    })();
    c.ext = [percentileAxis(ref, T * N, 0, 0.99) - percentileAxis(ref, T * N, 0, 0.01),
      percentileAxis(ref, T * N, 2, 0.99) - percentileAxis(ref, T * N, 2, 0.01)];
    c.mid = [0.5 * (percentileAxis(ref, T * N, 0, 0.99) + percentileAxis(ref, T * N, 0, 0.01)), c.center[1],
      0.5 * (percentileAxis(ref, T * N, 2, 0.99) + percentileAxis(ref, T * N, 2, 0.01))];
    return c;
  }
  function robustCenter(P, n) {
    var xs = [[], [], []];
    for (var i = 0; i < n; i += Math.max(1, Math.floor(n / 4000))) {
      if (isNaN(P[3 * i])) continue;
      for (var k = 0; k < 3; k++) xs[k].push(P[3 * i + k]);
    }
    return xs.map(function (a) { a.sort(function (p, q) { return p - q; }); return a[Math.floor(a.length / 2)] || 0; });
  }
  function robustRadius(P, n, c) {
    var ds = [];
    for (var i = 0; i < n; i += Math.max(1, Math.floor(n / 4000))) {
      if (isNaN(P[3 * i])) continue;
      ds.push(Math.hypot(P[3 * i] - c[0], P[3 * i + 1] - c[1], P[3 * i + 2] - c[2]));
    }
    ds.sort(function (p, q) { return p - q; });
    return ds[Math.floor(ds.length * 0.9)] || 1;
  }
  function percentileAxis(P, n, ax, q) {
    var a = [];
    for (var i = 0; i < n; i += Math.max(1, Math.floor(n / 4000))) if (!isNaN(P[3 * i + ax])) a.push(P[3 * i + ax]);
    a.sort(function (p, q2) { return p - q2; });
    return a[Math.floor(a.length * q)] || 0;
  }
  function prepMethod(d) {
    var T = d.T, N = d.N, m = { raw: d, T: T, N: N, np: d.n_person, s: d.s, K: d.K, W: d.W, H: d.H, pos: {}, fps: d.fps,
      tf: d.tf != null ? d.tf : 40, hasPerson: d.has_person !== false, title: d.title, spread: d.spread };
    Object.keys(d.pos).forEach(function (k) { m.pos[k] = deq(d.pos[k], d.lo, d.hi); });
    m.vis = bitsArr(d.vis, N * T);
    m.out = bitsArr(d.flags_out, N * T);
    m.inlFinal = bitsArr(d.inl_final, d.n_person * T);
    var cz = new Uint16Array(bytes(d.cand_z).buffer);
    m.candZ = new Float32Array(cz.length);
    for (var i = 0; i < cz.length; i++) m.candZ[i] = cz[i] === 0 ? NaN : cz[i] / 1000;
    m.cams = f32(d.cams);
    m.uv = uv16(d.uv);
    m.kind = d.kind;
    m.rgb = d.colors.map(hexRgb);
    m.hyps = d.hyps.map(function (h) {
      return { pos: deq(h.pos, d.lo, d.hi), inl: bitsArr(h.inl, d.n_person * T), cost: h.cost, n: h.n_inl, smp: h.smp };
    });
    return m;
  }
  function inlineScript(key) {
    var el = document.getElementById("tfo-js-" + key);
    if (!el) return false;
    var s = document.createElement("script");
    s.text = el.textContent;
    document.head.appendChild(s);
    el.parentNode.removeChild(el);
    return true;
  }
  function frameSrc(key, src) {
    var el = document.getElementById("tfo-jpg-" + key);
    return el ? "data:image/jpeg;base64," + el.textContent.trim() : src;
  }
  var dpending = {};
  function getData(key, src, prep) {
    if (!dpending[key]) {
      dpending[key] = (DATA[key] || inlineScript(key) ? Promise.resolve() : loadScript(src)).then(function () {
        if (!DATA[key]) throw new Error("no data in " + src);
        var obj = prep(DATA[key]);
        obj.frames = DATA[key].frames;
        return obj;
      });
    }
    return dpending[key];
  }
  function get(key, src, prep) {
    if (cache[key]) return Promise.resolve(cache[key]);
    if (pending[key]) return pending[key];
    pending[key] = getData(key, src, prep).then(function (obj) {
      return loadImage(frameSrc(key, DATA[key].frames.src)).then(function (im) {
        obj.sprite = im;
        cache[key] = obj;
        return obj;
      });
    });
    return pending[key];
  }
  TFO.clip = function (id) { return get(id, "assets/data/" + id + ".js", prepClip); };
  TFO.clipData = function (id) { return getData(id, "assets/data/" + id + ".js", prepClip); };
  TFO.METHOD_DEFAULT = "02932afc";
  TFO.method = function (id) { id = id || TFO.METHOD_DEFAULT; return get("method_" + id, "assets/method/" + id + ".js", prepMethod); };
  function cssVar(el, name, fb) {
    var v = getComputedStyle(el).getPropertyValue(name);
    return v && v.trim() ? v.trim() : fb;
  }
  function theme(el) {
    return {
      bg: cssVar(el, "--viz-bg", "#ffffff"),
      ink: cssVar(el, "--viz-ink", "#1d1c1a"),
      muted: cssVar(el, "--viz-muted", "#8a8984"),
      grid: cssVar(el, "--viz-grid", "rgba(0,0,0,0.07)"),
      gt: cssVar(el, "--viz-gt", "#bdb9b0"),
      ours: cssVar(el, "--viz-ours", "#b23a48"),
      base: cssVar(el, "--viz-base", "#7d7a73"),
      stat: cssVar(el, "--viz-static", "#5b8e7d"),
      dyn: cssVar(el, "--viz-dynamic", "#e07a5f"),
      other: cssVar(el, "--viz-other", "#d9a441"),
      cam: cssVar(el, "--viz-cam", "#52514e"),
      halo: cssVar(el, "--viz-halo", "rgba(255,255,255,0.9)"),
      font: cssVar(el, "--viz-font", "Roboto, 'Helvetica Neue', Arial, sans-serif"),
    };
  }
  function Cam(o) {
    this.c = (o && o.c) || [0, 0, 3];
    this.yaw = (o && o.yaw) || 0;
    this.pitch = (o && o.pitch) || 0;
    this.d = (o && o.d) || 3;
    this.fov = (o && o.fov) || 45;
    this.panx = 0;
    this.pany = 0;
    this.update();
  }
  Cam.prototype.update = function () {
    var a = (this.yaw * Math.PI) / 180, b = (this.pitch * Math.PI) / 180;
    this.ca = Math.cos(a); this.sa = Math.sin(a); this.cb = Math.cos(b); this.sb = Math.sin(b);
  };
  Cam.prototype.set = function (o) {
    for (var k in o) this[k] = Array.isArray(o[k]) ? o[k].slice() : o[k];
    this.update();
    return this;
  };
  Cam.prototype.copy = function () {
    return { c: this.c.slice(), yaw: this.yaw, pitch: this.pitch, d: this.d, fov: this.fov };
  };
  Cam.prototype.proj = function (x, y, z, W, H, out) {
    var qx = x - this.c[0], qy = y - this.c[1], qz = z - this.c[2];
    var x1 = this.ca * qx - this.sa * qz, z1 = this.sa * qx + this.ca * qz;
    var y2 = this.cb * qy - this.sb * z1, z2 = this.sb * qy + this.cb * z1 + this.d;
    if (z2 < 0.02 * this.d) return false;
    var F = (0.5 * H) / Math.tan((this.fov * Math.PI) / 360);
    out[0] = W / 2 + (F * x1) / z2 + this.panx * W;
    out[1] = H / 2 + (F * y2) / z2 + this.pany * H;
    out[2] = z2;
    return true;
  };
  Cam.prototype.scaleAt = function (z2, H) {
    return (0.5 * H) / Math.tan((this.fov * Math.PI) / 360) / z2;
  };
  function lerpCam(a, b, w) {
    var o = {};
    o.c = [0, 1, 2].map(function (k) { return a.c[k] + (b.c[k] - a.c[k]) * w; });
    var dy = ((((b.yaw - a.yaw) % 360) + 540) % 360) - 180;
    o.yaw = a.yaw + dy * w;
    o.pitch = a.pitch + (b.pitch - a.pitch) * w;
    o.d = Math.exp(Math.log(a.d) + (Math.log(b.d) - Math.log(a.d)) * w);
    o.fov = a.fov + (b.fov - a.fov) * w;
    return o;
  }
  TFO.Cam = Cam;
  function attachOrbit(el, getCam, onChange, opts) {
    var drag = null, lastTap = 0;
    opts = opts || {};
    el.style.touchAction = "pan-y pinch-zoom";
    el.addEventListener("pointerdown", function (e) {
      if (opts.claim && opts.claim(e)) return;
      var touch = e.pointerType === "touch" || e.pointerType === "pen";
      drag = { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, touch: touch, live: !touch, moved: false,
        pan: e.shiftKey || e.button === 2 || e.ctrlKey };
      try { el.setPointerCapture(e.pointerId); } catch (err) {  }
      if (drag.live) { el.classList.add("tfo-grabbing"); if (opts.onStart) opts.onStart(); }
    });
    el.addEventListener("pointermove", function (e) {
      if (!drag) return;
      if (!drag.live) {
        var ax = Math.abs(e.clientX - drag.x0), ay = Math.abs(e.clientY - drag.y0);
        if (ax < 6 || ax < ay) return;
        drag.live = true;
        drag.x = e.clientX; drag.y = e.clientY;
        el.classList.add("tfo-grabbing");
        if (opts.onStart) opts.onStart();
        return;
      }
      drag.moved = true;
      var cam = getCam(), dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.x = e.clientX; drag.y = e.clientY;
      if (drag.pan) {
        cam.panx += dx / el.clientWidth;
        cam.pany += dy / el.clientHeight;
      } else {
        cam.yaw += dx * 0.35;
        cam.pitch = Math.max(-25, Math.min(90, cam.pitch + dy * 0.3));
        cam.update();
      }
      onChange();
    });
    function end(e) {
      if (!drag) return;
      var d = drag;
      drag = null;
      el.classList.remove("tfo-grabbing");
      try { el.releasePointerCapture(e.pointerId); } catch (err) {  }
      if (e.type === "pointerup" && d.touch && !d.moved && Math.abs(e.clientX - d.x0) < 10 && Math.abs(e.clientY - d.y0) < 10) {
        var now = Date.now();
        if (now - lastTap < 320) { lastTap = 0; if (opts.onReset) opts.onReset(); } else lastTap = now;
      }
    }
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
    el.addEventListener("contextmenu", function (e) { e.preventDefault(); });
    if (!opts.noWheel) {
      el.addEventListener("wheel", function (e) {
        if (!e.ctrlKey && !e.metaKey && !opts.freeWheel) return;
        e.preventDefault();
        var cam = getCam();
        cam.d *= Math.exp(e.deltaY * 0.0015);
        onChange();
      }, { passive: false });
    }
    el.addEventListener("dblclick", function () { if (opts.onReset) opts.onReset(); });
  }
  function fitCanvas(cv) {
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var w = Math.max(1, Math.round(cv.clientWidth * dpr)), h = Math.max(1, Math.round(cv.clientHeight * dpr));
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    var ctx = cv.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx: ctx, W: cv.clientWidth, H: cv.clientHeight };
  }
  function rgba(c, a) { return "rgba(" + c[0] + "," + c[1] + "," + c[2] + "," + a + ")"; }
  function niceStep(r) {
    var p = Math.pow(10, Math.floor(Math.log10(r))), m = r / p;
    return (m < 2 ? 1 : m < 5 ? 2 : 5) * p;
  }
  function drawGrid(ctx, cam, W, H, c, r, y0, col) {
    var step = niceStep(r / 3), n = Math.ceil((1.6 * r) / step), a = [0, 0, 0], b = [0, 0, 0];
    var x0 = Math.round(c[0] / step) * step, z0 = Math.round(c[2] / step) * step;
    ctx.strokeStyle = col;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (var i = -n; i <= n; i++) {
      for (var dir = 0; dir < 2; dir++) {
        var segs = 12;
        for (var s = 0; s < segs; s++) {
          var u0 = -n * step + (2 * n * step * s) / segs, u1 = -n * step + (2 * n * step * (s + 1)) / segs;
          var p0 = dir ? [x0 + i * step, y0, z0 + u0] : [x0 + u0, y0, z0 + i * step];
          var p1 = dir ? [x0 + i * step, y0, z0 + u1] : [x0 + u1, y0, z0 + i * step];
          if (cam.proj(p0[0], p0[1], p0[2], W, H, a) && cam.proj(p1[0], p1[1], p1[2], W, H, b)) {
            ctx.moveTo(a[0], a[1]);
            ctx.lineTo(b[0], b[1]);
          }
        }
      }
    }
    ctx.stroke();
  }
  function drawFrustum(ctx, cam, W, H, R, t, s, col, lw, alpha) {
    var corners = [[-1, -0.6], [1, -0.6], [1, 0.6], [-1, 0.6]].map(function (q) {
      var x = q[0] * s * 0.6, y = q[1] * s * 0.6, z = s;
      return [R[0] * x + R[1] * y + R[2] * z + t[0], R[3] * x + R[4] * y + R[5] * z + t[1], R[6] * x + R[7] * y + R[8] * z + t[2]];
    });
    var o = [0, 0, 0], p = [0, 0, 0];
    if (!cam.proj(t[0], t[1], t[2], W, H, o)) return;
    var pts = [];
    for (var i = 0; i < 4; i++) {
      if (!cam.proj(corners[i][0], corners[i][1], corners[i][2], W, H, p)) return;
      pts.push([p[0], p[1]]);
    }
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = col;
    ctx.lineWidth = lw;
    ctx.beginPath();
    for (i = 0; i < 4; i++) { ctx.moveTo(o[0], o[1]); ctx.lineTo(pts[i][0], pts[i][1]); }
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (i = 1; i <= 4; i++) ctx.lineTo(pts[i % 4][0], pts[i % 4][1]);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  function star(ctx, x, y, r) {
    ctx.beginPath();
    for (var i = 0; i < 10; i++) {
      var a = -Math.PI / 2 + (i * Math.PI) / 5, rr = i % 2 ? r * 0.45 : r;
      if (i) ctx.lineTo(x + rr * Math.cos(a), y + rr * Math.sin(a));
      else ctx.moveTo(x + rr * Math.cos(a), y + rr * Math.sin(a));
    }
    ctx.closePath();
  }
  function cross(ctx, x, y, r) {
    ctx.moveTo(x - r, y - r); ctx.lineTo(x + r, y + r);
    ctx.moveTo(x - r, y + r); ctx.lineTo(x + r, y - r);
  }
  function drawSprite(ctx, clip, t, x, y, w, h) {
    var f = clip.frames, k = Math.max(0, Math.min(f.n - 1, t));
    ctx.drawImage(clip.sprite, (k % f.cols) * f.w, Math.floor(k / f.cols) * f.h, f.w, f.h, x, y, w, h);
  }
  TFO.drawSprite = drawSprite;
  function drawTracks(ctx, cam, W, H, clip, key, t, o, th) {
    var N = clip.N, P = clip.pos[key], V = clip.vis[key], tmp = [0, 0, 0], tmp2 = [0, 0, 0];
    var L = o.trail, nhi = o.allTrails ? N : clip.raw.n_hi, i, k;
    if (!P) return;
    var ghost = o.ghost;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (i = 0; i < nhi; i++) {
      var prev = false;
      for (k = Math.max(0, t - L); k <= t; k++) {
        var j = (k * N + i) * 3;
        var ok = !isNaN(P[j]) && cam.proj(P[j], P[j + 1], P[j + 2], W, H, tmp);
        if (ok && prev) {
          var a = 0.15 + 0.85 * (1 - (t - k) / (L + 1));
          ctx.strokeStyle = ghost ? th.gt : rgba(clip.rgb[i], a);
          ctx.globalAlpha = ghost ? 0.5 * a + 0.2 : 1;
          ctx.lineWidth = ghost ? 2.4 : 1.6;
          ctx.beginPath();
          ctx.moveTo(tmp2[0], tmp2[1]);
          ctx.lineTo(tmp[0], tmp[1]);
          ctx.stroke();
        }
        if (ok) { tmp2[0] = tmp[0]; tmp2[1] = tmp[1]; }
        prev = ok;
      }
    }
    ctx.globalAlpha = 1;
    var order = [], zs = [], xs = [], ys = [];
    for (i = 0; i < N; i++) {
      var q = (t * N + i) * 3;
      if (isNaN(P[q]) || !cam.proj(P[q], P[q + 1], P[q + 2], W, H, tmp)) continue;
      order.push(i); xs[i] = tmp[0]; ys[i] = tmp[1]; zs[i] = tmp[2];
    }
    order.sort(function (p, q2) { return zs[q2] - zs[p]; });
    var off = 0, tot = 0;
    for (i = 0; i < N; i++) {
      var qq = (t * N + i) * 3;
      if (isNaN(P[qq]) || (V && !V[t * N + i])) continue;
      tot++;
      if (zs[i] === undefined || xs[i] < -4 || xs[i] > W + 4 || ys[i] < -4 || ys[i] > H + 4) off++;
    }
    for (var n = 0; n < order.length; n++) {
      i = order[n];
      var hi = i < nhi, vis = !V || V[t * N + i];
      var r = hi ? 3.3 : 2.1;
      if (ghost) {
        ctx.fillStyle = th.gt;
        ctx.globalAlpha = hi ? 0.85 : 0.5;
        ctx.beginPath(); ctx.arc(xs[i], ys[i], r * 0.9, 0, 6.2832); ctx.fill();
        continue;
      }
      ctx.globalAlpha = vis ? 1 : 0.45;
      if (hi) {
        ctx.fillStyle = th.halo;
        ctx.beginPath(); ctx.arc(xs[i], ys[i], r + 1.2, 0, 6.2832); ctx.fill();
      }
      ctx.fillStyle = rgba(clip.rgb[i], hi ? 1 : 0.8);
      ctx.beginPath(); ctx.arc(xs[i], ys[i], r, 0, 6.2832); ctx.fill();
    }
    ctx.globalAlpha = 1;
    return { off: off, tot: tot };
  }
  function offNote(ctx, W, H, r, th, x0) {
    if (!r || r.off < Math.max(2, 0.08 * r.tot)) return;
    var txt = r.off + " of " + r.tot + " visible points outside this view";
    ctx.font = "12px " + th.font;
    var w = ctx.measureText(txt).width + 12;
    ctx.fillStyle = th.halo;
    ctx.fillRect((x0 || 0) + 6, H - 24, w, 18);
    ctx.fillStyle = th.muted;
    ctx.fillText(txt, (x0 || 0) + 12, H - 11);
  }
  function camAt(clip, t) {
    var c = clip.cams, j = t * 12;
    return { R: [c[j], c[j + 1], c[j + 2], c[j + 4], c[j + 5], c[j + 6], c[j + 8], c[j + 9], c[j + 10]], t: [c[j + 3], c[j + 7], c[j + 11]] };
  }
  function presets(clip, aspect) {
    var c = clip.center, r = clip.radius, K = clip.raw.K;
    var H0 = clip.frames.h / clip.frames.sy;
    var fovCam = (2 * Math.atan(H0 / 2 / K[1]) * 180) / Math.PI;
    var dc = Math.hypot(c[0], c[1], c[2]);
    var fov = 40, fovTop = 24, ext = Math.max(clip.ext[0] / Math.max(0.6, aspect), clip.ext[1]) * 1.25;
    var dTop = ext / (2 * Math.tan((fov * Math.PI) / 360)), dTopN = ext / (2 * Math.tan((fovTop * Math.PI) / 360));
    return {
      camera: { c: c, yaw: 0, pitch: 0, d: dc, fov: fovCam },
      top: { c: clip.mid, yaw: 0, pitch: 90, d: dTopN, fov: fovTop },
      orbit: { c: clip.mid, yaw: -38, pitch: 26, d: dTop * 1.05, fov: fov },
      drift: { c: clip.mid, yaw: clip.driftYaw != null ? clip.driftYaw : -60, pitch: 18, d: dTop * 1.05, fov: fov },
    };
  }
  var actors = [];
  var themeVer = 0;
  function retheme() { themeVer++; for (var i = 0; i < actors.length; i++) actors[i].dirty = true; }
  if (window.matchMedia) {
    var mq = window.matchMedia("(prefers-color-scheme: dark)");
    if (mq.addEventListener) mq.addEventListener("change", retheme);
  }
  if ("MutationObserver" in window) new MutationObserver(retheme).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
  var last = 0;
  function tick(now) {
    var dt = last ? Math.min(0.1, (now - last) / 1000) : 0;
    last = now;
    for (var i = 0; i < actors.length; i++) if (actors[i].visible !== false && !actors[i].dead) actors[i].step(dt);
    actors = actors.filter(function (a) { return !a.dead; });
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
  function addActor(a, el) {
    actors.push(a);
    a.visible = true;
    if ("IntersectionObserver" in window) {
      new IntersectionObserver(function (es) { es.forEach(function (e) { a.visible = e.isIntersecting; if (a.visible) a.dirty = true; }); },
        { rootMargin: "120px" }).observe(el);
    }
  }
  function h(tag, cls, parent, txt) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    if (parent) parent.appendChild(e);
    return e;
  }
  TFO.h = h;
  var HINT_SVG = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3a7 7 0 1 1-6.6 4.7" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><path d="M2.2 3.6l1.3 3.6 3.6-1.2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var TOUCH = !!(window.matchMedia && window.matchMedia("(hover: none) and (pointer: coarse)").matches);
  TFO.TOUCH = TOUCH;
  function addHint(parent, text) {
    var e = h("span", "tfo-hint", parent);
    text = text || "Drag to rotate";
    if (TOUCH) text = text.replace("Drag to rotate", "Swipe sideways to rotate").replace("double-click", "double-tap");
    e.innerHTML = HINT_SVG + "<span>" + text + "</span>";
    e.setAttribute("aria-hidden", "true");
    return e;
  }
  TFO.addHint = addHint;
  function Player(el, opts) {
    this.el = el;
    this.o = Object.assign({ mode: "split", view: "orbit", gt: true, frame: true, panelGT: false, trail: 18, timeline: true,
      speed: 1, autoplay: !REDUCE, controls: { trackers: true, mode: true, view: true, gt: true } }, opts || {});
    this.o.controls = Object.assign({ trackers: true, mode: true, view: true, gt: true }, (opts || {}).controls || {});
    this.t = 0;
    this.ft = 0;
    this.playing = this.o.autoplay;
    this.wipe = 0.5;
    el.classList.add("tfo-player");
    el.innerHTML = '<div class="tfo-loading">Loading tracks…</div>';
    var self = this;
    this.ready = TFO.clip(this.o.clip).then(function (clip) { self.init(clip); return self; }, function (err) {
      el.innerHTML = '<div class="tfo-loading">' + err.message + "</div>";
    });
  }
  Player.prototype.pair = function () {
    var k = this.o.tracker, ps = this.clip.pairs;
    for (var i = 0; i < ps.length; i++) if (ps[i].key === k) return ps[i];
    return ps[0];
  };
  Player.prototype.init = function (clip) {
    if (this.dead) return;
    var self = this, o = this.o, el = this.el;
    this.clip = clip;
    this.th = theme(el);
    el.innerHTML = "";
    var bar = h("div", "tfo-bar", el);
    if (o.controls.trackers && clip.pairs.length > 1) {
      var g = h("div", "tfo-seg tfo-trackers", bar);
      g.setAttribute("role", "group");
      g.setAttribute("aria-label", "Tracker");
      clip.pairs.forEach(function (p) {
        var b = h("button", "tfo-chip", g, p.name);
        b.type = "button";
        b.dataset.key = p.key;
        b.addEventListener("click", function () { self.setTracker(p.key); });
      });
    }
    var right = h("div", "tfo-bar-right", bar);
    if (o.controls.mode) {
      var gm = h("div", "tfo-seg", right);
      (o.modes || [["split", "Side by side"], ["wipe", "Wipe"]]).forEach(function (m) {
        var b = h("button", "tfo-seg-b", gm, m[1]);
        b.type = "button";
        b.dataset.mode = m[0];
        b.addEventListener("click", function () { self.setMode(m[0]); });
      });
    }
    if (o.controls.view) {
      var gv = h("div", "tfo-seg", right);
      [["camera", "Camera"], ["top", "Top"], ["orbit", "3D"]].forEach(function (m) {
        var b = h("button", "tfo-seg-b", gv, m[1]);
        b.type = "button";
        b.dataset.view = m[0];
        b.title = { camera: "Seen from the first camera", top: "Seen from above: image x to the right, depth up", orbit: "Oblique 3D view" }[m[0]];
        b.addEventListener("click", function () { self.setView(m[0] === "orbit" && self.view0 === "drift" ? "drift" : m[0], true); });
      });
    }
    if (o.controls.gt && clip.raw.has_gt) {
      var lab = h("label", "tfo-check", right);
      var cb = h("input", null, lab);
      cb.type = "checkbox";
      cb.checked = o.gt;
      cb.id = "gt-" + clip.id + "-" + Math.random().toString(36).slice(2, 7);
      h("span", null, lab, "Ground truth");
      cb.addEventListener("change", function () { o.gt = cb.checked; self.dirty = true; });
    }
    if (o.controls.gtPanel && clip.raw.has_gt) {
      var lab2 = h("label", "tfo-check", right);
      var cb2 = h("input", null, lab2);
      cb2.type = "checkbox";
      cb2.checked = !!o.panelGT;
      h("span", null, lab2, "GT panel");
      cb2.addEventListener("change", function () { o.panelGT = cb2.checked; self.setMode(o.mode, true); });
    }
    this.stage = h("div", "tfo-stage", el);
    this.cam = new Cam();
    this.view0 = o.view;
    this.timeline = null;
    if (o.timeline) this.buildTimeline();
    this.setMode(o.mode, true);
    this.setTracker(o.tracker || clip.pairs[0].key);
    addActor(this, el);
    if ("ResizeObserver" in window) new ResizeObserver(function () { self.dirty = true; }).observe(this.stage);
    el.tabIndex = el.tabIndex >= 0 ? el.tabIndex : 0;
    el.addEventListener("keydown", function (e) {
      if (e.target !== el) return;
      if (e.key === " ") { e.preventDefault(); self.playing = !self.playing; self.syncPlay(); }
      else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault(); self.playing = false; self.syncPlay();
        self.t = Math.max(0, Math.min(self.clip.T - 1, self.t + (e.key === "ArrowRight" ? 1 : -1))); self.ft = self.t; self.dirty = true;
      }
    });
  };
  Player.prototype.buildTimeline = function () {
    var self = this, el = this.el;
    var tl = h("div", "tfo-time", el);
    var play = h("button", "tfo-play", tl);
    play.type = "button";
    play.setAttribute("aria-label", "Play or pause");
    play.addEventListener("click", function () { self.playing = !self.playing; self.syncPlay(); });
    this.playBtn = play;
    var cv = h("canvas", "tfo-tl", tl);
    cv.setAttribute("aria-label", "Timeline: per-frame APD of the tracker and + Ours; click to seek");
    this.tlc = cv;
    this.tlInfo = h("div", "tfo-tl-info", tl);
    var seeking = false;
    function seek(e) {
      var r = cv.getBoundingClientRect(), x = (e.clientX - r.left - 8) / (r.width - 16);
      self.ft = Math.max(0, Math.min(self.clip.T - 1, x * (self.clip.T - 1)));
      self.t = Math.round(self.ft);
      self.dirty = true;
    }
    cv.addEventListener("pointerdown", function (e) { seeking = true; self.playing = false; self.syncPlay(); seek(e); try { cv.setPointerCapture(e.pointerId); } catch (err) {  } });
    cv.addEventListener("pointermove", function (e) { if (seeking) seek(e); });
    cv.addEventListener("pointerup", function () { seeking = false; });
    this.syncPlay();
  };
  Player.prototype.syncPlay = function () {
    if (!this.playBtn) return;
    this.playBtn.classList.toggle("is-playing", this.playing);
    this.playBtn.innerHTML = this.playing
      ? '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="3" width="3" height="10" rx="0.8"/><rect x="9.5" y="3" width="3" height="10" rx="0.8"/></svg>'
      : '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 2.8v10.4L13 8z"/></svg>';
  };
  Player.prototype.panel = function (cls, title) {
    var f = h("figure", "tfo-panel " + (cls || ""), this.stage);
    var cv = h("canvas", null, f);
    if (cls !== "tfo-frame") addHint(f, "Drag to rotate");
    var cap = h("figcaption", null, f);
    if (title) cap.textContent = title;
    return { fig: f, cv: cv, cap: cap };
  };
  Player.prototype.setMode = function (m, silent) {
    var self = this, o = this.o, clip = this.clip;
    o.mode = m;
    this.stage.innerHTML = "";
    this.stage.dataset.mode = m;
    this.panels = [];
    if (o.frame) {
      this.framePanel = this.panel("tfo-frame", "Input video");
      if (o.frameAspect === "native") this.framePanel.cv.style.aspectRatio = clip.frames.w + " / " + clip.frames.h;
    } else this.framePanel = null;
    if (m === "split") {
      this.panels.push(Object.assign(this.panel("tfo-before"), { key: "before" }));
      this.panels.push(Object.assign(this.panel("tfo-ours"), { key: "ours" }));
      if (o.panelGT && clip.raw.has_gt) this.panels.push(Object.assign(this.panel("tfo-gtp", "Ground truth"), { key: "gt" }));
    } else if (m === "flip") {
      var fp = Object.assign(this.panel("tfo-flip"), { key: "flip" });
      this.panels.push(fp);
      var fb = h("button", "tfo-hold", fp.fig);
      fb.type = "button";
      this.holdBtn = fb;
      var on = function (e) { e.preventDefault(); self.flipBase = true; self.dirty = true; self.updateCaptions(); };
      var off = function () { if (!self.flipBase) return; self.flipBase = false; self.dirty = true; self.updateCaptions(); };
      fb.addEventListener("pointerdown", on);
      fb.addEventListener("pointerup", off);
      fb.addEventListener("pointerleave", off);
      fb.addEventListener("keydown", function (e) { if (e.key === " " || e.key === "Enter") on(e); });
      fb.addEventListener("keyup", off);
      if (o.panelGT && clip.raw.has_gt) this.panels.push(Object.assign(this.panel("tfo-gtp", "Ground truth"), { key: "gt" }));
    } else {
      this.panels.push(Object.assign(this.panel("tfo-wipe"), { key: "wipe" }));
    }
    this.stage.style.setProperty("--n", this.panels.length + (o.frame ? 1 : 0));
    this.panels.forEach(function (p) {
      attachOrbit(p.cv, function () { return self.cam; }, function () { self.dirty = true; self.userView = true; self.swayT = 99; self.el.classList.add("tfo-touched"); self.markView(null); }, {
        claim: p.key === "wipe" ? function (e) { return self.wipeGrab(e, p); } : null,
        onReset: function () { self.setView(self.o.view, true); },
      });
    });
    this.el.querySelectorAll("[data-mode]").forEach(function (b) { b.setAttribute("aria-pressed", String(b.dataset.mode === m)); });
    this.updateCaptions();
    this.dirty = true;
    if (!silent) this.setView(o.view, false);
  };
  Player.prototype.wipeGrab = function (e, p) {
    var self = this, r = p.cv.getBoundingClientRect();
    var x = e.clientX - r.left;
    if (Math.abs(x - this.wipe * r.width) > 22) return false;
    var cv = p.cv;
    function mv(ev) { self.wipe = Math.max(0.02, Math.min(0.98, (ev.clientX - r.left) / r.width)); self.dirty = true; }
    function up() { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); cv.classList.remove("tfo-grabbing"); }
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
    cv.classList.add("tfo-grabbing");
    return true;
  };
  Player.prototype.setTracker = function (k) {
    this.o.tracker = k;
    var p = this.pair();
    this.el.querySelectorAll(".tfo-chip").forEach(function (b) { b.setAttribute("aria-pressed", String(b.dataset.key === p.key)); });
    this.updateCaptions();
    if (!this.viewSet) this.setView(this.o.view, false);
    this.dirty = true;
    if (this.onTracker) this.onTracker(p);
  };
  Player.prototype.names = function () {
    var p = this.pair(), L = this.o.labels || {};
    return { before: L.before || p.name, ours: L.ours || p.name + " + Ours" };
  };
  Player.prototype.updateCaptions = function () {
    if (!this.panels || !this.clip) return;
    var p = this.pair(), n = this.names();
    var apd = function (v) { return v == null ? "" : '<span class="tfo-apd">APD ' + v.toFixed(1) + "</span>"; };
    var gain = p.apd ? '<span class="tfo-gain">+' + (p.apd[1] - p.apd[0]).toFixed(1) + "</span>" : "";
    this.panels.forEach(function (q) {
      if (q.key === "before") q.cap.innerHTML = '<span class="tfo-name">' + n.before + "</span>" + apd(p.apd && p.apd[0]);
      else if (q.key === "ours") q.cap.innerHTML = '<span class="tfo-name tfo-ours-name">' + n.ours + "</span>" + apd(p.apd && p.apd[1]) + gain;
      else if (q.key === "flip") {
        var sb = this.flipBase;
        q.cap.innerHTML = sb ? '<span class="tfo-name">' + n.before + "</span>" + apd(p.apd && p.apd[0])
          : '<span class="tfo-name tfo-ours-name">' + n.ours + "</span>" + apd(p.apd && p.apd[1]) + gain;
        if (this.holdBtn) this.holdBtn.textContent = "Hold to see " + n.before;
        q.fig.classList.toggle("is-base", !!sb);
      } else if (q.key === "wipe") {
        q.cap.innerHTML = '<span class="tfo-name">◀ ' + n.before + "</span>" + apd(p.apd && p.apd[0]) +
          '<span class="tfo-sep"></span><span class="tfo-name tfo-ours-name">' + n.ours + " ▶</span>" + apd(p.apd && p.apd[1]);
      }
    }, this);
    if (this.o.onCaption) this.o.onCaption(p);
  };
  Player.prototype.markView = function (v) {
    this.el.querySelectorAll("[data-view]").forEach(function (b) { b.setAttribute("aria-pressed", String(b.dataset.view === v)); });
  };
  function fitDistance(clip, pr, W, H) {
    var ref = clip.pos.gt || clip.pos[clip.pairs[0].ours], n = clip.T * clip.N, step = Math.max(1, Math.floor(n / 2500));
    var cam = new Cam(pr), q = [0, 0, 0];
    for (var it = 0; it < 5; it++) {
      cam.set({ d: pr.d });
      var ms = [];
      for (var i = 0; i < n; i += step) {
        var j = 3 * i;
        if (isNaN(ref[j])) continue;
        if (!cam.proj(ref[j], ref[j + 1], ref[j + 2], W, H, q)) { ms.push(9); continue; }
        ms.push(Math.max(Math.abs(q[0] - W / 2) / (W / 2), Math.abs(q[1] - H / 2) / (H / 2)));
      }
      if (!ms.length) break;
      ms.sort(function (a, b) { return a - b; });
      var m = ms[Math.floor(ms.length * 0.98)];
      if (Math.abs(m - 0.88) < 0.03) break;
      pr.d *= Math.min(3, Math.max(0.4, m / 0.88));
    }
    return pr;
  }
  Player.prototype.setView = function (v, animate) {
    if (!this.panels || !this.panels.length) return;
    this.o.view = v;
    this.viewSet = true;
    var cv = this.panels[0].cv, asp = (cv.clientWidth || 4) / (cv.clientHeight || 3);
    var pr = presets(this.clip, asp)[v];
    if (v === "top" || v === "orbit" || v === "drift") pr = fitDistance(this.clip, Object.assign({}, pr), cv.clientWidth || 400, cv.clientHeight || 300);
    if (v !== "camera" && v !== "top" && this.o.follow !== false) pr = Object.assign({}, pr, { c: this.clip.follow[this.t] });
    if (animate && !REDUCE) { this.anim = { a: this.cam.copy(), b: pr, w: 0 }; }
    else { this.cam.set(pr); this.cam.panx = this.cam.pany = 0; }
    this.cam.panx = 0; this.cam.pany = 0;
    this.markView(v === "drift" ? "orbit" : v);
    this.dirty = true;
  };
  Player.prototype.step = function (dt) {
    if (!this.clip) return;
    if (this.anim) {
      this.anim.w = Math.min(1, this.anim.w + dt * 2.2);
      var w = this.anim.w, e = w < 0.5 ? 2 * w * w : 1 - Math.pow(-2 * w + 2, 2) / 2;
      this.cam.set(lerpCam(this.anim.a, this.anim.b, e));
      if (this.anim.w >= 1) this.anim = null;
      this.dirty = true;
    }
    if (!REDUCE && this.o.sway !== false && !this.anim && (this.swayT || 0) < 3.2) {
      if (this.swayT === undefined) { this.swayT = 0; this.swayBase = this.cam.yaw; }
      this.swayT += dt;
      var sw = Math.min(1, this.swayT / 3.2);
      this.cam.yaw = this.swayBase + 14 * Math.sin(sw * Math.PI * 2) * (1 - sw);
      this.cam.update();
      this.dirty = true;
    }
    if (this.o.follow !== false && this.o.view !== "camera" && this.o.view !== "top" && !this.anim) {
      var fc = this.clip.follow[this.t], cc = this.cam.c, a = Math.min(1, dt * 3), moved = false;
      for (var k = 0; k < 3; k++) { var dd = (fc[k] - cc[k]) * a; if (Math.abs(dd) > 1e-5) { cc[k] += dd; moved = true; } }
      if (moved) this.dirty = true;
    }
    if (this.playing) {
      this.ft += dt * this.clip.fps * 0.5 * this.o.speed;
      if (this.ft > this.clip.T - 1 + 6) this.ft = 0;
      var nt = Math.min(this.clip.T - 1, Math.floor(this.ft));
      if (nt !== this.t) { this.t = nt; this.dirty = true; }
    }
    if (this.dirty) { this.dirty = false; this.draw(); }
  };
  Player.prototype.draw = function () {
    if (this.thv !== themeVer) { this.th = theme(this.el); this.thv = themeVer; }
    var self = this, clip = this.clip, t = this.t, o = this.o, th = this.th, p = this.pair();
    var trail = o.trail;
    this.panels.forEach(function (q) {
      var f = fitCanvas(q.cv), ctx = f.ctx, W = f.W, H = f.H;
      ctx.fillStyle = th.bg;
      ctx.fillRect(0, 0, W, H);
      drawGrid(ctx, self.cam, W, H, clip.center, clip.radius, clip.floorY, th.grid);
      var C = camAt(clip, t);
      drawFrustum(ctx, self.cam, W, H, C.R, C.t, clip.radius * 0.12, th.cam, 1.1, 0.7);
      var showGT = o.gt && clip.raw.has_gt && clip.pos.gt;
      if (q.key === "wipe") {
        var xw = self.wipe * W;
        [[p.before, 0, xw], [p.ours, xw, W]].forEach(function (s) {
          ctx.save();
          ctx.beginPath(); ctx.rect(s[1], 0, s[2] - s[1], H); ctx.clip();
          if (showGT) drawTracks(ctx, self.cam, W, H, clip, "gt", t, { trail: trail, ghost: true }, th);
          var rr = drawTracks(ctx, self.cam, W, H, clip, s[0], t, { trail: trail }, th);
          if (s[1] === 0) offNote(ctx, W, H, rr, th, 0);
          ctx.restore();
        });
        ctx.strokeStyle = th.ink;
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(xw, 0); ctx.lineTo(xw, H); ctx.stroke();
        ctx.fillStyle = th.bg;
        ctx.beginPath(); ctx.arc(xw, H / 2, 13, 0, 6.2832); ctx.fill(); ctx.stroke();
        ctx.fillStyle = th.ink;
        ctx.beginPath(); ctx.moveTo(xw - 4, H / 2 - 5); ctx.lineTo(xw - 9, H / 2); ctx.lineTo(xw - 4, H / 2 + 5);
        ctx.moveTo(xw + 4, H / 2 - 5); ctx.lineTo(xw + 9, H / 2); ctx.lineTo(xw + 4, H / 2 + 5); ctx.fill();
      } else {
        var key = q.key === "before" ? p.before : q.key === "ours" ? p.ours : q.key === "flip" ? (self.flipBase ? p.before : p.ours) : "gt";
        if (showGT && key !== "gt") drawTracks(ctx, self.cam, W, H, clip, "gt", t, { trail: trail, ghost: true }, th);
        offNote(ctx, W, H, drawTracks(ctx, self.cam, W, H, clip, key, t, { trail: trail }, th), th, 0);
      }
    });
    if (this.framePanel) this.drawFrame();
    if (this.tlc) this.drawTimeline();
    if (this.o.onFrame) this.o.onFrame(t, p);
  };
  Player.prototype.drawFrame = function () {
    var clip = this.clip, t = this.t, f = fitCanvas(this.framePanel.cv), ctx = f.ctx, W = f.W, H = f.H, fr = clip.frames;
    var s = Math.min(W / fr.w, H / fr.h), w = fr.w * s, hh = fr.h * s, x0 = (W - w) / 2, y0 = (H - hh) / 2;
    ctx.fillStyle = this.th.bg;
    ctx.fillRect(0, 0, W, H);
    drawSprite(ctx, clip, t, x0, y0, w, hh);
    var n = clip.raw.n_hi, U = clip.uv, L = 10, i, k, VV = clip.vis[this.pair().ours] || clip.vis.gt, N = clip.N;
    var inside = function (u, v) { return u >= 0 && u <= 1 && v >= 0 && v <= 1; };
    ctx.lineCap = "round";
    for (i = 0; i < n; i++) {
      ctx.strokeStyle = rgba(clip.rgb[i], 0.95);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      var started = false;
      for (k = Math.max(0, t - L); k <= t; k++) {
        var j = (k * n + i) * 2, u = U[j], v = U[j + 1];
        if (isNaN(u) || !inside(u, v) || (VV && !VV[k * N + i])) { started = false; continue; }
        var X = x0 + u * w, Y = y0 + v * hh;
        if (started) ctx.lineTo(X, Y); else ctx.moveTo(X, Y);
        started = true;
      }
      ctx.stroke();
      var jj = (t * n + i) * 2;
      if (!isNaN(U[jj]) && inside(U[jj], U[jj + 1]) && (!VV || VV[t * N + i])) {
        ctx.fillStyle = "#fff";
        ctx.beginPath(); ctx.arc(x0 + U[jj] * w, y0 + U[jj + 1] * hh, 3.4, 0, 6.2832); ctx.fill();
        ctx.fillStyle = rgba(clip.rgb[i], 1);
        ctx.beginPath(); ctx.arc(x0 + U[jj] * w, y0 + U[jj + 1] * hh, 2.3, 0, 6.2832); ctx.fill();
      }
    }
  };
  Player.prototype.drawTimeline = function () {
    var clip = this.clip, p = this.pair(), th = this.th, f = fitCanvas(this.tlc), ctx = f.ctx, W = f.W, H = f.H;
    var T = clip.T, pad = 8, x = function (k) { return pad + ((W - 2 * pad) * k) / Math.max(1, T - 1); };
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = th.grid;
    ctx.fillRect(pad, H - 1, W - 2 * pad, 1);
    if (p.apd_t) {
      var y = function (v) { return H - 3 - ((H - 8) * v) / 100; };
      [[p.apd_t[0], th.base, 1.3], [p.apd_t[1], th.ours, 2]].forEach(function (s, si) {
        ctx.strokeStyle = s[1];
        ctx.lineWidth = s[2];
        ctx.beginPath();
        var st = false;
        for (var k = 0; k < T; k++) {
          var v = s[0][k];
          if (v == null) { st = false; continue; }
          if (st) ctx.lineTo(x(k), y(v)); else ctx.moveTo(x(k), y(v));
          st = true;
        }
        ctx.stroke();
        if (si === 1) {
          ctx.globalAlpha = 0.12;
          ctx.fillStyle = th.ours;
          var k0 = 0;
          while (k0 < T) {
            while (k0 < T && (p.apd_t[0][k0] == null || p.apd_t[1][k0] == null)) k0++;
            var k1 = k0;
            while (k1 < T && p.apd_t[0][k1] != null && p.apd_t[1][k1] != null) k1++;
            if (k1 - k0 > 1) {
              ctx.beginPath();
              for (k = k0; k < k1; k++) ctx.lineTo(x(k), y(p.apd_t[1][k]));
              for (k = k1 - 1; k >= k0; k--) ctx.lineTo(x(k), y(p.apd_t[0][k]));
              ctx.closePath();
              ctx.fill();
            }
            k0 = k1;
          }
          ctx.globalAlpha = 1;
        }
      });
    } else {
      ctx.fillStyle = th.grid;
      ctx.fillRect(pad, H / 2 - 1, W - 2 * pad, 2);
    }
    var xt = x(this.t);
    ctx.fillStyle = th.ink;
    ctx.fillRect(xt - 1, 0, 2, H);
    var txt = "frame " + (this.t + 1) + " / " + T;
    if (p.apd_t && p.apd_t[0][this.t] != null) {
      this.tlInfo.innerHTML = txt + ' · APD this frame <span class="tfo-b">' + p.apd_t[0][this.t].toFixed(0) +
        '</span> → <span class="tfo-o">' + p.apd_t[1][this.t].toFixed(0) + "</span>";
    } else this.tlInfo.textContent = txt;
  };
  Player.prototype.destroy = function () { this.dead = true; this.el.innerHTML = ""; this.el.classList.remove("tfo-player"); };
  TFO.Player = Player;
  var STAGES = ["input", "fusion", "split", "ransac", "anchor", "depth2d", "output"];
  TFO.STAGES = STAGES;
  function MethodAnim(el, opts) {
    this.el = el;
    this.o = Object.assign({ inset: true, autoplay: !REDUCE, hold: 4.2, loop: true, labels: true }, opts || {});
    this.x = 0;
    this.xTarget = 0;
    this.ft = 0;
    this.auto = this.o.autoplay;
    this.holdT = 0;
    el.classList.add("tfo-method");
    el.innerHTML = '<div class="tfo-loading">Loading the method animation…</div>';
    var self = this;
    this.ready = TFO.method(this.o.sample).then(function (m) { self.init(m); return self; }, function (err) {
      el.innerHTML = '<div class="tfo-loading">' + err.message + "</div>";
    });
  }
  MethodAnim.prototype.init = function (m) {
    var self = this, el = this.el;
    this.m = m;
    this.th = theme(el);
    el.innerHTML = "";
    this.cv = h("canvas", "tfo-m-main", el);
    this.cv.setAttribute("aria-label", "Animated method overview: 3D tracks of an in-the-wild video moving through the refinement steps");
    if (this.o.inset) {
      this.insetFig = h("figure", "tfo-m-inset", el);
      this.icv = h("canvas", null, this.insetFig);
      h("figcaption", null, this.insetFig, "input video, 2D tracks");
    }
    this.hud = h("div", "tfo-m-hud", el);
    if (this.o.compare !== false) {
      this.cmpFig = h("figure", "tfo-m-inset tfo-m-cmp", el);
      this.cmpCv = h("canvas", null, this.cmpFig);
      h("figcaption", null, this.cmpFig, "input 3D tracks, same view");
      this.cmpFig.style.visibility = "hidden";
    }
    addHint(el, "Drag to rotate · double-click to reset");
    this.cam = new Cam();
    this.prepare();
    this.view = this.viewFor(0);
    this.cam.set(this.view);
    attachOrbit(this.cv, function () { return self.cam; }, function () { self.userCam = true; self.dirty = true; el.classList.add("tfo-touched"); },
      { onStart: function () { self.userCam = true; }, onReset: function () { self.userCam = false; } });
    addActor(this, el);
    if (this.onReady) this.onReady();
  };
  MethodAnim.prototype.prepare = function () {
    var m = this.m, T = m.T, N = m.N, i, t, self0 = this;
    this.statics = [];
    this.persons = [];
    this.others = [];
    for (i = 0; i < N; i++) (m.kind[i] === 0 ? this.statics : m.kind[i] === 2 ? this.persons : this.others).push(i);
    var cx = 0, cy = 0, cz = 0, n = 0, tmp = [0, 0, 0];
    for (i = 0; i < N; i += 3) for (t = 0; t < T; t += 8) {
      if (!this.worldOf("final", i, t, m.s, tmp)) continue;
      cx += tmp[0]; cy += tmp[1]; cz += tmp[2]; n++;
    }
    this.center = [cx / n, cy / n, cz / n];
    var ds = [];
    for (i = 0; i < N; i += 2) for (t = 0; t < T; t += 10) {
      if (!this.worldOf("final", i, t, m.s, tmp)) continue;
      ds.push(Math.hypot(tmp[0] - this.center[0], tmp[1] - this.center[1], tmp[2] - this.center[2]));
    }
    ds.sort(function (a, b) { return a - b; });
    this.radius = ds[Math.floor(ds.length * 0.8)] || 1.6;
    var pc = [0, 0, 0], pts = []; n = 0;
    for (i = 0; i < this.persons.length; i++) {
      if (!this.worldOf("final", this.persons[i], m.tf, m.s, tmp)) continue;
      pc[0] += tmp[0]; pc[1] += tmp[1]; pc[2] += tmp[2]; n++; pts.push(tmp.slice());
    }
    this.personC = pc.map(function (v) { return v / Math.max(1, n); });
    var dp = pts.map(function (q) { return Math.hypot(q[0] - pc[0] / n, q[1] - pc[1] / n, q[2] - pc[2] / n); }).sort(function (a, b) { return a - b; });
    this.personR = dp[Math.floor(dp.length * 0.8)] || 0.3;
    var best = -1, bi = this.persons[0], TF = m.tf;
    for (i = 0; i < this.persons.length; i++) {
      var r = this.persons[i], zs = [];
      for (var c = 0; c < 4; c++) { var z = m.candZ[(c * m.np + r) * T + TF]; if (!isNaN(z)) zs.push(z); }
      if (zs.length < 4 || !m.vis[r * T + TF]) continue;
      var spread = Math.log(Math.max.apply(null, zs) / Math.min.apply(null, zs));
      if (spread > best && spread < 0.25) { best = spread; bi = r; }
    }
    this.focus = bi;
    var fw = [0, 0, 0];
    this.focusW = this.worldOf("fused", bi, TF, 1, fw) ? fw : null;
    this.focusZ = m.pos.fused[(bi * T + TF) * 3 + 2];
    this.pcView = this.personC.slice();
    this.wideC = [0, 1, 2].map(function (k) { return 0.5 * (self0.center[k] + self0.personC[k]); });
    var lam = m.raw.lam || [], bestL = -1;
    this.t5 = TF;
    for (t = 0; t < T; t++) { if (lam[t] != null && Math.abs(lam[t] - 1) > bestL) { bestL = Math.abs(lam[t] - 1); this.t5 = t; } }
    var self = this;
    this.camC = function (t, s) { var c = m.cams, j = t * 12; return [s * c[j + 9], s * c[j + 10], s * c[j + 11]]; };
    function perpYaw(dx, dz, pref) {
      var b = (Math.atan2(-dz, dx) * 180) / Math.PI, best = b, bd = 1e9;
      [b, b + 180, b - 180].forEach(function (y) { var d = Math.abs(((y - pref + 540) % 360) - 180); if (d < bd) { bd = d; best = y; } });
      return best;
    }
    var c0 = this.camC(TF, 1);
    this.fusYaw = this.focusW ? perpYaw(this.focusW[0] - c0[0], this.focusW[2] - c0[2], -60) : -78;
    var c1 = this.camC(TF, m.s);
    this.d2dYaw = perpYaw(this.personC[0] - c1[0], this.personC[2] - c1[2], -60);
    var pa = [0, 0, 0], pb = [0, 0, 0], na = 0, nb = 0;
    for (i = 0; i < this.persons.length; i++) {
      if (this.worldOf("final", this.persons[i], 0, m.s, tmp) && m.vis[this.persons[i] * T]) { pa[0] += tmp[0]; pa[2] += tmp[2]; na++; }
      if (this.worldOf("final", this.persons[i], T - 1, m.s, tmp) && m.vis[this.persons[i] * T + T - 1]) { pb[0] += tmp[0]; pb[2] += tmp[2]; nb++; }
    }
    var mdx = pb[0] / Math.max(nb, 1) - pa[0] / Math.max(na, 1), mdz = pb[2] / Math.max(nb, 1) - pa[2] / Math.max(na, 1);
    this.closeYaw = Math.hypot(mdx, mdz) > 0.2 * this.personR ? perpYaw(mdx, mdz, -45) : -55;
    m.hyps.forEach(function (hy) {
      hy.cen = new Float32Array(T * 3).fill(NaN);
      hy.rad = new Float32Array(T).fill(NaN);
      for (var k = 0; k < T; k++) {
        var sx = 0, sy = 0, sz = 0, cnt = 0, q;
        for (q = 0; q < m.np; q++) { var j = (q * T + k) * 3; if (isNaN(hy.pos[j])) continue; sx += hy.pos[j]; sy += hy.pos[j + 1]; sz += hy.pos[j + 2]; cnt++; }
        if (cnt < 5) continue;
        sx /= cnt; sy /= cnt; sz /= cnt;
        var dd = [];
        for (q = 0; q < m.np; q++) { var jj = (q * T + k) * 3; if (!isNaN(hy.pos[jj])) dd.push(Math.hypot(hy.pos[jj] - sx, hy.pos[jj + 1] - sy, hy.pos[jj + 2] - sz)); }
        dd.sort(function (a, b) { return a - b; });
        hy.cen[k * 3] = sx; hy.cen[k * 3 + 1] = sy; hy.cen[k * 3 + 2] = sz;
        hy.rad[k] = dd[Math.floor(dd.length * 0.7)];
      }
    });
  };
  MethodAnim.prototype.camOf = function (key, i, t, out) {
    var m = this.m, P = key === "hyp" ? null : m.pos[key], j = (i * m.T + t) * 3;
    if (isNaN(P[j])) return false;
    out[0] = P[j]; out[1] = P[j + 1]; out[2] = P[j + 2];
    return true;
  };
  MethodAnim.prototype.toWorld = function (t, s, X, out) {
    var c = this.m.cams, j = t * 12;
    var x = c[j] * X[0] + c[j + 1] * X[1] + c[j + 2] * X[2] + s * c[j + 9];
    var y = c[j + 3] * X[0] + c[j + 4] * X[1] + c[j + 5] * X[2] + s * c[j + 10];
    var z = c[j + 6] * X[0] + c[j + 7] * X[1] + c[j + 8] * X[2] + s * c[j + 11];
    out[0] = x; out[1] = y; out[2] = z;
    return out;
  };
  MethodAnim.prototype.worldOf = function (key, i, t, s, out) {
    if (!this.camOf(key, i, t, out)) return false;
    this.toWorld(t, s, out, out);
    return true;
  };
  function sm(w) { w = Math.max(0, Math.min(1, w)); return w * w * (3 - 2 * w); }
  function seg(x, a, b) { return sm((x - a) / (b - a)); }
  var DUR = [4.5, 7, 3.5, 9.5, 6.5, 5, 6.5];
  MethodAnim.prototype.weights = function (x) {
    return {
      cand: seg(x, 1.12, 1.24) * (1 - seg(x, 1.8, 1.9)),
      merge: seg(x, 1.3, 1.5),
      fuse: seg(x, 1.5, 1.78),
      rays1: seg(x, 1.42, 1.52) * (1 - seg(x, 1.8, 1.9)),
      split: seg(x, 2.1, 2.5),
      hyp: x >= 3.08 && x < 4 ? Math.min(7, Math.floor(((x - 3.08) / 0.62) * 8)) : -1,
      ransac: x >= 3.05 && x < 4 ? 1 - seg(x, 3.9, 3.99) : 0,
      tube: seg(x, 3.74, 3.92),
      anchor: seg(x, 4.25, 4.75),
      rays5: seg(x, 5.12, 5.22) * (1 - seg(x, 5.8, 5.9)),
      d2d: seg(x, 5.3, 5.7),
    };
  };
  MethodAnim.prototype.stateCam = function (i, t, W, out) {
    var m = this.m, T = m.T, kind = m.kind[i], j = (i * T + t) * 3;
    var A = m.pos.native, F = m.pos.fused, U = m.pos.tube, O = m.pos.final;
    if (isNaN(A[j]) || isNaN(F[j]) || isNaN(O[j])) return false;
    var w1 = W.fuse;
    var px = A[j] + (F[j] - A[j]) * w1, py = A[j + 1] + (F[j + 1] - A[j + 1]) * w1, pz = A[j + 2] + (F[j + 2] - A[j + 2]) * w1;
    if (kind === 2) {
      if (!isNaN(U[j])) { px += (U[j] - px) * W.tube; py += (U[j + 1] - py) * W.tube; pz += (U[j + 2] - pz) * W.tube; }
      px += (O[j] - px) * W.d2d; py += (O[j + 1] - py) * W.d2d; pz += (O[j + 2] - pz) * W.d2d;
    } else if (kind === 0) {
      px += (O[j] - px) * W.anchor; py += (O[j + 1] - py) * W.anchor; pz += (O[j + 2] - pz) * W.anchor;
    } else {
      px += (O[j] - px) * W.tube; py += (O[j + 1] - py) * W.tube; pz += (O[j + 2] - pz) * W.tube;
    }
    out[0] = px; out[1] = py; out[2] = pz;
    return true;
  };
  MethodAnim.prototype.scaleAt = function (W) { return 1 + (this.m.s - 1) * W.anchor; };
  MethodAnim.prototype.viewFor = function (x) {
    var v = this.viewFor0(x), asp = this.aspect || 1.6;
    if (asp < 1.5) v.d *= Math.pow(1.5 / asp, 0.75);
    return v;
  };
  MethodAnim.prototype.viewFor0 = function (x) {
    var c = this.center, pc = this.pcView || this.personC, fz = this.focusW || pc, r = this.radius, rp = this.personR;
    var zf = this.focusZ || 2;
    var V = {
      wide: { c: [0.5 * (c[0] + pc[0]), 0.5 * (c[1] + pc[1]), 0.5 * (c[2] + pc[2])], yaw: -38, pitch: 30, d: 2.4 * r, fov: 38 },
      close: { c: pc, yaw: this.closeYaw, pitch: 16, d: Math.max(0.7 * r, Math.min(1.4 * r, 8 * rp)), fov: 38 },
      top: { c: c, yaw: -20, pitch: 62, d: 2.8 * r, fov: 38 },
      fus: { c: fz, yaw: this.fusYaw, pitch: 10, d: 0.55 * zf, fov: 38 },
      d2d: { c: pc, yaw: this.d2dYaw, pitch: 10, d: Math.max(0.5 * r, Math.min(1.2 * r, 6 * rp)), fov: 38 },
    };
    var keys = [[0, "wide"], [1.0, "wide"], [1.16, "fus"], [1.8, "fus"], [1.96, "wide"], [2.74, "wide"], [3.0, "close"],
      [3.94, "close"], [4.16, "top"], [4.84, "top"], [5.08, "d2d"], [5.88, "d2d"], [6.12, "wide"], [7, "wide"]];
    for (var k = 0; k < keys.length - 1; k++) {
      if (x < keys[k + 1][0]) {
        var a = V[keys[k][1]], b = V[keys[k + 1][1]];
        if (a === b) return Object.assign({}, a);
        return lerpCam(a, b, sm((x - keys[k][0]) / (keys[k + 1][0] - keys[k][0])));
      }
    }
    return Object.assign({}, V.wide);
  };
  MethodAnim.prototype.setStage = function (k) {
    this.x = Math.max(0, Math.min(6, k));
    if (!this.auto) { this.stepping = true; this.stopAt = this.x + 0.995; }
    this.dirty = true;
  };
  MethodAnim.prototype.setX = function (x) { this.x = Math.max(0, Math.min(6.995, x)); this.auto = false; this.stepping = false; this.dirty = true; };
  MethodAnim.prototype.play = function () { this.auto = true; this.stepping = false; if (this.x >= 6.99) this.x = 0; };
  MethodAnim.prototype.pause = function () { this.auto = false; this.stepping = false; };
  MethodAnim.prototype.stage = function () { return Math.max(0, Math.min(6, Math.floor(this.x))); };
  MethodAnim.prototype.progress = function () { return this.x - this.stage(); };
  MethodAnim.prototype.step = function (dt) {
    if (!this.m) return;
    var m = this.m;
    this.ft += dt * m.fps * 0.75;
    if (this.ft >= m.T) this.ft -= m.T;
    if (this.auto || this.stepping) {
      this.x += (dt * (this.o.speed || 1)) / DUR[this.stage()];
      if (this.stepping && this.x >= this.stopAt) { this.x = this.stopAt; this.stepping = false; }
      if (this.x >= 7) { if (this.o.loop && this.auto) this.x = 0; else { this.x = 6.995; this.auto = false; } }
    }
    var k = this.stage();
    if (k !== this.lastStage) { this.lastStage = k; if (this.onStage) this.onStage(k); }
    if (!this.userCam) this.cam.set(this.viewFor(this.x));
    this.draw();
  };
  MethodAnim.prototype.draw = function (aux) {
    if (this.thv !== themeVer) { this.th = theme(this.el); this.thv = themeVer; }
    var m = this.m, th = this.th, f = fitCanvas(aux ? aux.cv : this.cv), ctx = f.ctx, W = f.W, H = f.H, cam = this.cam;
    if (!aux) this.aspect = W / Math.max(1, H);
    var x = aux ? aux.x : this.x, T = m.T, N = m.N, Wt = this.weights(x), s = this.scaleAt(Wt), i, k;
    if (!aux && x >= 1 && x < 2) this.ft = m.tf;
    if (!aux && x >= 5 && x < 6) this.ft = this.t5;
    var t = aux ? aux.t : Math.floor(this.ft);
    var tmp = [0, 0, 0], w = [0, 0, 0], q = [0, 0, 0], q2 = [0, 0, 0];
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, W, H);
    drawGrid(ctx, cam, W, H, this.center, 1.4 * this.radius, this.center[1] + 0.55 * this.radius, th.grid);
    ctx.strokeStyle = th.cam;
    ctx.globalAlpha = 0.6;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    var started = false;
    for (k = 0; k < T; k++) {
      var c = m.cams, j = k * 12;
      if (cam.proj(s * c[j + 9], s * c[j + 10], s * c[j + 11], W, H, q)) {
        if (started) ctx.lineTo(q[0], q[1]); else ctx.moveTo(q[0], q[1]);
        started = true;
      }
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
    var cj = t * 12, R = [m.cams[cj], m.cams[cj + 1], m.cams[cj + 2], m.cams[cj + 3], m.cams[cj + 4], m.cams[cj + 5], m.cams[cj + 6], m.cams[cj + 7], m.cams[cj + 8]];
    var Cw = [s * m.cams[cj + 9], s * m.cams[cj + 10], s * m.cams[cj + 11]];
    drawFrustum(ctx, cam, W, H, R, Cw, 0.13 * this.radius, th.cam, 1.4, 0.9);
    var wSplit = Wt.split, stat = hexRgb(toHex(th.stat)), dyn = hexRgb(toHex(th.dyn));
    var oth = [Math.round(dyn[0] * 0.6 + 255 * 0.4), Math.round(dyn[1] * 0.6 + 255 * 0.4), Math.round(dyn[2] * 0.6 + 255 * 0.4)];
    var neutral = [150, 140, 126];
    function colOf(i2) {
      var base = m.rgb[i2], kd = m.kind[i2], tgt = kd === 0 ? stat : kd === 2 ? dyn : oth;
      var b0 = [0.55 * base[0] + 0.45 * neutral[0], 0.55 * base[1] + 0.45 * neutral[1], 0.55 * base[2] + 0.45 * neutral[2]];
      return [Math.round(b0[0] + (tgt[0] - b0[0]) * wSplit), Math.round(b0[1] + (tgt[1] - b0[1]) * wSplit), Math.round(b0[2] + (tgt[2] - b0[2]) * wSplit)];
    }
    var smearA = 0.16 * (1 - 0.65 * Wt.anchor);
    for (var n = 0; n < this.statics.length; n++) {
      i = this.statics[n];
      var col = colOf(i);
      ctx.fillStyle = rgba(col, smearA);
      for (k = n % 3; k < T; k += 3) {
        if (!m.vis[i * T + k]) continue;
        if (!this.stateCam(i, k, Wt, w)) continue;
        this.toWorld(k, s, w, w);
        if (cam.proj(w[0], w[1], w[2], W, H, q)) ctx.fillRect(q[0] - 0.8, q[1] - 0.8, 1.6, 1.6);
      }
    }
    var rayA = Wt.rays1 * 0.22 + Wt.rays5 * 0.3;
    if (rayA > 0.01 && cam.proj(Cw[0], Cw[1], Cw[2], W, H, q2)) {
      ctx.lineWidth = 0.7;
      var list = x < 3 ? this.allIdx() : this.persons;
      for (n = 0; n < list.length; n += x < 3 ? 17 : 12) {
        i = list[n];
        if (!m.vis[i * T + t] || !this.stateCam(i, t, Wt, w)) continue;
        this.toWorld(t, s, w, w);
        if (!cam.proj(w[0], w[1], w[2], W, H, q)) continue;
        ctx.strokeStyle = rgba(colOf(i), rayA);
        ctx.beginPath(); ctx.moveTo(q2[0], q2[1]); ctx.lineTo(q[0], q[1]); ctx.stroke();
      }
    }
    var hk = Wt.hyp, hyp = hk >= 0 ? m.hyps[hk] : null;
    var ransacA = hyp ? Wt.ransac : 0;
    if (hyp && ransacA > 0.01) {
      var isBest = hk === m.hyps.length - 1, k0 = Math.max(0, t - 30), k1 = Math.min(T - 1, t + 30), cen = [0, 0, 0], ctr = [];
      for (k = k0; k <= k1; k++) {
        if (isNaN(hyp.cen[k * 3])) { ctr.push(null); continue; }
        cen[0] = hyp.cen[k * 3]; cen[1] = hyp.cen[k * 3 + 1]; cen[2] = hyp.cen[k * 3 + 2];
        this.toWorld(k, s, cen, w);
        if (!cam.proj(w[0], w[1], w[2], W, H, q)) { ctr.push(null); continue; }
        ctr.push([q[0], q[1], hyp.rad[k] * cam.scaleAt(q[2], H), k]);
      }
      ctx.fillStyle = rgba(dyn, (isBest ? 0.05 : 0.03) * ransacA);
      ctr.forEach(function (e) { if (e) { ctx.beginPath(); ctx.arc(e[0], e[1], e[2], 0, 6.2832); ctx.fill(); } });
      ctx.strokeStyle = rgba(dyn, (isBest ? 0.55 : 0.35) * ransacA);
      ctx.lineWidth = 1;
      ctr.forEach(function (e) { if (e && (e[3] % 6 === 0)) { ctx.beginPath(); ctx.arc(e[0], e[1], e[2], 0, 6.2832); ctx.stroke(); } });
      ctx.strokeStyle = rgba(dyn, 0.9 * ransacA);
      ctx.lineWidth = isBest ? 2.4 : 1.6;
      ctx.beginPath();
      started = false;
      ctr.forEach(function (e) { if (!e) { started = false; return; } if (started) ctx.lineTo(e[0], e[1]); else ctx.moveTo(e[0], e[1]); started = true; });
      ctx.stroke();
      var now = ctr[t - k0];
      if (now) {
        ctx.strokeStyle = rgba(dyn, ransacA);
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(now[0], now[1], now[2], 0, 6.2832); ctx.stroke();
      }
    }
    var drawList = this.allIdx(), order = [], xs = [], ys = [], zs = [];
    for (n = 0; n < drawList.length; n++) {
      i = drawList[n];
      if (!m.vis[i * T + t]) continue;
      if (!this.stateCam(i, t, Wt, w)) continue;
      this.toWorld(t, s, w, w);
      if (!cam.proj(w[0], w[1], w[2], W, H, q)) continue;
      order.push(i); xs[i] = q[0]; ys[i] = q[1]; zs[i] = q[2];
    }
    order.sort(function (a, b) { return zs[b] - zs[a]; });
    var pl = [0, 0, 0], npl = 0;
    for (n = 0; n < this.persons.length; n++) {
      i = this.persons[n];
      if (!m.vis[i * T + t] || !this.stateCam(i, t, Wt, w)) continue;
      this.toWorld(t, s, w, w);
      pl[0] += w[0]; pl[1] += w[1]; pl[2] += w[2]; npl++;
    }
    if (npl && !aux) {
      for (k = 0; k < 3; k++) this.pcView[k] += (pl[k] / npl - this.pcView[k]) * 0.12;
    }
    var d2a = seg(x, 5.12, 5.25) * (1 - seg(x, 5.86, 5.96));
    if (d2a > 0.01 && npl) {
      var g0 = [0, 0, 0], ng = 0, U = m.pos.tube, Cc = this.camC(t, s);
      ctx.strokeStyle = rgba([120, 118, 112], 0.7 * d2a);
      ctx.lineWidth = 1;
      for (n = 0; n < this.persons.length; n++) {
        i = this.persons[n];
        var jt = (i * T + t) * 3;
        if (!m.vis[i * T + t] || isNaN(U[jt])) continue;
        this.toWorld(t, s, [U[jt], U[jt + 1], U[jt + 2]], w);
        g0[0] += w[0]; g0[1] += w[1]; g0[2] += w[2]; ng++;
        if (n % 2 === 0 && cam.proj(w[0], w[1], w[2], W, H, q)) { ctx.beginPath(); ctx.arc(q[0], q[1], 2.4, 0, 6.2832); ctx.stroke(); }
      }
      if (ng) {
        g0 = g0.map(function (v) { return v / ng; });
        var g1 = pl.map(function (v) { return v / npl; });
        var far = [Cc[0] + (g1[0] - Cc[0]) * 1.35, Cc[1] + (g1[1] - Cc[1]) * 1.35, Cc[2] + (g1[2] - Cc[2]) * 1.35];
        var qa = [0, 0, 0], qb = [0, 0, 0];
        if (cam.proj(Cc[0], Cc[1], Cc[2], W, H, qa) && cam.proj(far[0], far[1], far[2], W, H, qb)) {
          ctx.strokeStyle = rgba(hexRgb(toHex(th.ink)), 0.75 * d2a);
          ctx.setLineDash([5, 4]);
          ctx.lineWidth = 1.3;
          ctx.beginPath(); ctx.moveTo(qa[0], qa[1]); ctx.lineTo(qb[0], qb[1]); ctx.stroke();
          ctx.setLineDash([]);
        }
        if (cam.proj(g0[0], g0[1], g0[2], W, H, qa) && cam.proj(g1[0], g1[1], g1[2], W, H, qb)) {
          var L = Math.hypot(qb[0] - qa[0], qb[1] - qa[1]);
          ctx.fillStyle = rgba(hexRgb(toHex(th.ink)), d2a);
          ctx.strokeStyle = ctx.fillStyle;
          ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(qa[0], qa[1], 3, 0, 6.2832); ctx.stroke();
          if (L > 4) {
            var ux = (qb[0] - qa[0]) / L, uy = (qb[1] - qa[1]) / L;
            ctx.beginPath(); ctx.moveTo(qa[0], qa[1]); ctx.lineTo(qb[0] - ux * 6, qb[1] - uy * 6); ctx.stroke();
            ctx.beginPath(); ctx.moveTo(qb[0], qb[1]); ctx.lineTo(qb[0] - ux * 9 - uy * 5, qb[1] - uy * 9 + ux * 5);
            ctx.lineTo(qb[0] - ux * 9 + uy * 5, qb[1] - uy * 9 - ux * 5); ctx.closePath(); ctx.fill();
          }
        }
      }
    }
    var trailA = 0.85 * (1 - 0.9 * seg(x, 5.0, 5.15) * (1 - seg(x, 5.9, 6.0)));
    ctx.lineWidth = 1.3;
    for (n = 0; n < this.persons.length; n += 3) {
      i = this.persons[n];
      ctx.strokeStyle = rgba(colOf(i), trailA * 0.7);
      ctx.beginPath();
      started = false;
      for (k = Math.max(0, t - 14); k <= t; k++) {
        if (!m.vis[i * T + k] || !this.stateCam(i, k, Wt, w)) { started = false; continue; }
        this.toWorld(k, s, w, w);
        if (!cam.proj(w[0], w[1], w[2], W, H, q)) { started = false; continue; }
        if (started) ctx.lineTo(q[0], q[1]); else ctx.moveTo(q[0], q[1]);
        started = true;
      }
      ctx.stroke();
    }
    var hypRow = {};
    if (hyp && ransacA > 0.01) for (n = 0; n < m.np; n++) hypRow[this.persons[n]] = n;
    for (n = 0; n < order.length; n++) {
      i = order[n];
      var cc = colOf(i), r = m.kind[i] === 2 ? 2.3 : 1.7;
      if (hyp && ransacA > 0.01 && hypRow[i] !== undefined) {
        var inl = hyp.inl[hypRow[i] * T + t];
        if (!inl) {
          ctx.strokeStyle = rgba([120, 118, 112], 0.8 * ransacA + 0.2);
          ctx.lineWidth = 1.1;
          ctx.beginPath(); cross(ctx, xs[i], ys[i], 2.4); ctx.stroke();
          continue;
        }
      }
      ctx.fillStyle = rgba(cc, 0.95);
      ctx.fillRect(xs[i] - r / 2 - 0.3, ys[i] - r / 2 - 0.3, r + 0.6, r + 0.6);
    }
    if (hyp && ransacA > 0.01) {
      ctx.fillStyle = th.ink;
      ctx.strokeStyle = th.halo;
      ctx.lineWidth = 1.5;
      hyp.smp.forEach(function (row) {
        if (row < 0) return;
        var ii = this.persons[row];
        if (!this.stateCam(ii, t, Wt, w)) return;
        this.toWorld(t, s, w, w);
        if (!cam.proj(w[0], w[1], w[2], W, H, q)) return;
        star(ctx, q[0], q[1], 7);
        ctx.stroke();
        ctx.fill();
      }, this);
    }
    if (aux) return;
    if (Wt.cand > 0.02) this.drawFusion(ctx, cam, W, H, t, s, Wt, Wt.cand, Cw);
    if (this.o.inset) this.drawInset(t, x, colOf);
    this.drawHud(x, hk, s);
    if (this.cmpFig) {
      var ca = seg(x, 6.05, 6.25);
      this.cmpFig.style.opacity = ca.toFixed(3);
      this.cmpFig.style.visibility = ca > 0.01 ? "visible" : "hidden";
      if (ca > 0.01) {
        this.cmpCv.style.aspectRatio = W + " / " + H;
        this.draw({ cv: this.cmpCv, x: 0, t: t });
      }
    }
  };
  MethodAnim.prototype.allIdx = function () {
    if (!this._all) { this._all = []; for (var i = 0; i < this.m.N; i++) this._all.push(i); }
    return this._all;
  };
  MethodAnim.prototype.drawFusion = function (ctx, cam, W, H, t, s, Wt, a, Cw) {
    var m = this.m, T = m.T, N = m.N, i = this.focus, th = this.th;
    var A = m.pos.native, j = (i * T + t) * 3;
    if (isNaN(A[j]) || !m.vis[i * T + t]) return;
    var z0 = A[j + 2], dir = [A[j] / z0, A[j + 1] / z0, 1], w = [0, 0, 0], q = [0, 0, 0], q0 = [0, 0, 0];
    var names = ["tracker", "UniDepthV2", "MoGe-3", "teacher"], zs = [];
    for (var c = 0; c < 4; c++) zs.push(m.candZ[(c * m.np + i) * T + t]);
    var zmax = Math.max.apply(null, zs.filter(function (v) { return !isNaN(v); })) * 1.18;
    if (!cam.proj(Cw[0], Cw[1], Cw[2], W, H, q0)) return;
    this.toWorld(t, s, [dir[0] * zmax, dir[1] * zmax, zmax], w);
    if (!cam.proj(w[0], w[1], w[2], W, H, q)) return;
    ctx.globalAlpha = a;
    ctx.strokeStyle = th.ink;
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(q0[0], q0[1]); ctx.lineTo(q[0], q[1]); ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = "500 11px " + th.font;
    var merge = Wt.merge;
    var Fz = m.pos.fused[j + 2];
    var placed = [];
    for (c = 0; c < 4; c++) {
      if (isNaN(zs[c])) continue;
      var z = zs[c] + (Fz - zs[c]) * merge;
      this.toWorld(t, s, [dir[0] * z, dir[1] * z, z], w);
      if (!cam.proj(w[0], w[1], w[2], W, H, q)) continue;
      ctx.strokeStyle = th.ink;
      ctx.fillStyle = th.bg;
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(q[0], q[1], 5.5, 0, 6.2832); ctx.fill(); ctx.stroke();
      if (merge < 0.6) {
        var ly = q[1] - 10;
        for (var p = 0; p < placed.length; p++) if (Math.abs(placed[p][0] - q[0]) < 70 && Math.abs(placed[p][1] - ly) < 13) ly = placed[p][1] - 13;
        placed.push([q[0], ly]);
        ctx.globalAlpha = a * (1 - merge / 0.6);
        ctx.fillStyle = th.ink;
        ctx.fillText(names[c], q[0] + 8, ly);
        ctx.globalAlpha = a;
      }
    }
    this.toWorld(t, s, [dir[0] * Fz, dir[1] * Fz, Fz], w);
    if (cam.proj(w[0], w[1], w[2], W, H, q)) {
      ctx.fillStyle = th.ink;
      ctx.globalAlpha = a * sm(merge * 2);
      ctx.beginPath(); ctx.arc(q[0], q[1], 5, 0, 6.2832); ctx.fill();
      ctx.fillText("fused", q[0] + 9, q[1] + 14);
    }
    ctx.globalAlpha = 1;
  };
  MethodAnim.prototype.drawInset = function (t, x, colOf) {
    var boxA = seg(x, 5.12, 5.25) * (1 - seg(x, 5.86, 5.96));
    var m = this.m, f = fitCanvas(this.icv), ctx = f.ctx, W = f.W, H = f.H, fr = this.m.frames;
    var sc = Math.min(W / fr.w, H / fr.h), w = fr.w * sc, hh = fr.h * sc, x0 = (W - w) / 2, y0 = (H - hh) / 2;
    drawSprite(ctx, m, t, x0, y0, w, hh);
    ctx.fillStyle = "rgba(255,255,255,0.35)";
    ctx.fillRect(x0, y0, w, hh);
    var T = m.T, U = m.uv;
    for (var i = 0; i < m.N; i += 2) {
      if (!m.vis[i * T + t]) continue;
      var j = (i * T + t) * 2, u = U[j], v = U[j + 1];
      if (isNaN(u)) continue;
      ctx.fillStyle = rgba(colOf(i), 0.95);
      ctx.fillRect(x0 + u * w - 1.2, y0 + v * hh - 1.2, 2.4, 2.4);
    }
    if (boxA > 0.01) {
      var xs = [], ys = [];
      for (var q = 0; q < this.persons.length; q++) {
        var r = this.persons[q], jj = (r * T + t) * 2;
        if (m.vis[r * T + t] && !isNaN(U[jj])) { xs.push(U[jj]); ys.push(U[jj + 1]); }
      }
      if (xs.length > 4) {
        xs.sort(function (a, b) { return a - b; }); ys.sort(function (a, b) { return a - b; });
        var lo = Math.floor(xs.length * 0.03), hi = Math.ceil(xs.length * 0.97) - 1;
        var bx0 = x0 + xs[lo] * w, bx1 = x0 + xs[hi] * w, by0 = y0 + ys[lo] * hh, by1 = y0 + ys[hi] * hh;
        ctx.strokeStyle = "rgba(20,20,20," + (0.9 * boxA) + ")";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(bx0, by0, bx1 - bx0, by1 - by0);
        ctx.font = "600 10px " + this.th.font;
        ctx.fillStyle = "rgba(255,255,255," + (0.9 * boxA) + ")";
        ctx.fillRect(bx0, by0 - 13, 44, 12);
        ctx.fillStyle = "rgba(20,20,20," + boxA + ")";
        ctx.fillText("2D size", bx0 + 3, by0 - 4);
      }
    }
  };
  MethodAnim.prototype.drawHud = function (x, hk, s) {
    var k = this.stage(), m = this.m, txt = "";
    if (k === 3 && hk >= 0) {
      var hy = m.hyps[hk], best = hk === m.hyps.length - 1;
      txt = (best ? "best of 200 hypotheses" : "hypothesis " + (hk + 1) + " of 8 shown (200 drawn)") +
        " · <b>" + hy.n.toLocaleString("en-US") + "</b> inlier observations";
    } else if (k === 4) {
      txt = "camera translation scale s = <b>" + s.toFixed(2) + "</b>";
    } else if (k === 1) {
      txt = "depth candidates of one observation → one fused depth";
    } else if (k === 5) {
      var lam = m.raw.lam && m.raw.lam[Math.floor(this.ft)];
      txt = (lam ? "depth scale this frame <b>λ = " + lam.toFixed(3) + "</b> · " : "") + "grey: before this step; the 2D size in the video stays";
    }
    if (txt !== this._hud) { this.hud.innerHTML = txt; this.hud.hidden = !txt; this._hud = txt; }
  };
  function toHex(c) {
    if (c[0] === "#") return c.length === 4 ? "#" + c[1] + c[1] + c[2] + c[2] + c[3] + c[3] : c;
    var mm = c.match(/\d+(\.\d+)?/g);
    if (!mm) return "#888888";
    return "#" + mm.slice(0, 3).map(function (v) { return ("0" + Math.round(+v).toString(16)).slice(-2); }).join("");
  }
  TFO.MethodAnim = MethodAnim;
  TFO.STEP_TEXT = [
    ["Input 3D tracks", "An off-the-shelf tracker (here DELTAv2 on an in-the-wild video) gives 3D tracks whose 2D positions are accurate but whose depth drifts and jitters: static points smear over time."],
    ["Depth fusion", "Each observation has several depth candidates on its viewing ray: the tracker's own depth and three depth maps. A robust vote fuses them, so a far-off candidate is outvoted. Points move only along their rays."],
    ["Static / dynamic", "Tracks are grouped by instance masks, and each group is labelled static (green) or moving (orange)."],
    ["Tubelet RANSAC", "Each moving group is fitted with one tubelet, a rigid motion that varies smoothly over time. Hypotheses come from five-track samples (stars); the one with the lowest robust cost wins, and observations it cannot explain are labelled outliers (×)."],
    ["Static anchoring", "Each static track must stay at one world point. Per-frame depth scales and the scale of the camera translation are fitted so that the smears collapse; the tubelets are then fitted again with the anchored depth."],
    ["Depth from 2D", "A person is moved along the viewing ray until their projected size matches their 2D tracks."],
    ["Refined 3D tracks", "The output keeps the tracker's 2D tracks and visibility; its depth is consistent over time and across the scene."],
  ];
  TFO.heroStages = function (cv, opts) {
    opts = opts || {};
    var DURH = opts.durations || [3.2, 3.2, 2.8, 3.6, 3.6, 2.6, 4.2], a = null, x = 0, time = 0, fade = 1, lastK = -1;
    var stat = [150, 205, 178], dyn = [240, 138, 114], oth = [246, 190, 172], neutral = [214, 206, 194];
    var cam = new Cam({ c: [0, 0, 2], yaw: -38, pitch: 24, d: 4, fov: 38 }), q = [0, 0, 0], w = [0, 0, 0];
    var steps = opts.steps ? [].slice.call(opts.steps.children) : [];
    TFO.method(opts.sample).then(function (m) {
      a = Object.create(MethodAnim.prototype);
      a.m = m;
      a.prepare();
    }).catch(function () {  });
    addActor({ step: function (dt) {
      if (!a) return;
      var m = a.m, T = m.T, k;
      if (opts.x != null) x = opts.x;
      else if (!REDUCE) {
        time += dt;
        x += dt / DURH[Math.min(6, Math.floor(x))];
        if (x >= 7) x = 0;
      } else x = 6.5;
      fade = REDUCE || opts.x != null ? 1 : Math.min(1, x / 0.12, (7 - x) / 0.12);
      var kk = Math.min(6, Math.floor(x));
      if (kk !== lastK) { lastK = kk; steps.forEach(function (e, i) { e.classList.toggle("on", i === kk); }); }
      var t = Math.floor((time * m.fps * 0.5) % T);
      var f = fitCanvas(cv), ctx = f.ctx, W = f.W, H = f.H;
      ctx.clearRect(0, 0, W, H);
      if (!W || !H) return;
      var Wt = a.weights(x), s = a.scaleAt(Wt), r = a.radius;
      cam.c = a.wideC;
      cam.yaw = -38 + (REDUCE ? 0 : 14 * Math.sin(time * 0.1));
      cam.pitch = 22;
      cam.d = 2.3 * r * Math.max(1, 1.6 / Math.max(0.6, W / H)) ;
      cam.panx = W / H < 1.4 ? 0 : opts.panx != null ? opts.panx : 0.3;
      cam.update();
      var wS = Wt.split;
      function col(i) {
        var kd = m.kind[i], tg = kd === 0 ? stat : kd === 2 ? dyn : oth;
        return [Math.round(neutral[0] + (tg[0] - neutral[0]) * wS), Math.round(neutral[1] + (tg[1] - neutral[1]) * wS), Math.round(neutral[2] + (tg[2] - neutral[2]) * wS)];
      }
      ctx.globalAlpha = fade;
      var sa = 0.2 * (1 - 0.6 * Wt.anchor);
      for (var n = 0; n < a.statics.length; n++) {
        var i = a.statics[n], c = col(i);
        ctx.fillStyle = "rgba(" + c[0] + "," + c[1] + "," + c[2] + "," + sa + ")";
        for (k = n % 3; k < T; k += 3) {
          if (!m.vis[i * T + k] || !a.stateCam(i, k, Wt, w)) continue;
          a.toWorld(k, s, w, w);
          if (cam.proj(w[0], w[1], w[2], W, H, q)) ctx.fillRect(q[0] - 0.75, q[1] - 0.75, 1.5, 1.5);
        }
      }
      if (Wt.ransac > 0.01 && m.hyps.length) {
        var hy = m.hyps[m.hyps.length - 1], k0 = Math.max(0, t - 30), k1 = Math.min(T - 1, t + 30), cen = [0, 0, 0];
        ctx.strokeStyle = "rgba(240,138,114," + (0.5 * Wt.ransac) + ")";
        ctx.lineWidth = 1;
        for (k = k0; k <= k1; k += 6) {
          if (isNaN(hy.cen[k * 3])) continue;
          cen[0] = hy.cen[k * 3]; cen[1] = hy.cen[k * 3 + 1]; cen[2] = hy.cen[k * 3 + 2];
          a.toWorld(k, s, cen, w);
          if (!cam.proj(w[0], w[1], w[2], W, H, q)) continue;
          ctx.beginPath(); ctx.arc(q[0], q[1], hy.rad[k] * cam.scaleAt(q[2], H), 0, 6.2832); ctx.stroke();
        }
      }
      for (i = 0; i < m.N; i++) {
        if (!m.vis[i * T + t] || !a.stateCam(i, t, Wt, w)) continue;
        a.toWorld(t, s, w, w);
        if (!cam.proj(w[0], w[1], w[2], W, H, q)) continue;
        var cc = col(i), big = m.kind[i] !== 0;
        ctx.fillStyle = "rgba(" + cc[0] + "," + cc[1] + "," + cc[2] + "," + (big ? 0.95 : 0.6) + ")";
        var rr = big ? 1.9 : 1.4;
        ctx.fillRect(q[0] - rr / 2, q[1] - rr / 2, rr, rr);
      }
      ctx.globalAlpha = 1;
    } }, cv);
  };
  TFO.heroField = function (cv, opts) {
    opts = opts || {};
    var th = null, ready = false, self = {}, m;
    TFO.method(opts.sample).then(function (mm) { m = mm; th = theme(cv); ready = true; }).catch(function () {  });
    var cam = new Cam({ c: [0, 0, 2], yaw: -30, pitch: 22, d: 4.2, fov: 40 }), w = [0, 0, 0], q = [0, 0, 0], time = 0;
    addActor({ step: function (dt) {
      if (!ready) return;
      time += REDUCE ? 0 : dt;
      var f = fitCanvas(cv), ctx = f.ctx, W = f.W, H = f.H, T = m.T;
      ctx.clearRect(0, 0, W, H);
      cam.yaw = -30 + 18 * Math.sin(time * 0.12);
      cam.c = [0.1, 0, 1.9];
      cam.panx = opts.panx != null ? opts.panx : 0.22;
      cam.update();
      var phase = 0.5 - 0.5 * Math.cos(time * 0.35), t = Math.floor((time * 9) % T);
      var col = opts.color || [240, 236, 228];
      for (var i = 0; i < m.N; i += 1) {
        var kd = m.kind[i], j = (i * T + t) * 3, A = m.pos.native, O = m.pos.final;
        if (isNaN(A[j]) || isNaN(O[j]) || !m.vis[i * T + t]) continue;
        var s = 1 + (m.s - 1) * phase;
        w[0] = A[j] + (O[j] - A[j]) * phase; w[1] = A[j + 1] + (O[j + 1] - A[j + 1]) * phase; w[2] = A[j + 2] + (O[j + 2] - A[j + 2]) * phase;
        var c = m.cams, cj = t * 12;
        var x = c[cj] * w[0] + c[cj + 1] * w[1] + c[cj + 2] * w[2] + s * c[cj + 9];
        var y = c[cj + 3] * w[0] + c[cj + 4] * w[1] + c[cj + 5] * w[2] + s * c[cj + 10];
        var z = c[cj + 6] * w[0] + c[cj + 7] * w[1] + c[cj + 8] * w[2] + s * c[cj + 11];
        if (!cam.proj(x, y, z, W, H, q)) continue;
        var a = kd === 2 ? 0.9 : 0.32;
        ctx.fillStyle = kd === 2 ? (opts.accent || "rgba(232,122,95," + a + ")") : "rgba(" + col[0] + "," + col[1] + "," + col[2] + "," + a + ")";
        var r = kd === 2 ? 1.9 : 1.3;
        ctx.fillRect(q[0] - r / 2, q[1] - r / 2, r, r);
      }
    } }, cv);
    return self;
  };
})();
