import { useEffect, useMemo, useSyncExternalStore } from "react";
import { confirmarSaida } from "./rascunho";

// Roteador da casa (fase 3,5; casca do mapa aprovado em NAVEGACAO.md): URL por tela, objeto e aba, com os
// filtros na busca (?obra=7) e a secao na ancora (#notas), sem dependencia nova.
//
// Antes disto a tela vivia num useState: F5 voltava a home, "Voltar" saia do app, e nao havia link para
// mandar por e-mail ("olha a 12ª medicao do IC 82"). O roteador e' um `history.pushState` + `popstate` em
// cima de UM tipo de dado (`Rota`), e o resto do app continua raciocinando em telas, nao em strings.
//
// Regras:
// - `parseRota` e' TOTAL: qualquer caminho vira uma Rota (o desconhecido vira `raiz`, que o App troca
//   pela entrada do perfil com replaceState, sem empilhar historico).
// - `caminhoDe` e' o inverso: toda Rota tem exatamente um caminho canonico. Caminho antigo (/contratos,
//   /diretoria, /certidoes...) continua abrindo: `parseRota` o le e o App troca a URL pela canonica.
// - Filtro que muda por controle (select, busca) troca a URL no lugar (`trocarBusca`): Voltar sai da tela
//   em vez de desfazer filtro por filtro, e volta a ela com os filtros que ela tinha.
// - Caminho novo entra AQUI, nas duas funcoes e no teste; nada mais no app monta string de URL a mao.

// Abas da obra (NAVEGACAO.md › Obra). As notas moram na pagina de cada medicao.
export type AbaObra = "ficha" | "medicoes" | "prazos" | "reajuste" | "documentos" | "contrato";
// Vistas de Obras (#805): "Por contratante" e' a padrao e nao entra na URL ("/obras"); "/obras/todas" (a tabela de
// todas as obras), "/obras/andamento" e "/obras/qdop". Os enderecos de antes: "/obras/posicao" abre "Todas as obras"
// e "/obras/resumo" (os totais por contratante que vieram da Carteira, #748) abre "Por contratante".
export type AbaObras = "contratantes" | "todas" | "andamento" | "qdop";
// Abas da Administracao (prototipo aprovado de 03/12/2026). O Monitoramento e' a padrao e nao entra na URL ("/admin").
// Os enderecos de antes ("/admin/saude", "/admin/reconciliacao", "/admin/pendencias") abrem a aba nova e o App troca a
// URL pela canonica.
export type AbaAdmin = "monitoramento" | "conferencia" | "usuarios" | "auditoria" | "cadastro" | "envios";
// Medicoes (#925, docs/adr/0024): tres vistas, cada uma no proprio endereco. A Fila e' a padrao e nao entra na URL
// ("/medicoes"); "/medicoes/mes" (a competencia na busca, ?competencia=2026-10) e "/medicoes/12-meses". O Quadro do mes
// ("/medicoes/quadro") e o Resumo das medicoes ("/resumo-medicoes", ?mes=) sairam: os dois enderecos abrem o Mes (o App
// troca o ?mes= por ?competencia=). "/medicoes/anteriores", de antes da fila sem mes, e os enderecos de antes
// ("/medicoes/iniciar", "/medicoes/em-andamento", as oito abas antigas e as telas Notas "/notas", "/notas/aguardando")
// abrem a Fila.
export type AbaMedicoes = "fila" | "mes" | "12-meses";

// Abas da pagina da empresa em Documentos (#161). As Certidoes sao a padrao e nao entram na URL.
export type AbaDocumentos = "certidoes" | "regularidade" | "garantia";
// As tres paginas da area Documentos (#805, menu em areas), cada uma com o proprio endereco: "/documentos" (as
// Certidoes, no endereco que a tela sempre teve), "/documentos/regularidade" e "/documentos/garantias". O endereco de
// antes com a aba na busca ("/documentos?aba=regularidade") abre a pagina certa: o App troca a URL pela canonica.
export type PaginaDocumentos = "certidoes" | "regularidade" | "garantias";
// Abas da pagina do contratante (#805): "Obras" e' a padrao e nao entra na URL ("/obras/contratante/sinfra");
// "/obras/contratante/sinfra/medicoes", ".../a-receber", ".../siga" e ".../avisos".
export type AbaContratante = "obras" | "medicoes" | "a-receber" | "siga" | "avisos";
// As abas do Financeiro (04/12/2026, docs/adr/0023): o Em aberto e' a padrao e nao entra na URL ("/financeiro"); o
// Fechamento e' "/financeiro/fechamento". A vista, o ano, o mes, a metrica, o contratante e a obra vao na busca
// (?vista=comparar&ano=2026, ?contratante=sinfra, ?obra=7).
export type AbaFinanceiro = "em-aberto" | "fechamento";
// Vistas das Favoritas das Licitacoes (fatia 2 da #906). A lista e' a padrao e nao entra na URL.
export type VistaFavoritas = "lista" | "quadro" | "calendario";
// As duas vistas de Todas (fatia 3 da #906): as novas ("/licitacoes/todas", a padrao) e as de grande vulto
// ("/licitacoes/grande-vulto"). A busca e os filtros vao na busca do endereco (?q=ponte&tipo=Rodovia&ordem=valor).
export type VistaTodas = "novas" | "grande-vulto";

