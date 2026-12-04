import { pode } from "./permissoes";
import type { AbaContratante, AbaDocumentos, Busca, PaginaDocumentos, Rota, VistaFavoritas, VistaTodas } from "./rota";

// As paginas, a entrada, o titulo da aba e o caminho por perfil. Funcoes puras: a moldura (Moldura.tsx, Caminho.tsx)
// so' desenha o que sai daqui. O MENU e' o da moldura do kit (menuMoldura.ts, 03/12/2026), que acende o item pela
// pagina daqui (`itemDe`); o menu em areas de 18/11/2026 (#805, #814) saiu com ele.
//
// CAMINHO (#805, #814): a pagina antiga diz no alto onde se esta', da area ate' o objeto, cada trecho um link
// ("Obras › SINFRA › MT-388"). `trechosDe` monta o caminho; o nome do objeto (obra, contratante, empresa) vem da pagina
// que ja' o tem carregado (nomesDoCaminho.ts). A pagina refeita no kit traz o proprio caminho (`CabecaPagina`), e o que
// era so' dela sai daqui (acabamento da moldura, 04/12/2026).

export type Perfil = "engenharia" | "diretoria" | "admin";

/** As paginas do menu. */
export type ItemMenu = "inicio" | "medicoes" | "obras" | "financeiro" | "avisos" | "siga"
  | "licitacoes" | "licitacoes-favoritas" | "licitacoes-todas" | "licitacoes-resultados" | "licitacoes-fontes" | "certidoes" | "regularidade" | "garantias" | "ancoras-docusign" | "admin" | "conta";
export type IdArea = "painel" | "obras" | "licitacoes" | "documentos" | "sistema";

export const ROTULO: Record<ItemMenu, string> = {
  inicio: "Início", medicoes: "Medições", obras: "Obras", financeiro: "Financeiro",
  avisos: "Avisos", siga: "SIGA", licitacoes: "Triagem", "licitacoes-favoritas": "Favoritas",
  "licitacoes-todas": "Todas", "licitacoes-resultados": "Resultados", "licitacoes-fontes": "Fontes",
  certidoes: "Certidões", regularidade: "Regularidade mensal",
  garantias: "Garantias", "ancoras-docusign": "Âncoras DocuSign", admin: "Administração", conta: "Minha conta",
};

export type Area = { id: IdArea; rotulo: string; paginas: readonly ItemMenu[] };

/** As areas do `Caminho` das paginas que ainda sao da identidade antiga (o menu e' o da moldura, menuMoldura.ts).
 *  A pagina refeita no kit traz o proprio caminho no cabecalho (`CabecaPagina`) e a area dela sai daqui (acabamento da
 *  moldura, 04/12/2026): Medicoes, Financeiro, SIGA e Administracao ja' sairam. Os Avisos ficaram sem area (a do menu
 *  antigo, "Prazos e avisos", nao existe no menu da moldura): o caminho deles e' so' o nome da pagina. */
export const AREAS: readonly Area[] = [
  { id: "painel", rotulo: "Painel", paginas: ["inicio"] },
  { id: "obras", rotulo: "Obras", paginas: ["obras"] },
  // Licitacoes (#908): a Triagem e' a pagina padrao da area ("/licitacoes")
  { id: "licitacoes", rotulo: "Licitações", paginas: ["licitacoes", "licitacoes-favoritas", "licitacoes-todas", "licitacoes-resultados", "licitacoes-fontes"] },
  { id: "documentos", rotulo: "Documentos", paginas: ["certidoes", "regularidade", "garantias"] },
  // "Sistema", o grupo do menu da moldura. A Administracao e Minha conta (04/12/2026) foram refeitas no kit e escrevem o
  // proprio cabecalho; Minha conta abre pelo menu do avatar e nao tem caminho no alto
  { id: "sistema", rotulo: "Sistema", paginas: ["ancoras-docusign"] },
];

