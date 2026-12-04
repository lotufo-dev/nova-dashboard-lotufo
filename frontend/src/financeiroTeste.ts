import type {
  APartes, GrupoEmAberto, LinhaEmAberto, MedicaoDoMes, MesDoAno, Numeros, ObraDoMes, RespostaEmAberto, RespostaFechamento,
} from "./financeiroDados";
import type { Parada } from "./parada";

// As respostas do Financeiro (GET /api/a-receber e GET /api/fechamento) para os testes da tela. Tudo inventado: obras,
// orgaos, notas e valores ficticios; o formato e' o do servidor (app/a_receber.py e app/fechamento.py).

export const parada = (dias_uteis: number, extra: Partial<Parada> = {}): Parada => ({
  desde: "2026-11-10", dias_uteis, hoje: false, situacao: "andamento", revisao: null, ...extra });

export const linha = (extra: Partial<LinhaEmAberto> & Pick<LinhaEmAberto, "medicao_id" | "valor_centavos">): LinhaEmAberto => ({
  tipo_aberto: "nota", nota_id: extra.medicao_id + 100, numero: String(extra.medicao_id + 100), nota_valor_centavos: null,
  paga_em_parte: false, sem_atualizacao_desde: null, contrato_id: 7, obra: "Ponte do Rio Exemplo", obra_numero: "OB-01",
  medicao_numero: 3, tipo: "medicao", competencia: "2026-10", protocolo_em: "2026-11-10", emitida_em: "2026-11-05",
  processo: { tipo: "processo", numero: "2026/0001" }, parada: parada(12), orgao_pagou_em: null, ...extra,
});

export const aParteVazia = (): APartes => ({
  notas_sem_medicao: [], notas_sem_medicao_centavos: 0, anteriores: [], anteriores_centavos: 0, sem_atualizacao: null, pares: [] });

const grupo = (contratante: string, chave: string | null, linhas: LinhaEmAberto[], a_parte = aParteVazia()): GrupoEmAberto => {
  const por_ano: Record<string, number> = {};
  for (const l of linhas) por_ano[l.competencia.slice(0, 4)] = (por_ano[l.competencia.slice(0, 4)] ?? 0) + l.valor_centavos;
  return { contratante, chave, quantidade: linhas.length, em_aberto_centavos: linhas.reduce((a, l) => a + l.valor_centavos, 0), por_ano, linhas, a_parte };
};

/** Tres contratantes: a SINFRA com uma nota de 2026 e uma medicao de 2025 sem nota, a prefeitura com um repasse do
 *  consorcio e um orgao sem chave no cadastro. A SINFRA tem uma nota sem medicao a' parte. */
export function emAberto(extra: Partial<RespostaEmAberto> = {}): RespostaEmAberto {
  const solta = { nota_id: 501, numero: "501", contrato_id: 7, obra: "Ponte do Rio Exemplo", obra_numero: "OB-01", emissao: "2026-11-20",
    valor_centavos: 3000000, paga_em_parte: false };
  const aParteSinfra: APartes = { ...aParteVazia(), notas_sem_medicao: [solta], notas_sem_medicao_centavos: 3000000,
    pares: [{ nota_id: 501, nota_numero: "501", contrato_id: 7, obra: "Ponte do Rio Exemplo", obra_numero: "OB-01", medicao_id: 12,
      medicao_numero: 2, tipo: "medicao", competencia: "2025-11" }] };
  const sinfra = grupo("SINFRA", "sinfra", [
    linha({ medicao_id: 11, valor_centavos: 15000000 }),
    linha({ medicao_id: 12, valor_centavos: 5000000, tipo_aberto: "sem_nota", nota_id: null, numero: null, medicao_numero: 2,
      competencia: "2025-11", protocolo_em: "2025-12-01", emitida_em: null, processo: null, parada: parada(40) }),
  ], aParteSinfra);
  const prefeitura = grupo("Prefeitura de Exemplo", "pref-exemplo", [
    linha({ medicao_id: 21, valor_centavos: 2000000, tipo_aberto: "repasse", contrato_id: 8, obra: "Escola Modelo", obra_numero: "OB-02",
      orgao_pagou_em: "2026-11-25", processo: { tipo: "oficio", numero: "0410/2026" }, parada: null }),
  ]);
  const semChave = grupo("Órgão Sem Cadastro", null, [
    linha({ medicao_id: 31, valor_centavos: 1000000, contrato_id: 9, obra: "Posto Exemplo", obra_numero: null }),
  ]);
  const contratantes = [sinfra, prefeitura, semChave];
  return {
    anos: ["2025", "2026"], hoje: "2026-12-04", baixas_rm: { lidas_em: "2026-12-04T08:10", atrasadas: false }, obra: null,
    total_a_receber_liberado: true, em_aberto_centavos: 23000000, por_ano: { 2025: 5000000, 2026: 18000000 }, quantidade: 4,
    a_parte: aParteSinfra, contratantes, ...extra,
  };
}

