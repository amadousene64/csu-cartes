/* SEN-CSU – Suivi des cartes et réclamations – interface web (JavaScript sans framework) */
'use strict';

const CFG = window.CMU_CONFIG || {};
const MDP_DEFAUT = CFG.MDP_DEFAUT || 'passer';
const S = {
  routeSeq: 0,
  token: localStorage.getItem('cmu_token') || '',
  user: JSON.parse(localStorage.getItem('cmu_user') || 'null'),
  notif: { non_lues: 0, items: [] },
  agents: null,
};

/* ===================== Utilitaires ===================== */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[°º#]/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
const nf = (n) => Number(n || 0).toLocaleString('fr-FR');

function fmtDate(iso, heure) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return esc(iso);
  return d.toLocaleDateString('fr-FR') + (heure ? ' ' + d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '');
}
const today = () => new Date().toISOString().slice(0, 10);

function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  const root = $('#toast-root');
  while (root.children.length >= 2) root.firstChild.remove(); // 2 messages au plus à l'écran
  root.appendChild(el);
  setTimeout(() => el.remove(), type === 'err' ? 7000 : 4000);
}

async function api(action, payload = {}) {
  if (!CFG.GAS_URL || CFG.GAS_URL.includes('VOTRE_ID')) throw new Error('Configurez GAS_URL dans config.js.');
  let res;
  try {
    res = await fetch(CFG.GAS_URL, {
      method: 'POST',
      // text/plain évite la requête préalable CORS, non gérée par Apps Script
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, token: S.token, payload }),
      redirect: 'follow',
    });
  } catch (e) {
    const err = new Error('Connexion impossible au serveur. Vérifiez votre connexion internet.'); err.reseau = true; throw err;
  }
  let j;
  try { j = await res.json(); } catch (e) { const err = new Error('Réponse invalide du serveur (connexion instable ou déploiement Apps Script à vérifier).'); err.reseau = true; throw err; }
  if (!j.ok) {
    if (j.code === 'AUTH' && action !== 'auth.login') { logout(); }
    throw new Error(j.error || 'Erreur inconnue');
  }
  if (j.v) S.versionServeur = j.v;
  return j.data;
}

/** Exécute une action avec bouton bloqué + message d'erreur. */
async function run(btn, fn) {
  const old = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Patientez…'; }
  try { return await fn(); }
  catch (e) { toast(e.message, 'err'); }
  finally { if (btn && btn.isConnected) { btn.disabled = false; btn.innerHTML = old; } }
}

function modal({ title, body, foot = '', wide = false, onMount, fixe = false }) {
  const root = $('#modal-root');
  const wrap = document.createElement('div');
  wrap.className = 'modal-bg';
  wrap.innerHTML = `<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
    <div class="modal-head"><h2 style="margin:0">${esc(title)}</h2>${fixe ? '' : '<button class="btn ghost" data-close aria-label="Fermer">✕</button>'}</div>
    <div class="modal-body">${body}</div>${foot ? `<div class="modal-foot">${foot}</div>` : ''}</div>`;
  const close = () => wrap.remove();
  wrap.addEventListener('click', (e) => { if ((!fixe && e.target === wrap) || e.target.closest('[data-close]')) close(); });
  root.appendChild(wrap);
  const m = { el: wrap, close };
  if (onMount) onMount(m);
  return m;
}

function confirmer(message, okLabel = 'Confirmer') {
  return new Promise((resolve) => {
    let done = false;
    const m = modal({
      title: 'Confirmation', body: `<p>${message}</p>`,
      foot: `<button class="btn" data-close>Annuler</button><button class="btn primary" data-ok>${esc(okLabel)}</button>`,
    });
    $('[data-ok]', m.el).onclick = () => { done = true; m.close(); resolve(true); };
    new MutationObserver((_, obs) => { if (!m.el.isConnected) { obs.disconnect(); if (!done) resolve(false); } })
      .observe($('#modal-root'), { childList: true });
  });
}

const loading = (txt = 'Chargement…') => `<div class="loading"><span class="spinner"></span> ${esc(txt)}</div>`;

/* ===================== Libellés ===================== */
const LIB = {
  role: { ADMIN: 'Administrateur', SUPERVISEUR: 'Superviseur (lecture seule)', DISTRIBUTION: 'Agent de distribution', AGENT: 'Agent', TSI: 'TSI' },
  typeAgent: { PROMOTION: 'Agent de promotion', BUREAU: 'Agent de bureau' },
  carte: { PRODUITE: ['Produite', 'orange'], REMISE_AGENT: ['Reçue par l\'agent', 'bleu'], REMISE_BENEFICIAIRE: ['Remise au bénéficiaire', 'vert'] },
  rec: { NON_AFFECTEE: ['Non affectée', 'rouge'], EN_ATTENTE: ['En attente', 'orange'], EN_COURS: ['En cours', 'bleu'], TRAITEE: ['Traitée', 'vert'] },
  ligne: { A_TRAITER: ['À traiter', 'orange'], RETROUVE_PRODUITE: ['Retrouvé et produite', 'vert'], NON_RETROUVE: ['Non retrouvé', 'rouge'], CARTE_RECUE: ['Carte déjà reçue', 'bleu'] },
  typeRec: { NON_RETROUVE: 'F1 – Adhérent non retrouvé (importation)', RETROUVE: 'F2 – Adhérent existant' },
};
const badge = (map, k) => { const v = map[k]; return v ? `<span class="badge ${v[1]}">${esc(v[0])}</span>` : `<span class="badge">${esc(k || '—')}</span>`; };

/* ===================== Tableau de données réutilisable ===================== */
/**
 * opts: { rows, columns:[{key,label,render}], selectable, searchKeys, actions:[{label,cls,onClick(rows)}],
 *         onRowClick(row), emptyText }
 */
function dataTable(el, opts) {
  const st = { rows: opts.rows || [], q: '', sel: new Set(), limit: 1000 };
  const cochable = (r) => !opts.cochable || opts.cochable(r);
  const keys = opts.searchKeys || opts.columns.map((c) => c.key).filter(Boolean);
  el.innerHTML = `<div class="toolbar"><div class="field grow"><input type="search" placeholder="${esc(opts.placeholder || 'Rechercher…')}"></div>
    ${opts.selectable ? '<label class="show-mobile select-all-m"><input type="checkbox" data-all> Tout cocher</label>' : ''}
    <div class="muted small" data-count></div></div><div class="table-wrap" data-wrap></div><div data-bar></div>`;
  const filtered = () => {
    const q = norm(st.q);
    if (!q) return st.rows;
    return st.rows.filter((r) => keys.some((k) => norm(r[k]).includes(q)));
  };
  const selectedRows = () => st.rows.filter((r) => st.sel.has(r.id));
  function renderBar() {
    const bar = $('[data-bar]', el);
    if (!opts.selectable || !st.sel.size) { bar.innerHTML = ''; return; }
    bar.innerHTML = `<div class="selection-bar"><div><b>${nf(st.sel.size)}</b> sélectionnée(s)
      <button class="btn sm ghost" style="color:#fff" data-clear>Désélectionner</button></div>
      <div class="btn-row">${(opts.actions || []).map((a, i) => (!a.visible || a.visible(selectedRows()) ? `<button class="btn ${a.cls || ''}" data-act="${i}">${esc(a.label)}</button>` : '')).join('')}</div></div>`;
    $('[data-clear]', bar).onclick = () => { st.sel.clear(); render(); };
    $$('[data-act]', bar).forEach((b) => { b.onclick = () => opts.actions[+b.dataset.act].onClick(selectedRows(), b); });
  }
  function render() {
    const f = filtered();
    const shown = f.slice(0, st.limit);
    const colonnes = opts.columns.filter((c) => !c.optionnel || st.rows.some((r) => String(r[c.key] || '').trim()));
    const fc = f.filter(cochable);
    const allSel = fc.length > 0 && fc.every((r) => st.sel.has(r.id));
    const m = $('.select-all-m input', el); if (m) m.checked = allSel;
    const mLab = $('.select-all-m', el); if (mLab) mLab.style.visibility = fc.length ? '' : 'hidden';
    $('[data-count]', el).textContent = `${nf(f.length)} ligne(s)` + (f.length > st.limit ? ` – ${nf(st.limit)} affichées, affinez la recherche` : '');
    $('[data-wrap]', el).innerHTML = `<table class="${opts.item ? 'avec-item' : ''}"><thead><tr>
      ${opts.selectable ? `<th class="cb"><input type="checkbox" data-all ${allSel ? 'checked' : ''} title="Tout cocher (${f.length})"></th>` : ''}
      ${colonnes.map((c) => `<th>${esc(c.label)}</th>`).join('')}</tr></thead><tbody>
      ${shown.length ? shown.map((r) => `<tr data-id="${esc(r.id)}" class="${st.sel.has(r.id) ? 'selected' : ''} ${opts.onRowClick ? 'clickable' : ''}">
        ${opts.selectable ? `<td class="cb">${cochable(r) ? `<input type="checkbox" data-id="${esc(r.id)}" ${st.sel.has(r.id) ? 'checked' : ''} aria-label="Sélectionner">` : `<span class="cb-off" title="${esc(opts.raisonNonCochable || 'Action impossible')}">–</span>`}</td>` : ''}
        ${colonnes.map((c) => `<td data-label="${esc(c.label)}">${c.render ? c.render(r) : esc(r[c.key] ?? '')}</td>`).join('')}${opts.item ? `<td class="m-item">${opts.item(r)}</td>` : ''}</tr>`).join('')
        : `<tr><td colspan="99" class="empty">${esc(opts.emptyText || 'Aucune donnée')}</td></tr>`}
      </tbody></table>`;
    renderBar();
    observerPhotos(el);
  }
  $('input[type=search]', el).addEventListener('input', (e) => { st.q = e.target.value; render(); });
  const allM = $('.select-all-m input', el);
  if (allM) allM.addEventListener('change', () => { const f = filtered().filter(cochable); if (allM.checked) f.forEach((r) => st.sel.add(r.id)); else f.forEach((r) => st.sel.delete(r.id)); render(); });
  $('[data-wrap]', el).addEventListener('click', (e) => {
    const all = e.target.closest('[data-all]');
    if (all) { const f = filtered().filter(cochable); if (all.checked) f.forEach((r) => st.sel.add(r.id)); else f.forEach((r) => st.sel.delete(r.id)); render(); return; }
    const cb = e.target.closest('input[type=checkbox][data-id]');
    if (cb) { if (cb.checked) st.sel.add(cb.dataset.id); else st.sel.delete(cb.dataset.id); cb.closest('tr').classList.toggle('selected', cb.checked); renderBar();
      const f = filtered().filter(cochable); $$('[data-all]', el).forEach((a) => { a.checked = f.length > 0 && f.every((r) => st.sel.has(r.id)); }); return; }
    if (e.target.closest('button, a, input, select')) return;
    const tr = e.target.closest('tr[data-id]');
    if (tr && opts.onRowClick) opts.onRowClick(st.rows.find((r) => r.id === tr.dataset.id));
  });
  render();
  return {
    setRows(rows) { st.rows = rows; const ids = new Set(rows.map((r) => r.id)); st.sel.forEach((id) => { if (!ids.has(id)) st.sel.delete(id); }); render(); },
    clear() { st.sel.clear(); render(); },
    setQuery(q) { st.q = q; $('input[type=search]', el).value = q; render(); },
    /** coche toutes les lignes affichées (cochables) */
    selectAll() { filtered().filter(cochable).forEach((r) => st.sel.add(r.id)); render(); },
    filtered,
  };
}

function exporterXlsx(nomFichier, lignes, feuille = 'Données') {
  const ws = XLSX.utils.json_to_sheet(lignes);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, feuille.slice(0, 31));
  XLSX.writeFile(wb, nomFichier);
}

const carteExportRow = (c) => ({
  'N° carte': c.numero_carte, 'Code immatriculation': c.code_immatriculation, 'Code famille': c.code_famille, 'Bénéficiaire': c.nom_complet, 'Sexe': c.sexe, 'Date de naissance': c.date_naissance,
  'Qualité': c.qualite, 'Commune': c.commune, 'Téléphone': c.telephone, 'Date d\'enregistrement': fmtDate(c.date_enregistrement), 'Adresse': c.adresse, 'Enrôlé par': c.saisi_par, 'Feuille d\'origine': c.agent_feuille,
  'Agent': c.agent_nom, 'Auto-attribuée par': c.attribue_par, 'Statut': (LIB.carte[c.statut] || [c.statut])[0],
  'Date production': fmtDate(c.date_production), 'Date remise agent': fmtDate(c.date_remise_agent),
  'Date remise bénéficiaire': fmtDate(c.date_remise_benef), 'Retirée par': c.retire_par, 'Observation': c.observation,
});

/* ---------- Cartes : photos, vignettes et fiche bénéficiaire ---------- */
const initiales = (n) => String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0]).join('').toUpperCase() || '?';
S.photos = {}; // id de carte -> image (data URL) ; '' = pas de photo
const attentePhotos = new Set();
let minuteurPhotos = null;
const obsPhotos = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
  entries.forEach((e) => { if (e.isIntersecting) { obsPhotos.unobserve(e.target); demanderPhoto(e.target.dataset.photoCarte); } });
}, { rootMargin: '300px' }) : null;
function demanderPhoto(id) {
  if (id in S.photos) { appliquerPhotos(); return; }
  attentePhotos.add(id); clearTimeout(minuteurPhotos); minuteurPhotos = setTimeout(chargerPhotosEnAttente, 120);
}
async function chargerPhotosEnAttente() {
  const ids = [...attentePhotos].filter((id) => !(id in S.photos)); attentePhotos.clear();
  for (let i = 0; i < ids.length; i += 25) {
    const lot = ids.slice(i, i + 25);
    try { const r = await api('cartes.photos', { ids: lot }); lot.forEach((id) => { S.photos[id] = r[id] || ''; }); }
    catch (e) { lot.forEach((id) => { S.photos[id] = ''; }); }
    appliquerPhotos();
  }
}
function appliquerPhotos(root = document) {
  $$('[data-photo-carte]', root).forEach((e) => {
    const d = S.photos[e.dataset.photoCarte];
    if (d && !e.querySelector('img')) { e.innerHTML = `<img src="${d}" alt="Photo du bénéficiaire">`; e.classList.add('a-photo'); }
  });
}
function observerPhotos(root) {
  $$('[data-photo-carte]', root).forEach((e) => {
    if (e.dataset.obs) return; e.dataset.obs = '1';
    const id = e.dataset.photoCarte;
    if (id in S.photos || !obsPhotos) demanderPhoto(id); else obsPhotos.observe(e);
  });
  appliquerPhotos(root);
}
const vignette = (r, cls = '') => `<span class="ph ${cls}" ${r.photo_id ? `data-photo-carte="${esc(r.id)}"` : ''}>${r.photo_id && S.photos[r.id]
  ? `<img src="${S.photos[r.id]}" alt="Photo du bénéficiaire">` : `<span class="ph-ini">${esc(initiales(r.nom_complet))}</span>`}</span>`;
function etiquettesCarte(r) {
  return badge(LIB.carte, r.statut)
    + (r.archivee === 'OUI' ? ' <span class="badge gris" title="Carte archivée">Archivée</span>' : '')
    + (r.remise_directe === 'OUI' ? ' <span class="badge vert">Remise directe</span>' : '')
    + (r.inconnu === 'OUI' ? ` <span class="badge jaune">${r.attribue_par && !String(r.attribue_par).startsWith('Réclamation') ? 'Inconnu identifiée' : 'Inconnu'}</span>` : '')
    + (r.attribue_par && String(r.attribue_par).startsWith('Réclamation') ? ` <span class="badge bleu">${esc(r.attribue_par)}</span>` : '');
}
/** Présentation commune d'une carte (listes sur téléphone, fenêtres de remise). */
const carteItem = (r, sous = '') => `<div class="ci">${vignette(r)}<div class="ci-main">
  <div class="ci-nom">${esc(r.nom_complet || '—')}</div>
  <div class="ci-code">${esc(r.code_immatriculation || r.numero_carte || '')}${r.qualite ? ` · ${esc(r.qualite)}` : ''}</div>
  <div class="ci-tags">${etiquettesCarte(r)}${r.commune ? ` <span class="chip">${esc(r.commune)}</span>` : ''}</div>
  ${sous ? `<div class="ci-sous">${sous}</div>` : ''}</div></div>`;
const listeCartes = (rows, max = 30) => `<div class="ci-liste">${rows.slice(0, max).map((r) => carteItem(r)).join('')}</div>${rows.length > max ? `<div class="muted small" style="margin-top:6px">… et ${rows.length - max} autre(s)</div>` : ''}`;

const champDonnees = (d, ...noms) => { const k = Object.keys(d || {}).find((x) => noms.includes(norm(x))); return k ? String(d[k]).trim() : ''; };
function isoNaissance(dn) {
  const s = String(dn || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : '';
}
function naissanceAff(dn) {
  const iso = isoNaissance(dn);
  if (!iso) return esc(dn || '');
  const age = Math.floor((Date.now() - new Date(iso)) / 31557600000);
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}${age >= 0 && age < 130 ? ` <span class="muted">(${age} ans)</span>` : ''}`;
}

async function detailCarte(id) {
  const m = modal({ title: 'Fiche bénéficiaire', body: loading(), wide: true });
  try {
    const c = await api('cartes.detail', { id });
    const d = c.donnees || {};
    const ligne = (lib, val) => (val ? `<div class="fl"><span>${lib}</span><b>${val}</b></div>` : '');
    const tel = String(c.telephone || '').replace(/\D/g, '');
    const sexe = { M: 'Masculin', F: 'Féminin', MASCULIN: 'Masculin', FEMININ: 'Féminin' }[String(c.sexe || '').toUpperCase()] || c.sexe;
    const identite = ligne('Sexe', esc(sexe)) + ligne('Date de naissance', naissanceAff(c.date_naissance))
      + ligne('Téléphone', tel ? `<a href="tel:${esc(tel)}">${esc(tel.replace(/(\d{2})(\d{3})(\d{2})(\d{2})/, '$1 $2 $3 $4'))}</a>` : '')
      + (() => { const p = c.cni || champDonnees(d, 'cni', 'nin', 'numero piece', 'n cni', 'numero cni', 'numeropiece');
        return /^\d{13,14}$/.test(p) ? ligne('N° CNI (NIN)', esc(p)) : ligne('N° de pièce', p ? `${esc(p)} <span class="muted small">(pas un n° de CNI)</span>` : ''); })()
      + ligne('Qualité', esc(c.qualite)) + ligne('Famille (N° adhésion)', esc(c.code_famille))
      + ligne('Type', esc(champDonnees(d, 'type beneficiaire', 'typebeneficiaire')));
    const lieu = ligne('Commune', esc(c.commune || champDonnees(d, 'commune'))) + ligne('Département', esc(champDonnees(d, 'departement')))
      + ligne('Région', esc(champDonnees(d, 'region'))) + ligne('Adresse', esc(champDonnees(d, 'adresse')));
    const etape = (fait, titre, quand, qui, extra = '') => `<li class="${fait ? 'fait' : ''}"><span class="pt"></span><div><b>${titre}</b>
      <div class="muted small">${fait ? [quand, qui].filter(Boolean).join(' · ') : 'En attente'}</div>${extra}</div></li>`;
    const etapes = [etape(true, 'Carte produite', fmtDate(c.date_production, 1), c.agent_feuille ? `feuille « ${esc(c.agent_feuille)} »` : '')];
    if (c.inconnu === 'OUI' && c.attribue_par) etapes.push(etape(true, 'Bénéficiaire identifié', fmtDate(c.date_attribution, 1), 'par ' + esc(c.attribue_par)));
    if (c.remise_directe === 'OUI') {
      etapes.push(etape(true, 'Remise directe au bénéficiaire (Service Régional)', fmtDate(c.date_remise_benef, 1), 'par ' + esc(c.remis_benef_par), c.observation ? `<div class="small">${esc(c.observation)}</div>` : ''));
    } else {
      etapes.push(etape(!!c.date_remise_agent, `Remise à l'agent${c.agent_nom ? ' ' + esc(c.agent_nom) : ''}`, fmtDate(c.date_remise_agent, 1), c.remis_agent_par ? 'par ' + esc(c.remis_agent_par) : ''));
      etapes.push(etape(!!c.date_remise_benef, 'Remise au bénéficiaire', fmtDate(c.date_remise_benef), c.remis_benef_par ? 'par ' + esc(c.remis_benef_par) : '', c.observation ? `<div class="small">${esc(c.observation)}</div>` : ''));
    }
    if (c.retire_par) etapes.push(etape(true, 'Retirée par un responsable de groupe', esc(c.retire_par), ''));
    if (c.archivee === 'OUI') etapes.push(etape(true, 'Carte archivée', fmtDate(c.date_archivage, 1), c.archive_par ? 'par ' + esc(c.archive_par) : ''));
    const autres = Object.entries(d).filter(([, v]) => String(v).trim());
    $('.modal-body', m.el).innerHTML = `<div class="fiche">
      <div class="fiche-tete">${vignette(c, 'xl')}<div class="fiche-titre"><h2>${esc(c.nom_complet || '—')}</h2>
        <div class="ci-code">${esc(c.code_immatriculation || '')}${c.numero_carte ? ' · carte ' + esc(c.numero_carte) : ''}</div>
        <div class="ci-tags">${etiquettesCarte(c)}</div>
        <div class="muted small">${c.agent_nom ? 'Agent : <b>' + esc(c.agent_nom) + '</b>' : 'Aucun agent'}</div></div></div>
      <div class="fiche-grille">
        ${identite ? `<section class="fiche-bloc"><h3>Bénéficiaire</h3>${identite}</section>` : ''}
        ${lieu ? `<section class="fiche-bloc"><h3>Localisation</h3>${lieu}</section>` : ''}
        <section class="fiche-bloc fiche-large"><h3>Parcours de la carte</h3><ol class="frise">${etapes.join('')}</ol></section>
      </div>
      ${autres.length ? `<details class="fiche-plus"><summary>Toutes les données du fichier de production (${autres.length})</summary>
        <div class="fiche-bloc">${autres.map(([k, v]) => ligne(esc(k), esc(v))).join('')}</div></details>` : ''}</div>`;
    observerPhotos(m.el);
    const ph = $('.ph.xl', m.el);
    if (ph) ph.onclick = () => { const img = ph.querySelector('img'); if (img) modal({ title: c.nom_complet, body: `<img src="${img.src}" alt="" style="width:100%;border-radius:12px">` }); };
  } catch (e) { $('.modal-body', m.el).innerHTML = `<div class="alert err">${esc(e.message)}</div>`; }
}

