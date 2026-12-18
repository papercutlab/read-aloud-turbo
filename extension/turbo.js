// Read Aloud Turbo for Claude (unofficial)
// Speeds up "Read aloud" on claude.ai, keeping the original voice.
// The audio arrives as Opus packets over a WebSocket, faster than real time.
// We decode it, shorten it in time (WSOLA, pitch is kept) and hand
// re-encoded packets to the page, which plays them as usual.
(() => {
const install = (win) => {
  if (win.__claudeTurbo) return;
  const { WebSocket, AudioDecoder, AudioEncoder, AudioData, EncodedAudioChunk, MessageEvent, Blob, localStorage, document } = win;
  if (!WebSocket) return;
  const T = (win.__claudeTurbo = { stats: { inPk: 0, outPk: 0, reads: 0, errors: [] } });
  const KEY = 'claudeTurboRate';
  const RATES = [1, 1.25, 1.5, 1.75, 2, 2.5, 3];
  T.getRate = () => {
    const r = parseFloat(localStorage.getItem(KEY) || '1.5');
    return r >= 1 && r <= 4 ? r : 1.5;
  };
  T.setRate = (r) => { localStorage.setItem(KEY, String(r)); paintBadge(); };

  const SR = 48000, FRAME = 960; // 20 ms
  const isTTS = (ws) => { try { return /\/text_to_speech\//.test(ws.url); } catch { return false; } };

  // ---------- time-stretching (WSOLA, mono, 48 kHz) ----------
  class Stretch {
    constructor() {
      this.L = 1920; this.Hs = 960; this.D = 480;
      this.win = new Float32Array(this.L);
      for (let i = 0; i < this.L; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / this.L);
      this.inp = new Float32Array(0); this.base = 0; this.total = 0;
      this.pos = 0; this.prev = -1; this.tail = new Float32Array(this.Hs);
    }
    _append(x) {
      const n = new Float32Array(this.inp.length + x.length);
      n.set(this.inp); n.set(x, this.inp.length); this.inp = n; this.total += x.length;
    }
    _run(limit) {
      const { L, Hs, D, win } = this, out = [];
      for (;;) {
        const a = Math.round(this.pos);
        if (a >= limit) break;
        const nat = this.prev < 0 ? a : this.prev + Hs;
        const need = Math.max(a + D, nat) + L;
        if (need > this.base + this.inp.length) break;
        let s = a;
        if (this.prev >= 0 && a !== nat) {
          let best = -Infinity; const no = nat - this.base;
          for (let d = -D; d <= D; d += 2) {
            const c = a + d - this.base; if (c < 0) continue;
            let xy = 0, xx = 1e-9;
            for (let i = 0; i < Hs; i += 2) { const v = this.inp[c + i]; xy += v * this.inp[no + i]; xx += v * v; }
            const sc = xy / Math.sqrt(xx);
            if (sc > best) { best = sc; s = a + d; }
          }
        }
        const o = s - this.base, res = new Float32Array(Hs);
        for (let i = 0; i < Hs; i++) {
          res[i] = this.tail[i] + this.inp[o + i] * win[i];
          this.tail[i] = this.inp[o + Hs + i] * win[Hs + i];
        }
        out.push(res);
        this.prev = s; this.pos += Hs * T.getRate();
        const keep = Math.min(this.prev + Hs, Math.round(this.pos) - D) - 8;
        if (keep - this.base > 48000) { this.inp = this.inp.slice(keep - this.base); this.base = keep; }
      }
      return out;
    }
    push(x) { this._append(x); return this._run(Infinity); }
    flush() {
      const end = this.total;
      this._append(new Float32Array(this.L + this.D + this.Hs * 2)); this.total = end;
      const out = this._run(end); out.push(this.tail.slice()); return out;
    }
  }

  // ---------- one pipeline per read-aloud connection ----------
  class Pipe {
    constructor(ws) {
      this.ws = ws; this.dead = false; this.chain = Promise.resolve();
      this.ts = 0; this.ots = 0; this.acc = new Float32Array(0); this.ch = 1;
      this.stretch = new Stretch(); this.sink = null; this.ready = false; this.fail = false;
      this.q = []; this.outS = 0; this.t0 = 0; this.timer = null; this.waiters = [];
      T.stats.reads++;
    }
    init(first) {
      this.ch = first[0] & 0x04 ? 2 : 1;
      const onErr = (e) => { this.fail = true; T.stats.errors.push(String(e)); };
      this.dec = new AudioDecoder({ output: (ad) => this.onPcm(ad), error: onErr });
      this.dec.configure({ codec: 'opus', sampleRate: SR, numberOfChannels: this.ch });
      this.enc = new AudioEncoder({ output: (c) => this.onEnc(c), error: onErr });
      this.enc.configure({ codec: 'opus', sampleRate: SR, numberOfChannels: this.ch, bitrate: 64000, opus: { frameDuration: 20000, format: 'opus' } });
      this.ready = true;
    }
    onPcm(ad) {
      const m = new Float32Array(ad.numberOfFrames);
      ad.copyTo(m, { planeIndex: 0, format: 'f32-planar' }); ad.close();
      this.q.push(m); this.pump();
    }
    // Deliver only about 1.5 s ahead, so a speed change is heard quickly.
    pump() {
      const now = performance.now(); if (!this.t0) this.t0 = now;
      const lead = this.dead ? 0 : document.hidden ? 1e9 : 1.5;
      const target = (now - this.t0) / 1000 + lead;
      if (this.dead) this.q = [];
      while (this.q.length && this.outS < target) {
        const blocks = this.stretch.push(this.q.shift());
        for (const b of blocks) this.outS += b.length / SR;
        this.emit(blocks);
      }
      if (this.q.length) { if (!this.timer) this.timer = setInterval(() => this.pump(), 100); return; }
      if (this.timer) { clearInterval(this.timer); this.timer = null; }
      const w = this.waiters; this.waiters = []; w.forEach((f) => f());
    }
    emit(blocks) {
      let n = this.acc.length; for (const b of blocks) n += b.length;
      const all = new Float32Array(n); all.set(this.acc); let p = this.acc.length;
      for (const b of blocks) { all.set(b, p); p += b.length; }
      let i = 0;
      for (; i + FRAME <= all.length; i += FRAME) this.encFrame(all.subarray(i, i + FRAME));
      this.acc = all.slice(i);
    }
    encFrame(f) {
      const data = new Float32Array(FRAME * this.ch);
      for (let c = 0; c < this.ch; c++) data.set(f, c * FRAME);
      const ad = new AudioData({ format: 'f32-planar', sampleRate: SR, numberOfFrames: FRAME, numberOfChannels: this.ch, timestamp: this.ots, data });
      this.ots += 20000; this.enc.encode(ad); ad.close();
    }
    onEnc(chunk) {
      if (this.dead || !this.sink) return;
      const u = new Uint8Array(chunk.byteLength); chunk.copyTo(u);
      T.stats.outPk++;
      this.sink(this.ws.binaryType === 'blob' ? new Blob([u]) : u.buffer);
    }
    packet(buf) {
      const u = new Uint8Array(buf);
      if (!this.ready) this.init(u);
      T.stats.inPk++;
      this.dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: this.ts, duration: 20000, data: u }));
      this.ts += 20000;
    }
    // finish everything pending, then run fn (order is preserved)
    after(fn, drain) {
      this.chain = this.chain.then(async () => {
        if (drain && this.ready && !this.fail) {
          try {
            await this.dec.flush();
            if (this.q.length) await new Promise((r) => { this.waiters.push(r); this.pump(); });
            this.emit(this.stretch.flush());
            if (this.acc.length) { const f = new Float32Array(FRAME); f.set(this.acc); this.acc = new Float32Array(0); this.encFrame(f); }
            await this.enc.flush();
            this.stretch = new Stretch();
          } catch (e) { T.stats.errors.push(String(e)); }
        }
        if (!this.dead || drain === 'close') fn();
      });
    }
  }
  const pipes = new WeakMap();
  const pipeOf = (ws) => { let p = pipes.get(ws); if (!p) pipes.set(ws, (p = new Pipe(ws))); return p; };

  const call = (h, ws, ev) => { try { typeof h === 'function' ? h.call(ws, ev) : h.handleEvent(ev); } catch (e) { setTimeout(() => { throw e; }); } };
  const active = () => T.getRate() > 1.001 && !!AudioDecoder && !!AudioEncoder;

  function wrap(ws, type, h) {
    if (type === 'message') {
      return function (ev) {
        const p = pipeOf(ws);
        if (!p.bypass && !p.ready) p.bypass = !active();
        if (p.bypass || p.fail) return call(h, ws, ev);
        p.sink = (data) => call(h, ws, new MessageEvent('message', { data }));
        const d = ev.data;
        if (d && typeof d !== 'string' && d.byteLength !== undefined) return p.packet(d);
        if (d && typeof d.arrayBuffer === 'function') { p.chain = p.chain.then(() => d.arrayBuffer().then((b) => p.packet(b))); return; }
        let term = true;
        try { const j = JSON.parse(String(d)); term = j.type !== 'SpeechStalled'; } catch {}
        p.after(() => call(h, ws, ev), term);
      };
    }
    return function (ev) { // close
      const p = pipes.get(ws);
      if (!p || p.bypass || p.fail) return call(h, ws, ev);
      p.after(() => call(h, ws, ev), 'close');
    };
  }

  // ---------- hooking into WebSocket ----------
  const P = WebSocket.prototype, maps = new WeakMap();
  const oAdd = P.addEventListener, oRem = P.removeEventListener, oClose = P.close;
  P.addEventListener = function (type, h, opt) {
    if (h && (type === 'message' || type === 'close') && isTTS(this)) {
      let m = maps.get(this); if (!m) maps.set(this, (m = new Map()));
      const w = wrap(this, type, h); m.set(type + ':' + (h.__id = h.__id || Math.random()), w);
      return oAdd.call(this, type, w, opt);
    }
    return oAdd.call(this, type, h, opt);
  };
  P.removeEventListener = function (type, h, opt) {
    const m = maps.get(this), w = m && h && m.get(type + ':' + h.__id);
    return oRem.call(this, type, w || h, opt);
  };
  for (const type of ['message', 'close']) {
    const d = Object.getOwnPropertyDescriptor(P, 'on' + type), store = new WeakMap();
    Object.defineProperty(P, 'on' + type, {
      configurable: true, enumerable: d.enumerable,
      get() { return store.has(this) ? store.get(this) : d.get.call(this); },
      set(h) {
        if (typeof h === 'function' && isTTS(this)) { store.set(this, h); d.set.call(this, wrap(this, type, h)); }
        else { store.delete(this); d.set.call(this, h); }
      },
    });
  }
  P.close = function (...a) { const p = pipes.get(this); if (p) p.dead = true; return oClose.apply(this, a); };

  // ---------- small speed badge, bottom right ----------
  let badge;
  function paintBadge() { if (badge) badge.textContent = 'Read aloud ' + T.getRate() + '\u00d7'; }
  function addBadge() {
    if (badge || !document.body) return;
    badge = document.createElement('button');
    badge.title = 'Read-aloud speed (click: faster, right-click: slower). Also works during playback, after about 2 seconds.';
    badge.style.cssText = 'position:fixed;right:10px;bottom:10px;z-index:2147483647;font:12px system-ui;padding:3px 8px;border-radius:10px;border:1px solid #666;background:#222;color:#eee;opacity:.55;cursor:pointer';
    const step = (dir) => { const i = RATES.indexOf(T.getRate()); T.setRate(RATES[(Math.max(i, 0) + dir + RATES.length) % RATES.length]); };
    badge.onclick = () => step(1);
    badge.oncontextmenu = (e) => { e.preventDefault(); step(-1); };
    document.body.appendChild(badge); paintBadge();
  }
  if (win === win.top) { if (document.body) addBadge(); else document.addEventListener('DOMContentLoaded', addBadge); }
};
// top window plus all same-origin frames (including ones loaded later)
const scan = (w) => {
  try { install(w); } catch {}
  try { for (let i = 0; i < w.frames.length; i++) { try { void w.frames[i].document; scan(w.frames[i]); } catch {} } } catch {}
};
scan(window);
if (!window.__claudeTurboScan) window.__claudeTurboScan = setInterval(() => scan(window), 2000);
})();
