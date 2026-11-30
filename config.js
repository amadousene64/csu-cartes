// Collez ici l'URL de l'application Web Apps Script (Déployer > Gérer les déploiements > URL se terminant par /exec)
window.CMU_CONFIG = {
  GAS_URL: 'https://script.google.com/macros/s/VOTRE_ID_DE_DEPLOIEMENT/exec',
  NOM_STRUCTURE: 'Agence Sénégalaise de la Couverture Universelle (CMU)',
  // Lignes envoyées par appel lors de l'import Excel (limite le temps d'exécution Apps Script)
  TAILLE_LOT_IMPORT: 1500,
  // Régions proposées dans les formulaires de réclamation (comme le formulaire Kobo : THIES uniquement).
  // Laisser [] pour proposer toutes les régions du Sénégal.
  REGIONS_ACTIVES: ['THIES'],
};