/* ---------- Photos : import (administrateur) ---------- */
async function lireFichiersPhotos(fichiers) {
  const out = [];
  for (const f of fichiers) {
    if (/\.zip$/i.test(f.name)) {
      const zip = await JSZip.loadAsync(f);
      for (const nom of Object.keys(zip.files)) {
        const e = zip.files[nom];
        if (!e.dir && /\.(jpe?g|png|webp)$/i.test(nom) && !nom.includes('__MACOSX')) out.push({ nom: nom.split('/').pop(), blob: await e.async('blob') });
      }
    } else if (/^image\//.test(f.type) || /\.(jpe?g|png|webp)$/i.test(f.name)) out.push({ nom: f.name, blob: f });
  }
  return out;
}
function sectionPhotos(conteneur) {
  conteneur.innerHTML = `<div class="card" id="photos-card"><h2>Photos des bénéficiaires</h2>
    <p class="muted">Chaque photo doit être nommée par le <b>code d'immatriculation</b> du bénéficiaire (ex. <code>T4073D6501.jpg</code>), comme dans la colonne « Photo » du fichier de production. Les photos sont réduites avant l'envoi et rangées dans un dossier Drive privé.</p>
    <div id="ph-etat" class="muted small" style="margin-bottom:10px"></div>
    <div class="btn-row"><label class="btn primary">${ic('upload', 18)}<span>Choisir des photos ou un ZIP</span><input type="file" id="ph-files" accept="image/*,.zip" multiple hidden></label>
      <label class="btn hide-mobile">${ic('upload', 18)}<span>Choisir un dossier</span><input type="file" id="ph-dir" webkitdirectory multiple hidden></label></div>
    <label style="display:flex;gap:8px;align-items:center;margin-top:10px"><input type="checkbox" id="ph-rempl"> Remplacer les photos déjà présentes</label>
    <div id="ph-res" style="margin-top:12px"></div></div>`;
  const etat = () => api('cartes.etatPhotos').then((e) => { $('#ph-etat').innerHTML = `${nf(e.avec)} carte(s) avec photo · <b>${nf(e.sans)}</b> sans photo`; }).catch(() => {});
  etat();
  const lancer = async (input) => {
    const res = $('#ph-res');
    try {
      res.innerHTML = loading('Lecture des fichiers…');
      const photos = await lireFichiersPhotos([...input.files]);
      input.value = '';
      if (!photos.length) { res.innerHTML = '<div class="alert warn">Aucune image trouvée (formats acceptés : JPG, PNG, WEBP, ou un ZIP qui en contient).</div>'; return; }
      const remplacer = $('#ph-rempl').checked;
      const t0 = Date.now();
      // 1. tri AVANT l'envoi : photos sans carte importée et cartes ayant déjà une photo → rien à envoyer
      res.innerHTML = loading('Vérification des codes…');
      const e = await api('cartes.etatPhotos', { codes: true });
      const avec = new Set(e.codes_avec), sansPh = new Set(e.codes_sans);
      const cle = (nom) => norm(nom.replace(/\.[a-z0-9]{2,5}$/i, '')).toUpperCase().replace(/\s+/g, '');
      const cleServeur = (k) => String(k).toUpperCase().replace(/\s+/g, '');
      const connus = new Set([...avec, ...sansPh].map(cleServeur)), dejaSet = new Set([...avec].map(cleServeur));
      const sans = [], deja = [];
      const vus = new Set();
      const aEnvoyer = photos.filter((p) => {
        const k = cle(p.nom);
        if (vus.has(k)) return false; vus.add(k); // même code en double : une seule photo
        if (!connus.has(k)) { sans.push(p.nom); return false; }
        if (dejaSet.has(k) && !remplacer) { deja.push(p.nom); return false; }
        return true;
      });
      // 2. compression et envoi en parallèle (4 envois simultanés de 20 photos), sans attendre la fin de chaque lot
      const LOT = 20, PARALLELE = 4;
      const liens = [];
      let faits = 0, associees = 0;
      const prog = () => {
        const pct = aEnvoyer.length ? Math.round((faits / aEnvoyer.length) * 100) : 100;
        const sec = (Date.now() - t0) / 1000, reste = faits ? Math.round((sec / faits) * (aEnvoyer.length - faits)) : 0;
        res.innerHTML = `<div class="muted">Envoi des photos : ${nf(faits)} / ${nf(aEnvoyer.length)}${faits && reste > 5 ? ` · encore ≈ ${reste > 90 ? Math.round(reste / 60) + ' min' : reste + ' s'}` : ''}</div>
          <div class="progress"><div style="width:${pct}%"></div></div>${sans.length || deja.length ? `<div class="muted small" style="margin-top:6px">${nf(sans.length)} sans carte, ${nf(deja.length)} déjà avec photo : non envoyées.</div>` : ''}`;
      };
      const lots = [];
      for (let i = 0; i < aEnvoyer.length; i += LOT) lots.push(aEnvoyer.slice(i, i + LOT));
      let suivant = 0;
      const associer = async (forcer) => {
        if (!liens.length || (!forcer && liens.length < 200)) return;
        const paquet = liens.splice(0, liens.length);
        const r = await api('cartes.associerPhotos', { liens: paquet, remplacer });
        associees += r.associees; deja.push(...r.deja_photo);
      };
      const travailleur = async () => {
        while (suivant < lots.length) {
          const lot = lots[suivant++];
          const enc = await Promise.all(lot.map(async (p) => {
            try { const c = await compresserImage(p.blob, 320, 0.78); return { nom: p.nom, base64: c.base64 }; }
            catch (err) { sans.push(p.nom + ' (image illisible)'); return null; }
          }));
          const r = await api('cartes.televerserPhotos', { photos: enc.filter(Boolean) });
          liens.push(...r.liens); sans.push(...r.sans_carte);
          faits += lot.length; prog();
          await associer(false);
        }
      };
      prog();
      await Promise.all(Array.from({ length: Math.min(PARALLELE, lots.length) }, travailleur));
      await associer(true);
      const duree = Math.round((Date.now() - t0) / 1000);
      Object.keys(S.photos).forEach((k) => { if (!S.photos[k]) delete S.photos[k]; });
      res.innerHTML = `<div class="alert ok"><b>${nf(associees)}</b> photo(s) associée(s) à leur carte${duree >= 2 ? ` en ${duree < 90 ? duree + ' s' : Math.round(duree / 60) + ' min'}` : ''}.</div>
        ${deja.length ? `<div class="alert info small">${nf(deja.length)} carte(s) avaient déjà une photo (non remplacée). Cochez « Remplacer » pour les mettre à jour.</div>` : ''}
        ${sans.length ? `<div class="alert warn small"><b>${nf(sans.length)}</b> photo(s) sans carte correspondante : ${sans.slice(0, 15).map(esc).join(', ')}${sans.length > 15 ? '…' : ''}.<br>Le nom du fichier doit être le code d'immatriculation, et la carte doit déjà être importée.</div>` : ''}`;
      etat();
    } catch (e) { res.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; }
  };
  $('#ph-files').onchange = (e) => lancer(e.target);
  $('#ph-dir').onchange = (e) => lancer(e.target);
}

/* ===================== Authentification ===================== */
function renderLogin() {
  $('#app').innerHTML = `<div class="login-wrap"><form class="login-card" id="login-form">
    <div class="logo" style="flex-direction:column;align-items:stretch;text-align:center"><img src="img/logo-sen-csu.png" alt="SEN-CSU – Agence Sénégalaise de la Couverture Sanitaire Universelle" style="max-width:100%;height:auto"><b style="margin-top:6px">Suivi des cartes et réclamations</b></div>
    <div class="field"><label for="lg">Identifiant</label><input type="text" id="lg" autocomplete="username" required></div>
    <div class="field"><label for="pw">Mot de passe</label><input type="password" id="pw" autocomplete="current-password" required></div>
    <div id="login-err"></div>
    <button class="btn primary" style="width:100%" type="submit">Se connecter</button>
    <p class="muted small" style="text-align:center;margin:14px 0 0">Mot de passe oublié ? Demandez à l'administrateur de le réinitialiser.</p>
    <button type="button" class="btn install-btn" id="install-login" style="width:100%;margin-top:14px">${ic('download', 18)}<span>Installer l'application</span></button></form></div>`;
  $('#install-login').onclick = installerApplication;
  majBoutonsInstall();
  $('#login-form').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('button[type=submit]', e.target);
    await run(btn, async () => {
      try {
        const r = await api('auth.login', { login: $('#lg').value.trim(), mot_de_passe: $('#pw').value });
        S.token = r.token; S.user = r.user;
        localStorage.setItem('cmu_token', r.token); localStorage.setItem('cmu_user', JSON.stringify(r.user));
        location.hash = '#/dashboard';
        start();
      } catch (err) { $('#login-err').innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
    });
  };
}

function logout() {
  S.token = ''; S.user = null;
  localStorage.removeItem('cmu_token'); localStorage.removeItem('cmu_user');
  clearInterval(S.poll);
  $('#modal-root').innerHTML = '';
  renderLogin();
}

function changerMotDePasse(force) {
  const m = modal({
    title: force ? 'Choisissez un nouveau mot de passe' : 'Changer mon mot de passe',
    body: `${force ? `<div class="alert info">Pour votre sécurité, remplacez le mot de passe provisoire (« ${esc(MDP_DEFAUT)} ») par un mot de passe personnel.</div>` : ''}
      <div class="field"><label>${force ? 'Mot de passe provisoire' : 'Mot de passe actuel'}</label><input type="password" id="mp0" autocomplete="current-password"></div>
      <div class="field"><label>Nouveau mot de passe (6 caractères min.)</label><input type="password" id="mp1"></div>
      <div class="field"><label>Confirmer</label><input type="password" id="mp2"></div>`,
    foot: `${force ? '' : '<button class="btn" data-close>Annuler</button>'}<button class="btn primary" id="mp-ok">Enregistrer</button>`,
    fixe: force,
  });
  $('#mp-ok').onclick = (e) => run(e.target, async () => {
    if ($('#mp1').value !== $('#mp2').value) throw new Error('Les deux mots de passe ne correspondent pas.');
    if ($('#mp1').value === MDP_DEFAUT) throw new Error('Choisissez un mot de passe différent du mot de passe par défaut.');
    const r = await api('auth.changerMotDePasse', { ancien: $('#mp0').value, nouveau: $('#mp1').value });
    S.token = r.token; S.user = r.user;
    localStorage.setItem('cmu_token', r.token); localStorage.setItem('cmu_user', JSON.stringify(r.user));
    m.close(); toast('Mot de passe modifié.', 'ok');
  });
}

/* ===================== Coquille de l'application ===================== */
/* Icônes (traits, taille réglable) */
const ICONS = {
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  card: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20M6 15h4"/>',
  find: '<circle cx="10" cy="7" r="4"/><path d="M3 21v-1a7 7 0 0 1 9.5-6.5"/><circle cx="17" cy="17" r="3"/><path d="m21 21-1.8-1.8"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  check: '<path d="m5 12 5 5L20 7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  userplus: '<circle cx="9" cy="7" r="4"/><path d="M2 21v-1a7 7 0 0 1 12-4.9"/><path d="M19 14v6M16 17h6"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
  camera: '<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>',
  scan: '<path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"/><path d="M7 12h10"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5h13L22 12v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6z"/>',
  box: '<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5M12 13v8"/>',
  upload: '<path d="M12 15V3m-5 5 5-5 5 5"/><path d="M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  clipboard: '<rect x="5" y="4" width="14" height="18" rx="2"/><path d="M9 2h6v4H9zM9 12h6M9 16h4"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5"/><path d="M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
  users: '<circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0 1 14 0M16 3.5a4 4 0 0 1 0 9M22 21a7 7 0 0 0-4-6.3"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
  archive: '<rect x="2" y="3" width="20" height="5" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8M10 12h4"/>',
};
const ic = (name, size = 22) => `<svg class="ic" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;

/* [route, libellé, icône, libellé court (barre du bas sur téléphone)] */
const MENUS = {
  AGENT: [['dashboard', 'Tableau de bord', 'home', 'Accueil'], ['enrolement', 'Nouvel enrôlement', 'userplus', 'Enrôler'], ['mes-enrolements', 'Mes enrôlements', 'list', 'Enrôlements'], ['mes-groupes', 'Mes enrôlements de groupe', 'users', 'Groupes'], ['mes-cartes', 'Mes cartes', 'card', 'Cartes'], ['recherche', 'Rechercher un bénéficiaire', 'find', 'Rechercher'], ['inconnues', 'Cartes « Inconnu »', 'search', 'Inconnu'],
    ['nouvelle-reclamation', 'Nouvelle réclamation', 'edit', 'Réclamer'], ['mes-reclamations', 'Mes réclamations', 'inbox', 'Suivi'],
    ['decharges', 'Décharges', 'file', 'Décharges']],
  DISTRIBUTION: [['dashboard', 'Tableau de bord', 'home', 'Accueil'], ['distribution', 'Distribution des cartes', 'box', 'Distribution'], ['enrolements', 'Suivi des enrôlements', 'userplus', 'Enrôlements'], ['recherche', 'Rechercher un bénéficiaire', 'find', 'Rechercher'], ['decharges', 'Décharges', 'file', 'Décharges']],
  TSI: [['dashboard', 'Tableau de bord', 'home', 'Accueil'], ['a-traiter', 'Réclamations à traiter', 'clipboard', 'À traiter'], ['mes-cartes', 'Mes cartes', 'card', 'Cartes'],
    ['inconnues', 'Cartes « Inconnu »', 'search', 'Inconnu'], ['recherche', 'Rechercher un bénéficiaire', 'find', 'Rechercher'], ['decharges', 'Décharges', 'file', 'Décharges']],
  ADMIN: [['dashboard', 'Tableau de bord', 'home', 'Accueil'], ['distribution', 'Distribution des cartes', 'box', 'Distribution'], ['enrolements', 'Suivi des enrôlements', 'userplus', 'Enrôlements'], ['recherche', 'Rechercher un bénéficiaire', 'find', 'Rechercher'], ['import', 'Importer une production', 'upload', 'Import'],
    ['lots', 'Historique des imports', 'list', 'Imports'], ['reclamations', 'Réclamations', 'clipboard', 'Réclam.'], ['export', 'Export des réclamations', 'download', 'Export'],
    ['decharges', 'Décharges', 'file', 'Décharges'], ['archives', 'Archivage', 'archive', 'Archivage'],
    ['utilisateurs', 'Utilisateurs', 'users', 'Utilisateurs'], ['maintenance', 'Sauvegardes et relances', 'shield', 'Sauvegardes'], ['historique', 'Journal d\'activité', 'clock', 'Journal']],
  // chef de service : tout voir, rien modifier
  SUPERVISEUR: [['dashboard', 'Tableau de bord', 'home', 'Accueil'], ['distribution', 'Cartes et distribution', 'box', 'Cartes'], ['enrolements', 'Suivi des enrôlements', 'userplus', 'Enrôlements'], ['recherche', 'Rechercher un bénéficiaire', 'find', 'Rechercher'],
    ['reclamations', 'Réclamations', 'clipboard', 'Réclam.'], ['export', 'Export des réclamations', 'download', 'Export'], ['decharges', 'Décharges', 'file', 'Décharges'],
    ['lots', 'Historique des imports', 'list', 'Imports'], ['historique', 'Journal d\'activité', 'clock', 'Journal']],
};
/** Superviseur : consultation uniquement (les boutons d'action sont masqués ; le serveur refuse de toute façon). */
const lectureSeule = () => S.user && S.user.role === 'SUPERVISEUR';
/* Raccourcis de la barre du bas (téléphone) ; le reste est dans « Menu ». */
const BARRE_MOBILE = {
  AGENT: ['dashboard', 'enrolement', 'mes-cartes', 'nouvelle-reclamation'],
  DISTRIBUTION: ['dashboard', 'distribution', 'recherche', 'decharges'],
  TSI: ['dashboard', 'a-traiter', 'mes-cartes', 'inconnues'],
  ADMIN: ['dashboard', 'distribution', 'reclamations', 'utilisateurs'],
  SUPERVISEUR: ['dashboard', 'distribution', 'reclamations', 'decharges'],
};

function renderShell() {
  const u = S.user;
  const sousTitre = u.role === 'AGENT' ? (LIB.typeAgent[u.type_agent] || 'Agent') : LIB.role[u.role];
  const menu = MENUS[u.role];
  $('#app').innerHTML = `<div class="layout">
    <aside class="sidebar" id="sidebar">
      <div class="brand"><img src="img/logo-sen-csu-carre.jpg" alt="SEN-CSU" class="brand-logo"><div>Suivi des cartes<div class="small" style="opacity:.75;font-weight:400">SEN-CSU</div></div>
        <button class="btn ghost drawer-close only-narrow" id="drawer-close" aria-label="Fermer le menu">${ic('close', 26)}</button></div>
      <div class="who"><b>${esc(u.nom_complet)}</b><div class="small">${esc(sousTitre)}</div></div>
      <nav>${menu.map(([k, l, i]) => `<a href="#/${k}" data-nav="${k}">${ic(i)}<span>${esc(l)}</span></a>`).join('')}</nav>
      <button class="btn install-side install-btn" id="install-side">${ic('download')}<span>Installer l'application</span></button>
      <button class="btn logout-side" id="logout-side">${ic('logout')}<span>Se déconnecter</span></button>
    </aside>
    <div class="drawer-bg" id="drawer-bg"></div>
    <div class="main"><header class="topbar">
      <div class="titlebar"><img src="img/logo-sen-csu-carre.jpg" alt="" class="top-logo only-narrow"><b id="page-title"></b></div>
      <div class="user">
        <button class="btn ghost bell" id="bell" aria-label="Notifications">${ic('bell', 24)}<span id="bell-count"></span></button>
        <div class="hide-mobile" style="text-align:right"><b>${esc(u.nom_complet)}</b><div class="muted small">${esc(sousTitre)}</div></div>
        <button class="btn hide-mobile" id="logout-btn">${ic('logout', 18)}<span>Déconnexion</span></button>
      </div></header>
      <div id="notif-panel"></div>
      <main class="content" id="view"></main></div>
    <nav class="bottomnav" aria-label="Navigation">
      ${BARRE_MOBILE[u.role].map((k) => { const m = menu.find((x) => x[0] === k); return `<a href="#/${k}" data-nav="${k}">${ic(m[2], 26)}<span>${esc(m[3])}</span></a>`; }).join('')}
      <button id="more-btn" aria-label="Menu">${ic('menu', 26)}<span>Menu</span></button>
    </nav></div>`;
  const ouvrir = (o) => { $('#sidebar').classList.toggle('open', o); $('#drawer-bg').classList.toggle('open', o); };
  $('#more-btn').onclick = () => ouvrir(true);
  $('#drawer-close').onclick = () => ouvrir(false);
  $('#drawer-bg').onclick = () => ouvrir(false);
  $('#sidebar').addEventListener('click', (e) => { if (e.target.closest('a')) ouvrir(false); });
  $('#logout-btn').onclick = logout;
  $('#logout-side').onclick = logout;
  $('#bell').onclick = toggleNotifs;
  $('#install-side').onclick = () => { ouvrir(false); installerApplication(); };
  majBoutonsInstall();
}

async function chargerNotifs() {
  try {
    S.notif = await api('notifications.liste');
    const el = $('#bell-count');
    if (el) el.innerHTML = S.notif.non_lues ? `<span class="badge count">${S.notif.non_lues}</span>` : '';
  } catch (e) { /* silencieux */ }
}

function lienVersHash(lien) {
  if (!lien) return '';
  if (lien.startsWith('reclamation:')) return '#/reclamation/' + lien.split(':')[1];
  return '#/' + lien;
}

function toggleNotifs() {
  const p = $('#notif-panel');
  if (p.innerHTML) { p.innerHTML = ''; return; }
  const items = S.notif.items;
  p.innerHTML = `<div class="notif-panel"><div class="modal-head" style="padding:10px 14px"><b>Notifications</b>
    <button class="btn sm" id="notif-all">Tout marquer comme lu</button></div>
    ${items.length ? items.map((n) => `<div class="notif-item ${n.lu === 'OUI' ? '' : 'unread'}" data-id="${esc(n.id)}" data-lien="${esc(n.lien)}">
      <div>${esc(n.message)}</div><div class="muted small">${fmtDate(n.date, 1)}</div></div>`).join('') : '<div class="empty">Aucune notification</div>'}</div>`;
  $('#notif-all').onclick = async () => { await api('notifications.lire', {}).catch(() => {}); p.innerHTML = ''; chargerNotifs(); };
  $$('.notif-item', p).forEach((it) => {
    it.onclick = async () => {
      p.innerHTML = '';
      api('notifications.lire', { ids: [it.dataset.id] }).then(chargerNotifs).catch(() => {});
      const h = lienVersHash(it.dataset.lien);
      if (h) { if (location.hash === h) route(); else location.hash = h; }
    };
  });
}

async function route() {
  if (!S.user) return renderLogin();
  // changer de page ferme les fenêtres ouvertes (sauf les fenêtres obligatoires, sans bouton de fermeture)
  $$('#modal-root .modal-bg').forEach((w) => { if (w.querySelector('.modal-head [data-close]')) w.remove(); });
  const [, view = 'dashboard', param = ''] = (location.hash || '#/dashboard').split('/');
  const permis = MENUS[S.user.role].map((m) => m[0]).concat(['reclamation']);
  const v = permis.includes(view) ? view : 'dashboard';
  $$('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === v));
  const titre = (MENUS[S.user.role].find((m) => m[0] === v) || [, 'Réclamation'])[1];
  $('#page-title').textContent = titre;
  $('#notif-panel').innerHTML = '';
  // chaque page s'affiche dans un conteneur neuf : une page précédente encore en chargement (serveur lent)
  // écrit dans son ancien conteneur, détaché, et ses erreurs éventuelles sont ignorées
  const seq = ++S.routeSeq;
  const el = document.createElement('div');
  $('#view').replaceChildren(el);
  el.innerHTML = loading();
  try { await VIEWS[v](el, decodeURIComponent(param)); }
  catch (e) {
    if (seq !== S.routeSeq || !el.isConnected) return; // on a changé de page entre-temps
    console.error(e);
    const tech = (e instanceof TypeError || e instanceof ReferenceError || e instanceof SyntaxError) && e.stack ? `<details class="small" style="margin-top:8px"><summary>Détails techniques (à transmettre au service informatique)</summary><pre style="white-space:pre-wrap;font-size:12px">${esc(String(e.stack).split('\n').slice(0, 6).join('\n'))}\nVersion : ${esc(VERSION_APP)} · ${esc(navigator.userAgent)}</pre></details>` : '';
    el.innerHTML = `<div class="alert err">${esc(e.message)}<div style="margin-top:8px"><button class="btn sm" onclick="location.reload()">Recharger la page</button></div>${tech}</div>`;
  }
}
const VERSION_APP = '2026-12-16';

/* ===================== Vues ===================== */
const VIEWS = {};

/* ---------- Tableau de bord ---------- */
const stat = (v, l, cls = '', href = '') => `<div class="stat ${cls} ${href ? 'click' : ''}" ${href ? `onclick="location.hash='${href}'"` : ''}><div class="l">${esc(l)}</div><div class="v">${nf(v)}</div></div>`;
const pct = (a, b) => (b ? Math.round((a / b) * 100) + ' %' : '—');

VIEWS.dashboard = async (el) => {
  const d = await api('tableau.bord');
  if (!el.isConnected) return; // page quittée pendant le chargement
  const u = S.user;
  // réponse incomplète (déploiement Apps Script pas à jour, rôle inattendu…) : on affiche des zéros plutôt que de planter
  const incomplet = !d || !d.cartes;
  const zero = { total: 0, PRODUITE: 0, REMISE_AGENT: 0, REMISE_BENEFICIAIRE: 0, NON_AFFECTEE: 0, EN_ATTENTE: 0, EN_COURS: 0, TRAITEE: 0, a_traiter: 0, retrouves: 0, non_retrouves: 0, non_vues: 0 };
  d.cartes = d.cartes || { ...zero };
  if ((d.role === 'AGENT' || d.role === 'TSI') && !d.reclamations) d.reclamations = { ...zero };
  d.par_agent = d.par_agent || [];
  if (!d.role) d.role = u.role;
  let html = (!estInstallee() && localStorage.getItem('cmu_install_ferme') !== '1' && window.matchMedia('(max-width: 860px)').matches)
    ? `<div class="install-banner install-btn" id="install-banner"><img src="img/icon-192.png" alt=""><div><b>Installez l'application</b><div class="small">Accès direct depuis l'écran d'accueil, en plein écran.</div></div>
        <button class="btn primary sm" id="install-go">Installer</button><button class="btn ghost sm" id="install-x" aria-label="Fermer">${ic('close', 18)}</button></div>` : '';
  html += `<div class="page-head"><div><h1>Bonjour ${esc(u.nom_complet)}</h1><div class="muted">Situation au ${fmtDate(new Date().toISOString(), 1)}</div></div></div>`;
  if (incomplet) html += `<div class="alert warn">${ic('clock', 18)} Le serveur n'a pas renvoyé les compteurs de cartes (rôle reçu : « ${esc(d.role || '?')} », version du serveur : ${esc(S.versionServeur || 'ancienne')}). Les chiffres ci-dessous sont à zéro. Prévenez l'administrateur : le déploiement Apps Script est probablement à mettre à jour.</div>`;
  if (d.role === 'AGENT') {
    html += `<div class="btn-row big-actions"><a class="btn primary big-action" href="#/enrolement">${ic('userplus', 22)}<span>Nouvel enrôlement</span></a><a class="btn big-action" href="#/nouvelle-reclamation">${ic('edit', 22)}<span>Nouvelle réclamation</span></a></div>
      ${d.groupes ? `<h2>Mes enrôlements de groupe</h2><div class="stats">${stat(d.groupes.groupes, 'Groupes', '', '#/mes-groupes')}${stat(d.groupes.cartes, 'Cartes produites', '', '#/mes-groupes')}${stat(d.groupes.remises, 'Remises au groupe', 'vert', '#/mes-groupes')}${stat(d.groupes.cartes - d.groupes.remises, 'Pas encore remises', 'orange', '#/mes-groupes')}</div>` : ''}
      ${d.enrolements && d.enrolements.enroles ? `<h2>Mes enrôlements</h2><div class="stats">${stat(d.enrolements.enroles, 'Personnes enrôlées', '', '#/mes-enrolements')}${stat(d.enrolements.produits, 'Cartes produites', 'vert', '#/mes-enrolements')}${stat(d.enrolements.reste, 'Reste à produire', 'jaune', '#/mes-enrolements')}</div>` : ''}
      ${d.cartes_dormantes ? `<div class="alert warn">${ic('clock', 18)} <b>${nf(d.cartes_dormantes)}</b> carte(s) reçue(s) depuis plus de ${d.relance_jours} jours ne sont pas encore remises. <a href="#/mes-cartes/REMISE_AGENT">Les voir</a></div>` : ''}
      <h2>Mes cartes</h2><div class="stats">
      ${stat(d.cartes.total, 'Cartes produites pour moi', '', '#/mes-cartes/TOUTES')}
      ${stat(d.cartes.PRODUITE, 'Pas encore reçues de la distribution', 'orange', '#/mes-cartes/PRODUITE')}
      ${stat(d.cartes.REMISE_AGENT, 'Reçues, à remettre aux bénéficiaires', 'bleu', '#/mes-cartes/REMISE_AGENT')}
      ${stat(d.cartes.REMISE_BENEFICIAIRE, 'Remises aux bénéficiaires', 'vert', '#/mes-cartes/REMISE_BENEFICIAIRE')}
      ${stat(d.inconnues_disponibles, 'Cartes « Inconnu » à identifier', 'jaune', '#/inconnues')}</div>
      <h2>Mes réclamations</h2><div class="stats">
      ${stat(d.reclamations.total, 'Envoyées', '', '#/mes-reclamations')}
      ${stat(d.reclamations.NON_AFFECTEE + d.reclamations.EN_ATTENTE + d.reclamations.EN_COURS, 'En cours de traitement', 'orange', '#/mes-reclamations')}
      ${stat(d.reclamations.TRAITEE, 'Traitées', 'vert', '#/mes-reclamations')}
      ${stat(d.reclamations.retrouves, 'Personnes retrouvées et produites', 'vert', '#/mes-reclamations')}
      ${stat(d.reclamations.non_retrouves, 'Personnes non retrouvées', 'rouge', '#/mes-reclamations')}
      ${stat(d.reclamations.non_vues, 'Nouvelles réponses', 'bleu', '#/mes-reclamations')}</div>`;
  } else if (d.role === 'TSI') {
    html += `${d.cartes_dormantes ? `<div class="alert warn">${ic('clock', 18)} <b>${nf(d.cartes_dormantes)}</b> carte(s) reçue(s) depuis plus de ${d.relance_jours} jours ne sont pas encore remises. <a href="#/mes-cartes/REMISE_AGENT">Les voir</a></div>` : ''}<h2>Mes cartes</h2><div class="stats">
      ${stat(d.cartes.total, 'Cartes à mon nom', '', '#/mes-cartes/TOUTES')}
      ${stat(d.cartes.PRODUITE, 'Pas encore reçues de la distribution', 'orange', '#/mes-cartes/PRODUITE')}
      ${stat(d.cartes.REMISE_AGENT, 'Reçues, à remettre aux bénéficiaires', 'bleu', '#/mes-cartes/REMISE_AGENT')}
      ${stat(d.cartes.REMISE_BENEFICIAIRE, 'Remises aux bénéficiaires', 'vert', '#/mes-cartes/REMISE_BENEFICIAIRE')}
      ${stat(d.inconnues_disponibles, 'Cartes « Inconnu » à identifier', 'jaune', '#/inconnues')}</div>
      <h2>Réclamations</h2><div class="stats">
      ${stat(d.reclamations.total, 'Réclamations reçues', '', '#/a-traiter')}
      ${stat(d.reclamations.EN_ATTENTE + d.reclamations.EN_COURS, 'À traiter', 'orange', '#/a-traiter')}
      ${stat(d.reclamations.TRAITEE, 'Traitées', 'vert', '#/a-traiter')}
      ${stat(d.reclamations.a_traiter, 'Personnes en attente', 'orange')}
      ${stat(d.reclamations.retrouves, 'Retrouvées et produites', 'vert')}
      ${stat(d.reclamations.non_retrouves, 'Non retrouvées', 'rouge')}</div>`;
  } else {
    if (!d.cartes.total) {
      html += (d.role === 'ADMIN' || d.role === 'SUPERVISEUR')
        ? `<div class="alert info">Aucune carte pour le moment. Commencez par <a href="#/import"><b>importer un fichier de production</b></a>.</div>`
        : '<div class="alert info">Aucune carte pour le moment. Les fichiers de production sont importés par l\'administrateur : les cartes apparaîtront ici ensuite.</div>';
    }
    html += `<h2>Cartes</h2><div class="stats">
      ${stat(d.cartes.total, 'Cartes produites (total)', '', '#/distribution')}
      ${stat(d.cartes.PRODUITE, 'À remettre aux agents', 'orange', '#/distribution')}
      ${stat(d.cartes.REMISE_AGENT, 'Chez les agents', 'bleu')}
      ${d.dormantes ? stat(d.dormantes, `Dormantes : chez l'agent depuis plus de ${d.relance_jours} j`, 'rouge', '#/dashboard') : ''}
      ${stat(d.cartes.REMISE_BENEFICIAIRE, 'Remises aux bénéficiaires', 'vert')}
      ${stat(d.inconnues_libres, '« Inconnu » non identifiées', 'jaune')}
      ${stat(d.inconnues_attribuees_a_remettre, '« Inconnu » identifiées, à remettre', 'bleu', '#/distribution')}
      ${d.non_rattachees ? stat(d.non_rattachees, 'Feuilles sans agent correspondant', 'rouge', '#/distribution') : ''}</div>`;
    if (d.enrolements && d.enrolements.enroles) {
      html += `<h2>Enrôlements</h2><div class="stats">${stat(d.enrolements.enroles, 'Personnes enrôlées', '', '#/enrolements')}${stat(d.enrolements.produits, 'Cartes produites', 'vert', '#/enrolements')}
        ${stat(d.enrolements.reste, 'Reste à produire', 'jaune', '#/enrolements')}</div>`;
    }
    if (d.reclamations) {
      html += `<h2>Réclamations</h2><div class="stats">
        ${stat(d.reclamations.total, 'Total', '', '#/reclamations')}
        ${d.reclamations.NON_AFFECTEE ? stat(d.reclamations.NON_AFFECTEE, 'Non affectées (aucun TSI)', 'rouge', '#/reclamations') : ''}
        ${stat(d.reclamations.EN_ATTENTE + d.reclamations.EN_COURS, 'En traitement', 'orange', '#/reclamations')}
        ${stat(d.reclamations.TRAITEE, 'Traitées', 'vert', '#/reclamations')}
        ${stat(d.reclamations.retrouves, 'Personnes retrouvées et produites', 'vert')}
        ${stat(d.reclamations.non_retrouves, 'Personnes non retrouvées', 'rouge', '#/export')}</div>`;
    }
    if (d.par_agent.length) html += `<div class="card"><div class="page-head" style="margin-bottom:8px"><h2 style="margin:0">Situation par agent</h2>
      <div class="btn-row">${d.dormantes && !lectureSeule() ? '<button class="btn sm" id="relancer">Relancer les agents maintenant</button>' : ''}<button class="btn sm" id="exp-agents">Exporter en Excel</button></div></div><div id="tab-agents"></div></div>`;
    if (d.par_tsi) html += `<div class="card"><h2>Charge des TSI</h2><div id="tab-tsi"></div></div>`;
  }
  el.innerHTML = html;
  if ($('#install-go')) {
    $('#install-go').onclick = installerApplication;
    $('#install-x').onclick = () => { localStorage.setItem('cmu_install_ferme', '1'); $('#install-banner').remove(); };
  }
  if ($('#relancer')) {
    $('#relancer').onclick = async (e) => {
      if (!(await confirmer(`Envoyer une relance à chaque agent qui a des cartes dormantes (reçues depuis plus de ${d.relance_jours} jours) ?`, 'Relancer'))) return;
      run(e.target, async () => { const r = await api('maintenance.relancer'); toast(`${r.agents_relances} agent(s) relancé(s) pour ${r.cartes} carte(s).`, 'ok'); });
    };
  }
  if (d.par_agent && d.par_agent.length) {
    dataTable($('#tab-agents'), {
      rows: d.par_agent, placeholder: 'Rechercher un agent…', searchKeys: ['nom', 'zone'],
      columns: [
        { key: 'nom', label: 'Agent' }, { label: 'Type', render: (r) => esc(r.role === 'TSI' ? 'TSI' : (LIB.typeAgent[r.type_agent] || '')) },
        { label: 'Total', render: (r) => nf(r.total) }, { label: 'À remettre (distribution)', render: (r) => nf(r.PRODUITE) },
        { label: 'Chez l\'agent', render: (r) => nf(r.REMISE_AGENT) },
        { label: `Dormantes (> ${d.relance_jours} j)`, render: (r) => (r.dormantes ? `<span class="badge rouge">${nf(r.dormantes)}</span>` : '<span class="muted">0</span>') },
        { label: 'Remises bénéf.', render: (r) => nf(r.REMISE_BENEFICIAIRE) },
        { label: 'Taux de remise', render: (r) => pct(r.REMISE_BENEFICIAIRE, r.total) },
        { label: 'Réclamations', render: (r) => `${nf(r.reclamations)} <span class="muted small">(${nf(r.reclamations_traitees)} traitées)</span>` },
      ],
      onRowClick: S.user.role !== 'AGENT' ? (r) => { location.hash = '#/distribution/' + encodeURIComponent('agent:' + r.id); } : null,
    });
    $('#exp-agents').onclick = () => exporterXlsx('situation_par_agent.xlsx', d.par_agent.map((r) => ({
      Agent: r.nom, Type: r.role === 'TSI' ? 'TSI' : (LIB.typeAgent[r.type_agent] || ''), Zone: r.zone, 'Total cartes': r.total, 'À remettre (distribution)': r.PRODUITE,
      'Chez l\'agent': r.REMISE_AGENT, 'Remises aux bénéficiaires': r.REMISE_BENEFICIAIRE, 'Taux de remise': pct(r.REMISE_BENEFICIAIRE, r.total),
      'Réclamations': r.reclamations, 'Réclamations traitées': r.reclamations_traitees })), 'Situation');
  }
  if (d.par_tsi) {
    dataTable($('#tab-tsi'), {
      rows: d.par_tsi, columns: [{ key: 'nom', label: 'TSI' }, { label: 'État', render: (r) => (r.actif !== 'OUI' ? '<span class="badge rouge">Désactivé</span>' : r.indisponible === 'OUI' ? '<span class="badge orange">Indisponible</span>' : '<span class="badge vert">Disponible</span>') },
        { label: 'Affectées', render: (r) => nf(r.total) }, { label: 'Ouvertes', render: (r) => nf(r.ouvertes) }, { label: 'Traitées', render: (r) => nf(r.traitees) }],
    });
  }
};

/* ---------- Agent : mes cartes ---------- */
VIEWS['mes-cartes'] = async (el, param) => {
  let cartes = await api('cartes.liste');
  if (!el.isConnected) return; // page quittée pendant le chargement
  const bord = await api('tableau.bord').catch(() => null);
  if (!el.isConnected) return; // page quittée pendant le chargement
  const nbArch = bord && bord.cartes ? bord.cartes.archivees || 0 : 0;
  const onglets = [
    ['PRODUITE', 'Produites – pas encore reçues'], ['REMISE_AGENT', 'Reçues – à remettre'], ['REMISE_BENEFICIAIRE', 'Remises aux bénéficiaires'], ['', 'Toutes'],
  ];
  let actif = param === 'TOUTES' ? '' : (['PRODUITE', 'REMISE_AGENT', 'REMISE_BENEFICIAIRE'].includes(param) ? param : 'REMISE_AGENT');
  el.innerHTML = `<div class="page-head"><div><h1>Mes cartes</h1><div class="muted">Cochez les cartes que vous avez remises aux bénéficiaires.</div></div>
    <div class="btn-row">${btnScanner('mscan')}<button class="btn" id="mgrp">${ic('users', 18)}<span>Groupes</span></button><button class="btn" id="exp">Exporter en Excel</button></div></div>
    ${nbArch ? `<div class="alert info small">${nf(nbArch)} carte(s) plus ancienne(s), déjà remise(s) aux bénéficiaires, ont été archivée(s). Elles figurent dans <a href="#/decharges">Décharges</a>.</div>` : ''}
    <div class="tabs" id="tabs"></div><div id="fd-zone"></div><div id="hint"></div><div id="tbl"></div>`;
  const cols = [
    { label: '', render: (r) => vignette(r, 'sm') },
    { key: 'numero_carte', label: 'N° carte', optionnel: true }, { key: 'code_immatriculation', label: 'Code immat.' }, { key: 'nom_complet', label: 'Bénéficiaire' }, { key: 'qualite', label: 'Qualité' },
    { key: 'commune', label: 'Commune' }, { label: 'Enregistré le', render: (r) => fmtDate(r.date_enregistrement) }, { label: 'Statut', render: (r) => badge(LIB.carte, r.statut) + (r.remise_directe === 'OUI' ? ' <span class="badge vert" title="Retirée par le bénéficiaire au Service Régional">Remise directe SR</span>' : '') + (r.attribue_par ? (r.attribue_par.startsWith('Réclamation') ? ` <span class="badge bleu">${esc(r.attribue_par)}</span>` : ' <span class="badge jaune" title="Carte « Inconnu » que vous avez identifiée">Inconnu</span>') : '') },
    { label: 'Reçue le', render: (r) => (r.remise_directe === 'OUI' ? '' : fmtDate(r.date_remise_agent) + anciennete(r)) }, { label: 'Remise le', render: (r) => fmtDate(r.date_remise_benef) },
  ];
  const seuil = (bord && bord.relance_jours) || 30;
  function anciennete(r) {
    if (r.statut !== 'REMISE_AGENT' || !r.date_remise_agent) return '';
    const j = Math.floor((Date.now() - new Date(r.date_remise_agent)) / 86400000);
    return j > seuil ? ` <span class="badge rouge" title="Carte dormante">depuis ${j} j</span>` : '';
  }
  const fdMes = filtreDates('fd-mes', () => { renderTabs(); table.setRows(filtre()); table.clear(); }, 'date_enregistrement');
  const filtre = () => cartes.filter((c) => (!actif || c.statut === actif) && fdMes.test(c));
  const renderTabs = () => {
    $('#tabs').innerHTML = onglets.map(([k, l]) => `<button class="${k === actif ? 'active' : ''}" data-k="${k}">${esc(l)} (${nf(cartes.filter((c) => (!k || c.statut === k) && fdMes.test(c)).length)})</button>`).join('');
    $('#hint').innerHTML = actif === 'PRODUITE' && cartes.some((c) => c.statut === 'PRODUITE')
      ? '<div class="alert info small">Ces cartes ne vous ont pas encore été remises par l\'agent de distribution : vous pourrez les remettre aux bénéficiaires dès que vous les aurez reçues.</div>' : '';
    $$('#tabs button').forEach((b) => { b.onclick = () => {
      actif = b.dataset.k;
      renderTabs(); table.setRows(filtre()); table.clear();
    }; });
  };
  const table = dataTable($('#tbl'), {
    rows: [], columns: cols, selectable: true, placeholder: 'Rechercher par n° de carte, code d\'immatriculation, nom, commune…',
    searchKeys: ['numero_carte', 'code_immatriculation', 'code_famille', 'nom_complet', 'commune', 'qualite', 'telephone', 'cni', 'adresse', 'saisi_par'], onRowClick: (r) => detailCarte(r.id),
    emptyText: 'Aucune carte dans cette catégorie.',
    item: (r) => carteItem(r, [r.date_enregistrement ? `Enregistré le ${fmtDate(r.date_enregistrement)}` : '', r.date_remise_benef ? `Remise le ${fmtDate(r.date_remise_benef)}` : r.date_remise_agent && r.remise_directe !== 'OUI' ? `Reçue le ${fmtDate(r.date_remise_agent)}${anciennete(r)}` : ''].filter(Boolean).join(' · ')),
    cochable: (r) => r.statut === 'REMISE_AGENT',
    raisonNonCochable: 'Seules les cartes reçues de la distribution peuvent être remises aux bénéficiaires',
    actions: [{ label: 'Remettre aux bénéficiaires', cls: 'primary', onClick: (rows) => remettreBenef(rows) }],
  });
  $('#fd-zone').innerHTML = fdMes.html; fdMes.brancher();
  renderTabs(); table.setRows(filtre());
  $('#exp').onclick = () => exporterXlsx('mes_cartes.xlsx', table.filtered().map(carteExportRow), 'Mes cartes');
  $('#mgrp').onclick = async () => {
    const declares = await api('enrolements.groupes', {}).catch(() => []);
    const g = await choisirGroupe(cartes.filter((c) => !actif || c.statut === actif), 'Les cartes du groupe sont affichées et cochées : faites la remise en indiquant le responsable.', declares);
    if (!g) return;
    table.setQuery(''); fdMes.appliquer(g); table.selectAll();
    toast(`${table.filtered().length} carte(s) du groupe affichée(s).`, 'ok');
  };
  $('#mscan').onclick = async () => {
    const r = await scannerCni();
    if (!r) return;
    actif = ''; renderTabs(); table.setRows(filtre()); table.clear();
    const nom = [r.prenom, r.nom].filter(Boolean).join(' ');
    table.setQuery(r.nin || nom);
    if (r.nin && nom && !table.filtered().length) table.setQuery(nom);
    if (!table.filtered().length) toast('Aucune de vos cartes ne correspond à cette CNI. Essayez « Rechercher un bénéficiaire ».', 'err');
  };

  function remettreBenef(rows) {
    const ok = rows.filter((r) => r.statut === 'REMISE_AGENT');
    if (!ok.length) return toast('Seules les cartes que vous avez reçues (onglet « Reçues – à remettre ») peuvent être remises.', 'err');
    const m = modal({
      title: `Remise de ${ok.length} carte(s) aux bénéficiaires`,
      body: `${ok.length < rows.length ? `<div class="alert warn">${rows.length - ok.length} carte(s) ignorée(s) : pas encore reçues ou déjà remises.</div>` : ''}
        <p class="muted small" style="margin-top:0">Vérifiez l'identité du bénéficiaire (photo, nom, code) avant de confirmer.</p>
        ${listeCartes(ok)}
        ${blocResponsable(!!(fdMes.groupe && ok.length > 1))}
        <div class="field" style="margin-top:14px"><label>Date de remise</label><input type="date" id="dr" value="${today()}" max="${today()}"></div>
        <div class="field"><label>Observation (facultatif)</label><textarea id="ob"></textarea></div>`,
      foot: '<button class="btn" data-close>Annuler</button><button class="btn primary" id="ok">Confirmer la remise</button>',
    });
    observerPhotos(m.el); brancherResponsable(m.el);
    $('#ok', m.el).onclick = (e) => run(e.target, async () => {
      const r = await api('cartes.remettreBeneficiaire', { ids: ok.map((x) => x.id), date: $('#dr', m.el).value, observation: $('#ob', m.el).value, retire_par: lireResponsable(m.el) });
      m.close(); toast(`${r.remises} carte(s) enregistrée(s) comme remises.`, 'ok');
      cartes = await api('cartes.liste'); renderTabs(); table.setRows(filtre()); table.clear();
    });
  }
};

/* ---------- Filtre par période (listes de cartes) ---------- */
const CHAMPS_DATE = [['date_enregistrement', 'Enregistrement du bénéficiaire'], ['date_remise_agent', 'Remise à l\'agent'], ['date_remise_benef', 'Remise au bénéficiaire'], ['date_production', 'Import de la production']];
/** Champs « Date de … / Du / Au » ; onChange() est appelé à chaque modification. Renvoie { test(row), actif(), champ(v), html }. */
function filtreDates(id, onChange, champDefaut = 'date_remise_agent') {
  let champ = champDefaut, choisi = false;
  const html = `<div class="filtre-dates" id="${id}">
    <div class="field"><label>Date de</label><select data-fd="champ">${CHAMPS_DATE.map(([k, l]) => `<option value="${k}" ${k === champ ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div class="field"><label>Du</label><input type="date" data-fd="du"></div>
    <div class="field"><label>Au</label><input type="date" data-fd="au"></div>
    <div class="field fd-adr"><label>Adresse (fautes tolérées)</label><input type="search" data-fd="adresse" placeholder="ex. TEFESS"></div>
    <button type="button" class="btn sm" data-fd="effacer" hidden>Effacer</button>
    <div class="fd-groupe" data-fd="groupe" hidden></div></div>`;
  const val = (k) => { const e = $(`#${id} [data-fd="${k}"]`); return e ? e.value : ''; };
  const api2 = {
    html,
    brancher() {
      const z = $('#' + id); if (!z) return;
      z.addEventListener('change', (e) => { if (e.target.dataset.fd === 'champ') { champ = e.target.value; choisi = true; } api2.maj(); onChange(); });
      let t; $('[data-fd="adresse"]', z).addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { api2.maj(); onChange(); }, 250); });
      $('[data-fd="effacer"]', z).onclick = () => { ['du', 'au', 'adresse'].forEach((k) => { $(`[data-fd="${k}"]`, z).value = ''; }); api2.groupe = null; api2.maj(); onChange(); };
      z.addEventListener('click', (e) => { if (e.target.closest('[data-fd-sortir]')) { api2.groupe = null; api2.maj(); onChange(); } });
    },
    maj() {
      const b = $(`#${id} [data-fd="effacer"]`); if (b) b.hidden = !api2.actif();
      const gz = $(`#${id} [data-fd="groupe"]`);
      if (gz) {
        const g = api2.groupe;
        gz.hidden = !g;
        gz.innerHTML = g ? `${ic('users', 16)}<span>Groupe : <b>${esc(g.adresse || 'toutes adresses')}</b> · ${g.debut ? (g.debut === g.fin ? fmtDate(g.debut) : `du ${fmtDate(g.debut)} au ${fmtDate(g.fin)}`) : ''}${g.saisi_par ? ' · ' + esc(g.saisi_par) : ''} · ${g.ids.size} carte(s)</span><button type="button" class="btn sm" data-fd-sortir>Quitter le groupe</button>` : '';
      }
    },
    actif: () => !!(val('du') || val('au') || val('adresse') || api2.groupe),
    /** applique un groupe d'enrôlement : même jour d'enregistrement + même adresse */
    appliquer(g) {
      const z = $('#' + id); if (!z) return;
      ['du', 'au', 'adresse'].forEach((k) => { $(`[data-fd="${k}"]`, z).value = ''; });
      api2.groupe = { ...g, ids: new Set(g.cartes.map((c) => c.id)) }; api2.maj(); onChange();
    },
    /** change le champ par défaut (ex. selon le statut affiché), sauf si l'utilisateur l'a choisi lui-même */
    champ(v) { if (choisi) return; champ = v; const e = $(`#${id} [data-fd="champ"]`); if (e) e.value = v; },
    test(r) {
      const du = val('du'), au = val('au'), adr = norm(val('adresse'));
      if (api2.groupe && !api2.groupe.ids.has(r.id)) return false;
      if (adr && !adresseProche(r.adresse, adr)) return false;
      if (!du && !au) return true;
      const d = String(r[champ] || '').slice(0, 10);
      if (!d) return false;
      return (!du || d >= du) && (!au || d <= au);
    },
  };
  return api2;
}

/* ---------- Adresses : comparaison tolérante aux fautes de saisie ---------- */
// mots sans valeur pour distinguer une adresse (« Quartier », « Qrt », « Cité »…) et abréviations courantes
const MOTS_ADRESSE_VIDES = new Set(['quartier', 'quarier', 'qartier', 'quatier', 'qrt', 'qt', 'qtr', 'qtier', 'qter', 'village', 'vlg', 'vge', 'cite', 'rue', 'avenue', 'av', 'lot', 'lots', 'parcelle',
  'n', 'no', 'num', 'numero', 'de', 'du', 'des', 'la', 'le', 'les', 'l', 'd', 'a', 'au', 'aux', 'chez', 'pres', 'sis', 'commune', 'departement', 'region', 'zone', 'secteur', 'et']);
// noms de régions, départements et communes : trop généraux pour distinguer deux quartiers
// (« Thiès Keur Dago » et « Thiès Randoulène » ne sont pas la même adresse)
let LIEUX_GENERAUX = null;
function lieuxGeneraux() {
  if (LIEUX_GENERAUX) return LIEUX_GENERAUX;
  LIEUX_GENERAUX = new Set();
  const ajouter = (t) => norm(t).split(' ').forEach((m) => { if (m.length >= 3) LIEUX_GENERAUX.add(m.replace(/(.)\1+/g, '$1')); });
  try {
    Object.keys(REF.departements_par_region || {}).forEach(ajouter);
    Object.values(REF.departements_par_region || {}).flat().forEach(ajouter);
    Object.values(REF.communes_par_departement || {}).flat().forEach(ajouter);
  } catch (e) { /* référentiel absent */ }
  return LIEUX_GENERAUX;
}
function cleAdresse(a) {
  const mots = norm(a).replace(/(\D)(\d)/g, '$1 $2').split(' ').filter((m) => m && !MOTS_ADRESSE_VIDES.has(m))
    .map((m) => m.replace(/(.)\1+/g, '$1')); // lettres doublées : « tefess » = « tefes »
  // on retire les noms de lieux généraux s'il reste des mots plus précis (« Quartier Tefess Mbour » → « tefes »)
  const precis = mots.filter((m) => !lieuxGeneraux().has(m));
  return (precis.length ? precis : mots).join(' ');
}
function distanceEdition(a, b) {
  if (a === b) return 0;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
const motsProches = (x, y) => x === y || (Math.min(x.length, y.length) >= 4 && (x.startsWith(y) || y.startsWith(x))) || distanceEdition(x, y) <= (Math.max(x.length, y.length) >= 7 ? 2 : Math.max(x.length, y.length) >= 4 ? 1 : 0);
/** Deux adresses désignent-elles le même lieu ? (fautes de frappe, accents, « Quartier », ordre des mots, mots en plus) */
function adressesSimilaires(a, b) {
  const ka = cleAdresse(a), kb = cleAdresse(b);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  const ta = ka.split(' '), tb = kb.split(' ');
  // numéros différents (« Mbour 1 » / « Mbour 2 », « Lot 12 » / « Lot 21 ») : lieux différents
  const na = ta.filter((m) => /^\d+$/.test(m)).join(' '), nb = tb.filter((m) => /^\d+$/.test(m)).join(' ');
  if (na && nb && na !== nb) return false;
  const [petit, grand] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  // tous les mots de l'adresse la plus courte se retrouvent (à une faute près) dans l'autre
  if (petit.every((m) => grand.some((x) => motsProches(m, x)))) return true;
  const ca = ka.replace(/ /g, ''), cb = kb.replace(/ /g, '');
  return Math.max(ca.length, cb.length) >= 5 && distanceEdition(ca, cb) / Math.max(ca.length, cb.length) <= 0.2;
}
/** Filtre « adresse » : chaque mot cherché doit se retrouver dans l'adresse, à une faute près. */
function adresseProche(adresse, q) {
  const kq = cleAdresse(q), ka = cleAdresse(adresse);
  if (!kq) return true;
  if (!ka) return false;
  if (ka.includes(kq) || norm(adresse).includes(norm(q))) return true;
  const ta = ka.split(' ');
  return kq.split(' ').every((m) => ta.some((x) => motsProches(m, x) || (m.length >= 4 && x.includes(m))));
}

/* ---------- Enrôlements de groupe ---------- */
/**
 * Regroupe les cartes enregistrées le même jour, à la même adresse, par le même agent d'enrôlement
 * (au moins 2 cartes). Ouvre la liste ; résout avec le groupe choisi ou null.
 */
/** Écart en jours entre deux dates AAAA-MM-JJ. */
const ecartJours = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400000);
/** Découpe des cartes en périodes : une nouvelle période commence quand deux jours d'enregistrement consécutifs sont séparés de plus de « ecart » jours. */
function periodes(cartes, ecart) {
  const sansDate = cartes.filter((c) => !c.date_enregistrement);
  const avec = cartes.filter((c) => c.date_enregistrement).sort((x, y) => x.date_enregistrement.localeCompare(y.date_enregistrement));
  const out = [];
  avec.forEach((c) => {
    const p = out[out.length - 1];
    if (p && ecartJours(p.fin, c.date_enregistrement) <= ecart) { p.cartes.push(c); p.fin = c.date_enregistrement; }
    else out.push({ debut: c.date_enregistrement, fin: c.date_enregistrement, cartes: [c] });
  });
  if (sansDate.length) out.push({ debut: '', fin: '', cartes: sansDate });
  return out;
}
const libellePeriode = (g) => {
  if (!g.debut) return 'date d\'enregistrement inconnue';
  if (g.debut === g.fin) return `le ${fmtDate(g.debut)}`;
  const jours = {};
  g.cartes.forEach((c) => { if (c.date_enregistrement) jours[c.date_enregistrement] = (jours[c.date_enregistrement] || 0) + 1; });
  const j = Object.keys(jours).sort();
  return `du ${fmtDate(g.debut)} au ${fmtDate(g.fin)} (${j.length} jour(s) : ${j.map((d) => `${fmtDate(d).slice(0, 5)} ×${jours[d]}`).join(', ')})`;
};

