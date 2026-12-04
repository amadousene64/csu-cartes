/*
 * Cadrage automatique des photos de pièces (CNI, passeport, extrait…), sans bibliothèque externe.
 * 1. l'image est réduite (≈ 480 px) ; la couleur du fond est estimée sur le pourtour de la photo ;
 * 2. les pixels qui s'en distinguent (seuil d'Otsu) forment un masque, nettoyé par fermeture morphologique ;
 * 3. la plus grande zone connexe est entourée (enveloppe convexe) puis réduite à 4 coins ;
 * 4. le quadrilatère est redressé (transformation projective) sur l'image en pleine résolution.
 * Si la détection n'est pas fiable, detecter() renvoie null et l'agent peut cadrer à la main.
 */
(function () {
  'use strict';

  function chargerImage(src) {
    return new Promise((res, rej) => {
      const url = typeof src === 'string' ? src : URL.createObjectURL(src);
      const img = new Image();
      img.onload = () => { if (typeof src !== 'string') URL.revokeObjectURL(url); res(img); };
      img.onerror = () => { if (typeof src !== 'string') URL.revokeObjectURL(url); rej(new Error('Image illisible')); };
      img.src = url;
    });
  }

  function otsu(valeurs) {
    const h = new Array(256).fill(0);
    for (let i = 0; i < valeurs.length; i++) h[valeurs[i]]++;
    const total = valeurs.length;
    let somme = 0; for (let t = 0; t < 256; t++) somme += t * h[t];
    let sB = 0, wB = 0, best = 0, seuil = 128;
    for (let t = 0; t < 256; t++) {
      wB += h[t]; if (!wB) continue;
      const wF = total - wB; if (!wF) break;
      sB += t * h[t];
      const mB = sB / wB, mF = (somme - sB) / wF;
      const v = wB * wF * (mB - mF) * (mB - mF);
      if (v > best) { best = v; seuil = t; }
    }
    return seuil;
  }

  /** Fermeture (dilatation puis érosion) d'un masque binaire avec un carré de rayon r. */
  function boite(m, w, h, r, garderSi) {
    const I = new Int32Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) { let s = 0; for (let x = 0; x < w; x++) { s += m[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + s; } }
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
        const s = I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0];
        out[y * w + x] = garderSi(s, (y1 - y0) * (x1 - x0)) ? 1 : 0;
      }
    }
    return out;
  }

  function enveloppe(pts) {
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [], hi = [];
    for (const p of pts) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
    for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], p) <= 0) hi.pop(); hi.push(p); }
    return lo.slice(0, -1).concat(hi.slice(0, -1));
  }

  const aireTri = (a, b, c) => Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
  function airePoly(p) { let s = 0; for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a[0] * b[1] - b[0] * a[1]; } return Math.abs(s) / 2; }

  /** Réduit un polygone convexe à 4 sommets en retirant à chaque fois celui qui contribue le moins à l'aire. */
  function quatreCoins(h) {
    const p = h.slice();
    while (p.length > 4) {
      let k = 0, min = Infinity;
      for (let i = 0; i < p.length; i++) { const a = aireTri(p[(i - 1 + p.length) % p.length], p[i], p[(i + 1) % p.length]); if (a < min) { min = a; k = i; } }
      p.splice(k, 1);
    }
    return p;
  }

  /** Ordonne les coins : haut-gauche, haut-droit, bas-droit, bas-gauche. */
  function ordonner(q) {
    const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
    const t = q.slice().sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
    let k = 0; t.forEach((p, i) => { if (p[0] + p[1] < t[k][0] + t[k][1]) k = i; });
    return t.slice(k).concat(t.slice(0, k));
  }

  /**
   * Détecte la carte / le document dans l'image. Renvoie 4 coins [[x,y]…] en coordonnées de l'image
   * (haut-gauche, haut-droit, bas-droit, bas-gauche) ou null.
   */
  function detecter(img) {
    const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
    const k = Math.min(1, 480 / Math.max(W, H));
    const w = Math.max(40, Math.round(W * k)), h = Math.max(40, Math.round(H * k));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.filter = 'blur(1.5px)';
    ctx.drawImage(img, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    // couleur du fond : médiane du pourtour (bande de 3 %)
    const b = Math.max(2, Math.round(Math.min(w, h) * 0.03));
    const R = [], G = [], B = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (x >= b && x < w - b && y >= b && y < h - b) continue;
      const i = (y * w + x) * 4; R.push(d[i]); G.push(d[i + 1]); B.push(d[i + 2]);
    }
    const med = (a) => { a.sort((x, y) => x - y); return a[a.length >> 1]; };
    const fr = med(R), fg = med(G), fb = med(B);
    const dist = new Uint8Array(w * h);
    for (let i = 0, j = 0; i < d.length; i += 4, j++) {
      const v = Math.sqrt((d[i] - fr) ** 2 + (d[i + 1] - fg) ** 2 + (d[i + 2] - fb) ** 2);
      dist[j] = Math.min(255, v);
    }
    // seuil : Otsu, mais abaissé si le fond est homogène (carte peu contrastée avec la table)
    const bord = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < b || x >= w - b || y < b || y >= h - b) bord.push(dist[y * w + x]);
    bord.sort((x, y) => x - y);
    const bruit = bord[Math.floor(bord.length * 0.95)] || 0;
    const s = Math.min(otsu(dist), Math.max(22, bruit * 1.6));
    let m = new Uint8Array(w * h);
    for (let j = 0; j < m.length; j++) m[j] = dist[j] > s ? 1 : 0;
    let q = quadDepuisMasque(m, w, h, false);
    if (!q) {
      // carte peu contrastée avec le fond (carte claire sur table claire) : on cherche son contour (gradient)
      const g = new Uint8Array(w * h);
      const gris = new Float32Array(w * h);
      for (let i = 0, j = 0; i < d.length; i += 4, j++) gris[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const p = y * w + x;
        const gx = gris[p - w + 1] + 2 * gris[p + 1] + gris[p + w + 1] - gris[p - w - 1] - 2 * gris[p - 1] - gris[p + w - 1];
        const gy = gris[p + w - 1] + 2 * gris[p + w] + gris[p + w + 1] - gris[p - w - 1] - 2 * gris[p - w] - gris[p - w + 1];
        g[p] = Math.min(255, Math.hypot(gx, gy) / 4);
      }
      const gb = [];
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) if (x < b || x >= w - b || y < b || y >= h - b) gb.push(g[y * w + x]);
      gb.sort((x, y) => x - y);
      const sg = Math.max(8, Math.min(otsu(g), (gb[Math.floor(gb.length * 0.97)] || 0) * 1.5));
      const me = new Uint8Array(w * h);
      for (let j = 0; j < me.length; j++) me[j] = g[j] > sg ? 1 : 0;
      q = quadDepuisMasque(me, w, h, true);
    }
    return q ? q.map((p) => [p[0] / k, p[1] / k]) : null;
  }

  /** Plus grande zone connexe du masque → 4 coins, avec contrôles de vraisemblance. */
  function quadDepuisMasque(m0, w, h, contours) {
    const r = Math.max(2, Math.round(Math.min(w, h) * (contours ? 0.02 : 0.012)));
    let m = boite(m0, w, h, r, (n) => n > 0);         // dilatation
    m = boite(m, w, h, r, (n, tot) => n === tot);      // érosion
    const lab = new Int32Array(w * h).fill(-1);
    let meilleure = -1, taille = 0;
    const pile = new Int32Array(w * h);
    for (let start = 0; start < m.length; start++) {
      if (!m[start] || lab[start] >= 0) continue;
      let sp = 0, n = 0; pile[sp++] = start; lab[start] = start;
      while (sp) {
        const p = pile[--sp]; n++;
        const x = p % w, y = (p - x) / w;
        if (x > 0 && m[p - 1] && lab[p - 1] < 0) { lab[p - 1] = start; pile[sp++] = p - 1; }
        if (x < w - 1 && m[p + 1] && lab[p + 1] < 0) { lab[p + 1] = start; pile[sp++] = p + 1; }
        if (y > 0 && m[p - w] && lab[p - w] < 0) { lab[p - w] = start; pile[sp++] = p - w; }
        if (y < h - 1 && m[p + w] && lab[p + w] < 0) { lab[p + w] = start; pile[sp++] = p + w; }
      }
      if (n > taille) { taille = n; meilleure = start; }
    }
    if (meilleure < 0 || taille < w * h * (contours ? 0.02 : 0.12)) return null;
    const pts = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (lab[p] !== meilleure) continue;
      if (x === 0 || x === w - 1 || y === 0 || y === h - 1 || lab[p - 1] !== meilleure || lab[p + 1] !== meilleure || lab[p - w] !== meilleure || lab[p + w] !== meilleure) pts.push([x, y]);
    }
    const env = enveloppe(pts);
    if (env.length < 4) return null;
    const q = ordonner(quatreCoins(env));
    const aq = airePoly(q);
    if (aq < w * h * 0.15 || aq > w * h * 0.985) return null;
    if (airePoly(env) / aq > 1.1) return null;
    if (!contours && taille / aq < 0.82) return null;
    if (contours) {
      // le contour détecté doit longer réellement les 4 côtés
      let ok = 0, tot = 0;
      for (let i = 0; i < 4; i++) {
        const a = q[i], c = q[(i + 1) % 4];
        for (let t = 0.1; t <= 0.9; t += 0.05) {
          tot++;
          const x = Math.round(a[0] + (c[0] - a[0]) * t), y = Math.round(a[1] + (c[1] - a[1]) * t);
          let trouve = false;
          for (let dy = -3; dy <= 3 && !trouve; dy++) for (let dx = -3; dx <= 3 && !trouve; dx++) {
            const xx = x + dx, yy = y + dy;
            if (xx >= 0 && yy >= 0 && xx < w && yy < h && m0[yy * w + xx]) trouve = true;
          }
          if (trouve) ok++;
        }
      }
      if (ok / tot < 0.7) return null;
    }
    const L = (a, b2) => Math.hypot(a[0] - b2[0], a[1] - b2[1]);
    const lw = (L(q[0], q[1]) + L(q[3], q[2])) / 2, lh = (L(q[0], q[3]) + L(q[1], q[2])) / 2;
    if (Math.max(lw, lh) / Math.min(lw, lh) > 2.4) return null;
    return q;
  }

  /** Matrice projective qui envoie les 4 points src sur les 4 points dst (résolution d'un système 8×8). */
  function homographie(src, dst) {
    const A = [], bv = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = src[i], [u, v] = dst[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); bv.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); bv.push(v);
    }
    for (let c = 0; c < 8; c++) {
      let p = c; for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      [A[c], A[p]] = [A[p], A[c]]; [bv[c], bv[p]] = [bv[p], bv[c]];
      for (let r = 0; r < 8; r++) {
        if (r === c) continue;
        const f = A[r][c] / A[c][c];
        for (let k2 = c; k2 < 8; k2++) A[r][k2] -= f * A[c][k2];
        bv[r] -= f * bv[c];
      }
    }
    const hh = bv.map((v, i) => v / A[i][i]);
    return [hh[0], hh[1], hh[2], hh[3], hh[4], hh[5], hh[6], hh[7], 1];
  }

  /** Redresse le quadrilatère q de l'image ; renvoie un canvas (largeur max « largeurMax »). */
  function redresser(img, q, { largeurMax = 1400, paysage = false } = {}) {
    const L = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    let lw = Math.max(L(q[0], q[1]), L(q[3], q[2])), lh = Math.max(L(q[0], q[3]), L(q[1], q[2]));
    let coins = q;
    if (paysage && lh > lw) { coins = [q[3], q[0], q[1], q[2]]; [lw, lh] = [lh, lw]; } // rotation d'un quart de tour
    const e = Math.min(1, largeurMax / lw);
    const ow = Math.round(lw * e), oh = Math.round(lh * e);
    // source réduite (≤ 2400 px) pour limiter la mémoire sur téléphone
    const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
    const ks = Math.min(1, 2400 / Math.max(W, H));
    const sc = document.createElement('canvas'); sc.width = Math.round(W * ks); sc.height = Math.round(H * ks);
    const sctx = sc.getContext('2d', { willReadFrequently: true }); sctx.drawImage(img, 0, 0, sc.width, sc.height);
    const S = sctx.getImageData(0, 0, sc.width, sc.height), sd = S.data, sw = sc.width, sh = sc.height;
    const Hm = homographie([[0, 0], [ow, 0], [ow, oh], [0, oh]], coins.map((p) => [p[0] * ks, p[1] * ks]));
    const oc = document.createElement('canvas'); oc.width = ow; oc.height = oh;
    const octx = oc.getContext('2d'); const O = octx.createImageData(ow, oh), od = O.data;
    for (let y = 0; y < oh; y++) {
      for (let x = 0; x < ow; x++) {
        const z = Hm[6] * x + Hm[7] * y + 1;
        const sx = (Hm[0] * x + Hm[1] * y + Hm[2]) / z, sy = (Hm[3] * x + Hm[4] * y + Hm[5]) / z;
        const x0 = Math.max(0, Math.min(sw - 2, Math.floor(sx))), y0 = Math.max(0, Math.min(sh - 2, Math.floor(sy)));
        const fx = Math.max(0, Math.min(1, sx - x0)), fy = Math.max(0, Math.min(1, sy - y0));
        const i00 = (y0 * sw + x0) * 4, i10 = i00 + 4, i01 = i00 + sw * 4, i11 = i01 + 4, o = (y * ow + x) * 4;
        for (let ch = 0; ch < 3; ch++) {
          od[o + ch] = (sd[i00 + ch] * (1 - fx) + sd[i10 + ch] * fx) * (1 - fy) + (sd[i01 + ch] * (1 - fx) + sd[i11 + ch] * fx) * fy;
        }
        od[o + 3] = 255;
      }
    }
    octx.putImageData(O, 0, 0);
    return oc;
  }

  const versBlob = (canvas, q = 0.9) => new Promise((res) => canvas.toBlob(res, 'image/jpeg', q));

  /** Raccourci : fichier → { blob cadré | null, quad | null, img } */
  async function cadrer(fichier, opts = {}) {
    const img = await chargerImage(fichier);
    const quad = detecter(img);
    if (!quad) return { blob: null, quad: null, img };
    return { blob: await versBlob(redresser(img, quad, opts)), quad, img };
  }

  window.Cadrage = { chargerImage, detecter, redresser, versBlob, cadrer };
})();
