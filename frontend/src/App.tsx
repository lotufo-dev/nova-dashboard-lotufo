import { useCallback, useEffect, useState } from "react";
import Admin, { dicaDaAdministracao } from "./Admin";
import { api, definirPessoaDaSessao, EVENTO_SESSAO_VOLTOU, ouvirSessaoExpirada, setCsrf } from "./api";
import Caminho from "./Caminho";
import DocumentosCertidoes from "./DocumentosCertidoes";
import DocumentosEmpresa from "./DocumentosEmpresa";
import DocumentosGarantias from "./DocumentosGarantias";
import DocumentosRegularidade from "./DocumentosRegularidade";
import AbrirEnvio from "./AbrirEnvio";
import { ABAS_PRONTAS } from "./abasDoContratante";
import ContratantePagina from "./ContratantePagina";
import ContratoPagina from "./ContratoPagina";
import Contratos from "./Contratos";
import Financeiro from "./Financeiro";
import Inicio from "./Inicio";
import Login, { Abrindo, type Usuario } from "./Login";
import MedicaoPagina from "./MedicaoPagina";
import MedicoesLista from "./MedicoesLista";
import MinhaConta from "./MinhaConta";
import MedicaoNova from "./MedicaoNova";
import { entradaDe, itemDe, ROTULO, tituloDe, vistaDe } from "./navegacao";
import { useVistaPublicada } from "./nomesDoCaminho";
import { pode } from "./permissoes";
import ProcessoPagina from "./ProcessoPagina";
import SigaPagina from "./SigaPagina";
import LicitacoesFavoritas from "./LicitacoesFavoritas";
import LicitacoesFontes from "./LicitacoesFontes";
import LicitacoesResultados from "./LicitacoesResultados";
import LicitacoesTodas from "./LicitacoesTodas";
import LicitacoesTriagem from "./LicitacoesTriagem";
import AncorasDocusign from "./AncorasDocusign";
import AvisosPagina from "./AvisosPagina";
import { Link } from "./Link";
import { abasDe } from "./menuMoldura";
import Moldura, { type DicaDoAviso } from "./Moldura";
import { useLeituraDasRespostas } from "./respostasOrgao";
import SessaoExpirada from "./SessaoExpirada";
import { buscaDoFinanceiroAntigo, buscaDosAvisos, caminhoDe, ehDetalhe, useRolarAteSecao, useRota, type Rota } from "./rota";

// A entrada por perfil e o caminho de cada rota moram em navegacao.ts; o menu, em menuMoldura.ts; a moldura (menu, topo,
// sino, avatar), em Moldura.tsx. O App so' escolhe a tela. Todo perfil entra pelo Inicio (decisao do dono, 08/10/2026).

// Issue #417: fora do servidor oficial a dashboard sobe em modo copia (sem envio de e-mail e sem RM) e o
// /api/health diz `instalacao: nao-autorizada`. A faixa vermelha do kit fica em toda tela, presa ao pe da janela: na
// moldura (Moldura.tsx), no Entrar e na abertura (Login.tsx).