// O RECORTE de cada perfil, o mesmo de antes do menu em areas: nenhuma permissao mudou com ele (#814).
// Medicoes (#643): um item so' no menu, que abre a fila de trabalho.
// Decisao 3 do mapa: a diretoria sem Medicoes no menu (a rota continua abrindo). #748: o Fechamento para todos os perfis.
// #749: o Resumo das medicoes (so' leitura: a etapa da medicao de cada obra na competencia) para todos os perfis; a
// diretoria continua sem o item Medicoes, que e' a tela de quem opera.
// #925 (docs/adr/0024): o Resumo saiu e a diretoria TROCOU o item dele pelo item Medicoes, que abre para ela no Mes
// (so' leitura: sem botao de ato, so' "Próximo: <ato>"). Nao e' ganho de acesso: o que o Resumo mostrava o Mes mostra.
// O Inicio voltou (decisao do dono, 08/10/2026): e' a entrada de todos os perfis, no alto do menu.
// O SIGA (#829, decisao do dono de 19/11/2026) nao e' recorte de perfil: e' a permissao `ver_siga` que o servidor
// informa em /api/auth/eu (permissoes.ts), a mesma que decide a rota da tela, a busca e a aba do contratante.
// As Licitacoes (#908) tambem: a area e as duas paginas dela (Triagem e Favoritas) sao de quem tem `ver_licitacoes`.
// Por decisao do dono de 24/11/2026 (#906), o servidor a da' so' ao administrador; a diretoria e a engenharia nao tem
// a area.
type Recorte = "inicio" | "medicoes" | "obras" | "avisos" | "siga" | "licitacoes" | "documentos" | "financeiro"
  | "ancoras-docusign" | "admin";
const DO_PERFIL: Record<Perfil, readonly Recorte[]> = {
  engenharia: ["inicio", "medicoes", "avisos", "documentos", "obras", "financeiro", "ancoras-docusign"],
  diretoria: ["inicio", "medicoes", "avisos", "documentos", "obras", "financeiro"],
  admin: ["inicio", "medicoes", "avisos", "documentos", "obras", "financeiro", "ancoras-docusign", "admin"],
};
// De que recorte cada pagina depende. As paginas que nasceram com as areas herdam o de uma tela que o perfil ja' via:
// o Financeiro (as abas Em aberto e Fechamento) e' de todos os perfis, como o Fechamento desde a #748; Certidoes, Regularidade mensal e
// Garantias eram as tres abas de Documentos; a Minha conta sempre foi de todos (pelo avatar do topo).
const RECORTE_DA_PAGINA: Record<ItemMenu, Recorte | null> = {
  inicio: "inicio", medicoes: "medicoes", obras: "obras", financeiro: "financeiro",
  avisos: "avisos", siga: "siga", licitacoes: "licitacoes", "licitacoes-favoritas": "licitacoes",
  "licitacoes-todas": "licitacoes", "licitacoes-resultados": "licitacoes", "licitacoes-fontes": "licitacoes",
  certidoes: "documentos", regularidade: "documentos",
  garantias: "documentos", "ancoras-docusign": "ancoras-docusign", admin: "admin", conta: null,
};

function perfilDe(p: string): Perfil {
  return p === "diretoria" || p === "admin" ? p : "engenharia";
}

/** Tela de entrada do perfil: "/" e caminho desconhecido levam a ela. O Inicio, para todos (08/10/2026). */
export function entradaDe(_perfil: string): Rota {
  return { tela: "inicio" };
}

/** O perfil tem a pagina no menu? `permissoes`: as que o servidor informou (o SIGA e' de quem tem `ver_siga`; as
 *  Licitacoes, de quem tem `ver_licitacoes`). */
export function temPagina(perfil: string, i: ItemMenu, permissoes: readonly string[] = []): boolean {
  const recorte = RECORTE_DA_PAGINA[i];
  if (recorte === "siga") return pode({ permissoes }, "ver_siga");
  if (recorte === "licitacoes") return pode({ permissoes }, "ver_licitacoes");
  return recorte === null || DO_PERFIL[perfilDe(perfil)].includes(recorte);
}

const PAGINA_DOCUMENTOS: Record<PaginaDocumentos, ItemMenu> = { certidoes: "certidoes", regularidade: "regularidade", garantias: "garantias" };
// a aba da pagina da empresa e a pagina de Documentos que trata do mesmo assunto
const PAGINA_DA_ABA_DA_EMPRESA: Record<AbaDocumentos, PaginaDocumentos> = { certidoes: "certidoes", regularidade: "regularidade", garantia: "garantias" };

/** O endereco de cada pagina do menu. */
export function rotaDoItem(i: ItemMenu): Rota {
  switch (i) {
    case "certidoes": return { tela: "documentos" };
    case "regularidade": return { tela: "documentos", pagina: "regularidade" };
    case "garantias": return { tela: "documentos", pagina: "garantias" };
    default: return { tela: i };
  }
}

/** A pagina do menu que fica acesa: a propria tela e tudo abaixo dela (Obras no contratante e na obra; a pagina de
 *  Documentos na empresa, pela aba). A medicao, a nova medicao e o envio da nota sao da area Medicoes, de quem opera;
 *  para o perfil sem Medicoes no menu (a diretoria), a medicao acende Obras, por onde ele chega a ela. */
