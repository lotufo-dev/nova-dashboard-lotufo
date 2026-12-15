// Os icones de traco do kit (.k-icone: traco de 1,5 em 24 px, a cor vem do texto), com os desenhos da moldura aprovada
// (03/12/2026). Decorativos: quem diz o que o botao faz e' o aria-label ou o texto ao lado.

const DESENHOS = {
  grade: <><rect x="4" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" /></>,
  prancheta: <><path d="M9 4.5H7a2 2 0 0 0-2 2V19a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V6.5a2 2 0 0 0-2-2h-2" /><rect x="9" y="3" width="6" height="3.5" rx="1" /><path d="m9 13.5 2 2 4-4" /></>,
  predio: <><path d="M3.5 21h17" /><path d="M5.5 21V5a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v16" /><path d="M15.5 9h3a1 1 0 0 1 1 1v11" /><path d="M9 8h3M9 12h3M9 16h3" /></>,
  orgao: <><path d="M3 20.5h18" /><path d="M4 9.5 12 4l8 5.5" /><path d="M5 9.5h14" /><path d="M6.5 9.5v8M10 9.5v8M14 9.5v8M17.5 9.5v8" /><path d="M4.5 17.5h15" /></>,
  pasta: <path d="M3.5 7a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7Z" />,
  barras: <><path d="M4 20h16" /><path d="M7 20v-6M12 20V8M17 20v-9" /></>,
  folha: <><path d="M14 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5L14 3.5Z" /><path d="M14 3.5v5h5" /><path d="M9 13h6M9 16.5h4" /></>,
  controles: <><path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="12" r="2" /><circle cx="17" cy="17" r="2" /></>,
  menu: <path d="M4 6h16M4 12h10M4 18h16" />,
  x: <path d="M6 6l12 12M18 6 6 18" />,
  lupa: <><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" /></>,
  filtro: <path d="M3 6h18M6 12h12M10 18h4" />,      // o funil do botao Filtrar (#i-filtro do catalogo)
  sino: <><path d="M6 10a6 6 0 1 1 12 0c0 4.5 1.6 6 2 6.5H4c.4-.5 2-2 2-6.5Z" /><path d="M10 19.5a2.2 2.2 0 0 0 4 0" /></>,
  baixo: <path d="m6 9 6 6 6-6" />,
  cima: <path d="m6 15 6-6 6 6" />,     // a seta de cima do cabecalho ordenavel (.k-tabela__seta-sobe, #1010)
  conta: <><circle cx="12" cy="8" r="3.5" /><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5" /></>,
  sair: <><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" /><path d="M10 16l-4-4 4-4M6 12h10" /></>,
  octo: <><path d="M8.2 3h7.6L21 8.2v7.6L15.8 21H8.2L3 15.8V8.2Z" /><path d="M12 8v4.5M12 16h.01" /></>,
  balao: <><path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 3.5V17A2.5 2.5 0 0 1 4 14.5Z" /><path d="M8.5 9.5h7M8.5 12.5h4.5" /></>,
  info: <><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5M12 8h.01" /></>,
  // pecas do kit e janela do anexo (03/12/2026): os tracos dos prototipos aprovados
  nuvem: <path d="M7 18.5H6.5a4.5 4.5 0 01-.6-8.96A6.5 6.5 0 0118.4 8.1 5.2 5.2 0 0117.5 18.5H17 M12 20.5v-8 M8.8 15.2L12 12l3.2 3.2" />,
  feito: <path d="M12 22a10 10 0 100-20 10 10 0 000 20z M16 9l-5.5 5.5L8 12" />,
  visto: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  erro: <path d="M12 22a10 10 0 100-20 10 10 0 000 20z M12 7.5v5.5 M12 16.5v.01" />,
  alerta: <path d="M12 3.8L2.8 19.8h18.4z M12 10v4.4 M12 17.2v.01" />,
  copiar: <path d="M9 9h11v11H9z M15 9V4H4v11h5" />,
  externo: <path d="M14 4h6v6 M20 4l-9 9 M17 13.5V19a1 1 0 01-1 1H5a1 1 0 01-1-1V8a1 1 0 011-1h5.5" />,
  clipe: <path d="M20.5 11.2l-8.3 8.3a5.2 5.2 0 01-7.4-7.4l8.3-8.3a3.4 3.4 0 014.8 4.8l-8.3 8.3a1.7 1.7 0 01-2.4-2.4l7.6-7.6" />,
  arquivo: <path d="M14 3H6v18h12V7z M14 3v4h4 M9 13h6 M9 17h4" />,
  baixar: <path d="M12 4v11 M7 10.5l5 5 5-5 M4 20h16" />,
  direita: <path d="M9 18l6-6-6-6" />,
  esquerda: <path d="M15 18l-6-6 6-6" />,
  mais: <path d="M12 11a1 1 0 100 2 1 1 0 000-2z M19 11a1 1 0 100 2 1 1 0 000-2z M5 11a1 1 0 100 2 1 1 0 000-2z" />,
  lapis: <path d="M4 20h4L19 9l-4-4L4 16z M14 6l4 4" />,
  repetir: <path d="M4 12a8 8 0 0113.7-5.6L20 9 M20 4v5h-5 M20 12a8 8 0 01-13.7 5.6L4 15 M4 20v-5h5" />,
  // pagina da medicao (prototipo aprovado de 03/12/2026): os tracos dos passos, dos envios e da Linha do tempo
  subir: <><path d="M12 16V4M7 9l5-5 5 5" /><path d="M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></>,
  correio: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></>,
  enviar: <><path d="M21 3L10 14" /><path d="M21 3l-7 18-4-7-7-4z" /></>,
  dinheiro: <><rect x="2" y="6" width="20" height="12" rx="2" /><circle cx="12" cy="12" r="2.5" /></>,
  nota: <><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" /><path d="M9 8h6M9 12h6" /></>,
  espelho: <><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 8h8M8 12h8M8 16h4" /></>,
  planilha: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 10h18M9 4v16" /></>,
  documento: <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /></>,
  semrede: <><path d="M2 8.5a15 15 0 0 1 20 0M5 12a10.5 10.5 0 0 1 14 0M8.5 15.5a5.5 5.5 0 0 1 7 0" /><path d="M12 19v.01" /><path d="M3 3l18 18" /></>,
  // o Financeiro (04/12/2026): a seta da variacao (sobe, desce) e a flecha do "Ver as notas"
  sobe: <path d="M12 19V5M6 11l6-6 6 6" />,
  desce: <path d="M12 5v14M6 13l6 6 6-6" />,
  "flecha-direita": <path d="M5 12h14M13 6l6 6-6 6" />,
  // SIGA e Processo (04/12/2026): os tracos dos prototipos aprovados; os cinco tipos de movimentacao na linha do tempo
  relogio: <><circle cx="12" cy="12" r="9" /><path d="M12 7.5V12l3 2" /></>,
  // o "nao se aplica" e o "Sem emissão online" de Documentos (prototipo aprovado de 03/12/2026)
  ban: <><circle cx="12" cy="12" r="9.5" /><path d="M5.3 5.3l13.4 13.4" /></>,
  funil: <path d="M4 6.5h16M7 12h10M10 17.5h4" />,
  somar: <path d="M12 5v14M5 12h14" />,
  olho: <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="3" /></>,
  atualizar: <><path d="M20 12a8 8 0 0 1-14.3 4.9M4 12a8 8 0 0 1 14.3-4.9" /><path d="M18.5 3.5v4h-4M5.5 20.5v-4h4" /></>,
  boletim: <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h4" />,
  transferencia: <path d="M5 12h14M13 6l6 6-6 6" />,
  recebimento: <path d="M4 13h4l2 3h4l2-3h4M4 13l2.5-7h11L20 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" />,
  juntada: <path d="m20 11.5-8.2 8.2a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4L15 7.2" />,
  marcacao: <><path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9z" /><circle cx="7.5" cy="7.5" r="1.2" /></>,
  outras: <circle cx="12" cy="12" r="3" />,
  // Medicoes no kit (#925): a competencia e a janela de descartar da Nova medicao
  calendario: <><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></>,
  lixo: <path d="M4 7h16M10 11v6M14 11v6M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12M9 7V4h6v3" />,
  // Minha conta (04/12/2026): os tracos do prototipo aprovado (a trava do servidor sem Microsoft 365, o botao do teste
  // desligado, a imagem da assinatura, o "Voltar para…", o olho fechado da senha)
  imagem: <path d="M3 5h18v14H3z M3 16l5-5 4 4 3-3 6 6 M15.5 9.5h.01" />,
  cadeado: <path d="M5 11h14v10H5z M8 11V7a4 4 0 018 0v4" />,
  proibido: <path d="M12 22a10 10 0 100-20 10 10 0 000 20z M4.9 4.9l14.2 14.2" />,
  voltar: <path d="M19 12H5 M11 18l-6-6 6-6" />,
  "olho-fechado": <path d="M3 3l18 18 M10.6 5.1A10.7 10.7 0 0112 5c6.5 0 10 7 10 7a17 17 0 01-3.2 4.2 M6.6 6.6A17.5 17.5 0 002 12s3.5 7 10 7a9.8 9.8 0 005.4-1.6 M9.9 9.9a3 3 0 004.2 4.2" />,
  xcirc: <path d="M12 22a10 10 0 100-20 10 10 0 000 20z M15 9l-6 6 M9 9l6 6" />,
  // os glifos do selo (vitrine do kit, bloco selos): bom, ruim (octogono), alerta (triangulo), info (meia-lua), acao (i-circ)
  "selo-bom": <path d="M5 12.5l4.5 4.5L19 7.5" />,
  "selo-ruim": <><path d="M8.5 3h7L21 8.5v7L15.5 21h-7L3 15.5v-7z" /><path d="M12 8v5M12 15.8v.2" /></>,
  "selo-alerta": <><path d="M12 4l9 15.5H3z" /><path d="M12 10v4M12 16.8v.2" /></>,
  "selo-info": <><circle cx="12" cy="12" r="8.5" /><path d="M12 9.25a2.75 2.75 0 0 0 0 5.5" strokeWidth="5.5" strokeLinecap="butt" /></>,
  "selo-acao": <><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5M12 15.8v.2" /></>,
} as const;

