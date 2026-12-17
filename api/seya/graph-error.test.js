const assert = require("node:assert/strict");
const test = require("node:test");
const {
  graphAlertNote,
  graphFailure,
  headerTextParameter,
  isGraphRecipient,
  sanitizeTemplateParameter,
  toGraphPhone,
  unsupportedTemplateReason,
} = require("./graph-error");

test("un paramètre de modèle perd les retours à la ligne et les espaces en trop", () => {
  assert.equal(sanitizeTemplateParameter("Ligne\n\tsuivante    encore", "soin"), "Ligne suivante encore");
  assert.equal(sanitizeTemplateParameter("   ", "votre soin"), "votre soin");
  assert.equal(sanitizeTemplateParameter("a".repeat(1100), "soin").length, 1024);
});

test("un numéro inutilisable n'est pas envoyé à Meta", () => {
  assert.equal(isGraphRecipient("33612345678"), true);
  assert.equal(isGraphRecipient("0612345678"), false);
  assert.equal(isGraphRecipient(""), false);
  assert.equal(isGraphRecipient("3300"), false);
});

test("le rejet 131009 est définitif, une limite d'envoi ne l'est pas", () => {
  assert.equal(graphFailure({ code: 131009, message: "Parameter value is not valid" }).kind, "permanent");
  assert.equal(
    graphFailure({ code: 131009, error_data: { details: "Param text cannot have new-line/tab characters" } }).cause,
    "param_chars",
  );
  assert.equal(graphFailure({ code: 130429 }).kind, "transient");
  assert.equal(graphFailure({ code: 131047, message: "Re-engagement message" }).kind, "transient");
  assert.equal(graphFailure({ code: 131026 }).cause, "phone");
});

test("un numéro français avec le zéro du 33 est corrigé avant Meta", () => {
  assert.equal(toGraphPhone("+33 06 12 34 56 78"), "33612345678");
  assert.equal(toGraphPhone("00330612345678"), "33612345678");
  assert.equal(toGraphPhone("0612345678"), "33612345678");
  assert.equal(isGraphRecipient(toGraphPhone("+33 06 12 34 56 78")), true);
  assert.equal(sanitizeTemplateParameter("Isa\u200Bbelle", "bonjour"), "Isabelle");
});

test("l'alerte nomme le modèle incomplet sans le remplacer", () => {
  assert.equal(
    graphAlertNote({ code: 131009, cause: "template_media", template: "seya_accueil_laser" }),
    "graph=131009 cause=template_media template=seya_accueil_laser",
  );
});

test("un modèle image ou à bouton variable n'est pas envoyé incomplet", () => {
  assert.equal(
    unsupportedTemplateReason({
      components: [{ type: "HEADER", format: "IMAGE" }, { type: "BODY", text: "Bonjour {{1}}" }],
    }),
    "template_media",
  );
  assert.equal(
    unsupportedTemplateReason({
      components: [{ type: "BUTTONS", buttons: [{ type: "URL", url: "https://exemple.fr/{{1}}" }] }],
    }),
    "template_button",
  );
  assert.equal(
    unsupportedTemplateReason({
      components: [{ type: "HEADER", format: "TEXT", text: "Bonjour {{1}}" }, { type: "BODY", text: "Chez {{1}}" }],
    }),
    "",
  );
  assert.equal(
    headerTextParameter(
      { components: [{ type: "HEADER", format: "TEXT", text: "{{1}}" }] },
      { centerName: "Institut\nAurore" },
    ),
    "Institut Aurore",
  );
});