/**
 * Choix d'un groupe d'enrôlement (sur un ou plusieurs jours). Trois façons de regrouper :
 *  - « déclarés » : groupes saisis par les agents dans « Nouvel enrôlement » (le plus fiable) ;
 *  - même agent d'enrôlement + adresse proche, jours rapprochés ;
 *  - même agent d'enrôlement, toutes adresses, jours rapprochés.
 * Résout avec le groupe choisi ({ cartes, adresse, debut, fin, saisi_par… }) ou null.
 */
function choisirGroupe(rows, aide, declares = []) {
  return new Promise((resolve) => {
    const parId = {}; rows.forEach((r) => { parId[r.id] = r; });
    const groupesDeclares = (declares || []).map((g) => ({ ...g, adresse: g.lieu, saisi_par: g.agent_nom, variantes: [], declare: true,
      cartes: (g.carte_ids || []).map((id) => parId[id]).filter(Boolean) })).filter((g) => g.cartes.length);
    let ecart = 2;
    const calculer = () => {
      const parAgent = {};
      rows.forEach((r) => { const k = norm(r.saisi_par); (parAgent[k] = parAgent[k] || { saisi_par: r.saisi_par, cartes: [] }).cartes.push(r); });
      const parAdresse = [], parJours = [];
      Object.values(parAgent).forEach((a) => {
        periodes(a.cartes, ecart).forEach((p) => { if (p.cartes.length >= 2) parJours.push({ ...p, saisi_par: a.saisi_par, adresse: '', variantes: [] }); });
        // adresses rapprochées (sur toute la période de l'agent), puis découpage en jours rapprochés
        const amas = [], freq = {};
        a.cartes.forEach((c) => { const ad = String(c.adresse || '').trim(); if (ad) freq[ad] = (freq[ad] || 0) + 1; });
        Object.keys(freq).sort((x, y) => freq[y] - freq[x]).forEach((ad) => {
          const g = amas.find((x) => x.variantes.some((v) => adressesSimilaires(v, ad)));
          if (g) g.variantes.push(ad); else amas.push({ adresse: ad, variantes: [ad] });
        });
        amas.forEach((g) => {
          const set = new Set(g.variantes);
          periodes(a.cartes.filter((c) => set.has(String(c.adresse || '').trim())), ecart).forEach((p) => {
            if (p.cartes.length < 2) return;
            const vus = new Set(p.cartes.map((c) => String(c.adresse || '').trim()));
            parAdresse.push({ ...p, saisi_par: a.saisi_par, adresse: g.adresse, variantes: g.variantes.filter((v) => v !== g.adresse && vus.has(v)) });
          });
        });
      });
      const tri = (l) => l.sort((x, y) => y.cartes.length - x.cartes.length || String(y.fin).localeCompare(x.fin));
      return { adresse: tri(parAdresse), jour: tri(parJours) };
    };
    let calc = calculer();
    // groupes importés (une feuille Excel = un groupe) : le regroupement est donné par le fichier
    const imp = {};
    rows.forEach((r) => { if (r.groupe_enrolement) (imp[r.groupe_enrolement] = imp[r.groupe_enrolement] || []).push(r); });
    const groupesImportes = Object.entries(imp).map(([nom, cartes]) => {
      const dates = cartes.map((c) => c.date_enregistrement).filter(Boolean).sort();
      const agents = [...new Set(cartes.map((c) => (c.enrole_par_id ? c.enrole_par_nom : '')).filter(Boolean))];
      return { adresse: nom, cartes, variantes: [], importe: true, debut: dates[0] || '', fin: dates[dates.length - 1] || '', agents,
        regionales: cartes.filter((c) => c.saisie_regionale === 'OUI').length, saisi_par: agents.join(', ') };
    }).sort((a, b) => b.cartes.length - a.cartes.length);
    let mode = groupesImportes.length ? 'importes' : groupesDeclares.length ? 'declares' : 'adresse', fini = false;
    const carte = (g, i) => {
      const adrs = [...new Set(g.cartes.map((c) => String(c.adresse || '').trim()).filter(Boolean))];
      return `<button type="button" class="gr" data-i="${i}">
        <span class="gr-n">${g.cartes.length}</span>
        <span class="gr-t"><b>${g.adresse ? esc(g.adresse) : `${adrs.length} adresse(s) : ${esc(adrs.slice(0, 3).join(' · '))}${adrs.length > 3 ? '…' : ''}`}</b>
        <span class="muted small">${g.importe ? `Enrôlement de groupe importé${g.debut ? ` · enregistré ${g.debut === g.fin ? 'le ' + fmtDate(g.debut) : `du ${fmtDate(g.debut)} au ${fmtDate(g.fin)}`}` : ''} · ${g.agents.length ? `agents : ${esc(g.agents.join(', '))}` : 'aucun agent'}${g.regionales ? ` · ${g.regionales} saisie(s) du Service Régional` : ''}` : g.declare ? `Groupe déclaré à l'enrôlement · du ${fmtDate(g.debut)}${g.fin !== g.debut ? ' au ' + fmtDate(g.fin) : ''} · ${g.adhesions} adhésion(s), ${g.produites}/${g.personnes} carte(s) produite(s)` : 'Enregistrées ' + libellePeriode(g)}${g.saisi_par && !g.importe ? ` · ${g.declare ? 'agent' : 'enrôlées par'} ${esc(g.saisi_par)}` : ''}</span>
        ${g.variantes.length ? `<span class="small gr-var">Variantes de saisie regroupées : ${g.variantes.slice(0, 4).map((v) => `« ${esc(v)} »`).join(', ')}${g.variantes.length > 4 ? '…' : ''}</span>` : ''}
        <span class="small">${g.cartes.slice(0, 4).map((c) => esc(c.nom_complet)).join(', ')}${g.cartes.length > 4 ? '…' : ''}</span></span></button>`;
    };
    const m = modal({
      title: 'Enrôlements de groupe', wide: true,
      body: `<p class="muted small" style="margin-top:0">${esc(aide || '')}</p>
        <div class="seg" role="tablist">${groupesImportes.length ? '<button type="button" data-mode="importes">Groupes importés</button>' : ''}${groupesDeclares.length ? '<button type="button" data-mode="declares">Groupes déclarés à l\'enrôlement</button>' : ''}<button type="button" data-mode="adresse">Même agent, adresse proche</button><button type="button" data-mode="jour">Même agent, toutes adresses</button></div>
        <div class="gr-ecart" id="gr-ecart"><label>Un enrôlement de groupe peut durer plusieurs jours : regrouper les jours séparés de
          <select id="gr-ec"><option value="0">0 jour (même jour seulement)</option><option value="1">1 jour au plus</option><option value="2" selected>2 jours au plus</option><option value="3">3 jours au plus</option><option value="7">7 jours au plus</option></select></label></div>
        <p class="muted small" id="gr-aide"></p>
        <div class="field"><input type="search" id="gr-q" placeholder="Filtrer par adresse, date, agent ou nom…"></div>
        <div class="gr-liste" id="gr-liste"></div>`,
      foot: '<button class="btn" data-close>Fermer</button>',
    });
    const liste = () => (mode === 'importes' ? groupesImportes : mode === 'declares' ? groupesDeclares : calc[mode]);
    const dessiner = () => {
      $$('.seg button', m.el).forEach((x) => x.classList.toggle('on', x.dataset.mode === mode));
      $('#gr-ecart', m.el).hidden = mode === 'declares' || mode === 'importes';
      $('#gr-aide', m.el).innerHTML = mode === 'importes'
        ? 'Groupes importés par l\'administrateur (une feuille Excel = un groupe). Les agents qui ont enrôlé ces bénéficiaires seront prévenus de la remise.'
        : mode === 'declares'
        ? 'Groupes saisis par les agents dans « Nouvel enrôlement » (y compris ceux continués sur plusieurs jours) : seules les cartes <b>déjà produites</b> apparaissent. C\'est le regroupement le plus fiable.'
        : mode === 'adresse'
          ? 'Même agent d\'enrôlement, adresses rapprochées malgré les fautes de saisie, jours d\'enregistrement rapprochés. Si une partie du groupe manque, augmentez l\'écart de jours ou essayez « toutes adresses ».'
          : 'Toutes les cartes du même agent d\'enrôlement sur des jours rapprochés, quelle que soit l\'adresse : décochez ensuite celles qui ne sont pas du groupe.';
      const l = liste();
      $('#gr-liste', m.el).innerHTML = l.length ? l.map(carte).join('') : '<div class="alert info">Aucun groupe d\'au moins 2 cartes.</div>';
      const q = norm($('#gr-q', m.el).value);
      if (q) $$('.gr', m.el).forEach((b) => { b.hidden = !norm(b.textContent).includes(q) && !adresseProche(b.textContent, q); });
    };
    $$('.seg button', m.el).forEach((b) => { b.onclick = () => { mode = b.dataset.mode; dessiner(); }; });
    $('#gr-ec', m.el).onchange = (e) => { ecart = Number(e.target.value); calc = calculer(); dessiner(); };
    $('#gr-q', m.el).oninput = dessiner;
    $('#gr-liste', m.el).addEventListener('click', (e) => { const b = e.target.closest('.gr'); if (!b) return; fini = true; m.close(); resolve(liste()[b.dataset.i]); });
    const obs = new MutationObserver(() => { if (!m.el.isConnected) { obs.disconnect(); if (!fini) { fini = true; resolve(null); } } });
    obs.observe($('#modal-root'), { childList: true });
    dessiner();
  });
}
/** Bloc « retrait par un responsable de groupe » des fenêtres de remise. */
const blocResponsable = (coche) => `<div class="resp-bloc"><label class="resp-l"><input type="checkbox" id="rp-on" ${coche ? 'checked' : ''}> Cartes retirées par un <b>responsable de groupe</b> (enrôlement de groupe)</label>
  <div class="grid g3" id="rp-champs" ${coche ? '' : 'hidden'}>
    <div class="field"><label>Nom complet du responsable <span class="req">*</span></label><input type="text" id="rp-nom" autocomplete="off"></div>
    <div class="field"><label>Téléphone</label><input type="tel" id="rp-tel" inputmode="numeric" maxlength="9" placeholder="771234567"></div>
    <div class="field"><label>N° de pièce (CNI…)</label><input type="text" id="rp-piece" autocomplete="off"></div></div>
  <p class="muted small" id="rp-aide" ${coche ? '' : 'hidden'}>Le responsable signera la décharge à la place des bénéficiaires.</p></div>`;
function brancherResponsable(el) {
  const on = $('#rp-on', el);
  on.onchange = () => { $('#rp-champs', el).hidden = !on.checked; $('#rp-aide', el).hidden = !on.checked; if (on.checked) $('#rp-nom', el).focus(); };
}
function lireResponsable(el) {
  if (!$('#rp-on', el).checked) return null;
  const nom = $('#rp-nom', el).value.trim();
  if (!nom) throw new Error('Indiquez le nom du responsable qui retire les cartes.');
  return { nom, telephone: $('#rp-tel', el).value.trim(), piece: $('#rp-piece', el).value.trim() };
}

/* ---------- Pièces jointes en PDF : la ou les premières pages sont converties en images ---------- */
const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/';
let pdfPret = null;
function chargerPdfJs() {
  if (!pdfPret) {
    pdfPret = (async () => {
      if (!window.pdfjsLib) {
        await new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = PDFJS + 'pdf.min.js'; sc.onload = res; sc.onerror = () => rej(new Error('Impossible de charger le lecteur PDF (vérifiez la connexion).')); document.head.appendChild(sc); });
      }
      // le « worker » est chargé depuis un blob (un worker d'un autre domaine serait refusé par le navigateur)
      const code = await (await fetch(PDFJS + 'pdf.worker.min.js')).text();
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      return window.pdfjsLib;
    })().catch((e) => { pdfPret = null; throw e; });
  }
  return pdfPret;
}
const estPdf = (f) => f && (f.type === 'application/pdf' || /\.pdf$/i.test(f.name || ''));
/** PDF → images JPEG des premières pages (largeur ≈ 1600 px). */
async function pdfEnImages(fichier, maxPages = 2) {
  const lib = await chargerPdfJs();
  const doc = await lib.getDocument({ data: new Uint8Array(await fichier.arrayBuffer()) }).promise;
  const out = [];
  for (let i = 1; i <= Math.min(maxPages, doc.numPages); i++) {
    const page = await doc.getPage(i);
    const v1 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: Math.min(3, 1600 / v1.width) });
    const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    out.push(await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.9)));
  }
  if (!out.length) throw new Error('PDF vide.');
  return out;
}

/* ---------- Cadrage automatique des photos de pièces ---------- */
/** Détecte la pièce sur la photo et la redresse. Renvoie { blob, quad, img } (blob = photo d'origine si rien n'est détecté). */
async function cadrerPiece(fichier, paysage) {
  if (!window.Cadrage) return { blob: fichier, quad: null, img: null };
  try {
    const img = await Cadrage.chargerImage(fichier);
    const quad = Cadrage.detecter(img);
    if (!quad) return { blob: fichier, quad: null, img };
    return { blob: await Cadrage.versBlob(Cadrage.redresser(img, quad, { paysage })), quad, img };
  } catch (e) { return { blob: fichier, quad: null, img: null }; }
}
/** Cadrage à la main : l'agent déplace les 4 coins. Résout avec { blob, quad }, { blob: null } (photo entière) ou undefined (annulé). */
function ajusterCadrage(img, quad, paysage) {
  return new Promise((resolve) => {
    const W = img.naturalWidth, H = img.naturalHeight;
    let q = quad ? quad.map((p) => p.slice()) : [[W * 0.08, H * 0.08], [W * 0.92, H * 0.08], [W * 0.92, H * 0.92], [W * 0.08, H * 0.92]];
    let fini = false;
    const m = modal({
      title: 'Ajuster le cadrage', wide: true,
      body: `<p class="muted small" style="margin-top:0">Faites glisser les 4 coins sur les angles de la pièce.</p>
        <div class="adj"><canvas></canvas><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><polygon points="" /></svg>
        ${[0, 1, 2, 3].map((i) => `<span class="adj-pt" data-i="${i}"></span>`).join('')}</div>`,
      foot: '<button class="btn" id="adj-entier">Garder la photo entière</button><button class="btn primary" id="adj-ok">Valider le cadrage</button>',
    });
    const zone = $('.adj', m.el), poly = $('polygon', m.el);
    const cv = $('.adj canvas', m.el), ke = Math.min(1, 1200 / Math.max(W, H));
    cv.width = Math.round(W * ke); cv.height = Math.round(H * ke); cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
    const dessiner = () => {
      poly.setAttribute('points', q.map((p) => p.join(',')).join(' '));
      $$('.adj-pt', m.el).forEach((s) => { const p = q[s.dataset.i]; s.style.left = (p[0] / W) * 100 + '%'; s.style.top = (p[1] / H) * 100 + '%'; });
    };
    dessiner();
    $$('.adj-pt', m.el).forEach((s) => {
      s.addEventListener('pointerdown', (e) => {
        e.preventDefault(); s.setPointerCapture(e.pointerId);
        const bouger = (ev) => {
          const r = zone.getBoundingClientRect();
          q[s.dataset.i] = [Math.max(0, Math.min(W, ((ev.clientX - r.left) / r.width) * W)), Math.max(0, Math.min(H, ((ev.clientY - r.top) / r.height) * H))];
          dessiner();
        };
        const fin = () => { s.removeEventListener('pointermove', bouger); s.removeEventListener('pointerup', fin); s.removeEventListener('pointercancel', fin); };
        s.addEventListener('pointermove', bouger); s.addEventListener('pointerup', fin); s.addEventListener('pointercancel', fin);
      });
    });
    const obs = new MutationObserver(() => { if (!m.el.isConnected) { obs.disconnect(); if (!fini) { fini = true; resolve(undefined); } } });
    obs.observe($('#modal-root'), { childList: true });
    $('#adj-entier', m.el).onclick = () => { fini = true; m.close(); resolve({ blob: null, quad: null }); };
    $('#adj-ok', m.el).onclick = async (e) => {
      await run(e.target, async () => {
        const blob = await Cadrage.versBlob(Cadrage.redresser(img, q, { paysage }));
        fini = true; m.close(); resolve({ blob, quad: q });
      });
    };
  });
}

/* ---------- Scanner une CNI (retrouver une carte par le NIN) ---------- */
/** Ouvre une fenêtre de prise de photo de la CNI ; résout avec { nin, nom, prenom, date_naissance } ou null. */
function scannerCni() {
  return new Promise((resolve) => {
    const fichiers = {};
    let fini = false;
    const m = modal({
      title: 'Scanner la CNI du bénéficiaire',
      body: `<p class="muted small" style="margin-top:0">Le <b>verso</b> suffit le plus souvent (zone codée et numéro). Carte à plat, bien cadrée, sans reflet.</p>
        <div class="ptiles">${photoInput('sc:verso', 'Verso de la CNI', false, 'doc')}${photoInput('sc:recto', 'Recto (facultatif)', false, 'doc')}</div>
        <div id="sc-etat"></div>`,
      foot: '<button class="btn" data-close>Annuler</button><button class="btn primary" id="sc-ok" disabled>Rechercher la carte</button>',
    });
    const terminer = (v) => { if (fini) return; fini = true; resolve(v); };
    const obs = new MutationObserver(() => { if (!m.el.isConnected) { obs.disconnect(); terminer(null); } });
    obs.observe($('#modal-root'), { childList: true });
    let resultat = null;
    const lire = async () => {
      const etat = $('#sc-etat', m.el);
      if (!window.OcrCni) { etat.innerHTML = '<div class="alert err">Lecture automatique indisponible.</div>'; return; }
      etat.innerHTML = '<div class="ocr-etat en-cours"><div class="ocr-ligne"><span id="sc-txt">Lecture de la carte…</span></div><div class="progress"><div id="sc-pg" style="width:0"></div></div></div>';
      $('#sc-ok', m.el).disabled = true;
      try {
        const r = await OcrCni.lire(fichiers.recto, fichiers.verso, ({ etape, pct }) => { const t = $('#sc-txt', m.el), p = $('#sc-pg', m.el); if (t) t.textContent = etape; if (p) p.style.width = pct + '%'; });
        resultat = r;
        const nom = [r.prenom, r.nom].filter(Boolean).join(' ');
        if (!r.nin && !nom) { etat.innerHTML = '<div class="alert warn">Rien n\'a pu être lu. Reprenez la photo (à plat, sans reflet) ou recherchez par nom.</div>'; return; }
        etat.innerHTML = `<div class="ocr-etat ok"><div class="ocr-ligne"><span><b>CNI lue</b> : ${esc(nom || '—')}${r.date_naissance ? ', né(e) le ' + esc(r.date_naissance.split('-').reverse().join('/')) : ''}<br>NIN : <b>${esc(r.nin || 'non lu')}</b></span></div></div>`;
        $('#sc-ok', m.el).disabled = false;
      } catch (e) { etat.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; }
    };
    m.el.addEventListener('change', async (e) => {
      const inp = e.target.closest('[data-photo]');
      if (!inp || !inp.files[0]) return;
      const cote = inp.dataset.photo.split(':')[1];
      let f0 = inp.files[0];
      if (estPdf(f0)) { $('#sc-etat', m.el).innerHTML = loading('Lecture du PDF…'); f0 = (await pdfEnImages(f0, 1))[0]; }
      const c = await cadrerPiece(f0, true);
      fichiers[cote] = c.blob;
      const p = await compresserImage(c.blob, 600, 0.7);
      const img = $(`[data-preview="sc:${cote}"]`, m.el); img.src = p.preview; img.style.display = ''; img.closest('.ptile').classList.add('rempli');
      lire();
    });
    $('#sc-ok', m.el).onclick = () => { m.close(); terminer(resultat); };
  });
}
const btnScanner = (id) => `<button type="button" class="btn" id="${id}">${ic('scan', 18)}<span>Scanner une CNI</span></button>`;

/* ---------- Recherche d'un bénéficiaire (cartes actives + archivées) ---------- */
VIEWS.recherche = async (el, param) => {
  const porteur = ['AGENT', 'TSI'].includes(S.user.role);
  el.innerHTML = `<div class="page-head"><div><h1>Rechercher un bénéficiaire</h1>
    <div class="muted">Recherche dans toutes les cartes, <b>y compris les cartes archivées</b> : utile quand un bénéficiaire revient réclamer une carte qu'il a déjà reçue.${porteur ? ' Par nom, vous ne voyez que vos cartes ; avec le code d\'immatriculation ou le n° de carte exact, toutes les cartes.' : ''}</div></div></div>
    <form class="card recherche-box" id="rf"><div class="recherche-champ">${ic('search', 20)}<input type="search" id="rq" placeholder="Nom, code d'immatriculation, n° CNI, n° de carte, n° d'adhésion ou téléphone" autocomplete="off" value="${esc(decodeURIComponent(param || ''))}"></div>
      <button class="btn primary" type="submit">Rechercher</button>${btnScanner('rscan')}</form><div id="rr"></div>`;
  $('#rscan').onclick = async () => {
    const r = await scannerCni();
    if (!r) return;
    const nom = [r.prenom, r.nom].filter(Boolean).join(' ');
    $('#rq').value = r.nin || nom;
    await chercher();
    // rien par le NIN : on essaie par le nom lu sur la carte
    if (r.nin && nom && !$('#rr .ci')) { $('#rq').value = nom; await chercher(); }
  };
  const chercher = async () => {
    const q = $('#rq').value.trim();
    if (q.length < 3) { $('#rr').innerHTML = '<div class="muted" style="padding:8px 2px">Saisissez au moins 3 caractères.</div>'; return; }
    history.replaceState(null, '', '#/recherche/' + encodeURIComponent(q));
    $('#rr').innerHTML = loading('Recherche dans les cartes et les archives…');
    try {
      const r = await api('cartes.rechercher', { q });
      if (!r.cartes.length) { $('#rr').innerHTML = `<div class="card muted" style="text-align:center">Aucune carte trouvée pour « ${esc(q)} », ni dans la base active ni dans les archives.</div>`; return; }
      const deja = r.cartes.filter((c) => c.statut === 'REMISE_BENEFICIAIRE');
      $('#rr').innerHTML = `${deja.length ? `<div class="alert warn small"><b>${nf(deja.length)}</b> carte(s) déjà remise(s) au bénéficiaire. Vérifiez la date et la personne qui l'a remise avant toute nouvelle remise ou réclamation.</div>` : ''}
        <div class="muted small" style="margin:6px 2px">${nf(r.cartes.length)} résultat(s)${r.tronque ? ' – affinez la recherche pour voir les autres' : ''}</div>
        <div class="ci-liste recherche-res">${r.cartes.map((c) => `<button type="button" class="ci-btn" data-id="${esc(c.id)}">${carteItem(c, sousRecherche(c))}</button>`).join('')}</div>`;
      observerPhotos($('#rr'));
      $$('#rr [data-id]').forEach((b) => { b.onclick = () => detailCarte(b.dataset.id); });
    } catch (e) { $('#rr').innerHTML = `<div class="alert err">${esc(e.message)}</div>`; }
  };
  $('#rf').onsubmit = (e) => { e.preventDefault(); chercher(); };
  if ($('#rq').value) chercher(); else $('#rq').focus();
};
function sousRecherche(c) {
  if (c.statut === 'REMISE_BENEFICIAIRE') {
    return `<b>Remise au bénéficiaire le ${fmtDate(c.date_remise_benef)}</b>${c.remis_benef_par ? ' par ' + esc(c.remis_benef_par) : ''}${c.remise_directe === 'OUI' ? ' (Service Régional)' : ''}`;
  }
  if (c.statut === 'REMISE_AGENT') return `Chez l'agent <b>${esc(c.agent_nom || '—')}</b> depuis le ${fmtDate(c.date_remise_agent)}`;
  return c.agent_nom ? `Produite – à remettre à <b>${esc(c.agent_nom)}</b>` : (c.inconnu === 'OUI' ? 'Produite – carte « Inconnu »' : `Produite – feuille ${esc(c.agent_feuille || '')}`);
}

/* ---------- Agent : cartes Inconnu ---------- */
VIEWS.inconnues = async (el) => {
  el.innerHTML = `<div class="page-head"><div><h1>Cartes « Inconnu »</h1>
    <div class="muted">Bénéficiaires dont l'agent n'est pas connu. Agents et TSI : si vous les reconnaissez, attribuez-les-vous. L'agent de distribution saura qu'il doit vous les remettre.</div></div></div><div id="tbl"></div>`;
  const rows = await api('cartes.inconnues');
  if (!el.isConnected) return; // page quittée pendant le chargement
  const t = dataTable($('#tbl'), {
    rows, selectable: true, placeholder: 'Rechercher un nom, un code d\'immatriculation, un n° de carte…',
    searchKeys: ['numero_carte', 'code_immatriculation', 'code_famille', 'nom_complet', 'commune', 'telephone', 'date_naissance', 'adresse', 'saisi_par'],
    item: (r) => carteItem(r, [r.sexe, r.date_naissance ? 'né(e) le ' + naissanceAff(r.date_naissance) : ''].filter(Boolean).join(' · ')),
    columns: [{ label: '', render: (r) => vignette(r, 'sm') }, { key: 'numero_carte', label: 'N° carte', optionnel: true }, { key: 'code_immatriculation', label: 'Code immat.' }, { key: 'nom_complet', label: 'Bénéficiaire' }, { key: 'sexe', label: 'Sexe' },
      { key: 'date_naissance', label: 'Naissance' }, { key: 'qualite', label: 'Qualité' }, { key: 'commune', label: 'Commune' }, { label: 'Produite le', render: (r) => fmtDate(r.date_production) }],
    onRowClick: (r) => detailCarte(r.id), emptyText: 'Aucune carte « Inconnu » en attente d\'identification.',
    actions: [{ label: 'Je les reconnais – me les attribuer', cls: 'primary', onClick: async (sel, btn) => {
      if (!(await confirmer(`Confirmez-vous reconnaître ces <b>${sel.length}</b> bénéficiaire(s) ? Ils seront ajoutés à vos cartes.`, 'M\'attribuer'))) return;
      run(btn, async () => {
        const r = await api('cartes.sAttribuer', { ids: sel.map((x) => x.id) });
        toast(`${r.attribuees} carte(s) attribuée(s).` + (r.deja_prises ? ` ${r.deja_prises} déjà prise(s) par un autre agent.` : ''), 'ok');
        t.setRows(await api('cartes.inconnues')); t.clear();
      });
    } }],
  });
};

/* ---------- Distribution ---------- */
VIEWS.distribution = async (el, param) => {
  const f = await api('cartes.filtres');
  if (!el.isConnected) return; // page quittée pendant le chargement
  let source = param || (f.agents[0] ? 'agent:' + f.agents[0].id : 'tout');
  let statut = 'PRODUITE';
  let lignes = [];
  const fdDist = filtreDates('fd-dist', () => { if ($('#tbl')) { table.setRows(lignes.filter(fdDist.test)); table.clear(); } }, 'date_enregistrement');
  const opt = (v, l) => `<option value="${esc(v)}" ${v === source ? 'selected' : ''}>${esc(l)}</option>`;
  el.innerHTML = `<div class="page-head"><div><h1>Distribution des cartes</h1>${lectureSeule() ? '<div class="muted">Consultation des cartes en <b>lecture seule</b> : filtrez par agent, statut, date ou groupe d\'enrôlement, ouvrez une fiche ou exportez la liste.</div>' : `<div class="muted">Choisissez un agent, cochez tout ou une partie des cartes puis remettez-les. Un bénéficiaire se présente au Service Régional ? Choisissez « Toutes les cartes », recherchez-le puis faites une <b>remise directe</b>.</div>`}</div>
    <button class="btn" id="exp">Exporter la liste</button></div>
    <div class="card"><div class="toolbar">
      <div class="field" style="align-self:flex-end"><div class="btn-row">${btnScanner('dscan')}<button type="button" class="btn" id="dgrp">${ic('users', 18)}<span>Groupes d'enrôlement</span></button></div></div>
      <div class="field grow"><label>Agent / feuille</label><select id="src">
        ${opt('tout', '🔎 Toutes les cartes (rechercher un bénéficiaire)')}
        <optgroup label="Agents">${f.agents.map((a) => opt('agent:' + a.id, `${a.nom}${a.role === 'TSI' ? ' (TSI)' : ''} — ${a.PRODUITE || 0} à remettre${a.actif !== 'OUI' ? ' (inactif)' : ''}`)).join('')}</optgroup>
        ${(f.groupes || []).length ? `<optgroup label="Enrôlements de groupe importés">${f.groupes.map((g) => opt('groupe:' + g.nom, `${g.nom} — ${g.PRODUITE || 0} à remettre / ${g.total}`)).join('')}</optgroup>` : ''}
        ${f.feuilles_non_rattachees.length ? `<optgroup label="Feuilles sans agent correspondant">${f.feuilles_non_rattachees.map((x) => opt('feuille:' + x.nom, `${x.nom} (${x.total})`)).join('')}</optgroup>` : ''}
        <optgroup label="Inconnu">${opt('inconnues', `Inconnu – non identifiées (${f.inconnues_libres})`)}</optgroup></select></div>
      <div class="field"><label>Statut</label><select id="st">
        <option value="PRODUITE">À remettre à l'agent</option><option value="REMISE_AGENT">Remises à l'agent</option>
        <option value="REMISE_BENEFICIAIRE">Remises aux bénéficiaires</option><option value="">Tous</option></select></div></div>
      ${fdDist.html}
      <div id="info"></div><div id="tbl"></div></div>`;
  fdDist.brancher();
  const cols = [
    { label: '', render: (r) => vignette(r, 'sm') },
    { key: 'numero_carte', label: 'N° carte', optionnel: true }, { key: 'code_immatriculation', label: 'Code immat.' }, { key: 'nom_complet', label: 'Bénéficiaire' }, { key: 'qualite', label: 'Qualité' }, { key: 'commune', label: 'Commune' },
    { label: 'Origine', render: (r) => (r.groupe_enrolement ? `<span class="badge bleu">Groupe</span> ${esc(r.groupe_enrolement)}<div class="small muted">${r.enrole_par_id ? 'enrôlé par ' + esc(r.enrole_par_nom) : r.saisie_regionale === 'OUI' ? 'Service Régional' : 'saisie non reconnue : ' + esc(r.enrole_par_nom || '—')}</div>` : r.inconnu === 'OUI' ? `<span class="badge jaune">Inconnu</span>${r.attribue_par ? ` <span class="small muted">${r.attribue_par.startsWith('Réclamation') ? esc(r.attribue_par) : 'identifiée par ' + esc(r.attribue_par)}</span>` : ''}` : esc(r.agent_feuille)) },
    { label: 'Agent', render: (r) => esc(r.agent_nom || '—') },
    { label: 'Statut', render: (r) => badge(LIB.carte, r.statut) + (r.remise_directe === 'OUI' ? ' <span class="badge vert">Remise directe</span>' : '') },
    { label: 'Remise agent', render: (r) => (r.remise_directe === 'OUI' ? '' : fmtDate(r.date_remise_agent)) },
    { label: 'Remise bénéf.', optionnel: true, render: (r) => fmtDate(r.date_remise_benef) },
    { label: 'Enregistré le', render: (r) => fmtDate(r.date_enregistrement) },
    { key: 'adresse', label: 'Adresse', optionnel: true },
  ];
  const table = dataTable($('#tbl'), {
    item: (r) => carteItem(r, r.agent_nom ? `Agent : ${esc(r.agent_nom)}` : (r.inconnu === 'OUI' ? '' : `Feuille : ${esc(r.agent_feuille)}`)),
    rows: [], columns: cols, selectable: !lectureSeule(), onRowClick: (r) => detailCarte(r.id),
    placeholder: 'Rechercher n° carte, code d\'immatriculation, nom…', searchKeys: ['numero_carte', 'code_immatriculation', 'code_famille', 'nom_complet', 'commune', 'qualite', 'attribue_par', 'agent_nom', 'telephone', 'date_naissance', 'cni', 'adresse', 'saisi_par'],
    actions: lectureSeule() ? [] : [
      { label: 'Remettre à l\'agent', cls: 'primary', visible: (rows) => rows.some((r) => r.statut === 'PRODUITE' && (r.agent_id || source.startsWith('feuille:'))), onClick: (rows, b) => remettre(rows, b) },
      { label: 'Remise directe au bénéficiaire', cls: 'primary', visible: (rows) => rows.some((r) => r.statut === 'PRODUITE'), onClick: (rows, b) => remiseDirecte(rows, b) },
      { label: 'Annuler la remise', visible: (rows) => rows.some((r) => r.statut === 'REMISE_AGENT' || r.remise_directe === 'OUI'), onClick: (rows, b) => annuler(rows, b) },
      { label: 'Retirer l\'identification « Inconnu »', cls: 'danger', visible: (rows) => rows.some((r) => r.inconnu === 'OUI' && r.agent_id && r.statut === 'PRODUITE'), onClick: (rows, b) => desattribuer(rows, b) },
    ],
  });
  async function charger() {
    const p = { statut };
    if (source.startsWith('agent:')) p.agent_id = source.slice(6);
    else if (source.startsWith('feuille:')) p.feuille = source.slice(8);
    else if (source.startsWith('groupe:')) p.groupe = source.slice(7);
    else if (source === 'tout') p.tout = true;
    else p.inconnues_libres = true;
    if (!$('#info')) return; // l'utilisateur a quitté la page
    const gi = source.startsWith('groupe:') ? (f.groupes || []).find((g) => g.nom === source.slice(7)) : null;
    $('#info').innerHTML = gi ? `<div class="alert info">Enrôlement de groupe « <b>${esc(gi.nom)}</b> » : ${Object.keys(gi.agents).length ? `enrôlé par ${Object.entries(gi.agents).map(([k, v]) => `${esc(k)} (${v})`).join(', ')}` : 'aucun agent'}${gi.regionales ? `, ${gi.regionales} saisie(s) du Service Régional` : ''}${gi.non_reconnues ? `, ${gi.non_reconnues} saisie(s) non reconnue(s)` : ''}. Cochez les cartes et faites une <b>remise directe</b> au responsable du groupe : les agents seront prévenus.</div>`
      : source.startsWith('feuille:') ? '<div class="alert warn">Aucun agent ne correspond à cette feuille. Indiquez ce nom dans le champ « Nom de la feuille Excel » de l\'agent (menu Utilisateurs), ou choisissez l\'agent au moment de la remise.</div>'
      : source === 'inconnues' ? '<div class="alert info">Ces cartes attendent qu\'un agent les identifie depuis son espace « Cartes Inconnu ». Si le bénéficiaire se présente lui-même au Service Régional, faites une remise directe.</div>'
      : source === 'tout' ? '<div class="alert info">Tapez le nom, le n° de carte, le code d\'immatriculation ou le téléphone du bénéficiaire dans la recherche, cochez sa carte puis « Remise directe au bénéficiaire ».</div>' : '';
    const rows = await api('cartes.liste', p);
    lignes = rows;
    if ($('#tbl')) { table.setRows(rows.filter(fdDist.test)); table.clear(); }
  }
  $('#src').onchange = (e) => { source = e.target.value; table.setQuery(''); charger(); };
  // responsable d'un enrôlement de groupe : on retrouve toutes les cartes du groupe en une fois
  $('#dgrp').onclick = async () => {
    if (source !== 'tout') { source = 'tout'; $('#src').value = 'tout'; await charger(); }
    const declares = await api('enrolements.groupes', {}).catch(() => []);
    const g = await choisirGroupe(lignes, 'Choisissez le groupe : ses cartes sont affichées et cochées, puis faites une remise directe en indiquant le responsable.', declares);
    if (!g) return;
    table.setQuery(''); fdDist.appliquer(g); table.selectAll();
    toast(`${table.filtered().length} carte(s) du groupe affichée(s) et cochée(s).`, 'ok');
  };
  // bénéficiaire au Service Régional : on scanne sa CNI pour retrouver sa carte parmi toutes les cartes
  $('#dscan').onclick = async () => {
    const r = await scannerCni();
    if (!r) return;
    source = 'tout'; statut = ''; $('#src').value = 'tout'; $('#st').value = '';
    await charger();
    const nom = [r.prenom, r.nom].filter(Boolean).join(' ');
    table.setQuery(r.nin || nom);
    if (r.nin && nom && !table.filtered().length) table.setQuery(nom);
    toast(table.filtered().length ? `${table.filtered().length} carte(s) trouvée(s) pour ${nom || r.nin}.` : 'Aucune carte trouvée pour cette CNI. Essayez « Rechercher un bénéficiaire » (archives incluses).', table.filtered().length ? 'ok' : 'err');
  };
  $('#st').onchange = (e) => { statut = e.target.value; charger(); };
  $('#exp').onclick = () => exporterXlsx('distribution.xlsx', table.filtered().map(carteExportRow), 'Distribution');

  async function remettre(rows, btn) {
    const ok = rows.filter((r) => r.statut === 'PRODUITE');
    if (!ok.length) return toast('Aucune carte « produite » dans la sélection.', 'err');
    let agentId = '';
    if (ok.some((r) => !r.agent_id)) {
      if (source === 'inconnues') return toast('Ces cartes doivent d\'abord être identifiées par un agent.', 'err');
      const m = modal({ title: 'Choisir l\'agent destinataire', body: `<div class="field"><label>Agent</label><select id="ag">${f.agents.filter((a) => a.actif === 'OUI').map((a) => `<option value="${esc(a.id)}">${esc(a.nom)}${a.role === 'TSI' ? ' (TSI)' : ''}</option>`).join('')}</select></div>`,
        foot: '<button class="btn" data-close>Annuler</button><button class="btn primary" id="ok">Remettre</button>' });
      agentId = await new Promise((res) => { $('#ok', m.el).onclick = () => { const v = $('#ag', m.el).value; m.close(); res(v); }; });
      if (!agentId) return;
    } else {
      const nom = ok[0].agent_nom;
      const plusieurs = new Set(ok.map((r) => r.agent_id)).size > 1;
      if (!(await confirmer(`Remettre <b>${ok.length}</b> carte(s) à <b>${esc(plusieurs ? 'leurs agents respectifs' : nom)}</b> ?`, 'Remettre'))) return;
    }
    run(btn, async () => {
      const r = await api('cartes.remettreAgent', { ids: ok.map((x) => x.id), agent_id: agentId });
      toast(`${r.remises} carte(s) remise(s) à l'agent.` + (r.refus.length ? ` ${r.refus.length} refusée(s).` : ''), r.refus.length ? '' : 'ok');
      charger();
    });
  }
  function remiseDirecte(rows, btn) {
    const ok = rows.filter((r) => r.statut === 'PRODUITE');
    if (!ok.length) return toast('Seules les cartes « produites » (pas encore remises) peuvent être remises directement.', 'err');
    const autres = rows.length - ok.length;
    const m = modal({
      title: ok.length === 1 ? 'Remise directe au bénéficiaire' : `Remise directe de ${ok.length} cartes`,
      body: `<div class="alert info small">La carte est remise au bénéficiaire au Service Régional : la remise à l'agent et la remise au bénéficiaire sont enregistrées en une fois à votre nom${ok.some((r) => r.agent_id) ? ', et l\'agent qui a enrôlé le bénéficiaire est prévenu' : ''}.</div>
        ${autres ? `<div class="alert warn small">${autres} carte(s) ignorée(s) : déjà chez l'agent ou déjà remise(s).</div>` : ''}
        <p class="muted small">Vérifiez l'identité du bénéficiaire (photo, nom, code) avant de confirmer.</p>
        ${listeCartes(ok)}<div style="height:12px"></div>
        ${blocResponsable(!!(fdDist.groupe && ok.length > 1))}
        <div class="grid g2"><div class="field"><label>Date de remise</label><input type="date" id="rd-date" value="${today()}" max="${today()}"></div>
        <div class="field"><label>Observation (facultatif)</label><input type="text" id="rd-obs" placeholder="ex. CNI n° …, retrait par un parent…"></div></div>`,
      foot: '<button class="btn" data-close>Annuler</button><button class="btn primary" id="rd-ok">Confirmer la remise</button>',
    });
    observerPhotos(m.el); brancherResponsable(m.el);
    $('#rd-ok', m.el).onclick = (e) => run(e.target, async () => {
      const r = await api('cartes.remiseDirecte', { ids: ok.map((x) => x.id), date: $('#rd-date', m.el).value, observation: $('#rd-obs', m.el).value, retire_par: lireResponsable(m.el) });
      m.close();
      toast(`${r.remises} carte(s) remise(s) directement au bénéficiaire.` + (r.refus.length ? ` ${r.refus.length} refusée(s).` : ''), r.refus.length ? '' : 'ok');
      charger();
    });
  }
  async function annuler(rows, btn) {
    const ok = rows.filter((r) => r.statut === 'REMISE_AGENT' || r.remise_directe === 'OUI');
    if (!ok.length) return toast('Seules les cartes « remises à l\'agent » ou remises directement peuvent être annulées.', 'err');
    if (!(await confirmer(`Annuler la remise de <b>${ok.length}</b> carte(s) ? Elles redeviennent « produites ».`))) return;
    run(btn, async () => { const r = await api('cartes.annulerRemiseAgent', { ids: ok.map((x) => x.id) }); toast(`${r.annulees} remise(s) annulée(s).`, 'ok'); charger(); });
  }
  async function desattribuer(rows, btn) {
    const ok = rows.filter((r) => r.inconnu === 'OUI' && r.agent_id && r.statut === 'PRODUITE');
    if (!ok.length) return toast('Sélectionnez des cartes « Inconnu » identifiées et pas encore remises.', 'err');
    if (!(await confirmer(`Retirer l'identification de <b>${ok.length}</b> carte(s) ? Elles redeviennent visibles par tous les agents.`))) return;
    run(btn, async () => { const r = await api('cartes.desattribuer', { ids: ok.map((x) => x.id) }); toast(`${r.retirees} carte(s) remise(s) en « Inconnu ».`, 'ok'); charger(); });
  }
  charger();
};

/* ---------- Import de la production ---------- */
VIEWS.import = async (el) => {
  const [users, param] = await Promise.all([api('utilisateurs.liste'), api('import.parametres').catch(() => ({ feuilles_inconnu: [] }))]);
  if (!el.isConnected) return; // page quittée pendant le chargement
  const agents = users.filter((u) => u.role === 'AGENT');
  const idx = {}, parTel = {};
  const tel9 = (t) => { const d = String(t || '').replace(/\D/g, ''); return d.length >= 9 ? d.slice(-9) : ''; };
  agents.forEach((a) => { if (a.nom_feuille) idx[norm(a.nom_feuille)] = a; });
  agents.forEach((a) => { if (!idx[norm(a.nom_complet)]) idx[norm(a.nom_complet)] = a; if (tel9(a.telephone)) parTel[tel9(a.telephone)] = a; });
  const listeInconnu = (param.feuilles_inconnu || []).map(norm);
  // enrôlements de groupe : agent retrouvé par « Saisie par Prénom / Nom » (mots dans n'importe quel ordre) ou par le téléphone
  const cleNom = (s) => norm(s).split(' ').filter(Boolean).sort().join(' ');
  const regionales = new Set((param.saisies_regionales || []).map(cleNom));
  const parNomSaisie = {};
  users.filter((u) => u.role === 'AGENT' || u.role === 'TSI').forEach((u) => { [u.nom_complet, u.nom_feuille].forEach((n) => { const k = cleNom(n); if (k && !parNomSaisie[k]) parNomSaisie[k] = u; }); });
  const colSaisie = (cols, cle) => cols.find((c) => norm(c) === cle);
  let mode = 'AGENT';
  const estInconnu = (nom) => norm(nom).startsWith('inconnu') || listeInconnu.includes(norm(nom));
  // colonnes utiles reconnues (même logique que le serveur)
  const CLES = { 'Code immatriculation': ['code immatriculation', 'codeimmatriculation', 'code d immatriculation', 'immatriculation', 'matricule'],
    'N° carte': ['numero carte', 'n carte', 'numero de carte', 'carte'], 'Famille (N° adhésion)': ['n adhesion', 'numero adhesion', 'code famille', 'codefamille'],
    'Nom': ['nom'], 'Prénom': ['prenom', 'prenoms'], 'Date de naissance': ['date naissance', 'date de naissance', 'datenaissance'], 'Sexe': ['sexe'],
    'Téléphone': ['telephone', 'tel'], 'Commune': ['commune'], 'Qualité': ['qualite', 'lienavecadherent', 'lien avec adherent'], 'Statut': ['statut carte'] };
  const colTel = (cols) => cols.find((c) => ['saisie par tel', 'saisie par telephone'].includes(norm(c)));
  const colStatut = (cols) => cols.find((c) => ['statut carte', 'statut de la carte'].includes(norm(c)));
  let fichier = null; let feuilles = [];
  el.innerHTML = `<div class="page-head"><div><h1>Importer une production</h1>
    <div class="muted" id="imp-aide"></div></div></div>
    <div class="card"><div class="seg" id="imp-mode" style="margin-bottom:12px"><button type="button" data-m="AGENT" class="on">Production par agent</button><button type="button" data-m="GROUPE">Enrôlements de groupe</button></div>
      <div class="toolbar">
      <div class="field grow"><label>Fichier Excel (.xlsx, .xls)</label><input type="file" id="file" accept=".xlsx,.xls,.csv"></div>
      <div class="field" style="min-width:140px"><label>Ligne des en-têtes</label><input type="text" id="hdr" value="1" inputmode="numeric"></div></div>
      ${param.feuilles_inconnu && param.feuilles_inconnu.length ? `<div class="muted small" id="imp-inc" style="margin-bottom:8px">Rattachées à « Inconnu » par défaut : ${param.feuilles_inconnu.map((f) => '<b>' + esc(f) + '</b>').join(', ')} et toute feuille dont le nom commence par « Inconnu ».</div>` : ''}
      <div id="preview"></div></div><div id="result"></div><div id="photos"></div>`;
  sectionPhotos($('#photos'));
  const aideMode = () => {
    if ($('#imp-inc')) $('#imp-inc').hidden = mode === 'GROUPE';
    $('#imp-aide').innerHTML = mode === 'GROUPE'
      ? `Fichier Excel avec <b>une feuille par enrôlement de groupe</b> (le nom de la feuille = nom du groupe). Chaque bénéficiaire est rattaché à l'agent qui l'a enrôlé grâce aux colonnes <b>« Saisie par Prénom »</b> et <b>« Saisie par Nom »</b> (ou « Saisie par Tél »). Les saisies du Service Régional${(param.saisies_regionales || []).length ? ` (${param.saisies_regionales.map(esc).join(', ')})` : ''} ou vides sont des importations directes. Les cartes restent à la distribution et seront remises au responsable du groupe ; les agents sont prévenus quand leurs bénéficiaires les reçoivent.`
      : 'Fichier Excel avec <b>une feuille par agent</b> (le nom de la feuille = nom de l\'agent). Les feuilles cochées « Inconnu » sont visibles par tous les agents.';
  };
  aideMode();
  $$('#imp-mode button').forEach((b) => { b.onclick = () => { mode = b.dataset.m; $$('#imp-mode button').forEach((x) => x.classList.toggle('on', x === b)); aideMode(); if (feuilles.length) { feuilles.forEach(rattacher); afficher(); } }; });
  const analyserGroupe = (f) => {
    const cp = colSaisie(f.colonnes, 'saisie par prenom'), cn = colSaisie(f.colonnes, 'saisie par nom');
    const g = { agents: {}, regionales: 0, non_reconnus: {} };
    f.lignes.forEach((l) => {
      const texte = `${cp ? l[cp] : ''} ${cn ? l[cn] : ''}`.trim(); const k = cleNom(texte);
      const u = k && !regionales.has(k) ? (parNomSaisie[k] || (f.colTel && parTel[tel9(l[f.colTel])])) : null;
      if (!k || regionales.has(k)) g.regionales++;
      else if (u) g.agents[u.nom_complet] = (g.agents[u.nom_complet] || 0) + 1;
      else g.non_reconnus[texte] = (g.non_reconnus[texte] || 0) + 1;
    });
    g.sansColonnes = !cp && !cn;
    return g;
  };
  const rattacher = (f) => {
    if (mode === 'GROUPE') { f.agent = null; f.parTel = false; f.inconnu = false; f.grp = analyserGroupe(f); return; }
    f.inconnu = f.inconnuChoisi !== undefined ? f.inconnuChoisi : estInconnu(f.nom);
    if (f.inconnu) { f.agent = null; f.parTel = false; return; }
    f.agent = idx[norm(f.nom)] || null; f.parTel = false;
    if (!f.agent && f.colTel) {
      const cpt = {}; f.lignes.forEach((l) => { const t = tel9(l[f.colTel]); if (t) cpt[t] = (cpt[t] || 0) + 1; });
      const t = Object.keys(cpt).sort((x, y) => cpt[y] - cpt[x])[0];
      if (t && parTel[t]) { f.agent = parTel[t]; f.parTel = true; }
    }
  };
  const afficher = () => {
    const total = feuilles.reduce((s, f) => s + f.aImporter, 0);
    const sansAgent = mode === 'GROUPE' ? [] : feuilles.filter((f) => !f.inconnu && !f.agent);
    const listeN = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${esc(k)} (${nf(v)})`).join(', ');
    const nonReconnus = mode === 'GROUPE' ? feuilles.filter((f) => Object.keys(f.grp.non_reconnus).length) : [];
    const cols = feuilles[0] ? feuilles[0].colonnes : [];
    const reconnues = Object.entries(CLES).filter(([, syn]) => cols.some((c) => syn.includes(norm(c)))).map(([k]) => k);
    const horsStatut = feuilles.reduce((s, f) => s + (f.lignes.length - f.aImporter), 0);
    $('#preview').innerHTML = `<h3>Aperçu : ${feuilles.length} feuille(s), ${nf(total)} carte(s) à importer</h3>
      <div class="alert info small"><b>Colonnes utilisées :</b> ${reconnues.map(esc).join(', ') || 'aucune reconnue'}. Toutes les autres colonnes (CNI, adresse, région, photo…) sont conservées dans le détail de chaque carte.
        ${horsStatut ? `<br><b>${nf(horsStatut)}</b> ligne(s) ignorée(s) : STATUT_CARTE différent de « PRODUITE ».` : ''}</div>
      ${sansAgent.length ? `<div class="alert warn">${sansAgent.length} feuille(s) sans agent correspondant : ${sansAgent.map((f) => '<b>' + esc(f.nom) + '</b>').join(', ')}.
        Elles seront importées et rattachées automatiquement dès qu'un agent sera créé avec ce nom (ou ce « nom de feuille »), ou avec le téléphone de saisie du fichier. Vous pouvez aussi les cocher « Inconnu ».</div>` : ''}
      ${nonReconnus.length ? `<div class="alert warn">Saisies non reconnues : ${nonReconnus.map((f) => listeN(f.grp.non_reconnus)).join(', ')}. Les cartes seront importées dans le groupe et rattachées automatiquement dès qu'un agent sera créé avec ce nom (ou ce téléphone). S'il s'agit d'agents du Service Régional, ajoutez-les à la liste dans « Sauvegardes et relances ».</div>` : ''}
      ${mode === 'GROUPE' && feuilles.some((f) => f.grp.sansColonnes) ? '<div class="alert err">Colonnes « Saisie par Prénom » / « Saisie par Nom » absentes : toutes les cartes seront considérées comme des importations directes du Service Régional.</div>' : ''}
      ${mode === 'GROUPE' ? `<div class="table-wrap"><table><thead><tr><th>Groupe (feuille)</th><th>Cartes</th><th>Agents qui ont enrôlé</th><th>Service Régional</th><th>Non reconnues</th></tr></thead><tbody>
        ${feuilles.map((f) => `<tr><td data-label="Groupe"><b>${esc(f.nom)}</b></td><td data-label="Cartes">${nf(f.aImporter)}</td>
          <td data-label="Agents">${listeN(f.grp.agents) || '<span class="muted">—</span>'}</td><td data-label="Service Régional">${nf(f.grp.regionales)}</td>
          <td data-label="Non reconnues">${Object.keys(f.grp.non_reconnus).length ? `<span class="badge rouge">${listeN(f.grp.non_reconnus)}</span>` : '<span class="muted">0</span>'}</td></tr>`).join('')}</tbody></table></div>` : `
      <div class="table-wrap"><table><thead><tr><th>Feuille</th><th>Cartes</th><th>Inconnu</th><th>Rattachement</th></tr></thead><tbody>
      ${feuilles.map((f, i) => `<tr><td data-label="Feuille"><b>${esc(f.nom)}</b></td><td data-label="Cartes">${nf(f.aImporter)}</td>
        <td data-label="Inconnu"><label style="display:inline-flex;gap:6px;align-items:center"><input type="checkbox" data-inc="${i}" ${f.inconnu ? 'checked' : ''}> Inconnu</label></td>
        <td data-label="Rattachement">${f.inconnu ? '<span class="badge jaune">Inconnu – visible par tous</span>' : f.agent ? `<span class="badge vert">${esc(f.agent.nom_complet)}</span>${f.parTel ? ' <span class="small muted">(par le téléphone de saisie)</span>' : ''}` : '<span class="badge rouge">Aucun agent</span>'}</td></tr>`).join('')}</tbody></table></div>`}
      <div class="btn-row" style="margin-top:12px"><button class="btn primary" id="go" ${total ? '' : 'disabled'}>Importer ${nf(total)} carte(s) ${mode === 'GROUPE' ? `dans ${feuilles.length} enrôlement(s) de groupe` : 'avec le statut « Produite »'}</button></div>`;
    $$('[data-inc]').forEach((cb) => { cb.onchange = () => { const f = feuilles[+cb.dataset.inc]; f.inconnuChoisi = cb.checked; rattacher(f); afficher(); }; });
    $('#go').onclick = (e) => importer(e.target);
  };
  const lire = async () => {
    const file = $('#file').files[0];
    if (!file) return;
    const hdr = Math.max(1, parseInt($('#hdr').value, 10) || 1);
    $('#preview').innerHTML = loading('Lecture du fichier…');
    const wb = XLSX.read(await file.arrayBuffer(), { cellDates: false });
    fichier = file.name;
    // grands nombres (CNI, téléphone…) en format « Standard » : Excel les afficherait 1,5642E+12 → on garde tous les chiffres
    wb.SheetNames.forEach((n) => { const ws = wb.Sheets[n]; Object.keys(ws).forEach((k) => {
      const c = ws[k];
      if (k[0] !== '!' && c && c.t === 'n' && Number.isInteger(c.v) && Math.abs(c.v) >= 1e7) c.w = String(c.v);
      // vraies dates Excel (ex. « Date Enregistrement ») : au format AAAA-MM-JJ, sans ambiguïté jour/mois
      else if (k[0] !== '!' && c && c.t === 'n' && c.z && XLSX.SSF.is_date(c.z)) { const d = XLSX.SSF.parse_date_code(c.v); if (d) c.w = `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`; }
    }); });
    feuilles = wb.SheetNames.map((nom) => {
      const lignes = XLSX.utils.sheet_to_json(wb.Sheets[nom], { defval: '', raw: false, range: hdr - 1, dateNF: 'dd/mm/yyyy' })
        .filter((l) => Object.values(l).some((v) => String(v).trim() !== ''));
      const colonnes = lignes[0] ? Object.keys(lignes[0]) : [];
      const cs = colStatut(colonnes);
      const f = { nom: nom.trim(), lignes, colonnes, inconnu: estInconnu(nom), colTel: colTel(colonnes),
        aImporter: cs ? lignes.filter((l) => !String(l[cs]).trim() || norm(l[cs]) === 'produite').length : lignes.length };
      rattacher(f);
      return f;
    }).filter((f) => f.lignes.length);
    afficher();
  };
  $('#file').onchange = () => lire().catch((e) => { $('#preview').innerHTML = `<div class="alert err">Lecture impossible : ${esc(e.message)}</div>`; });
  $('#hdr').onchange = () => lire().catch(() => {});

  async function importer(btn) {
    const taille = CFG.TAILLE_LOT_IMPORT || 1500;
    // découpe en morceaux de « taille » lignes, en respectant les feuilles
    const morceaux = []; let cur = []; let n = 0;
    feuilles.forEach((f) => {
      for (let i = 0; i < f.lignes.length; i += taille) {
        const part = f.lignes.slice(i, i + taille);
        if (n + part.length > taille && cur.length) { morceaux.push(cur); cur = []; n = 0; }
        cur.push(mode === 'GROUPE' ? { nom: f.nom, groupe: true, lignes: part } : { nom: f.nom, inconnu: f.inconnu, lignes: part }); n += part.length;
      }
    });
    if (cur.length) morceaux.push(cur);
    btn.disabled = true; $('#file').disabled = true;
    $('#result').innerHTML = `<div class="card"><h3>Import en cours…</h3><div class="progress"><div id="bar" style="width:0"></div></div><div class="muted small" id="pg"></div></div>`;
    let lotId = ''; let importees = 0; let doublons = 0; let rapprochees = 0; let enrProduits = 0; let grpDeja = 0; const rapport = {};
    try {
      for (let i = 0; i < morceaux.length; i++) {
        $('#pg').textContent = `Envoi ${i + 1} / ${morceaux.length}…`;
        const r = await api('cartes.importer', { lot_id: lotId, nom_fichier: fichier, feuilles: morceaux[i] });
        lotId = r.lot_id; importees += r.importees; doublons += r.doublons;
        r.rapport.forEach((x) => {
          const o = rapport[x.feuille] || (rapport[x.feuille] = { ...x, importees: 0, doublons: 0, hors_statut: 0, agents: {}, regionales: 0, non_reconnus: {}, deja_rattachees: 0 });
          o.importees += x.importees; o.doublons += x.doublons; o.hors_statut += x.hors_statut || 0;
          if (x.groupe) {
            ['agents', 'non_reconnus'].forEach((k) => Object.entries(x[k] || {}).forEach(([nm, v]) => { o[k][nm] = (o[k][nm] || 0) + v; }));
            o.regionales += x.regionales || 0; o.deja_rattachees += x.deja_rattachees || 0;
            const l = (ob) => Object.entries(ob).map(([k, v]) => `${k} (${v})`).join(', ');
            o.rattachement = `Enrôlement de groupe${Object.keys(o.agents).length ? ' – agents : ' + l(o.agents) : ''}${o.regionales ? ' – Service Régional : ' + o.regionales : ''}${Object.keys(o.non_reconnus).length ? ' – non reconnues : ' + l(o.non_reconnus) : ''}${o.deja_rattachees ? ` – ${o.deja_rattachees} carte(s) déjà importée(s) ajoutée(s) au groupe` : ''}`;
          }
        });
        enrProduits += r.enrolements_produits || 0; grpDeja += r.groupes_rattachees || 0;
        rapprochees += r.rapprochees || 0;
        $('#bar').style.width = Math.round(((i + 1) / morceaux.length) * 100) + '%';
      }
      const champs = { numero_carte: 'N° carte', code_immatriculation: 'Code immatriculation', code_famille: 'Famille (N° adhésion)', statut_source: 'Statut', saisie_tel: 'Agent (tél. de saisie)', saisie_nom: 'Agent (nom de saisie)', saisie_prenom: 'Agent (prénom de saisie)', nom_complet: 'Nom complet', prenom: 'Prénom', nom: 'Nom', sexe: 'Sexe', date_naissance: 'Naissance', telephone: 'Téléphone', commune: 'Commune', qualite: 'Qualité', matricule_adherent: 'Matricule adhérent' };
      $('#result').innerHTML = `<div class="card"><div class="alert ok"><b>${nf(importees)}</b> carte(s) importée(s) avec le statut « Produite ». ${doublons ? `<b>${nf(doublons)}</b> doublon(s) ignoré(s) (n° de carte ou code d'immatriculation déjà présent).` : ''}</div>
        ${grpDeja ? `<div class="alert info"><b>${nf(grpDeja)}</b> carte(s) déjà importée(s) (production par agent) ont été ajoutée(s) à leur enrôlement de groupe.</div>` : ''}
        ${enrProduits ? `<div class="alert info"><b>${nf(enrProduits)}</b> personne(s) enrôlée(s) par les agents ont maintenant leur carte (suivi des enrôlements mis à jour).</div>` : ''}
        ${rapprochees ? `<div class="alert info"><b>${nf(rapprochees)}</b> carte(s) correspondent à des réclamations traitées (même code d'immatriculation ou n° de carte) : elles ont été liées et les agents concernés notifiés.</div>` : ''}
        <div class="table-wrap"><table><thead><tr><th>Feuille</th><th>Rattachement</th><th>Importées</th><th>Doublons</th><th>Colonnes reconnues</th></tr></thead><tbody>
        ${Object.values(rapport).map((x) => `<tr><td data-label="Feuille">${esc(x.feuille)}</td><td data-label="Rattachement">${esc(x.rattachement)}</td><td data-label="Importées">${nf(x.importees)}${x.hors_statut ? ` <span class="small muted">(${nf(x.hors_statut)} non « PRODUITE »)</span>` : ''}</td><td data-label="Doublons">${nf(x.doublons)}</td>
          <td data-label="Colonnes" class="small">${Object.entries(x.colonnes).map(([k, v]) => `${esc(champs[k] || k)} ← « ${esc(v)} »`).join('<br>') || '<span class="badge rouge">aucune</span>'}</td></tr>`).join('')}
        </tbody></table></div><p class="muted small">Toutes les colonnes du fichier sont conservées et visibles dans le détail de chaque carte.</p>
        <div class="btn-row"><button class="btn primary" id="vers-photos">${ic('upload', 18)}<span>Ajouter maintenant les photos</span></button><a class="btn" href="#/distribution">Aller à la distribution</a></div></div>`;
      $('#vers-photos').onclick = () => $('#photos-card').scrollIntoView({ behavior: 'smooth' });
    } catch (e) {
      $('#result').innerHTML = `<div class="alert err">Import interrompu : ${esc(e.message)}<br>${nf(importees)} carte(s) déjà importée(s). Relancez l'import : les doublons seront ignorés.</div>`;
    } finally { btn.disabled = false; $('#file').disabled = false; }
  }
};

VIEWS.lots = async (el) => {
  const lots = await api('lots.liste');
  if (!el.isConnected) return; // page quittée pendant le chargement
  el.innerHTML = '<div class="page-head"><h1>Historique des imports</h1></div><div class="card" id="tbl"></div>';
  dataTable($('#tbl'), {
    rows: lots, columns: [{ label: 'Date', render: (r) => fmtDate(r.date_import, 1) }, { key: 'nom_fichier', label: 'Fichier' }, { key: 'importe_par', label: 'Importé par' },
      { label: 'Cartes', render: (r) => nf(r.nb_cartes) }, { label: 'Doublons ignorés', render: (r) => nf(r.nb_doublons) }, { key: 'feuilles', label: 'Feuilles' }],
    emptyText: 'Aucun import pour le moment.',
  });
};

/* ---------- Réclamations : formulaires agent (repris des formulaires Kobo) ---------- */
const REF = window.CMU_REF || { departements_par_region: {}, communes_par_departement: {}, liens: [], sexes: ['MASCULIN', 'FEMININ'], types_piece: [], types_beneficiaire: [], types_piece_paiement: [] };
const DOCS_PIECE = { CNI: [['cni_recto', 'Photo du recto de la CNI'], ['cni_verso', 'Photo du verso de la CNI']], PASSEPORT: [['passeport', 'Photo de la première page du passeport']], EXTRAIT_DE_NAISSANCE: [['extrait_naissance', 'Photo de l\'extrait de naissance']] };
const RE_TEL = /^7[05678][0-9]{7}$/;
const opts = (list, sel = '', vide = '—') => `${vide !== null ? `<option value="">${vide}</option>` : ''}${list.map((v) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(v)}</option>`).join('')}`;

async function compresserImage(file, max = 900, q = 0.72) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Image illisible')); i.src = url; });
    const r = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = Math.round(img.width * r); c.height = Math.round(img.height * r);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const data = c.toDataURL('image/jpeg', q);
    return { base64: data.split(',')[1], mime: 'image/jpeg', preview: data, taille: Math.round((data.length * 3) / 4 / 1024) };
  } finally { URL.revokeObjectURL(url); }
}

/** Tuile photo (aperçu intégré). Les attributs data-photo / data-preview / data-photo-info sont lus par le formulaire. */
/* Pas d'attribut « capture » : le téléphone propose de prendre une photo OU de choisir une image / un PDF déjà enregistré. */
const photoInput = (key, label, requis, cls = '') => `<label class="ptile ${cls}"><input type="file" accept="${cls === 'portrait' ? 'image/*' : 'image/*,application/pdf,.pdf'}" data-photo="${key}" hidden>
  <img alt="" data-preview="${key}" style="display:none"><span class="ptile-vide">${ic('camera', 26)}<span>${esc(label)}${requis ? ' <span class="req">*</span>' : ''}</span><small>${cls === 'portrait' ? 'Photo ou galerie' : 'Photo, galerie ou PDF'}</small></span>
  <span class="ptile-info" data-photo-info="${key}"></span></label>`;

/** Bloc d'un bénéficiaire, dans l'ordre de saisie : pièce d'identité (lue par OCR si CNI) → identité → contact → photo. */
function blocBeneficiaire(id, { estAdh, parrainage, type }) {
  const existant = type === 'RETROUVE';
  const liens = estAdh ? ['Lui même'] : REF.liens.filter((l) => l !== 'Lui même');
  const pieces = REF.types_piece.filter((t) => t !== 'AUCUNE_PIÈCE' || !estAdh || parrainage);
  return `<section class="sous-bloc"><h4>${ic('card', 16)} Pièce d'identité</h4><div class="grid g3">
      <div class="field"><label>Type de pièce <span class="req">*</span></label><select name="type_piece">${opts(pieces, estAdh ? 'CNI' : '')}</select></div>
      <div class="field" data-num-piece><label>Numéro de la pièce <span class="req">*</span></label><input type="text" name="numero_piece" maxlength="20" autocomplete="off"></div></div>
      <div data-doublon></div><div data-docs></div></section>
    <section class="sous-bloc"><h4>${ic('users', 16)} Identité</h4><div class="grid g3">
      <div class="field"><label>Lien avec l'adhérent <span class="req">*</span></label><select name="lien">${opts(liens, estAdh ? 'Lui même' : '', estAdh ? null : '—')}</select></div>
      <div class="field"><label>Prénom(s) <span class="req">*</span></label><input type="text" name="prenom" maxlength="250" data-maj autocomplete="off"></div>
      <div class="field"><label>Nom <span class="req">*</span></label><input type="text" name="nom" maxlength="250" data-maj autocomplete="off"></div>
      <div class="field"><label>Sexe <span class="req">*</span></label><select name="sexe">${opts(REF.sexes)}</select></div>
      <div class="field"><label>Date de naissance <span class="req">*</span></label><input type="date" name="date_naissance" max="${today()}"></div>
      <div class="field"><label>Lieu de naissance <span class="req">*</span></label><input type="text" name="lieu_naissance" maxlength="250" data-maj autocomplete="off"></div></div></section>
    <section class="sous-bloc"><h4>${ic('bell', 16)} Contact</h4><div class="grid g3">
      <div class="field"><label>Téléphone ${existant ? '<span class="req">*</span>' : ''}</label><input type="tel" name="telephone" inputmode="numeric" maxlength="9" placeholder="771234567"></div>
      <div class="field" data-wa style="display:none"><label>Ce numéro est-il sur WhatsApp ?</label><select name="whatsapp"><option value="">—</option><option>Oui</option></select></div>
      ${existant && estAdh ? `<div class="field"><label>Code d'immatriculation</label><input type="text" name="code_immatriculation" maxlength="250" readonly></div>
        <input type="hidden" name="code_famille">` : ''}</div></section>
    ${existant && estAdh ? '' : `<section class="sous-bloc"><h4>${ic('camera', 16)} Photo du bénéficiaire${!existant ? ' <span class="req">*</span>' : ''}</h4>
      <div class="ptiles">${photoInput(id + ':photo', 'Photo du visage', !existant, 'portrait')}</div></section>`}`;
}

VIEWS['nouvelle-reclamation'] = async (el) => {
  let type = '';
  const photos = {};
  const cniFichiers = {}; // id de personne -> { recto, verso } (photos cadrées, pour l'OCR)
  const originaux = {}; // clé photo -> { fichier, img, quad } (pour réajuster le cadrage)
  let n = 0;
  const regions = (CFG.REGIONS_ACTIVES && CFG.REGIONS_ACTIVES.length) ? CFG.REGIONS_ACTIVES : Object.keys(REF.departements_par_region).sort();
  el.innerHTML = `<div class="page-head"><div><h1>Nouvelle réclamation</h1><div class="muted">Mêmes champs et mêmes règles que les formulaires Kobo. Avec une CNI, photographiez le recto et le verso : les informations sont lues automatiquement.</div></div></div>
    <div class="choice-grid" style="margin-bottom:16px">
      <button class="choice" data-type="NON_RETROUVE"><h3>Formulaire 1 – Adhérent non retrouvé</h3><div class="muted">« Importation bénéficiaires SEN-CSU » : l'adhérent et/ou ses personnes à charge ne figurent pas dans les cartes produites. Photo obligatoire pour chaque bénéficiaire.</div></button>
      <button class="choice" data-type="RETROUVE"><h3>Formulaire 2 – Adhérent existant</h3><div class="muted">« Réclamation (adhérent existant) » : l'adhérent a reçu sa carte, mais des personnes à charge n'ont pas été retrouvées. Téléphone obligatoire.</div></button>
    </div><div id="form"></div>`;
  $$('.choice', el).forEach((b) => { b.onclick = () => { type = b.dataset.type; $$('.choice', el).forEach((x) => x.classList.toggle('active', x === b)); renderForm(); }; });

  const parrainage = () => /^Parrainage_/.test(($('#rf [name=type_beneficiaire]') || {}).value || '');

  function renderForm() {
    n = 0; Object.keys(photos).forEach((k) => delete photos[k]);
    const typesBenef = REF.types_beneficiaire.filter((t) => type === 'NON_RETROUVE' || !/^Parrainage_/.test(t));
    $('#form').innerHTML = `<form id="rf" class="form-etapes" novalidate>
      ${type === 'RETROUVE' ? `<div class="card" id="recherche"><h2>Retrouver l'adhérent</h2>
        <p class="muted small" style="margin-top:0">Recherchez sa carte par code d'immatriculation : ses informations seront reportées dans le formulaire.</p>
        <div class="toolbar"><div class="field grow"><label>Code d'immatriculation de l'adhérent</label><input type="text" id="code-rech" placeholder="Code figurant sur sa carte" autocapitalize="characters" style="text-transform:uppercase"></div>
        <button type="button" class="btn" id="btn-rech">${ic('search', 18)}<span>Rechercher</span></button></div><div id="rech-res"></div></div>` : ''}
      <div class="card"><h2>Adhésion et localisation</h2><div class="grid g3">
        <div class="field"><label>Date d'adhésion</label><input type="date" value="${today()}" disabled></div>
        <div class="field"><label>Type de bénéficiaires <span class="req">*</span></label><select name="type_beneficiaire">${opts(typesBenef, 'Adhesion Familiale', null)}</select></div>
        <div class="field" id="denom" style="display:none"><label id="denom-l">Dénomination <span class="req">*</span></label><input type="text" name="denomination" maxlength="250"></div>
        <div class="field"><label>Région de résidence <span class="req">*</span></label><select name="region">${opts(regions, regions.length === 1 ? regions[0] : '')}</select></div>
        <div class="field"><label>Département <span class="req">*</span></label><select name="departement"></select></div>
        <div class="field"><label>Commune <span class="req">*</span></label><select name="commune"></select></div></div></div>
      <div class="card"><h2 id="titre-benef"></h2><div id="benefs"></div>
        <button type="button" class="btn add-b" id="add-b"></button></div>
      <div class="card"><h2>Paiement</h2>
        <div class="alert info small" id="nb-benef"></div><div class="grid g4">
        <div class="field"><label>Droit d'adhésion payé ? <span class="req">*</span></label><select name="paiement_adhesion">${opts(['Oui'], 'Oui')}</select></div>
        <div class="field"><label>Date de paiement de l'adhésion <span class="req">*</span></label><input type="date" name="date_paiement_adhesion" value="${today()}" max="${today()}"></div>
        <div class="field"><label>Type de pièce (paiement adhésion) <span class="req">*</span></label><select name="type_piece_paiement_adhesion">${opts(REF.types_piece_paiement, 'REÇU')}</select></div>
        <div class="field"><label>Cotisation payée ? <span class="req">*</span></label><select name="cotisation">${opts(['Oui'], 'Oui')}</select></div>
        <div class="field"><label>Date d'opération de la cotisation <span class="req">*</span></label><input type="date" name="date_operation_cotisation" value="${today()}"></div>
        <div class="field"><label>Date de cotisation <span class="req">*</span></label><input type="date" name="date_cotisation" value="${today()}"></div>
        <div class="field"><label>Durée de la cotisation</label><input type="text" value="Annuelle" disabled></div>
        <div class="field"><label>Type de pièce (cotisation) <span class="req">*</span></label><select name="type_piece_cotisation">${opts(REF.types_piece_paiement, 'REÇU')}</select></div></div>
        <div class="ptiles" style="margin-top:8px">${photoInput('recu', 'Photo du reçu de paiement', false, 'doc')}</div></div>
      <div class="card"><h2>Envoi</h2><div class="field"><label>Observation (facultatif)</label><textarea name="observation"></textarea></div>
        <div id="ferr"></div><div id="fpg"></div><button type="submit" class="btn primary">Envoyer la réclamation</button></div></form>`;
    const f = $('#rf');
    const majDeps = () => {
      const deps = REF.departements_par_region[f.elements.region.value] || [];
      f.elements.departement.innerHTML = opts(deps, deps.length === 1 ? deps[0] : ''); majCommunes();
    };
    const majCommunes = () => { f.elements.commune.innerHTML = opts(REF.communes_par_departement[f.elements.departement.value] || []); };
    f.elements.region.onchange = majDeps; f.elements.departement.onchange = majCommunes; majDeps();
    let etatP = parrainage();
    f.elements.type_beneficiaire.onchange = () => { majParrainage(); if (parrainage() !== etatP) { etatP = parrainage(); reconstruire(); } };
    majParrainage(); reconstruire();
    $('#add-b').onclick = () => ajouter(false);
    if ($('#btn-rech')) $('#btn-rech').onclick = (e) => rechercher(e.target);

    f.addEventListener('input', (e) => {
      if (e.target.matches('[data-maj]')) { const p = e.target.selectionStart; e.target.value = e.target.value.toUpperCase(); e.target.setSelectionRange(p, p); }
      if (e.target.classList.contains('ocr')) e.target.classList.remove('ocr');
      if (e.target.name === 'numero_piece') { const bl = e.target.closest('[data-person]'); clearTimeout(bl._verif); bl._verif = setTimeout(() => verifierPiece(bl), 700); }
      if (e.target.name === 'telephone') { e.target.value = e.target.value.replace(/\D/g, ''); const wa = $('[data-wa]', e.target.closest('[data-person]')); wa.style.display = e.target.value ? '' : 'none'; }
    });
    f.addEventListener('change', async (e) => {
      if (e.target.name === 'type_piece') majDocs(e.target.closest('[data-person]'));
      if (e.target.matches('select.ocr')) e.target.classList.remove('ocr');
      const inp = e.target.closest('[data-photo]');
      if (!inp || !inp.files[0]) return;
      const key = inp.dataset.photo;
      await enregistrerPhoto(key, inp.files[0], inp);
    });
    /** Photo choisie : les pièces (CNI, passeport, extrait) sont cadrées automatiquement, puis compressées ; la CNI est lue. */
    async function enregistrerPhoto(key, fichier, inp, cadrage) {
      const piece = /:(cni_recto|cni_verso|passeport|extrait_naissance)$/.test(key);
      const tuile = inp.closest('.ptile');
      const info = $(`[data-photo-info="${CSS.escape(key)}"]`);
      let blob = fichier, c = null, pagesSuivantes = [];
      try {
        if (estPdf(fichier)) {
          info.textContent = 'Lecture du PDF…';
          const pages = await pdfEnImages(fichier, /cni_recto$/.test(key) ? 2 : 1);
          fichier = blob = pages[0]; pagesSuivantes = pages.slice(1);
        }
        if (piece) {
          info.textContent = 'Cadrage…';
          c = cadrage || await cadrerPiece(fichier, /cni/.test(key));
          blob = c.blob || fichier;
          originaux[key] = { fichier, img: c.img, quad: c.quad };
        }
        const p = await compresserImage(blob, key.endsWith(':photo') ? 900 : 1400, key.endsWith(':photo') ? 0.72 : 0.75);
        photos[key] = p;
        const img = $(`[data-preview="${CSS.escape(key)}"]`); img.src = p.preview; img.style.display = '';
        tuile.classList.add('rempli');
        tuile.classList.toggle('a-cadrer', piece && !c.quad && !(cadrage && cadrage.blob === null));
        info.textContent = piece ? `${c.quad ? 'Cadrée' : 'Non cadrée'} · ${p.taille} Ko` : `${p.taille} Ko · changer`;
        $('.ptile-adj', tuile)?.remove();
        if (piece && c.img) tuile.insertAdjacentHTML('beforeend', `<button type="button" class="ptile-adj" data-ajuster="${esc(key)}">${ic('scan', 14)}<span>Ajuster</span></button>`);
      } catch (err) { toast(err.message, 'err'); return; }
      const m = key.match(/^(b\d+):cni_(recto|verso)$/);
      // PDF de 2 pages choisi pour le recto : la 2e page devient le verso (s'il est vide)
      if (m && m[2] === 'recto' && pagesSuivantes.length && !photos[`${m[1]}:cni_verso`]) {
        const iv = $(`[data-photo="${CSS.escape(m[1] + ':cni_verso')}"]`);
        if (iv) { await enregistrerPhoto(`${m[1]}:cni_verso`, pagesSuivantes[0], iv); return; }
      }
      if (m) { (cniFichiers[m[1]] = cniFichiers[m[1]] || {})[m[2]] = blob; lireCni(inp.closest('[data-person]')); }
    }
    f.addEventListener('click', async (e) => {
      const adj = e.target.closest('[data-ajuster]');
      if (adj) {
        e.preventDefault(); e.stopPropagation(); // ne pas rouvrir l'appareil photo
        const key = adj.dataset.ajuster, o = originaux[key];
        if (!o || !o.img) return;
        const r = await ajusterCadrage(o.img, o.quad, /cni/.test(key));
        if (r === undefined) return;
        const inp = $(`[data-photo="${CSS.escape(key)}"]`);
        await enregistrerPhoto(key, o.fichier, inp, { blob: r.blob, quad: r.quad, img: o.img });
        return;
      }
      const relire = e.target.closest('[data-relire]');
      if (relire) { lireCni(relire.closest('[data-person]')); return; }
      const del = e.target.closest('[data-del]');
      if (del) { const id = del.dataset.del; Object.keys(photos).forEach((k) => { if (k.startsWith(id + ':')) delete photos[k]; }); $(`[data-person="${id}"]`).remove(); renumeroter(); }
    });
    f.onsubmit = (e) => { e.preventDefault(); envoyer($('button[type=submit]', f)); };
  }
  function majParrainage() {
    const tb = $('#rf [name=type_beneficiaire]').value;
    const p = /^Parrainage_/.test(tb);
    $('#denom').style.display = p ? '' : 'none';
    $('#denom-l').innerHTML = (/Daara/.test(tb) ? 'Dénomination du Daara' : 'Dénomination de l\'école') + ' <span class="req">*</span>';
    $('#titre-benef').innerHTML = p ? 'Bénéficiaires parrainés <span class="muted small">(chacun enregistré comme adhérent « Lui même »)</span>' : type === 'RETROUVE' ? 'Bénéficiaires <span class="muted small">– l\'adhérent (carte reçue) puis ses personnes à charge non retrouvées</span>' : 'Bénéficiaires <span class="muted small">– l\'adhérent puis ses personnes à charge</span>';
    $('#add-b').textContent = p ? '+ Ajouter un bénéficiaire' : '+ Ajouter une personne à charge';
  }
  function reconstruire() {
    // conserve les valeurs saisies quand on change le type de bénéficiaires
    const anciens = $$('#benefs [data-person]').map(lirePersonne);
    $('#benefs').innerHTML = ''; Object.keys(photos).forEach((k) => { if (k !== 'recu') delete photos[k]; }); n = 0;
    ajouter(true);
    if (type === 'RETROUVE' && !parrainage()) ajouter(false);
    for (let i = $$('#benefs [data-person]').length; i < anciens.length; i++) ajouter(false);
    $$('#benefs [data-person]').forEach((b, i) => { if (anciens[i]) remplir(b, anciens[i], true); });
  }
  function ajouter(premier) {
    const id = 'b' + (++n);
    const estAdh = premier || parrainage();
    $('#benefs').insertAdjacentHTML('beforeend', `<div class="person ${estAdh ? 'adh' : 'pac'}" data-person="${id}" data-adh="${estAdh ? 1 : 0}">
      <div class="person-head"><b data-num></b>${premier ? '' : `<button type="button" class="btn sm danger" data-del="${id}">Retirer</button>`}</div>
      ${blocBeneficiaire(id, { estAdh, parrainage: parrainage(), type })}</div>`);
    majDocs($(`[data-person="${id}"]`));
    if (type === 'RETROUVE' && estAdh) {
      const bl = $(`[data-person="${id}"]`);
      bl.classList.add('attente-recherche');
      bl.insertAdjacentHTML('beforeend', `<div class="attente-msg">${ic('search', 20)}<span>Recherchez d'abord l'adhérent par son <b>code d'immatriculation</b> (étape 1) : ses informations seront reprises automatiquement de la base SEN-CSU.</span></div>`);
    }
    renumeroter();
  }
  function renumeroter() {
    let pac = 0;
    $$('#benefs [data-person]').forEach((b, i) => {
      $('[data-num]', b).textContent = parrainage() ? `Bénéficiaire ${i + 1}` : i === 0 ? (type === 'RETROUVE' ? 'Adhérent (a reçu sa carte)' : 'Adhérent') : `Personne à charge ${++pac}`;
    });
    $('#nb-benef').innerHTML = `👥 Nombre de bénéficiaires du ménage : <b>${$$('#benefs [data-person]').length}</b>`;
  }
  function majDocs(bloc) {
    const id = bloc.dataset.person;
    const tp = $('[name=type_piece]', bloc).value;
    $('[data-docs]', bloc).dataset.tp = tp;
    $('[data-num-piece]', bloc).style.display = tp === 'AUCUNE_PIÈCE' ? 'none' : '';
    Object.keys(photos).forEach((k) => { if (k.startsWith(id + ':') && !k.endsWith(':photo')) delete photos[k]; });
    delete cniFichiers[id];
    const tuiles = (DOCS_PIECE[tp] || []).map(([k, l]) => photoInput(`${id}:${k}`, l.replace(/^Photo (du |de la |de l')/, (m) => m.charAt(0).toUpperCase() + m.slice(1)), false, 'doc')).join('');
    $('[data-docs]', bloc).innerHTML = tuiles ? `<div class="ptiles">${tuiles}</div>${tp === 'CNI' ? `<div class="ocr-etat" data-ocr>${ic('scan', 18)}<span>Photographiez le <b>recto</b> et le <b>verso</b> (carte à plat, sans reflet) : nom, prénoms, sexe, date et lieu de naissance et numéro seront remplis automatiquement.</span></div>` : ''}` : '';
  }
  /* ----- Lecture automatique de la CNI ----- */
  async function lireCni(bloc) {
    const id = bloc.dataset.person, f = cniFichiers[id] || {};
    const zone = $('[data-ocr]', bloc);
    if (!zone || (!f.recto && !f.verso)) return;
    if (!window.OcrCni) { zone.innerHTML = `${ic('scan', 18)}<span>Lecture automatique indisponible : complétez les champs à la main.</span>`; return; }
    const jeton = (f.jeton = (f.jeton || 0) + 1);
    zone.className = 'ocr-etat en-cours';
    zone.innerHTML = `<div class="ocr-ligne">${ic('scan', 18)}<span data-ocr-txt>Lecture de la carte…</span></div><div class="progress"><div data-ocr-pg style="width:0"></div></div>`;
    try {
      const r = await OcrCni.lire(f.recto, f.verso, ({ etape, pct }) => {
        if (jeton !== f.jeton || !zone.isConnected) return;
        const t = $('[data-ocr-txt]', zone), p = $('[data-ocr-pg]', zone);
        if (t) t.textContent = etape; if (p) p.style.width = pct + '%';
      });
      if (jeton !== f.jeton || !zone.isConnected) return;
      const valeurs = { prenom: r.prenom, nom: r.nom, sexe: r.sexe, date_naissance: r.date_naissance && r.date_naissance <= today() ? r.date_naissance : '',
        lieu_naissance: r.lieu_naissance, numero_piece: (r.nin || '').slice(0, 20) }; // le NIN (verso), jamais le n° imprimé au recto
      const libs = { prenom: 'prénom(s)', nom: 'nom', sexe: 'sexe', date_naissance: 'date de naissance', lieu_naissance: 'lieu de naissance', numero_piece: 'NIN (n° de pièce)' };
      const remplis = [], ignores = [];
      Object.entries(valeurs).forEach(([k, v]) => {
        const i = $(`[name="${k}"]`, bloc);
        if (!v || !i) return;
        if (i.tagName === 'SELECT' && ![...i.options].some((o) => o.value === v)) return;
        // on ne remplace jamais une saisie de l'agent ; seulement un champ vide ou déjà rempli par la lecture
        if (i.value && !i.classList.contains('ocr')) { if (norm(i.value) !== norm(v)) ignores.push(libs[k]); return; }
        i.value = v; i.classList.add('ocr'); remplis.push(libs[k]);
      });
      let commune = '';
      if (r.adresse && bloc === $('#benefs [data-person]')) commune = communeDepuisAdresse(r.adresse);
      verifierPiece(bloc);
      const manquants = Object.keys(libs).filter((k) => { const i = $(`[name="${k}"]`, bloc); return i && !i.value; }).map((k) => libs[k]);
      zone.className = 'ocr-etat ' + (remplis.length ? 'ok' : 'warn');
      zone.innerHTML = remplis.length
        ? `<div class="ocr-ligne">${ic('scan', 18)}<span><b>Carte lue</b>${r.mrz_ok ? ' (zone codée vérifiée)' : ''} : ${remplis.join(', ')}${commune ? `, commune <b>${esc(commune)}</b>` : ''}. Vérifiez les champs surlignés.</span></div>
           ${manquants.length ? `<div class="small">À compléter : ${manquants.join(', ')}.${!r.nin && !f.verso ? ' Le <b>NIN</b> se trouve au <b>verso</b> : ajoutez la photo du verso pour le lire.' : ''}</div>` : ''}${ignores.length ? `<div class="small">Différent de votre saisie (conservée) : ${ignores.join(', ')}.</div>` : ''}
           <button type="button" class="btn sm" data-relire>Relire la carte</button>${diagOcr(r)}`
        : `<div class="ocr-ligne">${ic('scan', 18)}<span>Rien n'a pu être lu. Reprenez les photos bien à plat, cadrées sur la carte, sans reflet ni flou${!f.verso ? ' (le <b>verso</b> donne les meilleurs résultats)' : ''} – ou saisissez les informations.</span></div><button type="button" class="btn sm" data-relire>Relire la carte</button>`;
    } catch (e) {
      if (jeton !== f.jeton) return;
      zone.className = 'ocr-etat warn';
      zone.innerHTML = `<div class="ocr-ligne">${ic('scan', 18)}<span>Lecture impossible : ${esc(e.message)} Saisissez les informations à la main.</span></div><button type="button" class="btn sm" data-relire>Réessayer</button>`;
    }
  }
  /* ----- Doublons : ce n° de pièce a-t-il déjà une carte ou une réclamation ? ----- */
  async function verifierPiece(bloc) {
    const zone = $('[data-doublon]', bloc);
    const tp = $('[name=type_piece]', bloc).value, num = $('[name=numero_piece]', bloc).value.replace(/[^0-9A-Za-z]/g, '');
    if (!zone) return;
    if (tp === 'AUCUNE_PIÈCE' || num.length < 8 || bloc.dataset.verrou === '1') { zone.innerHTML = ''; bloc.dataset.doublon = ''; zone.dataset.num = ''; return; }
    if (zone.dataset.num === num) return;
    zone.dataset.num = num;
    try {
      const [r] = await api('reclamations.verifierPieces', { pieces: [num] });
      if (zone.dataset.num !== num) return;
      const lignes = [];
      r.cartes.forEach((c) => {
        lignes.push(`Carte <b>${esc(c.code_immatriculation || c.numero_carte)}</b> – ${esc(c.nom_complet)} : ${badge(LIB.carte, c.statut)}${c.archivee ? ' <span class="badge gris">Archivée</span>' : ''}
          ${c.statut === 'REMISE_BENEFICIAIRE' ? ` remise le ${fmtDate(c.date_remise_benef)}${c.remis_benef_par ? ' par ' + esc(c.remis_benef_par) : ''}` : c.agent_nom ? ` – agent ${esc(c.agent_nom)}` : ''}`);
      });
      r.reclamations.forEach((x) => {
        lignes.push(`Réclamation <b>${esc(x.numero || '')}</b> du ${fmtDate(x.date)} (${esc(x.agent_nom || '')}) : ${badge(LIB.rec, x.statut)}${x.statut_ligne ? ' ' + badge(LIB.ligne, x.statut_ligne) : ''}`);
      });
      bloc.dataset.doublon = lignes.length ? '1' : '';
      zone.innerHTML = lignes.length ? `<div class="alert warn small doublon"><b>Attention : ce n° de pièce est déjà connu.</b> Vérifiez avant d'envoyer une réclamation :<ul>${lignes.map((l) => `<li>${l}</li>`).join('')}</ul>
        ${r.cartes.some((c) => c.statut !== 'REMISE_BENEFICIAIRE') ? 'Si la carte existe déjà, inutile de réclamer : elle peut être remise au bénéficiaire.' : ''}</div>` : '';
    } catch (e) { zone.dataset.num = ''; }
  }

  /** Texte brut lu sur la carte (repliable) : à envoyer au service informatique si une valeur est fausse. */
  function diagOcr(r) {
    const t = r && r._textes;
    if (!t) return '';
    const bloc = (titre, x) => (x && x.trim() ? `<b>${titre}</b>\n${esc(x.split('\n').filter((l) => l.trim()).slice(0, 40).join('\n'))}\n` : '');
    return `<details class="small ocr-diag"><summary>Texte lu (diagnostic)</summary><pre>${bloc('Recto', t.recto)}${bloc('Verso', t.verso)}${bloc('Zone codée', t.mrz)}</pre></details>`;
  }
  function communeDepuisAdresse(adresse) {
    const f = $('#rf'), a = ' ' + norm(adresse).replace(/[^a-z ]/g, ' ') + ' ';
    if (f.elements.commune.value) return '';
    const deps = REF.departements_par_region[f.elements.region.value] || [];
    for (const d of deps) {
      for (const c of (REF.communes_par_departement[d] || [])) {
        const nc = norm(c).replace(/[^a-z ]/g, ' ').trim();
        if (nc.length >= 3 && (a.includes(' ' + nc + ' ') || a.replace(/ /g, '').includes(nc.replace(/ /g, '')))) {
          f.elements.departement.value = d; f.elements.departement.dispatchEvent(new Event('change'));
          f.elements.commune.value = c; f.elements.commune.classList.add('ocr');
          return c;
        }
      }
    }
    return '';
  }

  function remplir(bloc, v, garderLien) {
    Object.entries(v).forEach(([k, val]) => {
      const i = $(`[name="${k}"]`, bloc);
      if (!i || (k === 'lien' && !garderLien) || val === undefined) return;
      if (i.tagName === 'SELECT' && ![...i.options].some((o) => o.value === val)) return;
      i.value = val;
    });
    $('[data-wa]', bloc).style.display = $('[name=telephone]', bloc).value ? '' : 'none';
    // ne réinitialise les photos de pièce que si le type de pièce a changé
    if ($('[data-docs]', bloc).dataset.tp !== $('[name=type_piece]', bloc).value) majDocs(bloc);
  }
  function lirePersonne(bloc) {
    const o = {};
    $$('input[name], select[name]', bloc).forEach((i) => { o[i.name] = i.value.trim(); });
    if (o.code_famille === '') delete o.code_famille;
    return o;
  }
  const CHAMPS_VERROU = ['prenom', 'nom', 'sexe', 'date_naissance', 'lieu_naissance', 'type_piece', 'numero_piece', 'code_immatriculation'];
  function verrouiller(bloc, oui) {
    bloc.dataset.verrou = oui ? '1' : '';
    CHAMPS_VERROU.forEach((k) => {
      const i = $(`[name="${k}"]`, bloc);
      if (!i) return;
      const lock = oui && !!i.value;
      if (i.tagName === 'SELECT') i.disabled = lock; else i.readOnly = lock || k === 'code_immatriculation';
      i.classList.toggle('verrou', lock);
    });
    const docs = $('[data-docs]', bloc);
    if (docs) docs.hidden = !!oui; // informations reprises de la base : pas besoin de photographier la pièce
    if (oui) { Object.keys(photos).forEach((k) => { if (k.startsWith(bloc.dataset.person + ':cni')) delete photos[k]; }); $('[data-doublon]', bloc).innerHTML = ''; bloc.dataset.doublon = ''; }
  }
  function communeDepuisNom(nom) {
    const f = $('#rf'), n = norm(nom);
    if (!n) return '';
    for (const d of (REF.departements_par_region[f.elements.region.value] || [])) {
      const c = (REF.communes_par_departement[d] || []).find((x) => norm(x) === n || norm(x).replace(/ /g, '') === n.replace(/ /g, ''));
      if (c) { f.elements.departement.value = d; f.elements.departement.dispatchEvent(new Event('change')); f.elements.commune.value = c; return c; }
    }
    return '';
  }
  async function rechercher(btn) {
    const code = $('#code-rech').value.trim().toUpperCase();
    if (!code) return toast('Saisissez le code d\'immatriculation.', 'err');
    const adh = $('#benefs [data-person]');
    await run(btn, async () => {
      $('#rech-res').innerHTML = loading('Recherche dans les cartes, les archives puis la base SEN-CSU…');
      let r;
      try { r = await api('cartes.rechercheCode', { code }); }
      catch (e) { $('#rech-res').innerHTML = `<div class="alert err">${esc(e.message)}</div>`; return; }
      if (r.refus) { $('#rech-res').innerHTML = `<div class="alert err">${esc(r.refus)}</div>`; return; }
      const manuel = r.saisie_manuelle
        ? `<div class="alert info small">L'administrateur a autorisé temporairement la saisie manuelle. ${boutonManuel()}</div>`
        : '<p class="muted small">La saisie manuelle de l\'adhérent n\'est pas autorisée. En cas de panne prolongée de la base SEN-CSU, l\'administrateur peut l\'autoriser temporairement.</p>';
      if (r.indisponible) {
        $('#rech-res').innerHTML = `<div class="alert warn"><b>La base SEN-CSU ne répond pas pour le moment.</b> Réessayez dans quelques minutes : vos autres saisies sont conservées. L'administrateur a été prévenu.</div>${manuel}`;
        if (r.saisie_manuelle) brancherManuel(); return;
      }
      const c = r.cartes[0] || r.externe;
      if (!c) {
        $('#rech-res').innerHTML = `<div class="alert warn">Aucun adhérent trouvé avec le code <b>${esc(code)}</b>, ni dans les cartes produites ni dans la base SEN-CSU. Vérifiez le code.</div>${manuel}`;
        if (r.saisie_manuelle) brancherManuel(); return;
      }
      // on repart d'un bloc vierge, puis on reporte les informations
      verrouiller(adh, false);
      $$('input[name]:not([type=hidden]), select[name]', adh).forEach((i) => { if (i.name !== 'lien') i.value = i.tagName === 'SELECT' ? i.options[0].value : ''; });
      const sexe = /^f/i.test(c.sexe) ? 'FEMININ' : /^m/i.test(c.sexe) ? 'MASCULIN' : '';
      const nomComplet = String(c.nom_complet || '');
      remplir(adh, { prenom: String(c.prenom || nomComplet.split(' ').slice(0, -1).join(' ')).toUpperCase(), nom: String(c.nom || nomComplet.split(' ').slice(-1)[0] || '').toUpperCase(),
        sexe, date_naissance: /^\d{4}-\d{2}-\d{2}$/.test(c.date_naissance) ? c.date_naissance : '', lieu_naissance: c.lieu_naissance || '',
        telephone: (c.telephone || '').replace(/\D/g, '').slice(-9), whatsapp: c.whatsapp || '',
        type_piece: c.type_piece || (/^\d{13,14}$/.test(c.cni || '') ? 'CNI' : undefined), numero_piece: c.numero_piece || (/^\d{13,14}$/.test(c.cni || '') ? c.cni : ''),
        code_immatriculation: c.code_immatriculation || code, code_famille: c.code_famille || '' });
      adh.classList.remove('attente-recherche'); $('.attente-msg', adh)?.remove();
      verrouiller(adh, true);
      const f = $('#rf');
      if (r.externe && r.externe.type_beneficiaire && [...f.elements.type_beneficiaire.options].some((o) => o.value === r.externe.type_beneficiaire)) f.elements.type_beneficiaire.value = r.externe.type_beneficiaire;
      const commune = !f.elements.commune.value && c.commune ? communeDepuisNom(c.commune) : '';
      const manquants = ['prenom', 'nom', 'sexe', 'date_naissance', 'lieu_naissance', 'telephone', 'numero_piece'].filter((k) => !$(`[name="${k}"]`, adh).value)
        .map((k) => ({ prenom: 'prénom', nom: 'nom', sexe: 'sexe', date_naissance: 'date de naissance', lieu_naissance: 'lieu de naissance', telephone: 'téléphone', numero_piece: 'n° de pièce' }[k]));
      const origine = r.externe ? 'dans la <b>base SEN-CSU</b> (pas encore importé dans l\'outil)' : `dans les cartes produites (carte ${esc(c.numero_carte || c.code_immatriculation)} ${badge(LIB.carte, c.statut)}${c.archivee ? ' <span class="badge gris">Archivée</span>' : ''})`;
      $('#rech-res').innerHTML = `<div class="alert ok">Adhérent trouvé ${origine} : <b>${esc(c.nom_complet)}</b>.
          Ses informations ont été reprises et verrouillées${commune ? `, commune <b>${esc(commune)}</b>` : ''}.${manquants.length ? ` <br>À compléter : ${manquants.join(', ')}.` : ''}
          ${r.saisie_manuelle ? '<div style="margin-top:6px"><button type="button" class="btn sm" id="deverr">Corriger une information</button></div>' : ''}</div>
        ${r.famille.length ? `<h3>Membres de la famille déjà produits (${r.famille.length})</h3><div class="ci-liste">${r.famille.map((m) => carteItem(m, [m.qualite, m.date_naissance ? 'né(e) le ' + naissanceAff(m.date_naissance) : ''].filter(Boolean).join(' · '))).join('')}</div>
          <p class="muted small">Ne déclarez que les personnes à charge qui ne figurent pas dans cette liste.</p>` : '<p class="muted small">Aucun autre membre de la famille n\'a été trouvé dans les cartes produites.</p>'}`;
      if ($('#deverr')) $('#deverr').onclick = () => { verrouiller(adh, false); toast('Champs déverrouillés : corrigez puis vérifiez.', 'ok'); };
      observerPhotos($('#rech-res'));
    });
  }
  const boutonManuel = () => '<div style="margin-top:6px"><button type="button" class="btn sm" id="manuel">Saisir l\'adhérent manuellement</button></div>';
  function brancherManuel() {
    $('#manuel').onclick = () => {
      const adh = $('#benefs [data-person]');
      verrouiller(adh, false); adh.classList.remove('attente-recherche'); $('.attente-msg', adh)?.remove();
      const ci = $('[name=code_immatriculation]', adh); if (ci) { ci.readOnly = false; ci.value = $('#code-rech').value.trim().toUpperCase(); }
      $('#manuel').remove(); adh.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
  }
  function valider(payload) {
    const err = [];
    const p = payload.paiement;
    if (/^Parrainage_/.test(payload.type_beneficiaire) && !payload.denomination) err.push('Indiquez la dénomination du Daara / de l\'école.');
    if (!payload.region || !payload.departement || !payload.commune) err.push('Région, département et commune sont obligatoires.');
    if (type === 'RETROUVE' && $('#benefs [data-person].attente-recherche')) err.push('Recherchez d\'abord l\'adhérent par son code d\'immatriculation (étape 1).');
    if (type === 'RETROUVE' && payload.beneficiaires.length < 2) err.push('Ajoutez au moins une personne à charge non retrouvée.');
    payload.beneficiaires.forEach((b, i) => {
      const qui = $$('#benefs [data-num]')[i].textContent;
      const manque = [];
      if (!b.lien) manque.push('lien'); if (!b.prenom) manque.push('prénom'); if (!b.nom) manque.push('nom'); if (!b.sexe) manque.push('sexe');
      if (!b.date_naissance) manque.push('date de naissance'); if (!b.lieu_naissance) manque.push('lieu de naissance');
      if (type === 'RETROUVE' && !b.telephone) manque.push('téléphone');
      if (!b.type_piece) manque.push('type de pièce'); else if (b.type_piece !== 'AUCUNE_PIÈCE' && !b.numero_piece) manque.push('numéro de pièce');
      if (type === 'NON_RETROUVE' && !photos[b._id + ':photo']) manque.push('photo');
      if (manque.length) err.push(`${qui} : ${manque.join(', ')}.`);
      if (b.telephone && !RE_TEL.test(b.telephone)) err.push(`${qui} : le téléphone doit commencer par 70/75/76/77/78 suivi de 7 chiffres.`);
      if (b.date_naissance > today()) err.push(`${qui} : la date de naissance ne peut pas être dans le futur.`);
    });
    if (!p.date_paiement_adhesion || !p.date_operation_cotisation || !p.date_cotisation || !p.type_piece_paiement_adhesion || !p.type_piece_cotisation) err.push('Complétez la partie paiement.');
    if (p.date_paiement_adhesion > today()) err.push('La date de paiement de l\'adhésion ne peut pas être dans le futur.');
    return err;
  }
  async function envoyer(btn) {
    const f = $('#rf');
    const v = (k) => (f.elements[k] ? f.elements[k].value.trim() : '');
    const payload = { type, type_beneficiaire: v('type_beneficiaire'), denomination: v('denomination'), region: v('region'),
      departement: v('departement'), commune: v('commune'), observation: v('observation'),
      beneficiaires: $$('#benefs [data-person]').map((b) => Object.assign(lirePersonne(b), { _id: b.dataset.person })),
      paiement: { paiement_adhesion: v('paiement_adhesion'), date_paiement_adhesion: v('date_paiement_adhesion'), type_piece_paiement_adhesion: v('type_piece_paiement_adhesion'),
        cotisation: v('cotisation'), date_operation_cotisation: v('date_operation_cotisation'), date_cotisation: v('date_cotisation'), type_piece_cotisation: v('type_piece_cotisation') } };
    const err = valider(payload);
    if (err.length) { $('#ferr').innerHTML = `<div class="alert err">${err.map(esc).join('<br>')}</div>`; $('#ferr').scrollIntoView({ block: 'center' }); return; }
    $('#ferr').innerHTML = '';
    const doublons = $$('#benefs [data-person]').filter((b) => b.dataset.doublon === '1').map((b) => $('[data-num]', b).textContent);
    if (doublons.length && !(await confirmer(`<b>${doublons.join(', ')}</b> : le n° de pièce correspond déjà à une carte produite ou à une autre réclamation (voir les avertissements dans le formulaire).<br><br>Envoyer quand même la réclamation ?`, 'Envoyer quand même'))) return;
    await run(btn, async () => {
      // 1. téléversement des photos une par une (plus fiable sur réseau mobile)
      const cles = Object.keys(photos).filter((k) => k === 'recu' || payload.beneficiaires.some((b) => k.startsWith(b._id + ':')));
      const ids = {};
      for (let i = 0; i < cles.length; i++) {
        $('#fpg').innerHTML = `<div class="muted small">Envoi des photos ${i + 1} / ${cles.length}…</div><div class="progress"><div style="width:${Math.round((i / cles.length) * 100)}%"></div></div>`;
        const ph = photos[cles[i]];
        if (!ph.id) ph.id = (await api('photos.televerser', { base64: ph.base64, mime: ph.mime })).id;
        ids[cles[i]] = ph.id;
      }
      $('#fpg').innerHTML = '<div class="muted small">Enregistrement de la réclamation…</div>';
      payload.paiement.photo_recu_id = ids.recu || '';
      payload.beneficiaires.forEach((b) => {
        b.photo_id = ids[b._id + ':photo'] || '';
        b.docs = {};
        ['cni_recto', 'cni_verso', 'passeport', 'extrait_naissance'].forEach((k) => { if (ids[`${b._id}:${k}`]) b.docs[k] = ids[`${b._id}:${k}`]; });
        delete b._id;
      });
      try {
        const r = await api('reclamations.creer', payload);
        modal({ title: 'Réclamation envoyée', body: `<div class="alert ok">Votre réclamation <b>${esc(r.numero)}</b> a été enregistrée${r.tsi ? ` et affectée à <b>${esc(r.tsi)}</b>` : ''}.</div>
          <p>Vous serez notifié dès qu'elle sera traitée.</p>`, foot: '<a class="btn" href="#/nouvelle-reclamation" data-close>Nouvelle réclamation</a><a class="btn primary" href="#/mes-reclamations" data-close>Mes réclamations</a>' });
        type = ''; $$('.choice', el).forEach((x) => x.classList.remove('active')); $('#form').innerHTML = '';
        chargerNotifs();
      } finally { if ($('#fpg')) $('#fpg').innerHTML = ''; }
    });
  }
};

/* ---------- Réclamations : listes ---------- */
const colsRec = (avecAgent, avecTsi) => [
  { label: 'N°', render: (r) => `<b>${esc(r.numero)}</b>${S.user.role === 'AGENT' && r.vue_par_agent !== 'OUI' ? ' <span class="badge bleu">Nouveau</span>' : ''}` },
  { label: 'Type', render: (r) => esc(LIB.typeRec[r.type] || r.type) }, { label: 'Date', render: (r) => fmtDate(r.date_creation, 1) },
  ...(avecAgent ? [{ key: 'agent_nom', label: 'Agent' }] : []), { key: 'commune', label: 'Commune' },
  ...(avecTsi ? [{ label: 'TSI', render: (r) => esc(r.tsi_nom || '—') }] : []),
  { label: 'Statut', render: (r) => badge(LIB.rec, r.statut) },
  { label: 'Résultat', render: (r) => `<span class="badge vert">${nf(r.nb_retrouves)} retrouvé(s)</span> <span class="badge rouge">${nf(r.nb_non_retrouves)} non retr.</span>${Number(r.nb_a_traiter) ? ` <span class="badge orange">${nf(r.nb_a_traiter)} à traiter</span>` : ''}` },
];
const searchRec = ['numero', 'agent_nom', 'commune', 'tsi_nom', 'mutuelle', 'numero_carte_adherent'];

VIEWS['mes-reclamations'] = async (el) => {
  const rows = await api('reclamations.liste');
  if (!el.isConnected) return; // page quittée pendant le chargement
  el.innerHTML = `<div class="page-head"><div><h1>Mes réclamations</h1><div class="muted">Suivez le traitement de vos réclamations par les TSI.</div></div>
    <a class="btn primary" href="#/nouvelle-reclamation">+ Nouvelle réclamation</a></div><div class="card" id="tbl"></div>`;
  dataTable($('#tbl'), { rows, columns: colsRec(false, false), searchKeys: searchRec, onRowClick: (r) => { location.hash = '#/reclamation/' + r.id; }, emptyText: 'Aucune réclamation envoyée.' });
};

/** Fenêtre de transfert de réclamations vers un autre TSI. Renvoie true si un transfert a eu lieu. */
async function transfererReclamations(ids, titre) {
  const coll = await api('tsi.collegues');
  const dispo = coll.filter((c) => c.disponible);
  if (!dispo.length) { toast('Aucun autre TSI disponible pour le moment.', 'err'); return false; }
  return new Promise((resolve) => {
    let fait = false;
    const m = modal({
      title: titre || `Transférer ${ids.length} réclamation(s)`,
      body: `<div class="field"><label>Transférer à</label><select id="tr-dest">
          <option value="">Répartir équitablement entre les TSI disponibles</option>
          ${dispo.map((c) => `<option value="${esc(c.id)}">${esc(c.nom)} – ${c.ouvertes} en cours</option>`).join('')}</select></div>
        ${coll.length > dispo.length ? `<div class="muted small">Indisponible(s) : ${coll.filter((c) => !c.disponible).map((c) => esc(c.nom)).join(', ')}</div>` : ''}
        <div class="alert info small" style="margin-top:10px">Le ou les TSI destinataires sont notifiés. Les personnes déjà traitées dans ces réclamations restent enregistrées.</div>`,
      foot: '<button class="btn" data-close>Annuler</button><button class="btn primary" id="tr-ok">Transférer</button>',
    });
    $('#tr-ok', m.el).onclick = (e) => run(e.target, async () => {
      const r = await api('reclamations.transferer', { ids, tsi_id: $('#tr-dest', m.el).value });
      fait = r.transferees > 0;
      m.close();
      toast(`${r.transferees} réclamation(s) transférée(s)` + (r.destinataires.length ? ` à ${r.destinataires.map((d) => `${d.nom} (${d.nb})`).join(', ')}` : '') + (r.refus.length ? `. ${r.refus.length} non transférée(s).` : '.'), r.refus.length ? '' : 'ok');
      resolve(fait);
    });
    new MutationObserver((_, obs) => { if (!m.el.isConnected) { obs.disconnect(); resolve(fait); } }).observe($('#modal-root'), { childList: true });
  });
}

VIEWS['a-traiter'] = async (el) => {
  let rows = await api('reclamations.liste');
  if (!el.isConnected) return; // page quittée pendant le chargement
  const moi = await api('auth.moi');
  if (!el.isConnected) return; // page quittée pendant le chargement
  S.user = moi; localStorage.setItem('cmu_user', JSON.stringify(moi));
  let onglet = 'ouvertes';
  el.innerHTML = `<div class="page-head"><div><h1>Réclamations à traiter</h1><div class="muted">Les réclamations vous sont réparties automatiquement et équitablement.</div></div></div>
    <div id="dispo"></div><div class="tabs" id="tabs"></div><div class="card" id="tbl"></div>`;
  const ouvertes = () => rows.filter((r) => r.statut !== 'TRAITEE');
  const f = () => rows.filter((r) => (onglet === 'ouvertes' ? r.statut !== 'TRAITEE' : onglet === 'traitees' ? r.statut === 'TRAITEE' : true));
  const recharger = async () => { rows = await api('reclamations.liste'); tabs(); t.setRows(f()); t.clear(); dispo(); };
  const t = dataTable($('#tbl'), {
    rows: [], columns: colsRec(true, false), searchKeys: searchRec, selectable: true,
    onRowClick: (r) => { location.hash = '#/reclamation/' + r.id; }, emptyText: 'Rien à traiter pour le moment 👍',
    actions: [{ label: 'Transférer à un autre TSI', cls: 'primary', visible: (sel) => sel.some((r) => r.statut !== 'TRAITEE'),
      onClick: async (sel) => { if (await transfererReclamations(sel.filter((r) => r.statut !== 'TRAITEE').map((r) => r.id))) recharger(); } }],
  });
  function dispo() {
    const indispo = S.user.indisponible === 'OUI';
    $('#dispo').innerHTML = indispo
      ? `<div class="alert warn btn-row" style="justify-content:space-between"><span><b>Vous êtes indisponible</b> : vous ne recevez plus de nouvelles réclamations.</span>
          <button class="btn primary" id="dispo-btn">Je suis de nouveau disponible</button></div>`
      : `<div class="card btn-row" style="justify-content:space-between;padding:12px 16px"><span><span class="badge vert">Disponible</span> Vous recevez les nouvelles réclamations.</span>
          <button class="btn" id="dispo-btn">Je serai indisponible…</button></div>`;
    $('#dispo-btn').onclick = indispo ? redevenirDispo : seDeclarerIndispo;
  }
  async function redevenirDispo(e) {
    await run(e.target, async () => {
      const r = await api('tsi.disponibilite', { indisponible: false });
      S.user.indisponible = ''; localStorage.setItem('cmu_user', JSON.stringify(S.user));
      toast('Vous êtes de nouveau disponible.' + (r.reparties ? ` ${r.reparties} réclamation(s) en attente vous ont été attribuées.` : ''), 'ok');
      await recharger();
    });
  }
  async function seDeclarerIndispo() {
    const n = ouvertes().length;
    const coll = await api('tsi.collegues');
    const dispoColl = coll.filter((c) => c.disponible);
    const m = modal({
      title: 'Me déclarer indisponible',
      body: `<p>Vous ne recevrez plus de nouvelles réclamations jusqu'à ce que vous vous déclariez de nouveau disponible.</p>
        ${n ? `<label style="display:flex;gap:10px;align-items:center;margin-bottom:10px"><input type="checkbox" id="ind-tr" ${dispoColl.length ? 'checked' : 'disabled'}> Transférer mes <b>${n}</b> réclamation(s) en cours</label>
          <div class="field" id="ind-dest-f"><label>À qui ?</label><select id="ind-dest"><option value="">Répartir équitablement entre les TSI disponibles</option>
          ${dispoColl.map((c) => `<option value="${esc(c.id)}">${esc(c.nom)} – ${c.ouvertes} en cours</option>`).join('')}</select></div>
          ${dispoColl.length ? '' : '<div class="alert warn small">Aucun autre TSI n\'est disponible : vos réclamations resteront chez vous.</div>'}` : '<div class="muted">Vous n\'avez aucune réclamation en cours.</div>'}`,
      foot: '<button class="btn" data-close>Annuler</button><button class="btn primary" id="ind-ok">Confirmer</button>',
    });
    if ($('#ind-tr', m.el)) $('#ind-tr', m.el).onchange = (e) => { $('#ind-dest-f', m.el).style.display = e.target.checked ? '' : 'none'; };
    $('#ind-ok', m.el).onclick = (e) => run(e.target, async () => {
      const tr = $('#ind-tr', m.el) ? $('#ind-tr', m.el).checked : false;
      const r = await api('tsi.disponibilite', { indisponible: true, transferer: tr, tsi_id: tr ? $('#ind-dest', m.el).value : '' });
      S.user.indisponible = 'OUI'; localStorage.setItem('cmu_user', JSON.stringify(S.user));
      m.close();
      toast('Vous êtes indisponible.' + (r.transferees ? ` ${r.transferees} réclamation(s) transférée(s) à ${r.destinataires.map((d) => `${d.nom} (${d.nb})`).join(', ')}.` : ''), 'ok');
      await recharger();
    });
  }
  const tabs = () => {
    $('#tabs').innerHTML = [['ouvertes', `À traiter (${ouvertes().length})`], ['traitees', 'Traitées'], ['toutes', 'Toutes']].map(([k, l]) => `<button class="${k === onglet ? 'active' : ''}" data-k="${k}">${l}</button>`).join('');
    $$('#tabs button').forEach((b) => { b.onclick = () => { onglet = b.dataset.k; tabs(); t.setRows(f()); }; });
  };
  tabs(); t.setRows(f()); dispo();
};

VIEWS.reclamations = async (el) => {
  const [users] = await Promise.all([api('utilisateurs.liste')]);
  if (!el.isConnected) return; // page quittée pendant le chargement
  const tsis = users.filter((u) => u.role === 'TSI');
  el.innerHTML = `<div class="page-head"><div><h1>Réclamations</h1></div><div class="btn-row">
      ${lectureSeule() ? '' : '<button class="btn" id="redis">Répartir les non affectées</button>'}<a class="btn primary" href="#/export">Exporter avec photos</a></div></div>
    <div class="card"><div class="toolbar">
      <div class="field"><label>Statut</label><select id="f-st"><option value="">Tous</option>${Object.entries(LIB.rec).map(([k, v]) => `<option value="${k}">${v[0]}</option>`).join('')}</select></div>
      <div class="field"><label>Type</label><select id="f-ty"><option value="">Tous</option>${Object.entries(LIB.typeRec).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></div>
      <div class="field"><label>TSI</label><select id="f-tsi"><option value="">Tous</option>${tsis.map((u) => `<option value="${esc(u.id)}">${esc(u.nom_complet)}${u.indisponible === 'OUI' ? ' (indisponible)' : ''}</option>`).join('')}</select></div></div>
      <div id="tbl"></div></div>`;
  const t = dataTable($('#tbl'), { rows: [], columns: colsRec(true, true), searchKeys: searchRec, selectable: !lectureSeule(), onRowClick: (r) => { location.hash = '#/reclamation/' + r.id; },
    actions: lectureSeule() ? [] : [{ label: 'Transférer à un autre TSI', cls: 'primary', visible: (sel) => sel.some((r) => r.statut !== 'TRAITEE'),
      onClick: async (sel) => { if (await transfererReclamations(sel.filter((r) => r.statut !== 'TRAITEE').map((r) => r.id))) charger(); } }] });
  const charger = async () => { t.setRows(await api('reclamations.liste', { statut: $('#f-st').value, type: $('#f-ty').value, tsi_id: $('#f-tsi').value })); t.clear(); };
  ['#f-st', '#f-ty', '#f-tsi'].forEach((s) => { $(s).onchange = charger; });
  if ($('#redis')) $('#redis').onclick = (e) => run(e.target, async () => { const r = await api('reclamations.redistribuer'); toast(r.message || `${r.reparties} réclamation(s) réparties.`, 'ok'); charger(); });
  charger();
};

/* ---------- Détail / traitement d'une réclamation ---------- */
const DOC_LIB = { cni_recto: 'CNI recto', cni_verso: 'CNI verso', passeport: 'Passeport', extrait_naissance: 'Extrait de naissance' };
const dateAff = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d.slice(8, 10) + '/' + d.slice(5, 7) + '/' + d.slice(0, 4) : esc(d || ''));

VIEWS.reclamation = async (el, id) => {
  const d = await api('reclamations.detail', { id, avec_photos: true });
  if (!el.isConnected) return; // page quittée pendant le chargement
  const r = d.reclamation;
  const peutTraiter = S.user.role === 'ADMIN' || (S.user.role === 'TSI' && r.tsi_id === S.user.id);
  const retour = S.user.role === 'AGENT' ? '#/mes-reclamations' : S.user.role === 'TSI' ? '#/a-traiter' : '#/reclamations';
  const lignes = d.lignes.slice().sort((a, b) => a.ordre - b.ordre);
  const corr = d.correspondances || {};
  const photo = (l) => (l.photo_id && d.photos?.[l.photo_id] ? `<img class="thumb big" src="${d.photos[l.photo_id]}" alt="Photo" data-zoom>` : '<div class="thumb big" style="display:grid;place-items:center" title="Pas de photo">—</div>');
  const docs = (l) => Object.entries(DOC_LIB).filter(([k]) => l.photos_docs?.[k]).map(([k, lib]) => `<button type="button" class="btn sm" data-doc="${esc(l.photos_docs[k])}">📄 ${esc(lib)}</button>`).join(' ');
  const ident = (l) => `<div><b>${esc(l.prenom)} ${esc(l.nom)}</b> ${l.role === 'ADHERENT' ? '<span class="badge vert">Adhérent</span>' : `<span class="badge bleu">${esc(l.lien)}</span>`} ${badge(LIB.ligne, l.statut)}</div>
    <div class="muted small">${esc(l.sexe)} · né(e) le ${dateAff(l.date_naissance)} à ${esc(l.lieu_naissance)} · ${esc(l.type_piece || '')}${l.numero_piece ? ' n° ' + esc(l.numero_piece) : ''}${l.telephone ? ' · Tél : ' + esc(l.telephone) + (l.whatsapp ? ' (WhatsApp)' : '') : ''}
    ${l.code_immatriculation ? ' · Code immat. : <b>' + esc(l.code_immatriculation) + '</b>' : ''}${l.code_famille ? ' · Code famille : ' + esc(l.code_famille) : ''}</div>
    <div class="btn-row" style="margin-top:6px">${docs(l)}</div>`;
  const carteLiee = (l) => { const c = d.cartes?.[l.id]; return c ? `<div class="small" style="margin-top:6px">🪪 Carte liée : <b>${esc(c.numero_carte || c.code_immatriculation)}</b> ${badge(LIB.carte, c.statut)}${c.agent_nom ? ' – ' + esc(c.agent_nom) : ''}</div>` : ''; };
  const resultat = (l) => (l.statut === 'RETROUVE_PRODUITE' ? `<div class="alert ok" style="margin:8px 0 0">Retrouvé et produite – carte <b>${esc(l.numero_carte || '')}</b>${l.code_immat_produit ? ' · code immat. <b>' + esc(l.code_immat_produit) + '</b>' : ''}${l.commentaire_tsi ? '<br>' + esc(l.commentaire_tsi) : ''}</div>`
    : l.statut === 'NON_RETROUVE' ? `<div class="alert err" style="margin:8px 0 0">Non retrouvé${l.commentaire_tsi ? ' – ' + esc(l.commentaire_tsi) : ''}</div>` : '') + carteLiee(l);
  const suggestions = (l) => {
    const c = corr[l.id] || [];
    if (!c.length) return '<div class="muted small">Aucune carte produite ne correspond pour l\'instant (code, nom et date de naissance).</div>';
    return `<div class="small"><b>Cartes produites correspondantes :</b>${c.map((x) => `<div class="btn-row" style="margin-top:4px">
      <button type="button" class="btn sm" data-use="${esc(l.id)}" data-carte="${esc(x.id)}" data-num="${esc(x.numero_carte)}" data-code="${esc(x.code_immatriculation)}">Utiliser</button>
      <span>${esc(x.numero_carte || '—')} · ${esc(x.code_immatriculation || 'sans code')} · ${esc(x.nom_complet)} · ${esc(x.date_naissance)} ${badge(LIB.carte, x.statut)} <span class="muted">(${esc(x.motif)}${x.agent_nom ? ', ' + esc(x.agent_nom) : ', sans agent'})</span></span></div>`).join('')}</div>`;
  };
  const ctrl = (l) => (l.statut === 'CARTE_RECUE' ? '<div class="muted small" style="margin-top:8px">Adhérent déjà en possession de sa carte : rien à traiter.</div>' : `
    <div class="radio-row">
      <label><input type="radio" name="st-${l.id}" value="RETROUVE_PRODUITE" ${l.statut === 'RETROUVE_PRODUITE' ? 'checked' : ''}><span>✅ Retrouvé et produite</span></label>
      <label><input type="radio" name="st-${l.id}" value="NON_RETROUVE" ${l.statut === 'NON_RETROUVE' ? 'checked' : ''}><span>❌ Non retrouvé</span></label>
      <label><input type="radio" name="st-${l.id}" value="A_TRAITER" ${l.statut === 'A_TRAITER' ? 'checked' : ''}><span>À traiter</span></label></div>
    <div class="grid g3"><div class="field"><label>N° de la carte produite</label><input type="text" data-num="${l.id}" value="${esc(l.numero_carte)}"></div>
      <div class="field"><label>Code d'immatriculation produit</label><input type="text" data-code="${l.id}" value="${esc(l.code_immat_produit)}"></div>
      <div class="field"><label>Commentaire</label><input type="text" data-com="${l.id}" value="${esc(l.commentaire_tsi)}"></div></div>
    <input type="hidden" data-carte-id="${l.id}" value="${esc(l.carte_id)}">${suggestions(l)}${carteLiee(l)}`);
  const pay = r.paiement_adhesion ? `<dt>Paiement adhésion</dt><dd>${esc(r.paiement_adhesion)} le ${dateAff(r.date_paiement_adhesion)} (${esc(r.type_piece_paiement_adhesion)})</dd>
    <dt>Cotisation</dt><dd>${esc(r.cotisation)} – opération ${dateAff(r.date_operation_cotisation)}, cotisation ${dateAff(r.date_cotisation)}, ${esc(r.duree)} (${esc(r.type_piece_cotisation)})</dd>` : '';
  el.innerHTML = `<div class="page-head"><div><a href="${retour}" class="small">← Retour</a><h1>Réclamation ${esc(r.numero)} ${badge(LIB.rec, r.statut)}</h1>
      <div class="muted">${esc(LIB.typeRec[r.type])}${r.type_beneficiaire ? ' · ' + esc(r.type_beneficiaire) : ''}${r.denomination ? ' · ' + esc(r.denomination) : ''}</div></div>${S.user.role === 'ADMIN' ? '<div id="reaff"></div>' : (S.user.role === 'TSI' && r.tsi_id === S.user.id && r.statut !== 'TRAITEE' ? '<button class="btn" id="transf">Transférer à un autre TSI</button>' : '')}</div>
    <div class="card"><div class="grid g2"><dl class="kv">
      <dt>Agent</dt><dd>${esc(r.agent_nom)}</dd><dt>Envoyée le</dt><dd>${fmtDate(r.date_creation, 1)}</dd>
      <dt>Localisation</dt><dd>${esc([r.commune, r.departement, r.region].filter(Boolean).join(', '))}</dd>
      ${r.numero_carte_adherent ? `<dt>Code immat. adhérent</dt><dd>${esc(r.numero_carte_adherent)}</dd>` : ''}${pay}</dl>
      <dl class="kv"><dt>TSI</dt><dd>${esc(r.tsi_nom || 'Non affectée')}</dd><dt>Traitée le</dt><dd>${fmtDate(r.date_traitement, 1) || '—'}</dd>
      <dt>Observation</dt><dd>${esc(r.observation || '—')}</dd>${r.photo_recu_id ? `<dt>Reçu de paiement</dt><dd><button class="btn sm" data-doc="${esc(r.photo_recu_id)}">🧾 Voir le reçu</button></dd>` : ''}</dl></div></div>
    <h2>Bénéficiaires</h2>
    ${lignes.map((l) => `<div class="line-treat ${l.role === 'ADHERENT' ? 'adh' : 'pac'}">${photo(l)}<div>${ident(l)}${peutTraiter ? ctrl(l) : resultat(l)}</div></div>`).join('')}
    ${peutTraiter && lignes.some((l) => l.statut !== 'CARTE_RECUE') ? '<div class="card btn-row" style="justify-content:flex-end"><button class="btn primary" id="save">Enregistrer le traitement</button></div>' : ''}`;
  $$('[data-zoom]', el).forEach((img) => { img.onclick = () => modal({ title: 'Photo', body: `<img src="${img.src}" style="max-width:100%">` }); });
  $$('[data-doc]', el).forEach((b) => {
    b.onclick = async () => {
      const m = modal({ title: b.textContent.replace(/^\S+\s/, ''), body: loading(), wide: true });
      try { const ph = await api('reclamations.photos', { reclamation_id: r.id, ids: [b.dataset.doc] }); $('.modal-body', m.el).innerHTML = ph[b.dataset.doc] ? `<img src="${ph[b.dataset.doc]}" style="max-width:100%">` : '<div class="alert warn">Photo introuvable.</div>'; }
      catch (e) { $('.modal-body', m.el).innerHTML = `<div class="alert err">${esc(e.message)}</div>`; }
    };
  });
  $$('[data-use]', el).forEach((b) => {
    b.onclick = () => {
      const lid = b.dataset.use;
      $(`[data-num="${lid}"]`).value = b.dataset.num; $(`[data-code="${lid}"]`).value = b.dataset.code; $(`[data-carte-id="${lid}"]`).value = b.dataset.carte;
      $(`input[name="st-${lid}"][value=RETROUVE_PRODUITE]`).checked = true;
      toast('Carte sélectionnée. Enregistrez le traitement pour la lier.', '');
    };
  });
  if ($('#save')) {
    $('#save').onclick = (e) => run(e.target, async () => {
      const payload = lignes.filter((l) => l.statut !== 'CARTE_RECUE').map((l) => ({
        id: l.id, statut: ($(`input[name="st-${l.id}"]:checked`) || {}).value || 'A_TRAITER',
        numero_carte: $(`[data-num="${l.id}"]`).value.trim(), code_immat_produit: $(`[data-code="${l.id}"]`).value.trim(),
        carte_id: $(`[data-carte-id="${l.id}"]`).value, commentaire_tsi: $(`[data-com="${l.id}"]`).value.trim(),
      }));
      const res = await api('reclamations.traiter', { id: r.id, lignes: payload });
      toast((res.statut === 'TRAITEE' ? 'Réclamation traitée. L\'agent est notifié.' : 'Traitement enregistré.') + (res.cartes_attribuees ? ` ${res.cartes_attribuees} carte(s) ajoutée(s) à la liste de l'agent.` : ''), 'ok');
      route();
    });
  }
  if ($('#reaff')) {
    const users = await api('utilisateurs.liste');
    const tsis = users.filter((u) => u.role === 'TSI' && u.actif === 'OUI');
    $('#reaff').innerHTML = `<div class="btn-row"><select id="tsi-sel" style="width:auto">${tsis.map((u) => `<option value="${esc(u.id)}" ${u.id === r.tsi_id ? 'selected' : ''}>${esc(u.nom_complet)}</option>`).join('')}</select>
      <button class="btn" id="reaff-btn">Réaffecter</button></div>`;
    $('#reaff-btn').onclick = (e) => run(e.target, async () => { await api('reclamations.reaffecter', { id: r.id, tsi_id: $('#tsi-sel').value }); toast('Réclamation réaffectée.', 'ok'); route(); });
  }
  if ($('#transf')) $('#transf').onclick = async () => { if (await transfererReclamations([r.id], `Transférer la réclamation ${r.numero}`)) location.hash = '#/a-traiter'; };
  if (S.user.role === 'AGENT') chargerNotifs();
};

/* ---------- Export administrateur ---------- */
VIEWS.export = async (el) => {
  el.innerHTML = `<div class="page-head"><div><h1>Export des réclamations</h1>
    <div class="muted">Une ligne par bénéficiaire, <b>les personnes à charge au-dessus de leur adhérent</b>, avec les colonnes du fichier d'import SEN-CSU (identiques aux formulaires Kobo).</div></div></div>
    <div class="card"><div class="grid g3">
      <div class="field"><label>Formulaire</label><select id="e-ty"><option value="">Tous</option>${Object.entries(LIB.typeRec).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></div>
      <div class="field"><label>Statut de la réclamation</label><select id="e-st"><option value="">Tous</option>${Object.entries(LIB.rec).map(([k, v]) => `<option value="${k}">${v[0]}</option>`).join('')}</select></div>
      <div class="field"><label>Résultat par personne</label><select id="e-sl"><option value="">Tous</option>
        <option value="NON_RETROUVE">Non retrouvés uniquement</option><option value="RETROUVE_PRODUITE">Retrouvés et produits uniquement</option><option value="A_TRAITER">À traiter uniquement</option></select></div>
      <div class="field"><label>Du</label><input type="date" id="e-du"></div><div class="field"><label>Au</label><input type="date" id="e-au"></div>
      <div class="field"><label>Format</label><select id="e-fmt"><option value="complet">Suivi + colonnes SEN-CSU + photos intégrées</option><option value="import">Colonnes SEN-CSU uniquement (fichier d'import)</option></select></div></div>
      <label style="display:flex;gap:8px;align-items:center;margin-bottom:12px"><input type="checkbox" id="e-zip"> Télécharger aussi les photos des bénéficiaires (ZIP, fichiers nommés comme la colonne NomPhoto)</label>
      <div class="alert info small">Avec un filtre « Résultat », l'adhérent est conservé sous ses personnes à charge pour garder le regroupement familial.</div>
      <button class="btn primary" id="go">Générer l'export</button><div id="e-pg" style="margin-top:12px"></div></div>`;
  $('#go').onclick = (e) => run(e.target, async () => {
    const pg = $('#e-pg');
    pg.innerHTML = loading('Récupération des réclamations…');
    const rows = await api('reclamations.export', { type: $('#e-ty').value, statut: $('#e-st').value, statut_ligne: $('#e-sl').value, du: $('#e-du').value, au: $('#e-au').value });
    if (!rows.length) { pg.innerHTML = '<div class="alert warn">Aucune donnée pour ces filtres.</div>'; return; }
    const complet = $('#e-fmt').value === 'complet';
    const zip = $('#e-zip').checked;
    const photos = {};
    if (complet || zip) {
      const ids = [...new Set(rows.map((r) => r.suivi.photo_id).filter(Boolean))];
      for (let i = 0; i < ids.length; i += 15) {
        pg.innerHTML = `<div class="muted">Téléchargement des photos ${Math.min(i + 15, ids.length)} / ${ids.length}…</div><div class="progress"><div style="width:${Math.round((i / ids.length) * 100)}%"></div></div>`;
        Object.assign(photos, await api('reclamations.photosExport', { ids: ids.slice(i, i + 15) }));
      }
    }
    pg.innerHTML = loading('Construction du fichier…');
    await genererExcelReclamations(rows, photos, complet);
    if (zip) await genererZipPhotos(rows, photos);
    pg.innerHTML = `<div class="alert ok">Export généré : ${nf(rows.length)} ligne(s)${zip ? ' + archive des photos' : ''}.</div>`;
  });
};

function telecharger(blob, nom) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = nom;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function genererZipPhotos(rows, photos) {
  const zip = new JSZip();
  rows.forEach((r) => {
    const data = photos[r.suivi.photo_id];
    if (data && r.kobo.NomPhoto) zip.file(r.kobo.NomPhoto + '.jpg', data.split(',')[1], { base64: true });
  });
  telecharger(await zip.generateAsync({ type: 'blob' }), `photos_reclamations_${today()}.zip`);
}

async function genererExcelReclamations(rows, photos, complet) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SEN-CSU – Suivi des cartes';
  const ws = wb.addWorksheet(complet ? 'Réclamations' : 'beneficiaires', { views: [{ state: 'frozen', ySplit: 1 }] });
  const koboCols = Object.keys(rows[0].kobo);
  const suivi = complet ? [
    ['N° réclamation', (r) => r.suivi.numero, 16], ['Formulaire', (r) => LIB.typeRec[r.suivi.type] || r.suivi.type, 22], ['Date réclamation', (r) => fmtDate(r.suivi.date_creation), 12],
    ['Agent', (r) => r.suivi.agent_nom, 18], ['Résultat', (r) => (LIB.ligne[r.suivi.statut] || [r.suivi.statut])[0], 18],
    ['N° carte produite', (r) => r.suivi.numero_carte, 14], ['Code immat. produit', (r) => r.suivi.code_immat_produit, 16],
    ['Statut de la carte', (r) => (LIB.carte[r.suivi.statut_carte] || [''])[0], 16], ['Commentaire TSI', (r) => r.suivi.commentaire_tsi, 22],
    ['TSI', (r) => r.suivi.tsi_nom, 16], ['Date traitement', (r) => fmtDate(r.suivi.date_traitement), 12], ['Photo', () => '', 12],
  ] : [];
  const cols = suivi.concat(koboCols.map((k) => [k, (r) => r.kobo[k], Math.max(10, Math.min(24, k.length + 2))]));
  if (complet) cols.push(['Lien photo', (r) => r.suivi.photo_url, 14]);
  ws.columns = cols.map(([h, , w]) => ({ header: h, width: w }));
  const head = ws.getRow(1);
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F6B3C' } };
  head.alignment = { vertical: 'middle', wrapText: true }; head.height = 30;
  const photoCol = cols.findIndex((c) => c[0] === 'Photo');
  const resCol = cols.findIndex((c) => c[0] === 'Résultat');
  let prev = '';
  rows.forEach((r) => {
    const row = ws.addRow(cols.map(([, f]) => f(r) ?? ''));
    row.alignment = { vertical: 'middle', wrapText: complet };
    if (!complet) return;
    if (r.kobo.adherent === 'OUI') { row.font = { bold: true }; row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE7F3EC' } }; }
    if (r.suivi.numero !== prev) { row.eachCell({ includeEmpty: true }, (c) => { c.border = { top: { style: 'medium', color: { argb: 'FF0F6B3C' } } }; }); prev = r.suivi.numero; }
    ws.getCell(row.number, resCol + 1).font = { bold: true, color: { argb: r.suivi.statut === 'RETROUVE_PRODUITE' ? 'FF0F6B3C' : r.suivi.statut === 'NON_RETROUVE' ? 'FFC0392B' : 'FF555555' } };
    if (r.suivi.photo_url) { const c = ws.getCell(row.number, cols.length); c.value = { text: 'Ouvrir', hyperlink: r.suivi.photo_url }; c.font = { color: { argb: 'FF1F5FA8' }, underline: true }; }
    const data = photos[r.suivi.photo_id];
    if (data) {
      row.height = 75;
      const imgId = wb.addImage({ base64: data.split(',')[1], extension: /^data:image\/png/.test(data) ? 'png' : 'jpeg' });
      ws.addImage(imgId, { tl: { col: photoCol + 0.1, row: row.number - 1 + 0.05 }, ext: { width: 72, height: 95 }, editAs: 'oneCell' });
    }
  });
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  telecharger(new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    `${complet ? 'reclamations' : 'import_SEN-CSU'}_${today()}.xlsx`);
}

/* ---------- Décharges (PDF / Excel) ---------- */
let LOGO_DATA = null;
async function logoData() {
  if (LOGO_DATA) return LOGO_DATA;
  try {
    const b = await (await fetch('img/logo-sen-csu.png')).blob();
    LOGO_DATA = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(b); });
  } catch (e) { LOGO_DATA = ''; }
  return LOGO_DATA;
}
const jourFr = (iso) => (iso ? fmtDate(iso) : '');
const premierDuMois = () => today().slice(0, 8) + '01';

VIEWS.decharges = async (el) => {
  const estAgent = S.user.role === 'AGENT' || S.user.role === 'TSI';
  const agents = estAgent ? [] : await api('decharges.agents');
  el.innerHTML = `<div class="page-head"><div><h1>Décharges</h1>
    <div class="muted">Listes signables des cartes remises, en PDF ou Excel. Les cartes archivées sont incluses.</div></div></div>
    <div class="card"><div class="grid g4">
      ${estAgent ? '<input type="hidden" id="d-type" value="BENEFICIAIRE">' : `<div class="field"><label>Type de décharge</label><select id="d-type">
        <option value="BENEFICIAIRE">Remises aux bénéficiaires</option><option value="AGENT">Remises aux agents</option></select></div>
      <div class="field"><label>Agent</label><select id="d-agent"><option value="">Tous les agents</option><option value="__DIRECT__">Remises directes (Service Régional)</option>${agents.map((a) => `<option value="${esc(a.id)}">${esc(a.nom)}${a.role === 'TSI' ? ' (TSI)' : ''}${a.actif !== 'OUI' ? ' (inactif)' : ''}</option>`).join('')}</select></div>`}
      <div class="field"><label>Du</label><input type="date" id="d-du" value="${premierDuMois()}" max="${today()}"></div>
      <div class="field"><label>Au</label><input type="date" id="d-au" value="${today()}" max="${today()}"></div></div>
      <button class="btn primary" id="d-go">Afficher</button></div>
    <div id="d-res"></div>`;
  $('#d-go').onclick = (e) => run(e.target, async () => {
    const p = { type: $('#d-type').value, agent_id: $('#d-agent') ? $('#d-agent').value : '', du: $('#d-du').value, au: $('#d-au').value };
    if (p.du && p.au && p.du > p.au) throw new Error('La date de début est après la date de fin.');
    const d = await api('decharges.liste', p);
    const L = d.lignes;
    const res = $('#d-res');
    if (!L.length) { res.innerHTML = '<div class="alert warn">Aucune carte remise sur cette période.</div>'; return; }
    const parAgent = {};
    L.forEach((c) => { const k = c.remise_directe === 'OUI' ? 'Remise directe' : (c.agent_nom || '—'); parAgent[k] = parAgent[k] || { n: 0, a: 0 }; parAgent[k].n++; if (c.archivee === 'OUI') parAgent[k].a++; });
    const benef = d.type === 'BENEFICIAIRE';
    res.innerHTML = `<div class="card"><div class="page-head" style="margin-bottom:8px"><div><h2 style="margin:0">${nf(L.length)} carte(s) ${benef ? 'remise(s) aux bénéficiaires' : 'remise(s) aux agents'}</h2>
      <div class="muted small">Du ${jourFr(p.du) || '…'} au ${jourFr(p.au) || '…'} · ${Object.keys(parAgent).length} agent(s) · dont ${nf(L.filter((c) => c.archivee === 'OUI').length)} archivée(s)</div></div>
      <div class="btn-row"><button class="btn primary" id="d-pdf">${ic('download', 18)}<span>Télécharger le PDF</span></button><button class="btn" id="d-xls">Excel</button></div></div>
      <div id="d-tbl"></div></div>`;
    dataTable($('#d-tbl'), {
      rows: L.map((c, i) => Object.assign({ id: String(i) }, c)), placeholder: 'Rechercher un nom, un n° de carte, un code…',
      searchKeys: ['numero_carte', 'code_immatriculation', 'nom_complet', 'agent_nom'],
      columns: [{ label: 'Agent', render: (c) => (c.remise_directe === 'OUI' ? `<span class="badge vert">Remise directe</span> <span class="small">${esc(c.remis_benef_par)}</span>` : esc(c.agent_nom)) }, { key: 'numero_carte', label: 'N° carte', optionnel: true }, { key: 'code_immatriculation', label: 'Code immat.' },
        { key: 'nom_complet', label: 'Bénéficiaire' },
        { label: benef ? 'Remise au bénéficiaire' : 'Remise à l\'agent', render: (c) => jourFr(benef ? c.date_remise_benef : c.date_remise_agent) },
        { label: 'Archivée', render: (c) => (c.archivee === 'OUI' ? '<span class="badge">Archivée</span>' : '') }],
    });
    $('#d-pdf').onclick = (ev) => run(ev.target, () => genererDechargePdf(d, p));
    $('#d-xls').onclick = () => exporterXlsx(`decharge_${benef ? 'beneficiaires' : 'agents'}_${p.du}_${p.au}.xlsx`, L.map((c) => ({
      Agent: c.agent_nom, 'Remise directe (Service Régional)': c.remise_directe === 'OUI' ? 'Oui' : '', 'N° carte': c.numero_carte, 'Code immatriculation': c.code_immatriculation, Bénéficiaire: c.nom_complet, Sexe: c.sexe,
      'Date de naissance': c.date_naissance, Qualité: c.qualite, Commune: c.commune, Téléphone: c.telephone,
      'Remise à l\'agent le': jourFr(c.date_remise_agent), 'Remis à l\'agent par': c.remis_agent_par,
      'Remise au bénéficiaire le': jourFr(c.date_remise_benef), Observation: c.observation, Archivée: c.archivee === 'OUI' ? 'Oui' : '' })), 'Décharge');
  });
};

async function genererDechargePdf(d, p) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
  const logo = await logoData();
  const benef = d.type === 'BENEFICIAIRE';
  const titre = benef ? 'DÉCHARGE DE REMISE DE CARTES AUX BÉNÉFICIAIRES' : 'DÉCHARGE DE REMISE DE CARTES AUX AGENTS';
  const periode = `Période du ${jourFr(p.du) || '…'} au ${jourFr(p.au) || '…'}`;
  // regroupement : par agent, puis (remise aux agents) par jour de remise
  const groupes = [];
  d.lignes.forEach((c) => {
    const direct = benef && c.remise_directe === 'OUI';
    const resp = benef && c.retire_par ? c.retire_par : '';
    const cle = (direct ? `DIRECT|${c.remis_benef_par}` : benef ? c.agent_nom : `${c.agent_nom}|${String(c.date_remise_agent).slice(0, 10)}`) + (resp ? `|RESP|${resp}|${String(c.date_remise_benef).slice(0, 10)}` : '');
    let g = groupes.find((x) => x.cle === cle);
    if (!g) { g = { cle, direct, resp, agent: c.agent_nom || '—', jour: c.date_remise_agent, par: direct ? c.remis_benef_par : c.remis_agent_par, remisPar: c.remis_benef_par, lignes: [] }; groupes.push(g); }
    g.lignes.push(c);
  });
  const entete = () => {
    if (logo) doc.addImage(logo, 'PNG', 12, 8, 52, 17);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(12); doc.setTextColor(15, 107, 60);
    doc.text(titre, W - 12, 14, { align: 'right', maxWidth: 120 });
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(80);
    doc.text(periode, W - 12, 24, { align: 'right' });
    doc.setDrawColor(15, 107, 60); doc.setLineWidth(0.6); doc.line(12, 29, W - 12, 29);
    doc.setTextColor(0);
  };
  groupes.forEach((g, gi) => {
    if (gi > 0) doc.addPage();
    entete();
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
    doc.text(g.resp ? `Retrait groupé – responsable : ${g.resp}` : g.direct ? `Remises directes au Service Régional – ${g.par}` : `Agent : ${g.agent}`, 12, 37);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
    doc.text(g.resp ? `${g.lignes.length} carte(s) retirée(s) le ${jourFr(g.lignes[0].date_remise_benef)} pour le compte des bénéficiaires (enrôlement de groupe)${g.direct ? ' au Service Régional' : ' auprès de ' + g.agent}` : g.direct ? `${g.lignes.length} carte(s) retirée(s) par les bénéficiaires au Service Régional` : benef ? `${g.lignes.length} carte(s) remise(s) aux bénéficiaires` : `Remise du ${jourFr(g.jour)} – ${g.lignes.length} carte(s)${g.par ? ' – remises par ' + g.par : ''}`, 12, 42);
    const avecNum = g.lignes.some((c) => c.numero_carte);
    const head0 = benef ? [['N°', 'N° carte', 'Code immat.', 'Bénéficiaire', g.direct ? 'Agent (enrôlement)' : 'Téléphone', 'Remise le', 'Émargement']]
      : [['N°', 'N° carte', 'Code immat.', 'Bénéficiaire', 'Date naiss.', 'Qualité', 'Commune']];
    const sansNum = (row) => (avecNum ? row : row.filter((_, i) => i !== 1));
    const head = head0.map(sansNum);
    const body0 = g.lignes.map((c, i) => (benef ? [i + 1, c.numero_carte, c.code_immatriculation, c.nom_complet, g.direct ? (c.agent_nom || 'Inconnu') : c.telephone, jourFr(c.date_remise_benef), '']
      : [i + 1, c.numero_carte, c.code_immatriculation, c.nom_complet, c.date_naissance, c.qualite, c.commune]));
    const body = body0.map(sansNum);
    doc.autoTable({
      head, body, startY: 46, margin: { left: 12, right: 12, top: 34 }, theme: 'grid',
      styles: { fontSize: 8.5, cellPadding: benef ? 2.6 : 1.8, valign: 'middle' },
      headStyles: { fillColor: [15, 107, 60], textColor: 255, fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [244, 248, 245] },
      columnStyles: benef ? { 0: { cellWidth: 9 }, [avecNum ? 6 : 5]: { cellWidth: 34 } } : { 0: { cellWidth: 9 } },
      didDrawPage: () => entete(), // en-tête répété sur chaque page du tableau
    });
    let y = doc.lastAutoTable.finalY + 8;
    if (y > H - 50) { doc.addPage(); entete(); y = 40; }
    doc.setFontSize(9);
    doc.text(`Total : ${g.lignes.length} carte(s).`, 12, y);
    y += 8;
    const boite = (x, w, t1, t2) => {
      doc.setDrawColor(150); doc.setLineWidth(0.3); doc.rect(x, y, w, 30);
      doc.setFont('helvetica', 'bold'); doc.text(t1, x + 3, y + 5);
      doc.setFont('helvetica', 'normal'); doc.text(t2, x + 3, y + 10, { maxWidth: w - 6 });
      doc.text('Date et signature :', x + 3, y + 26);
    };
    const bw = (W - 24 - 6) / 2;
    if (g.resp) {
      boite(12, bw, g.direct ? 'Remis par (Service Régional)' : 'Remis par (agent)', `${g.remisPar || g.agent} certifie avoir remis ces cartes au responsable du groupe.`);
      boite(12 + bw + 6, bw, 'Reçu par (responsable du groupe)', `${g.resp} reconnaît avoir reçu ${g.lignes.length} carte(s) pour le compte des bénéficiaires.`);
    } else if (g.direct) {
      boite(12, bw, 'Remis par (Service Régional)', `${g.par} certifie avoir remis ces cartes aux bénéficiaires.`);
      boite(12 + bw + 6, bw, 'Visa SEN-CSU', 'Responsable du Service Régional');
    } else if (benef) {
      boite(12, bw, 'L\'agent', `${g.agent} certifie avoir remis ces cartes aux bénéficiaires.`);
      boite(12 + bw + 6, bw, 'Visa SEN-CSU', 'Agent de distribution / administrateur');
    } else {
      boite(12, bw, 'Remis par (distribution)', g.par || '');
      boite(12 + bw + 6, bw, 'Reçu par (agent)', `${g.agent} reconnaît avoir reçu ${g.lignes.length} carte(s).`);
    }
  });
  const n = doc.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i); doc.setFontSize(8); doc.setTextColor(120);
    doc.text(`SEN-CSU – ${benef ? 'Décharge bénéficiaires' : 'Décharge agents'} – générée le ${fmtDate(new Date().toISOString(), 1)} par ${S.user.nom_complet}`, 12, H - 8);
    doc.text(`Page ${i} / ${n}`, W - 12, H - 8, { align: 'right' });
  }
  doc.save(`decharge_${benef ? 'beneficiaires' : 'agents'}_${p.du || 'debut'}_${p.au || today()}.pdf`);
}