export type Rota =
  | { tela: "raiz" }
  | { tela: "inicio" }
  | { tela: "medicoes"; aba?: AbaMedicoes }
  | { tela: "avisos" }
  | { tela: "siga" }
  // a pagina de um processo do SIGA (04/12/2026, tela aprovada): "/siga/processos/7". O endereco de antes
  // ("/siga?processo=7") abre esta pagina e o App troca a URL pela canonica.
  | { tela: "siga-processo"; id: number }
  // Licitacoes (#908): duas paginas, cada uma no proprio endereco. "/licitacoes" e' a Triagem (a pagina padrao da
  // area) e "/licitacoes/favoritas", as Favoritas. As duas sao de quem tem `ver_licitacoes` (permissoes.ts). As
  // Favoritas tem tres vistas (fatia 2 da #906): a lista e' a padrao e nao entra na URL; "/licitacoes/favoritas/quadro"
  // e "/licitacoes/favoritas/calendario", com o mes na busca (?mes=2026-12)
  | { tela: "licitacoes" }
  | { tela: "licitacoes-favoritas"; vista?: VistaFavoritas }
  | { tela: "licitacoes-todas"; vista?: VistaTodas }
  // Resultados e Fontes (fatia 4 da #906): "/licitacoes/resultados" e "/licitacoes/fontes"
  | { tela: "licitacoes-resultados" }
  | { tela: "licitacoes-fontes" }
  | { tela: "documentos"; pagina?: PaginaDocumentos }
  | { tela: "documentos-empresa"; id: number; aba?: AbaDocumentos }
  | { tela: "obras"; aba?: AbaObras }
  // a pagina de um contratante (#805): "/obras/contratante/sinfra". A chave vem do servidor (`contratante_chave`)
  | { tela: "contratante"; chave: string; aba?: AbaContratante }
  // O Financeiro (docs/adr/0023): a aba Em aberto ("/financeiro") e a aba Fechamento ("/financeiro/fechamento"). Os
  // enderecos de antes ("/a-receber", "/fechamento", "/fechamento/comparacao", "/fechamento/contratantes") abrem a aba
  // certa, com a vista na busca (`buscaDoFinanceiroAntigo`), e o App troca a URL pela canonica.
  | { tela: "financeiro"; aba?: AbaFinanceiro }
  | { tela: "notas-envio"; id: number }
  | { tela: "obra"; id: number; aba: AbaObra }
  | { tela: "medicao"; obra: number; id: number }
  | { tela: "nova-medicao"; obra: number }
  | { tela: "ancoras-docusign" }
  | { tela: "admin"; aba?: AbaAdmin }
  | { tela: "conta" };

/** Filtros da tela, na busca da URL: `{ termina: "90" }` e' `?termina=90`. */
export type Busca = Record<string, string>;

/** De onde se chegou a um detalhe (obra): o "← Medicoes" do topo volta para la', com os filtros. */
/** De onde se veio. `rotulo`: o titulo da pagina de origem, para o "Voltar para…" de Minha conta. */
export type Origem = { tela: Rota["tela"]; href: string; rotulo?: string };
type EstadoHistorico = { origem?: Origem; entrada?: string };

const ABAS: readonly AbaObra[] = ["medicoes", "prazos", "reajuste", "documentos", "contrato"];
const ABAS_DOCUMENTOS: readonly AbaDocumentos[] = ["certidoes", "regularidade", "garantia"];
const PAGINAS_DOCUMENTOS: readonly PaginaDocumentos[] = ["certidoes", "regularidade", "garantias"];
const ABAS_CONTRATANTE: readonly AbaContratante[] = ["obras", "medicoes", "a-receber", "siga", "avisos"];
const ABAS_OBRAS: readonly AbaObras[] = ["contratantes", "todas", "andamento", "qdop"];
// As vistas de antes da #805: a Posicao era a tabela de todas as obras; o Resumo, os totais por contratante.
const ABAS_OBRAS_ANTIGAS: Record<string, AbaObras> = { posicao: "todas", resumo: "contratantes" };
const ABAS_ADMIN: readonly AbaAdmin[] = ["monitoramento", "conferencia", "usuarios", "auditoria", "cadastro", "envios"];
const ABAS_ADMIN_ANTIGAS: Record<string, AbaAdmin> = { saude: "monitoramento", reconciliacao: "conferencia", pendencias: "cadastro" };
const ABAS_MEDICOES: readonly AbaMedicoes[] = ["fila", "mes", "12-meses"];
// Os enderecos de Medicoes de antes do quadro (#643): o link guardado em e-mail ou favorito abre a tela.
const ABAS_MEDICOES_ANTIGAS: readonly string[] = ["anteriores", "iniciar", "em-andamento", "resumo", "sem-medicao", "planilha-gerada", "planilha-enviada", "boletim-recebido",
  "faturamento", "aguardando-nota", "enviar-nota", "aguardando-pagamento"];
// Links antigos (e-mails, favoritos) continuam abrindo a secao que absorveu a aba.
// A aba Notas saiu (mapa de 2026-09-28): as notas estao na medicao e na coluna Notas das medicoes da obra.
const ABA_ANTIGA: Record<string, AbaObra> = { ficha: "ficha", protocolo: "medicoes", notas: "medicoes", cronograma: "contrato", aditivos: "contrato" };

// Telas de um segmento so' ("/medicoes"), sem parametro, e os nomes antigos de cada uma.
// Bloco 9: "/engenharia" e "/sugestoes" sairam; por nao estarem aqui, caem na raiz (entrada do perfil).
const SIMPLES = ["inicio", "medicoes", "avisos", "siga", "licitacoes", "documentos", "obras", "financeiro", "ancoras-docusign", "admin", "conta"] as const;
type Simples = (typeof SIMPLES)[number];
const SIMPLES_ANTIGAS: Record<string, Simples> = {
  certidoes: "documentos",   // bloco 4: Certidoes virou Documentos de protocolo
  contratos: "obras",        // mapa de 2026-09-28: a URL diz o que o menu diz
};
// #748: a Carteira saiu. O Resumo e o QDOP foram para a lista de Obras; a Producao (faturado por mes) virou o
// Fechamento; o Custo virou coluna na aba Medicoes de cada obra. "/painel" e "/diretoria" eram a Carteira antes.
const CARTEIRA_ANTIGA: Record<string, Rota> = {
  resumo: { tela: "obras" }, qdop: { tela: "obras", aba: "qdop" }, producao: { tela: "financeiro", aba: "fechamento" },
  custo: { tela: "obras" },
};

