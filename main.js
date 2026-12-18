const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const html = document.documentElement;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

// rail names for the story film, by first frame of each clip (the clips are joined end-to-start)
const CHAPTERS = [[0, 'The brand'], [235, 'The refinement'], [349, 'The leaf'], [463, 'The system'], [577, 'The conference'], [691, 'Cards'], [805, 'Signage and templates'], [919, 'Clarity']];

/* ---------- a scroll-scrubbed image sequence drawn to canvas ---------- */
function sequence(section) {
  const small = matchMedia('(max-width: 900px)').matches;
  const dir = section.dataset.seq + (small ? 'story-m/' : 'story/'), count = +section.dataset.count;
  const FW = small ? 1280 : 1920, FH = FW * 9 / 16;
  const canvas = $('.film__canvas', section), ctx = canvas.getContext('2d');
  // blobs: every downloaded frame (small, compressed). bmps: full-size decoded frames, only in a window around the
  // playhead, because 1040 decoded 1080p frames would need ~8 GB. coarse: every 4th frame at 480px from preview.bin,
  // loaded before the page opens and kept for good, so a fast scroll (either way) always has a picture that moves, which sharpens as the window catches up.
  const blobs = new Array(count), bmps = new Array(count), coarse = new Array(count), busy = new Uint8Array(count);
  const AHEAD = 36, BEHIND = 12, C = 4;
  let current = 0, shown = -1, lastF = 0, decoding = 0, way = 1;

  const size = () => {
    // the canvas never holds more pixels than a frame has: CSS scales it up for free, so each draw stays cheap
    const d = Math.min(devicePixelRatio || 1, FW / innerWidth, FH / innerHeight);
    canvas.width = Math.round(innerWidth * d); canvas.height = Math.round(innerHeight * d);
    draw(lastF, true);
  };
  const paint = (img, a) => {
    const s = Math.max(canvas.width / img.width, canvas.height / img.height);
    const w = img.width * s, h = img.height * s;
    ctx.globalAlpha = a; ctx.drawImage(img, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h); ctx.globalAlpha = 1;
  };
  const inWindow = (k) => (way > 0 ? k >= current - BEHIND && k <= current + AHEAD : k <= current + BEHIND && k >= current - AHEAD);
  const redrawIfNear = (k) => { if (Math.abs(k - lastF) < C + 1) draw(lastF, true); };
  // decode the nearest downloaded frames around the playhead, in the direction of travel first, and release the rest
  const pump = () => {
    for (let k = 0; k < count; k++) if (bmps[k] && !inWindow(k)) { bmps[k].close(); bmps[k] = undefined; }
    for (let d = 0; d <= AHEAD && decoding < 6; d++) for (const k of [current + d * way, current - d * way]) {
      if (k < 0 || k >= count || !inWindow(k) || !blobs[k] || bmps[k] || busy[k] || decoding >= 6) continue;
      busy[k] = 1; decoding++;
      createImageBitmap(blobs[k]).then((b) => {
        if (!inWindow(k)) return b.close();
        bmps[k] = b; redrawIfNear(k);
      }, () => {}).finally(() => { busy[k] = 0; decoding--; pump(); });
    }
  };
  // blends the two frames either side of the playhead, so a slow scroll glides instead of stepping 24fps frames
  function draw(f, force) {
    f = lastF = Math.max(0, Math.min(count - 1, f));
    const i = Math.floor(f), t = f - i;
    if (i !== current) { way = i > current ? 1 : -1; current = i; pump(); }
    const key = Math.round(f * 20) / 20;
    if (key === shown && !force) return;
    // the exact frame, else the nearest sharp one within a frame or two, else the nearest coarse one
    let img = bmps[i];
    for (let d = 1; !img && d <= 2; d++) img = bmps[i - d * way] || bmps[i + d * way];
    for (let d = 0; !img && d <= C; d++) img = coarse[i - d] || coarse[i + d];
    if (!img) return; // nothing at all nearby yet: keep the last picture
    shown = key;
    paint(img, 1);
    if (img === bmps[i] && t > 0.05 && bmps[i + 1]) paint(bmps[i + 1], t);
  }
  // Frames come in packs of 16 (pack_frames.py), because on a real connection the wait per request, not bandwidth,
  // decides how fast the film arrives. The page opens once the whole-film preview (preview.bin) and the opening packs are
  // in, so no point of the film is ever without a picture; after that the pack nearest the playhead loads next.
  const P = 16, packs = Math.ceil(count / P), GATE = Math.min(packs, 4);
  const requested = new Uint8Array(packs), retries = {};
  const nearestPack = () => {
    const c = Math.floor(current / P);
    for (let k = c; k < packs; k++) if (!requested[k]) return k;
    for (let k = c - 1; k >= 0; k--) if (!requested[k]) return k;
    return -1;
  };
  const load = (onProgress) => new Promise((done) => {
    fetch(dir + 'index.json').then((r) => r.json()).then((sizes) => {
      const off = [0]; sizes.forEach((n) => off.push(off[off.length - 1] + n));
      let n = 0, g = 0;
      const gated = () => { n++; onProgress?.(Math.min(1, n / (GATE + 1))); if (n === GATE + 1) done(); };
      // the preview: one small file, every C-th frame, all decoded up front (~135 MB at 480px)
      Promise.all([fetch(dir + 'preview.json').then((r) => r.json()), fetch(dir + 'preview.bin').then((r) => r.blob())])
        .then(([ps, pb]) => {
          let o = 0;
          return Promise.all(ps.map((n, m) => {
            const b = pb.slice(o, (o += n), 'image/avif');
            return createImageBitmap(b).then((bm) => { coarse[m * C] = bm; }, () => {});
          }));
        }, () => {})
        .then(() => { draw(lastF, true); gated(); });
      const one = () => {
        const k = g < GATE ? g++ : nearestPack();
        if (k < 0) return;
        requested[k] = 1;
        const tries = (retries[k] = (retries[k] || 0) + 1);
        fetch(`${dir}pack-${String(k).padStart(3, '0')}.bin`)
          .then((r) => { if (!r.ok) throw r.status; return r.blob(); })
          .then((b) => {
            const a = off[k * P];
            for (let i = k * P; i < Math.min(count, (k + 1) * P); i++) blobs[i] = b.slice(off[i] - a, off[i + 1] - a, 'image/avif');
            pump();
            if (k < GATE) gated();
            one();
          }, () => {
            if (tries < 3) requested[k] = 0; // dropped request: nearestPack() will fetch it again
            else if (k < GATE) gated(); // give up on it rather than hold the page closed
            setTimeout(one, 300);
          });
      };
      for (let k = 0; k < 6; k++) one();
    }, done);
  });

  addEventListener('resize', size);
  return { count, draw, size, load };
}