/* ---------- Archivage (administrateur) ---------- */
VIEWS.archives = async (el) => {
  el.innerHTML = `<div class="page-head"><div><h1>Archivage</h1>
    <div class="muted">Déplace les cartes <b>remises aux bénéficiaires</b> vers un classeur d'archive séparé pour libérer de l'espace. Elles restent comptées dans les tableaux de bord, retrouvables dans <a href="#/recherche">Rechercher un bénéficiaire</a> et incluses dans les décharges. Leurs photos sont supprimées du Drive (la carte ayant déjà été remise).</div></div></div>
    <div class="stats" id="a-stats"></div>
    <div class="card"><h2>Archiver</h2><div class="toolbar">
      <div class="field"><label>Cartes remises aux bénéficiaires jusqu'au</label><input type="date" id="a-avant" value="${today()}" max="${today()}"></div>
      <div class="field grow"><label>&nbsp;</label><div id="a-elig" class="muted"></div></div></div>
      <button class="btn primary" id="a-go" disabled>Archiver</button><div id="a-res" style="margin-top:12px"></div></div>
    <div class="card"><h2>Classeurs d'archive</h2><div id="a-cls"></div></div>`;
  const charger = async () => {
    const e = await api('archives.etat', { avant: $('#a-avant').value });
    $('#a-stats').innerHTML = stat(e.cartes_actives, 'Cartes dans la base active', 'bleu') + stat(e.total_archivees, 'Cartes archivées', 'vert') + stat(e.eligibles, 'Archivables à cette date', 'orange');
    $('#a-elig').innerHTML = `<b>${nf(e.eligibles)}</b> carte(s) remise(s) aux bénéficiaires jusqu'au ${jourFr(e.avant)} peuvent être archivées.`;
    $('#a-go').disabled = !e.eligibles;
    $('#a-go').textContent = e.eligibles ? `Archiver ${nf(e.eligibles)} carte(s)` : 'Rien à archiver';
    $('#a-go').dataset.n = e.eligibles;
    $('#a-res').querySelector('.alert.warn')?.remove();
    if (e.photos_a_supprimer) {
      $('#a-res').insertAdjacentHTML('beforeend', `<div class="alert warn small">${nf(e.photos_a_supprimer)} photo(s) de cartes archivées restent à supprimer du Drive. <button class="btn sm" id="a-purge">Terminer la suppression</button></div>`);
      $('#a-purge').onclick = (ev) => run(ev.target, async () => { let r; do { r = await api('archives.purgerPhotos'); } while (r.restantes > 0); toast('Photos supprimées.', 'ok'); await charger(); });
    }
    $('#a-cls').innerHTML = e.classeurs.length ? `<div class="table-wrap"><table><thead><tr><th>Année</th><th>Cartes</th><th>Lien</th></tr></thead><tbody>
      ${e.classeurs.map((c) => `<tr><td data-label="Année">${esc(c.annee)}</td><td data-label="Cartes">${nf(c.nb)}</td><td data-label="Lien"><a href="${esc(c.url)}" target="_blank" rel="noopener">Ouvrir dans Google Sheets</a></td></tr>`).join('')}</tbody></table></div>`
      : '<div class="muted">Aucun archivage pour le moment. Le premier archivage crée automatiquement le classeur « SEN-CSU – Archives cartes ».</div>';
  };
  $('#a-avant').onchange = () => charger().catch((e) => toast(e.message, 'err'));
  $('#a-go').onclick = async (ev) => {
    const n = $('#a-go').dataset.n;
    if (!(await confirmer(`Archiver <b>${nf(n)}</b> carte(s) remise(s) aux bénéficiaires jusqu'au <b>${jourFr($('#a-avant').value)}</b> ?<br><br>Elles quitteront la base active (listes de distribution et « Mes cartes ») mais resteront dans les décharges, les compteurs et la recherche. Leurs photos seront supprimées du Drive.`, 'Archiver'))) return;
    run(ev.target, async () => {
      const r = await api('archives.archiver', { avant: $('#a-avant').value });
      $('#a-res').innerHTML = `<div class="alert ok"><b>${nf(r.archivees)}</b> carte(s) archivée(s). ${nf(r.restantes || 0)} carte(s) restent dans la base active.${r.photos_supprimees ? ` ${nf(r.photos_supprimees)} photo(s) supprimée(s) du Drive.` : ''}</div><div id="a-ph"></div>`;
      let reste = r.photos_restantes || 0, faites = r.photos_supprimees || 0;
      while (reste > 0) {
        $('#a-ph').innerHTML = `<div class="muted">Suppression des photos des cartes archivées… encore ${nf(reste)}</div>`;
        const p = await api('archives.purgerPhotos'); faites += p.supprimees; reste = p.restantes;
      }
      if (faites) $('#a-ph').innerHTML = '';
      await charger();
    });
  };
  await charger();
};