function ehSimples(s: string): s is Simples {
  return (SIMPLES as readonly string[]).includes(s);
}

function ehAba(s: string): s is AbaObra {
  return (ABAS as readonly string[]).includes(s);
}

function ehAbaDocumentos(s: string): s is AbaDocumentos {
  return (ABAS_DOCUMENTOS as readonly string[]).includes(s);
}

function ehPaginaDocumentos(s: string | undefined): s is PaginaDocumentos {
  return s !== undefined && (PAGINAS_DOCUMENTOS as readonly string[]).includes(s);
}

function ehAbaContratante(s: string | undefined): s is AbaContratante {
  return s !== undefined && (ABAS_CONTRATANTE as readonly string[]).includes(s);
}

function ehAbaObras(s: string): s is AbaObras {
  return (ABAS_OBRAS as readonly string[]).includes(s);
}

function ehAbaAdmin(s: string): s is AbaAdmin {
  return (ABAS_ADMIN as readonly string[]).includes(s);
}

/** A chave de um contratante na URL: letras, digitos, ponto, traco e sublinhado (as chaves de orgao do cadastro). */
function ehChave(s: string | undefined): s is string {
  return s !== undefined && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(s);
}

function ehId(s: string): boolean {
  return /^[1-9][0-9]{0,14}$/.test(s);
}