if (reduce || !window.gsap) {
  html.classList.remove('is-loading');
} else {
  if ('scrollRestoration' in history) { history.scrollRestoration = 'manual'; scrollTo(0, 0); }
  gsap.registerPlugin(ScrollTrigger);

  const lenis = new Lenis({ lerp: 0.075, wheelMultiplier: 1, touchMultiplier: 1.4 }); // smooth glide that still answers the wheel quickly
  window.lenis = lenis;
  lenis.on('scroll', ScrollTrigger.update);
  gsap.ticker.add((t) => lenis.raf(t * 1000));
  gsap.ticker.lagSmoothing(0);
  lenis.stop();
  $$('a[href^="#"]').forEach((a) => a.addEventListener('click', (e) => {
    const t = a.getAttribute('href'); if (t.length < 2) return;
    e.preventDefault(); lenis.scrollTo(t === '#top' ? 0 : t, { duration: 1.6 });
  }));

  const films = $$('.film').map((section) => ({ section, seq: sequence(section) }));
  films.forEach((f) => f.seq.size());

  /* loader: the story's coarse pass gates the page; the tape film loads behind it */
  const pct = $('.loader__pct span'), fill = $('.loader__fill');
  films[0].seq.load((p) => {
    pct.textContent = Math.round(p * 100);
    fill.setAttribute('y', 100 - 100 * p);
  }).then(() => {
    films.slice(1).forEach((f) => f.seq.load());
    films.forEach((f) => f.seq.draw(0, true));
    gsap.timeline()
      .to('.loader', { autoAlpha: 0, duration: 0.8, ease: 'power2.inOut', onComplete: () => $('.loader').remove() })
      .from('.chap--hero > *', { autoAlpha: 0, y: 40, duration: 1.2, ease: 'expo.out', stagger: 0.1 }, '-=0.3')
      .from(['.nav', '.film__hint > *', '.rail'], { autoAlpha: 0, duration: 0.8 }, '<0.3')
      .add(() => { html.classList.remove('is-loading'); lenis.scrollTo(0, { immediate: true }); lenis.start(); gsap.set('.nav', { clearProps: 'all' }); });
  });

  /* each film: frames and copy share one scrubbed timeline. Timeline units are "motion-weighted frames":
     a frame with a lot of movement takes more scroll than a still one, so the camera's speed feels even. */
  films.forEach(async ({ section, seq }) => {
    let motion = [];
    try { motion = await (await fetch(section.dataset.seq + 'story/motion.json')).json(); } catch { /* falls back to linear */ }
    // Pacing: every chapter gets a fixed share of the scroll (its "beat"), so the story keeps an even rhythm.
    // Inside a chapter, faster camera moves get only a little more scroll (motion^0.4), and the result is
    // smoothed across chapter joins so the speed never jumps.
    const BEATS = [1.7, 1, 2.4, 1, 1, 1.4, 1.5, 1.2]; // clip 1 is 10s with two captions; the leaf carries three added captions; cards + signage move ~3x faster, so they get more room; the end holds
    const starts = CHAPTERS.map((c) => c[0]).concat(seq.count);
    const raw = new Array(seq.count).fill(1);
    const R = 6, sm = (i) => { let s = 0, k = 0; for (let j = Math.max(0, i - R); j <= Math.min(seq.count - 1, i + R); j++, k++) s += motion[j] || 0; return s / k; };
    for (let c = 0; c < BEATS.length; c++) {
      const a = starts[c], b = starts[c + 1];
      let tot = 0; for (let i = a; i < b; i++) tot += (raw[i] = Math.pow(1 + sm(i), 0.4));
      for (let i = a; i < b; i++) raw[i] *= (BEATS[c] * 100) / tot;
    }
    const S = 10, w = raw.map((_, i) => { let s = 0, k = 0; for (let j = Math.max(0, i - S); j <= Math.min(seq.count - 1, i + S); j++, k++) s += raw[j]; return s / k; });
    const cum = [0];
    // cadence fix: some AI clips move in uneven steps (e.g. every 4th frame jumps ~2x). Give each frame scroll in
    // proportion to its own step vs its neighbours', so on-screen motion per scroll pixel stays even.
    const step = (i) => { let s = 0, k = 0; for (let j = Math.max(1, i - 2); j <= Math.min(seq.count - 1, i + 2); j++, k++) s += motion[j] || 0; return ((motion[i] || 0) + 0.5) / (s / k + 0.5); };
    for (let i = 1; i < seq.count; i++) cum[i] = cum[i - 1] + w[i] * Math.min(3, Math.max(0.3, step(i)));
    const at = (f) => cum[Math.max(0, Math.min(seq.count - 1, Math.round(f)))];
    const toFrame = (u) => { // inverse of cum, interpolated
      let lo = 0, hi = seq.count - 1;
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= u) lo = m; else hi = m; }
      return lo + (u - cum[lo]) / ((cum[hi] - cum[lo]) || 1);
    };

    const play = { u: 0, f: 0 };
    const tl = gsap.timeline({ defaults: { ease: 'none' }, scrollTrigger: { trigger: section, start: 'top top', end: 'bottom bottom', scrub: 0.4 } }); // scrub lag adds a second layer of damping on the film
    tl.to(play, { u: cum[seq.count - 1], duration: cum[seq.count - 1], onUpdate: () => { play.f = toFrame(play.u); seq.draw(play.f); } }, 0);

    $$('.chap', section).forEach((el) => {
      const a = +el.dataset.in, b = +el.dataset.out, fade = 18;
      if (a === 0) gsap.set(el, { autoAlpha: 1 });
      else tl.fromTo(el, { autoAlpha: 0, y: 50 }, { autoAlpha: 1, y: 0, duration: fade, ease: 'power2.out' }, at(a));
      if (b < seq.count) tl.to(el, { autoAlpha: 0, y: -40, duration: fade, ease: 'power2.in' }, at(b) - fade);
    });

    const hint = $('.film__hint', section);
    if (hint) tl.fromTo(hint, { autoAlpha: 1 }, { autoAlpha: 0, duration: 20 }, 4); // fromTo: the loader's fade-in must not become this tween's start value

    const rail = $('.rail', section);
    if (rail) {
      const n = $('.rail__n', rail), name = $('.rail__name', rail), bar = $('.rail__bar i', rail);
      let last = -1;
      tl.eventCallback('onUpdate', () => {
        const f = play.f;
        let c = 0; while (c < CHAPTERS.length - 1 && f >= CHAPTERS[c + 1][0]) c++;
        const start = CHAPTERS[c][0], end = CHAPTERS[c + 1]?.[0] ?? seq.count;
        gsap.set(bar, { scaleY: (f - start) / (end - start) });
        if (c !== last) { last = c; n.textContent = String(c + 1).padStart(2, '0'); name.textContent = CHAPTERS[c][1]; }
      });
    }
  });

  /* nav: solid, hide on the way down, reading progress */
  const nav = $('.nav');
  ScrollTrigger.create({ start: 0, end: 'max', onUpdate: (s) => {
    nav.classList.toggle('is-solid', s.scroll() > films[0].section.offsetHeight - innerHeight);
    nav.classList.toggle('is-hidden', s.direction === 1 && s.scroll() > innerHeight * 0.5);
    gsap.set('.nav__progress span', { scaleX: s.progress });
  } });

  /* reel: palette bands rise, then each piece wipes up over the last while the camera keeps pushing in */
  {
    const frames = $$('.reel__frame'), n = $('.reel__n'), name = $('.reel__name');
    const tl = gsap.timeline({ defaults: { ease: 'none' }, scrollTrigger: { trigger: '.reel', start: 'top top', end: 'bottom bottom', scrub: 0.4 } });
    tl.from('.swatch', { scaleY: 0, duration: 1, stagger: 0.12, ease: 'power3.out' }, 0);
    frames.forEach((f, i) => {
      if (!i) return;
      const at = 2.5 + (i - 1) * 2; // palette holds for the first 2.5 units
      tl.fromTo(f, { clipPath: 'inset(100% 0 0 0)' }, { clipPath: 'inset(0% 0 0 0)', duration: 1, ease: 'power2.inOut' }, at);
      tl.fromTo(frames[i - 1], { filter: 'brightness(1)' }, { filter: 'brightness(0.45)', duration: 1, ease: 'power2.inOut', immediateRender: false }, at); // explicit start: 'none' interpolates through black
      tl.fromTo($('img', f), { scale: 1.14 }, { scale: 1, duration: 3, ease: 'power1.out' }, at);
    });
    let last = -1;
    tl.eventCallback('onUpdate', () => {
      const t = tl.time(), i = t < 3 ? 0 : Math.min(frames.length - 1, Math.floor((t - 3) / 2) + 1); // label flips mid-wipe
      if (i !== last) { last = i; n.textContent = String(i + 1).padStart(2, '0'); name.textContent = frames[i].dataset.label; }
      gsap.set('.reel__bar i', { scaleY: tl.progress() });
    });
  }

  /* credits rows rise in */
  gsap.from('.credits__list li', { autoAlpha: 0, y: 30, stagger: 0.12, duration: 1, ease: 'expo.out', scrollTrigger: { trigger: '.credits', start: 'top 70%' } });
}