/* ---------- Sauvegardes et relances (administrateur) ---------- */
VIEWS.maintenance = async (el) => {
  el.innerHTML = `<div class="page-head"><div><h1>Sauvegardes et relances</h1><div class="muted">Tâches automatiques exécutées chaque nuit vers 2 h (heure de Dakar).</div></div></div><div id="mt">${loading()}</div>`;
  const rendre = (e) => {
    const P = e.params;
    $('#mt').innerHTML = `
      ${!e.tache_installee && (P.sauvegarde_auto || P.relance_auto) ? '<div class="alert warn">La tâche quotidienne n\'est pas encore activée : cliquez sur « Enregistrer » ci-dessous (Google demandera une autorisation la première fois).</div>' : ''}
      <div class="card"><h2>${ic('shield', 20)} Sauvegarde automatique</h2>
        <p class="muted" style="margin-top:0">Une copie complète du classeur (et des classeurs d'archive modifiés) est faite dans le dossier Drive <a href="${esc(e.dossier_url)}" target="_blank" rel="noopener">SEN-CSU – Sauvegardes</a>. Les copies les plus anciennes sont supprimées.</p>
        <div class="grid g3">
          <label class="switch-l"><input type="checkbox" id="p-sauv" ${P.sauvegarde_auto ? 'checked' : ''}> Sauvegarder chaque nuit</label>
          <div class="field"><label>Nombre de copies à garder</label><input type="number" id="p-garder" min="3" max="90" value="${P.garder}"></div>
          <div class="field"><label>Dernière sauvegarde</label><input type="text" value="${e.derniere_sauvegarde ? fmtDate(e.derniere_sauvegarde, 1) : 'jamais'}" disabled></div></div>
        <div class="btn-row"><button class="btn" id="m-sauv">${ic('download', 18)}<span>Sauvegarder maintenant</span></button></div>
        <h3 style="margin-top:18px">Copies disponibles</h3>
        ${e.sauvegardes.length ? `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Contenu</th><th></th></tr></thead><tbody>
          ${e.sauvegardes.map((f) => `<tr><td data-label="Date">${fmtDate(f.date, 1)}</td><td data-label="Contenu"><a href="${esc(f.url)}" target="_blank" rel="noopener">${esc(f.nom)}</a></td>
            <td data-label="">${f.type === 'base' ? `<button class="btn sm" data-rest="${esc(f.id)}" data-nom="${esc(f.nom)}">Restaurer</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<div class="muted">Aucune sauvegarde pour le moment.</div>'}</div>
      <div class="card"><h2>${ic('users', 20)} Saisie manuelle des adhérents</h2>
        <p class="muted" style="margin-top:0">Dans le formulaire « adhérent existant », l'adhérent est obligatoirement retrouvé par son code d'immatriculation (cartes produites ou base SEN-CSU) et ses informations sont reprises automatiquement. La saisie manuelle n'est possible que si vous l'autorisez, par exemple pendant une panne de la base SEN-CSU.</p>
        ${e.sunucsu_indisponible_depuis ? `<div class="alert warn">La base SEN-CSU ne répond pas depuis le ${fmtDate(e.sunucsu_indisponible_depuis, 1)}.</div>` : ''}
        <div class="alert ${e.saisie_manuelle ? 'warn' : 'ok'} small">${e.saisie_manuelle ? `Saisie manuelle <b>autorisée</b> jusqu'au ${fmtDate(e.params.saisie_manuelle_jusqua, 1)}.` : 'Saisie manuelle <b>non autorisée</b> (recommandé).'}</div>
        <div class="toolbar"><div class="field"><label>Autoriser pendant</label><select id="sm-h"><option value="4">4 heures</option><option value="24" selected>24 heures</option><option value="72">3 jours</option><option value="168">7 jours</option></select></div>
          <button class="btn" id="sm-on" style="align-self:flex-end">Autoriser la saisie manuelle</button>
          ${e.saisie_manuelle ? '<button class="btn danger" id="sm-off" style="align-self:flex-end">Retirer l\'autorisation</button>' : ''}</div></div>
      <div class="card"><h2>${ic('users', 20)} Saisies du Service Régional</h2>
        <p class="muted" style="margin-top:0">Dans les enrôlements de groupe importés, les bénéficiaires saisis par ces personnes (colonnes « Saisie par Prénom / Nom ») ou sans saisie sont des <b>importations directes</b> : ils ne sont rattachés à aucun agent. Un nom par ligne, dans n'importe quel ordre (prénom nom ou nom prénom).</p>
        <div class="field"><textarea id="p-regio" rows="4">${esc(String(P.saisies_regionales || '').split(/\s*;\s*/).join('\n'))}</textarea></div></div>
      <div class="card"><h2>${ic('clock', 20)} Relance des cartes dormantes</h2>
        <p class="muted" style="margin-top:0">Une carte est « dormante » quand l'agent l'a reçue depuis plus de N jours sans la remettre au bénéficiaire. Chaque agent concerné reçoit une notification, et les gestionnaires un récapitulatif.</p>
        <div class="grid g3">
          <label class="switch-l"><input type="checkbox" id="p-rel" ${P.relance_auto ? 'checked' : ''}> Relancer automatiquement</label>
          <div class="field"><label>Dormante après (jours)</label><input type="number" id="p-jours" min="3" max="365" value="${P.relance_jours}"></div>
          <div class="field"><label>Relancer un agent au plus tous les (jours)</label><input type="number" id="p-freq" min="1" max="60" value="${P.relance_frequence}"></div></div>
        <div class="alert ${e.dormantes ? 'warn' : 'ok'} small">${nf(e.dormantes)} carte(s) dormante(s) actuellement.${e.derniere_relance ? ` Dernière relance : ${fmtDate(e.derniere_relance, 1)}.` : ''}</div>
        <div class="btn-row"><button class="btn" id="m-rel" ${e.dormantes ? '' : 'disabled'}>Relancer maintenant</button></div></div>
      <div class="card"><button class="btn primary" id="m-save">Enregistrer les paramètres</button></div>`;
    $('#m-save').onclick = (ev) => run(ev.target, async () => {
      rendre(await api('maintenance.parametres', { sauvegarde_auto: $('#p-sauv').checked, garder: $('#p-garder').value, relance_auto: $('#p-rel').checked,
        relance_jours: $('#p-jours').value, relance_frequence: $('#p-freq').value, saisies_regionales: $('#p-regio').value }));
      toast('Paramètres enregistrés.', 'ok');
    });
    $('#sm-on').onclick = (ev) => run(ev.target, async () => { rendre(await api('maintenance.parametres', { saisie_manuelle_heures: $('#sm-h').value })); toast('Saisie manuelle autorisée temporairement.', 'ok'); });
    if ($('#sm-off')) $('#sm-off').onclick = (ev) => run(ev.target, async () => { rendre(await api('maintenance.parametres', { saisie_manuelle_heures: 0 })); toast('Saisie manuelle retirée.', 'ok'); });
    $('#m-sauv').onclick = (ev) => run(ev.target, async () => { const r = await api('maintenance.sauvegarder'); toast(`Sauvegarde faite (${r.copies.length} fichier(s)).`, 'ok'); rendre(await api('maintenance.etat')); });
    $('#m-rel').onclick = (ev) => run(ev.target, async () => { const r = await api('maintenance.relancer'); toast(`${r.agents_relances} agent(s) relancé(s) pour ${r.cartes} carte(s).`, 'ok'); rendre(await api('maintenance.etat')); });
    $$('[data-rest]', $('#mt')).forEach((b) => { b.onclick = () => {
      const m = modal({ title: 'Restaurer une sauvegarde', body: `<p>L'outil va utiliser une <b>copie</b> de « ${esc(b.dataset.nom)} ». Les saisies faites depuis cette date n'y figurent pas.</p>
        <p class="muted small">Le classeur actuel est d'abord sauvegardé et renommé « (remplacé le …) » : l'opération est réversible en restaurant cette sauvegarde. Les classeurs d'archive ne sont pas modifiés.</p>
        <div class="field"><label>Tapez <b>RESTAURER</b> pour confirmer</label><input type="text" id="r-conf" autocomplete="off"></div>`,
        foot: '<button class="btn" data-close>Annuler</button><button class="btn danger" id="r-ok">Restaurer</button>' });
      $('#r-ok', m.el).onclick = (ev) => run(ev.target, async () => {
        const r = await api('maintenance.restaurer', { id: b.dataset.rest, confirmation: $('#r-conf', m.el).value });
        m.close(); toast(`Restauration faite : ${r.nom}.`, 'ok'); rendre(await api('maintenance.etat'));
      });
    }; });
  };
  rendre(await api('maintenance.etat'));
};

/* ---------- Import d'utilisateurs (administrateur) ---------- */
const ROLES_IMPORT = ['Agent de promotion', 'Agent de bureau', 'TSI', 'Distribution', 'Superviseur', 'Administrateur'];
function roleTexte(t) {
  const n = norm(t);
  if (!n) return '';
  if (n.startsWith('tsi') || n.includes('technicien')) return 'TSI';
  if (n.includes('distrib')) return 'Distribution';
  if (n.startsWith('admin')) return 'Administrateur';
  if (n.includes('superv') || n.includes('chef')) return 'Superviseur';
  if (n.includes('bureau')) return 'Agent de bureau';
  if (n.includes('promo') || n.startsWith('agent')) return 'Agent de promotion';
  return '';
}
function telechargerModeleUtilisateurs() {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['Nom complet', 'Rôle', 'Téléphone', 'Zone', 'Nom de la feuille Excel', 'Identifiant'],
    ['Moussa DIOP', 'Agent de promotion', '771234567', 'Pout', 'MOUSSA DIOP', ''],
    ['Awa NDIAYE', 'Agent de bureau', '781234567', 'Thiès Nord', '', ''],
    ['Fatou SECK', 'TSI', '761234567', '', '', ''],
    ['Oumy TRAORE', 'Distribution', '', 'Service Régional', '', 'oumy.traore'],
  ]);
  ws['!cols'] = [{ wch: 24 }, { wch: 20 }, { wch: 13 }, { wch: 18 }, { wch: 26 }, { wch: 16 }];
  XLSX.utils.book_append_sheet(wb, ws, 'Utilisateurs');
  const aide = XLSX.utils.aoa_to_sheet([['Rôles possibles'], ...ROLES_IMPORT.map((r) => [r]), [''],
    ['Identifiant : facultatif (sinon prénom.nom).'], ['Mot de passe : « ' + MDP_DEFAUT + ' » pour tous, à changer à la première connexion.'],
    ['Nom de la feuille Excel : nom de la feuille de l\'agent dans le fichier de production (facultatif si identique au nom complet).']]);
  aide['!cols'] = [{ wch: 90 }];
  XLSX.utils.book_append_sheet(wb, aide, 'Aide');
  XLSX.writeFile(wb, 'modele_utilisateurs_SEN-CSU.xlsx');
}
function lireFichierUtilisateurs(wb) {
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, { defval: '', raw: false });
  const col = (r, ...noms) => { const k = Object.keys(r).find((x) => noms.includes(norm(x))); return k ? String(r[k]).trim() : ''; };
  return rows.map((r) => {
    let nom = col(r, 'nom complet', 'prenom et nom', 'nom et prenom', 'prenom nom', 'agent', 'utilisateur');
    if (!nom) nom = [col(r, 'prenom', 'prenoms'), col(r, 'nom')].filter(Boolean).join(' ');
    return { nom_complet: nom, role: roleTexte(col(r, 'role', 'profil', 'fonction', 'poste')) || col(r, 'role', 'profil', 'fonction', 'poste'),
      telephone: col(r, 'telephone', 'tel', 'contact', 'portable'), zone: col(r, 'zone', 'commune', 'localite', 'secteur'),
      nom_feuille: col(r, 'nom de la feuille excel', 'nom de la feuille', 'feuille', 'nom feuille'), login: col(r, 'identifiant', 'login') };
  }).filter((l) => l.nom_complet || l.role);
}

function importerUtilisateurs(apresImport) {
  let lignes = [];
  const m = modal({
    title: 'Importer des utilisateurs', wide: true, onMount: (mm) => $('.modal', mm.el).classList.add('xl'),
    body: `<div class="grid g2">
        <div class="card" style="margin:0"><h3>1. Depuis un fichier Excel</h3><p class="muted small">Une ligne par personne : nom complet, rôle, téléphone, zone, nom de la feuille Excel (agents).</p>
          <div class="btn-row"><button class="btn" id="iu-modele">${ic('download', 18)}<span>Télécharger le modèle</span></button>
          <label class="btn primary">${ic('upload', 18)}<span>Choisir le fichier</span><input type="file" id="iu-file" accept=".xlsx,.xls,.csv" hidden></label></div></div>
        <div class="card" style="margin:0"><h3>2. Depuis les cartes importées</h3><p class="muted small">Agents trouvés dans le fichier de production (colonnes « Saisie par ») dont les feuilles n'ont pas encore de compte.</p>
          <button class="btn" id="iu-sug">Proposer ces agents</button></div></div>
      <div id="iu-prev" style="margin-top:14px"></div>`,
    foot: '<button class="btn" data-close>Fermer</button><button class="btn primary" id="iu-go" disabled>Créer les comptes</button>',
  });
  const prev = $('#iu-prev', m.el), go = $('#iu-go', m.el);
  const valide = (l) => {
    if (!l.nom_complet) return 'Nom manquant';
    if (!ROLES_IMPORT.includes(l.role)) return 'Rôle à choisir';
    const t = String(l.telephone || '').replace(/\D/g, '');
    if (t && t.slice(-9).length !== 9) return 'Téléphone invalide';
    return '';
  };
  const afficher = () => {
    const ok = lignes.filter((l) => l.garder && !valide(l)).length;
    prev.innerHTML = lignes.length ? `<h3>${lignes.length} personne(s) – ${ok} prête(s) à créer</h3>
      <div class="alert info small">Mot de passe de tous les comptes : <b>${esc(MDP_DEFAUT)}</b>, à changer à la première connexion. Corrigez directement dans le tableau si besoin.</div>
      <div class="table-wrap iu-table"><table><thead><tr><th class="cb"></th><th>Nom complet</th><th>Rôle</th><th>Téléphone</th><th>Zone</th><th>Feuille Excel</th><th>Identifiant</th><th>État</th></tr></thead><tbody>
      ${lignes.map((l, i) => { const e = valide(l); return `<tr data-i="${i}" class="${l.garder && !e ? 'selected' : ''}">
        <td class="cb"><input type="checkbox" data-f="garder" ${l.garder ? 'checked' : ''} aria-label="Créer"></td>
        <td data-label="Nom complet"><input type="text" data-f="nom_complet" value="${esc(l.nom_complet)}"></td>
        <td data-label="Rôle"><select data-f="role">${opts(ROLES_IMPORT, l.role, '— choisir —')}</select></td>
        <td data-label="Téléphone"><input type="tel" data-f="telephone" value="${esc(l.telephone)}" style="min-width:110px"></td>
        <td data-label="Zone"><input type="text" data-f="zone" value="${esc(l.zone)}"></td>
        <td data-label="Feuille Excel"><input type="text" data-f="nom_feuille" value="${esc(l.nom_feuille)}" ${l.role.startsWith('Agent') ? '' : 'disabled'}></td>
        <td data-label="Identifiant"><input type="text" data-f="login" value="${esc(l.login)}" placeholder="automatique"></td>
        <td data-label="État">${e ? `<span class="badge rouge">${esc(e)}</span>` : l.cartes ? `<span class="badge vert">${nf(l.cartes)} carte(s)</span>` : '<span class="badge vert">OK</span>'}</td></tr>`; }).join('')}
      </tbody></table></div>` : '';
    go.disabled = !ok; go.textContent = ok ? `Créer ${ok} compte(s)` : 'Créer les comptes';
  };
  prev.addEventListener('change', (e) => {
    const tr = e.target.closest('tr[data-i]'); if (!tr) return;
    const l = lignes[+tr.dataset.i]; const f = e.target.dataset.f;
    l[f] = e.target.type === 'checkbox' ? e.target.checked : e.target.value.trim();
    if (f === 'role' && !l.role.startsWith('Agent')) l.nom_feuille = '';
    afficher();
  });
  $('#iu-modele', m.el).onclick = telechargerModeleUtilisateurs;
  $('#iu-file', m.el).onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const nouvelles = lireFichierUtilisateurs(XLSX.read(await f.arrayBuffer()));
      if (!nouvelles.length) throw new Error('Aucune ligne reconnue : utilisez le modèle (colonnes « Nom complet » et « Rôle »).');
      lignes = lignes.concat(nouvelles.map((l) => ({ ...l, garder: true })));
      afficher();
    } catch (err) { toast(err.message, 'err'); }
    e.target.value = '';
  };
  $('#iu-sug', m.el).onclick = (e) => run(e.target, async () => {
    const s = await api('utilisateurs.suggestions');
    if (!s.length) { toast('Toutes les feuilles des cartes importées ont déjà un compte.', ''); return; }
    const deja = new Set(lignes.map((l) => norm(l.nom_feuille)));
    lignes = lignes.concat(s.filter((x) => !deja.has(norm(x.nom_feuille))).map((x) => ({ nom_complet: x.nom_complet, role: x.role, telephone: x.telephone, zone: '', nom_feuille: x.nom_feuille, login: '', cartes: x.cartes, garder: true })));
    afficher();
  });
  go.onclick = (e) => run(e.target, async () => {
    const envoi = lignes.filter((l) => l.garder && !valide(l)).map(({ nom_complet, role, telephone, zone, nom_feuille, login }) => ({ nom_complet, role, telephone, zone, nom_feuille, login }));
    const r = await api('utilisateurs.importer', { lignes: envoi });
    const ok = r.resultats.filter((x) => x.ok), ko = r.resultats.filter((x) => !x.ok);
    $('.modal-body', m.el).innerHTML = `<div class="alert ok"><b>${r.crees}</b> compte(s) créé(s)${r.cartes_rattachees ? `, <b>${nf(r.cartes_rattachees)}</b> carte(s) rattachée(s) aux nouveaux agents` : ''}${r.reclamations_reparties ? `, ${r.reclamations_reparties} réclamation(s) réparties aux nouveaux TSI` : ''}.</div>
      ${ko.length ? `<div class="alert err"><b>${ko.length} refusé(s) :</b><br>${ko.map((x) => `${esc(x.nom_complet || 'Ligne ' + x.ligne)} : ${esc(x.erreur)}`).join('<br>')}</div>` : ''}
      ${ok.some((x) => x.avertissement) ? `<div class="alert warn small">${ok.filter((x) => x.avertissement).map((x) => `${esc(x.nom_complet)} : ${esc(x.avertissement)}`).join('<br>')}</div>` : ''}
      <p>Mot de passe provisoire : <b>${esc(MDP_DEFAUT)}</b>. Chacun devra le changer à sa première connexion.</p>
      <button class="btn primary" id="iu-liste">${ic('download', 18)}<span>Télécharger la liste des comptes (identifiants)</span></button>`;
    $('#iu-liste', m.el).onclick = () => exporterXlsx('comptes_crees_SEN-CSU.xlsx', ok.map((x) => ({
      'Nom complet': x.nom_complet, Identifiant: x.login, 'Mot de passe provisoire': x.mot_de_passe,
      Rôle: x.role === 'AGENT' ? (x.type_agent === 'BUREAU' ? 'Agent de bureau' : 'Agent de promotion') : (LIB.role[x.role] || x.role), 'Cartes rattachées': x.cartes_rattachees || 0 })), 'Comptes');
    go.remove();
    if (apresImport) apresImport();
  });
}

/* ---------- Utilisateurs ---------- */
VIEWS.utilisateurs = async (el) => {
  let users = await api('utilisateurs.liste');
  if (!el.isConnected) return; // page quittée pendant le chargement
  el.innerHTML = `<div class="page-head"><div><h1>Utilisateurs</h1><div class="muted">Pour un agent, le « nom de la feuille Excel » doit être identique au nom de sa feuille dans le fichier de production.</div></div>
    <div class="btn-row"><button class="btn" id="imp-users">${ic('upload', 18)}<span>Importer des utilisateurs</span></button><button class="btn primary" id="new">+ Nouvel utilisateur</button></div></div><div class="card" id="tbl"></div>`;
  const t = dataTable($('#tbl'), {
    rows: users, searchKeys: ['nom_complet', 'login', 'nom_feuille', 'zone', 'role'],
    columns: [{ key: 'nom_complet', label: 'Nom' }, { key: 'login', label: 'Identifiant' },
      { label: 'Rôle', render: (u) => esc(u.role === 'AGENT' ? LIB.typeAgent[u.type_agent] || 'Agent' : LIB.role[u.role]) },
      { key: 'nom_feuille', label: 'Feuille Excel' }, { key: 'zone', label: 'Zone' }, { key: 'telephone', label: 'Téléphone' },
      { label: 'Actif', render: (u) => (u.actif === 'OUI' ? '<span class="badge vert">Oui</span>' : '<span class="badge rouge">Non</span>') + (u.role === 'TSI' && u.indisponible === 'OUI' ? ' <span class="badge orange">Indisponible</span>' : '') + (u.doit_changer_mdp === 'OUI' ? ' <span class="badge orange" title="Mot de passe provisoire non encore changé">Mdp provisoire</span>' : '') },
      { label: '', render: (u) => `<button class="btn sm" data-reset="${esc(u.id)}" title="Remettre le mot de passe à « ${esc(MDP_DEFAUT)} »">🔑 Réinitialiser</button>` }],
    onRowClick: (u) => formUser(u),
  });
  $('#new').onclick = () => formUser(null);
  $('#imp-users').onclick = () => importerUtilisateurs(async () => { users = await api('utilisateurs.liste'); t.setRows(users); });
  $('#tbl').addEventListener('click', (e) => { const b = e.target.closest('[data-reset]'); if (b) reinitialiser(users.find((x) => x.id === b.dataset.reset)); });
  async function reinitialiser(u) {
    if (!(await confirmer(`Réinitialiser le mot de passe de <b>${esc(u.nom_complet)}</b> (${esc(u.login)}) ? Il deviendra « <b>${esc(MDP_DEFAUT)}</b> » et devra être changé à la prochaine connexion.`, 'Réinitialiser'))) return;
    try {
      const r = await api('utilisateurs.reinitialiserMdp', { id: u.id });
      modal({ title: 'Mot de passe réinitialisé', body: `<div class="alert ok">Communiquez à <b>${esc(u.nom_complet)}</b> : identifiant <b>${esc(r.login)}</b>, mot de passe <b>${esc(r.mot_de_passe)}</b>.</div><p>Il devra choisir un nouveau mot de passe à sa prochaine connexion.</p>`, foot: '<button class="btn primary" data-close>OK</button>' });
      users = await api('utilisateurs.liste'); t.setRows(users);
    } catch (e) { toast(e.message, 'err'); }
  }
  function formUser(u) {
    const v = u || { role: 'AGENT', type_agent: 'PROMOTION', actif: 'OUI' };
    const m = modal({
      title: u ? 'Modifier ' + u.nom_complet : 'Nouvel utilisateur',
      body: `<div class="grid g2">
        <div class="field"><label>Nom complet <span class="req">*</span></label><input type="text" id="u-nom" value="${esc(v.nom_complet)}"></div>
        <div class="field"><label>Identifiant de connexion <span class="req">*</span></label><input type="text" id="u-login" value="${esc(v.login)}"></div>
        <div class="field"><label>Rôle</label><select id="u-role">${Object.entries(LIB.role).map(([k, l]) => `<option value="${k}" ${k === v.role ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div class="field" data-agent><label>Type d'agent</label><select id="u-type">${Object.entries(LIB.typeAgent).map(([k, l]) => `<option value="${k}" ${k === v.type_agent ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div class="field" data-agent><label>Nom de la feuille Excel</label><input type="text" id="u-feuille" value="${esc(v.nom_feuille)}" placeholder="ex. Moussa DIOP"></div>
        <div class="field"><label>Zone / commune</label><input type="text" id="u-zone" value="${esc(v.zone)}"></div>
        <div class="field"><label>Téléphone</label><input type="tel" id="u-tel" value="${esc(v.telephone)}"></div>
        ${u ? '' : `<div class="field"><label>Mot de passe provisoire</label><input type="text" id="u-pw" autocomplete="new-password" placeholder="par défaut : ${esc(MDP_DEFAUT)}"></div>`}
        ${u && u.role === 'TSI' ? `<div class="field"><label>Disponibilité (TSI)</label><select id="u-indispo"><option value="" ${u.indisponible !== 'OUI' ? 'selected' : ''}>Disponible</option><option value="OUI" ${u.indisponible === 'OUI' ? 'selected' : ''}>Indisponible</option></select></div>` : ''}
        ${u ? `<div class="field"><label>Compte</label><select id="u-actif"><option value="OUI" ${v.actif === 'OUI' ? 'selected' : ''}>Actif</option><option value="" ${v.actif !== 'OUI' ? 'selected' : ''}>Désactivé</option></select></div>` : ''}
        </div>${u ? `<div class="card" style="padding:12px;margin:0 0 12px"><div class="btn-row" style="justify-content:space-between"><span>Mot de passe oublié ? Il sera remis à « <b>${esc(MDP_DEFAUT)}</b> ».</span>
          <button type="button" class="btn danger" id="u-reset">🔑 Réinitialiser le mot de passe</button></div></div>` : ''}<div class="alert info small">L'utilisateur devra changer son mot de passe à la première connexion.${u && u.role === 'TSI' ? ' Désactiver un TSI répartit ses réclamations ouvertes entre les autres TSI.' : ''}</div>`,
      foot: '<button class="btn" data-close>Annuler</button><button class="btn primary" id="u-ok">Enregistrer</button>',
    });
    const toggle = () => $$('[data-agent]', m.el).forEach((x) => { x.style.display = $('#u-role', m.el).value === 'AGENT' ? '' : 'none'; });
    $('#u-role', m.el).onchange = toggle; toggle();
    if ($('#u-reset', m.el)) $('#u-reset', m.el).onclick = async () => { m.close(); reinitialiser(u); };
    $('#u-ok', m.el).onclick = (e) => run(e.target, async () => {
      const p = { nom_complet: $('#u-nom', m.el).value.trim(), login: $('#u-login', m.el).value.trim(), role: $('#u-role', m.el).value,
        type_agent: $('#u-type', m.el).value, nom_feuille: $('#u-feuille', m.el).value.trim(), zone: $('#u-zone', m.el).value.trim(),
        telephone: $('#u-tel', m.el).value.trim(), mot_de_passe: u ? '' : $('#u-pw', m.el).value.trim() };
      let r;
      if (u) { p.id = u.id; p.actif = $('#u-actif', m.el).value; if ($('#u-indispo', m.el)) p.indisponible = $('#u-indispo', m.el).value; delete p.mot_de_passe; r = await api('utilisateurs.modifier', p); }
      else r = await api('utilisateurs.creer', p);
      m.close();
      toast('Utilisateur enregistré.' + (r.cartes_rattachees ? ` ${r.cartes_rattachees} carte(s) rattachée(s).` : '') + (r.reclamations_reparties ? ` ${r.reclamations_reparties} réclamation(s) réparties.` : ''), 'ok');
      users = await api('utilisateurs.liste'); t.setRows(users);
    });
  }
};

VIEWS.historique = async (el) => {
  const rows = await api('historique.liste');
  if (!el.isConnected) return; // page quittée pendant le chargement
  el.innerHTML = '<div class="page-head"><h1>Journal d\'activité</h1><span class="muted">300 dernières actions</span></div><div class="card" id="tbl"></div>';
  dataTable($('#tbl'), { rows, columns: [{ label: 'Date', render: (r) => fmtDate(r.date, 1) }, { key: 'utilisateur_nom', label: 'Utilisateur' },
    { key: 'action', label: 'Action' }, { key: 'cible', label: 'Cible' }, { key: 'details', label: 'Détails' }] });
};

/* ===================== Installation comme application ===================== */
const estInstallee = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
const estIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); S.installEvt = e; majBoutonsInstall(); });
window.addEventListener('appinstalled', () => { S.installEvt = null; majBoutonsInstall(); toast('Application installée : retrouvez-la sur votre écran d\'accueil.', 'ok'); });
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
function majBoutonsInstall() { $$('.install-btn').forEach((b) => { b.style.display = estInstallee() ? 'none' : ''; }); }

