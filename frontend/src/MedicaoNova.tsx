import { useEffect, useState } from "react";
import { api } from "./api";
import { brl } from "./formato";
import type { Usuario } from "./Login";
import { Link } from "./Link";
import { ObraNoCaminho, TituloDaMedicao, type TrechoDoCaminho } from "./MedicaoTa";
import { NovaPlanilhaCarta, type ResumoDaNova } from "./PlanilhaCarta";
import { ir, medicaoDaBusca, type Busca, type Origem } from "./rota";
import { useNomesDoCaminho } from "./nomesDoCaminho";

// Medicao que ainda nao existe (#153): o primeiro passo da medicao, a "Nova planilha/carta" (#289); registra-la cria a
// medicao e a pagina dela abre. #925 (protótipo aprovado pelo dono em 01/12/2026, paginas/nova-medicao): na identidade
// TA, sem a barra de passos; o formulario vem preenchido pela medicao anterior (nº + 1, periodo a partir do dia
// seguinte ao fim dela, a data-base do contrato mostrada); o "Saldo a executar" fica ao lado. O formulario ainda e' o
// da identidade antiga, na ilha dela.

type Cabecalho = { obra: string; obra_numero?: string | null; orgao: string; instrumento: string; percentual_lotufo_bp: number;
  contratante?: string | null; contratante_chave?: string | null; passos_medicao?: number[] };

// A janela "Iniciar processo" (#151) manda o número, a competência e a série pela busca da URL
// (?numero=25&competencia=2026-10&tipo=projeto); valor fora do padrão é ignorado.
// `origem` fica na assinatura (o App passa a de todas as paginas); na identidade TA o caminho no alto leva de volta.
export default function MedicaoNova({ contratoId, usuario, busca = {} }: {
  contratoId: number; usuario: Usuario; origem: Origem | null; busca?: Busca;
}) {
  const { numero, competencia, tipo } = medicaoDaBusca(busca);
  const inicial = numero || competencia
    ? { numero: numero ? Number(numero) : undefined, competencia: competencia || undefined } : undefined;
  // a obra sem planilha/carta lanca a mao na aba Medicoes da obra; o link leva o que veio da janela
  const buscaManual: Busca = { ...(numero ? { numero } : {}), ...(competencia ? { competencia } : {}), ...(tipo ? { tipo } : {}) };
  const nome = tipo ? "Nova medição de Projeto" : "Nova medição";
  // issue #567: a janela Iniciar processo escolheu a serie (sem `tipo` na busca, a de execucao); sem nada na busca, a
  // planilha/carta pre-seleciona o tipo da ultima medicao da obra
  const tipoPlanilha = tipo || (inicial ? "execucao" : undefined);
  const podeEditar = usuario.perfil === "engenharia" || usuario.perfil === "admin";
  const [cab, setCab] = useState<Cabecalho | null>(null);
  // issue #289: a planilha/carta e' o 1o passo so' na obra que gera a medicao pelo espelho; a outra lanca a mao
  const [regraAtiva, setRegraAtiva] = useState<boolean | null>(null);
  const [resumo, setResumo] = useState<ResumoDaNova | null>(null);
  useEffect(() => {
    api<Cabecalho>(`/api/contratos/${contratoId}/cabecalho`).then(setCab).catch(() => setCab(null));
    api<{ regra: { situacao: string } | null }>(`/api/contratos/${contratoId}/espelho`)
      .then(r => setRegraAtiva(r.regra?.situacao === "ativa")).catch(() => setRegraAtiva(false));
  }, [contratoId]);
  const obra = cab?.obra ?? "Obra";
  useEffect(() => { document.title = `${obra} · ${nome} · grupolotufo`; }, [obra, nome]);
  useNomesDoCaminho({ obra: cab?.obra, medicao: nome,
    contratante: cab ? { nome: cab.contratante ?? cab.orgao, chave: cab.contratante_chave } : null });

  const numeroNovo = resumo && /^\d{1,3}$/.test(resumo.numero) ? `${resumo.numero}ª medição` : nome;
  const comp = resumo?.competencia && /^\d{4}-\d{2}$/.test(resumo.competencia) ? resumo.competencia : null;
  const caminho: TrechoDoCaminho[] = [
    { rotulo: "Obras", para: { tela: "obras" } },
    ...(cab ? [{ rotulo: cab.contratante ?? cab.orgao, para: cab.contratante_chave ? { tela: "contratante" as const, chave: cab.contratante_chave } : undefined }] : []),
    { rotulo: <ObraNoCaminho obra={obra} numero={cab?.obra_numero} />, para: { tela: "obra", id: contratoId, aba: "medicoes" }, nome: obra },
    { rotulo: "Nova medição" },
  ];
  const depois = resumo && resumo.saldo !== null && resumo.pedido !== null ? resumo.saldo - resumo.pedido : null;

  return (
    <div className="ta-medp">
      {comp ? <TituloDaMedicao titulo={numeroNovo} competencia={comp} caminho={caminho} prefixo="nova, " />
        : <TituloDaMedicao titulo={nome} competencia={null} caminho={caminho} />}
      <div className="ta-medp__grade">
        <section className="ta-cartao ta-medp__passo" aria-labelledby="ta-nova-titulo">
          <div className="ta-nova__topo">
            <h2 className="ta-medp__cartao-titulo" id="ta-nova-titulo">Planilha e carta</h2>
            {resumo?.anterior && <p className="ta-medp__vazio">Preenchido a partir da {resumo.anterior}ª medição. Confira e anexe a planilha.</p>}
          </div>
          {/* issue #289: o primeiro passo da medicao e' a planilha/carta (spec 2026-10-20 §2.1); registrada, a pagina da
              medicao abre com o cartao dela. Numero, competencia e serie vem da busca da URL (#151) */}
          <div className="ta-legado">
            {!podeEditar || regraAtiva === null ? null : regraAtiva
              ? <NovaPlanilhaCarta contratoId={contratoId} tipo={tipoPlanilha} inicial={inicial} rotuloRegistrar="Registrar e abrir a medição"
                  aoResumo={setResumo} aoRegistrar={r => ir({ tela: "medicao", obra: contratoId, id: r.medicao_id }, { forcar: true })} />
              : <p><Link className="link" para={{ tela: "obra", id: contratoId, aba: "medicoes" }}
                  busca={Object.keys(buscaManual).length ? buscaManual : undefined}>Lançar a medição à mão</Link></p>}
          </div>
        </section>
        {regraAtiva && podeEditar && (
          <div className="ta-medp__lado">
            <section className="ta-cartao ta-medp__lado-cartao" aria-labelledby="ta-nova-saldo">
              <h2 className="ta-medp__cartao-titulo" id="ta-nova-saldo">Saldo a executar</h2>
              <dl className="ta-medp__pares">
                <div><dt>Acumulado anterior</dt><dd>{brl(resumo?.acumulado ?? null)}</dd></div>
                <div><dt>Saldo</dt><dd>{brl(resumo?.saldo ?? null)}</dd></div>
                <div><dt>Saldo depois do pedido</dt>
                  <dd className={depois !== null && depois < 0 ? "ta-nova__negativo" : undefined}>{brl(depois)}</dd></div>
              </dl>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
