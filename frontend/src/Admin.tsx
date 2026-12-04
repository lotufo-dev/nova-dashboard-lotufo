import {
  ABAS_ADMIN, contagemCadastro, contagemConferencia, contagemMonitoramento, contatoTecnico,
  type Conferencia, type Monitoramento, type PendenciasCadastro,
} from "./administracao";
import AdminAuditoria from "./AdminAuditoria";
import AdminCadastro from "./AdminCadastro";
import AdminConferencia from "./AdminConferencia";
import AdminEnvios from "./AdminEnvios";
import AdminMonitoramento from "./AdminMonitoramento";
import AdminUsuarios from "./AdminUsuarios";
import { useLeitura } from "./adminPecas";
import type { DicaDoAviso } from "./Moldura";
import { Abas, CabecaPagina, type Aba, type TrechoCaminho } from "./pecasKit";
import type { AbaAdmin, Busca, Ir } from "./rota";
import "./admin.css";

// A Administracao (prototipo aprovado de 03/12/2026, docs/adr/0026), so' do perfil admin: Monitoramento (o endereco
// /admin), Conferencia com o RM, Usuarios, Auditoria, Cadastro e Envios. Cada aba tem endereco proprio
// (/admin/conferencia...); os enderecos de antes (saude, reconciliacao, pendencias) redirecionam (rota.tsx). A aba
// mostra contagem so' quando ha' o que olhar: Monitoramento (servicos em falha ou que pedem atencao), Conferencia (as
// linhas dos grupos que contam) e Cadastro (pendencias).

/** Onde ver, fora da Administracao, o que a aba recusada mostrava (o aviso azul da Inicio, para quem nao e' admin). O
 *  link que a pessoa recebeu com a obra (?obra=) leva a' obra; sem ela, a' lista de Medicoes. */
const ONDE_VER: Partial<Record<AbaAdmin, string>> = {
  envios: "Os envios de uma medição aparecem na página dela, no passo em que foram feitos (Planilha e carta, Espelhos, Envio da nota), pelo sistema ou registrados como envio externo.",
  conferencia: "As notas do RM de uma medição ficam na página dela, na seção Notas, onde também se anexa o PDF da nota que não foi vinculada automaticamente.",
};

export function dicaDaAdministracao(aba?: AbaAdmin, busca: Busca = {}): DicaDoAviso | undefined {
  const texto = aba ? ONDE_VER[aba] : undefined;
  if (!texto) return undefined;
  const obra = /^[1-9]\d{0,9}$/.test(busca.obra ?? "") ? Number(busca.obra) : null;
  return obra ? { texto, rotulo: "Abrir a obra", para: { tela: "obra", id: obra, aba: "medicoes" } }
    : { texto, rotulo: "Abrir Medições", para: { tela: "medicoes" } };
}

export default function Admin({ aba, busca, ir, eu }: { aba: AbaAdmin; busca: Busca; ir: Ir; eu: number }) {
  // Monitoramento, Conferencia e Cadastro sao lidos ao abrir a Administracao, qualquer que seja a aba: as tres dao a
  // contagem das abas. Usuarios, Auditoria e Envios leem so' quando abertas.
  const mon = useLeitura<Monitoramento>("/api/admin/monitoramento");
  const conf = useLeitura<Conferencia>("/api/admin/conferencia");
  const cad = useLeitura<PendenciasCadastro>("/api/admin/pendencias-cadastro");

  const nomeAba = ABAS_ADMIN.find(a => a.chave === aba)?.rotulo ?? "Monitoramento";
  const caminho: TrechoCaminho[] = aba === "monitoramento"
    ? [{ rotulo: "Sistema" }, { rotulo: "Administração" }]
    : [{ rotulo: "Sistema" }, { rotulo: "Administração", para: { tela: "admin" } }, { rotulo: nomeAba }];

  const cm = mon.dados ? contagemMonitoramento(mon.dados.servicos) : null;
  const nConf = conf.dados ? contagemConferencia(conf.dados) : 0;
  const nCad = cad.dados ? contagemCadastro(cad.dados) : 0;
  const abas: Aba<AbaAdmin>[] = ABAS_ADMIN.map(a => {
    const para = a.chave === "monitoramento" ? { tela: "admin" as const } : { tela: "admin" as const, aba: a.chave };
    if (a.chave === "monitoramento" && cm) return { ...a, para, contagem: cm.n, tomContagem: cm.tom, rotuloContagem: cm.rotulo };
    if (a.chave === "conferencia" && nConf) return { ...a, para, contagem: nConf, rotuloContagem: `${nConf} para conferir` };
    if (a.chave === "cadastro" && nCad) return { ...a, para, contagem: nCad, rotuloContagem: `${nCad} pendências` };
    return { ...a, para };
  });

  let corpo;
  if (aba === "conferencia") corpo = <AdminConferencia c={conf.dados} erro={conf.erro} lendo={conf.lendo} recarregar={conf.recarregar} busca={busca} ir={ir} />;
  else if (aba === "usuarios") corpo = <AdminUsuarios eu={eu} busca={busca} />;
  else if (aba === "auditoria") corpo = <AdminAuditoria busca={busca} ir={ir} contatoTecnico={contatoTecnico(mon.dados?.responsavel_tecnico)} />;
  else if (aba === "cadastro") corpo = <AdminCadastro p={cad.dados} erro={cad.erro} lendo={cad.lendo} recarregar={cad.recarregar} ir={ir} />;
  else if (aba === "envios") corpo = <AdminEnvios busca={busca} ir={ir} />;
  else corpo = <AdminMonitoramento m={mon.dados} erro={mon.erro} lendo={mon.lendo} recarregar={mon.recarregar} ir={ir} eu={eu} />;

  return (
    <div className="ad-pagina">
      <CabecaPagina titulo="Administração" caminho={caminho} ir={ir}
        abas={<Abas rotulo="Partes da Administração" abas={abas} atual={aba} ir={ir} />} />
      <div className="k-abas__painel">{corpo}</div>
    </div>
  );
}
