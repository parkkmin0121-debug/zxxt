/* ZXXT 피팅 엔진: 치수(cm)로 몸과 옷의 입체 모양을 계산해 three.js로 그린다.
   몸·옷은 거리 함수(SDF)로 정의하고 surface nets로 면을 뽑는다. 단위는 cm, 바닥이 y=0. */
window.Fit3D = (() => {
  const PI = Math.PI, { min, max, abs, sqrt, hypot, sin, cos, atan2, floor, exp } = Math;
  const clamp = (x, a, b) => max(a, min(b, x)), mix = (a, b, t) => a + (b - a) * t;
  const ss = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const smin = (a, b, k) => { const h = max(k - abs(a - b), 0) / k; return min(a, b) - h * h * k * .25; };
  const smax = (a, b, k) => -smin(-a, -b, k);
  const rad = (c, k) => c / (2 * PI * sqrt((1 + k * k) / 2));           // 둘레 → 타원 반지름
  const circ = (a, b) => 2 * PI * sqrt((a * a + b * b) / 2);

  /* 높이별 타원을 부드럽게 이은 몸통. rows: [y, a, b, zc] 아래→위 */
  function loft(rows, box) {
    const y0 = rows[0][0], y1 = rows.at(-1)[0], n = Math.ceil((y1 - y0) * 2) + 1, T = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const y = min(y0 + i / 2, y1); let j = 0; while (j < rows.length - 2 && y > rows[j + 1][0]) j++;
      const p = rows[j], q = rows[j + 1], o = rows[j - 1] || p, r = rows[j + 2] || q, t = (y - p[0]) / (q[0] - p[0]), t2 = t * t, t3 = t2 * t;
      for (let c = 1; c < 4; c++) {
        const w = q[0] - p[0], s = (q[c] - p[c]) / w, lim = (m) => (m * s <= 0 ? 0 : abs(m) > 3 * abs(s) ? 3 * s : m);
        const m0 = lim(j ? (q[c] - o[c]) / (q[0] - o[0]) : s), m1 = lim(rows[j + 2] ? (r[c] - p[c]) / (r[0] - p[0]) : s);
        T[i * 3 + c - 1] = (2 * t3 - 3 * t2 + 1) * p[c] + (t3 - 2 * t2 + t) * w * m0 + (3 * t2 - 2 * t3) * q[c] + (t3 - t2) * w * m1;
      }
    }
    const at = (y, c) => { const f = clamp((y - y0) * 2, 0, n - 1.001), i = floor(f); return mix(T[i * 3 + c], T[min(i + 1, n - 1) * 3 + c], f - i); };
    const f = (x, y, z, g = 0) => {
      const a = at(y, 0) + g, b = at(y, 1) + g, zc = at(y, 2), q = abs(x / a), w = abs((z - zc) / b), d = ((box ? Math.cbrt(q * q * q + w * w * w) : hypot(q, w)) - 1) * min(a, b);
      const e = max(y - y1, y0 - y); return e <= 0 ? d : hypot(max(d, 0), e);
    };
    f.at = at; return f;
  }
  const cone = (x, y, z, A, B, r0, r1) => {
    const bx = B[0] - A[0], by = B[1] - A[1], bz = B[2] - A[2], t = clamp(((x - A[0]) * bx + (y - A[1]) * by + (z - A[2]) * bz) / (bx * bx + by * by + bz * bz), 0, 1);
    return hypot(x - A[0] - bx * t, y - A[1] - by * t, z - A[2] - bz * t) - mix(r0, r1, t);
  };
  /* 팔다리: 높이별 중심과 굵기를 곡선으로 이은 관 */
  const tube = (P, R) => { const q = P.map((p, i) => [p[1], R[i], p[0], p[2]]).sort((m, n) => m[0] - n[0]), t = loft(q), y0 = q[0][0], y1 = q.at(-1)[0]; return (x, y, z) => { const d = hypot(x - t.at(y, 1), z - t.at(y, 2)) - t.at(y, 0), e = max(y - y1, y0 - y); return e <= 0 ? d * .985 : hypot(max(d + 2, 0), e) - 2; }; };
  const p3 = (a, b, t, dz = 0, dx = 0) => [mix(a[0], b[0], t) + dx, mix(a[1], b[1], t), mix(a[2], b[2], t) + dz];
  const ell = (x, y, z, c, r) => { const k = hypot((x - c[0]) / r[0], (y - c[1]) / r[1], (z - c[2]) / r[2]); return (k - 1) * min(r[0], r[1], r[2]); };

  /* ── 사람: 미리 구운 모양(HUMAN)을 섞어 치수에 맞춘다 ── */
  const raw = (b, T) => { const t = atob(b), u = new Uint8Array(t.length); for (let i = 0; i < u.length; i++) u[i] = t.charCodeAt(i); return new T(u.buffer); };
  const SMN = 45; let HD = null; const SX = {};
  function hdata() { if (HD) return HD; const h = HUMAN; HD = { N: h.N, E: h.E, src: raw(h.src, Uint16Array), tri: raw(h.tri, Uint16Array), part: raw(h.part, Uint8Array), J: h.J }; HD.vt = new Uint16Array(HD.tri.length); for (let i = 0; i < HD.tri.length; i++) HD.vt[i] = HD.src[HD.tri[i]]; return HD; }
  function sexData(k) {
    if (SX[k]) return SX[k]; const d = HUMAN.sex[k], o = SX[k] = {}, b = raw(d.base.d, Uint16Array); o.base = new Float32Array(b.length); for (let i = 0; i < b.length; i++) o.base[i] = b[i] * d.base.s + d.base.o[i % 3];
    for (const n of ["fat", "thin", "c+", "c-", "w+", "w-", "p+", "p-", "s+", "s-"]) { const q = raw(d[n].d, Int8Array), f = o[n] = new Float32Array(q.length); for (let i = 0; i < q.length; i++) f[i] = q[i] * d[n].s; }
    { const h = hdata(), N = h.N, cnt = new Float32Array(N), E = new Set(), A = []; for (let i = 0; i < h.vt.length; i += 3) for (let e = 0; e < 3; e++) { const a = h.vt[i + e], c = h.vt[i + (e + 1) % 3], k = a < c ? a * 65536 + c : c * 65536 + a; if (a !== c && !E.has(k)) { E.add(k); A.push(a, c); cnt[a]++; cnt[c]++; } }
      { const f = o.base, T = new Uint8Array(N); for (let v = 0; v < N; v++) T[v] = h.part[v] === 0 || h.part[v] === 1 ? 1 : 0; for (let i = 0; i < A.length; i += 2) if (h.part[A[i]] !== h.part[A[i + 1]]) T[A[i]] = T[A[i + 1]] = 0; const el = new Float32Array(N); for (let i = 0; i < A.length; i += 2) { const a = A[i] * 3, c = A[i + 1] * 3, l = hypot(f[a] - f[c], f[a + 1] - f[c + 1], f[a + 2] - f[c + 2]); el[A[i]] += l / cnt[A[i]]; el[A[i + 1]] += l / cnt[A[i + 1]]; } for (let r = 0; r < 160; r++) { if (r === 3) for (let v = 0; v < N; v++) if (el[v] > 1.5) T[v] = 0; const g = new Float32Array(N * 3); for (let i = 0; i < A.length; i += 2) { const a = A[i] * 3, c = A[i + 1] * 3; for (let j = 0; j < 3; j++) { g[a + j] += f[c + j]; g[c + j] += f[a + j]; } } for (let v = 0; v < N; v++) if (T[v] && cnt[v]) for (let c = 0; c < 3; c++) f[v * 3 + c] = f[v * 3 + c] * .5 + g[v * 3 + c] / cnt[v] * .5; } }
      { const f = o.base, el = new Float32Array(N); for (let i = 0; i < A.length; i += 2) { const a = A[i] * 3, c = A[i + 1] * 3, l = hypot(f[a] - f[c], f[a + 1] - f[c + 1], f[a + 2] - f[c + 2]); el[A[i]] += l / cnt[A[i]]; el[A[i + 1]] += l / cnt[A[i + 1]]; }
        const Hh = f.reduce((m, v, i) => (i % 3 === 1 && i < N * 3 ? max(m, v) : m), 0); for (const sg of [-1, 1]) { let b = -1; for (let v = 0; v < N; v++) { const x = f[v * 3] * sg, y = f[v * 3 + 1] / Hh; if (h.part[v] === 0 && x > .025 * Hh && x < .085 * Hh && y > .67 && y < .77 && f[v * 3 + 2] > .03 * Hh && (b < 0 || el[v] < el[b])) b = v; } if (b < 0) continue;
          const c = [f[b * 3], f[b * 3 + 1], f[b * 3 + 2]], R1 = 3.4, R2 = 6.2, M = Array.from({ length: 6 }, () => new Float64Array(7)), bs = (x, y) => [1, x, y, x * x, y * y, x * y], L = []; for (let v = 0; v < N; v++) { if (h.part[v] !== 0) continue; const x = f[v * 3] - c[0], y = f[v * 3 + 1] - c[1], z = f[v * 3 + 2] - c[2], r = hypot(x, y); if (r > R2 || abs(z) > 5) continue; if (r > R1) { const q = bs(x, y); for (let i = 0; i < 6; i++) { for (let j = 0; j < 6; j++) M[i][j] += q[i] * q[j]; M[i][6] += q[i] * z; } } L.push([v, x, y, r]); }
          for (let i = 0; i < 6; i++) { let p = i; for (let j = i; j < 6; j++) if (abs(M[j][i]) > abs(M[p][i])) p = j; [M[i], M[p]] = [M[p], M[i]]; for (let j = 0; j < 6; j++) if (j !== i) { const k = M[j][i] / (M[i][i] || 1e-9); for (let t = i; t < 7; t++) M[j][t] -= k * M[i][t]; } } const co = M.map((r, i) => r[6] / (r[i] || 1e-9));
          for (const [v, x, y, r] of L) { const w = 1 - ss(R1 * .9, R2 * .95, r), z = bs(x, y).reduce((a, q, i) => a + q * co[i], 0); if (abs(z) < 4) f[v * 3 + 2] = mix(f[v * 3 + 2], c[2] + z, w); } } }
      for (const n of ["fat", "thin", "c+", "c-", "w+", "w-", "p+", "p-", "s+", "s-"]) { const f = o[n]; const m0 = f.slice(0, N * 3).reduce((a, v) => a + v * v, 0); for (let r = 0; r < SMN; r++) { const g = new Float32Array(N * 3); for (let i = 0; i < A.length; i += 2) { const a = A[i] * 3, c = A[i + 1] * 3; g[a] += f[c]; g[a + 1] += f[c + 1]; g[a + 2] += f[c + 2]; g[c] += f[a]; g[c + 1] += f[a + 1]; g[c + 2] += f[a + 2]; } for (let v = 0; v < N; v++) if (cnt[v]) for (let c = 0; c < 3; c++) f[v * 3 + c] = f[v * 3 + c] * .4 + g[v * 3 + c] / cnt[v] * .6; } } }
    return o;
  }
  /* 높이 y에서 몸통(또는 한쪽 다리)을 자른 단면: 볼록 둘레 = 줄자로 잰 둘레 */
  function slice(X, tris, y) {
    const P = []; for (let t = 0; t < tris.length; t += 3) for (let e = 0; e < 3; e++) { const a = tris[t + e] * 3, b = tris[t + (e + 1) % 3] * 3, ya = X[a + 1], yb = X[b + 1]; if (ya < y === yb < y) continue; const q = (y - ya) / (yb - ya); P.push([X[a] + (X[b] - X[a]) * q, X[a + 2] + (X[b + 2] - X[a + 2]) * q]); }
    if (P.length < 3) return null; P.sort((a, b) => a[0] - b[0] || a[1] - b[1]); const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]), half = (L) => { const h = []; for (const p of L) { while (h.length > 1 && cr(h.at(-2), h.at(-1), p) <= 0) h.pop(); h.push(p); } return h.slice(0, -1); };
    const h = [...half(P), ...half([...P].reverse())]; let c = 0, x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; h.forEach((p, i) => { const q = h[(i + 1) % h.length]; c += hypot(p[0] - q[0], p[1] - q[1]); x0 = min(x0, p[0]); x1 = max(x1, p[0]); z0 = min(z0, p[1]); z1 = max(z1, p[1]); });
    return { c, a: (x1 - x0) / 2, b: (z1 - z0) / 2, x: (x0 + x1) / 2, z: (z0 + z1) / 2 };
  }
  let TT = null;
  function groups() { if (TT) return TT; const h = hdata(), T = [], LG = [[], []]; for (let i = 0; i < h.vt.length; i += 3) { const p = [h.part[h.vt[i]], h.part[h.vt[i + 1]], h.part[h.vt[i + 2]]], q = [h.vt[i], h.vt[i + 1], h.vt[i + 2]]; if (p.every((v) => v === 0 || v === 1 || v === 6 || v === 7)) T.push(...q); if (p.every((v) => v === 6 || v === 8)) LG[1].push(...q); if (p.every((v) => v === 7 || v === 9)) LG[0].push(...q); } return TT = { T, LG }; }
  function makeBody(m) {
    const h = hdata(), D = sexData(m.sex), G = groups(), nv = D.base.length, X = new Float32Array(nv), J = {}, wt = { f: 0, c: 0, w: 0, p: 0, s: 0 }, k = m.h / baseH(m.sex), kg = m.kg / k ** 3, k0 = m.sex === "f" ? 47 : 62;
    wt.f = clamp((kg - k0) / (kg > k0 ? 30 : 16), -.8, 1.25);
    const build = () => { const ad = [[wt.f > 0 ? D.fat : D.thin, abs(wt.f)], [wt.c > 0 ? D["c+"] : D["c-"], abs(wt.c)], [wt.w > 0 ? D["w+"] : D["w-"], abs(wt.w)], [wt.p > 0 ? D["p+"] : D["p-"], abs(wt.p)], [wt.s > 0 ? D["s+"] : D["s-"], abs(wt.s)]]; X.set(D.base); for (const [d, w] of ad) if (w) for (let i = 0; i < nv; i++) X[i] += d[i] * w; for (let i = 0; i < nv; i++) X[i] *= k; h.J.forEach((n, i) => { const q = (h.N + h.E + i) * 3; J[n] = [X[q], X[q + 1], X[q + 2]]; }); };
    let yb, yw, yp, sc, sw, sp; const at = (y) => slice(X, G.T, y) || { c: 0, a: 1, b: 1, z: 0 };
    const meas = () => { const s = J.shL[1], c = J.hipL[1], L = s - c, scan = (a, b, f) => { let best = null, yy = 0; for (let i = 0; i <= 6; i++) { const y = mix(a, b, i / 6), q = at(y); if (!best || f(q.c, best.c)) { best = q; yy = y; } } return [best, yy]; }; [sc, yb] = scan(s - L * .28, s - L * .42, (a, b) => a > b); [sw, yw] = scan(c + L * .30, c + L * .52, (a, b) => a < b); [sp, yp] = scan(c - L * .16, c + L * .10, (a, b) => a > b); };
    build(); meas();
    const js = (h.N + h.E + h.J.indexOf("shL")) * 3; for (let i = 0; i < 24; i++) { const S0 = 2 * J.shL[0] + 5.4 * k, ds = (S0 > m.s ? -D["s-"][js] : D["s+"][js]) * 2 * k; if (abs(ds) > .1) wt.s = clamp(wt.s + (m.s - S0) / ds * .8, -2.2, 2.2); wt.c = clamp(wt.c + (m.c - sc.c) / (13 * k), -3, 3); wt.w = clamp(wt.w + (m.w - sw.c) / (13 * k), -3, 3); wt.p = clamp(wt.p + (m.p - sp.c) / (13 * k), -3, 3); if (i < 16) wt.f = clamp(wt.f + (wt.c + wt.w + wt.p) * .06, -1, .45); build(); meas(); }
    const H = m.h, shY = J.shL[1], crY = (() => { let y = 1e9; for (let v = 0; v < h.N; v++) if ((h.part[v] === 0 || h.part[v] === 6 || h.part[v] === 7) && abs(X[v * 3]) < .6 && X[v * 3 + 1] > J.knL[1]) y = min(y, X[v * 3 + 1]); return y; })(), nkY = J.neck[1] + .01 * H;
    /* 옷 계산용 표준 높이(c)와 실제 높이(r)를 잇는다 */
    const kn = [[0, 0], [.05 * H, J.anL[1]], [.285 * H, J.knL[1]], [.47 * H, crY], [.515 * H, yp], [.62 * H, yw], [.725 * H, yb], [.786 * H, shY - .4], [.848 * H, nkY], [H * 1.1, nkY + H * .252]], map = (i) => (y) => { let j = 1; while (j < kn.length - 1 && y > kn[j][i]) j++; const p = kn[j - 1], q = kn[j]; return p[1 - i] + (y - p[i]) * (q[1 - i] - p[1 - i]) / (q[i] - p[i]); }, real = map(0), canon = map(1);
    const lv = [.455, .47, .485, .5, .515, .53, .55, .57, .59, .605, .62, .64, .66, .68, .70, .715, .725, .74, .755, .77, .782, .795, .81, .822, .834, .846, .86, .875], cs = [], rows = lv.map((f) => { const s = at(real(f * H)); cs.push([f * H, s.c]); return [f * H, s.a, s.b, s.z]; });
    const torso = loft(rows, true), circAt = (y) => { let j = 1; while (j < cs.length - 1 && y > cs[j][0]) j++; const p = cs[j - 1], q = cs[j]; return mix(p[1], q[1], clamp((y - p[0]) / (q[0] - p[0]), 0, 1)); };
    const cj = (p) => [p[0], canon(p[1]), p[2]], armR = [[], []];
    const L = [-1, 1].map((s) => { const e = s > 0 ? "L" : "R"; return { s, sh: cj(J["sh" + e]), el: cj(J["el" + e]), wr: cj(J["wr" + e]), hip: cj(J["hip" + e]), kn: cj(J["kn" + e]), an: cj(J["an" + e]) }; });
    const armT = L.map((l, i) => { const e = i ? "L" : "R", A = J["sh" + e], B0 = J["el" + e], C0 = J["wr" + e], S = [[], [], [], [], [], [], [], [], []]; for (let v = 0; v < h.N; v++) { if (h.part[v] !== (i ? 2 : 3)) continue; const x = X[v * 3], y = X[v * 3 + 1], z = X[v * 3 + 2]; for (const [a, b, o] of [[A, B0, 0], [B0, C0, 4]]) { const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], t = ((x - a[0]) * d[0] + (y - a[1]) * d[1] + (z - a[2]) * d[2]) / (d[0] ** 2 + d[1] ** 2 + d[2] ** 2); if (t > .0 && t < 1) S[o + Math.round(t * 4)].push(hypot(x - a[0] - d[0] * t, y - a[1] - d[1] * t, z - a[2] - d[2] * t)); } } const R = S.map((q) => (q.length ? q.reduce((a, b) => a + b, 0) / q.length : 0)); R[0] = R[1] * 1.1; armR[i] = R; const P = R.map((_, n) => cj(n < 4 ? p3(A, B0, n / 4) : p3(B0, C0, (n - 4) / 4))); return tube(P, R.map((q) => q * 1.06)); });
    const lgc = []; const legT = L.map((l, i) => { const P = [], R = []; for (const f of [.055, .09, .14, .19, .24, .285, .33, .37, .41, .44, .462]) { const q = slice(X, G.LG[i], real(f * H)); if (!q) continue; P.push([q.x, f * H, q.z]); R.push((q.a + q.b) / 2 * 1.02); if (i) lgc.push([f * H, q.c]); } P.push([P.at(-1)[0], .53 * H, P.at(-1)[2]]); R.push(R.at(-1)); return tube(P, R); });
    const legC = (y) => { let j = 1; while (j < lgc.length - 1 && y > lgc[j][0]) j++; const p = lgc[j - 1], q = lgc[j]; return mix(p[1], q[1], clamp((y - p[0]) / (q[0] - p[0]), 0, 1)); };
    const arm = (x, y, z, i) => smin(armT[i](x, y, z), ell(x, y, z, [L[i].sh[0], L[i].sh[1] - .5, L[i].sh[2]], [armR[i][1] * 1.1, armR[i][1] * 1.1, armR[i][1] * 1.1]), 2), leg = (x, y, z, i) => legT[i](x, y, z), core = torso, legs = (x, y, z) => { const i = x < 0 ? 0 : 1; return min(leg(x, y, z, i), leg(x, y, z, 1 - i)); };
    const ca = torso.at(.725 * H, 0), pa = torso.at(.515 * H, 0), R = armR[1], u = H / 170, S = 2 * abs(J.shL[0]) + 5.4 * k, armL = hypot(J.elL[0] - J.shL[0], J.elL[1] - J.shL[1], J.elL[2] - J.shL[2]) + hypot(J.wrL[0] - J.elL[0], J.wrL[1] - J.elL[1], J.wrL[2] - J.elL[2]) + 4 * k;
    return { m, H, S, C: sc.c, W: sw.c, P: sp.c, u, k, L, J, X, real, canon, torso, core, arm, leg, legs, full: core, circAt, legC, armR: R, ca, pa, kp: .8, kc: .74, fem: m.sex === "f", rU: R[1] * 1.03, rE: R[4], rW: R[8], rT: legC(.45 * H) / 6.283, rK: legC(.285 * H) / 6.283, rC: legC(.2 * H) / 6.283, rA: legC(.06 * H) / 6.283, neckY: .848 * H, bx: S / 2 + 24, hb: max(torso.at(.725 * H, 1), torso.at(.515 * H, 1)) + 7,
      me: { shoulder: S, sleeve: armL, chest: sc.c, waist: sw.c, hip: sp.c, thigh: legC(.45 * H), arm: R[2] * 6.283, leg: real(.585 * H), neck: nkY } };
  }
  const BH = {}; function baseH(s) { if (BH[s]) return BH[s]; const b = sexData(s).base; let y = 0; for (let i = 1; i < hdata().N * 3; i += 3) y = max(y, b[i]); return BH[s] = y; }

  /* 앞판·뒤판에 덧대는 조각(주머니, 라펠, 덮개…). p: 꼭짓점[x, 표준높이], h: 두께(cm), b: 뒤판 */
  const poly = (p, x, y) => { let d = 1e9, s = 1; for (let i = 0, j = p.length - 1; i < p.length; j = i++) { const ex = p[j][0] - p[i][0], ey = p[j][1] - p[i][1], wx = x - p[i][0], wy = y - p[i][1], t = clamp((wx * ex + wy * ey) / (ex * ex + ey * ey), 0, 1), bx = wx - ex * t, by = wy - ey * t; d = min(d, bx * bx + by * by); const c1 = y >= p[i][1], c2 = y < p[j][1], c3 = ex * wy > ey * wx; if ((c1 && c2 && c3) || (!c1 && !c2 && !c3)) s = -s; } return s * sqrt(d); };
  const mir = (p) => p.map(([x, y]) => [-x, y]), rect = (x, y, w, h) => [[x - w / 2, y + h / 2], [x + w / 2, y + h / 2], [x + w / 2, y - h / 2], [x - w / 2, y - h / 2]];
  const both = (o) => [o, { ...o, p: mir(o.p) }];
  function panels(shape, B, hemY, S) {
    const H = B.H, c = (cm) => cm, P = [];
    if (shape === "shirt") P.push({ p: rect(-8.6, .738 * H, 10.5, 1).slice(0, 2).concat([[-3.35, .738 * H - 11], [-8.6, .738 * H - 12.6], [-13.85, .738 * H - 11]]), h: .16, st: .35, pk: 1 }, { p: rect(0, (hemY + .81 * H) / 2, 3.4, .81 * H - hemY), h: .16, st: .5 }, { p: rect(0, .79 * H, 60, .4), h: .1, b: 1, st: .3 });
    if (shape === "hoodie") P.push({ p: [[-9.5, hemY + 25], [9.5, hemY + 25], [16, hemY + 14], [16, hemY + 6.6], [-16, hemY + 6.6], [-16, hemY + 14]], h: .75, st: .6, pk: 1 });
    if (shape === "blazer") { const v = .635 * H; P.push(...both({ p: [[4.2, .85 * H], [9, .842 * H], [13.2, .782 * H], [10.6, .772 * H], [14.6, .757 * H], [.3, v], [1.6, v + 8]], h: .55, lap: 1 }), ...both({ p: rect(12.2, .565 * H, 14, 5.4), h: .5, pk: 1 }), { p: [[7, .737 * H], [17, .748 * H], [17, .748 * H - 2.6], [7, .737 * H - 2.6]], h: .25, pk: 1 }); }
    if (shape === "trench") { const v = .685 * H; P.push(...both({ p: [[4.4, .85 * H], [10.5, .842 * H], [15, .785 * H], [12, .772 * H], [17, .752 * H], [.4, v], [1.8, v + 8]], h: .6, lap: 1, st: .6 }), { p: [[-20, .80 * H], [-6, .775 * H], [-6, .70 * H], [-20, .69 * H]], h: .45, st: .6 }, ...both({ p: [[11, .53 * H], [15.4, .545 * H], [18, .545 * H - 17], [13.6, .53 * H - 17]], h: .45, st: .5, pk: 1 }), { p: [[-19, .79 * H], [19, .79 * H], [17, .715 * H], [0, .70 * H], [-17, .715 * H]], h: .5, b: 1, st: .6 }); }
    if (shape === "padding") P.push({ p: rect(0, (hemY + .845 * H) / 2, 2.6, .845 * H - hemY), h: .1 });
    const wt = .585 * H;
    if (shape === "denim") P.push(...both({ p: [[7.5, .487 * H + 9.4], [16.8, .487 * H + 10.6], [16.4, .487 * H - 2.4], [12, .487 * H - 5], [7.4, .487 * H - 2.4]].map(([x, y]) => [x, y + 3.6]), h: .2, b: 1, st: .55, dbl: 1, pk: 1 }), { p: [[-30, wt - 8.6], [0, wt - 11.4], [30, wt - 8.6], [30, wt - 3.8], [-30, wt - 3.8]], h: .12, b: 1, st: .5, dbl: 1 });
    if (shape === "slacks" || shape === "wide-pants") P.push(...both({ p: rect(11.5, wt - 11, 12, 1.1), h: .2, b: 1, pk: 1 }));
    return P;
  }
  const raise = (P, x, y, z, d) => { for (const q of P) { if (q.h < .3 || (q.b ? z > 0 : z < 0)) continue; if (y < q.y0 || y > q.y1) continue; const e = poly(q.p, x, y); if (e < 1) d = min(d, smax(d - q.h, e, .35)); } return d; };
  const boxP = (P) => { for (const q of P) { q.y0 = min(...q.p.map((v) => v[1])) - 1; q.y1 = max(...q.p.map((v) => v[1])) + 1; } return P; };

  /* 옷. g: {shape, circ 치수, len, idx(사이즈 순번)} · under: 안에 입은 옷들의 거리 함수 */
  const FB0 = { tee: [30, 25, 5, 40, 40], shirt: [25, 45, 10, 10, 45], knit: [60, 25, 0, 60, 30], hoodie: [70, 45, 0, 30, 40], trench: [60, 65, 15, 5, 40], blazer: [65, 75, 10, 10, 25], padding: [80, 60, 45, 5, 30], denim: [70, 80, 5, 15, 45], slacks: [40, 50, 10, 15, 35], "wide-pants": [40, 35, 10, 15, 35], skirt: [35, 60, 10, 5, 20], dress: [30, 25, 15, 25, 35] };
  const fabOf = (g) => { const b = FB0[g.shape], a = g.fab || {}, v = (k, i) => (a[k] ?? b[i]) / 100; return { th: v("th", 0), th0: b[0] / 100, sf: v("sf", 1), gl: v("gl", 2), gl0: b[2] / 100, st: v("st", 3), st0: b[3] / 100, wr: v("wr", 4) }; };
  const has = (g, k) => !(g.off || []).includes(k);
  const SH = { tee: { sl: 23, slk: 0, r: 1.75, th: .24 }, shirt: { sl: 60, r: 1.45, th: .24 }, knit: { sl: 60, r: 1.55, th: .45 }, hoodie: { sl: 61, r: 1.75, th: .6 }, trench: { sl: 62, r: 1.7, th: .45, v: .69 }, blazer: { sl: 61, r: 1.55, th: .45, v: .64 }, padding: { sl: 62, r: 1.95, th: 1.0 } };
  function makeTop(B, g, under) {
    const H = B.H, k = SH[g.shape], ease = g.chest - B.C, fb = fabOf(g), off = max(.18, k.th + (fb.th - fb.th0) * 1.5), WK = fb.wr / .4 * (1.25 - .55 * fb.sf), S = B.S, gc = B.C + 2 + max(0, ease - 2) * ({ padding: .62, hoodie: .5, trench: .46, blazer: .4 }[g.shape] || .36) * (B.fem ? .55 : 1) * (.75 + .5 * fb.sf), kk = .66, zd = mix(B.torso.at(.5 * H, 2), B.torso.at(.72 * H, 2), .35);
    const A = rad(gc, kk), hemY = B.canon(B.real(B.neckY) - g.len), T = B.torso, drop = clamp((g.shoulder - S) / 2, -1, 9), pad = g.shape === "padding", loose = clamp(ease / 34, 0, 1);
    const at = (y, c) => T.at(y, c), need = (y, c) => at(y, c) + off + (c ? .15 : 0), rows = [];
    const elastic = { knit: 1, hoodie: 1, padding: 1 }[g.shape], wf = clamp((g.waist || g.chest - 3) / g.chest * (B.fem ? .91 : .96), .7, 1.25), hug = max(0, fb.st - fb.st0) * .55, wAt = (y) => 1 + (wf - 1) * exp(-(((y - .615 * H) / (.075 * H)) ** 2)) + (wf - 1) * .45 * ss(.60 * H, .52 * H, y);
    let mb = 0, ma = 0; for (let q = max(hemY, .5 * H); q < .73 * H; q += 2) { mb = max(mb, need(q, 1) + (at(q, 2) - zd)); ma = max(ma, need(q, 0)); }
    for (const f of [0, .12, .26, .38, .5, .62, .76]) {
      const y = mix(hemY - 2, .765 * H, f), low = 1 - f, hang = elastic ? (f < .05 ? .93 : f < .2 ? 1.02 : 1) : 1 + low * (.005 + .05 * fb.sf);
      const hipN = y < .6 * H ? 1.6 : 0; const n0 = need(max(y, .5 * H), 0) + hipN * .8, n1 = need(max(y, .5 * H), 1) + hipN * 1.2, wq = wAt(y); rows.push([y, max(mix(A * hang * wq, n0, hug), n0), max(mix(A * kk * hang * wq * mix(1, .97, low), n1, hug), n1, mb * mix(.955, B.fem ? .87 : .9, clamp((1 - wq) * 6, 0, 1))), zd]);
    }
    rows.push([.765 * H, max(A * .98, need(.765 * H, 0)), max(A * kk * .93, need(.765 * H, 1)), mix(zd, at(.765 * H, 2), .5)]);
    rows.push([.795 * H, need(.795 * H, 0) + 1.2, max(need(.795 * H, 1), A * kk * .66), at(.795 * H, 2)], [.818 * H, need(.818 * H, 0) + .4, need(.818 * H, 1), at(.818 * H, 2)], [.842 * H, need(.842 * H, 0), need(.842 * H, 1), at(.842 * H, 2)], [.85 * H, need(.85 * H, 0), need(.85 * H, 1), at(.85 * H, 2)]);
    const body = loft(rows), sl = g.sleeve - 1, short = g.sleeve < 40;
    const rs0 = g.arm / 6.283, rs = max(B.rU * 1.03 + off, mix(B.rU + off, rs0, pad ? .8 : B.fem ? .36 : .6)), re = max(B.rE + off + .3, rs * (short ? .9 : .76)), rc = elastic ? B.rW + off + .5 : max(B.rW + off + .7, rs * .56);
    const hc = (x) => (g.shape === "shirt" ? 4.6 * ss(.45, 1.02, abs(x) / A) : 0);
    const cuff = g.shape === "shirt" && !short && has(g, "cuff"), rcf = max(B.rW + off + .8, rs * .56 - .15);
    const nk = g.shape === "shirt" || g.shape === "trench" ? 0 : 1;
    const sleeve = (x, y, z, i) => {
      const l = B.L[i], a = [l.sh[0] - l.s * 2.2, l.sh[1] - .4 - max(0, rs - B.rU - off) * .95, l.sh[2]], d1 = [l.el[0] - a[0], l.el[1] - a[1], l.el[2] - a[2]], n1 = hypot(...d1), d2 = [l.wr[0] - l.el[0], l.wr[1] - l.el[1], l.wr[2] - l.el[2]], n2 = hypot(...d2);
      const u1 = ((x - a[0]) * d1[0] + (y - a[1]) * d1[1] + (z - a[2]) * d1[2]) / n1, u2 = n1 + ((x - l.el[0]) * d2[0] + (y - l.el[1]) * d2[1] + (z - l.el[2]) * d2[2]) / n2, U = y > l.el[1] ? min(u1, n1) : u2;
      const end = sl + drop, w = [l.el[0] + d2[0] / n2 * (n2 + 3), l.el[1] + d2[1] / n2 * (n2 + 3), l.el[2] + d2[2] / n2 * (n2 + 3)];
      const eR = mix(re, rc, .62);
      let d = smin(cone(x, y, z, a, l.el, rs, re), cone(x, y, z, l.el, w, re, elastic ? mix(re, rc, .35) : rc), 1);
      const n = U * .62 + sin(atan2(z - l.el[2], x - l.el[0]) + l.s) * 1.5;
      if (!short) { const q = exp(-((U - n1) ** 2) / 190) * (.3 + loose * .45) * (g.shape === "knit" ? .5 : 1); d += pad ? 0 : sin(n * 1.15 + z * .5) * q * .20 * WK; d += pad ? 0 : sin(n * 1.3 + 1) * .16 * WK * ss(end - 15, end - 7, U) * (elastic ? 1 : .5) * (.4 + loose); if (elastic) d += (mix(re, rc, .8) - rc) * ss(end - 6, end - 3.5, U); }
      else d += sin(n * .7) * .10 * loose * WK * ss(4, 16, U);
      if (pad) d += .95 * (1 - abs(sin(U * PI / 7.5))) - .5;
      if (cuff) { d -= .5 * exp(-((U - end + 9.5) ** 2) / 10); const cr = cone(x, y, z, l.el, w, rcf, rcf); d = min(smax(d, U - end + 6.1, .5), smax(cr, max(U - end, end - 6.9 - U), .25)); }
      d = min(d, B.arm(x, y, z, i) - off); return smax(d, U - end, .35);
    };
    const PN = boxP(panels(g.shape, B, hemY, S).filter((p) => !p.pk || has(g, "pocket"))), CR = [];
    if (!pad) for (const s of [-1, 1]) for (const zs of [1, -1]) { const j = s * zs * .012, L = (x0, y0, x1, y1, w, am) => { const X0 = s * A * x0, Y0 = (y0 + j) * H, X1 = s * A * x1, Y1 = (y1 + j * .4) * H, l = hypot(X1 - X0, Y1 - Y0); CR.push([X0, Y0, (X1 - X0) / l, (Y1 - Y0) / l, l, w, am * WK * (.35 + loose * .8), zs, min(Y0, Y1) - 5, max(Y0, Y1) + 5]); };
      L(.98, .750, .52, .722, 1.5, .34); L(1.0, .728, .66, .690, 1.7, .26); L(1.02, .632, .50, .612, 1.8, .34); L(1.02, .604, .62, .600, 1.6, .28); if (hemY < .5 * H) L(1.0, .572, .6, .583, 1.8, .2); }
    const leaf = (x, y, z) => { if (y < .76 * H) return 9; const nc = neck[g.shape], zz = z - nc[2] - nz0, ang = atan2(abs(x), zz), sh = g.shape === "shirt", eo = (hypot(x / nc[0], zz / nc[1]) - 1) * min(nc[0], nc[1]) + max(.83 * H - y, 0) * (z > 0 ? .9 : .3), wd = sh ? 3.4 + 4.2 * exp(-((ang - .5) ** 2) / .06) : z > 0 ? -4 : 5.6; return max(eo - wd, z > 0 && sh ? .7 + max(.835 * H - y, 0) * .55 - abs(x) : -9); };
    const nw = B.torso.at(.862 * H, 0) + 1.7, nz0 = B.torso.at(.85 * H, 2), neck = { tee: [nw + 3.2, nw + 3.6, .5, 1.05, 0, 0], knit: [nw + 2.7, nw + 3, 0, 1, .25, 0], shirt: [nw + 1.9, nw + 2.1, -.3, .6, .5, .05], hoodie: [nw + 3, nw + 3.4, .2, 1.7, .5, .3], trench: [nw + 2.8, nw + 3, -.6, .95, .9, .3], blazer: [nw + 2.5, nw + 2.6, -.8, .65, .1, .2], padding: [nw + 2.6, nw + 2.8, -.4, 1.4, 1.5, .1] };
    const f = (x, y, z) => {
      const th = atan2(z, x); let d = body(x, y, z); const low = ss(.74 * H, hemY, y);
      if (!pad) { d += sin(th * 3 + 1.1) * .5 * low * low * (1 - fb.sf) * (.3 + loose) * (fb.wr / .4);
        for (const c of CR) { if (y < c[8] || y > c[9] || (z - zd) * c[7] < 0) continue; const X = x - c[0], Y = y - c[1], t = (X * c[2] + Y * c[3]) / c[4]; if (t < -.15 || t > 1) continue; const q = X * c[3] - Y * c[2], v = (q + sin(t * 5) * .5) / c[5], fd = c[6] * ss(-.15, .2, t) * ss(1, .35, t) * ss(0, 3, (z - zd) * c[7]); d += fd * (exp(-v * v) - .75 * exp(-((v - 1.5) ** 2))); } }
      else d += 1.25 * (1 - abs(sin((y - hemY) * PI / 8.2))) - .5;
      if (elastic && !pad) d += ss(hemY + 6.5, hemY + 5, y) * .5;
      const c = B.core(x, y, z) - off; d = smin(d, c + 9 * ss(.825 * H, .862 * H, y), 6.5) + .05; if (y < .56 * H) d = min(d, B.legs(x, y, z) - off + 9 * ss(.45 * H, .56 * H, y));
      const i = x < 0 ? 0 : 1; d = smin(d, sleeve(x, y, z, i), mix(1.1, 3.8, ss(.66 * H, .78 * H, y)));
      for (const q of under) { const u = q(x, y, z), pn = 5 * ss(.53 * H, .60 * H, y) * ss(.71 * H, .65 * H, y); d = min(smin(d, u - .5 + pn, mix(3.5, .15, ss(.60 * H, .72 * H, y))), u - mix(.45, .25, ss(.47 * H, .52 * H, y) * ss(.70 * H, .64 * H, y))); }
      if (g.shape === "hoodie") d = smin(d, ell(x, y, z, [0, .83 * H, nz0 - 8], [11.5, 8.2, 6.2]), 3);
      if (y > .78 * H) { /* 목선을 도려내고, 그 선을 따라 깃을 두른다 */
        const nc = neck[g.shape], zz = z - nc[2] - nz0, yn = (.829 - (g.shape === "tee" ? .0026 : .0019) * zz) * H, e = smax((hypot(x / nc[0], zz / nc[1]) - 1) * min(nc[0], nc[1]), (yn - y) * .9, 1.5), s0 = d; d = smax(d, -e, .9);
        const up = nc[4] * (g.shape === "shirt" || k.v ? 1 : 1), ring = hypot(e - nc[5] * max(s0, 0), max(abs(s0 - up) - up, 0)) - nc[3]; if (g.shape !== "shirt" && g.shape !== "tee" && g.shape !== "knit") d = smin(d, ring, 1.3);
        if (g.shape === "hoodie") d = smax(d, -ell(x, y, z, [0, .872 * H, nz0 - 5.6], [7.6, 9.5, 6.6]), 1.1);
        if (k.v) { const lf = leaf(x, y, z); d = min(d, smax(s0 - (g.shape === "shirt" ? .5 : .8), max(lf, -((hypot(x / nc[0], zz / nc[1]) - 1) * min(nc[0], nc[1])) - .3), 1.1)); }
      }
      d = raise(PN, x, y, z, d); d = smax(d, hemY + hc(x) - y, .4);
      if (k.v && z > 0) { const vy = k.v * H, w = y > vy ? (y - vy) * (g.shape === "blazer" ? .33 : .27) : 0; const o = abs(x) - w; if (y > vy - 4) d = smax(d, -max(o, vy - y) * .95, 1.2); if (y < vy && g.shape === "blazer") d = smax(d, .10 - abs(x - .5), .3); if (y < hemY + 7 && g.shape === "blazer") d = smax(d, (hemY + 7 - y) * .55 - abs(x - .5), .8); }
      return d;
    };
    f.box = [-(B.bx + 9), max(hemY - 2, 1), -B.hb - 12, B.bx + 9, .9 * H, B.hb + 12]; f.hemY = hemY;
    const seamX = g.shoulder / 2 - .3; f.PN = PN; f.R = [A * .85, rs * .9]; f.loose = loose; f.n1 = B.L[1].sh[1] - B.L[1].el[1]; f.sl = sl + drop; f.end = sl + drop;
    f.belt = .592 * H; f.loc = (x, y, z) => { const i = x < 0 ? 0 : 1, l = B.L[i], t = y > l.el[1] ? clamp((l.sh[1] - y) / (l.sh[1] - l.el[1]), -.3, 1) : 1 + clamp((l.el[1] - y) / (l.el[1] - l.wr[1]), 0, 1.4), p = t <= 1 ? [0, 1, 2].map((c) => mix(l.sh[c], l.el[c], t)) : [0, 1, 2].map((c) => mix(l.el[c], l.wr[c], t - 1));
      const U = t <= 1 ? t * hypot(l.sh[0] - l.el[0], l.sh[1] - l.el[1], l.sh[2] - l.el[2]) : hypot(l.sh[0] - l.el[0], l.sh[1] - l.el[1]) + (t - 1) * hypot(l.el[0] - l.wr[0], l.el[1] - l.wr[1], l.el[2] - l.wr[2]);
      const pt = ss(-1.4, 1.4, mix(body(x, y, z) - (B.arm(x, y, z, i) - (rs - B.rU)), abs(x) - seamX, ss(.725 * H, .795 * H, y))), el = l.el[1];
      const pit = exp(-((abs(x) - B.ca) ** 2) / 30 - ((y - .755 * H) ** 2) / 90), sd = ss(.45, .95, abs(x) / A), wa = exp(-((y - .608 * H) ** 2) / 70) * sd, dr = WK * mix(.045 + pit * .42 + wa * .30, .10 + loose * .1, pt), co = WK * mix(pit * .30 + wa * .34 + (elastic ? .6 * exp(-((y - hemY - 8) ** 2) / 14) : 0), short ? .10 : .80 * exp(-((y - el) ** 2) / 75) + (elastic ? .7 : .4) * exp(-((U - f.end + 9) ** 2) / 22) + .05, pt);
      return [x - p[0], z - p[2], U, pt, dr, co, k.v ? leaf(x, y, z) : 9]; }; f.neck = neck[g.shape]; if (g.shape === "shirt") f.hc = (x, y) => hc(x) * ss(hemY + 20, hemY + 3, y); f.nz = nz0;
    return f;
  }
  /* 여유(cm)를 판정 단계 0~4로. 화면의 글자 판정과 같은 기준을 쓴다 */
  const lvl = (e, t) => { const m = [t[0] - (t[1] - t[0]) * .5, (t[0] + t[1]) / 2, (t[1] + t[2]) / 2, (t[2] + t[3]) / 2, t[3] + (t[3] - t[2]) * .5]; if (e <= m[0]) return 0; for (let i = 1; i < 5; i++) if (e <= m[i]) return i - 1 + (e - m[i - 1]) / (m[i] - m[i - 1]); return 4; };
  const torusN = (x, y, z, cx, cy, cz, rx, rz, r) => { const k = hypot((x - cx) / rx, (z - cz) / rz); const yy = y - cy + (z - cz) * .22; return hypot((k - 1) * min(rx, rz), yy * .75) - r; };

  const WAIST = [-1, 1, 6, 10], HIP = [0, 3, 15, 24], THIGH = [0, 3, 15, 26];
  const LEG = { "wide-pants": { hem: 66, th: .66 }, slacks: { hem: 40, th: .585 }, denim: { hem: 46, th: .575 } };
  function makePants(B, g) {
    const H = B.H, q = LEG[g.shape], fb = fabOf(g), off = max(.2, .32 + (fb.th - fb.th0) * 1.2), WK = fb.wr / .4 * (1.25 - .55 * fb.sf), wc = max(g.waist, B.W + 1.6), pc = max(g.hip, B.P + 2.6), T = B.torso, top = .585 * H, hem = max(B.canon(B.real(.585 * H) - g.len), .022 * H), loose = clamp((g.hip - B.P) / 20, 0, 1);
    const wa = rad(wc, .78), pa = rad(pc, .82), rt = max(mix(B.rT + .4, g.thigh / 6.283, g.shape === "wide-pants" ? 1 : B.fem ? .45 : .7), B.rT + .4), rh = g.hem / 6.283, rk = max(mix(rt, rh, .55), B.rK + .8), stiff = g.shape === "denim" ? .75 : 1;
    const up = loft([[.462 * H, pa * .8, pa * .72, -.6], [.49 * H, pa * .98, pa * .8, T.at(.49 * H, 2)], [.52 * H, pa, pa * .82, T.at(.52 * H, 2)], [.555 * H, max(mix(pa, wa, .4), T.at(.555 * H, 0) + off), max(mix(pa * .82, wa * .78, .4), T.at(.555 * H, 1) + off), T.at(.555 * H, 2)], [top + 1, max(wa, T.at(top, 0) + off), max(wa * .78, T.at(top, 1) + off), T.at(top, 2)]]);
    const PN = boxP(panels(g.shape, B, hem, 0).filter((p) => !p.pk || has(g, "pocket")));
    const legf = (x, y, z, i) => {
      const l = B.L[i], hx = max(abs(l.hip[0]), rt * .92, max(pa, B.pa + off) - rt + .5) * l.s, kx = max(abs(l.kn[0]), rk * .98) * l.s, ax = max(abs(l.an[0]) + .3, rh * .98) * l.s;
      const n = y > l.kn[1] ? clamp((l.hip[1] - y) / (l.hip[1] - l.kn[1]), 0, 1) : 1 + clamp((l.kn[1] - y) / (l.kn[1] - hem), 0, 1);
      const cx = n < 1 ? mix(hx, kx, n) : mix(kx, ax, n - 1), cz = n < 1 ? mix(-.6, 0, n) : mix(0, -.4, n - 1), r = n < 1 ? mix(rt, rk, ss(0, 1, n) * .5 + n * .5) : mix(rk, max(rh, B.rA + 1), n - 1);
      const th = atan2(z - cz, (x - cx) * l.s); let d = hypot(x - cx, (z - cz) * .97) - r;
      d += sin(y * .52 + th * 1.6 + l.s) * .26 * WK * exp(-((y - .3 * H) ** 2) / 160) * stiff + sin(y * .75 + th * 1.2 + l.s) * .26 * WK * ss(hem + 17, hem + 3, y) * (g.shape === "wide-pants" ? .35 : 1) + sin(th * 3 + y * .02) * .28 * loose * WK * ss(.45 * H, .1 * H, y);
      if (g.shape !== "denim") d -= .55 * exp(-((th - PI / 2) ** 2) / .012) * ss(.53 * H, .47 * H, y);
      return min(d, B.leg(x, y, z, i) - off);
    };
    const f = (x, y, z) => {
      const i = x < 0 ? 0 : 1; const cut = 12 * (1 - ss(.46 * H, .56 * H, y)); let d = min(up(x, y, z) + cut * .8, B.core(x, y, z) - off + cut);
      if (y < .6 * H) { const l = min(legf(x, y, z, i), y > .4 * H ? 99 : legf(x, y, z, 1 - i)); d = smin(d, l + 9 * ss(.53 * H, .60 * H, y), mix(.2, 5, ss(.40 * H, .50 * H, y))); }
      if (y < .54 * H && y > .43 * H && z > 0) d += .3 * sin((y + abs(x) * 1.1) * .95) * exp(-((y - .485 * H) ** 2) / 30) * exp(-(x * x) / 60);
      if (y > top - 3.6) d -= .22; d = raise(PN, x, y, z, d); return smax(d, max(y - top, hem - y), .4);
    };
    f.box = [-B.pa - 18, 1, -B.hb - 9, B.pa + 18, top + 2, B.hb + 9]; f.PN = PN; f.hemY = hem; f.top = top; f.R = [pa * .9, (rt + rh) / 2]; f.loose = loose;
    f.loc = (x, y, z) => { const l = B.L[x < 0 ? 0 : 1], n = y > l.kn[1] ? clamp((l.hip[1] - y) / (l.hip[1] - l.kn[1]), 0, 1) : 1 + clamp((l.kn[1] - y) / (l.kn[1] - hem), 0, 1), hx = max(abs(l.hip[0]), rt * .92, max(pa, B.pa + off) - rt + .5) * l.s, kx = max(abs(l.kn[0]), rk * .98) * l.s, ax = max(abs(l.an[0]) + .3, rh * .98) * l.s, cx = n < 1 ? mix(hx, kx, n) : mix(kx, ax, n - 1), pt = ss(.505 * H, .47 * H, y), kn = l.kn[1], cr = exp(-((y - .485 * H) ** 2) / 70) * (z > 0 ? 1 : .7);
      return [x - cx, z, y - hem, pt, WK * (.06 + .12 * ss(.42 * H, .1 * H, y) * loose), WK * (cr * .7 + .55 * exp(-((y - kn) ** 2) / 150) * (z < 0 ? 1.4 : .7) + .8 * exp(-((y - hem - 7) ** 2) / 60) * (g.shape === "wide-pants" ? .3 : 1))]; };
    return f;
  }
  function makeSkirt(B, g, dress) {
    const H = B.H, T = B.torso, fb = fabOf(g), off = max(.22, .35 + (fb.th - fb.th0) * 1.2), WK = fb.wr / .35 * (1.25 - .55 * fb.sf), hemL = max(.05 * H, B.canon(B.real((dress ? .845 : .615) * H) - (g.len || 0))), top = dress ? .795 * H : .615 * H, hem = g.len ? hemL : dress ? .12 * H : .25 * H, pl = !dress;
    const Z = (f) => T.at(f * H, 2), need = (y, c) => T.at(max(y, .5 * H), c) + off + (c ? .6 : 0), pc = max(g.hip, B.P + 3), pa = rad(pc, .84), rows = [[hem - 2, pa * (dress ? 1.5 : 1.38), pa * (dress ? 1.32 : 1.24), Z(.5) * .6], [mix(hem, .5 * H, .6), pa * 1.16, pa * 1.01, Z(.5) * .8], [.515 * H, max(pa, B.pa + 1.4), max(pa * .84, B.pa * .82 + 1.6), Z(.515)]];
    if (dress) { const ca = rad(max(g.chest, B.C + 1.5), .77); rows.push([.62 * H, max(mix(ca, need(.62 * H, 0), .92), need(.62 * H, 0)), max(mix(ca * .77, need(.62 * H, 1), .92), need(.62 * H, 1)), Z(.62)], [.725 * H, max(ca, need(.725 * H, 0)), max(ca * .77, need(.725 * H, 1)), Z(.725)], [.80 * H, need(.80 * H, 0), need(.80 * H, 1), Z(.80)], [.845 * H, need(.842 * H, 0), need(.842 * H, 1), Z(.842)]); }
    else { const wa = rad(max(g.waist, B.W + 1.4), .78); rows.push([.57 * H, max(mix(pa, wa, .5), need(.57 * H, 0)), max(mix(pa * .84, wa * .78, .5), need(.57 * H, 1)), Z(.57)], [top + 1, max(wa, need(top, 0)), max(wa * .78, need(top, 1)), Z(.615)]); }
    const lo = loft(rows);
    const f = (x, y, z) => {
      const th = atan2(z, x), fl = ss(dress ? .6 * H : top - 4, hem, y); let d = lo(x, y, z);
      if (pl) d += ((((th * 14 / PI) % 1 + 1) % 1 < .82 ? ((((th * 14 / PI) % 1) + 1) % 1) / .82 : (1 - (((th * 14 / PI) % 1) + 1) % 1) / .18) - .5) * 1.5 * (.16 + fl); else d += (sin(th * 5 + 1) * 1.5 + sin(th * 8 + y * .02) * .4) * fl * (1.2 - fb.sf * .8);
      d = smin(d, B.core(x, y, z) - off - (dress ? .5 : 0) + 9 * ss(.825 * H, .862 * H, y) + 9 * (1 - ss(.47 * H, .56 * H, y)), 4);
      if (dress && y > .74 * H) { d = smax(d, abs(x) - mix(B.S / 2 - 3.2, B.S * .29, ss(.74 * H, .81 * H, y)), 1.4); d = smax(d, -ell(x, y, z, [0, .885 * H, 1.5], [8.8, 15, 13]), .8); }
      return smax(d, max(y - (dress ? .86 * H : top), hem - y), .4);
    };
    const w = pa * 1.7 + 5; f.box = [-w, hem - 2, -w, w, (dress ? .87 : .63) * H, w]; f.PN = []; f.hemY = hem; f.top = top; f.R = [pa, pa]; f.loose = dress ? .5 : .2; f.dress = dress; f.loc = (x, y, z) => [x, z, y - hem, 0, WK * (dress ? .05 + .12 * ss(.6 * H, .2 * H, y) : .05), WK * (dress ? .4 * exp(-((y - .62 * H) ** 2) / 60) * ss(3, 11, abs(x)) : .04)]; return f;
  }

  /* 거리 함수 → 면 (surface nets). 표면에서 먼 덩어리는 건너뛴다. */
  function mesh(f, box, v) {
    const nx = Math.ceil((box[3] - box[0]) / v) + 2, ny = Math.ceil((box[4] - box[1]) / v) + 2, nz = Math.ceil((box[5] - box[2]) / v) + 2, D = new Float32Array(nx * ny * nz), K = 4, ox = box[0] - v / 2, oy = box[1] - v / 2, oz = box[2] - v / 2, id = (i, j, k) => i + nx * (j + ny * k);
    for (let k = 0; k < nz; k += K) for (let j = 0; j < ny; j += K) for (let i = 0; i < nx; i += K) {
      const c = f(ox + (i + 1.5) * v, oy + (j + 1.5) * v, oz + (k + 1.5) * v), far = abs(c) > v * K * 1.5;
      for (let c3 = k; c3 < min(k + K, nz); c3++) for (let c2 = j; c2 < min(j + K, ny); c2++) for (let c1 = i; c1 < min(i + K, nx); c1++) D[id(c1, c2, c3)] = far ? c : f(ox + c1 * v, oy + c2 * v, oz + c3 * v);
    }
    const V = new Int32Array(D.length).fill(-1), P = [], I = [], o = [1, nx, nx * ny];
    for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const b = id(i, j, k); let n = 0, X = 0, Y = 0, Z = 0, m = 0;
      for (let q = 0; q < 8; q++) if (D[b + (q & 1) + (q >> 1 & 1) * nx + (q >> 2) * o[2]] < 0) m |= 1 << q;
      if (!m || m === 255) continue;
      for (let q = 0; q < 8; q++) for (let ax = 0; ax < 3; ax++) if (!(q >> ax & 1)) { const r = q | 1 << ax; if ((m >> q & 1) === (m >> r & 1)) continue; const g = (s) => D[b + (s & 1) + (s >> 1 & 1) * nx + (s >> 2) * o[2]], t = g(q) / (g(q) - g(r)); X += (q & 1) + (ax === 0 ? t : 0); Y += (q >> 1 & 1) + (ax === 1 ? t : 0); Z += (q >> 2) + (ax === 2 ? t : 0); n++; }
      V[b] = P.length / 3; P.push(ox + (i + X / n) * v, oy + (j + Y / n) * v, oz + (k + Z / n) * v);
    }
    for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
      const b = id(i, j, k), s = D[b] < 0;
      for (let ax = 0; ax < 3; ax++) { if (s === D[b + o[ax]] < 0) continue; const u = o[(ax + 1) % 3], w = o[(ax + 2) % 3], a = V[b], c = V[b - u], d = V[b - u - w], e = V[b - w]; if (a < 0 || c < 0 || d < 0 || e < 0) continue; s ? I.push(a, c, d, a, d, e) : I.push(a, d, c, a, e, d); }
    }
    const N = new Float32Array(P.length), h = .35;
    for (let i = 0; i < P.length; i += 3) {
      let x = P[i], y = P[i + 1], z = P[i + 2], gx, gy, gz, l;
      for (let r = 0; r < 2; r++) { gx = f(x + h, y, z) - f(x - h, y, z); gy = f(x, y + h, z) - f(x, y - h, z); gz = f(x, y, z + h) - f(x, y, z - h); l = hypot(gx, gy, gz) || 1; gx /= l; gy /= l; gz /= l; if (!r) { const s = clamp(f(x, y, z), -v * .45, v * .45); const X = x - gx * s, Y = y - gy * s, Z = z - gz * s; if (abs(f(X, Y, Z)) < abs(s) * .8) { x = X; y = Y; z = Z; } } }
      P[i] = x; P[i + 1] = y; P[i + 2] = z; N[i] = gx; N[i + 1] = gy; N[i + 2] = gz;
    }
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(P, 3)); g.setAttribute("normal", new THREE.BufferAttribute(N, 3)); g.setIndex(I); return g;
  }

  /* ── 원단: 작은 결을 그려 둔 타일(높이 지도) ── */
  const TILE = {}, FT = { folds: null };
  function tile(kind) {
    if (TILE[kind]) return TILE[kind]; const n = 256, c = document.createElement("canvas"); c.width = c.height = n; const g = c.getContext("2d"), im = g.createImageData(n, n), hs = (a, b) => { const v = sin(a * 127.1 + b * 311.7) * 43758.5; return v - floor(v); };
    const F = { /* u, v: 0~1 타일 좌표 → 높이 0~1 */
      knit: (u, v) => { const N = 8, x = u * N, i = floor(x), fx = x - i - .5, w = v * 10 + abs(fx) * 1.55, fy = w - floor(w), yarn = sqrt(max(0, 1 - ((abs(fx) - .25) / .26) ** 2)); return yarn * (.55 + .45 * sin(fy * PI)) + .06 * sin(w * 40 + fx * 30); },
      twill: (u, v) => { const N = 24, a = (u + v) * N, f = a - floor(a), t = v * N * 2, s = hs(floor(u * N * 2) % (N * 2), floor(v * N * 2) % (N * 2)); return .3 + .6 * sin(f * PI) ** .7 * (.85 + .15 * sin(t * 2 * PI)) + .12 * (s - .5); },
      weave: (u, v) => { const N = 32, x = u * N, y = v * N, o = (floor(x) + floor(y)) & 1, fx = sin((x - floor(x)) * PI), fy = sin((y - floor(y)) * PI); return o ? fx * .55 + .45 * sqrt(fy) : fy * .55 + .45 * sqrt(fx); },
      jersey: (u, v) => { const N = 30, x = u * N, f = x - floor(x) - .5, w = v * 40 + abs(f) * 1.2; return .45 + .4 * (1 - abs(abs(f) - .25) * 4) * (.6 + .4 * sin(w * 2 * PI)) ; },
      wool: (u, v) => { const N = 26, a = (u + v) * N, f = a - floor(a), x = floor(u * 90), y = floor(v * 90); return .35 + .3 * sin(f * PI) + .35 * hs(x % 90, y % 90); },
      nylon: (u, v) => { const N = 40; return .5 + .12 * (sin(u * N * 2 * PI) + sin(v * N * 2 * PI)); } }[kind];
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const h = clamp(F((x + .5) / n, (y + .5) / n), 0, 1) * 255, i = (y * n + x) * 4; im.data[i] = im.data[i + 1] = im.data[i + 2] = h; im.data[i + 3] = 255; } g.putImageData(im, 0, 0);
    const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; return TILE[kind] = t;
  }
  /* sz: 타일 한 변(cm), h: 결 높이, ro: 거칠기, fz: 보풀 빛, wr: 주름 크기, dk: 골 어둡기 */
  const FAB = { tee: { k: "jersey", sz: 4.2, h: .035, ro: .86, fz: .22, wr: .85, dk: .20 }, hoodie: { k: "jersey", sz: 6, h: .06, ro: .92, fz: .5, wr: .95, dk: .24, mel: .22 }, shirt: { k: "weave", sz: 3.4, h: .03, ro: .7, fz: .12, wr: .85, dk: .14, mel: .06 }, knit: { k: "knit", sz: 5.6, h: .26, ro: .95, fz: .7, wr: .6, dk: .62 }, blazer: { k: "wool", sz: 5, h: .05, ro: .88, fz: .42, wr: .5, dk: .28, mel: .10 }, trench: { k: "twill", sz: 4.2, h: .035, ro: .72, fz: .16, wr: .7, dk: .20 }, padding: { k: "nylon", sz: 3, h: .012, ro: .5, fz: .10, wr: .22, dk: .05 }, denim: { k: "twill", sz: 4.6, h: .06, ro: .86, fz: .15, wr: .85, dk: .42 }, slacks: { k: "wool", sz: 3.6, h: .03, ro: .8, fz: .25, wr: .6, dk: .2, mel: .05 }, "wide-pants": { k: "wool", sz: 3.6, h: .03, ro: .82, fz: .25, wr: .7, dk: .2, mel: .05 }, skirt: { k: "weave", sz: 3, h: .02, ro: .66, fz: .2, wr: .5, dk: .12 }, dress: { k: "weave", sz: 2.6, h: .015, ro: .58, fz: .24, wr: .9, dk: .1 } };
  const lumOf = (h) => parseInt(h.slice(1, 3), 16) * .3 + parseInt(h.slice(3, 5), 16) * .6 + parseInt(h.slice(5, 7), 16) * .1;
  /* 앞판(왼쪽)·뒤판(오른쪽)에 솔기·박음질·덧댄 조각을 그린 두 장: 색, 높이 */
  function sheet(shape, B, f, hex) {
    const H = B.H, y0 = f.box[1] - 1, y1 = f.box[4] + 1, s = innerWidth < 768 ? 8 : 12, W = 80, mk = () => { const c = document.createElement("canvas"); c.width = W * 2 * s; c.height = Math.ceil((y1 - y0) * s); const g = c.getContext("2d"); g.lineCap = "round"; g.lineJoin = "round"; return [c, g]; }, [cc, C] = mk(), [hc, K] = mk(); K.fillStyle = "rgb(128,128,128)"; K.fillRect(0, 0, hc.width, hc.height);
    const lum = lumOf(hex), dark = lum < 70, ink = dark ? "rgba(0,0,0,.55)" : "rgba(30,22,14,.34)", thread = shape === "denim" ? "#c78a43" : dark ? "rgba(255,255,255,.20)" : "rgba(255,255,255,.55)";
    const side = (b) => { for (const g of [C, K]) { g.setTransform(b ? -s : s, 0, 0, -s, (b ? 1.5 : .5) * W * s, y1 * s); g.beginPath(); } }, path = (g, p, close) => { g.beginPath(); p.forEach((q, i) => (i ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1]))); if (close) g.closePath(); };
    const seam = (p, w = .16) => { path(C, p); C.strokeStyle = ink; C.lineWidth = w; C.stroke(); path(K, p); K.strokeStyle = "rgb(70,70,70)"; K.lineWidth = w * 2.2; K.stroke(); };
    const stitch = (p, close, col = thread) => { for (const g of [C, K]) g.setLineDash([.30, .17]); path(K, p, close); K.strokeStyle = "rgb(92,92,92)"; K.lineWidth = .26; K.stroke(); path(C, p, close); C.strokeStyle = col; C.lineWidth = .11; C.stroke(); for (const g of [C, K]) g.setLineDash([]); };
    const inset = (p, d) => { const cx = p.reduce((a, q) => a + q[0], 0) / p.length, cy = p.reduce((a, q) => a + q[1], 0) / p.length; return p.map((q, i) => { const a = p[(i + p.length - 1) % p.length], b = p[(i + 1) % p.length], n = (u, v) => { const x = v[1] - u[1], y = u[0] - v[0], l = hypot(x, y) || 1, sg = (x * (cx - u[0]) + y * (cy - u[1])) > 0 ? 1 : -1; return [x / l * sg, y / l * sg]; }, n1 = n(a, q), n2 = n(q, b), k = 1 + n1[0] * n2[0] + n1[1] * n2[1]; return [q[0] + (n1[0] + n2[0]) / max(k, .35) * d, q[1] + (n1[1] + n2[1]) / max(k, .35) * d]; }); };
    const panel = (q) => { side(q.b); path(K, q.p, 1); K.fillStyle = "rgb(168,168,168)"; K.fill(); K.strokeStyle = "rgb(84,84,84)"; K.lineWidth = .3; K.stroke(); path(C, q.p, 1); C.strokeStyle = ink; C.lineWidth = .2; C.stroke(); C.save(); C.shadowColor = "rgba(0,0,0,.45)"; C.shadowBlur = .9 * s; C.shadowOffsetY = .35 * s; C.strokeStyle = "rgba(0,0,0,.12)"; C.lineWidth = .1; C.stroke(); C.restore(); if (q.lap) { C.fillStyle = dark ? "rgba(255,255,255,.012)" : "rgba(0,0,0,.05)"; C.fill(); } if (q.st) { stitch(inset(q.p, q.st), 1); if (q.dbl) stitch(inset(q.p, q.st + .55), 1); } };
    const wt = f.top || 0, hem = f.hemY;
    if (shape === "denim" || shape === "slacks" || shape === "wide-pants") { side(0); /* 앞 지퍼 덮개와 앞주머니 */
      seam([[0, wt - 3.8], [0, .47 * H]], .2); const fly = [[3.4, wt - 3.9], [3.4, wt - 15], [2.4, wt - 18.5], [.2, wt - 20.5]]; stitch(fly); if (shape === "denim") stitch(fly.map(([x, y]) => [x + .55, y + .2]));
      for (const x of [-1, 1]) { if (shape === "denim") { const p = []; for (let t = 0; t <= 1; t += .08) p.push([x * (7.5 + 13 * t), wt - 3.9 - 9.5 * sin(t * PI / 2) ** 1.4]); seam(p, .2); stitch(p.map(([a, b]) => [a - x * .1, b - .5])); stitch(p.map(([a, b]) => [a - x * .2, b - 1.05])); const q = [[x * 12.5, wt - 5.4], [x * 18.5, wt - 6.4]]; seam(q, .14); stitch(q.map(([a, b]) => [a, b - .4])); } else { const p = [[x * 11.5, wt - 4], [x * 16.5, wt - 20]]; seam(p, .26); stitch(p.map(([a, b]) => [a - x * .6, b])); if (shape === "wide-pants") for (const q of [5.2, 8]) seam([[x * q, wt - 3.8], [x * (q + .3), wt - 17]], .34); } }
      side(1); seam([[0, wt - 3.8], [0, .47 * H]], .2); if (shape === "denim") { stitch([[.5, wt - 11], [.5, .47 * H]]); C.fillStyle = "#8a5a34"; C.fillRect(1.5, wt - 3.4, 6.6, 3); C.save(); C.scale(-1, -1); C.fillStyle = "rgba(40,20,8,.85)"; C.font = "italic 900 1.9px Arial"; C.textAlign = "center"; C.fillText("ZXXT", -4.8, -(wt - 2.55)); C.restore(); K.fillStyle = "rgb(170,170,170)"; K.fillRect(1.5, wt - 3.4, 6.6, 3); } else { for (const x of [-1, 1]) seam([[x * 9, wt - 3.8], [x * 9.6, wt - 9.6]], .16); } }
    if (shape === "trench" || shape === "blazer") { side(1); seam([[0, .84 * H], [0, hem]], .2); if (shape === "blazer") for (const x of [-1, 1]) seam([[x * 15, .77 * H], [x * 11, .66 * H], [x * 11.5, hem]], .16); side(0); if (shape === "blazer") for (const x of [-1, 1]) seam([[x * 10.5, .72 * H], [x * 9.8, .58 * H]], .16); else { seam([[6.5, .685 * H], [6.5, hem]], .24); stitch([[5.9, .68 * H], [5.9, hem]]); } }
    if (shape === "padding") { side(0); K.fillStyle = "rgb(176,176,176)"; K.fillRect(-1.5, hem, 3, .9 * H - hem); C.fillStyle = dark ? "rgba(0,0,0,.35)" : "rgba(0,0,0,.10)"; C.fillRect(-1.5, hem, 3, .9 * H - hem); for (const x of [-1, 1]) { const p = [[x * 12.5, hem + 23], [x * 17, hem + 8]]; seam(p, .5); stitch(p.map(([a, b]) => [a - x * .8, b])); } }
    if (shape === "dress") { side(0); for (const x of [-1, 1]) { seam([[x * 14, .715 * H], [x * 8.4, .722 * H]], .12); seam([[x * 7.6, .625 * H], [x * 7.6, .69 * H]], .12); } side(1); seam([[0, .84 * H], [0, .5 * H]], .24); }
    if (shape === "skirt") { side(1); seam([[0, wt], [0, wt - 18]], .24); }
    if (shape === "tee") { side(1); C.fillStyle = "rgba(0,0,0,.0)"; }
    for (const q of f.PN) panel(q);
    if (shape === "shirt") { side(0); for (const y of [0]) stitch([[-1.25, .81 * H], [-1.25, hem]]); }
    const T = (c, srgb) => { const t = new THREE.CanvasTexture(c); t.anisotropy = 8; return t; }; return { c: T(cc), h: T(hc), y0, y1 };
  }
  /* 허리밴드·밑단·소맷단처럼 몸을 한 바퀴 도는 것. 높이 v(밑단에서 cm)마다 R:높이 G:선 B:골지 A:박음질 */
  function bands(shape, f) {
    const n = 1024, L = 160, c = new Uint8Array(n * 2 * 4), put = (col, a, b, ch, v) => { for (let i = max(0, floor(a / L * n)); i < min(n, b / L * n); i++) c[(i * 2 + col) * 4 + ch] = v; }; for (let i = 0; i < n * 2; i++) c[i * 4] = 128;
    const line = (k, y) => { put(k, y - .14, y + .14, 1, 255); put(k, y - .22, y + .22, 0, 70); }, st = (k, y) => has(f.g, 'stitch') && put(k, y - .09, y + .09, 3, 255), top = f.top ? f.top - f.hemY : 0, e = f.end || 0;
    const rib = (k, a, b) => { put(k, a, b, 2, 255); line(k, k ? a : b); };
    if (shape === "tee") { st(0, 2.2); st(0, 2.7); line(0, 2.95); st(1, e - 2); st(1, e - 2.5); line(1, e - 2.8); }
    if (shape === "shirt") { st(0, .9); line(0, 1.2); line(1, e - 6.4); st(1, e - 6); st(1, e - .7); put(1, e - 6.3, e + 3, 0, 160); }
    if (shape === "knit") { rib(0, -2, 6); rib(1, e - 6.5, e + 4); } if (shape === "hoodie") { rib(0, -2, 6); rib(1, e - 6.5, e + 4); st(0, 6.7); st(1, e - 7.2); }
    if (shape === "blazer") { line(0, .5); line(1, e - .6); } if (shape === "trench") { st(0, 3); st(0, 3.4); { const b = f.belt - f.hemY; put(0, b - 2.1, b + 2.1, 0, 200); line(0, b - 2.2); line(0, b + 2.2); st(0, b - 1.7); st(0, b + 1.7); } line(1, e - 9); line(1, e - 5.6); put(1, e - 9, e - 5.6, 0, 176); st(1, e - 8.6); st(1, e - 6); }
    if (shape === "padding") { put(0, -2, 3.4, 0, 150); line(0, 3.6); line(1, e - 3.2); }
    if (shape === "denim") { line(0, top - 3.8); st(0, top - 3.35); st(0, top - .5); put(0, top - 3.7, top + 2, 0, 165); st(0, 1.5); line(0, 1.85); st(1, 1.5); line(1, 1.85); }
    if (shape === "slacks" || shape === "wide-pants") { line(0, top - 3.8); put(0, top - 3.7, top + 2, 0, 160); line(1, 3.6); } if (shape === "skirt") { line(0, top - 3.4); put(0, top - 3.3, top + 2, 0, 165); st(0, 1.2); }
    if (shape === "dress") line(0, .625 * (f.box[4] / .87) - f.hemY);
    const t = new THREE.DataTexture(c, 2, n, THREE.RGBAFormat); t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true; return t;
  }
  function cloth(hex, shape, B, f, loose) {
    const F = FAB[shape], fb = fabOf(f.g || { shape }), sh = sheet(shape, B, f, hex), bd = bands(shape, f), lum = lumOf(hex); if (!FT.folds) { const i = new Image(), t = FT.folds = new THREE.Texture(i); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; i.onload = () => { t.needsUpdate = true; tick(); }; i.src = "t/folds.webp"; }
    const m = new THREE.MeshStandardMaterial({ color: lin(hex), roughness: clamp(F.ro + .12 - (fb.gl - fb.gl0) * .75 - fb.gl0 * .3, .22, 1), side: THREE.DoubleSide, envMapIntensity: .5 + fb.gl * .7 }), pants = shape === "denim" || shape === "slacks" || shape === "wide-pants", H = B.H; m.extensions = { derivatives: true }; m.userData = { id: "c", tex: [sh.c, sh.h, bd] };
    const U = { tF: { value: tile(F.k) }, tW: { value: FT.folds }, tC: { value: sh.c }, tH: { value: sh.h }, tB: { value: bd }, uZ: { value: new THREE.Vector2(B.torso.at(.66 * B.H, 2), f.hemY) }, uSm: { value: .752 * B.H }, uY: { value: new THREE.Vector2(sh.y0, sh.y1) }, uR: { value: new THREE.Vector2(...f.R) }, uTh: { value: new THREE.Color(shape === "denim" ? "#c78a43" : hex).convertSRGBToLinear() } };
    if (shape !== "denim") U.uTh.value.lerp(new THREE.Color(lum < 70 ? 1 : 1, 1, 1), lum < 70 ? .10 : .4);
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, U); s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nattribute vec4 q4;attribute vec4 wr;varying vec4 vQ,vR;varying vec3 vNo,vO;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvQ=q4;vR=wr;vNo=normal;vO=position;");
      const n1 = (x) => x.toFixed(3), fs = `
uniform sampler2D tF,tW,tC,tH,tB;uniform vec2 uY,uR;uniform vec3 uTh;uniform float uSm;varying vec4 vQ,vR;varying vec3 vNo,vO;uniform vec2 uZ;
vec2 suv(vec4 q,vec4 r,vec3 o){return q.w>.5?vec2(atan(q.x,q.y)*uR.y,q.z):vec2(atan(o.x,o.z-uZ.x)*uR.x,r.z-uZ.y);}
vec2 shUv(vec3 o,float y){return vec2((o.x*(vNo.z<0.?-1.:1.)+40.)/160.+(vNo.z<0.?.5:0.),(y-uY.x)/(uY.y-uY.x));}
float hWr(vec2 u,vec4 r,float p){vec3 w=texture2D(tW,(u+vec2(p*17.,0.))/52.).rgb-.5;vec3 w2=texture2D(tW,(u.yx*vec2(1.,-1.)+vec2(9.,p*31.))/71.).rgb-.5;return ${n1(F.wr)}*(w.r*r.x*3.1+w.g*r.y*2.6+w2.b*.18*(r.x+r.y));}
float rib(vec2 u){return .5+.5*cos(u.x*${shape === "knit" ? "7.4" : "11.0"});}
float hAll(vec4 q,vec4 r,vec3 o){vec2 u=suv(q,r,o);float p=step(.5,q.w);vec4 b=texture2D(tB,vec2(p*.5+.25,(u.y+.0)/160.));
  float h=hWr(u,r,p)*(1.-b.b*.75)${pants ? '*smoothstep(.02,.45,abs(q.w-.5))' : ''};h+=(texture2D(tF,u/${n1(F.sz)}).r-.5)*${n1(F.h)}*(1.-b.b);h+=b.b*rib(u)*${shape === "knit" ? ".30" : ".12"};h+=(b.r-.502)*.9;
  float fz=smoothstep(.12,.4,abs(vNo.z))*(1.-smoothstep(.35,.6,q.w)*${pants ? "0." : "1."});h+=(texture2D(tH,shUv(o,r.z)).r-.502)*.95*fz;
  ${pants ? "" : "h-=.13*exp(-pow((q.w-.5)/.10,2.))*smoothstep(uSm-4.,uSm,r.z);"}
  float sa=abs(u.x)/mix(uR.x,uR.y,p);h-=${shape === "skirt" ? "0." : ".07"}*exp(-pow((sa-1.5708)*mix(uR.x,uR.y,p)/.13,2.));${shape === 'shirt' || shape === 'trench' || shape === 'blazer' ? 'h+=.42*(1.-smoothstep(-.18,.10,r.w));' : ''}${shape === 'padding' ? 'float qv=mod(u.y+(p>.5?0.:.0),p>.5?7.5:8.2);float qd=min(qv,(p>.5?7.5:8.2)-qv);h-=.55*exp(-qd*qd/.16);h+=(texture2D(tW,u/vec2(17.,60.)).r-.5)*1.25*exp(-qd*qd/5.);' : ''}return h;}
float gH=0.,gF=0.;vec4 gB=vec4(0.),gC=vec4(0.);`;
      s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\n" + fs).replace("#include <color_fragment>", `#include <color_fragment>
        vec2 u=suv(vQ,vR,vO);float p=step(.5,vQ.w);gB=texture2D(tB,vec2(p*.5+.25,u.y/160.));gF=texture2D(tF,u/${n1(F.sz)}).r;float wv=hWr(u,vR,p);
        float fz=smoothstep(.12,.4,abs(vNo.z))*(1.-smoothstep(.35,.6,vQ.w)*${pants ? "0." : "1."});gC=texture2D(tC,shUv(vO,vR.z))*vec4(1.,1.,1.,fz);
        vec3 c=diffuseColor.rgb;float lg=dot(texture2D(tW,u/140.+.3).rgb,vec3(.33));
        ${F.mel ? `float ml=fract(sin(dot(floor(vec2(u.x*26.,u.y*5.5)),vec2(12.98,78.23)))*43758.5),m2=fract(sin(dot(floor(vec2(u.x*9.,u.y*22.)),vec2(39.3,11.1)))*24634.6);c*=1.+${n1(F.mel)}*(ml+m2-1.);` : ""}
        ${shape === "denim" ? `float wf=fract(sin(dot(floor(u*vec2(16.,11.)),vec2(12.98,78.23)))*43758.5);float fd=.75*exp(-pow((vR.z-${n1(.36 * H)})/${n1(.085 * H)},2.))*smoothstep(.25,.95,vNo.z)+.45*exp(-pow((vR.z-${n1(.47 * H)})/9.,2.))*smoothstep(.2,.9,-vNo.z)+.22*exp(-pow((vR.z-${n1(.285 * H)})/9.,2.))*smoothstep(.3,.9,vNo.z);fd+=clamp(wv,-.2,.9)*.55;fd=clamp(fd+(lg-.5)*.5,0.,1.);c=mix(c,vec3(dot(c,vec3(.3,.5,.2)))*1.2+vec3(.17,.20,.25),fd*.55);c*=.80+.42*gF+.12*(wf-.5);c=mix(c,c*1.7+.012,smoothstep(.0,.35,gB.g)*.25);` : `c*=1.+(lg-.5)*.10;`}
        c*=1.-${n1(F.dk)}*(1.-gF);c*=1.+clamp(wv,-1.,.6)*.20;
        c*=mix(1.,.62+.42*rib(u),gB.b*(1.-smoothstep(.5,1.6,fwidth(u.x)*7.4)));c*=1.-.14*gB.b;c*=1.-.5*gB.g;
        float sd=step(.36,fract((u.x+u.y*.02)*2.1));c=mix(c,uTh,gB.a*sd*${shape === "denim" ? ".9" : ".55"});
        ${pants ? "" : "c*=1.-.38*exp(-pow((vQ.w-.5)/.07,2.))*smoothstep(uSm-4.,uSm,vR.z);"}float sa=abs(u.x)/mix(uR.x,uR.y,p);c*=1.-${shape === "skirt" ? "0." : ".22"}*exp(-pow((sa-1.5708)*mix(uR.x,uR.y,p)/.11,2.));
        ${shape === 'shirt' || shape === 'trench' || shape === 'blazer' ? `c*=1.-.45*exp(-pow(max(vR.w,0.)/.55,2.))*step(0.,vR.w);c*=1.-.35*exp(-pow(vR.w/.09,2.));${shape === 'blazer' ? '' : 'c=mix(c,uTh,.6*step(.36,fract((vO.x+vO.y+vO.z)*1.6))*exp(-pow((vR.w+.55)/.07,2.)));'}` : ''}${shape === 'padding' ? 'float qv=mod(u.y,p>.5?7.5:8.2);float qd=min(qv,(p>.5?7.5:8.2)-qv);c*=1.-.4*exp(-qd*qd/.03);' : ''}vec3 cc=pow(gC.rgb/max(gC.a>0.?1.:1.,.01),vec3(2.2));c=mix(c,cc,gC.a);if(!gl_FrontFacing)c*=.42;diffuseColor.rgb=c;`)
        .replace("#include <normal_fragment_maps>", `{vec3 sp=-vViewPosition;vec3 sx=dFdx(sp),sy=dFdy(sp);float h0=hAll(vQ,vR,vO);vec4 qx=vQ+dFdx(vQ),qy=vQ+dFdy(vQ);float hx=hAll(qx,vR+dFdx(vR),vO+dFdx(vO))-h0,hy=hAll(qy,vR+dFdy(vR),vO+dFdy(vO))-h0;
          float wrap=step(length(vec2(hx,hy)),2.5);vec3 ga=cross(sy,normal),gb=cross(normal,sx);float dt=dot(sx,ga)*(float(gl_FrontFacing)*2.-1.);vec3 gr=sign(dt)*(hx*ga+hy*gb)*wrap;float gl=length(gr),mx=abs(dt)*1.7;if(gl>mx)gr*=mx/gl;normal=normalize(abs(dt)*normal-gr);}`)
        .replace("gl_FragColor = vec4( outgoingLight, diffuseColor.a );", `float fr=pow(1.-clamp(dot(normalize(vViewPosition),normal),0.,1.),2.6);outgoingLight+=(diffuseColor.rgb*.75+.035)*fr*${n1(F.fz)};gl_FragColor = vec4( outgoingLight, diffuseColor.a );`);
    };
    m.customProgramCacheKey = () => shape + n1k(H); return moving(m, loose);
  }
  const n1k = (h) => "h" + h;

  /* ── 부자재: 단추·지퍼·버클·끈을 실제 모양으로 붙인다 ── */
  /* 카라: 목을 감싸는 띠와 접혀 내려오는 깃을 옷 겉면을 따라 만든다 */
  function collar(ms, g, f, lo) {
    const H = B.H, nc = f.neck, cz = nc[2] + f.nz, N = 96, M = 15, pos = [], qa = [], wa = [], idx = [], fb = fabOf(g), edge = [];
    const G = (p) => { const e = .3, a = [f(p[0] + e, p[1], p[2]) - f(p[0] - e, p[1], p[2]), f(p[0], p[1] + e, p[2]) - f(p[0], p[1] - e, p[2]), f(p[0], p[1], p[2] + e) - f(p[0], p[1], p[2] - e)], l = hypot(...a) || 1; return a.map((v) => v / l); };
    const push = (p, t, dx, dz) => { const l = hypot(dx, .85, dz), n = [dx / l, .85 / l, dz / l]; let r = 7; for (let i = 0; i < 110 && r > 0; i++) { const d = f(p[0] + n[0] * r, p[1] + n[1] * r, p[2] + n[2] * r); if (d < t + .02) break; r -= clamp((d - t) * .3, .02, 1); } r = max(r, 0); return p.map((v, c) => v + n[c] * r); };
    for (let i = 0; i <= N; i++) {
      const u = i / N, ph = mix(.03, 2 * PI - .03, u), fr = min(ph, 2 * PI - ph), sg = ph < PI ? 1 : -1, sx = sin(ph), cs = cos(ph), zz = cs * nc[1] * .93, x0 = sx * nc[0] * .93, yb = (.829 - .0019 * zz) * H - mix(1.9, .9, ss(0, .8, fr)), hi = mix(3.9, 4.3, ss(.2, 1.8, fr)), top = [x0 * .93, yb + hi, cz + zz * .95 - .1], L = mix(5.3 + (fb.sf - .45), 7.6, exp(-((fr / .42) ** 2))), sp = exp(-((fr / .5) ** 2));
      const pc = mix(-.05, 2 * PI + .05, u); for (let j = 0; j < M; j++) { let p, v;
        if (j < 4) { const t = j / 3; const xs = mix(sin(pc) * nc[0] * .93, x0, t * t); p = [mix(xs, top[0], t), mix(yb, top[1], t), mix(cz + zz, top[2], t)]; v = t * 3; }
        else { const t = (j - 3) / (M - 4), o = .75 * sqrt(min(1, t * 4)) + t * mix(2.3, 1.5, sp), dn = L * max(0, t - .04); p = push([top[0] + sx * o + sg * sp * t * 3.0, top[1] + .22 * sin(min(1, t * 5) * PI) - dn * .93, top[2] + cs * o], .30 + .32 * t + .1 * (1 - t), sx, cs); v = 3 + t * L; }
        if (j === M - 1) edge.push(p); const ar = (u - .5) * 44 / f.R[1] * .32; pos.push(p[0], B.real(p[1]), p[2]); qa.push(sin(ar), cos(ar), 22 + v, 1); wa.push(.02, .02, p[1], 9); if (i < N && j < M - 1) { const a = i * M + j; idx.push(a, a + 1, a + M, a + 1, a + M + 1, a + M); } }
    }
    const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute("q4", new THREE.Float32BufferAttribute(qa, 4)); geo.setAttribute("wr", new THREE.Float32BufferAttribute(wa, 4)); geo.setIndex(idx); geo.computeVertexNormals();
    const o = depthOf(new THREE.Mesh(geo, ms.material), lo); o.castShadow = o.receiveShadow = true; ms.add(o);
    { const lip = edge.map((p) => new THREE.Vector3(p[0], B.real(p[1]), p[2])), side = []; for (const i of [0, N]) { const r = []; for (let j = 4; j < M; j++) { const k = (i * M + j) * 3; r.push(new THREE.Vector3(pos[k], pos[k + 1], pos[k + 2])); } side.push(r); } const all = [...side[0], ...lip.slice(1, -1), ...side[1].reverse()]; const e = depthOf(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(all), 260, .13 + fb.th * .16, 6), moving(new THREE.MeshStandardMaterial({ color: lin(g.hex).multiplyScalar(.80), roughness: .95 }), lo)), lo); e.castShadow = e.receiveShadow = true; ms.add(e); }
    if (has(g, "stitch")) { const P = (i, j) => { const k = (i * M + j) * 3, n = geo.attributes.normal.array; return new THREE.Vector3(pos[k] + n[k] * .03, pos[k + 1] + n[k + 1] * .03, pos[k + 2] + n[k + 2] * .03); }, pts = []; for (let j = 5; j < M - 1; j++) pts.push(P(2, j)); for (let i = 3; i < N - 2; i++) pts.push(P(i, M - 2)); for (let j = M - 2; j > 4; j--) pts.push(P(N - 2, j)); const c = lin(g.hex).multiplyScalar(.62), t = depthOf(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 220, .045, 5), moving(new THREE.MeshStandardMaterial({ color: c, roughness: .9 }), lo)), lo); ms.add(t); }
  }
  /* 티셔츠·니트 목둘레 시보리 */
  function neckband(ms, g, f, lo) {
    const H = B.H, nc = f.neck, cz = nc[2] + f.nz, N = 120, M = 9, kn = g.shape === "knit", hh = kn ? 1.2 : .9, th = kn ? .36 : .22, Y = [], pos = [], idx = [], wa = [], qa = [];
    for (let i = 0; i < N; i++) { const a = i / N * 2 * PI; let best = 0; for (const e of [1.05, 1.12]) { const x = sin(a) * nc[0] * e, z = cz + cos(a) * nc[1] * e; let y = .885 * H; for (let k = 0; k < 160; k++) { const d = f(x, y, z); if (d < .04) break; y -= max(min(d * .3, .6), .05); } best += y / 2; } Y.push(best); }
    for (let r = 0; r < 14; r++) { const o = Y.slice(); for (let i = 0; i < N; i++) Y[i] = (o[(i + N - 1) % N] + 2 * o[i] + o[(i + 1) % N]) / 4; }
    for (let i = 0; i <= N; i++) { const a = i / N * 2 * PI, y = Y[i % N], sx = sin(a), cs = cos(a), rib = kn ? .07 * cos(i * PI) : .03 * cos(i * PI); for (let j = 0; j < M; j++) { const t = j / (M - 1) * 2 * PI, u = cos(t) * (th + rib), v = sin(t) * hh, o = u * .8 - v * .62, yy = y + .25 + u * .55 + v * .8; pos.push(sx * (nc[0] * 1.0 + o), B.real(yy), cz + cs * (nc[1] * 1.0 + o)); qa.push(sin(a * .4 - 1.2), cos(a * .4 - 1.2), 14 + v, 1); wa.push(0, 0, yy, 9); if (i < N && j < M - 1) { const b = i * M + j; idx.push(b, b + M, b + 1, b + 1, b + M, b + M + 1); } } }
    const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute("q4", new THREE.Float32BufferAttribute(qa, 4)); geo.setAttribute("wr", new THREE.Float32BufferAttribute(wa, 4)); geo.setIndex(idx); geo.computeVertexNormals(); const n = geo.attributes.normal; { const k = 4 * 3; if (n.array[k + 1] === undefined) {} } let up = 0; for (let i = 0; i < N; i++) up += n.getY(i * M + 2); if (up < 0) { for (let i = 0; i < idx.length; i += 3) { const t = idx[i]; idx[i] = idx[i + 1]; idx[i + 1] = t; } geo.setIndex(idx); geo.computeVertexNormals(); }
    const o = depthOf(new THREE.Mesh(geo, ms.material), lo); o.castShadow = o.receiveShadow = true; ms.add(o);
  }
  function trims(ms, g, f, lo) {
    const H = B.H, lum = lumOf(g.hex), mats = {}, mat = (c, ro = .4, me = 0) => mats[c + ro] || (mats[c + ro] = moving(new THREE.MeshStandardMaterial({ color: lin(c), roughness: ro, metalness: me, side: THREE.DoubleSide }), lo));
    /* 옷 겉면 찾기: 앞(1)이나 뒤(-1)에서 안쪽으로 */
    const hit = (x, y, s = 1) => { let z = s * 40; for (let i = 0; i < 70; i++) { const d = f(x, y, z); if (d < .03) break; z -= s * max(d * .7, .04); } const e = .5, nx = f(x + e, y, z) - f(x - e, y, z), ny = f(x, y + e, z) - f(x, y - e, z), nz = f(x, y, z + e) - f(x, y, z - e), l = hypot(nx, ny, nz) || 1; return { p: new THREE.Vector3(x, B.real(y), z), n: new THREE.Vector3(nx / l, ny / l, nz / l) }; };
    const put = (geo, m, h, lift = 0, rot = 0) => { const q = new THREE.Matrix4(), ax = new THREE.Vector3(0, 1, 0).cross(h.n).normalize(), qt = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(ax, h.n.clone().cross(ax), h.n)); if (rot) qt.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), rot)); q.compose(h.p.clone().addScaledVector(h.n, lift), qt, new THREE.Vector3(1, 1, 1)); geo.applyMatrix4(q); const o = depthOf(new THREE.Mesh(geo, m), lo); o.castShadow = o.receiveShadow = true; ms.add(o); return o; };
    const btn = (x, y, r, col, o = {}) => { if (!has(g, "button")) return; const h = hit(x, y, o.s || 1), pf = [[0, .10], [r * .62, .10], [r * .74, .17], [r * .93, .17], [r, .10], [r, 0]].map((v) => new THREE.Vector2(...v)), a = new THREE.LatheGeometry(pf, 28); a.rotateX(PI / 2); put(a, mat(col, o.ro ?? .32, o.me || 0), h, .04); if (!o.me) { for (const [i, j] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { const c = new THREE.CircleGeometry(r * .10, 10); c.translate(i * r * .2, j * r * .2, .108); put(c, mat("#120d08", .9), h, .04); } } };
    const tube3 = (pts, r, m) => { const o = depthOf(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), pts.length * 6, r, 8), m), lo); o.castShadow = true; ms.add(o); };
    const along = (P, lift) => P.map(([x, y, s]) => { const h = hit(x, y, s || 1); return h.p.addScaledVector(h.n, lift); });
    const hem = f.hemY, wt = f.top, sh = g.shape;
    if (sh === "tee" || sh === "knit") neckband(ms, g, f, lo);
    if (sh === "shirt") { if (has(g, "collar")) collar(ms, g, f, lo); for (let y = .797 * H; y > hem + 7; y -= 8.6) btn(0, y, .56, lum > 150 ? "#f3efe6" : "#d9d4c8"); }
    if (sh === "hoodie" && has(g, "cord")) { for (const s of [-1, 1]) { const y = .800 * H, L = s > 0 ? 17 : 20, P = []; for (let i = 0; i <= 7; i++) P.push([s * (3.6 + .5 * sin(i * .9)), y - L * i / 7]); const m = mat(lum > 90 ? "#f4f2ec" : "#cfcac0", .85); tube3(along(P, .28), .26, m); const e = hit(P[7][0], P[7][1]); put(new THREE.CylinderGeometry(.3, .3, 1.7, 12), mat("#a9a9aa", .3, .8), e, .3); const ring = new THREE.TorusGeometry(.42, .13, 8, 20); put(ring, mat("#a9a9aa", .3, .8), hit(P[0][0], P[0][1] + .5), .08); } }
    if (sh === "blazer") { for (const y of [.622, .572]) btn(-1.6, y * H, .95, "#241d18"); for (const s of [-1, 1]) for (let i = 0; i < 0; i++); }
    if (sh === "trench") { for (const y of [.668, .632, .535]) for (const x of [-5.2, 6.4 + 5.2]) btn(x - 3.2, y * H, 1.12, "#4a3222"); btn(10.4, .782 * H, .8, "#4a3222");
      const by = .592 * H, h = hit(1.2, by), fr = new THREE.Shape(); fr.moveTo(-2.7, -2.9); fr.lineTo(2.7, -2.9); fr.lineTo(2.7, 2.9); fr.lineTo(-2.7, 2.9); fr.closePath(); const ho = new THREE.Path(); ho.moveTo(-1.9, -2.1); ho.lineTo(-1.9, 2.1); ho.lineTo(1.9, 2.1); ho.lineTo(1.9, -2.1); fr.holes.push(ho); put(new THREE.ExtrudeGeometry(fr, { depth: .35, bevelEnabled: true, bevelSize: .12, bevelThickness: .12, bevelSegments: 3 }), mat("#3a261a", .35), h, .15); put(new THREE.CylinderGeometry(.16, .16, 5.4, 10), mat("#b08d57", .3, .9), h, .45);
      const tail = new THREE.BoxGeometry(3.6, 15, .3, 1, 8); tail.translate(0, -8, 0); const t0 = hit(5.4, by - 1); put(tail, mat(g.hex, .75), t0, .42, .16); }
    if (sh === "padding" || sh === "hoodieZ") { const y1 = .868 * H, P = []; for (let i = 0; i <= 26; i++) P.push([0, mix(y1, hem + .6, i / 26)]); const C = new THREE.CatmullRomCurve3(along(P, .10)), n = floor((y1 - hem) / .42), geo = new THREE.BoxGeometry(.62, .2, .16), im = new THREE.InstancedMesh(geo, moving(new THREE.MeshStandardMaterial({ color: lin("#8d8f93"), roughness: .28, metalness: .95 }), lo), n), M4 = new THREE.Matrix4(); for (let i = 0; i < n; i++) { const p = C.getPointAt(i / (n - 1)); M4.makeTranslation(p.x + (i % 2 ? .13 : -.13), p.y, p.z); im.setMatrixAt(i, M4); } im.userData.inst = 1; const mg = []; const pos = [], nor = [], idx = []; for (let i = 0; i < n; i++) { im.getMatrixAt(i, M4); const q = geo.clone().applyMatrix4(M4), o = pos.length / 3; pos.push(...q.attributes.position.array); nor.push(...q.attributes.normal.array); for (const k of q.index.array) idx.push(k + o); } const bg = new THREE.BufferGeometry(); bg.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); bg.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3)); bg.setIndex(idx); const zz = new THREE.Mesh(bg, im.material); ms.add(zz); const ph = hit(0, y1 - 2.2); put(new THREE.BoxGeometry(.9, 1.1, .45), mat("#9b9da1", .25, .95), ph, .32); const tg = new THREE.BoxGeometry(.6, 2.7, .16); tg.translate(0, -1.7, 0); put(tg, mat("#9b9da1", .25, .95), ph, .5); }
    if (sh === "denim") { btn(0, wt - 1.9, .88, "#b98a55", { me: .9, ro: .3 }); for (const s of [-1, 1]) for (const [x, y] of [[7.9, wt - 4.6], [17.2, wt - 12.4]]) btn(s * x, y, .36, "#b06a3a", { me: .9, ro: .35 }); }
    if (sh === "slacks" || sh === "wide-pants") btn(0, wt - 1.9, .62, "#2a2522");
    if (["denim", "slacks", "wide-pants"].includes(sh)) for (const [x, s] of [[-7, 1], [7, 1], [-9, -1], [9, -1], [0, -1]]) { const b = new THREE.BoxGeometry(1.15, 4.6, .3, 2, 6, 1); put(b, mat(g.hex, .9), hit(x, wt - 2, s), .2); }
  }
  let R, scene, cam, root, host, cv, yaw = .35, yawT = .35, zoom = 0, zT = 0, heat = false, raf = 0, last = null, tm = 0, B = null, bodyKey = "", onView = null, onFrame = null, job = 0; const cache = {}, HU = {};
  const lin = (c) => new THREE.Color(c).convertSRGBToLinear(), LIFT = 3;
  const TONE = ["#ddd4c6", "#a9adb2", "#34363a"];
  /* ── 움직임: 모든 메시가 같은 함수로 함께 흔들린다(그림자 포함) ── */
  const MO = { uT: { value: 0 }, uH: { value: 170 }, uAmp: { value: 0 }, uLag: { value: 0 } };
  const MOVE = `uniform float uT,uH,uAmp,uLag;
    vec3 mv(vec3 p,float loose){float h=p.y/uH,s=sin(uT*.95),b=sin(uT*1.55);
      p.x+=uAmp*(1.15*s*sin(clamp(h,0.,1.)*3.1416)+.35*s*h);
      p.y+=uAmp*.32*b*smoothstep(.66,.8,h);p.z+=uAmp*.55*b*exp(-pow((h-.72)/.075,2.))*smoothstep(-2.,8.,p.z);
      float a=uAmp*(.055*sin(uT*.95+.7)*smoothstep(.5,.8,h)+.10*sin(uT*.52)*smoothstep(.855,.90,h));
      a-=loose*uLag*smoothstep(.62,.1,h);a+=loose*uAmp*.018*sin(uT*1.9+h*7.)*smoothstep(.55,.15,h);
      float c=cos(a),n=sin(a);p.xz=mat2(c,-n,n,c)*p.xz;return p;}`;
  function moving(m, loose) { const o = m.onBeforeCompile, k = m.customProgramCacheKey?.bind(m); m.onBeforeCompile = (s, q) => { o?.call(m, s, q); Object.assign(s.uniforms, MO, { uLoose: { value: loose } }); s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nuniform float uLoose;" + MOVE).replace("#include <project_vertex>", "transformed=mv(transformed,uLoose);\n#include <project_vertex>"); }; m.customProgramCacheKey = () => "mv" + (k ? k() : "") + (m.userData.id || ""); return m; }
  const depthOf = (mesh, loose) => { const d = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }); d.onBeforeCompile = () => {}; d.userData.id = "d"; mesh.customDepthMaterial = moving(d, loose); return mesh; };
  function formMat() {
    const m = new THREE.MeshStandardMaterial({ roughness: .62, metalness: 0, envMapIntensity: .6, side: THREE.DoubleSide }), U = m.userData = { id: "form", j: { value: new THREE.Vector4() }, w: { value: 20 } };
    m.onBeforeCompile = (s) => { s.uniforms.uJ = U.j; s.uniforms.uW = U.w; s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nattribute float hid;varying float vHid;varying vec3 vO;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvHid=hid;vO=position;");
      /* uJ: 손목 높이, 어깨 이음 x, 어깨 이음 아래 y, 목 이음 y */
      s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\nuniform vec4 uJ;uniform float uW;varying float vHid;varying vec3 vO;").replace("#include <normal_fragment_begin>", "#include <normal_fragment_begin>\nnormal=normalize(vNormal);geometryNormal=normal;").replace("#include <color_fragment>", `if(vHid>.5)discard;
        float x=abs(vO.x),l=0.;l=max(l,(1.-smoothstep(.07,.17,abs(vO.y-uJ.x)))*step(uW,x));l=max(l,(1.-smoothstep(.07,.17,abs(x-uJ.y-(uJ.z+9.-vO.y)*.10)))*step(uJ.z,vO.y));
        diffuseColor.rgb*=1.-.42*l;`); };
    return moving(m, 0);
  }
  /* 얼굴을 매끈한 마네킹 머리로: 머리 점들을 단순한 머리 모양 표면으로 옮긴다 */
  function formHead(X, J, k) {
    const h = hdata(), ey = (J.eyL[1] + J.eyR[1]) / 2, zz = J.eyL[2] - 12 * k, E = (x, y, z, c, q) => ell(x, y, z, [c[0] * k, ey + c[1] * k, zz + c[2] * k], [q[0] * k, q[1] * k, q[2] * k]);
    const f = (x, y, z) => { let d = E(x, y, z, [0, 2.5, 4.3], [7.4, 8.5, 9.4]); d = smin(d, E(x, y, z, [0, -4.0, 6.6], [5.5, 6, 6.2]), 6 * k); d = smin(d, E(x, y, z, [0, -7.2, 8.6], [3.6, 3, 3.2]), 4.5 * k); return d; };
    const cx = [0, ey - .5 * k, zz + 5 * k], G = new Map(); B.inside = new Uint8Array(h.N); for (let v = 0; v < h.N; v++) { if (h.part[v] !== 10) continue; const q = v * 3, y = X[q + 1], w = ss(ey - 12.5 * k, ey - 9 * k, y); if (!w) continue; if (f(X[q], y, X[q + 2]) < -1.7 * k) B.inside[v] = 1; let dx = X[q] - cx[0], dy = y - cx[1], dz = X[q + 2] - cx[2]; const l = hypot(dx, dy, dz) || 1; dx /= l; dy /= l; dz /= l; let t = 15 * k; for (let i = 0; i < 26; i++) t -= f(cx[0] + dx * t, cx[1] + dy * t, cx[2] + dz * t) * .9; const p = [cx[0] + dx * t, cx[1] + dy * t, cx[2] + dz * t], e = .3, g = [f(p[0] + e, p[1], p[2]) - f(p[0] - e, p[1], p[2]), f(p[0], p[1] + e, p[2]) - f(p[0], p[1] - e, p[2]), f(p[0], p[1], p[2] + e) - f(p[0], p[1], p[2] - e)], n = hypot(...g) || 1; for (let c = 0; c < 3; c++) X[q + c] = mix(X[q + c], p[c], w); G.set(v, [g[0] / n, g[1] / n, g[2] / n, w]); }
    return G;
  }
  function human(o) {
    const h = hdata(), nv = h.src.length; if (!HU.skin) { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(nv * 3), 3)); g.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(nv * 3), 3)); g.setAttribute("hid", new THREE.BufferAttribute(new Float32Array(nv), 1)); g.setIndex(new THREE.BufferAttribute(h.tri, 1)); HU.skin = depthOf(new THREE.Mesh(g, formMat()), 0); HU.skin.castShadow = HU.skin.receiveShadow = true; HU.skin.frustumCulled = false; root.add(HU.skin); }
    const X = B.X, N = new Float32Array(h.N * 3), T = h.vt, G = B.G || (B.G = formHead(X, B.J, B.k)); for (let i = 0; i < T.length; i += 3) { const a = T[i] * 3, b = T[i + 1] * 3, c = T[i + 2] * 3, ux = X[b] - X[a], uy = X[b + 1] - X[a + 1], uz = X[b + 2] - X[a + 2], vx = X[c] - X[a], vy = X[c + 1] - X[a + 1], vz = X[c + 2] - X[a + 2], nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; for (const q of [a, b, c]) { N[q] += nx; N[q + 1] += ny; N[q + 2] += nz; } }
    for (let v = 0; v < h.N; v++) { const i = v * 3, l = hypot(N[i], N[i + 1], N[i + 2]) || 1, g = G.get(v), w = g ? ss(0, .8, g[3]) : 0; for (let c = 0; c < 3; c++) N[i + c] = mix(N[i + c] / l, g ? g[c] : 0, w); }
    const P = HU.skin.geometry.attributes.position, Q = HU.skin.geometry.attributes.normal; for (let i = 0; i < nv; i++) { const s = h.src[i] * 3; for (let c = 0; c < 3; c++) { P.array[i * 3 + c] = X[s + c]; Q.array[i * 3 + c] = N[s + c]; } } P.needsUpdate = Q.needsUpdate = true; { const I = []; for (let i = 0; i < h.tri.length; i += 3) I.push(h.tri[i], h.tri[i + 1], h.tri[i + 2]); HU.skin.geometry.setIndex(I); }
    MO.uH.value = B.H; HU.skin.material.userData.w.value = abs(B.J.wrL[0]) - 3.6 * B.k; HU.skin.material.userData.j.value.set((B.J.wrL[1] + B.J.wrR[1]) / 2 + .6 * B.k, abs(B.J.shL[0]) - 1.6 * B.k, B.J.shL[1] - 9.5 * B.k, B.J.neck[1] + 3.2 * B.k); dressUp(o);
  }
  function dressUp(o) { HU.skin.material.color.copy(lin(TONE[o.look?.tone || 0] || TONE[0])); }
  /* 옷 속에 들어간 피부는 그리지 않는다(뚫고 나오는 것 방지) */
  function hide(fs) {
    const h = hdata(), X = B.X, H = new Uint8Array(h.N); for (let v = 0; v < h.N; v++) { const p = h.part[v], y = X[v * 3 + 1]; if (p === 4 || p === 5 || p === 10 || H[v]) continue; const x = X[v * 3], z = X[v * 3 + 2], c = B.canon(y); const ds = cache.top?.sh === "dress"; if (ds && (p === 2 || p === 3)) continue; for (const f of fs) if (c > f.box[1] && c < f.box[4] && f(x, c, z) < (c > .77 * B.H && c < .84 * B.H && hypot(x, z - B.torso.at(.85 * B.H, 2)) > 8.6 * B.k ? 3.2 : 1.7) && f(x, c - (p > 1 ? 4.2 : 2.6), z) < 1.7 && f(x, c + 2.6, z) < 1.7 && (!ds || c < .66 * B.H || f(x + Math.sign(x) * 2.4, c, z) < .8)) { H[v] = 1; break; } }
    const a = HU.skin.geometry.attributes.hid; for (let i = 0; i < h.src.length; i++) a.array[i] = H[h.src[i]]; a.needsUpdate = true;
  }
  function init() {
    cv = document.createElement("canvas"); cv.tabIndex = 0; cv.setAttribute("role", "img"); cv.setAttribute("aria-label", "내 치수로 만든 입체 캐릭터. 좌우로 끌거나 화살표 키로 돌려요."); cv.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:pan-y;cursor:grab";
    R = new THREE.WebGLRenderer({ canvas: cv, antialias: true, alpha: true }); R.setPixelRatio(min(devicePixelRatio || 1, 2)); R.outputEncoding = THREE.sRGBEncoding; R.shadowMap.enabled = true; R.shadowMap.type = THREE.PCFSoftShadowMap;
    scene = new THREE.Scene(); cam = new THREE.PerspectiveCamera(22, 1, 40, 1500); root = new THREE.Group(); root.position.y = LIFT; scene.add(root); scene.add(new THREE.HemisphereLight(0xffffff, 0xa79c90, .12));
    { const es = new THREE.Scene(), bx = (c, i, p, q) => { const m = new THREE.Mesh(new THREE.BoxGeometry(...q), new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(i), side: THREE.DoubleSide })); m.position.set(...p); es.add(m); }; bx(0x8b857c, .30, [0, 0, 0], [40, 24, 40]); bx(0xffffff, 2.3, [-14, 6, 9], [1, 12, 10]); bx(0xffffff, 1.0, [15, 5, 4], [1, 14, 6]); bx(0xffffff, 1.6, [0, 11.5, 2], [16, .4, 12]); bx(0xdfe8ff, 1.5, [6, 4, -18], [12, 10, .5]); bx(0x6a6259, .3, [0, -11.5, 0], [38, .4, 38]); const pg = new THREE.PMREMGenerator(R); scene.environment = pg.fromScene(es, .035).texture; pg.dispose(); }
    const key = new THREE.DirectionalLight(0xfff3e4, .62); key.position.set(-120, 330, 250); key.target.position.set(0, 90, 0); key.castShadow = true; key.shadow.mapSize.set(2048, 2048); Object.assign(key.shadow.camera, { left: -80, right: 80, top: 115, bottom: -115, near: 100, far: 700 }); key.shadow.bias = -.0005; key.shadow.normalBias = .5; key.shadow.radius = 5; scene.add(key, key.target);
    const rim = new THREE.DirectionalLight(0xe2eaff, .3); rim.position.set(200, 190, -210); scene.add(rim); const fl = new THREE.DirectionalLight(0xffffff, .12); fl.position.set(200, 90, 200); scene.add(fl);
    const gr = new THREE.Mesh(new THREE.CircleGeometry(150, 48), new THREE.ShadowMaterial({ opacity: .16 })); gr.rotation.x = -PI / 2; gr.receiveShadow = true; scene.add(gr); HU.gr = gr; const bs = HU.base = new THREE.Group(), pl = new THREE.Mesh(new THREE.CylinderGeometry(33, 33.6, LIFT - .1, 72), new THREE.MeshStandardMaterial({ color: lin("#d6d1c7"), roughness: .55 })); pl.position.y = -LIFT / 2 - .05; pl.receiveShadow = pl.castShadow = true; bs.add(pl); root.add(bs);
    let px = null; cv.addEventListener("pointerdown", (e) => { px = e.clientX; cv.setPointerCapture?.(e.pointerId); cv.style.cursor = "grabbing"; }); cv.addEventListener("pointermove", (e) => { if (px == null) return; tour = 0; yawT += (e.clientX - px) * .011; px = e.clientX; onView?.(null); tick(); }); for (const n of ["pointerup", "pointercancel"]) cv.addEventListener(n, () => { px = null; cv.style.cursor = "grab"; });
    cv.addEventListener("keydown", (e) => { const d = { ArrowLeft: -.25, ArrowRight: .25 }[e.key]; if (d) { e.preventDefault(); yawT += d; onView?.(null); tick(); } }); new ResizeObserver(() => fit()).observe(cv);
  }
  function fit() { if (!host) return; const w = host.clientWidth, h = host.clientHeight; if (!w || !h) return; R.setSize(w, h, false); cam.aspect = w / h; moved = true; if (raf) cancelAnimationFrame(raf); draw(); }
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  function tick() { moved = true; if (!raf && R) raf = requestAnimationFrame(draw); }
  let pad = [.03, .10], idle = true, T0 = 0, slow = 0, tour = 0, moved = true, tri = false, triR = 0;
  function draw(now) {
    raf = 0; now = now || performance.now(); const dt = min((now - T0) / 1000, .5), live = idle && !still.matches && !document.hidden && host?.offsetParent !== null; if (live && T0 && now - T0 < 30 && !moved) { raf = requestAnimationFrame(draw); return; }
    if (live && T0 && now - T0 < 3000) { slow = slow * .9 + min(now - T0, 600) * .1; const pr = R.getPixelRatio(); if (slow > 55 && pr > 1) { R.setPixelRatio(pr > 1.5 ? 1.5 : 1); slow = 35; fit(); } else if (slow > 150) idle = false; } T0 = now;
    if (tour > 0) { const s = min(tour, dt * 1.5); yawT += s; tour -= s; } const y0 = yaw, k = still.matches ? 1 : 1 - Math.pow(.0009, max(dt, .016)); yaw += (yawT - yaw) * k; zoom += (zT - zoom) * k; root.rotation.y = yaw;
    MO.uT.value += live ? dt : 0; MO.uAmp.value += ((live ? 1 : 0) - MO.uAmp.value) * .06; const v = clamp((yaw - y0) / max(dt, .016), -4, 4); MO.uLag.value += (v * .11 - MO.uLag.value) * .16;
    const H = (B ? B.H : 170) + LIFT + 3, full = max(H / (1 - pad[0] - pad[1]) / 2, 46 / cam.aspect), t = clamp(zoom, 0, 1), half = mix(full, max(42, 33 / cam.aspect), t), cy = mix(H - full * (1 - 2 * pad[0]), H * .76, t), d = half / Math.tan(11 * PI / 180); cam.position.set(0, cy + mix(10, 4, t), d); cam.lookAt(0, cy, 0); cam.updateProjectionMatrix();
    if (tri) { const w = host.clientWidth - triR, h = host.clientHeight, a0 = cam.aspect, cw = w / 3, fh = max(H / .88 / 2, 34 / (cw / h)), dd = fh / Math.tan(11 * PI / 180), c2 = H - fh * .97 + (fh - H / 2) * .0; cam.aspect = cw / h; cam.position.set(0, (fh > H / 1.7 ? H * .5 : c2) + 10, dd); cam.lookAt(0, fh > H / 1.7 ? H * .5 : c2, 0); cam.updateProjectionMatrix(); R.setScissorTest(false); R.clear(); R.setScissorTest(true); for (let i = 0; i < 3; i++) { R.setViewport(cw * i, 0, cw, h); R.setScissor(cw * i, 0, cw, h); root.rotation.y = [0, -PI / 2, PI][i]; R.render(scene, cam); } R.setScissorTest(false); R.setViewport(0, 0, host.clientWidth, h); cam.aspect = a0; }
    else R.render(scene, cam);
    moved = abs(yawT - yaw) > .002 || abs(zT - zoom) > .002 || tour > 0; if (moved || HU.pin !== yaw + zoom) { HU.pin = yaw + zoom; onFrame?.(); } if (moved || live || abs(MO.uLag.value) > .002) { if (!raf) raf = requestAnimationFrame(draw); }
  }
  document.addEventListener("visibilitychange", () => { T0 = 0; if (R) tick(); });
  const norm = (o) => { const H = o.body.h, w = {}; for (const s in o.wear) if (o.wear[s]) w[s] = o.wear[s]; return { ...o, wear: w }; };
  const makeG = (g, under) => { const f = makeG0(g, under); f.g = g; return f; }, makeG0 = (g, under) => (g.shape === "skirt" ? makeSkirt(B, g) : g.shape === "dress" ? makeSkirt(B, g, true) : LEG[g.shape] ? makePants(B, g) : makeTop(B, g, under));
  function body(o) { const key = JSON.stringify(o.body); if (key === bodyKey && HU.k) { dressUp(o); return; } B = makeBody(o.body); bodyKey = key; human(o); }
  function* steps(o, v) {
    body(o); yield; const under = [], fs = [], keep = {}; let chain = bodyKey;
    for (const sl of ["bottom", "top", "outer"]) { let g = o.wear[sl]; if (!g) continue; if (sl === "outer" && o.wear.top?.sleeve && o.wear.top.sleeve < 40) g = { ...g, arm: max(g.arm, o.wear.top.arm + 9) }; const f = makeG(g, [...under]); chain += sl + JSON.stringify({ ...g, hex: 0 }); under.push(f); fs.push(f); keep[sl] = 1; const c = cache[sl];
      const lo = { skirt: 1, dress: 1, trench: .45 }[g.shape] || 0;
      if (c && c.k === chain && c.v <= v) { if (c.hex !== g.hex) { c.o.children.slice().forEach((q) => { c.o.remove(q); q.geometry.dispose(); }); drop(c.o.material); c.o.material = cloth(g.hex, g.shape, B, f, lo); trims(c.o, g, f, lo); c.hex = g.hex; } continue; }
      const geo = mesh(f, f.box, v), P = geo.attributes.position, n = P.count, qa = new Float32Array(n * 4), wa = new Float32Array(n * 4); for (let i = 0; i < n; i++) { const x = P.getX(i), y = P.getY(i), z = P.getZ(i), q = f.loc(x, y, z); qa.set(q.slice(0, 4), i * 4); wa[i * 4] = q[4]; wa[i * 4 + 1] = q[5]; wa[i * 4 + 2] = f.hc && q[3] < .5 ? y - f.hc(x, y) : y; wa[i * 4 + 3] = q[6] ?? 9; P.setY(i, B.real(y)); } geo.setAttribute("q4", new THREE.BufferAttribute(qa, 4)); geo.setAttribute("wr", new THREE.BufferAttribute(wa, 4));
      const mk = JSON.stringify([g.hex, g.shape, g.fab, g.off, bodyKey]), ru = c && v > 2 && c.mk === mk ? c.o.material : null; if (c) kill(c.o, ru); const ms = depthOf(new THREE.Mesh(geo, ru || cloth(g.hex, g.shape, B, f, lo)), lo); ms.castShadow = ms.receiveShadow = true; root.add(ms); if (v < 3) trims(ms, g, f, lo); cache[sl] = { mk, k: chain, v, o: ms, hex: g.hex, sh: g.shape }; yield; }
    for (const sl in cache) if (!keep[sl]) { kill(cache[sl].o); delete cache[sl]; }
    hide(fs); tick();
  }
  const drop = (m) => { for (const t of m.userData.tex || []) t.dispose(); m.dispose(); }, kill = (o, kp) => { root.remove(o); o.traverse((q) => q.geometry?.dispose()); if (!kp) drop(o.material); };
  const FINE = () => (innerWidth < 768 ? 1.15 : .95);
  function run(o, v, id) { const it = steps(norm(o), v), go = () => { if (id !== job) return; const q = it.next(); if (!q.done) setTimeout(go, 0); }; go(); }
  return {
    fab: (s) => FB0[s], widths(b) { const q = makeBody(b), H = q.H, w = (y) => ({ y: q.real(y * H) / H, w: 2 * q.torso.at(y * H, 0) }); return { H, c: w(.725), w: w(.62), p: w(.515) }; }, ok: () => typeof THREE !== "undefined" && typeof HUMAN !== "undefined", TONE, makeBody,
    mount(el, cb, fr) { if (!R) init(); host = el; onView = cb; onFrame = fr; el.prepend(cv); fit(); },
    update(o, quick) { clearTimeout(tm); const id = ++job; last = o; for (const _ of steps(norm(o), 2.2)); draw(); tm = setTimeout(() => run(last, FINE(), id), quick ? 260 : 30); },
    fine(o, v = 1.1) { clearTimeout(tm); job++; const t = performance.now(); for (const _ of steps(norm(o), v)); return performance.now() - t; },
    dress(o) { last = o; body(o); tick(); }, me: () => B?.me, measure: (b) => makeBody(b).me, shot(w, h) { const t3 = tri; tri = false; const pr = R.getPixelRatio(), cw = host.clientWidth, ch = host.clientHeight, y0 = yaw, z0 = zoom, p0 = pad, id0 = idle; idle = false; pad = [.03, .03]; yaw = yawT = .3; zoom = zT = 0; R.setPixelRatio(1); R.setSize(w, h, false); cam.aspect = w / h; draw(); const u = cv.toDataURL("image/webp", .85); pad = p0; yaw = yawT = y0; zoom = zT = z0; R.setPixelRatio(pr); R.setSize(cw, ch, false); cam.aspect = cw / ch; idle = id0; T0 = 0; tri = t3; draw(); return u; }, solo(on) { for (const n of ["skin", "base", "gr"]) if (HU[n]) HU[n].visible = !on; },
    view(a) { tour = 0; yawT = a + 2 * PI * Math.round((yaw - a) / (2 * PI)); tick(); }, spin() { if (!still.matches) { tour = 2 * PI; tick(); } }, zoom(z) { zT = z; tick(); }, pad(a, b) { pad = [a, b]; tick(); },
    pose(t, amp = 1, lag = 0) { idle = false; MO.uT.value = t; MO.uAmp.value = amp / .94; MO.uLag.value = lag / .84; if (raf) cancelAnimationFrame(raf); draw(); }, tri(on, r = 0) { tri = on; triR = r; tour = 0; tick(); }, wake() { T0 = 0; tick(); }, snap(a, z = 0) { idle = false; MO.uAmp.value = 0; MO.uLag.value = 0; yaw = yawT = a; zoom = zT = z; if (raf) cancelAnimationFrame(raf); draw(); },
  };
})();
