/*
 * Lecture automatique (OCR) de la carte d'identité CEDEAO du Sénégal.
 * Tout se fait dans le navigateur avec Tesseract.js : les photos ne quittent pas le téléphone pour l'OCR.
 * La bibliothèque (≈ 5 Mo avec le modèle français) n'est téléchargée qu'à la première lecture,
 * puis gardée en cache par l'application installée.
 *
 * - Verso : la zone de lecture automatique (MRZ, 3 lignes de 30 caractères avec des « < ») donne
 *   nom, prénoms, sexe et date de naissance, contrôlés par les chiffres de contrôle.
 * - Recto (et verso) : numéro d'identification nationale (NIN, 13 chiffres), lieu de naissance, adresse,
 *   et nom / prénoms / date si la MRZ est illisible.
 */
(function () {
  'use strict';
  const V = '5.1.1';
  let chargement = null, worker = null, file = Promise.resolve();

  function chargerScript(src) {
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src; s.onload = res; s.onerror = () => rej(new Error('Impossible de charger le module de lecture (vérifiez la connexion Internet).'));
      document.head.appendChild(s);
    });
  }

  async function obtenirWorker(progression) {
    const CDN = (window.CMU_CONFIG && window.CMU_CONFIG.OCR_CDN) || 'https://cdn.jsdelivr.net/npm/';
    if (worker) return worker;
    if (!chargement) {
      chargement = (async () => {
        if (!window.Tesseract) await chargerScript(`${CDN}tesseract.js@${V}/dist/tesseract.min.js`);
        const w = await window.Tesseract.createWorker('fra', 1, {
          workerPath: `${CDN}tesseract.js@${V}/dist/worker.min.js`,
          corePath: `${CDN}tesseract.js-core@${V}`,
          langPath: `${CDN}@tesseract.js-data/fra/4.0.0_best_int`,
          logger: (m) => { if (OcrCni._progression && m.status) OcrCni._progression(m); },
        });
        worker = w;
        return w;
      })().catch((e) => { chargement = null; throw e; });
    }
    OcrCni._progression = progression;
    return chargement;
  }

  /* ---------- Préparation de l'image ---------- */
  function chargerImage(fichier) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(fichier);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); res(img); };
      img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('Image illisible')); };
      img.src = url;
    });
  }
  /** Canvas en niveaux de gris, contraste étiré, largeur ~1800 px ; zone = [y0, y1] en fraction de hauteur. */
  function preparer(img, zone = [0, 1], largeur = 1800) {
    const sy = Math.round(img.height * zone[0]), sh = Math.round(img.height * (zone[1] - zone[0]));
    const r = largeur / img.width;
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * r); c.height = Math.round(sh * r);
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, sy, img.width, sh, 0, 0, c.width, c.height);
    const d = ctx.getImageData(0, 0, c.width, c.height), p = d.data;
    let min = 255, max = 0;
    const g = new Uint8ClampedArray(p.length / 4);
    for (let i = 0, j = 0; i < p.length; i += 4, j++) { const v = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]; g[j] = v; if (v < min) min = v; if (v > max) max = v; }
    const k = max > min ? 255 / (max - min) : 1;
    for (let i = 0, j = 0; i < p.length; i += 4, j++) { const v = 255 * Math.pow(((g[j] - min) * k) / 255, 1.8); p[i] = p[i + 1] = p[i + 2] = v; } // gamma : renforce les libellés gris clair
    ctx.putImageData(d, 0, 0);
    return c;
  }

  async function texte(w, canvas, params) {
    await w.setParameters(Object.assign({ tessedit_char_whitelist: '', tessedit_pageseg_mode: '3', preserve_interword_spaces: '1' }, params || {}));
    const r = await w.recognize(canvas);
    return r.data.text || '';
  }

  /* ---------- Analyse ---------- */
  const sansAccents = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '');
  const POIDS = [7, 3, 1];
  function valeurMrz(ch) {
    if (ch >= '0' && ch <= '9') return +ch;
    if (ch >= 'A' && ch <= 'Z') return ch.charCodeAt(0) - 55;
    return 0;
  }
  function controle(s) { let t = 0; for (let i = 0; i < s.length; i++) t += valeurMrz(s[i]) * POIDS[i % 3]; return t % 10; }
  const versChiffres = (s) => s.replace(/[OQDU]/g, '0').replace(/[IL|]/g, '1').replace(/Z/g, '2').replace(/S/g, '5').replace(/G/g, '6').replace(/B/g, '8').replace(/T/g, '7');
  const versLettres = (s) => s.replace(/0/g, 'O').replace(/1/g, 'I').replace(/5/g, 'S').replace(/8/g, 'B').replace(/2/g, 'Z').replace(/6/g, 'G');

  /** Lignes candidates de MRZ dans un texte OCR. */
  function lignesMrz(t) {
    return String(t || '').split(/\n/).map((l) => sansAccents(l).toUpperCase().replace(/[«‹(\[{]/g, '<').replace(/\s+/g, '').replace(/[^A-Z0-9<]/g, ''))
      .filter((l) => l.length >= 20 && (l.match(/</g) || []).length >= 2);
  }

  function dateMrz(yymmdd, futurPossible) {
    if (!/^\d{6}$/.test(yymmdd)) return '';
    const yy = +yymmdd.slice(0, 2), mm = yymmdd.slice(2, 4), dd = yymmdd.slice(4, 6);
    if (+mm < 1 || +mm > 12 || +dd < 1 || +dd > 31) return '';
    const auj = new Date().getFullYear() % 100;
    const siecle = futurPossible ? 2000 : (yy > auj ? 1900 : 2000);
    return `${siecle + yy}-${mm}-${dd}`;
  }

  /** Analyse d'une MRZ TD1 (carte d'identité). Tolérante aux erreurs courantes d'OCR. */
  function analyserMrz(t) {
    const L = lignesMrz(t);
    const out = {};
    // ligne 2 : AAMMJJ c SEXE AAMMJJ c NAT
    for (const l of L) {
      const brut = l.replace(/^[<]+/, '');
      const m = brut.match(/^([0-9OQDUILSZGBT]{6})([0-9OQDUILSZGBT])([MF<])([0-9OQDUILSZGBT]{6})([0-9OQDUILSZGBT])([A-Z0-9<]{3})/);
      if (!m) continue;
      const dn = versChiffres(m[1]), cdn = +versChiffres(m[2]);
      if (controle(dn) !== cdn) continue;
      out.date_naissance = dateMrz(dn, false);
      out.sexe = m[3] === 'M' ? 'MASCULIN' : m[3] === 'F' ? 'FEMININ' : '';
      out.mrz_ok = true;
      break;
    }
    // ligne 1 : I<SEN + n° de document + contrôle + données facultatives (souvent le NIN)
    for (const l of L) {
      const m = l.match(/^[I1][A-Z<]?(SEN|5EN|SFN)([A-Z0-9<]{9})([0-9<A-Z])([A-Z0-9<]*)/);
      if (!m) continue;
      out.numero_document = m[2].replace(/</g, '');
      const opt = versChiffres(m[4].replace(/</g, ''));
      const nin = opt.match(/[12]\d{12,13}/);
      if (nin) out.nin = nin[0];
      break;
    }
    // ligne 3 : NOM<<PRENOMS<COMPOSES
    for (const l of L) {
      if (/\d{4}/.test(l) || !/<<?[A-Z0-9]/.test(l)) continue;
      if (/^[I1][A-Z<]?(SEN|5EN)/.test(l)) continue;
      const s = versLettres(l).replace(/<+$/, '');
      const i = s.indexOf('<<');
      if (i <= 0) continue;
      const nom = s.slice(0, i).replace(/</g, ' ').trim();
      const prenom = s.slice(i + 2).split('<<')[0].replace(/</g, ' ').trim(); // les prénoms s'arrêtent au premier « << » (le reste est du remplissage mal lu)
      if (nom.length >= 2 && prenom.length >= 2 && /^[A-Z ]+$/.test(nom + prenom)) { out.nom = nom; out.prenom = prenom; break; }
    }
    return out;
  }

  const MOTS_LABELS = /\b(PRENOMS?|GIVEN|NAMES?|NOM|SURNAME|DATE|NAISSANCE|BIRTH|LIEU|PLACE|SEXE|SEX|TAILLE|HEIGHT|DELIVRANCE|ISSUE|EXPIRATION|EXPIRY|ADRESSE|ADDRESS|DOMICILE|CENTRE|NATIONALITE|DE|OF|DU|D)\b/g;
  /** Valeur d'un champ : texte restant sur la ligne du libellé, sinon ligne suivante. */
  function valeurApres(lignes, re, filtre) {
    for (let i = 0; i < lignes.length; i++) {
      const u = sansAccents(lignes[i]).toUpperCase();
      if (!re.test(u)) continue;
      const reste = u.replace(re, ' ').replace(MOTS_LABELS, ' ').replace(/[^A-Z0-9' \-/]/g, ' ').replace(/\s+/g, ' ').trim();
      if (filtre(reste)) return reste;
      for (let k = i + 1; k < Math.min(i + 3, lignes.length); k++) {
        const v = sansAccents(lignes[k]).toUpperCase().replace(/[^A-Z0-9' \-/]/g, ' ').replace(/\s+/g, ' ').trim();
        if (filtre(v) && !MOTS_LABELS.test(v.replace(/[^A-Z ]/g, ''))) { MOTS_LABELS.lastIndex = 0; return v; }
        MOTS_LABELS.lastIndex = 0;
      }
    }
    return '';
  }
  const estNom = (v) => /^[A-Z][A-Z' \-]{1,60}$/.test(v) && v.replace(/[^A-Z]/g, '').length >= 2;

  function analyserTextes(recto, verso) {
    const tout = `${recto}\n${verso}`;
    const lignesR = String(recto || '').split(/\n/).map((l) => l.trim()).filter(Boolean);
    const lignesV = String(verso || '').split(/\n/).map((l) => l.trim()).filter(Boolean);
    const r = {};
    // NIN (13 ou 14 chiffres, commence par 1 ou 2) : il figure au VERSO. Le numéro imprimé au recto est
    // celui de la carte (n° de pièce), à ne pas confondre : on ne cherche donc le NIN que dans le texte du verso,
    // d'abord à côté de son libellé, puis n'importe où sur le verso (hors zone codée, analysée à part).
    const v = sansAccents(verso).toUpperCase().replace(/(\d)\s*[OQD]\s*(?=\d)/g, '$10').replace(/[OQ](?=\s?\d)/g, '0');
    const versoSansMrz = v.split('\n').filter((l) => (l.match(/</g) || []).length < 3).join('\n');
    const ninLib = versoSansMrz.match(/(?:\bNIN\b|IDENTIFICATION\s+NATIONALE|N\.?\s?I\.?\s?N)[^0-9]{0,30}([12](?:[\s.]?\d){12,13})(?!\d)/);
    const ninAny = versoSansMrz.match(/(?:^|[^\d])([12](?:[\s.]?\d){12,13})(?!\d)/m);
    if (ninLib) r.nin_libelle = ninLib[1].replace(/\D/g, '');
    if (ninAny) r.nin_verso = ninAny[1].replace(/\D/g, '');
    if (r.nin_libelle || r.nin_verso) r.nin = r.nin_libelle || r.nin_verso;
    // dates jj/mm/aaaa : la plus ancienne est la date de naissance
    const dates = [...sansAccents(recto).matchAll(/(\d{2})[\/.\- ](\d{2})[\/.\- ]((?:19|20)\d{2})/g)]
      .map((m) => `${m[3]}-${m[2]}-${m[1]}`).filter((d) => +d.slice(5, 7) >= 1 && +d.slice(5, 7) <= 12 && +d.slice(8) >= 1 && +d.slice(8) <= 31).sort();
    if (dates.length) r.date_naissance = dates[0];
    r.prenom = valeurApres(lignesR, /PRENOMS?|GIVEN NAMES?/, estNom);
    r.nom = valeurApres(lignesR, /(^|[^E])\bNOM\b|SURNAME/, estNom);
    // sexe : « M » / « F » isolé après le libellé, sur la même ligne ou la suivante
    for (let i = 0; i < lignesR.length && !r.sexe; i++) {
      const u = sansAccents(lignesR[i]).toUpperCase();
      if (!/\bSEXE?\b/.test(u)) continue;
      const apres = u.slice(u.search(/\bSEXE?\b/)).replace(/\bSEXE?\b|\bSEX\b/g, ' ');
      const m = apres.match(/(?:^|[^A-Z])([MF])(?![A-Z])/) || (lignesR[i + 1] ? sansAccents(lignesR[i + 1]).toUpperCase().match(/(?:^|[^A-Z])([MF])(?![A-Z])/) : null);
      if (m) r.sexe = m[1] === 'M' ? 'MASCULIN' : 'FEMININ';
    }
    // lieu de naissance : première suite de mots (sans chiffres ni éléments parasites), sur la ligne du libellé ou la suivante
    const lieu = (v) => (String(v || '').replace(/[^A-Z' \-]/g, ' ').replace(/\s+/g, ' ').trim().match(/^[A-Z][A-Z'\-]+(?: [A-Z][A-Z'\-]+){0,3}/) || [''])[0];
    r.lieu_naissance = lieu(valeurApres(lignesR, /LIEU DE NAISSANCE|LIEU NAISSANCE|PLACE OF BIRTH|\bLIEU\b|\bNEE? A\b/, (v) => lieu(v).replace(/[^A-Z]/g, '').length >= 3));
    r.adresse = valeurApres(lignesV.concat(lignesR), /ADRESSE|ADDRESS|DOMICILE/, (v) => v.replace(/[^A-Z]/g, '').length >= 3);
    Object.keys(r).forEach((k) => { if (!r[k]) delete r[k]; });
    return r;
  }

  /** Fusion : la MRZ (contrôlée) prime pour la date et le sexe ; le recto pour les noms accentués s'ils concordent. */
  function fusionner(mrz, txt) {
    const out = Object.assign({}, txt);
    const n = (s) => sansAccents(s).toUpperCase().replace(/[^A-Z]/g, '');
    ['nom', 'prenom'].forEach((k) => {
      if (mrz[k] && (!txt[k] || !(n(txt[k]).startsWith(n(mrz[k]).slice(0, 4)) || n(mrz[k]).startsWith(n(txt[k]).slice(0, 4))))) out[k] = mrz[k];
    });
    if (mrz.date_naissance) out.date_naissance = mrz.date_naissance;
    if (mrz.sexe) out.sexe = mrz.sexe;
    // NIN : libellé « NIN » du verso, sinon nombre de 13-14 chiffres du verso, sinon zone codée
    out.nin = txt.nin_libelle || txt.nin_verso || mrz.nin || '';
    delete out.nin_libelle; delete out.nin_verso;
    if (!out.nin) delete out.nin;
    if (mrz.numero_document) out.numero_document = mrz.numero_document;
    out.mrz_ok = !!mrz.mrz_ok;
    return out;
  }

  /**
   * Lit la CNI. recto / verso : File|Blob (l'un des deux peut manquer).
   * progression({ etape, pct }) : suivi pour l'affichage.
   */
  async function lire(recto, verso, progression = () => {}) {
    let etape = 'Préparation du module de lecture…';
    const w = await obtenirWorker((m) => {
      if (m.status === 'recognizing text') progression({ etape, pct: Math.round(m.progress * 100) });
      else progression({ etape: 'Téléchargement du module de lecture (1re fois seulement)…', pct: Math.round((m.progress || 0) * 100) });
    });
    // une lecture à la fois
    const travail = file.then(async () => {
      let tRecto = '', tVerso = '', tMrz = '';
      if (verso) {
        const img = await chargerImage(verso);
        etape = 'Lecture de la zone codée du verso…';
        tMrz = await texte(w, preparer(img, [0.5, 1], 2000), { tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<', tessedit_pageseg_mode: '6' });
        etape = 'Lecture du verso…';
        tVerso = await texte(w, preparer(img));
        // carte photographiée à l'envers : on retente sur le haut de l'image
        if (!lignesMrz(tMrz).length && !lignesMrz(tVerso).length) {
          tMrz = await texte(w, preparer(img, [0, 0.5], 2000), { tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<', tessedit_pageseg_mode: '6' });
        }
      }
      if (recto) {
        const img = await chargerImage(recto);
        etape = 'Lecture du recto…';
        tRecto = await texte(w, preparer(img));
      }
      const mrz = analyserMrz(`${tMrz}\n${tVerso}\n${tRecto}`);
      return Object.assign(fusionner(mrz, analyserTextes(tRecto, tVerso)), { _textes: { recto: tRecto, verso: tVerso, mrz: tMrz } });
    });
    file = travail.catch(() => {});
    return travail;
  }

  const OcrCni = { lire, analyserMrz, analyserTextes, fusionner, controle, _progression: null };
  if (typeof module !== 'undefined') module.exports = OcrCni; else window.OcrCni = OcrCni;
})();
