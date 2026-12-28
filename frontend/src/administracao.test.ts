import { describe, expect, it } from "vitest";
import {
  acoesPorArea, agruparSequencias, areaDaAcao, campoDoErroDeUsuario, contagemCadastro, contagemConferencia, contagemMonitoramento,
  contatoTecnico, diaCurto, diaHora, filtrarEnvios, grupoInicial, gruposVisiveis, linhasDoGrupo, objetoDaCorrecaoDeNota, mudancaDoUsuario, objetoDoAcesso,
  pendenciasAgrupadas, porObra, rotaDoObjeto, rotuloAcao, rotuloObjeto, textoDaObra, usuariosOrdenados,
  type Conferencia, type Envio, type Evento, type Servico, type Usuario,
} from "./administracao";

const ev = (id: number, acao: string, criado_em: string, usuario_id: number | null): Evento =>
  ({ id, acao, entidade: null, criado_em, usuario_id });

const servico = (chave: Servico["chave"], nivel: Servico["nivel"]): Servico =>
  ({ chave, nome: chave, ancora: chave, nivel, estado: "x", selo: "x", tom: "neutro", atencao: null });

const obra = { contrato_id: 7, obra: "Rodovia MT-388", obra_numero: "082/2025" };
function conferenciaVazia(): Conferencia {
  return {
    hoje: "2026-12-04", desfeitas_desde: "2026-11-04", notas_sem_medicao: [], medicoes_sem_nf: [], divergencias: [],
    alocacoes_desfeitas: [], recebidas_sem_baixa: [], baixados_com_diferenca: [],
    totais: { alocacoes_desfeitas: 0 }, ha_mais: { alocacoes_desfeitas: false },
    fila_antiga: { arquivada: null, detectadas: [], notas: 0 }, rm: servico("rm", "ok"),
  };
}

const envio = (id: string, parte: Partial<Envio>): Envio => ({
  id, envio_id: null, tipo: "nota", codigo: "nota", meio: "sistema", quando: "2026-12-03T12:00:00Z", so_dia: false, conta: "Administração",
  para: [], copia: [], cco: [], assunto: null, lista_anexos: [], anexos: 0, contrato_id: null, obra: null, obra_numero: null,
  medicoes: [], ...parte,
});