async function installerApplication() {
  if (S.installEvt) {
    S.installEvt.prompt();
    const choix = await S.installEvt.userChoice.catch(() => ({}));
    if (choix.outcome === 'accepted') S.installEvt = null;
    majBoutonsInstall();
    return;
  }
  const etapes = estIOS()
    ? `<ol class="steps"><li>Ouvrez ce site dans <b>Safari</b>.</li><li>Touchez le bouton <b>Partager</b> <span class="kbd">⬆︎</span> en bas de l'écran.</li>
        <li>Choisissez <b>« Sur l'écran d'accueil »</b>, puis <b>Ajouter</b>.</li></ol>`
    : `<ol class="steps"><li><b>Téléphone Android (Chrome)</b> : touchez le menu <span class="kbd">⋮</span> en haut à droite, puis <b>« Installer l'application »</b> ou <b>« Ajouter à l'écran d'accueil »</b>.</li>
        <li><b>Ordinateur (Chrome ou Edge)</b> : cliquez sur l'icône d'installation <span class="kbd">⊕</span> à droite de la barre d'adresse, ou menu <span class="kbd">⋮</span> > <b>« Installer SEN-CSU Cartes »</b>.</li></ol>`;
  modal({ title: 'Installer l\'application SEN-CSU Cartes',
    body: `<div style="display:flex;gap:14px;align-items:center;margin-bottom:12px"><img src="img/icon-192.png" alt="" style="width:64px;height:64px;border-radius:14px;box-shadow:var(--ombre)">
      <div>L'application s'ouvrira en plein écran depuis une icône sur votre écran d'accueil, comme une application classique.</div></div>${etapes}`,
    foot: '<button class="btn primary" data-close>J\'ai compris</button>' });
}