export type NomeIconeKit = keyof typeof DESENHOS;

export function IconeKit({ nome, className }: { nome: NomeIconeKit; className?: string }) {
  return <svg className={`k-icone${className ? ` ${className}` : ""}`} viewBox="0 0 24 24" aria-hidden="true">{DESENHOS[nome]}</svg>;
}

/** O botao do menu no celular (#1009): as tres linhas viram o X quando a gaveta abre (aria-expanded="true" no botao,
 *  kit.css), em 300 ms; a do meio some. Mesmo desenho do icone "menu" parado. */
export function IconeMenu({ className }: { className?: string }) {
  return (
    <svg className={`k-icone k-icone-menu${className ? ` ${className}` : ""}`} viewBox="0 0 24 24" aria-hidden="true">
      <path className="k-icone-menu__cima" d="M4 6h16" /><path className="k-icone-menu__meio" d="M4 12h10" /><path className="k-icone-menu__baixo" d="M4 18h16" />
    </svg>
  );
}

/** O girador do kit (.k-girador), no lugar do icone enquanto a acao roda. */
export function Girador({ className }: { className?: string }) {
  return <svg className={`k-icone k-girador${className ? ` ${className}` : ""}`} viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.219-8.56" /></svg>;
}

/** O logo da Microsoft, nas cores da marca (nao e' traco: nao herda a cor do texto), dentro do .k-lista__icone, como no
 *  cartao de servico do kit. Minha conta, linha "Conta Microsoft". Decorativo. */