export function parseRota(pathname: string): Rota {
  const partes = pathname.split("/").filter(p => p !== "");
  if (partes.length === 0) return { tela: "raiz" };
  const [a, b, c] = partes;
  if (partes.length === 1 && ehSimples(a)) return { tela: a };
  // O Financeiro (docs/adr/0023): "/financeiro/fechamento"; "/financeiro/em-aberto" abre a padrao. Os enderecos de antes
  // abrem a aba que ficou no lugar: "/a-receber" o Em aberto, "/fechamento" (e as abas dele) o Fechamento.
  if (a === "financeiro" && partes.length === 2 && (b === "fechamento" || b === "em-aberto")) {
    return b === "fechamento" ? { tela: "financeiro", aba: "fechamento" } : { tela: "financeiro" };
  }
  if (partes.length === 1 && a === "a-receber") return { tela: "financeiro" };
  if (a === "fechamento" && (partes.length === 1 || (partes.length === 2 && ehVistaAntigaDoFechamento(b)))) {
    return { tela: "financeiro", aba: "fechamento" };
  }
  if (partes.length === 1 && Object.prototype.hasOwnProperty.call(SIMPLES_ANTIGAS, a)) return { tela: SIMPLES_ANTIGAS[a] };
  // o Resumo das medicoes saiu (#925): o Mes mostra a mesma competencia, etapa por etapa
  if (partes.length === 1 && a === "resumo-medicoes") return { tela: "medicoes", aba: "mes" };
  if (partes.length === 1 && (a === "carteira" || a === "painel" || a === "diretoria")) return CARTEIRA_ANTIGA.resumo;
  if (a === "carteira" && partes.length === 2 && Object.prototype.hasOwnProperty.call(CARTEIRA_ANTIGA, b)) return CARTEIRA_ANTIGA[b];
  // Licitacoes (#908): "/licitacoes/favoritas"; a Triagem e' "/licitacoes" ("/licitacoes/triagem" tambem a abre, e o
  // App troca a URL pela canonica).
  if (a === "licitacoes" && partes.length === 2 && b === "favoritas") return { tela: "licitacoes-favoritas" };
  if (a === "licitacoes" && partes.length === 2 && b === "triagem") return { tela: "licitacoes" };
  // As vistas das Favoritas (fatia 2 da #906): o quadro e o calendario; ".../lista" abre a lista, a forma canonica
  if (a === "licitacoes" && partes.length === 3 && b === "favoritas" && (c === "quadro" || c === "calendario")) {
    return { tela: "licitacoes-favoritas", vista: c };
  }
  if (a === "licitacoes" && partes.length === 3 && b === "favoritas" && c === "lista") return { tela: "licitacoes-favoritas" };
  // Todas e Grande vulto (fatia 3 da #906): "/licitacoes/todas" e "/licitacoes/grande-vulto"; "/licitacoes/todas/novas"
  // e "/licitacoes/todas/grande-vulto" tambem abrem, e o App troca a URL pela canonica
  if (a === "licitacoes" && partes.length === 2 && b === "todas") return { tela: "licitacoes-todas" };
  if (a === "licitacoes" && partes.length === 2 && b === "resultados") return { tela: "licitacoes-resultados" };
  if (a === "licitacoes" && partes.length === 2 && b === "fontes") return { tela: "licitacoes-fontes" };
  if (a === "licitacoes" && partes.length === 2 && b === "grande-vulto") return { tela: "licitacoes-todas", vista: "grande-vulto" };
  if (a === "licitacoes" && partes.length === 3 && b === "todas" && (c === "novas" || c === "grande-vulto")) {
    return c === "novas" ? { tela: "licitacoes-todas" } : { tela: "licitacoes-todas", vista: c };
  }
  // As vistas de Obras (#805): "/obras/todas", "/obras/andamento", "/obras/qdop"; "Por contratante" e' "/obras". Os
  // enderecos de antes ("/obras/posicao", "/obras/resumo") abrem a vista que ficou no lugar.
  if (a === "obras" && partes.length === 2) {
    const vista = Object.prototype.hasOwnProperty.call(ABAS_OBRAS_ANTIGAS, b) ? ABAS_OBRAS_ANTIGAS[b] : b;
    if (ehAbaObras(vista)) return vista === "contratantes" ? { tela: "obras" } : { tela: "obras", aba: vista };
  }
  // A pagina do contratante (#805): "/obras/contratante/<chave>" e as abas dela ("/obras/contratante/<chave>/medicoes").
  // A aba padrao (".../obras") vira a forma canonica, sem a aba.
  if (a === "obras" && b === "contratante") {
    if (!ehChave(c) || partes.length > 4) return { tela: "raiz" };
    if (partes.length === 3) return { tela: "contratante", chave: c };
    const aba = partes[3];
    if (!ehAbaContratante(aba)) return { tela: "raiz" };
    return aba === "obras" ? { tela: "contratante", chave: c } : { tela: "contratante", chave: c, aba };
  }
  if ((a === "obras" || a === "contratos") && b !== undefined) {
    // So' inteiro positivo em decimal: "/obras/abc" e "/obras/1e3" nao sao obras, sao caminhos
    // desconhecidos. Number("") seria 0 e passaria sem isto. Ate' 15 digitos: cabe no inteiro seguro do
    // JS (2^53), entao o id nunca e' arredondado para OUTRA obra ao virar number.
    if (!ehId(b)) return { tela: "raiz" };
    const id = Number(b);
    if (c === undefined) return { tela: "obra", id, aba: "ficha" };
    // A medicao tem pagina propria, dentro da obra (NAVEGACAO.md › Arvore de telas).
    if (c === "medicoes" && partes.length === 4 && ehId(partes[3])) return { tela: "medicao", obra: id, id: Number(partes[3]) };
    // Nova medicao (2026-10-09): a etapa 1 (espelho) antes de a medicao existir.
    if (c === "medicoes" && partes.length === 4 && partes[3] === "nova") return { tela: "nova-medicao", obra: id };
    if (partes.length === 3 && Object.prototype.hasOwnProperty.call(ABA_ANTIGA, c)) {
      return { tela: "obra", id, aba: ABA_ANTIGA[c] };
    }
    if (partes.length === 3 && ehAba(c)) return { tela: "obra", id, aba: c };
  }
  // A Administracao tem abas; a padrao ("/admin/monitoramento") vira a forma canonica ("/admin"), que o App poe na URL.
  // Notas (2026-10-09): a lista e as que aguardam pagamento viraram abas de Medicoes (09/10/2026); os links antigos
  // ("/notas", "/notas/aguardando", com os filtros) abrem a aba e o App troca a URL pela canonica. O envio de um
  // protocolo continua com caminho proprio.
  if (a === "notas" && partes.length === 1) return { tela: "medicoes" };
  if (a === "notas" && partes.length === 2 && b === "aguardando") return { tela: "medicoes" };
  if (a === "notas" && partes.length === 3 && b === "envio" && ehId(c)) return { tela: "notas-envio", id: Number(c) };
  // As vistas de Medicoes (#925): "/medicoes/mes" e "/medicoes/12-meses"; a Fila e' "/medicoes". O Quadro do mes saiu
  // e abre o Mes; "/medicoes/anteriores", que a fila sem mes engoliu, volta para a Fila.
  if (a === "medicoes" && partes.length === 2 && (ABAS_MEDICOES as readonly string[]).includes(b)) {
    return b === "fila" ? { tela: "medicoes" } : { tela: "medicoes", aba: b as AbaMedicoes };
  }
  if (a === "medicoes" && partes.length === 2 && b === "quadro") return { tela: "medicoes", aba: "mes" };
  if (a === "medicoes" && partes.length === 2 && ABAS_MEDICOES_ANTIGAS.includes(b)) return { tela: "medicoes" };
  // As tres paginas de Documentos (#805): "/documentos" (Certidoes), "/documentos/regularidade", "/documentos/garantias".
  // "/documentos/certidoes" tambem abre as Certidoes, e o App troca a URL pela canonica.
  if (a === "documentos" && partes.length === 2 && ehPaginaDocumentos(b)) {
    return b === "certidoes" ? { tela: "documentos" } : { tela: "documentos", pagina: b };
  }
  // A empresa em Documentos (#161): "/documentos/3" e as outras abas; a padrao vira a forma canonica.
  if (a === "documentos" && b !== undefined && ehId(b) && partes.length <= 3) {
    if (partes.length === 2) return { tela: "documentos-empresa", id: Number(b) };
    if (ehAbaDocumentos(c)) return c === "certidoes" ? { tela: "documentos-empresa", id: Number(b) } : { tela: "documentos-empresa", id: Number(b), aba: c };
  }
  if (a === "siga" && b === "processos" && partes.length === 3 && ehId(c)) return { tela: "siga-processo", id: Number(c) };
  if (a === "admin" && partes.length === 2 && (ehAbaAdmin(b) || Object.prototype.hasOwnProperty.call(ABAS_ADMIN_ANTIGAS, b))) {
    const aba = ehAbaAdmin(b) ? b : ABAS_ADMIN_ANTIGAS[b];
    return aba === "monitoramento" ? { tela: "admin" } : { tela: "admin", aba };
  }
  return { tela: "raiz" };
}

const VISTAS_ANTIGAS_DO_FECHAMENTO: Record<string, string> = { meses: "", comparacao: "comparar", contratantes: "contratantes" };

function ehVistaAntigaDoFechamento(s: string): boolean {
  return Object.prototype.hasOwnProperty.call(VISTAS_ANTIGAS_DO_FECHAMENTO, s);
}