/* ===================== Démarrage ===================== */
function start() {
  if (!S.token || !S.user) return renderLogin();
  renderShell();
  route();
  chargerNotifs();
  clearInterval(S.poll);
  S.poll = setInterval(() => { if (!document.hidden) chargerNotifs(); }, 45000);
  if (S.user.doit_changer_mdp === 'OUI') changerMotDePasse(true);
  // rafraîchir le profil (rôle modifié, compte désactivé…)
  api('auth.moi').then((u) => { S.user = u; localStorage.setItem('cmu_user', JSON.stringify(u)); }).catch(() => {});
}
/* ===================== Enrôlements (saisie légère, hors connexion possible) ===================== */
const TYPES_ENR = {
  FAMILLE: ['Individuel / familial', 'Un adhérent seul, ou un adhérent et ses personnes à charge.'],
  RAJOUT: ['Rajout', 'Rattacher une ou des personnes à charge à un adhérent existant.'],
  GROUPE: ['Groupe', 'Plusieurs adhésions enrôlées ensemble au même lieu.'],
};
const LIB_ENR = { EN_ATTENTE: ['En attente de production', 'jaune'], PARTIEL: ['Produit en partie', 'bleu'], PRODUIT: ['Produit', 'vert'] };
const LIB_PERS = { EN_ATTENTE: ['À produire', 'jaune'], PRODUITE: ['Carte produite', 'vert'] };

/* ---------- File d'attente hors connexion (IndexedDB) ---------- */
const FileEnr = (() => {
  let dbp = null;
  const db = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('sen-csu', 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('enrolements')) r.result.createObjectStore('enrolements', { keyPath: 'client_id' }); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = async (mode, fn) => {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction('enrolements', mode); const req = fn(t.objectStore('enrolements'));
      t.oncomplete = () => res(req ? req.result : undefined); t.onerror = () => rej(t.error);
    });
  };
  return {
    put: (x) => tx('readwrite', (s) => s.put(x)),
    del: (id) => tx('readwrite', (s) => s.delete(id)),
    get: (id) => tx('readonly', (s) => s.get(id)),
    async mes() { try { return ((await tx('readonly', (s) => s.getAll())) || []).filter((x) => S.user && x.agent_id === S.user.id); } catch (e) { return []; } },
  };
})();