export function LogoMicrosoft() {
  return (
    <span className="k-lista__icone" aria-hidden="true">
      <svg width="18" height="18" viewBox="0 0 16 16">
        <g stroke="none">
          <rect width="7.5" height="7.5" fill="#f25022" /><rect x="8.5" width="7.5" height="7.5" fill="#7fba00" />
          <rect y="8.5" width="7.5" height="7.5" fill="#00a4ef" /><rect x="8.5" y="8.5" width="7.5" height="7.5" fill="#ffb900" />
        </g>
      </svg>
    </span>
  );
}

/** A marca da Lotufo (.k-marca), o desenho real, no menu e no Entrar (no painel escuro, com .k-marca--clara.k-marca--grande). */
export function Marca({ className }: { className?: string }) {
  return (
    <svg className={`k-marca${className ? ` ${className}` : ""}`} viewBox="0 0 506 524" aria-hidden="true">
      <path className="k-marca__l" d="M72 13H130V325C130 400 190 472 330 477L478 481C490 481 492 488 484 494L462 507Q456 511 448 511H72C40 511 14 485 14 453V71C14 39 40 13 72 13Z" />
      <path className="k-marca__bloco" d="M258 13H432C465 13 492 40 492 73V351H345C297 351 258 312 258 264Z" />
    </svg>
  );
}
