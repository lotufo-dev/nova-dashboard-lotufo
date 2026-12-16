import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { IconeKit } from "./iconesKit";
import { avisoDaLeitura, quandoLeu, type LeituraDoRadar, type ResumoDasLicitacoes } from "./licitacoesDados";
import LicitacoesFavoritas from "./LicitacoesFavoritas";
import { Faixa, type Retorno } from "./LicitacoesPecas";
import LicitacoesResultados from "./LicitacoesResultados";
import LicitacoesTodas from "./LicitacoesTodas";
import LicitacoesTriagem from "./LicitacoesTriagem";
import { Link } from "./Link";
import type { Usuario } from "./Login";
import { useLinhasQueSaem } from "./movimentoQueOrienta";
import { Abas, Aviso, CabecaPagina } from "./pecasKit";
import type { Busca, Ir, VistaFavoritas, VistaTodas } from "./rota";

// LICITACOES no kit (prototipo aprovado de 03/12/2026, docs/adr/0030): uma pagina com quatro abas, cada uma no proprio
// endereco (Triagem "/licitacoes", Favoritas, Todas, Resultados). O alto e' o mesmo nas quatro: o titulo, quando o radar
// leu (com as fontes com problema, que levam a Administracao › Monitoramento) e os avisos da leitura atrasada e do corte.
// Cada aba le a propria rota e conta a pagina a leitura que veio; a faixa do que se fez (com o Desfazer) e' da pagina e
// sai ao trocar de aba. As Fontes de antes moram no Monitoramento (o cartao do radar), e os alertas e a conferencia, na
// Triagem.

export type AbaLicitacoes = "triagem" | "favoritas" | "todas" | "resultados";
const NOMES: Record<AbaLicitacoes, string> = { triagem: "Triagem", favoritas: "Favoritas", todas: "Todas", resultados: "Resultados" };

/** O que cada aba precisa da pagina: navegar, dizer o que se fez e contar a leitura que veio. */
export type DaPagina = {
  ir: Ir; avisar: (r: Retorno | null) => void;
  aoLer: (leitura: LeituraDoRadar, decisoes?: "radar" | "dashboard") => void;
  admin: boolean;
};

export default function Licitacoes({ aba, vistaFavoritas, vistaTodas, busca, ir, usuario }: {
  aba: AbaLicitacoes; vistaFavoritas?: VistaFavoritas; vistaTodas?: VistaTodas; busca: Busca; ir: Ir; usuario: Usuario;
}) {
  const [leitura, setLeitura] = useState<LeituraDoRadar | null>(null);
  const linhas = useLinhasQueSaem<HTMLDivElement>();
  const [lado, setLado] = useState<"radar" | "dashboard" | null>(null);
  const [retorno, setRetorno] = useState<Retorno | null>(null);
  const [resumo, setResumo] = useState<ResumoDasLicitacoes | null>(null);
  const admin = usuario.perfil === "admin";

  // a contagem da aba Triagem (as recomendadas a decidir mais as favoritas que pedem atencao): a mesma funcao da Inicio
  const lerResumo = useCallback(() => { api<ResumoDasLicitacoes>("/api/licitacoes/resumo").then(setResumo, () => setResumo(null)); }, []);
  useEffect(() => { lerResumo(); }, [lerResumo, retorno]);
  useEffect(() => { setRetorno(null); }, [aba]);

  const aoLer = useCallback((l: LeituraDoRadar, d?: "radar" | "dashboard") => { setLeitura(l); if (d) setLado(d); }, []);
  const pagina: DaPagina = { ir, avisar: setRetorno, aoLer, admin };
  const monitoramento = (rotulo: string) => admin
    ? <Link className="k-link" para={{ tela: "admin", aba: "monitoramento" }} ir={ir}>{rotulo}</Link>
    : <>{rotulo}</>;
  const problema = leitura?.fontes_com_problema ?? 0;
  const fontes = problema > 0 && (
    <span className="lc-fontes">
      <IconeKit nome="alerta" className="k-icone--16" />
      {monitoramento(`${problema.toLocaleString("pt-BR")} ${problema === 1 ? "fonte com problema" : "fontes com problema"}`)}
    </span>
  );
  const apoio = leitura?.lido_em && !leitura.atrasada && (
    <span className="k-pilha k-pilha--linha k-pilha--3">
      <span>Última leitura do radar: <span className="k-num">{quandoLeu(leitura.lido_em)}</span></span>{fontes}
    </span>
  );
  const nDaTriagem = resumo ? resumo.recomendadas + resumo.favoritas : 0;
  const abas = (
    <Abas rotulo="Abas de Licitações" atual={aba} ir={ir} abas={[
      { chave: "triagem", rotulo: NOMES.triagem, para: { tela: "licitacoes" }, contagem: lado === "dashboard" && nDaTriagem > 0 ? nDaTriagem : undefined,
        rotuloContagem: resumo ? `${resumo.recomendadas} a decidir e ${resumo.favoritas} favoritas que requerem atenção` : undefined },
      { chave: "favoritas", rotulo: NOMES.favoritas, para: { tela: "licitacoes-favoritas", vista: vistaFavoritas && vistaFavoritas !== "lista" ? vistaFavoritas : undefined } },
      { chave: "todas", rotulo: NOMES.todas, para: { tela: "licitacoes-todas", vista: vistaTodas === "grande-vulto" ? vistaTodas : undefined } },
      { chave: "resultados", rotulo: NOMES.resultados, para: { tela: "licitacoes-resultados" } },
    ]} />
  );
  const semLeitura = leitura !== null && leitura.lido_em === null;
  return (
    // a linha que a decisao tira da lista sai encolhendo, e o Desfazer a traz de volta crescendo no lugar (#1004)
    <div ref={linhas} className="k-pilha k-pilha--6 lc-pagina">
      <CabecaPagina titulo="Licitações" apoio={apoio || undefined} ir={ir}
        caminho={[{ rotulo: "Licitações", para: { tela: "licitacoes" } }, { rotulo: NOMES[aba] }]} />
      {(leitura?.atrasada || lado === "radar") && (
        <div className="k-pilha k-pilha--3">
          {leitura?.atrasada && leitura.lido_em && (
            <Aviso tom="alerta" linha>
              <b className="k-texto k-texto--forte">{avisoDaLeitura(leitura)}</b> As listas mostram a última leitura recebida.
              {admin && <> {monitoramento("Ver no Monitoramento")}</>}
              {fontes && <> <span className="k-sep" aria-hidden="true">·</span> {fontes}</>}
            </Aviso>
          )}
          {lado === "radar" && !semLeitura && (
            <Aviso tom="info" linha><b className="k-texto k-texto--forte">As decisões ainda são registradas no radar.</b> Até o corte, esta tela é somente leitura.</Aviso>
          )}
        </div>
      )}
      {abas}
      {semLeitura ? (
        <Aviso tom="info" linha papel="status">
          Licitações fica disponível após a primeira leitura do radar.{admin && <> {monitoramento("Ver no Monitoramento")}</>}
        </Aviso>
      ) : (
        <>
          <Faixa retorno={retorno} />
          {aba === "triagem" && <LicitacoesTriagem pagina={pagina} />}
          {aba === "favoritas" && <LicitacoesFavoritas pagina={pagina} vista={vistaFavoritas ?? "lista"} busca={busca} />}
          {aba === "todas" && <LicitacoesTodas pagina={pagina} vista={vistaTodas ?? "novas"} busca={busca} />}
          {aba === "resultados" && <LicitacoesResultados pagina={pagina} />}
        </>
      )}
    </div>
  );
}