export function itemDe(r: Rota, perfil?: string): ItemMenu | null {
  switch (r.tela) {
    case "raiz": return null;
    case "obra": case "contratante": return "obras";
    case "documentos": return PAGINA_DOCUMENTOS[r.pagina ?? "certidoes"];
    case "documentos-empresa": return PAGINA_DOCUMENTOS[PAGINA_DA_ABA_DA_EMPRESA[r.aba ?? "certidoes"]];
    case "medicao": case "nova-medicao": return perfil !== undefined && !temPagina(perfil, "medicoes") ? "obras" : "medicoes";
    case "notas-envio": return "medicoes";
    case "siga-processo": return "siga";
    default: return r.tela;
  }
}

/** Nome da tela, como o menu e o titulo da aba do navegador dizem. */
export function tituloDe(tela: Rota["tela"]): string {
  switch (tela) {
    case "raiz": return "grupolotufo";
    case "obra": return "Obra";
    case "documentos": case "documentos-empresa": return "Documentos";
    case "medicao": return "Medição";
    case "nova-medicao": return "Nova medição";
    case "notas-envio": return "Enviar a nota";
    case "contratante": return "Obras";
    case "siga-processo": return "Processo";
    default: return ROTULO[tela];
  }
}

/* ------------------------------------------------------------------ caminho */

/** Um trecho do caminho. `para` e' o endereco dele (com a `busca`, quando o trecho guarda filtro); `titulo` marca o
 *  trecho da pagina ou do objeto em que se esta', que a barra do topo escreve como titulo; depois dele so' vem a
 *  vista (a aba). `area` marca o trecho que e' so' a area: ele leva a' primeira pagina dela. */
export type Trecho = { rotulo: string; para?: Rota; busca?: Busca; titulo?: boolean; area?: boolean };

/** Os nomes que so' a pagina sabe, porque ja' carregou o objeto. Sem eles o trecho sai com o nome do tipo ("Obra"). */
export type NomesDoCaminho = {
  contratante?: { nome: string; chave?: string | null } | null;
  obra?: string | null;
  medicao?: string | null;
  empresa?: string | null;
  processo?: string | null;
  /** o nome da vista que sai do dado: a comparacao do Fechamento se chama pelos dois anos que o servidor manda
   *  ("2026 × 2025"). So' vale na rota dessa vista (`vistaDe`). */
  vista?: string | null;
};

// As vistas (abas) que entram no caminho como ultimo trecho. A vista padrao de cada pagina nao entra, como nao entra na
// URL. Os nomes sao os das abas de cada pagina.
const VISTAS_DE_MEDICOES: Record<string, string> = { mes: "Mês", "12-meses": "12 meses" };
const VISTAS_DE_OBRAS: Record<string, string> = { todas: "Todas as obras", andamento: "Andamento", qdop: "QDOP" };
const ABAS_DA_OBRA: Record<string, string> = { medicoes: "Medições", prazos: "Prazos", reajuste: "Reajuste", documentos: "Documentos", contrato: "Contrato" };
const ABAS_DO_CONTRATANTE: Record<Exclude<AbaContratante, "obras">, string> = {
  medicoes: "Medições", "a-receber": "Em aberto", siga: "Processos no SIGA", avisos: "Avisos",
};
const ABAS_DA_ADMINISTRACAO: Record<string, string> = {
  conferencia: "Conferência com o RM", usuarios: "Usuários", auditoria: "Auditoria", cadastro: "Cadastro", envios: "Envios",
};
// As vistas das Favoritas das Licitacoes (fatia 2 da #906); a lista e' a padrao
export const VISTAS_DAS_FAVORITAS: Record<VistaFavoritas, string> = { lista: "Lista", quadro: "Quadro", calendario: "Calendário" };
// As vistas de Todas (fatia 3 da #906); as novas sao a padrao
export const VISTAS_DE_TODAS: Record<VistaTodas, string> = { novas: "Todas", "grande-vulto": "Grande vulto" };

/** O nome da vista da rota, quando ela nao e' a padrao: e' o ultimo trecho do caminho e entra no titulo da aba do
 *  navegador ("Obras · QDOP"). `_nomes.vista`: o nome que a pagina publica, para a vista que se chama pelo dado (hoje
 *  nenhuma: a comparacao do Fechamento, que se chamava pelos anos, virou a vista "Comparar" do Financeiro). */
