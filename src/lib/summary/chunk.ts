/**
 * Découpage d'un long transcript. Aucun caractère n'est perdu : la
 * concaténation des morceaux redonne le texte d'origine. On coupe de
 * préférence après un paragraphe, sinon une phrase, sinon un mot.
 */

const BOUNDARIES = [/\n/g, /[.!?…]\s/g, /\s/g];

function cutPoint(window: string): number {
  for (const boundary of BOUNDARIES) {
    let end = 0;
    for (const match of window.matchAll(boundary)) end = match.index + match[0].length;
    // Une coupure trop précoce multiplierait les appels pour rien.
    if (end > window.length / 2) return end;
  }
  return window.length;
}

export function splitTranscript(text: string, maxChars: number): string[] {
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > maxChars) {
    const end = cutPoint(rest.slice(0, maxChars));
    chunks.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  if (rest.length > 0) chunks.push(rest);
  return chunks;
}
