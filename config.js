// Collez ici l'URL de l'application Web Apps Script (Déployer > Gérer les déploiements > URL se terminant par /exec)
window.CMU_CONFIG = {
  GAS_URL: 'https://script.google.com/macros/s/AKfycbwCI62AinCLSU8pgVSGlnqqaddo4HT36hikqtxfm2kWHCeMLkL_LIsEOIwzW1KLib3PSQ/exec',
  NOM_STRUCTURE: 'Agence Sénégalaise de la Couverture Sanitaire Universelle (SEN-CSU)',
  // Lignes envoyées par appel lors de l'import Excel (limite le temps d'exécution Apps Script)
  // Mot de passe par défaut (doit être identique à APP.MDP_DEFAUT dans Config.gs)
  MDP_DEFAUT: 'passer',
  TAILLE_LOT_IMPORT: 1500,
  // Régions proposées dans les formulaires de réclamation (comme le formulaire Kobo : THIES uniquement).
  // Laisser [] pour proposer toutes les régions du Sénégal.
  REGIONS_ACTIVES: ['THIES'],
};
