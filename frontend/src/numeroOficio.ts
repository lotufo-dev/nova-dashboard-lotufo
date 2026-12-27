// O nº do oficio como o servidor o escreve ("CT-301-LT-2026", "CARTA-048-2026"; na carta, "CT/301/LT/2026" e "CARTA Nº 048/2026").
// Quem o completa e' `oficios.canonico`; a montagem troca o ano dele pelo da data da carta, no numero e no texto.

const ANO = /\b20\d{2}\b/g;
/** O numero passou a ter outro ano, e so' ele. */
export const mudouDeAno = (antes: string | null | undefined, agora: string | null | undefined) =>
  !!antes && !!agora && antes !== agora && antes.replace(ANO, "") === agora.replace(ANO, "");

const naCarta = (numero: string) => (numero.startsWith("CARTA-") ? numero.replace(/^CARTA-(\d+)-/, "CARTA Nº $1/") : numero.replaceAll("-", "/"));
/** O texto da carta com o numero novo no lugar do velho, como `oficios.renumerar` o guarda. */
export const renumerado = (texto: string, velho: string | null, novo: string | null) => (velho && novo
  ? texto.replaceAll(naCarta(velho), naCarta(novo)).replaceAll(velho, novo) : texto);