describe("administração", () => {
  it("tempo: hoje, ontem, dia do ano e dia de outro ano, em Cuiabá", () => {
    expect(diaHora("2026-12-04T14:40:00Z", "2026-12-04")).toBe("hoje às 10:40");
    expect(diaHora("2026-12-03T20:05:00Z", "2026-12-04")).toBe("ontem às 16:05");
    expect(diaHora("2026-11-28T13:10:00Z", "2026-12-04")).toBe("28/11 às 09:10");
    expect(diaHora("2025-11-28T13:10:00Z", "2026-12-04")).toBe("28/11/2025 às 09:10");
    expect(diaHora(null)).toBe("—");
    expect(diaCurto("2026-11-28", "2026-12-04")).toBe("28/11");
    expect(diaCurto("2025-11-28", "2026-12-04")).toBe("28/11/2025");
  });

  it("monitoramento: a aba conta as falhas; sem falha, as atenções; nada a olhar, sem contagem", () => {
    expect(contagemMonitoramento([servico("rm", "ok"), servico("siga", "neutro")])).toBeNull();
    expect(contagemMonitoramento([servico("rm", "atencao"), servico("siga", "atencao")]))
      .toEqual({ n: 2, tom: "alerta", rotulo: "2 requer atenção" });
    expect(contagemMonitoramento([servico("rm", "falha"), servico("siga", "atencao")]))
      .toEqual({ n: 1, tom: "ruim", rotulo: "1 em falha" });
  });

  it("responsável técnico: o do cadastro, com o e-mail quando houver; sem ele, a frase sem nome", () => {
    expect(contatoTecnico({ nome: "Responsável Técnico", email: "responsavel@exemplo.com.br" }))
      .toBe("o responsável técnico, Responsável Técnico (responsavel@exemplo.com.br)");
    expect(contatoTecnico({ nome: "Responsável Técnico", email: null })).toBe("o responsável técnico, Responsável Técnico");
    expect(contatoTecnico(null)).toBe("o responsável técnico");
  });

  it("conferência: a aba conta só os grupos que pedem ação; o histórico e a fila antiga não entram", () => {
    const c = conferenciaVazia();
    expect(contagemConferencia(c)).toBe(0);
    c.notas_sem_medicao = [{ ...obra, nota_id: 1, numero: "501", serie: null, coligada: 1, empresa: null, emissao: null, valor_centavos: 100, campo_livre1: null }];
    c.alocacoes_desfeitas = [{ ...obra, id: 9, medicao_id: 70, desfeita_em: "2026-12-01 10:00:00", motivo_desfazer: "x", numero: "77",
                              serie: null, titulo: "Medição 3", estado: "recebida", vinculada_agora: false }];
    c.fila_antiga = { arquivada: null, notas: 0, detectadas: [{ ...obra, id: 4, numero: 2, tipo: "execucao", competencia: "2024-05",
                                                                valor_centavos: null, detectada_em: null }] };
    expect(contagemConferencia(c)).toBe(1);
    // a fila antiga aparece enquanto nao foi arquivada; depois, some
    expect(gruposVisiveis(c).map(g => g.id)).toContain("detectadas");
    c.fila_antiga.arquivada = { arquivada_em: "2026-12-04 10:00:00", usuario: "Administração", medicoes: 1, notas: 0 };
    expect(gruposVisiveis(c).map(g => g.id)).not.toContain("detectadas");
    // o grupo do endereco, se existe; senao, o primeiro com linhas
    expect(grupoInicial(c, "vinculos")).toBe("vinculos");
    expect(grupoInicial(c, "detectadas")).toBe("notas");
    expect(grupoInicial(conferenciaVazia(), undefined)).toBe("notas");
  });

  it("conferência: a medição sem nota que espera há mais dias úteis vem primeiro; recebidas, da mais antiga", () => {
    const c = conferenciaVazia();
    const med = (medicao_id: number, dias: number | null) => ({ ...obra, medicao_id, numero: medicao_id, tipo: "execucao", competencia: "2026-10",
      estado: "nota_emitida", rotulo_estado: "Nota emitida", titulo: `Medição ${medicao_id}`, valor_centavos: 100, desvinculada: false,
      parada: dias === null ? null : { desde: "2026-11-01", dias_uteis: dias, hoje: false, situacao: null } });
    c.medicoes_sem_nf = [med(1, 2), med(2, null), med(3, 9)];
    const ids = (l: unknown[]) => l.map(x => (x as { medicao_id: number }).medicao_id);
    expect(ids(linhasDoGrupo(c, "semnota"))).toEqual([3, 1, 2]);
    const rec = (medicao_id: number, recebida_em: string) => ({ ...obra, medicao_id, titulo: "M", competencia: null, recebida_em, nota_id: medicao_id,
      numero_nf: "1", serie: null, falta_centavos: 10, a_mao: true });
    c.recebidas_sem_baixa = [rec(1, "2026-11-20"), rec(2, "2026-10-01")];
    expect(ids(linhasDoGrupo(c, "recebidas"))).toEqual([2, 1]);
    expect(textoDaObra(obra)).toBe("082/2025 · Rodovia MT-388");
    expect(textoDaObra({ obra: null, obra_numero: null })).toBe("—");
  });

  it("usuários: ativos por nome e os inativos no fim; o erro da API aponta o campo", () => {
    const u = (id: number, nome: string, ativo: number): Usuario => ({ id, nome, email: `${id}@exemplo.com.br`, perfil: "engenharia", ativo });
    expect(usuariosOrdenados([u(1, "Zeta", 1), u(2, "Alfa", 0), u(3, "Beta", 1)]).map(x => x.id)).toEqual([3, 1, 2]);
    expect(campoDoErroDeUsuario("A senha precisa ter pelo menos 10 caracteres")).toBe("senha");
    expect(campoDoErroDeUsuario("Já existe um usuário com esse e-mail")).toBe("email");
    expect(campoDoErroDeUsuario("Erro interno")).toBeNull();
  });

  it("auditoria: a ação cai na área pelo prefixo, com as exceções antes; o filtro lista por área", () => {
    expect(areaDaAcao("auth.login")).toBe("Entrada e usuários");
    expect(areaDaAcao("medicao.estado")).toBe("Medição");
    expect(areaDaAcao("medicao.planilha_envio")).toBe("Envios");
    expect(areaDaAcao("protocolo.siga")).toBe("SIGA");
    expect(areaDaAcao("algo.novo")).toBe("Outros");
    expect(acoesPorArea(["medicao.estado", "auth.login", "algo.novo"]).map(g => g.area)).toEqual(["Entrada e usuários", "Medição", "Outros"]);
  });

  it("auditoria: três ou mais eventos da mesma pessoa, no mesmo minuto e na mesma área, viram uma linha", () => {
    const carga = [ev(10, "cadastro.contrato", "2026-12-02 14:06:10", 1), ev(9, "cadastro.orgao", "2026-12-02 14:06:09", 1),
                   ev(8, "cadastro.fiscal", "2026-12-02 14:06:05", 1)];
    const linhas = agruparSequencias([ev(11, "auth.login", "2026-12-02 14:07:00", 1), ...carga, ev(7, "cadastro.aplicar", "2026-12-02 14:05:00", 1)]);
    expect(linhas.map(l => l.tipo)).toEqual(["evento", "sequencia", "evento"]);
    const seq = linhas[1];
    expect(seq.tipo === "sequencia" && [seq.titulo, seq.eventos.length]).toEqual(["Carga de cadastro", 3]);
    // dois eventos nao bastam; outra pessoa quebra a sequencia
    expect(agruparSequencias(carga.slice(0, 2)).every(l => l.tipo === "evento")).toBe(true);
    expect(agruparSequencias([carga[0], { ...carga[1], usuario_id: 2 }, carga[2]]).every(l => l.tipo === "evento")).toBe(true);
    // a mesma acao repetida leva o nome dela
    const mesma = agruparSequencias([1, 2, 3].map(i => ev(i, "nf.alocar", "2026-12-02 14:06:00", null)));
    expect(mesma[0].tipo === "sequencia" && mesma[0].titulo).toBe(rotuloAcao("nf.alocar"));
  });

  it("cadastro: a aba conta documentos (agrupados), capas diferentes e avisos sem data; a obra junta as linhas", () => {
    const p = { documentos: [{ contrato_id: 7, obra: "A", falta: "Garantia", desde: "2026-10-14", aba: "prazos" as const }],
                sem_data: [{ contrato_id: null, obra: null, aviso: "Aviso" }],
                capa: [{ ...obra, medicao_id: 1, titulo: "Medição 1", campo: "Data-base", formato: "data" as const, na_capa: "2024-01-01",
                         no_cadastro: "2024-02-01", diferenca_centavos: null }], ultima_aplicacao: null };
    expect(contagemCadastro(p)).toBe(3);
    const g = porObra([{ contrato_id: null, obra: null, aviso: "x" }, { contrato_id: 7, obra: "A", aviso: "y" }, { contrato_id: 7, obra: "A", aviso: "z" }]);
    expect(g.map(x => [x.nome, x.itens.length])).toEqual([["A", 2], ["Sem obra", 1]]);
  });

  it("envios: os filtros combinam; a contagem de cada opção ignora o próprio filtro; a obra vale pela medição também", () => {
    const l = [envio("a", { tipo: "nota", contrato_id: 7 }), envio("b", { tipo: "espelho", meio: "externo", conta: "Outra" }),
               envio("c", { tipo: "nota", medicoes: [{ medicao_id: 1, contrato_id: 8, titulo: "M", competencia: null, obra: null, obra_numero: null }] })];
    expect(filtrarEnvios(l, { tipo: "nota" }).map(e => e.id)).toEqual(["a", "c"]);
    expect(filtrarEnvios(l, { tipo: "nota", meio: "externo" }).map(e => e.id)).toEqual([]);
    expect(filtrarEnvios(l, { tipo: "nota", meio: "externo" }, "tipo").map(e => e.id)).toEqual(["b"]);
    expect(filtrarEnvios(l, { obra: "8" }).map(e => e.id)).toEqual(["c"]);
    expect(filtrarEnvios(l, { conta: "Outra" }).map(e => e.id)).toEqual(["b"]);
  });

  it("auditoria: a troca de senha recusada mostra o motivo, a origem e o navegador", () => {
    expect(rotuloAcao("usuario.senha_recusada")).toBe("Troca de senha recusada");
    const depois = JSON.stringify({ origem: "10.0.0.12", navegador: "Edge 131", motivo: "Conta temporariamente suspensa" });
    expect(objetoDoAcesso({ acao: "usuario.senha_recusada", depois })).toBe("Conta temporariamente suspensa · Origem 10.0.0.12 · Edge 131");
    expect(objetoDoAcesso({ acao: "auth.login", depois })).toBe("Origem 10.0.0.12 · Edge 131");
  });

  it("auditoria: toda ação que o servidor grava tem rótulo; a desconhecida fica legível (B-11, 10/10/2026)", () => {
    // levantadas com grep de auditoria.registrar em backend/app (10/10/2026), mais as que scripts gravaram no banco
    const acoes = ["aditivo.assinar", "aditivo.atualizar", "aditivo.cancelar", "aditivo.carga", "aditivo.criar", "auth.login",
      "auth.login_falha", "auth.logout", "cadastro.aplicar", "cadastro.consorciadas", "cadastro.contrato", "cadastro.datas_base",
      "cadastro.entidade", "cadastro.espelho", "cadastro.fiscal", "cadastro.geral", "cadastro.instrumento", "cadastro.orgao",
      "cadastro.pleito", "cadastro.cronograma", "certidao.marcar_estado", "certidao.nao_se_aplica", "certidao.registrar", "certidao.arquivo_de_volta", "certidao_tipo.criar",
      "contrato.atualizar", "contrato.criar", "contrato.encerramento", "contrato.mudar_estado", "correio.assinatura",
      "correio.envio", "cronograma.nova_versao", "entidade.coligada_rm", "entidade.criar", "entidade.desativar", "envio.liberar", "envio.concluir", "envio.encerrar",
      "espelho.enviar", "espelho.envio_externo", "espelho.gerar", "frc.gerar", "medicao.criar", "medicao.documento", "medicao.estado",
      "medicao.faturada_legado", "medicao.final", "medicao.numero_orgao", "medicao.protocolo", "medicao.recebida_com_diferenca",
      "medicao.recebida_em",
      "medicao.remover_teste", "medicao.planilha_envio", "medicao.planilha_peca",
      "medicao.valor_atestado", "medicao.valor_protocolado", "nf.alocar", "nf.desalocar", "nota.conferencia", "nota.confirmacao",
      "nota.juntada", "nota.justificar", "nota.manual", "nota.validacao", "medicao.resposta_nota", "medicao.resposta_nota_tentativa", "notas.envio_externo", "pleito.anexo", "pleito.anexo_removido", "pleito.anexo_restaurado", "pleito.assinado",
      "pleito.criar", "pleito.corrigir", "pleito.curva_s", "pleito.curva_s_removida", "pleito.descartar", "pleito.enviar", "pleito.envio_externo", "pleito.montar", "prorrogacao.resposta", "protocolo.assinado", "protocolo.assinado_removido", "protocolo.criar",
      "protocolo.descartar", "protocolo.enviar", "protocolo.link", "protocolo.link_removido", "protocolo.montar",
      "protocolo.numero_orgao", "protocolo.peca", "protocolo.peca_removida", "protocolo.peca_restaurada", "protocolo.siga", "regularidade.competencia_corrigida",
      "regularidade.registrar", "rm.sincronizacao", "seguranca.alerta", "seguranca.alerta_resolvido", "seguranca.sentinela",
      "seguranca.sentinela.ponto", "siga.vinculo", "usuario.atualizar", "usuario.criar", "usuario.desbloquear",
      "usuario.senha_recusada", "usuario.senha_redefinida", "usuario.senha_trocada"];
    expect(acoes.filter(a => /[._]/.test(rotuloAcao(a)) || rotuloAcao(a) === a)).toEqual([]);
    expect(rotuloAcao("frc.gerar")).toBe("FRC gerada");
    expect(rotuloAcao("seguranca.alerta")).toBe("Alerta de segurança");          // issue #422
    expect(rotuloAcao("seguranca.sentinela")).toBe("Alerta da sentinela");          // issue #456
    expect(rotuloAcao("seguranca.sentinela.ponto")).toBe("Sentinela: ponto de leitura do log");
    expect(rotuloAcao("pleito.curva_s")).toBe("Curva S do pleito gerada");          // issue #293
    expect(rotuloAcao("pleito.curva_s_removida")).toBe("Curva S do pleito retirada");
    expect(rotuloAcao("medicao.valor_atestado")).toBe("Atestado alterado");
    expect(rotuloAcao("medicao.boletim_contrato_por_ocr")).toBe("Boletim com contrato de outra obra lido por OCR");
    expect(rotuloObjeto({ entidade: "boletim", entidade_id: "7" })).toBe("Boletim da medição");
    expect(rotuloAcao("envio.liberar")).toBe("Envio liberado à mão");
    expect(rotuloAcao("siga.vinculo")).toBe("Processo do SIGA ligado ao protocolo ou à medição");   // #327, #328
    expect(rotuloAcao("protocolo.siga")).toBe("Link do SIGA registrado");
    expect(rotuloAcao("medicao.recebida_com_diferenca")).toBe("Recebida com diferença dentro da tolerância");   // #35
    expect(rotuloAcao("medicao.recebida_em")).toBe("Data do recebimento pela baixa do RM");   // #842
    expect(rotuloAcao("medicao.planilha_envio")).toBe("Planilha e carta enviadas ao protocolo");   // #282
    expect(rotuloAcao("medicao.planilha_peca")).toBe("Peça da planilha e carta");
    expect(rotuloAcao("medicao.sem_boletim")).toBe("Espelho gerado sem boletim");   // #284
    expect(rotuloAcao("espelho.envio_externo")).toBe("Envio externo do espelho registrado");   // #798
    expect(rotuloAcao("medicao.reajuste_congelado")).toBe("Pedido do reajuste congelado no envio da planilha e carta");   // #590
    expect(rotuloAcao("algo.novo_aqui")).toBe("Algo novo aqui");
  });

  it("auditoria: o objeto é o nome que o servidor manda; sem nome, só o tipo, nunca o id do banco", () => {
    expect(rotuloObjeto({ entidade: "nota_fiscal", entidade_id: "41", objeto: "Nota 153 · 082/2025 · Rodovia" })).toBe("Nota 153 · 082/2025 · Rodovia");
    expect(rotuloObjeto({ entidade: "nota_fiscal", entidade_id: "41", objeto: null })).toBe("Nota fiscal");
    expect(rotuloObjeto({ entidade: "rm_sincronizacao", entidade_id: "49", objeto: null })).toBe("Sincronização com o RM");
    // a chave escrita do cadastro nao e' id do banco
    expect(rotuloObjeto({ entidade: "cadastro_geral", entidade_id: "sessao_analise" })).toBe("Cadastro geral: sessao analise");
    expect(rotuloObjeto({ entidade: null, entidade_id: null })).toBe("—");
  });

  it("auditoria: a mudança na conta de uma pessoa diz o que mudou", () => {
    const mudou = (antes: object | null, depois: object, acao = "usuario.atualizar") =>
      mudancaDoUsuario({ acao, antes: antes && JSON.stringify(antes), depois: JSON.stringify(depois) });
    expect(mudou({ perfil: "diretoria", ativo: 1 }, { perfil: "admin" })).toEqual({ acao: "Perfil alterado", detalhe: "de Diretoria para Administrador" });
    expect(mudou({ perfil: "diretoria", ativo: 1 }, { ativo: false })).toEqual({ acao: "Usuário desativado", detalhe: null });
    expect(mudou({ perfil: "diretoria", ativo: 0 }, { ativo: true })).toEqual({ acao: "Usuário reativado", detalhe: null });
    expect(mudou({ perfil: "diretoria", ativo: 0 }, { ativo: true, perfil: "engenharia" }))
      .toEqual({ acao: "Usuário reativado", detalhe: "de Diretoria para Engenharia" });
    expect(mudou(null, { nome: "Maria Exemplo", email: "maria@exemplo.com.br", perfil: "admin" }, "usuario.criar"))
      .toEqual({ acao: "Usuário criado", detalhe: "como Administrador" });
    // a conta Microsoft que passou a enviar pela pessoa, e de quem ela e' quando e' de outra
    const ligou = (depois: object) => mudou(null, depois, "correio.conta_conectada");
    expect(ligou({ conta: "maria@exemplo.com.br" })).toEqual({ acao: "Conta Microsoft conectada", detalhe: "com maria@exemplo.com.br" });
    expect(ligou({ conta: "jose@exemplo.com.br", login_de: "José Exemplo" }))
      .toEqual({ acao: "Conta Microsoft conectada", detalhe: "com jose@exemplo.com.br, o login de José Exemplo" });
    expect(ligou({ conta: null })).toEqual({ acao: "Conta Microsoft conectada", detalhe: "sem resposta da Microsoft sobre qual é a conta" });
    // gravado igual, registro ilegivel, outra acao: o nome comum da acao
    expect(mudou({ perfil: "admin", ativo: 1 }, { perfil: "admin" })).toBeNull();
    expect(mudancaDoUsuario({ acao: "usuario.atualizar", antes: "{", depois: null })).toBeNull();
    expect(mudou({ perfil: "admin" }, { perfil: "diretoria" }, "contrato.atualizar")).toBeNull();
    // no mesmo minuto, a linha juntada diz as mudancas que ha' dentro
    const e = (id: number, depois: object, ativo = 1) => ({ ...ev(id, "usuario.atualizar", "2026-12-02 14:06:00", 1),
      antes: JSON.stringify({ perfil: "diretoria", ativo }), depois: JSON.stringify(depois) });
    const [seq] = agruparSequencias([e(3, { ativo: true }, 0), e(2, { ativo: false }), e(1, { perfil: "admin" })]);
    expect(seq.tipo === "sequencia" && seq.resumo).toBe("usuário reativado, usuário desativado, perfil alterado");
  });

  it("auditoria: o objeto do evento leva à tela dele; sem tela, fica texto (#21)", () => {
    expect(rotaDoObjeto({ entidade: "contrato", entidade_id: "7" })).toEqual({ tela: "obra", id: 7, aba: "medicoes" });
    expect(rotaDoObjeto({ entidade: "medicao", entidade_id: "700", contrato_id: 7 })).toEqual({ tela: "medicao", obra: 7, id: 700 });
    expect(rotaDoObjeto({ entidade: "protocolo", entidade_id: "3", contrato_id: 7 })).toEqual({ tela: "obra", id: 7, aba: "medicoes" });
    expect(rotaDoObjeto({ entidade: "usuario", entidade_id: "2" })).toEqual({ tela: "admin", aba: "usuarios" });
    // medicao/protocolo cuja obra a API nao achou, objeto sem id, entidade sem tela
    expect(rotaDoObjeto({ entidade: "medicao", entidade_id: "700", contrato_id: null })).toBeNull();
    expect(rotaDoObjeto({ entidade: "protocolo", entidade_id: "3" })).toBeNull();
    expect(rotaDoObjeto({ entidade: "contrato", entidade_id: null })).toBeNull();
    expect(rotaDoObjeto({ entidade: "cadastro", entidade_id: "1" })).toBeNull();
    expect(rotaDoObjeto({ entidade: null, entidade_id: null })).toBeNull();
  });

  it("auditoria: a nota desconsiderada aparece com o motivo e a fonte (#638)", () => {
    expect(rotuloAcao("nota.desconsiderar")).toBe("Nota desconsiderada");
    expect(rotuloAcao("nota.reconsiderar")).toBe("Nota reconsiderada");
    const depois = JSON.stringify({ numero: "501", motivo: "cancelada na prefeitura e substituída", substituida_por: "NF 615",
                                    fonte: "comprovante da prefeitura." });
    expect(objetoDaCorrecaoDeNota({ acao: "nota.desconsiderar", depois }))
      .toBe("NF 501. Motivo: cancelada na prefeitura e substituída. Substituída por: NF 615. Fonte: comprovante da prefeitura.");
    expect(objetoDaCorrecaoDeNota({ acao: "nota.reconsiderar", depois: JSON.stringify({ numero: "501", fonte: "conferência" }) }))
      .toBe("NF 501. Fonte: conferência.");
    // outro evento, registro ilegivel ou sem a nota: fica o objeto comum
    expect(objetoDaCorrecaoDeNota({ acao: "nota.justificar", depois })).toBeNull();
    expect(objetoDaCorrecaoDeNota({ acao: "nota.desconsiderar", depois: "{" })).toBeNull();
    expect(objetoDaCorrecaoDeNota({ acao: "nota.desconsiderar", depois: null })).toBeNull();
    expect(objetoDaCorrecaoDeNota({ acao: "nota.desconsiderar", depois: "{}" })).toBeNull();
  });
});

describe("pendências de cadastro agrupadas", () => {
  const termo = (contrato_id: number, comp: string) => ({ contrato_id, obra: `Obra ${contrato_id}`,
    falta: `Termo de apostilamento da competência ${comp.slice(5)}/${comp.slice(0, 4)} não está no cadastro`, desde: comp, aba: "reajuste" });
  const garantia = { contrato_id: 7, obra: "Obra 7", falta: "Último registro da garantia venceu em 14/10/2026", desde: "2026-10-14", aba: "prazos" };

  it("o termo que falta mês a mês na mesma obra vira uma linha, com o intervalo e a contagem; o resto fica como veio", () => {
    const r = pendenciasAgrupadas([termo(7, "2026-01"), termo(7, "2025-11"), garantia, termo(7, "2025-12"), termo(8, "2026-01")] as never);
    expect(r.map(p => [p.contrato_id, p.falta, p.desde])).toEqual([
      [7, "Termo de apostilamento da competência entre 11/2025 e 01/2026 (3 competências) não está no cadastro", "2025-11"],
      [7, "Último registro da garantia venceu em 14/10/2026", "2026-10-14"],
      [8, "Termo de apostilamento da competência 01/2026 não está no cadastro", "2026-01"],
    ]);
  });
});
