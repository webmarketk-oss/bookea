export function careFamilyLabel(name: string, category = "") {
  const text = `${name} ${category}`
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  if (
    /epilation|epiler|\bepil\b|laser|definitive|depil|aisselle|maillot|bikini|pilosit/.test(
      text,
    )
  ) {
    return "Épilation définitive";
  }
  if (/visage|hydrafacial|peau|acne|glow|fermete|rides?|taches?|cernes?|pores?|relachement/.test(text)) {
    return "Visage";
  }
  if (/minceur|mincir|maigrir|cryo|ventre|poids|graisse|cellulite/.test(text)) {
    return "Minceur";
  }
  return category.trim() || "Autres";
}
