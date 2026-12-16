/**
 * Moteur de conversation, centre par centre.
 * L'absence de choix laisse V1. Seul le texte "v2" ouvre le nouveau moteur.
 * Revenir à "v1" suffit : le message suivant reprend l'ancien chemin.
 */
function conversationEngine(seya) {
  return seya && seya.engine === "v2" ? "v2" : "v1";
}

function engineChoice(value) {
  return value === "v2" || value === "v1" ? value : "";
}

module.exports = {
  conversationEngine,
  engineChoice,
};