export function vistaDe(r: Rota, _nomes: NomesDoCaminho = {}): string | undefined {
  switch (r.tela) {
    case "medicoes": return r.aba ? VISTAS_DE_MEDICOES[r.aba] : undefined;
    case "obras": return r.aba ? VISTAS_DE_OBRAS[r.aba] : undefined;
    case "obra": return ABAS_DA_OBRA[r.aba];
    case "contratante": return r.aba && r.aba !== "obras" ? ABAS_DO_CONTRATANTE[r.aba] : undefined;
    case "admin": return r.aba ? ABAS_DA_ADMINISTRACAO[r.aba] : undefined;
    case "financeiro": return r.aba === "fechamento" ? "Fechamento" : undefined;
    case "licitacoes-favoritas": return r.vista && r.vista !== "lista" ? VISTAS_DAS_FAVORITAS[r.vista] : undefined;
    case "licitacoes-todas": return r.vista === "grande-vulto" ? VISTAS_DE_TODAS["grande-vulto"] : undefined;
    default: return undefined;
  }
}

/** O caminho da rota, da area ate' onde se esta'. O ultimo trecho e' onde se esta'; os de antes sao links.
 *  - A area leva a' primeira pagina dela que o perfil tem; a area que e' a propria pagina (Obras) aparece uma vez so'.
 *  - A obra fica dentro do contratante: "Obras › SINFRA › MT-388". A medicao, refeita no kit, escreve o caminho dela.
 *  - A pagina sem area (os Avisos) e a pagina refeita (que nao desenha este caminho) saem so' com o proprio nome.
 *  - `busca` nao muda mais o caminho: servia ao historico do SIGA (?processo=7), que virou a pagina do processo
 *    (04/12/2026). Fica na assinatura porque o Caminho ainda a passa. */
export function trechosDe(r: Rota, opcoes: { perfil?: string; permissoes?: readonly string[]; nomes?: NomesDoCaminho; busca?: Busca } = {}): Trecho[] {
  const { perfil = "admin", permissoes = [], nomes = {} } = opcoes;
  if (r.tela === "raiz") return [];
  const vista = vistaDe(r, nomes);
  const fim: Trecho[] = vista ? [{ rotulo: vista, para: r }] : [];

  // os tres niveis de Obras, comuns ao contratante, a' obra e a' medicao
  const obras: Trecho = { rotulo: ROTULO.obras, para: { tela: "obras" } };
  // a obra sem orgao no cadastro nao tem contratante (o trecho nao aparece); o orgao sem chave, so' o nome, sem link
  const contratante = (): Trecho[] => nomes.contratante?.nome
    ? [{ rotulo: nomes.contratante.nome, para: nomes.contratante.chave ? { tela: "contratante", chave: nomes.contratante.chave } : undefined }]
    : [];
  switch (r.tela) {
    case "contratante":
      return [obras, { rotulo: nomes.contratante?.nome ?? "Contratante", para: { tela: "contratante", chave: r.chave }, titulo: true }, ...fim];
    case "obra":
      return [obras, ...contratante(), { rotulo: nomes.obra ?? "Obra", para: { tela: "obra", id: r.id, aba: "ficha" }, titulo: true }, ...fim];
    default: break;
  }

  // as outras: a area, a pagina do menu e o que houver abaixo dela
  const item = itemDe(r);
  const area = item === null ? undefined : AREAS.find(a => a.paginas.includes(item));
  // A pagina sem area (os Avisos; o envio da nota, que redireciona para a medicao) sai so' com o proprio nome. E' tambem
  // a reserva da tela que entrar no tipo `Rota` sem area: o caminho nao derruba a pagina.
  if (item === null || area === undefined) return [{ rotulo: tituloDe(r.tela) || "grupolotufo", para: r, titulo: true }];
  const pagina: Trecho = { rotulo: ROTULO[item], para: rotaDoItem(item) };
  const inicio: Trecho[] = [];
  if (area.rotulo !== ROTULO[item]) {
    // A area leva a' primeira pagina dela no menu do perfil. Quando essa pagina e' a propria (Financeiro no
    // Fechamento; para a diretoria, Medicoes no Resumo das medicoes e Sistema na Minha conta), o trecho e' so' texto:
    // o link levaria para onde ja' se esta', ou para onde o trecho da pagina, logo depois, ja' leva.
    const primeira = area.paginas.find(i => temPagina(perfil, i, permissoes));
    const leva = primeira && primeira !== item ? rotaDoItem(primeira) : undefined;
    inicio.push({ rotulo: area.rotulo, para: leva, area: true });
  }
  if (r.tela === "documentos-empresa") return [...inicio, pagina, { rotulo: nomes.empresa ?? "Empresa", para: r, titulo: true }];
  return [...inicio, { ...pagina, titulo: true }, ...fim];
}

/** O perfil por extenso, como a tela de Usuarios escreve (F-51): "admin" cru nao aparece na interface. */
const ROTULO_PERFIL: Record<string, string> = { engenharia: "Engenharia", diretoria: "Diretoria", admin: "Administrador" };
export function rotuloPerfil(perfil: string): string { return ROTULO_PERFIL[perfil] ?? perfil; }