export default function App() {
  const [usuario, setUsuario] = useState<Usuario | null>(null);
  const { rota, busca, secao, origem, ir, substituir } = useRota();
  const [carregando, setCarregando] = useState(true);
  const [copia, setCopia] = useState(false);
  // O endereco aberto nao era do perfil: a Inicio abre com o aviso azul no alto (moldura aprovada, 03/12/2026). `na`: a
  // tela onde o aviso vale; `de`: a tela recusada, que ainda e' a rota no instante do redirecionamento. Navegar para
  // qualquer outra o tira.
  // `dica`: onde ver o que a pagina recusada mostrava (Administracao > Envios e Conferencia, prototipo de 03/12/2026).
  const [aviso, setAviso] = useState<{ texto: string; na: string; de: string; dica?: DicaDoAviso } | null>(null);
  // A janela "Sessao expirada" (docs/adr/0022): um 401 de qualquer pedido (api.ts) a abre por cima da moldura, sem
  // desmontar a pagina. Uma so': dois pedidos que voltam 401 juntos (a tela e o sino) caem no mesmo estado.
  const [sessaoExpirada, setSessaoExpirada] = useState(false);
  useEffect(() => {
    // quem esta' logado nesta aba: o 403 de CSRF velho (api.ts) decide por ele entre ler o token novo e recarregar
    definirPessoaDaSessao(usuario?.id ?? null);
    if (!usuario) return;
    return ouvirSessaoExpirada(() => setSessaoExpirada(true));
  }, [usuario]);
  const sessaoVoltou = useCallback(() => {
    setSessaoExpirada(false);
    window.dispatchEvent(new Event(EVENTO_SESSAO_VOLTOU));
  }, []);
  // "Entrar com outra conta": a tela Entrar inteira, vazia, no mesmo endereco (a pagina sai; o rascunho, se havia, a
  // janela ja' perguntou). Depois de entrar, o endereco continua valendo, como no link aberto sem sessao.
  const entrarComOutraConta = useCallback(() => {
    setSessaoExpirada(false);
    setCsrf(null);
    setUsuario(null);
  }, []);

  useEffect(() => {
    // O health e' aberto (sem login). Relido a cada 5 minutos: a leitura que falhou (servidor reiniciando) e o servidor
    // que reiniciou em modo copia com a aba aberta aparecem sem F5; a falha mantem o que ja' se sabia.
    const ler = () => api<{ instalacao?: string }>("/api/health")
      .then(s => setCopia(s?.instalacao === "nao-autorizada")).catch(() => {});
    ler();
    const id = window.setInterval(ler, 5 * 60_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    // apos F5 a sessao volta pelo cookie, mas o token CSRF vive so em memoria:
    // restaurar aqui, senao toda mutacao da 403 ate o proximo login.
    api<Usuario & { csrf: string }>("/api/auth/eu")
      .then(eu => { setCsrf(eu.csrf); setUsuario(eu); })
      .catch(() => {}).finally(() => setCarregando(false));
  }, []);

  // "/" (ou caminho desconhecido) vira a entrada do perfil SEM empilhar historico: quem entrou por "/" e
  // clica em Voltar sai do app, como em qualquer site. A admin so' existe para admin — outro perfil que cole
  // a URL cai na propria entrada, nao numa tela que o servidor recusaria pedido a pedido. Caminho antigo
  // (/contratos/7, /diretoria, /certidoes) abre a tela nova e a barra de endereco passa a mostrar o caminho
  // canonico, com os filtros e a secao que vieram.
  useEffect(() => {
    if (!usuario) return;
    // O SIGA (tela e aba do contratante) e' de quem tem `ver_siga`, a permissao que o servidor informa (#829)
    const licitacoes = rota.tela === "licitacoes" || rota.tela === "licitacoes-favoritas" || rota.tela === "licitacoes-todas"
      || rota.tela === "licitacoes-resultados" || rota.tela === "licitacoes-fontes";
    // a Administracao e' do perfil admin; as Licitacoes (#908), hoje, tambem so' dele: "Acesso restrito a' Administracao."
    // (vocabulario da moldura). As outras paginas fora do perfil, e a Administracao desde o prototipo aprovado de
    // 03/12/2026 (docs/adr/0021): a frase da decisao 10 da revisao das telas.
    const restrita = (rota.tela === "admin" && usuario.perfil !== "admin") || (licitacoes && !pode(usuario, "ver_licitacoes"));
    const fora = ((rota.tela === "siga" || rota.tela === "siga-processo") && !pode(usuario, "ver_siga"))
      || (rota.tela === "ancoras-docusign" && usuario.perfil === "diretoria");
    if (rota.tela === "raiz" || restrita || fora) {
      const entrada = entradaDe(usuario.perfil);
      if (restrita || fora) {
        setAviso({ texto: restrita && licitacoes ? "Acesso restrito à Administração." : "Essa página não está liberada para o seu perfil.",
                   na: entrada.tela, de: rota.tela, dica: rota.tela === "admin" ? dicaDaAdministracao(rota.aba, busca) : undefined });
      }
      substituir(entrada);
    } else if ((rota.tela === "financeiro" || (rota.tela === "contratante" && rota.aba === "a-receber"))
      && buscaDoFinanceiroAntigo(window.location.pathname, busca) !== null) {
      // o Financeiro (docs/adr/0023) no lugar de Em aberto, Fechamento e da aba Em aberto do contratante: o endereco de
      // antes abre a aba certa, com o recorte que tinha (a vista do Fechamento e o contratante vao para a busca)
      const nova = buscaDoFinanceiroAntigo(window.location.pathname, busca) ?? {};
      const destino: Rota = rota.tela === "contratante" ? { tela: "financeiro" }
        : rota.tela === "financeiro" && !rota.aba && busca.aba === "fechamento" ? { tela: "financeiro", aba: "fechamento" } : rota;
      substituir(destino, { busca: nova });
    } else if (rota.tela === "contratante" && rota.aba
      && (!ABAS_PRONTAS.includes(rota.aba) || (rota.aba === "siga" && !pode(usuario, "ver_siga")))) {
      // A aba do contratante que a pagina ainda nao desenha (ABAS_PRONTAS, abasDoContratante.ts) abre a pagina como ela e'
      // hoje. E a aba do SIGA segue a tela SIGA: quem nao a ve cai na pagina do contratante.
      substituir({ tela: "contratante", chave: rota.chave });
    } else if (rota.tela === "medicoes" && rota.aba === "mes" && busca.aba === "12-meses") {
      // o Resumo das medicoes tinha a aba dos 12 meses ("/resumo-medicoes?aba=12-meses"): ela tem endereco proprio
      const { aba: _aba, mes: _mes, ...resto } = busca;
      substituir({ tela: "medicoes", aba: "12-meses" }, { busca: resto });
    } else if (rota.tela === "medicoes" && rota.aba === "mes" && busca.mes !== undefined) {
      // o Quadro do mes e o Resumo das medicoes (#925) levavam a competencia em ?mes=: o Mes a le em ?competencia=
      const { mes, ...resto } = busca;
      substituir(rota, { busca: busca.competencia || !mes ? resto : { ...resto, competencia: mes } });
    } else if (rota.tela === "obras" && busca.avisos === "1") {
      // os Avisos tem pagina propria (#805): o link de antes, de quando abriam dentro de Obras, leva para la'
      substituir({ tela: "avisos" }, { busca: buscaDosAvisos(busca) });
    } else if (rota.tela === "documentos" && (busca.aba === "regularidade" || busca.aba === "garantias" || busca.aba === "certidoes")) {
      // Documentos tem tres enderecos (#814): o de antes, com a aba na busca ("/documentos?aba=garantias"), abre a pagina
      const { aba, ...resto } = busca;
      substituir(aba === "certidoes" ? { tela: "documentos" } : { tela: "documentos", pagina: aba }, { busca: resto });
    } else if (rota.tela === "documentos" && /^[1-9][0-9]{0,14}$/.test(busca.empresa ?? "")) {
      // O link salvo da tela antiga ("/documentos?empresa=3#emp-3") abre a pagina da empresa. Mora aqui, e nao na
      // pagina Certidoes: o efeito da pagina roda antes deste e o App devolvia o endereco para /documentos.
      substituir({ tela: "documentos-empresa", id: Number(busca.empresa) }, { semBusca: true });
    } else if (rota.tela === "siga" && /^[1-9][0-9]{0,14}$/.test(busca.processo ?? "")) {
      // o historico do processo de antes ("/siga?processo=7", nos links da medicao e dos avisos) abre a pagina do
      // processo (04/12/2026)
      substituir({ tela: "siga-processo", id: Number(busca.processo) }, { semBusca: true });
    } else if (caminhoDe(rota) !== window.location.pathname) {
      substituir(rota);
    }
    // `substituir` e' do modulo (estavel); listar so' o que decide o redirecionamento.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usuario, rota, busca]);

  // a vista que se chama pelo dado (a comparacao do Fechamento, "2026 × 2025") chega ao titulo quando a pagina a publica
  const vistaPublicada = useVistaPublicada();
  useEffect(() => {
    // A obra e a medicao poem o proprio titulo ("MT-388 · Prazos"), quando o cabecalho delas chega.
    // O contratante tambem ("SINFRA · Obras"), quando a lista chega.
    if (rota.tela === "obra" || rota.tela === "medicao" || rota.tela === "documentos-empresa" || rota.tela === "contratante") return;
    // a vista entra no titulo ("Obras · QDOP", "Medições · Quadro do mês"), como a aba da obra ("MT-388 · Prazos"); as
    // tres paginas de Documentos dizem a pagina e a area ("Garantias · Documentos")
    const aba = vistaDe(rota, { vista: vistaPublicada });
    const item = rota.tela === "documentos" ? itemDe(rota) : null;
    const nome = item ? `${ROTULO[item]} · ${tituloDe("documentos")}` : tituloDe(rota.tela);
    document.title = rota.tela === "raiz" ? tituloDe("raiz") : `${nome}${aba ? ` · ${aba}` : ""} · grupolotufo`;
  }, [rota, vistaPublicada]);

  // #644: quem envia e-mail le as respostas do orgao ao entrar e a cada 5 minutos; quem so' consulta nao dispara leitura.
  useLeituraDasRespostas(!!usuario && usuario.perfil !== "diretoria");

  // o aviso de endereco fora do perfil sai quando a pessoa vai para outra tela
  useEffect(() => {
    if (aviso && rota.tela !== aviso.na && rota.tela !== aviso.de && rota.tela !== "raiz") setAviso(null);
  }, [rota, aviso]);

  // A ancora (#emp-3) leva a secao quando a tela terminar de montar.
  useRolarAteSecao(usuario ? secao : "", caminhoDe(rota));

  // Abrindo: a pergunta "ha' sessao?" ainda no ar (em branco, o girador depois de 1 s)
  if (carregando) return <Abrindo copia={copia} />;
  // Depois do login a URL que a pessoa abriu continua valendo (o efeito acima so'
  // troca "/" e o que ela nao pode ver): o link do e-mail leva a obra, nao a entrada.
  if (!usuario) return <Login aoEntrar={setUsuario} copia={copia} />;

  // A barra do topo escreve o caminho, e o trecho da pagina e' o titulo. Quem tem titulo proprio (o objeto, ou o "Bom
  // dia" do Inicio) fica com o h1 da pagina, e a barra nao repete um segundo h1.
  const tituloProprio = ehDetalhe(rota) || rota.tela === "inicio" || rota.tela === "obras" || rota.tela === "contratante"
    || rota.tela === "siga-processo";   // o processo tem o h1 dele

  const avisoAqui = aviso && aviso.na === rota.tela ? aviso.texto : null;
  const dicaAqui = aviso && aviso.na === rota.tela ? aviso.dica ?? null : null;
  const moldura = (pagina: React.ReactNode) => (
    <Moldura usuario={usuario} rota={rota} ir={ir} copia={copia} aviso={avisoAqui} dica={dicaAqui} aoFecharAviso={() => setAviso(null)}
      janela={sessaoExpirada
        ? <SessaoExpirada usuario={usuario} aoEntrar={sessaoVoltou} aoEntrarComOutraConta={entrarComOutraConta} />
        : null}>
      {pagina}
    </Moldura>
  );

  // As telas ja' refeitas na identidade TA (docs/adr/0019): o Inicio, Medicoes com as tres vistas (issue #925,
  // docs/adr/0024), a pagina da medicao, a Nova medicao e o Financeiro (docs/adr/0023, no kit), direto na moldura. O
  // corpo de cada passo da medicao que ainda e' da identidade antiga mora na ilha dela.
  // A Administracao (prototipo aprovado de 03/12/2026), so' do perfil admin, tambem direto na moldura.
  if (rota.tela === "admin") {
    return moldura(usuario.perfil === "admin" ? <Admin aba={rota.aba ?? "monitoramento"} busca={busca} ir={ir} eu={usuario.id} /> : null);
  }
  // O SIGA e a pagina do processo (04/12/2026), de quem tem `ver_siga`; a diretoria le sem botao de escrita: o servidor
  // nega a ela toda rota que grava (#829).
  const siga = (rota.tela === "siga" || rota.tela === "siga-processo") && pode(usuario, "ver_siga");
  // Minha conta (04/12/2026, prototipo aprovado): de todos os perfis, pelo menu do avatar, com o "Voltar para…" da origem
  if (rota.tela === "inicio" || rota.tela === "medicoes" || rota.tela === "medicao" || rota.tela === "nova-medicao"
    || rota.tela === "financeiro" || rota.tela === "conta" || siga) {
    return moldura(
      rota.tela === "inicio" ? <Inicio ir={ir} />
        : rota.tela === "conta" ? <MinhaConta usuario={usuario} origem={origem} ir={ir} />
        : rota.tela === "financeiro" ? <Financeiro aba={rota.aba ?? "em-aberto"} busca={busca} ir={ir} usuario={usuario} />
        : rota.tela === "siga" ? <SigaPagina busca={busca} ir={ir} podeEditar={pode(usuario, "editar_cadastros")} />
        : rota.tela === "siga-processo"
          ? <ProcessoPagina key={rota.id} id={rota.id} ir={ir} podeEditar={pode(usuario, "editar_cadastros")} perfil={usuario.perfil} />
        : rota.tela === "medicao"
          // `key` na medicao: trocar de medicao (a da mesma competencia) remonta a pagina e os formularios dela.
          ? <MedicaoPagina key={`${rota.obra}-${rota.id}`} contratoId={rota.obra} medicaoId={rota.id} usuario={usuario} origem={origem} />
          : rota.tela === "nova-medicao"
            ? <MedicaoNova key={rota.obra} contratoId={rota.obra} usuario={usuario} origem={origem} busca={busca} />
            : <MedicoesLista usuario={usuario} aba={rota.aba ?? "fila"} busca={busca} ir={ir} />,
    );
  }

  // As outras paginas ainda sao da identidade antiga: entram na moldura dentro da ilha `.ta-legado`, com o caminho de hoje
  // em cima (o trecho da pagina e' o titulo) e, na area que tem varias paginas, as abas provisorias com os nomes de hoje
  // (menuMoldura.ts), ate' a tela ser refeita no kit.
  const abas = abasDe(rota);
  return moldura(
    <>
      <div className="moldura-legado__topo">
        <div className="ta-legado"><Caminho rota={rota} perfil={usuario.perfil} permissoes={usuario.permissoes} busca={busca} origem={origem} ehH1={!tituloProprio} /></div>
        {abas && (
          <nav className="k-abas" aria-label="Vistas">
            <ul className="k-abas__lista">
              {abas.abas.map(a => (
                <li key={a.pagina} className="k-abas__item">
                  <Link className="k-abas__aba" para={a.para} menu ir={ir} aria-current={a.pagina === abas.acesa ? "page" : undefined}>{a.rotulo}</Link>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </div>
      <div className="ta-legado">
          {/* Licitacoes (#908 e fatia 2 da #906), de quem tem `ver_licitacoes`: a Triagem e as tres vistas das Favoritas */}
          {rota.tela === "licitacoes" && pode(usuario, "ver_licitacoes") && <LicitacoesTriagem />}
          {rota.tela === "licitacoes-favoritas" && pode(usuario, "ver_licitacoes") && <LicitacoesFavoritas vista={rota.vista} busca={busca} />}
          {/* Todas e Grande vulto (fatia 3 da #906): a busca e os filtros vem do endereco */}
          {rota.tela === "licitacoes-todas" && pode(usuario, "ver_licitacoes") && <LicitacoesTodas vista={rota.vista ?? "novas"} busca={busca} />}
          {/* Resultados e Fontes (fatia 4 da #906) */}
          {rota.tela === "licitacoes-resultados" && pode(usuario, "ver_licitacoes") && <LicitacoesResultados />}
          {rota.tela === "licitacoes-fontes" && pode(usuario, "ver_licitacoes") && <LicitacoesFontes />}
          {rota.tela === "ancoras-docusign" && usuario.perfil !== "diretoria" && <div className="pagina"><AncorasDocusign /></div>}
          {rota.tela === "notas-envio" && <AbrirEnvio key={rota.id} protocoloId={rota.id} />}
          {rota.tela === "avisos" && <div className="pagina"><AvisosPagina busca={busca} /></div>}
          {rota.tela === "obras" && <Contratos ir={ir} busca={busca} aba={rota.aba} />}
          {rota.tela === "obra" && (
            // `key` no id: trocar de obra REMONTA a pagina em vez de reaproveitar a
            // instancia. Sem isso, o painel aberto e os rascunhos de formulario da
            // obra anterior sobreviviam a troca — e um cronograma digitado para a
            // obra A podia ser publicado na B. A aba vem da URL: cada aba tem link; sem aba, a pagina abre na primeira (#646).
            <ContratoPagina key={rota.id} contratoId={rota.id} usuario={usuario} aba={rota.aba} origem={origem} busca={busca} />
          )}
          {/* a pagina do contratante (#805), entre a lista de Obras e a obra; `key` na chave: outro contratante remonta */}
          {rota.tela === "contratante" && (
            <ContratantePagina key={rota.chave} chave={rota.chave} aba={rota.aba ?? "obras"} perfil={usuario.perfil}
              permissoes={usuario.permissoes} busca={busca} ir={ir} />
          )}
          {/* as tres paginas de Documentos (#814, #820), cada uma no proprio endereco */}
          {rota.tela === "documentos" && (rota.pagina ?? "certidoes") === "certidoes" && <DocumentosCertidoes usuario={usuario} />}
          {rota.tela === "documentos" && rota.pagina === "regularidade" && <DocumentosRegularidade usuario={usuario} />}
          {rota.tela === "documentos" && rota.pagina === "garantias" && <DocumentosGarantias />}
          {rota.tela === "documentos-empresa" && (
            // `key` na empresa: trocar de empresa (pelo link de consorciada) remonta a pagina e o formulario da regularidade.
            <DocumentosEmpresa key={rota.id} usuario={usuario} id={rota.id} aba={rota.aba ?? "certidoes"} origem={origem} />
          )}
      </div>
    </>,
  );
}