const numeros = (medido: number, aprovado: number, protocolado: number, recebido: number | null, aberto: number | null): Numeros => ({
  medido_centavos: medido, aprovado_centavos: aprovado, protocolado_centavos: protocolado, recebido_centavos: recebido,
  em_aberto_centavos: aberto, aprovado_com_pedido_centavos: aprovado, pedido_do_aprovado_centavos: aprovado,
  abaixo_do_pedido_centavos: 0,
});

const medicaoDoMes = (competencia: string, n: Numeros, extra: Partial<MedicaoDoMes> = {}): MedicaoDoMes => ({
  ...n, medicao_id: Number(competencia.replace("-", "")), contrato_id: 7, obra: "Ponte do Rio Exemplo", obra_numero: "OB-01", numero: 3,
  tipo: "medicao", competencia, notas: [{ nota_id: 1, numero: "111" }], acima_do_pedido_centavos: 0, situacao: "em_aberto", ...extra,
});

const mes = (competencia: string, n: Numeros, extra: Partial<MesDoAno> = {}, med: Partial<MedicaoDoMes> = {}): MesDoAno => {
  const obra: ObraDoMes = { ...n, contrato_id: 7, obra: "Ponte do Rio Exemplo", obra_numero: "OB-01",
    medicoes: [medicaoDoMes(competencia, n, med)], sem_protocolo: extra.sem_protocolo ?? 0 };
  return { ...n, competencia, obras: [obra], sem_protocolo: 0, aprovadas_sem_protocolo: 0, ...extra };
};

/** Dois anos: 2025 inteiro (outubro e novembro) e 2026 com outubro, novembro e dezembro, a competencia atual. Novembro
 *  de 2026 tem uma medicao aprovada sem protocolo. */
export function fechamento(extra: Partial<RespostaFechamento> = {}): RespostaFechamento {
  const out25 = numeros(10000000, 10000000, 10000000, 10000000, 0);
  const nov25 = numeros(20000000, 20000000, 20000000, 15000000, 5000000);
  const out26 = numeros(30000000, 30000000, 30000000, 20000000, 10000000);
  const nov26 = numeros(25000000, 25000000, 0, null, null);
  const dez26 = numeros(5000000, 0, 0, null, null);
  return {
    anos: ["2025", "2026"], competencia_atual: "2026-12",
    meses: [
      mes("2025-10", out25, {}, { situacao: "recebida" }), mes("2025-11", nov25),
      mes("2026-10", out26),
      mes("2026-11", nov26, { sem_protocolo: 1, aprovadas_sem_protocolo: 1 }, { situacao: "aprovada_sem_protocolo", notas: [] }),
      mes("2026-12", dez26, {}, { situacao: "em_analise", notas: [] }),
    ],
    por_ano: {
      2025: { ...numeros(30000000, 30000000, 30000000, 25000000, 5000000), meses: 2 },
      2026: { ...numeros(60000000, 55000000, 30000000, 20000000, 10000000), meses: 3 },
    },
    acumulado: { ate_mes: "11", 2025: numeros(30000000, 30000000, 30000000, 25000000, 5000000),
      2026: numeros(55000000, 55000000, 30000000, 20000000, 10000000) },
    por_contratante: {
      2026: [
        { ...numeros(50000000, 45000000, 25000000, 15000000, 10000000), contratante: "SINFRA", contratante_chave: "sinfra", participacao_medido_por_mil: 833 },
        { ...numeros(10000000, 10000000, 5000000, 5000000, 0), contratante: "Prefeitura de Exemplo", contratante_chave: "pref-exemplo", participacao_medido_por_mil: 167 },
      ],
    },
    cobertura: {}, notas_diferem: [], pares_mistos: [], diferenca_critica_por_mil: 50, total_a_receber_liberado: true,
    baixas_rm: { lidas_em: "2026-12-04T08:10", atrasadas: false }, ...extra,
  };
}