/** A busca com que um endereco de antes abre o Financeiro: as abas do Fechamento viraram vistas
 *  ("/fechamento/comparacao" e' `?vista=comparar`), e a aba Em aberto do contratante ("/obras/contratante/sinfra/a-receber")
 *  e' o Em aberto filtrado por ele. Nulo quando o endereco ja' e' do Financeiro. */
export function buscaDoFinanceiroAntigo(pathname: string, busca: Busca): Busca | null {
  const partes = pathname.split("/").filter(p => p !== "");
  if (partes[0] === "fechamento") {
    const vista = VISTAS_ANTIGAS_DO_FECHAMENTO[partes[1] ?? "meses"] ?? "";
    const { vista: _antiga, ...resto } = busca;
    return vista ? { ...resto, vista } : resto;
  }
  if (partes[0] === "a-receber") return busca;
  if (partes[0] === "obras" && partes[1] === "contratante" && partes[3] === "a-receber" && ehChave(partes[2])) {
    // a chave vai como veio: o Em aberto a casa com a do servidor sem diferenciar maiusculas (`chaveDoRecorte`)
    return { contratante: partes[2] };
  }
  // "/financeiro/em-aberto" e' a aba padrao: o endereco volta a ser "/financeiro", com a mesma busca
  if (partes[0] === "financeiro" && partes[1] === "em-aberto" && partes.length === 2) return busca;
  if (partes[0] === "financeiro" && partes.length === 1 && busca.aba === "fechamento") {
    const { aba: _aba, ...resto } = busca;
    return resto;
  }
  return null;
}

export function caminhoDe(r: Rota): string {
  switch (r.tela) {
    case "raiz": return "/";
    case "obra":
      // A ficha (padrao) NAO entra na URL: "/obras/7" e "/obras/7/ficha" sao a mesma pagina, e uma so
      // forma canonica evita dois historicos para um lugar.
      return r.aba === "ficha" ? `/obras/${r.id}` : `/obras/${r.id}/${r.aba}`;
    case "medicao": return `/obras/${r.obra}/medicoes/${r.id}`;
    case "nova-medicao": return `/obras/${r.obra}/medicoes/nova`;
    case "documentos-empresa": return r.aba && r.aba !== "certidoes" ? `/documentos/${r.id}/${r.aba}` : `/documentos/${r.id}`;
    case "obras": return r.aba && r.aba !== "contratantes" ? `/obras/${r.aba}` : "/obras";
    case "medicoes": return r.aba && r.aba !== "fila" ? `/medicoes/${r.aba}` : "/medicoes";
    case "contratante": return `/obras/contratante/${encodeURIComponent(r.chave)}${r.aba && r.aba !== "obras" ? `/${r.aba}` : ""}`;
    // as Certidoes ficam no endereco que a tela Documentos sempre teve: os links que ja' existem continuam canonicos
    case "documentos": return r.pagina && r.pagina !== "certidoes" ? `/documentos/${r.pagina}` : "/documentos";
    case "admin": return r.aba && r.aba !== "monitoramento" ? `/admin/${r.aba}` : "/admin";
    case "notas-envio": return `/notas/envio/${r.id}`;
    case "financeiro": return r.aba === "fechamento" ? "/financeiro/fechamento" : "/financeiro";
    case "siga-processo": return `/siga/processos/${r.id}`;
    case "licitacoes-favoritas": return r.vista && r.vista !== "lista" ? `/licitacoes/favoritas/${r.vista}` : "/licitacoes/favoritas";
    case "licitacoes-todas": return r.vista === "grande-vulto" ? "/licitacoes/grande-vulto" : "/licitacoes/todas";
    case "licitacoes-resultados": return "/licitacoes/resultados";
    case "licitacoes-fontes": return "/licitacoes/fontes";
    default: return `/${r.tela}`;
  }
}

/** Endereco completo: caminho, filtros (vazios nao entram) e secao. */
export function hrefDe(r: Rota, busca?: Busca, secao?: string): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(busca ?? {})) if (v !== "") q.set(k, v);
  const s = q.toString();
  return `${caminhoDe(r)}${s ? `?${s}` : ""}${secao ? `#${secao}` : ""}`;
}

/** Detalhe = tela de UM objeto, com breadcrumb e "← origem" (a obra e a medicao dela, a empresa em Documentos). */
export function ehDetalhe(r: Rota): boolean {
  return r.tela === "obra" || r.tela === "medicao" || r.tela === "nova-medicao" || r.tela === "documentos-empresa";
}

/** A origem que um detalhe guarda: a tela de onde se veio; dentro do mesmo detalhe (trocar de aba), a
 *  que ele ja' tinha. Tela sem origem (raiz) ou navegacao pelo menu nao guardam nada. */
export function origemPara(de: Rota, deHref: string, para: Rota, anterior: Origem | undefined, deTitulo?: string): Origem | undefined {
  // Minha conta (04/12/2026): chega-se dela de uma acao que envia e-mail (conectar a conta, cadastrar a assinatura) e o
  // "Voltar para…" leva de volta, com o titulo da pagina; pelo menu do avatar (`menu`), nao ha' origem
  if (para.tela === "conta") {
    if (de.tela === "conta") return anterior;
    if (de.tela === "raiz") return undefined;
    return { tela: de.tela, href: deHref, ...(deTitulo ? { rotulo: deTitulo } : {}) };
  }
  if (!ehDetalhe(para)) return undefined;
  if (ehDetalhe(de)) return anterior;
  if (de.tela === "raiz") return undefined;
  return { tela: de.tela, href: deHref };
}