let syncEnr = false;
/** Envoie les enrôlements en attente : images d'abord (une par une), puis le dossier. Les erreurs de saisie restent dans la file. */
async function synchroniserEnrolements(manuel = false) {
  if (syncEnr || !S.user || S.user.role !== 'AGENT' || !navigator.onLine) return { envoyes: 0 };
  syncEnr = true;
  let envoyes = 0, erreurs = 0;
  try {
    const items = (await FileEnr.mes()).filter((x) => manuel || x.etat !== 'ERREUR').sort((a, b) => String(a.date_saisie).localeCompare(b.date_saisie));
    for (const it of items) {
      try {
        it.etat = 'ENVOI'; await FileEnr.put(it); majBadgeFile();
        for (const k of Object.keys(it.images)) {
          const im = it.images[k];
          if (!im.id) { im.id = (await api('photos.televerser', { base64: im.base64 || String(im.preview).split(',')[1], mime: 'image/jpeg' })).id; await FileEnr.put(it); }
        }
        const idDe = (k) => (k && it.images[k] ? it.images[k].id : '');
        const payload = {
          client_id: it.client_id, type: it.type, lieu: it.lieu, groupe_id: it.groupe_id || '', date_saisie: it.date_saisie,
          dossiers: it.dossiers.map((d) => ({ adherent: d.adherent, recu_id: idDe(d.recu), personnes: d.personnes.map((p) => ({ ...p, photo: undefined, photo_id: p.photo_id || idDe(p.photo) })) })),
        };
        if (it.modifier) await api('enrolements.modifier', { id: it.modifier, dossier: payload.dossiers[0] });
        else await api('enrolements.creer', payload);
        await FileEnr.del(it.client_id); envoyes++;
      } catch (e) {
        if (e.reseau) { it.etat = 'ATTENTE'; await FileEnr.put(it); break; }
        it.etat = 'ERREUR'; it.erreur = e.message; await FileEnr.put(it); erreurs++;
      }
    }
  } finally { syncEnr = false; majBadgeFile(); }
  if (envoyes) { toast(`${envoyes} enrôlement(s) envoyé(s) au serveur.`, 'ok'); chargerMesGroupesEnr(); }
  if (erreurs) toast(`${erreurs} enrôlement(s) refusé(s) : corrigez-les dans « Mes enrôlements ».`, 'err');
  if ((envoyes || erreurs) && /^#\/mes-enrolements/.test(location.hash)) route();
  return { envoyes, erreurs };
}
async function majBadgeFile() {
  const n = (await FileEnr.mes()).length;
  $$('[data-file-enr]').forEach((e) => { e.textContent = n || ''; e.hidden = !n; });
}
window.addEventListener('online', () => setTimeout(() => synchroniserEnrolements(), 1500));
setInterval(() => synchroniserEnrolements(), 90000);
setTimeout(() => { majBadgeFile(); synchroniserEnrolements(); }, 4000);

/** Prépare la lecture de CNI hors connexion (télécharge une fois le module, gardé en cache par l'application). */
function prechargerOcr() {
  if (!navigator.onLine || window.__ocrPrecharge || !window.OcrCni) return;
  window.__ocrPrecharge = true;
  const CDN = (window.CMU_CONFIG && window.CMU_CONFIG.OCR_CDN) || 'https://cdn.jsdelivr.net/npm/';
  ['tesseract.js@5.1.1/dist/tesseract.min.js', 'tesseract.js@5.1.1/dist/worker.min.js', 'tesseract.js-core@5.1.1/tesseract-core-simd-lstm.wasm.js',
    'tesseract.js-core@5.1.1/tesseract-core-lstm.wasm.js', '@tesseract.js-data/fra/4.0.0_best_int/fra.traineddata.gz']
    .forEach((u) => fetch(CDN + u, { mode: 'cors' }).catch(() => {}));
}

/* ---------- Groupes de l'agent (pour continuer un groupe sur plusieurs jours, même hors connexion) ---------- */
function mesGroupesEnr() {
  try { const c = JSON.parse(localStorage.getItem('cmu_grp_' + S.user.id) || '[]'); return c.filter((g) => (Date.now() - new Date(g.fin)) / 86400000 <= 60); } catch (e) { return []; }
}
async function chargerMesGroupesEnr() {
  if (!navigator.onLine || !S.user || S.user.role !== 'AGENT') return;
  try { const g = await api('enrolements.groupes', {}); localStorage.setItem('cmu_grp_' + S.user.id, JSON.stringify(g.map((x) => ({ id: x.id, lieu: x.lieu, debut: x.debut, fin: x.fin, adhesions: x.adhesions })))); } catch (e) { /* hors connexion */ }
}

/* ---------- Saisie ---------- */
const nouvelIdClient = () => 'e' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

VIEWS.enrolement = async (el, param) => {
  // param : « q:<client_id> » (reprendre un enrôlement de la file) ou « <id> » (modifier un enrôlement envoyé)
  let type = '', modifier = '', fileId = '', initial = null;
  const images = {}; // clé -> { base64, preview } (nouvelle image) ou { id, preview } (image déjà envoyée)
  const cniF = {}; // clé de personne -> { recto, verso } pour la lecture de CNI
  if (param && param.startsWith('q:')) {
    const it = await FileEnr.get(param.slice(2));
    if (it) { initial = it; type = it.type; fileId = it.client_id; modifier = it.modifier || ''; Object.assign(images, it.images); }
  } else if (param) {
    const liste = await api('enrolements.liste', {});
    const d = liste.find((x) => x.id === param);
    if (!d) throw new Error('Enrôlement introuvable.');
    if (d.personnes.some((p) => p.statut === 'PRODUITE')) throw new Error('Cet enrôlement a déjà une carte produite : il ne peut plus être modifié.');
    modifier = d.id; type = d.type;
    images.recu_0 = { id: d.recu_id };
    initial = { type: d.type, lieu: d.lieu, dossiers: [{ adherent: d.adherent_code ? { code: d.adherent_code } : null, recu: 'recu_0',
      personnes: d.personnes.map((p, i) => { images['ph_0_' + i] = { id: p.photo_id }; return { ...p, photo: 'ph_0_' + i }; }) }] };
    api('enrolements.images', { ids: Object.values(images).map((x) => x.id) }).then((r) => {
      Object.values(images).forEach((x) => { if (r[x.id]) x.preview = r[x.id]; });
      $$('[data-enr-photo]', el).forEach((inp) => { const im = images[inp.dataset.enrPhoto]; if (im && im.preview) apercu(inp.dataset.enrPhoto, im.preview, 'enregistrée'); });
    }).catch(() => {});
  }
  if (!el.isConnected) return;
  prechargerOcr();
  // groupes de l'agent (« continuer un groupe ») : on attend au plus 4 s, sinon on garde la liste en mémoire
  await Promise.race([chargerMesGroupesEnr(), new Promise((r) => setTimeout(r, 4000))]);
  if (!el.isConnected) return;
  const titre = modifier ? 'Modifier l\'enrôlement' : fileId ? 'Reprendre l\'enrôlement' : 'Nouvel enrôlement';
  el.innerHTML = `<div class="page-head"><div><h1>${titre}</h1><div class="muted">Saisie de suivi : l'enrôlement officiel se fait toujours sur la plateforme habituelle. ${navigator.onLine ? '' : '<b>Hors connexion</b> : l\'enrôlement sera envoyé automatiquement au retour du réseau.'}</div></div>
    <a class="btn" href="#/mes-enrolements">${ic('list', 18)}<span>Mes enrôlements</span> <span class="badge jaune" data-file-enr hidden></span></a></div>
    ${modifier || fileId ? '' : `<div class="choices">${Object.entries(TYPES_ENR).map(([k, [l, d]]) => `<button type="button" class="choice" data-type="${k}"><b>${l}</b><span>${d}</span></button>`).join('')}</div>`}
    <div id="enr-form"></div>`;
  majBadgeFile();

  const personneHtml = (dk, pi, estAdh, p = {}) => {
    const k = `${dk}_${pi}`;
    return `<div class="person ${estAdh ? 'adh' : 'pac'}" data-pers="${k}" ${p.id ? `data-id="${esc(p.id)}"` : ''}>
      <div class="person-head"><b data-num>${estAdh ? 'Adhérent' : 'Personne à charge'}</b>${estAdh ? '' : `<button type="button" class="btn sm" data-del-pers="${k}">${ic('close', 16)}<span>Retirer</span></button>`}</div>
      <section class="sous-bloc"><h4>${ic('scan', 16)} CNI (facultatif) : lecture automatique</h4>
        <div class="ptiles">${photoInput(`cni_${k}_recto`, 'Recto de la CNI', false, 'doc')}${photoInput(`cni_${k}_verso`, 'Verso de la CNI', false, 'doc')}</div>
        <div class="ocr-etat" data-ocr="${k}" hidden></div></section>
      <section class="sous-bloc"><h4>${ic('users', 16)} Identité</h4><div class="grid g3">
        ${estAdh ? '' : `<div class="field"><label>Lien avec l'adhérent <span class="req">*</span></label><select name="lien">${opts(REF.liens.filter((l) => l !== 'Lui même'), p.lien || '', '—')}</select></div>`}
        <div class="field"><label>Prénom(s) <span class="req">*</span></label><input type="text" name="prenom" value="${esc(p.prenom || '')}" autocomplete="off" style="text-transform:uppercase"></div>
        <div class="field"><label>Nom <span class="req">*</span></label><input type="text" name="nom" value="${esc(p.nom || '')}" autocomplete="off" style="text-transform:uppercase"></div>
        <div class="field"><label>Sexe <span class="req">*</span></label><select name="sexe">${opts(REF.sexes, p.sexe || '', '—')}</select></div>
        <div class="field"><label>Date de naissance <span class="req">*</span></label><input type="date" name="date_naissance" value="${esc(p.date_naissance || '')}" max="${today()}"></div>
        <div class="field"><label>Téléphone</label><input type="tel" name="telephone" inputmode="numeric" maxlength="9" placeholder="771234567" value="${esc(p.telephone || '')}"></div>
        <div class="field"><label>N° CNI (NIN) ou n° d'extrait</label><input type="text" name="nin" value="${esc(p.nin || '')}" autocomplete="off" inputmode="numeric"></div></div>
        <div data-doublon></div></section>
      <section class="sous-bloc"><h4>${ic('camera', 16)} Photo de profil <span class="req">*</span></h4>
        <div class="ptiles">${photoInputEnr(`ph_${k}`, 'Photo du visage', true, 'portrait')}</div></section></div>`;
  };
  // tuile photo dont l'image est gardée dans « images » (pour la file hors connexion)
  const photoInputEnr = (key, label, requis, cls) => photoInput(key, label, requis, cls).replace('data-photo=', 'data-enr-photo=');

  const dossierHtml = (di, d = {}) => {
    const dk = `d${di}`;
    const pers = d.personnes && d.personnes.length ? d.personnes : (type === 'RAJOUT' ? [{}] : [{}]);
    return `<div class="card enr-dossier" data-dos="${dk}">
      ${type === 'GROUPE' ? `<div class="page-head" style="margin-bottom:6px"><h2 style="margin:0" data-dos-num>Adhésion</h2><button type="button" class="btn sm" data-del-dos="${dk}">${ic('close', 16)}<span>Retirer l'adhésion</span></button></div>` : ''}
      ${type === 'RAJOUT' ? `<div class="sous-bloc rajout"><h4>${ic('search', 16)} Adhérent existant</h4>
        <div class="grid g3"><div class="field"><label>Code d'immatriculation</label><input type="text" name="adh_code" value="${esc((d.adherent && d.adherent.code) || '')}" style="text-transform:uppercase" autocomplete="off"></div>
        <div class="field"><label>ou n° CNI de l'adhérent</label><input type="text" name="adh_nin" value="${esc((d.adherent && d.adherent.nin) || '')}" inputmode="numeric" autocomplete="off"></div>
        <div class="field" style="align-self:flex-end"><button type="button" class="btn" data-chercher="${dk}">${ic('search', 18)}<span>Rechercher l'adhérent</span></button></div></div>
        <div data-adh-res></div></div>` : ''}
      <div data-pers-liste>${pers.map((p, pi) => personneHtml(dk, pi, type !== 'RAJOUT' && pi === 0, p)).join('')}</div>
      <button type="button" class="btn add-b" data-add-pers="${dk}">${ic('plus', 18)}<span>Ajouter une personne à charge</span></button>
      <div class="sous-bloc"><h4>${ic('file', 16)} Reçu de paiement <span class="req">*</span></h4><div class="ptiles">${photoInputEnr(`recu_${dk}`, 'Photo ou PDF du reçu', true, 'doc')}</div></div></div>`;
  };

  const renderForm = () => {
    $$('.choice', el).forEach((c) => c.classList.toggle('active', c.dataset.type === type));
    const dossiers = initial ? initial.dossiers : [{}];
    $('#enr-form').innerHTML = `<form id="ef" class="form-etapes" novalidate>
      ${type === 'GROUPE' ? `<div class="card"><h2>Groupe</h2>
        ${modifier ? `<p class="muted">Groupe : <b>${esc((initial && initial.lieu) || '')}</b></p>` : `<div class="seg" id="grp-mode"><button type="button" class="${initial && initial.groupe_id ? '' : 'on'}" data-gm="nouveau">Nouveau groupe</button><button type="button" class="${initial && initial.groupe_id ? 'on' : ''}" data-gm="continuer">Continuer un groupe déjà commencé</button></div>
        <div id="grp-nouveau" ${initial && initial.groupe_id ? 'hidden' : ''}><div class="field"><label>Lieu de l'enrôlement <span class="req">*</span></label><input type="text" name="lieu" value="${esc((initial && !initial.groupe_id && initial.lieu) || '')}" placeholder="ex. Quartier Tefess, Mbour" style="text-transform:uppercase"></div></div>
        <div id="grp-continuer" ${initial && initial.groupe_id ? '' : 'hidden'}><p class="muted small" style="margin-top:0">Un enrôlement de groupe sur plusieurs jours : ajoutez les adhésions du jour au groupe ouvert les jours précédents. Les cartes du groupe seront retrouvées ensemble au moment du retrait.</p>
          <div class="field"><label>Groupe <span class="req">*</span></label><select name="groupe_id"><option value="">—</option>${mesGroupesEnr().map((g) => `<option value="${esc(g.id)}" ${initial && initial.groupe_id === g.id ? 'selected' : ''}>${esc(g.lieu)} – du ${fmtDate(g.debut)}${g.fin !== g.debut ? ' au ' + fmtDate(g.fin) : ''} · ${g.adhesions} adhésion(s)</option>`).join('')}</select></div>
          ${mesGroupesEnr().length ? '' : '<div class="alert info small">Aucun groupe ouvert ces 60 derniers jours (ou liste pas encore chargée : connectez-vous une fois au réseau).</div>'}</div>`}</div>` : ''}
      <div id="dossiers">${dossiers.map((d, i) => dossierHtml(i, d)).join('')}</div>
      ${type === 'GROUPE' && !modifier ? `<button type="button" class="btn add-b" id="add-dos" style="margin-bottom:16px">${ic('plus', 18)}<span>Ajouter une adhésion au groupe</span></button>` : ''}
      <div class="card"><div id="ef-err"></div><div class="btn-row"><button type="submit" class="btn primary big-action" id="ef-ok">${ic('check', 20)}<span>${modifier ? 'Enregistrer les modifications' : 'Valider l\'enrôlement'}</span></button>
        ${fileId ? '<button type="button" class="btn danger" id="ef-suppr">Supprimer de la file</button>' : ''}</div></div></form>`;
    // réaffiche les images déjà choisies (reprise depuis la file)
    if (initial) {
      initial.dossiers.forEach((d, di) => {
        const dk = `d${di}`;
        if (d.recu && images[d.recu]) { images[`recu_${dk}`] = images[d.recu]; if (images[d.recu].preview) apercu(`recu_${dk}`, images[d.recu].preview); }
        d.personnes.forEach((p, pi) => { if (p.photo && images[p.photo]) { images[`ph_${dk}_${pi}`] = images[p.photo]; if (images[p.photo].preview) apercu(`ph_${dk}_${pi}`, images[p.photo].preview); } });
      });
    }
    numeroter();
    brancher();
  };
  const numeroter = () => {
    $$('.enr-dossier', el).forEach((d, i) => { const n = $('[data-dos-num]', d); if (n) n.textContent = `Adhésion ${i + 1}`;
      let pac = 0; $$('.person', d).forEach((p) => { if (p.classList.contains('pac')) $('[data-num]', p).textContent = `Personne à charge ${++pac}`; }); });
  };
  function apercu(key, src, info) {
    const inp = $(`[data-enr-photo="${CSS.escape(key)}"]`, el); if (!inp) return;
    const t = inp.closest('.ptile'); const img = $('img', t); img.src = src; img.style.display = ''; t.classList.add('rempli');
    const i = $('[data-photo-info]', t); if (i) i.textContent = info || 'changer';
  }

  /* ----- lecture de CNI (remplit les champs vides de la personne) ----- */
  async function lireCniPersonne(k) {
    const f = cniF[k] || {}; const bloc = $(`[data-pers="${k}"]`, el); const z = $(`[data-ocr="${k}"]`, el);
    if (!bloc || !z || (!f.recto && !f.verso)) return;
    if (!window.OcrCni) { z.hidden = false; z.className = 'ocr-etat warn'; z.textContent = 'Lecture automatique indisponible : saisissez les informations.'; return; }
    z.hidden = false; z.className = 'ocr-etat en-cours';
    z.innerHTML = '<div class="ocr-ligne"><span data-t>Lecture de la carte…</span></div><div class="progress"><div data-p style="width:0"></div></div>';
    try {
      const r = await OcrCni.lire(f.recto, f.verso, ({ etape, pct }) => { const t = $('[data-t]', z), p = $('[data-p]', z); if (t) t.textContent = etape; if (p) p.style.width = pct + '%'; });
      const v = { prenom: r.prenom, nom: r.nom, sexe: r.sexe, date_naissance: r.date_naissance && r.date_naissance <= today() ? r.date_naissance : '', nin: r.nin || '' };
      const remplis = [];
      Object.entries(v).forEach(([n, val]) => {
        const i = $(`[name="${n}"]`, bloc);
        if (!val || !i || (i.value && !i.classList.contains('ocr'))) return;
        if (i.tagName === 'SELECT' && ![...i.options].some((o) => o.value === val)) return;
        i.value = val; i.classList.add('ocr'); remplis.push(n === 'nin' ? 'NIN' : n.replace('_', ' '));
      });
      z.className = 'ocr-etat ' + (remplis.length ? 'ok' : 'warn');
      z.innerHTML = remplis.length ? `<div class="ocr-ligne"><span><b>Carte lue</b> : ${remplis.join(', ')}. Vérifiez les champs surlignés.${!r.nin && !f.verso ? ' Le NIN se lit au verso.' : ''}</span></div>`
        : '<div class="ocr-ligne"><span>Rien n\'a pu être lu : reprenez la photo bien à plat ou saisissez les informations.</span></div>';
      verifierNin(bloc);
    } catch (e) { z.className = 'ocr-etat warn'; z.textContent = 'Lecture impossible : ' + e.message; }
  }
  /* ----- doublon de NIN (si en ligne) ----- */
  async function verifierNin(bloc) {
    const zone = $('[data-doublon]', bloc); const v = ($('[name=nin]', bloc).value || '').replace(/\D/g, '');
    if (!/^[12]\d{12,13}$/.test(v) || !navigator.onLine) { zone.innerHTML = ''; return; }
    try {
      const [r] = await api('reclamations.verifierPieces', { pieces: [v] });
      zone.innerHTML = r.cartes.length ? `<div class="alert warn small">Ce n° CNI a déjà une carte : ${r.cartes.map((c) => `<b>${esc(c.code_immatriculation)}</b> ${esc(c.nom_complet)} (${(LIB.carte[c.statut] || [c.statut])[0]})`).join(', ')}. Inutile de l'enrôler à nouveau.</div>` : '';
    } catch (e) { zone.innerHTML = ''; }
  }

  function brancher() {
    const f = $('#ef');
    f.addEventListener('change', async (e) => {
      if (e.target.classList.contains('ocr')) e.target.classList.remove('ocr');
      const enr = e.target.closest('[data-enr-photo]'), cni = e.target.closest('[data-photo]');
      const inp = enr || cni;
      if (!inp || !inp.files || !inp.files[0]) return;
      const key = enr ? enr.dataset.enrPhoto : cni.dataset.photo;
      const t = inp.closest('.ptile'); const info = $('[data-photo-info]', t);
      try {
        let fichier = inp.files[0];
        if (estPdf(fichier)) { info.textContent = 'Lecture du PDF…'; fichier = (await pdfEnImages(fichier, 1))[0]; }
        if (key.startsWith('cni_')) {
          info.textContent = 'Cadrage…';
          const c = await cadrerPiece(fichier, true);
          const p = await compresserImage(c.blob, 500, 0.7);
          const img = $('img', t); img.src = p.preview; img.style.display = ''; t.classList.add('rempli'); info.textContent = c.quad ? 'Cadrée' : 'Non cadrée';
          const m = key.match(/^cni_(.+)_(recto|verso)$/);
          (cniF[m[1]] = cniF[m[1]] || {})[m[2]] = c.blob;
          lireCniPersonne(m[1]);
          return;
        }
        if (key.startsWith('recu_')) { const c = await cadrerPiece(fichier, false); fichier = c.blob || fichier; }
        const p = await compresserImage(fichier, key.startsWith('ph_') ? 600 : 1400, key.startsWith('ph_') ? 0.72 : 0.7);
        images[key] = { preview: p.preview };
        apercu(key, p.preview, `${p.taille} Ko · changer`);
      } catch (err) { toast(err.message, 'err'); }
    });
    f.addEventListener('input', (e) => {
      if (e.target.classList.contains('ocr')) e.target.classList.remove('ocr');
      if (e.target.name === 'nin') { const b = e.target.closest('.person'); clearTimeout(b._t); b._t = setTimeout(() => verifierNin(b), 700); }
    });
    f.addEventListener('click', async (e) => {
      const add = e.target.closest('[data-add-pers]');
      if (add) {
        const d = $(`[data-dos="${add.dataset.addPers}"]`, el); const liste = $('[data-pers-liste]', d);
        const n = Math.max(-1, ...$$('.person', d).map((p) => Number(p.dataset.pers.split('_').pop()))) + 1;
        liste.insertAdjacentHTML('beforeend', personneHtml(add.dataset.addPers, n, false)); numeroter();
        liste.lastElementChild.scrollIntoView({ behavior: 'smooth', block: 'start' }); return;
      }
      const delP = e.target.closest('[data-del-pers]');
      if (delP) { e.preventDefault(); const b = $(`[data-pers="${delP.dataset.delPers}"]`, el); if (await confirmer('Retirer cette personne à charge ?')) { b.remove(); numeroter(); } return; }
      const delD = e.target.closest('[data-del-dos]');
      if (delD) { if ($$('.enr-dossier', el).length < 2) return toast('Un groupe compte au moins une adhésion.', 'err'); if (await confirmer('Retirer cette adhésion du groupe ?')) { $(`[data-dos="${delD.dataset.delDos}"]`, el).remove(); numeroter(); } return; }
      if (e.target.closest('#add-dos')) {
        const n = Math.max(...$$('.enr-dossier', el).map((d) => Number(d.dataset.dos.slice(1)))) + 1;
        $('#dossiers').insertAdjacentHTML('beforeend', dossierHtml(n)); numeroter(); $('#dossiers').lastElementChild.scrollIntoView({ behavior: 'smooth', block: 'start' }); return;
      }
      const ch = e.target.closest('[data-chercher]');
      if (ch) {
        const d = $(`[data-dos="${ch.dataset.chercher}"]`, el); const res = $('[data-adh-res]', d);
        const code = $('[name=adh_code]', d).value.trim(), nin = $('[name=adh_nin]', d).value.trim();
        if (!code && !nin) return toast('Saisissez le code d\'immatriculation ou le n° CNI de l\'adhérent.', 'err');
        if (!navigator.onLine) { res.innerHTML = '<div class="alert info small">Hors connexion : l\'adhérent sera vérifié à l\'envoi. S\'il est introuvable, l\'enrôlement sera refusé et restera à corriger.</div>'; return; }
        await run(ch, async () => {
          try { const a = await api('enrolements.chercherAdherent', { code, nin }); res.innerHTML = `<div class="alert ok small">Adhérent trouvé : <b>${esc(a.nom)}</b> – code ${esc(a.code)}${a.source === 'SUNUCSU' ? ' (base SEN-CSU)' : a.source === 'ENROLEMENT' ? ' (enrôlé, carte pas encore produite)' : ''}.</div>`; if (a.code) $('[name=adh_code]', d).value = a.code; }
          catch (err) { res.innerHTML = `<div class="alert err small">${esc(err.message)}</div>`; }
        });
        return;
      }
      if (e.target.closest('#ef-suppr')) { if (await confirmer('Supprimer cet enrôlement non envoyé ? Les informations saisies seront perdues.')) { await FileEnr.del(fileId); majBadgeFile(); location.hash = '#/mes-enrolements'; } }
    });
    f.onsubmit = async (e) => { e.preventDefault(); await valider(); };
    $$('#grp-mode button', el).forEach((b) => { b.onclick = () => {
      $$('#grp-mode button', el).forEach((x) => x.classList.toggle('on', x === b));
      $('#grp-nouveau', el).hidden = b.dataset.gm !== 'nouveau'; $('#grp-continuer', el).hidden = b.dataset.gm !== 'continuer';
    }; });
  }

  /* ----- lecture du formulaire + contrôles ----- */
  function lire() {
    const err = [];
    const continuer = type === 'GROUPE' && !modifier && $('#grp-mode .on') && $('#grp-mode .on').dataset.gm === 'continuer';
    const gid = continuer ? ($('#ef [name=groupe_id]') || {}).value || '' : '';
    const gChoisi = mesGroupesEnr().find((g) => g.id === gid);
    const it = { client_id: fileId || nouvelIdClient(), agent_id: S.user.id, type, groupe_id: gid, lieu: continuer ? (gChoisi ? gChoisi.lieu : '') : (($('#ef [name=lieu]') || {}).value || ''),
      date_saisie: new Date().toISOString(), modifier, images: {}, dossiers: [] };
    if (type === 'GROUPE' && !modifier && continuer && !gid) err.push('Choisissez le groupe à continuer.');
    if (type === 'GROUPE' && !modifier && !continuer && !it.lieu.trim()) err.push('Indiquez le lieu de l\'enrôlement du groupe.');
    $$('.enr-dossier', el).forEach((dEl, di) => {
      const dk = dEl.dataset.dos, nomD = type === 'GROUPE' ? `Adhésion ${di + 1} – ` : '';
      const d = { personnes: [] };
      if (type === 'RAJOUT') {
        d.adherent = { code: $('[name=adh_code]', dEl).value.trim().toUpperCase(), nin: $('[name=adh_nin]', dEl).value.trim() };
        if (!d.adherent.code && !d.adherent.nin) err.push('Rajout : saisissez le code d\'immatriculation ou le n° CNI de l\'adhérent.');
      }
      if (!images[`recu_${dk}`]) err.push(`${nomD}reçu de paiement manquant.`); else { d.recu = `recu_${dk}`; it.images[d.recu] = images[d.recu]; }
      const pers = $$('.person', dEl);
      if (type === 'RAJOUT' && !pers.length) err.push('Rajout : ajoutez au moins une personne à charge.');
      pers.forEach((pEl) => {
        const k = pEl.dataset.pers, estAdh = pEl.classList.contains('adh');
        const v = (n) => { const i = $(`[name="${n}"]`, pEl); return i ? i.value.trim() : ''; };
        const p = { role: estAdh ? 'ADHERENT' : 'PAC', lien: estAdh ? 'Lui même' : v('lien'), prenom: v('prenom').toUpperCase(), nom: v('nom').toUpperCase(), sexe: v('sexe'),
          date_naissance: v('date_naissance'), telephone: v('telephone').replace(/\D/g, ''), nin: v('nin').replace(/\s/g, '') };
        if (pEl.dataset.id) p.id = pEl.dataset.id;
        const qui = nomD + ($('[data-num]', pEl).textContent || '');
        const manque = [];
        if (!p.prenom) manque.push('prénom'); if (!p.nom) manque.push('nom'); if (!p.sexe) manque.push('sexe'); if (!p.date_naissance) manque.push('date de naissance');
        if (!estAdh && !p.lien) manque.push('lien');
        if (!images[`ph_${k}`]) manque.push('photo');
        if (manque.length) err.push(`${qui} : ${manque.join(', ')}.`);
        if (p.telephone && !/^(7[0-8]|3[03])\d{7}$/.test(p.telephone)) err.push(`${qui} : téléphone invalide (9 chiffres).`);
        if (images[`ph_${k}`]) { p.photo = `ph_${k}`; it.images[p.photo] = images[p.photo]; if (images[p.photo].id) p.photo_id = images[p.photo].id; }
        d.personnes.push(p);
      });
      it.dossiers.push(d);
    });
    return { it, err };
  }

  async function valider() {
    const { it, err } = lire();
    if (err.length) { $('#ef-err').innerHTML = `<div class="alert err"><b>À corriger :</b><ul>${err.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`; $('#ef-err').scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
    $('#ef-err').innerHTML = '';
    const nb = it.dossiers.reduce((s, d) => s + d.personnes.length, 0);
    if (!(await confirmer(`${modifier ? 'Enregistrer les modifications' : 'Valider l\'enrôlement'} : <b>${it.dossiers.length}</b> adhésion(s), <b>${nb}</b> personne(s) ?`, 'Valider'))) return;
    it.etat = 'ATTENTE';
    await FileEnr.put(it); // toujours en file d'abord : rien n'est perdu si le réseau coupe pendant l'envoi
    majBadgeFile();
    if (navigator.onLine) {
      await run($('#ef-ok'), async () => {
        await synchroniserEnrolements(true);
        const reste = await FileEnr.get(it.client_id);
        if (reste && reste.etat === 'ERREUR') throw new Error(reste.erreur);
        if (reste) toast('Connexion instable : l\'enrôlement est gardé sur le téléphone et sera envoyé automatiquement.', '');
        else toast(modifier ? 'Modifications enregistrées.' : 'Enrôlement enregistré.', 'ok');
        location.hash = '#/mes-enrolements';
      }).catch(() => {});
    } else {
      toast('Hors connexion : enrôlement gardé sur le téléphone, il sera envoyé au retour du réseau.', 'ok');
      location.hash = '#/mes-enrolements';
    }
  }

  $$('.choice', el).forEach((c) => { c.onclick = () => { type = c.dataset.type; initial = null; renderForm(); }; });
  if (type) renderForm();
};

/* ---------- Mes enrôlements (agent) ---------- */
const personneLigne = (p) => `<div class="enr-p"><span class="ph sm ${p.photo_id ? '' : ''}" ${p.photo_id ? `data-enr-img="${esc(p.photo_id)}"` : ''}><span class="ph-ini">${esc(initiales(p.prenom + ' ' + p.nom))}</span></span>
  <span class="enr-p-t"><b>${esc(p.prenom)} ${esc(p.nom)}</b><span class="muted small">${p.role === 'ADHERENT' ? 'Adhérent' : esc(p.lien)} · ${p.sexe === 'FEMININ' ? 'F' : 'M'} · ${fmtDate(p.date_naissance)}${p.nin ? ' · ' + esc(p.nin) : ''}</span></span>
  ${p.statut ? badge(LIB_PERS, p.statut) : ''}${p.code_immatriculation ? ` <span class="chip">${esc(p.code_immatriculation)}</span>` : ''}</div>`;

async function chargerImagesEnr(root) {
  const ids = [...new Set($$('[data-enr-img]', root).map((e) => e.dataset.enrImg))];
  for (let i = 0; i < ids.length; i += 20) {
    try {
      const r = await api('enrolements.images', { ids: ids.slice(i, i + 20) });
      $$('[data-enr-img]', root).forEach((e) => { const d = r[e.dataset.enrImg]; if (d && !e.querySelector('img')) { e.innerHTML = `<img src="${d}" alt="">`; } });
    } catch (e) { return; }
  }
}

/* ---------- Agent : mes enrôlements de groupe (importés) ---------- */
VIEWS['mes-groupes'] = async (el) => {
  const gs = await api('cartes.mesGroupes');
  if (!el.isConnected) return;
  el.innerHTML = `<div class="page-head"><div><h1>Mes enrôlements de groupe</h1><div class="muted">Bénéficiaires que vous avez enrôlés dans des enrôlements de groupe. Leurs cartes sont remises au responsable du groupe par la distribution : vous êtes prévenu à chaque remise.</div></div></div>
    ${gs.length ? gs.map((g, i) => `<div class="card"><div class="page-head" style="margin-bottom:6px"><div><h2 style="margin:0">${esc(g.nom)}</h2>
      <div class="muted small">${nf(g.total)} carte(s) produite(s) · <b>${nf(g.remises)}</b> remise(s)${g.derniere_remise ? ` · dernière remise le ${fmtDate(g.derniere_remise)}${g.retire_par ? ' à ' + esc(g.retire_par) : ''}` : ''}</div></div>
      <span class="badge ${g.remises === g.total ? 'vert' : g.remises ? 'orange' : 'gris'}">${g.remises === g.total ? 'Toutes remises' : g.remises ? 'En partie remises' : 'Pas encore remises'}</span></div>
      <div class="progress" style="margin-bottom:8px"><div style="width:${Math.round((g.remises / g.total) * 100)}%"></div></div><div id="mg-${i}"></div></div>`).join('')
    : '<div class="alert info">Aucun bénéficiaire enrôlé par vous dans un enrôlement de groupe importé pour le moment.</div>'}`;
  gs.forEach((g, i) => dataTable($(`#mg-${i}`), {
    rows: g.personnes, placeholder: 'Rechercher un bénéficiaire…', searchKeys: ['nom_complet', 'code_immatriculation'], onRowClick: (r) => detailCarte(r.id),
    columns: [{ key: 'nom_complet', label: 'Bénéficiaire' }, { key: 'code_immatriculation', label: 'Code immat.' }, { key: 'qualite', label: 'Qualité' },
      { label: 'Statut', render: (r) => badge(LIB.carte, r.statut) }, { label: 'Remise le', render: (r) => fmtDate(r.date_remise_benef) }, { key: 'retire_par', label: 'Retirée par' }],
  }));
};

VIEWS['mes-enrolements'] = async (el) => {
  el.innerHTML = `<div class="page-head"><div><h1>Mes enrôlements</h1><div class="muted">Suivi de vos enrôlements jusqu'à la production des cartes.</div></div>
    <div class="btn-row"><button class="btn" id="me-sync">${ic('upload', 18)}<span>Synchroniser</span></button><a class="btn primary" href="#/enrolement">${ic('plus', 18)}<span>Nouvel enrôlement</span></a></div></div>
    <div id="me-file"></div><div id="me-stats"></div><div id="me-liste">${loading()}</div>`;
  const file = await FileEnr.mes();
  $('#me-file').innerHTML = file.length ? `<div class="card"><h2>${ic('upload', 20)} Sur le téléphone, pas encore envoyés (${file.length})</h2>
    ${file.map((it) => `<div class="enr-q ${it.etat === 'ERREUR' ? 'err' : ''}"><div><b>${esc(TYPES_ENR[it.type][0])}</b>${it.lieu ? ' – ' + esc(it.lieu) : ''} · ${it.dossiers.reduce((s, d) => s + d.personnes.length, 0)} personne(s) · saisi le ${fmtDate(it.date_saisie, 1)}
      <div class="small">${it.dossiers.map((d) => esc(d.personnes.map((p) => p.prenom + ' ' + p.nom).join(', '))).join(' | ')}</div>
      ${it.etat === 'ERREUR' ? `<div class="small err-t">Refusé par le serveur : ${esc(it.erreur)}</div>` : `<div class="small muted">${it.etat === 'ENVOI' ? 'Envoi en cours…' : 'En attente de réseau'}</div>`}</div>
      <a class="btn sm" href="#/enrolement/q:${esc(it.client_id)}">${it.etat === 'ERREUR' ? 'Corriger' : 'Voir / modifier'}</a></div>`).join('')}</div>` : '';
  $('#me-sync').onclick = (e) => run(e.target, async () => { if (!navigator.onLine) throw new Error('Pas de connexion pour le moment.'); const r = await synchroniserEnrolements(true); if (!r.envoyes && !r.erreurs) toast('Rien à envoyer.', 'ok'); });
  let liste = [];
  try {
    const [l, st] = await Promise.all([api('enrolements.liste', {}), api('enrolements.stats', {})]);
    if (!el.isConnected) return;
    liste = l;
    localStorage.setItem('cmu_mes_enr', JSON.stringify({ l, st, date: new Date().toISOString() }));
    afficher(st, l, '');
  } catch (e) {
    const cache = JSON.parse(localStorage.getItem('cmu_mes_enr') || 'null');
    if (cache) afficher(cache.st, cache.l, `Hors connexion : situation au ${fmtDate(cache.date, 1)}.`);
    else $('#me-liste').innerHTML = `<div class="alert warn">${esc(e.message)}</div>`;
  }
  function afficher(st, l, note) {
    $('#me-stats').innerHTML = `${note ? `<div class="alert info small">${esc(note)}</div>` : ''}<div class="stats">${stat(st.total.enroles, 'Personnes enrôlées')}${stat(st.total.produits, 'Cartes produites', 'vert')}${stat(st.total.reste, 'Reste à produire', 'jaune')}</div>`;
    $('#me-liste').innerHTML = l.length ? l.map((d) => `<div class="card enr-d">
      <div class="enr-d-h"><div><b>${esc(d.numero)}</b> · ${esc(TYPES_ENR[d.type][0])}${d.lieu ? ' – ' + esc(d.lieu) : ''}${d.adherent_code && d.type === 'RAJOUT' ? ` · adhérent ${esc(d.adherent_nom)} (${esc(d.adherent_code)})` : ''}
        <div class="muted small">Enrôlé le ${fmtDate(d.date_enrolement, 1)} · ${d.nb_produites || 0}/${d.nb_personnes} carte(s) produite(s)</div></div>
        <div class="btn-row">${badge(LIB_ENR, d.statut)}${d.statut === 'EN_ATTENTE' && navigator.onLine ? `<a class="btn sm" href="#/enrolement/${esc(d.id)}">Modifier</a><button class="btn sm danger" data-suppr="${esc(d.id)}">Supprimer</button>` : ''}</div></div>
      ${d.personnes.map(personneLigne).join('')}</div>`).join('') : '<div class="card muted" style="text-align:center">Aucun enrôlement envoyé pour le moment.</div>';
    chargerImagesEnr($('#me-liste'));
    $$('[data-suppr]', el).forEach((b) => { b.onclick = async () => {
      if (!(await confirmer('Supprimer cet enrôlement ? (possible tant qu\'aucune carte n\'est produite)', 'Supprimer'))) return;
      run(b, async () => { await api('enrolements.supprimer', { id: b.dataset.suppr }); toast('Enrôlement supprimé.', 'ok'); route(); });
    }; });
  }
};

/* ---------- Suivi des enrôlements (distribution, admin, superviseur) ---------- */
VIEWS.enrolements = async (el) => {
  const agents = (await api('cartes.filtres')).agents || [];
  if (!el.isConnected) return;
  const debutMois = today().slice(0, 8) + '01';
  el.innerHTML = `<div class="page-head"><div><h1>Suivi des enrôlements</h1><div class="muted">Personnes enrôlées par les agents, rapprochées automatiquement des cartes produites à chaque import (n° CNI, sinon nom + prénom + date de naissance).</div></div>
    <div class="btn-row">${S.user.role === 'ADMIN' ? '<button class="btn" id="se-rap">Relancer le rapprochement</button>' : ''}<button class="btn" id="se-exp">Exporter en Excel</button></div></div>
    <div class="card"><div class="toolbar">
      <div class="field"><label>Agent</label><select id="se-ag"><option value="">Tous</option>${agents.filter((a) => a.role !== 'TSI').map((a) => `<option value="${esc(a.id)}">${esc(a.nom)}</option>`).join('')}</select></div>
      <div class="field"><label>Enrôlés du</label><input type="date" id="se-du" value="${debutMois}"></div>
      <div class="field"><label>au</label><input type="date" id="se-au" value="${today()}"></div>
      <div class="field"><label>Statut</label><select id="se-st"><option value="">Tous</option>${Object.entries(LIB_ENR).map(([k, [l]]) => `<option value="${k}">${l}</option>`).join('')}</select></div></div>
      <div id="se-stats"></div>
      <div class="tabs"><button class="active" data-v="jour">Par jour et par agent</button><button data-v="agent">Par agent</button><button data-v="dossiers">Dossiers</button></div>
      <div id="se-tbl"></div></div>`;
  let vue = 'jour', st = null, liste = [];
  const charger = async () => {
    $('#se-tbl').innerHTML = loading();
    const p = { agent_id: $('#se-ag').value, du: $('#se-du').value, au: $('#se-au').value, statut: $('#se-st').value };
    [st, liste] = await Promise.all([api('enrolements.stats', p), api('enrolements.liste', p)]);
    if (!el.isConnected) return;
    $('#se-stats').innerHTML = `<div class="stats">${stat(st.total.enroles, 'Personnes enrôlées')}${stat(st.total.produits, 'Cartes produites', 'vert')}${stat(st.total.reste, 'Reste à produire', 'jaune')}
      ${stat(st.total.enroles ? Math.round((st.total.produits / st.total.enroles) * 100) : 0, 'Taux de production (%)', 'bleu')}</div>`;
    afficher();
  };
  const afficher = () => {
    $$('.tabs button', el).forEach((b) => b.classList.toggle('active', b.dataset.v === vue));
    const t = $('#se-tbl');
    if (vue === 'jour') dataTable(t, { rows: st.par_jour.map((r, i) => ({ ...r, id: 'j' + i })), searchKeys: ['agent_nom', 'jour'], columns: [
      { label: 'Jour d\'enrôlement', render: (r) => fmtDate(r.jour) }, { key: 'agent_nom', label: 'Agent' }, { label: 'Enrôlés', render: (r) => nf(r.enroles) },
      { label: 'Produits', render: (r) => nf(r.produits) }, { label: 'Reste à produire', render: (r) => (r.reste ? `<span class="badge jaune">${nf(r.reste)}</span>` : '0') }] });
    else if (vue === 'agent') dataTable(t, { rows: st.par_agent.map((r) => ({ ...r, id: r.agent_id })), searchKeys: ['agent_nom'], columns: [
      { key: 'agent_nom', label: 'Agent' }, { label: 'Enrôlés', render: (r) => nf(r.enroles) }, { label: 'Produits', render: (r) => nf(r.produits) },
      { label: 'Reste à produire', render: (r) => (r.reste ? `<span class="badge jaune">${nf(r.reste)}</span>` : '0') },
      { label: 'Plus ancien en attente', render: (r) => (r.plus_ancien_en_attente ? `${fmtDate(r.plus_ancien_en_attente)} <span class="muted small">(${Math.floor((Date.now() - new Date(r.plus_ancien_en_attente)) / 86400000)} j)</span>` : '—') }] });
    else dataTable(t, { rows: liste, searchKeys: ['numero', 'agent_nom', 'lieu', 'adherent_nom', 'adherent_code'],
      item: (d) => `<div><b>${esc(d.numero)}</b> · ${esc(TYPES_ENR[d.type][0])}${d.lieu ? ' – ' + esc(d.lieu) : ''}<div class="muted small">${esc(d.agent_nom)} · ${fmtDate(d.date_enrolement)} · ${d.nb_produites || 0}/${d.nb_personnes} produite(s)</div>${badge(LIB_ENR, d.statut)}</div>`,
      onRowClick: (d) => voirDossier(d), columns: [
        { key: 'numero', label: 'N°' }, { label: 'Type', render: (d) => esc(TYPES_ENR[d.type][0]) + (d.lieu ? ` <span class="muted small">${esc(d.lieu)}</span>` : '') },
        { label: 'Adhérent', render: (d) => esc(d.adherent_nom) }, { key: 'agent_nom', label: 'Agent' }, { label: 'Enrôlé le', render: (d) => fmtDate(d.date_enrolement) },
        { label: 'Personnes', render: (d) => `${d.nb_produites || 0}/${d.nb_personnes} produite(s)` }, { label: 'Statut', render: (d) => badge(LIB_ENR, d.statut) }] });
  };
  const voirDossier = (d) => {
    const m = modal({ title: `${d.numero} · ${TYPES_ENR[d.type][0]}`, wide: true,
      body: `<p class="muted" style="margin-top:0">${esc(d.agent_nom)} · enrôlé le ${fmtDate(d.date_enrolement, 1)}${d.lieu ? ' · lieu : ' + esc(d.lieu) : ''}${d.type === 'RAJOUT' ? ` · adhérent ${esc(d.adherent_nom)} (${esc(d.adherent_code)})` : ''}</p>
        ${d.personnes.map(personneLigne).join('')}
        <h3>Reçu de paiement</h3><div class="enr-recu" data-enr-img="${esc(d.recu_id)}"><span class="muted small">Chargement…</span></div>` });
    chargerImagesEnr(m.el);
  };
  $$('.tabs button', el).forEach((b) => { b.onclick = () => { vue = b.dataset.v; afficher(); }; });
  ['#se-ag', '#se-du', '#se-au', '#se-st'].forEach((s) => { $(s).onchange = charger; });
  $('#se-exp').onclick = () => exporterXlsx('enrolements.xlsx', liste.flatMap((d) => d.personnes.map((p) => ({
    'N° enrôlement': d.numero, Type: TYPES_ENR[d.type][0], Lieu: d.lieu, Agent: d.agent_nom, 'Enrôlé le': fmtDate(d.date_enrolement), 'Adhérent (rajout)': d.adherent_code,
    Rôle: p.role === 'ADHERENT' ? 'Adhérent' : p.lien, Prénom: p.prenom, Nom: p.nom, Sexe: p.sexe, 'Date de naissance': fmtDate(p.date_naissance), Téléphone: p.telephone, 'N° CNI / extrait': p.nin,
    Statut: (LIB_PERS[p.statut] || [p.statut])[0], 'Code immatriculation': p.code_immatriculation, 'Produite le': fmtDate(p.date_production) }))), 'Enrôlements');
  if ($('#se-rap')) $('#se-rap').onclick = (e) => run(e.target, async () => { const r = await api('enrolements.rapprocher'); toast(`${r.rapprochees} personne(s) rapprochée(s) de leur carte.`, 'ok'); charger(); });
  await charger();
};



window.addEventListener('hashchange', () => { if (S.user) route(); });
start();
