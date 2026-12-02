// Icones da identidade TA, copiados do prototipo aprovado. Sempre decorativos (aria-hidden): o nome vem do texto ao
// lado ou do aria-label do botao. Icone novo: acrescente o traco (path) em TRACOS_24 (grade de 24), TRACOS_20 ou
// TRACOS_28 (onde o original foi desenhado nessa grade); o nome vira o tipo `NomeIconeTa` sozinho.

const TRACOS_24 = {
  inicio: "M3 3h7v7H3z M14 3h7v7h-7z M14 14h7v7h-7z M3 14h7v7H3z",
  medicoes: "M9 4h6v3H9z M9 5H5v16h14V5h-4 M9 14l2 2 4-4",
  obras: "M4 21V9l8-6 8 6v12 M9 21v-7h6v7 M2 21h20",
  financeiro: "M5 20V11 M11 20V4 M17 20v-7 M2 20h20",
  prazos: "M4 6h16v15H4z M4 10h16 M8 3v4 M16 3v4",
  orgaos: "M3 21h18 M6 21V11 M10 21V11 M14 21V11 M18 21V11 M3 11l9-7 9 7z",
  licitacoes: "M14 3H6v18h12V7z M14 3v4h4 M9 13h6 M9 17h6",
  documentos: "M3 6h6l2 2h10v11H3z",
  admin: "M4 6h9 M17 6h3 M4 12h3 M11 12h9 M4 18h11 M19 18h1 M15 4v4 M9 10v4 M17 16v4",
  conta: "M12 12a4 4 0 100-8 4 4 0 000 8z M4 21c0-4 4-6 8-6s8 2 8 6",
  sobe: "M12 19V5 M6 11l6-6 6 6",
  desce: "M12 5v14 M6 13l6 6 6-6",
  medido: "M3 17l6-6 4 4 8-8 M15 7h6v6",
  enviado: "M21 3L3 10l7 3 3 7z M10 13l5-5",
  mais: "M12 11a1 1 0 100 2 1 1 0 000-2z M19 11a1 1 0 100 2 1 1 0 000-2z M5 11a1 1 0 100 2 1 1 0 000-2z",
  anterior: "M15 18l-6-6 6-6",
  seguinte: "M9 18l6-6-6-6",
  feito: "M12 22a10 10 0 100-20 10 10 0 000 20z M16 9l-5.5 5.5L8 12",
  externo: "M14 4h6v6 M20 4l-9 9 M17 13.5V19a1 1 0 01-1 1H5a1 1 0 01-1-1V8a1 1 0 011-1h5.5",
  relogio: "M12 21.75a9.75 9.75 0 100-19.5 9.75 9.75 0 000 19.5z M12 7.2V12l3.3 2.1",
} as const;

const TRACOS_20 = {
  inicio: "M3.333 4.583c0-.69.56-1.25 1.25-1.25H7.5c.69 0 1.25.56 1.25 1.25V7.5c0 .69-.56 1.25-1.25 1.25H4.583c-.69 0-1.25-.56-1.25-1.25V4.583zM3.333 12.5c0-.69.56-1.25 1.25-1.25H7.5c.69 0 1.25.56 1.25 1.25v2.917c0 .69-.56 1.25-1.25 1.25H4.583c-.69 0-1.25-.56-1.25-1.25V12.5zM11.25 4.583c0-.69.56-1.25 1.25-1.25h2.917c.69 0 1.25.56 1.25 1.25V7.5c0 .69-.56 1.25-1.25 1.25H12.5c-.69 0-1.25-.56-1.25-1.25V4.583zM11.25 12.5c0-.69.56-1.25 1.25-1.25h2.917c.69 0 1.25.56 1.25 1.25v2.917c0 .69-.56 1.25-1.25 1.25H12.5c-.69 0-1.25-.56-1.25-1.25V12.5z",
  busca: "M14.382 14.383l3.325 3.326m-1.249-8.334a7.082 7.082 0 01-7.083 7.081 7.082 7.082 0 110-14.163 7.082 7.082 0 017.083 7.082z",
  sino: "M9.861 1.876v1.25m0 0a5.625 5.625 0 015.625 5.625v6.041H4.236V8.751a5.625 5.625 0 015.625-5.625zm-1.25 14.166h2.5m-7.917-2.5h13.334",
  seta: "M4.792 7.396L10 12.604l5.208-5.208",
  filtrar: "M14.653 5.905a2.57 2.57 0 00-5.141 0m5.141 0a2.57 2.57 0 01-5.141 0m5.141 0h3.055m-8.196 0h-7.22m3.055 8.192a2.57 2.57 0 015.141 0m-5.141 0a2.57 2.57 0 005.141 0m-5.141 0H2.292m8.196 0h7.22",
} as const;