/** Ha' de onde voltar? So' quando se chegou de uma tela que nao esta' no caminho da pagina (`alemDe`: as que estao; o
 *  trecho delas ja' volta sozinho, com os filtros). A pagina usa para nao desenhar vazia a linha do "← origem". */
export function temOrigem(origem: Origem | null, alemDe: Rota["tela"][]): origem is Origem {
  return origem !== null && !alemDe.includes(origem.tela);
}

/* ------------------------------------------------------------ estado da URL */

type Local = { caminho: string; busca: string; secao: string; origem: Origem | null; chave: string };

function chaveAtual(): string {
  const origem = (window.history.state as EstadoHistorico | null)?.origem;   // a marca da entrada nao muda a tela
  return `${window.location.pathname}${window.location.search}${window.location.hash}|${JSON.stringify(origem ?? null)}`;
}

function ler(): Local {
  const estado = (window.history.state ?? null) as EstadoHistorico | null;
  return { caminho: window.location.pathname, busca: window.location.search,
    secao: decodeURIComponent(window.location.hash.replace(/^#/, "")), origem: estado?.origem ?? null, chave: chaveAtual() };
}

let local: Local | null = null;
const ouvintes = new Set<() => void>();

// O LUGAR de cada pagina do historico. O navegador tenta devolver a rolagem no instante do Voltar, com a lista ainda em
// esqueleto (mais baixa que o lugar), e nao tenta de novo: a pessoa caia no alto. Aqui o lugar de cada entrada fica
// guardado ao sair dela e volta, no Voltar, no Avancar e no F5, quando a pagina tem altura para ele. Se a pessoa rolar,
// tocar ou teclar antes, ou passarem 10 s, a pagina fica onde esta'. O endereco com ancora (#passo-5) nao entra: a regra
// dele e' `useRolarAteSecao`.
const LIMITE_DO_LUGAR_MS = 10_000;
const ASSENTAR_MS = 2_000;                 // depois de caber: os blocos que ainda chegam em cima nao tiram a linha do lugar
const CHAVE_LUGARES = "dashboard:lugares";
const LUGARES_NO_F5 = 50;                  // as ultimas entradas que passam pelo F5
const lugares = new Map<string, number>();
let entrada = "";
let vez = 0;
/** Desiste de devolver o lugar; nulo quando nao ha' lugar sendo devolvido. */
let desistir: (() => void) | null = null;
let esperando = false;                     // o lugar ainda nao coube na pagina

const novaEntrada = () => `${Date.now().toString(36)}-${++vez}`;

/** A marca da entrada atual do historico; a que chegou sem ela (a primeira da aba) ganha uma. */
function entradaAtual(): string {
  const estado = window.history.state as EstadoHistorico | null;
  if (estado?.entrada) return estado.entrada;
  const nova = novaEntrada();
  window.history.replaceState({ ...estado, entrada: nova }, "");
  return nova;
}

/** Com o lugar ainda esperando a pagina (Voltar duas vezes seguidas), vale o que ja' estava guardado. */
function guardarLugar() { if (!esperando) lugares.set(entrada, window.scrollY); }

function devolverLugar(y: number) {
  desistir?.();
  if (y <= 0) { window.scrollTo({ top: 0, behavior: "instant" }); return; }
  const gestos = ["wheel", "touchstart", "keydown", "mousedown"];
  const raiz = document.documentElement;
  const tentar = () => {
    if (desistir !== parar) return;
    const cabe = raiz.scrollHeight - window.innerHeight;
    // enquanto nao cabe, o mais perto: a lista que voltou menor (a linha saiu dela) fica no fim, nao no alto
    window.scrollTo({ top: Math.min(y, cabe), behavior: "instant" });
    if (cabe < y - 1 || !esperando) return;
    esperando = false;
    window.clearTimeout(limite);
    limite = window.setTimeout(parar, ASSENTAR_MS);
  };
  const observador = new MutationObserver(tentar);
  let limite = window.setTimeout(parar, LIMITE_DO_LUGAR_MS);
  function parar() {
    desistir = null;
    esperando = false;
    observador.disconnect();
    window.clearTimeout(limite);
    raiz.style.removeProperty("overflow-anchor");
    for (const g of gestos) window.removeEventListener(g, parar);
  }
  desistir = parar;
  esperando = true;
  // a ancora do navegador seguraria a linha que estava a' vista na pagina pela metade, e nao o lugar guardado
  raiz.style.setProperty("overflow-anchor", "none");
  for (const g of gestos) window.addEventListener(g, parar, { passive: true });
  observador.observe(document.body, { childList: true, subtree: true });
  queueMicrotask(tentar);                  // depois de o React desenhar a pagina, antes de o navegador pinta-la
}

function gravarLugares() {
  guardarLugar();
  try { sessionStorage.setItem(CHAVE_LUGARES, JSON.stringify([...lugares].slice(-LUGARES_NO_F5))); } catch { /* sem armazenamento: o F5 comeca do alto */ }
}
function lerLugares() {
  try {
    for (const [k, y] of JSON.parse(sessionStorage.getItem(CHAVE_LUGARES) ?? "[]") as [string, number][]) lugares.set(k, y);
  } catch { /* idem */ }
}

// Onde se estava antes do ultimo movimento: o Voltar do navegador ja' trocou a URL quando o popstate chega, entao
// recusar a saida (rascunho) e' repor este endereco.
let ultimo: { href: string; estado: unknown } | null = null;

function marcarUltimo() {
  ultimo = { href: `${window.location.pathname}${window.location.search}${window.location.hash}`, estado: window.history.state ?? null };
}

function avisar() {
  local = ler();
  marcarUltimo();
  for (const f of ouvintes) f();
}

/** O instante em que a pessoa pediu a tela (o clique, o Voltar, o Avancar), para a medida de abertura (velocidade.ts): a
 *  lista que abre com a resposta de antes se desenha inteira ANTES do efeito que mede. Vale uma vez; o filtro da mesma tela e a
 *  troca que ninguem clicou (`substituir`) nao contam. */
let pedidaEm: number | null = null;
export function quandoFoiPedida(): number | null { const t = pedidaEm; pedidaEm = null; return t; }

/** So' a aba muda: Documentos, ou a mesma obra. */
const mesmaPagina = (a: Rota, b: Rota) => a.tela === b.tela && ("id" in a && a.id) === ("id" in b && b.id);

function aoVoltar() {
  guardarLugar();
  const anterior = ultimo, deOnde = anterior?.href.split(/[?#]/)[0] ?? "";
  const outroCaminho = !!anterior && window.location.pathname !== deOnde;
  const saida = { janela: true, mesmaPagina: mesmaPagina(parseRota(deOnde), parseRota(window.location.pathname)) };
  if (anterior && outroCaminho && !confirmarSaida(saida)) {
    window.history.pushState(anterior.estado, "", anterior.href);
    return;
  }
  if (outroCaminho) pedidaEm = performance.now();
  entrada = entradaAtual();
  avisar();
  if (window.location.hash) desistir?.(); else devolverLugar(lugares.get(entrada) ?? 0);
}

function assinar(f: () => void) {
  if (ouvintes.size === 0) {
    window.history.scrollRestoration = "manual";
    lerLugares();
    entrada = entradaAtual();
    marcarUltimo();
    window.addEventListener("popstate", aoVoltar);
    window.addEventListener("pagehide", gravarLugares);
    const y = lugares.get(entrada);        // o F5: a mesma entrada, com o lugar gravado na saida
    if (y !== undefined && !window.location.hash) devolverLugar(y);
  }
  ouvintes.add(f);
  return () => {
    ouvintes.delete(f);
    if (ouvintes.size > 0) return;
    desistir?.();
    window.removeEventListener("popstate", aoVoltar);
    window.removeEventListener("pagehide", gravarLugares);
  };
}

// O instantaneo so' muda quando a URL ou o estado mudam: o useSyncExternalStore compara por identidade.
function instantaneo(): Local {
  if (local === null || local.chave !== chaveAtual()) local = ler();
  return local;
}

/** `forcar`: a navegacao e' o desfecho de uma acao concluida (gerou, enviou, descartou): nao pergunta pelo rascunho. */
export type OpcoesIr = { busca?: Busca; secao?: string; menu?: boolean; forcar?: boolean };
/** Assinatura de `ir`, para as telas que recebem a navegacao por prop (e os testes, que passam um vazio). */
export type Ir = (destino: Rota, opcoes?: OpcoesIr) => void;

/** Leva a uma tela, empilhando historico (Voltar funciona). Clicar no lugar em que ja' se esta' nao
 *  empilha uma copia: dois "Voltar" para sair de um lugar clicado duas vezes ensinam a nao confiar no botao. */
export function ir(destino: Rota, opcoes: OpcoesIr = {}) {
  const href = hrefDe(destino, opcoes.busca, opcoes.secao);
  const aqui = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  // Ja' se esta' no endereco: com secao, leva de novo ate' ela (a pessoa rolou para longe e clicou o link
  // da secao outra vez); sem secao, nao empilha copia.
  if (href === aqui) { if (opcoes.secao) irParaSecao(opcoes.secao); return; }
  const de = parseRota(window.location.pathname);
  const outroCaminho = caminhoDe(destino) !== window.location.pathname;
  // Trocar de tela com formulario sujo pede confirmacao; filtro e secao da mesma tela nao.
  if (outroCaminho && !opcoes.forcar && !confirmarSaida({ mesmaPagina: mesmaPagina(de, destino) })) return;
  const anterior = ((window.history.state ?? null) as EstadoHistorico | null)?.origem;
  // para Minha conta, a origem guarda tambem a secao (o passo da medicao) e o titulo da pagina
  const paraConta = destino.tela === "conta";
  const origem = opcoes.menu ? undefined
    : origemPara(de, `${window.location.pathname}${window.location.search}${paraConta ? window.location.hash : ""}`, destino, anterior,
      paraConta ? document.title.replace(/ · grupolotufo$/, "") : undefined);
  guardarLugar();
  desistir?.();
  if (outroCaminho) pedidaEm = performance.now();
  entrada = novaEntrada();
  window.history.pushState({ ...(origem ? { origem } : {}), entrada }, "", href);
  // Tela (ou aba) nova comeca do topo; com secao, quem rola e' o App (a secao so' existe depois dos dados).
  if (!opcoes.secao && outroCaminho) window.scrollTo({ top: 0, behavior: "instant" });
  avisar();
}

/** Leva a um endereco guardado (a origem de um detalhe), com os filtros que ele tinha. */
export function irHref(href: string) {
  const u = new URL(href, window.location.origin);
  ir(parseRota(u.pathname), { busca: Object.fromEntries(u.searchParams), secao: u.hash.replace(/^#/, "") || undefined });
}

/** Troca a tela no lugar, mantendo filtros, secao e origem (redirect de rota antiga, raiz -> entrada). Opcoes:
 *  `busca`: os filtros passam a ser esses (a rota antiga que muda de dono, como os Avisos que abriam dentro de Obras);
 *  `secao`: a ancora passa a ser essa (o endereco antigo que cai numa etapa da medicao); vazia, o endereco fica sem ancora;
 *  `semBusca`: o destino nao leva os filtros do endereco de antes. */
export type OpcoesSubstituir = { busca?: Busca; secao?: string; semBusca?: boolean };
export function substituir(destino: Rota, opcoes: OpcoesSubstituir = {}) {
  const q = opcoes.busca ? new URLSearchParams(opcoes.busca).toString()
    : opcoes.semBusca ? "" : window.location.search.replace(/^\?/, "");
  const hash = opcoes.secao !== undefined ? opcoes.secao && `#${opcoes.secao}` : opcoes.semBusca ? "" : window.location.hash;
  window.history.replaceState(window.history.state, "", `${caminhoDe(destino)}${q ? `?${q}` : ""}${hash}`);
  pedidaEm = null;
  avisar();
}

/** Os filtros com que o endereco de antes dos Avisos ("/obras?avisos=1", de quando abriam dentro de Obras) abre a
 *  pagina Avisos (#805): o assunto (?familia=), a obra (?obra=) e o contratante (?c=, ou o ?orgao= mais antigo).
 *  `c=todas` era o padrao e sai; `nivel` e `agrupar` nao filtravam mais nada desde a #511 e ficam para tras, como os
 *  filtros que eram so' da lista de Obras. */
export function buscaDosAvisos(busca: Busca): Busca {
  const nova: Busca = {};
  const c = busca.c ?? busca.orgao ?? "";
  if (c && c !== "todas") nova.c = c;
  if (busca.familia) nova.familia = busca.familia;
  if (busca.obra) nova.obra = busca.obra;
  return nova;
}

/** O mes do calendario das Favoritas das Licitacoes (?mes=2026-12). Fora do padrao vira "" (o servidor mostra o mes
 *  de hoje). */
export function mesDaBusca(busca: Busca): string {
  return /^2\d{3}-(0[1-9]|1[0-2])$/.test(busca.mes ?? "") ? busca.mes : "";
}

/** O número, a competência e a série que a janela "Iniciar processo" (#151) manda pela busca da URL
 *  (?numero=25&competencia=2026-10&tipo=projeto). Valor fora do padrão vira "" (ignorado). */
export function medicaoDaBusca(busca: Busca): { numero: string; competencia: string; tipo: "projeto" | "" } {
  return {
    numero: /^[1-9][0-9]{0,2}$/.test(busca.numero ?? "") ? busca.numero : "",
    competencia: /^\d{4}-(0[1-9]|1[0-2])$/.test(busca.competencia ?? "") ? busca.competencia : "",
    tipo: busca.tipo === "projeto" ? "projeto" : "",
  };
}

/** Muda filtros da tela no lugar: `null` ou "" tira o filtro da URL. */
export function trocarBusca(mudancas: Record<string, string | null>) {
  const q = new URLSearchParams(window.location.search);
  for (const [k, v] of Object.entries(mudancas)) {
    if (v === null || v === "") q.delete(k); else q.set(k, v);
  }
  const s = q.toString();
  window.history.replaceState(window.history.state, "", `${window.location.pathname}${s ? `?${s}` : ""}${window.location.hash}`);
  avisar();
}

/** Rota corrente, filtros, secao e origem, e as funcoes de navegacao. */
export function useRota() {
  const l = useSyncExternalStore(assinar, instantaneo);
  const rota = useMemo(() => parseRota(l.caminho), [l.caminho]);
  const busca = useMemo<Busca>(() => Object.fromEntries(new URLSearchParams(l.busca)), [l.busca]);
  return { rota, busca, secao: l.secao, origem: l.origem, ir, substituir, trocarBusca, irHref };
}

/** Rola ate' a secao e poe o foco nela (quem navega por teclado continua dali, como numa ancora comum). */
function irParaSecao(id: string, focar = true): boolean {
  const el = document.getElementById(id);
  if (!el) return false;
  el.scrollIntoView({ block: "start" });
  if (focar) {
    if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
    el.focus({ preventScroll: true });
  }
  return true;
}

/** Leva a pagina ate' a secao da ancora (#notas, #emp-3) quando ela aparecer: a secao so' existe depois
 *  que os dados da tela chegam, e o que carrega acima dela ainda a empurra por um instante. Enquanto a
 *  tela assenta (ate' 2 s depois de achar), a pagina acompanha a secao; se a pessoa rolar, para de mexer. */
export function useRolarAteSecao(secao: string, chave: string) {
  useEffect(() => {
    if (!secao) return;
    let achouEm = 0;
    let parou = false;
    const parar = () => { parou = true; };
    const tentar = () => {
      if (parou) return;
      // o foco vai a secao uma vez, quando ela aparece; depois a pagina so' acompanha o que carrega acima
      if (!irParaSecao(secao, !achouEm)) return;
      if (!achouEm) achouEm = Date.now();
    };
    tentar();
    const obs = new MutationObserver(() => {
      tentar();
      if (achouEm && Date.now() - achouEm > 2000) obs.disconnect();
    });
    obs.observe(document.body, { childList: true, subtree: true });
    const limite = window.setTimeout(() => obs.disconnect(), 10000);
    for (const ev of ["wheel", "touchstart", "keydown", "mousedown"]) window.addEventListener(ev, parar, { passive: true });
    return () => {
      obs.disconnect();
      window.clearTimeout(limite);
      for (const ev of ["wheel", "touchstart", "keydown", "mousedown"]) window.removeEventListener(ev, parar);
    };
  }, [secao, chave]);
}

/** Clique "normal" (botao esquerdo, sem modificador): o unico que o roteador intercepta.
 *  Ctrl/Cmd+clique e botao do meio seguem para o navegador abrir em outra aba — e' para isso que os
 *  links sao <a href> de verdade, e nao botoes. */
export function cliqueSimples(ev: React.MouseEvent): boolean {
  return ev.button === 0 && !ev.metaKey && !ev.ctrlKey && !ev.shiftKey && !ev.altKey
    && !ev.defaultPrevented;
}