const TRACOS_28 = {
  pendente: "M4.667 4.667h18.666M4.667 23.333h18.666M21 4.667V7a7 7 0 01-7 7M7 4.667V7a7 7 0 007 7m0 0a7 7 0 017 7v2.333M14 14a7 7 0 00-7 7v2.333",
} as const;

export type NomeIconeTa = keyof typeof TRACOS_24 | keyof typeof TRACOS_20 | keyof typeof TRACOS_28;

const GRADES: readonly [number, Record<string, string>][] = [[20, TRACOS_20], [28, TRACOS_28], [24, TRACOS_24]];

/** Icone de traco da TA: 24 px (`.ta-i`); o tamanho muda por CSS onde o desenho pede (menu, topo, selo). */
export function IconeTa({ nome, className }: { nome: NomeIconeTa; className?: string }) {
  const [grade, tracos] = GRADES.find(([, t]) => nome in t) ?? GRADES[2];
  return (
    <svg className={className ? `ta-i ${className}` : "ta-i"} viewBox={`0 0 ${grade} ${grade}`} aria-hidden="true">
      <path d={tracos[nome]} />
    </svg>
  );
}

/** O funil do botao "Filtrar" de uma lista (preenchido, nao de traco), como o da referencia. */
export function IconeFiltroTa() {
  return (
    <svg width="20" height="20" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path d="M2.25 3.75C2.25 3.336 2.586 3 3 3h12a.75.75 0 010 1.5H3a.75.75 0 01-.75-.75zM4.5 9a.75.75 0 01.75-.75h7.5a.75.75 0 010 1.5h-7.5A.75.75 0 014.5 9zm3 5.25a.75.75 0 01.75-.75h1.5a.75.75 0 010 1.5h-1.5a.75.75 0 01-.75-.75z" fill="currentColor" />
    </svg>
  );
}

/** As tres linhas do botao do menu (preenchidas, nao de traco). */
export function IconeMenuTa() {
  return (
    <svg width="16" height="12" viewBox="0 0 16 12" fill="none" aria-hidden="true">
      <path fillRule="evenodd" clipRule="evenodd" d="M0.583 1C0.583 0.586 0.919 0.25 1.333 0.25H14.667C15.081 0.25 15.417 0.586 15.417 1C15.417 1.414 15.081 1.75 14.667 1.75L1.333 1.75C0.919 1.75 0.583 1.414 0.583 1ZM0.583 11C0.583 10.586 0.919 10.25 1.333 10.25L14.667 10.25C15.081 10.25 15.417 10.586 15.417 11C15.417 11.414 15.081 11.75 14.667 11.75L1.333 11.75C0.919 11.75 0.583 11.414 0.583 11ZM1.333 5.25C0.919 5.25 0.583 5.586 0.583 6C0.583 6.414 0.919 6.75 1.333 6.75L8 6.75C8.414 6.75 8.75 6.414 8.75 6C8.75 5.586 8.414 5.25 8 5.25L1.333 5.25Z" fill="currentColor" />
    </svg>
  );
}

/** A seta cheia do selo de variacao (sobe ou desce), como a do TailAdmin. */
export function IconeSetaSeloTa({ sobe }: { sobe: boolean }) {
  return sobe ? (
    <svg className="ta-i-seta" width="13" height="12" viewBox="0 0 13 12" aria-hidden="true">
      <path fillRule="evenodd" clipRule="evenodd" d="M6.065 1.624a.748.748 0 01.558-.25h.001c.192 0 .384.073.531.22l3 2.998a.75.75 0 11-1.06 1.06l-1.722-1.72v6.193a.75.75 0 01-1.5 0v-6.19L4.155 5.654a.75.75 0 01-1.06-1.061l2.97-2.968z" />
    </svg>
  ) : (
    <svg className="ta-i-seta" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path fillRule="evenodd" clipRule="evenodd" d="M5.315 10.376c.137.153.336.25.558.25h.001a.748.748 0 00.531-.22l3-2.998a.75.75 0 10-1.06-1.06l-1.722 1.72V1.875a.75.75 0 10-1.5 0v6.19L3.405 6.346a.75.75 0 00-1.06 1.061l2.97 2.968z" />
    </svg>
  );
}
