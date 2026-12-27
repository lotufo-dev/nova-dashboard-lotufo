import { useId, useState, type ReactNode } from "react";
import { api, ApiErro, comPontoFinal, mensagemDeErro, semResposta } from "./api";
import {
  campoDoErroDeUsuario, diaHora, PERFIS, SENHA_MINIMA, usuariosOrdenados, type ContaMicrosoft, type Usuario,
} from "./administracao";
import { FalhaDaAba, IconeAd, LinhasEsqueleto, RodapeTabela, SeloP, Sub, Traco, useLeitura } from "./adminPecas";
import { IconeKit } from "./iconesKit";
import { useMensagem } from "./mensagemFlutuante";
import { rotuloPerfil } from "./navegacao";
import { Aviso, Esqueleto, Falha, Janela, MaisAcoes, Selo, TentarNovamente, type ItemMenu } from "./pecasKit";
import { useMesmoPedido, usePedidoConferido } from "./pedidoConferido";
import { fmtDataHora, fmtHora } from "./tempo";
import type { Acesso } from "./Acessos";

// Administracao > Usuarios (prototipo aprovado de 03/12/2026): quem entra e com que perfil, a conta Microsoft e o ultimo
// acesso. Tudo o que muda a conta abre numa janela (novo, senha, perfil, desativar, reativar, desbloquear, acessos).

type JanelaUsuario = { tipo: "novo" } | { tipo: "senha" | "perfil" | "desativar" | "reativar" | "desbloquear" | "acessos"; u: Usuario };

function CampoSenha({ id, senha, aoMudar, desligado, erro }: { id: string; senha: string; aoMudar: (v: string) => void; desligado?: boolean; erro?: string }) {
  const [ver, setVer] = useState(false);
  return (
    <div className="k-campo k-campo--senha" data-estado={erro ? "erro" : undefined}>
      <label className="k-campo__rotulo" htmlFor={id}>{id.endsWith("nova") ? "Senha nova" : "Senha inicial"}</label>
      <div className="k-campo__controle">
        <input className="k-campo__entrada" id={id} type={ver ? "text" : "password"} value={senha} autoComplete="new-password"
          disabled={desligado} aria-invalid={erro ? true : undefined} onChange={ev => aoMudar(ev.target.value)} />
        <button className="k-campo__botao" type="button" aria-label={ver ? "Ocultar senha" : "Mostrar senha"} aria-pressed={ver}
          aria-controls={id} disabled={desligado} onClick={() => setVer(v => !v)}><IconeAd nome="olho" /></button>
      </div>
      <p className="k-campo__ajuda">mínimo de {SENHA_MINIMA} caracteres</p>
      {erro && <p className="k-campo__mensagem"><IconeKit nome="octo" className="k-icone--14" />{erro}</p>}
    </div>
  );
}

function Perfis({ nome, escolhido, aoEscolher, curto }: { nome: string; escolhido: string; aoEscolher: (p: string) => void; curto?: boolean }) {
  return (
    <div className="k-form__opcoes k-form__opcoes--coluna">
      {PERFIS.map(p => (
        <label key={p.id} className="k-escolha k-escolha--cartao">
          <input className="k-escolha__bola" type="radio" name={nome} value={p.id} checked={escolhido === p.id} onChange={() => aoEscolher(p.id)} />
          <span className="k-escolha__texto">{p.rotulo}<span className="k-escolha__ajuda">{curto && p.id === "admin" ? "Acesso total." : p.ajuda}</span></span>
        </label>
      ))}
    </div>
  );
}

const Rodape = ({ aoFechar, acao, gravando }: { aoFechar: () => void; acao: ReactNode; gravando: boolean }) => (
  <><button type="button" className="k-botao k-botao--contorno" disabled={gravando} onClick={aoFechar}>Cancelar</button>{acao}</>
);
const BotaoGravar = ({ texto, gravando, textoGravando, onClick, perigo, desligado }: {
  texto: string; gravando: boolean; textoGravando: string; onClick: () => void; perigo?: boolean; desligado?: boolean;
}) => (
  <button type="button" className={`k-botao ${perigo ? "k-botao--perigo" : "k-botao--cheio"}`} aria-busy={gravando || undefined}
    aria-disabled={gravando || desligado || undefined} onClick={() => { if (!gravando && !desligado) onClick(); }}>
    {gravando && <svg className="k-icone k-girador" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.219-8.56" /></svg>}
    {gravando ? textoGravando : texto}
  </button>
);

function JanelaNovo({ aoFechar, aoCriar }: { aoFechar: () => void; aoCriar: (nome: string) => void }) {
  const id = useId();
  const [nome, setNome] = useState("");
  const [email, setEmail] = useState("");
  const [perfil, setPerfil] = useState("engenharia");
  const [senha, setSenha] = useState("");
  const [gravando, setGravando] = useState(false);
  const [erro, setErro] = useState("");
  const pedir = useMesmoPedido();
  const campo = erro ? campoDoErroDeUsuario(erro) : null;
  async function criar() {
    if (!nome.trim() || !email.trim()) { setErro("Preencha o nome e o e-mail."); return; }
    if (senha.length < SENHA_MINIMA) { setErro(`A senha inicial precisa ter pelo menos ${SENHA_MINIMA} caracteres.`); return; }
    setGravando(true); setErro("");
    try {
      await pedir("/api/admin/usuarios", JSON.stringify({ nome: nome.trim(), email: email.trim(), perfil, senha }));
      aoCriar(nome.trim());
    } catch (e) { setErro(semResposta(e) ? "Não deu para confirmar se a conta foi criada: a conexão caiu. Clique em Criar usuário de novo." : mensagemDeErro(e)); } finally { setGravando(false); }
  }
  const erroDe = (c: string) => (campo === c ? erro : undefined);
  return (
    <Janela titulo="Novo usuário" largura="media" formulario presa={gravando} aoFechar={aoFechar}
      texto="A pessoa entra com a senha inicial e conecta a conta Microsoft em Minha conta."
      pe={<Rodape gravando={gravando} aoFechar={aoFechar} acao={<BotaoGravar texto="Criar usuário" textoGravando="Criando…" gravando={gravando} onClick={() => void criar()} />} />}>
      {[["nome", "Nome", nome, setNome, "Nome e sobrenome", "text"], ["email", "E-mail", email, setEmail, "nome@empresa.com.br", "email"]].map(([c, rotulo, v, set, ph, tipo]) => (
        <div key={c as string} className="k-campo" data-estado={erroDe(c as string) ? "erro" : undefined}>
          <label className="k-campo__rotulo" htmlFor={`${id}-${c}`}>{rotulo as string}</label>
          <div className="k-campo__controle"><input className="k-campo__entrada" id={`${id}-${c}`} type={tipo as string} value={v as string}
            placeholder={ph as string} disabled={gravando} aria-invalid={erroDe(c as string) ? true : undefined}
            onChange={ev => (set as (x: string) => void)(ev.target.value)} /></div>
          {erroDe(c as string) && <p className="k-campo__mensagem"><IconeKit nome="octo" className="k-icone--14" />{erro}</p>}
        </div>
      ))}
      <fieldset className="k-form__conjunto"><legend className="k-form__legenda">Perfil</legend>
        <Perfis nome={`${id}-perfil`} escolhido={perfil} aoEscolher={setPerfil} /></fieldset>
      <CampoSenha id={`${id}-senha`} senha={senha} aoMudar={setSenha} desligado={gravando} erro={erroDe("senha")} />
      {erro && !campo && <Aviso tom="ruim" linha papel="alert">{erro}</Aviso>}
      {erro && campo === "perfil" && <Aviso tom="ruim" linha papel="alert">{erro}</Aviso>}
    </Janela>
  );
}

function JanelaAcessos({ u, aoFechar }: { u: Usuario; aoFechar: () => void }) {
  const { dados, erro, lendo, recarregar } = useLeitura<Acesso[]>(`/api/admin/usuarios/${u.id}/acessos`);
  return (
    <Janela titulo={`Últimos acessos de ${u.nome}`} largura="larga" aoFechar={aoFechar} texto="Do mais novo ao mais antigo."
      pe={<button type="button" className="k-botao k-botao--contorno" onClick={aoFechar}>Fechar</button>}>
      {erro ? <Falha variante="compacta" aoTentar={() => void recarregar()} tentando={lendo}>{erro}</Falha>
        : !dados ? <Esqueleto forma="longo" />
          : dados.length === 0 ? <p className="k-texto">Nenhum acesso registrado.</p> : (
            <div className="k-cartao__rolagem">
              <table className="k-tabela k-tabela--compacta k-tabela--blocos">
                <thead className="k-tabela__cabeca"><tr><th scope="col">Data e hora</th><th scope="col">Origem</th><th scope="col">Navegador</th><th scope="col">Resultado</th></tr></thead>
                <tbody>{dados.map((a, i) => (
                  <tr key={`${a.data}-${i}`} className="k-tabela__linha">
                    <td className="k-tabela__curta" data-rotulo="Data e hora">{fmtDataHora(a.data)}</td>
                    <td data-rotulo="Origem">{a.origem ?? <Traco />}</td>
                    <td data-rotulo="Navegador">{a.navegador ?? <Traco />}</td>
                    <td data-rotulo="Resultado">{a.sucesso ? "Entrou" : <SeloP tom="ruim">Recusada</SeloP>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
    </Janela>
  );
}

/** As janelas que mudam uma conta existente: um pedido so', a frase de confirmacao e a mensagem. */
function JanelaConta({ j, aoFechar, aoFeito }: { j: Exclude<JanelaUsuario, { tipo: "novo" } | { tipo: "acessos" }>; aoFechar: () => void; aoFeito: (msg: string, texto?: string) => void }) {
  const u = j.u;
  const id = useId();
  const [senha, setSenha] = useState("");
  const [desbloquear, setDesbloquear] = useState(true);
  // a resposta do orgao se le com a conta de quem enviou: a janela diz quantas medicoes ficam sem leitura
  const esperadas = useLeitura<{ medicoes: number; emails?: string[] }>(j.tipo === "desativar" ? `/api/admin/usuarios/${u.id}/respostas-esperadas` : null);
  const semLeitura = esperadas.dados?.medicoes ?? 0;
  const param = esperadas.dados?.emails ?? [];
  const [perfil, setPerfil] = useState(u.perfil);
  const [gravando, setGravando] = useState(false);
  const [erro, setErro] = useState("");
  // a senha ja' redefinida quando o desbloqueio (segundo pedido) falhou: o clique seguinte so' tenta o desbloqueio
  const [senhaFeita, setSenhaFeita] = useState(false);
  const bloqueada = !!u.bloqueado_ate;
  const conferir = usePedidoConferido();
  /** `ja`: a conta como o servidor a tem agora, se o ato ja' esta' nela (a resposta que se perde nao diz que nao gravou). */
  async function gravar(fazer: () => Promise<void>, msg: string, ja: ((x: Usuario) => boolean) | null, texto?: string) {
    setGravando(true); setErro("");
    try {
      await conferir<unknown>(fazer, ja ? async () => (await api<Usuario[]>("/api/admin/usuarios")).find(x => x.id === u.id && ja(x)) : undefined, {
        ato: j.tipo, leva: `${perfil} ${senhaFeita}`, dizer: setErro, feito: () => aoFeito(msg, texto),
        recado: () => ({ naoDeu: `A conta de ${u.nome} não foi alterada`, se: `se a conta de ${u.nome} foi alterada` }) });
    } catch (e) { setErro(mensagemDeErro(e)); } finally { setGravando(false); }
  }
  const put = (corpo: object) => api(`/api/admin/usuarios/${u.id}`, { method: "PUT", body: JSON.stringify(corpo) }).then(() => undefined);
  const falha = erro && <Aviso tom="ruim" linha papel="alert">{erro}</Aviso>;
  switch (j.tipo) {
    case "senha": {
      const curta = senha.length > 0 && senha.length < SENHA_MINIMA;
      return (
        <Janela titulo={`Redefinir senha de ${u.nome}`} largura="media" formulario presa={gravando} aoFechar={aoFechar}
          pe={<Rodape gravando={gravando} aoFechar={aoFechar} acao={<BotaoGravar texto={senhaFeita ? "Desbloquear" : "Redefinir senha"} textoGravando={senhaFeita ? "Desbloqueando…" : "Redefinindo…"} gravando={gravando}
            desligado={!senhaFeita && senha.length < SENHA_MINIMA}
            onClick={() => void gravar(async () => {
              if (!senhaFeita) {
                await api(`/api/admin/usuarios/${u.id}/senha`, { method: "POST", body: JSON.stringify({ senha }) });
                setSenhaFeita(true);
              }
              if (bloqueada && desbloquear) {
                try {
                  await api(`/api/admin/usuarios/${u.id}/desbloquear`, { method: "POST" });
                } catch (e) {
                  throw new ApiErro(e instanceof ApiErro ? e.status : 0, `A senha foi redefinida, mas o desbloqueio falhou: ${comPontoFinal(mensagemDeErro(e))} Tente desbloquear de novo.`);
                }
              }
            }, bloqueada && desbloquear ? `Senha de ${u.nome} redefinida e conta desbloqueada.` : `Senha de ${u.nome} redefinida.`, null)} />} />}>
          {!senhaFeita && <CampoSenha id={`${id}-senha-nova`} senha={senha} aoMudar={setSenha} erro={curta ? `A senha precisa ter pelo menos ${SENHA_MINIMA} caracteres.` : undefined} />}
          {bloqueada && (
            <label className="k-marcar"><input className="k-marcar__caixa" type="checkbox" checked={desbloquear} onChange={ev => setDesbloquear(ev.target.checked)} />
              <span className="k-marcar__texto">Desbloquear também<span className="k-marcar__ajuda">{`A conta está bloqueada até ${fmtHora(u.bloqueado_ate!)} por senhas erradas. Sem o desbloqueio, a senha nova só passa a valer depois desse horário.`}</span></span></label>
          )}
          <Aviso tom="info" linha>{`As sessões abertas de ${u.nome} serão encerradas.`}</Aviso>
          {falha}
        </Janela>
      );
    }
    case "perfil":
      return (
        <Janela titulo={`Alterar perfil de ${u.nome}`} largura="media" formulario presa={gravando} aoFechar={aoFechar} texto={`Hoje: ${rotuloPerfil(u.perfil)}.`}
          pe={<Rodape gravando={gravando} aoFechar={aoFechar} acao={<BotaoGravar texto="Salvar" textoGravando="Salvando…" gravando={gravando} desligado={perfil === u.perfil}
            onClick={() => void gravar(() => put({ perfil }), `Perfil de ${u.nome} alterado.`, x => x.perfil === perfil)} />} />}>
          <Perfis nome={`${id}-perfil`} escolhido={perfil} aoEscolher={setPerfil} curto />
          {perfil === "admin" && u.perfil !== "admin" && <Aviso tom="alerta" linha>Concede acesso total ao sistema, inclusive a esta Administração.</Aviso>}
          {falha}
        </Janela>
      );
    case "desativar":
      return (
        <Janela titulo={`Desativar ${u.nome}?`} largura="media" perigo simbolo="alerta" presa={gravando} aoFechar={aoFechar}
          pe={<Rodape gravando={gravando} aoFechar={aoFechar} acao={<BotaoGravar perigo texto="Desativar" textoGravando="Desativando…" gravando={gravando}
            onClick={() => void gravar(() => put({ ativo: false }), `${u.nome} desativado.`, x => !x.ativo, "A linha foi para o fim da lista.")} />} />}>
          <p className="k-texto">{`${u.nome} perde o acesso imediatamente; o histórico é mantido. É possível reativar depois pelo menu de ações.`}</p>
          {semLeitura > 0 && <Aviso tom="alerta" papel="status">{`${semLeitura === 1 ? "1 medição aberta espera" : `${semLeitura} medições abertas esperam`} resposta a e-mail enviado por ${u.nome}. Com a conta desativada, essas respostas deixam de entrar no sistema: será preciso acompanhá-las no Outlook.`}</Aviso>}
          {param.length > 0 && <Aviso tom="alerta" papel="status">{param.length === 1
            ? `Este e-mail automático sai da conta de ${u.nome} e deixa de sair: ${param[0]}. Para continuar, troque antes quem envia no cadastro.`
            : `Estes e-mails automáticos saem da conta de ${u.nome} e deixam de sair: ${param.join(", ")}. Para continuarem, troque antes quem envia no cadastro.`}</Aviso>}
          {esperadas.erro && <Aviso tom="alerta" linha papel="status">Não foi possível conferir se há medições esperando resposta a e-mail desta pessoa nem se ela envia e-mail automático.</Aviso>}
          {falha}
        </Janela>
      );
    case "reativar":
      return (
        <Janela titulo={`Reativar ${u.nome}?`} largura="media" presa={gravando} aoFechar={aoFechar}
          pe={<Rodape gravando={gravando} aoFechar={aoFechar} acao={<BotaoGravar texto="Reativar" textoGravando="Reativando…" gravando={gravando}
            onClick={() => void gravar(() => put({ ativo: true }), `${u.nome} reativado.`, x => !!x.ativo)} />} />}>
          <p className="k-texto">{`${u.nome} volta a entrar com o perfil ${rotuloPerfil(u.perfil)} e a senha que tinha.`}</p>
          {falha}
        </Janela>
      );
    case "desbloquear":
      return (
        <Janela titulo={`Desbloquear ${u.nome}?`} largura="media" presa={gravando} aoFechar={aoFechar}
          pe={<Rodape gravando={gravando} aoFechar={aoFechar} acao={<BotaoGravar texto="Desbloquear" textoGravando="Desbloqueando…" gravando={gravando}
            onClick={() => void gravar(() => api(`/api/admin/usuarios/${u.id}/desbloquear`, { method: "POST" }).then(() => undefined),
              `${u.nome} desbloqueado às ${fmtHora(new Date().toISOString())}.`, x => !x.bloqueado_ate)} />} />}>
          <p className="k-texto">{`A conta está bloqueada até ${fmtHora(u.bloqueado_ate ?? "")} por senhas erradas. Desbloqueada, ${u.nome} volta a entrar com a senha que tem.`}</p>
          {falha}
        </Janela>
      );
  }
}

export default function AdminUsuarios({ eu, busca }: { eu: number; busca: Record<string, string> }) {
  const mostrar = useMensagem();
  const usuarios = useLeitura<Usuario[]>("/api/admin/usuarios");
  const contas = useLeitura<ContaMicrosoft[]>("/api/admin/contas-microsoft");
  const [janela, setJanela] = useState<JanelaUsuario | null>(null);

  if (usuarios.erro && !usuarios.dados) return <FalhaDaAba nome="a lista de usuários" erro={usuarios.erro} aoTentar={() => void usuarios.recarregar()} tentando={usuarios.lendo} />;
  const lista = usuarios.dados ? usuariosOrdenados(usuarios.dados) : null;
  const conta = new Map((contas.dados ?? []).map(c => [c.usuario_id, c]));
  const destaque = /^\d+$/.test(busca.desbloquear ?? "") ? Number(busca.desbloquear) : null;
  const ativos = lista?.filter(u => u.ativo) ?? [];
  const inativos = (lista?.length ?? 0) - ativos.length;

  const itens = (u: Usuario): ItemMenu[] => {
    const acessos: ItemMenu = { rotulo: "Últimos acessos", aoEscolher: () => setJanela({ tipo: "acessos", u }) };
    if (u.id === eu) return [acessos];
    if (!u.ativo) return [acessos, { rotulo: "Reativar", aoEscolher: () => setJanela({ tipo: "reativar", u }) }];
    return [acessos, { rotulo: "Redefinir senha", aoEscolher: () => setJanela({ tipo: "senha", u }) },
            { rotulo: "Alterar perfil", aoEscolher: () => setJanela({ tipo: "perfil", u }) },
            { rotulo: "Desativar", perigo: true, separadorAntes: true, aoEscolher: () => setJanela({ tipo: "desativar", u }) }];
  };
  const feito = (msg: string, texto?: string) => { setJanela(null); mostrar({ titulo: msg, texto }); void usuarios.recarregar(); };

  return (
    <section className="k-cartao k-cartao--sem-recuo" aria-labelledby="ad-tusu">
      <div className="k-cartao__cabeca">
        <div className="k-cartao__titulos"><h2 className="k-titulo-cartao" id="ad-tusu">Usuários</h2>
          <p className="k-apoio">Quem entra no sistema e com que perfil. A própria senha é alterada em Minha conta.</p></div>
        <div className="k-cartao__acoes">
          <button type="button" className="k-botao k-botao--cheio k-botao--pequeno" disabled={!lista} onClick={() => setJanela({ tipo: "novo" })}>
            <IconeAd nome="maisSinal" />Novo usuário</button>
        </div>
        {contas.erro && <div className="k-cartao__linha"><Aviso tom="alerta" linha acoes={<TentarNovamente className="k-link ad-link-botao" aoTentar={() => void contas.recarregar()} tentando={contas.lendo} />}>Não foi possível ler as contas Microsoft.</Aviso></div>}
      </div>
      {!lista ? <LinhasEsqueleto linhas={4} colunas={6} /> : (
        <div className="ad-rolagem-usu">
          <table className="k-tabela k-tabela--blocos">
            <thead className="k-tabela__cabeca"><tr>
              <th scope="col">Pessoa</th><th scope="col">Perfil</th><th scope="col">Situação</th><th scope="col">Conta Microsoft</th>
              <th scope="col">Último acesso</th><th scope="col" className="k-tabela__acao"><span className="k-so-leitor">Ações</span></th>
            </tr></thead>
            <tbody>{lista.map(u => {
              const c = conta.get(u.id);
              const realce = destaque === u.id && !!u.bloqueado_ate;
              return (
                <tr key={u.id} className={`k-tabela__linha${!u.ativo ? " k-tabela__linha--concluida" : ""}${realce ? " k-tabela__linha--alerta" : ""}`}>
                  <th scope="row" className="k-tabela__principal">
                    <span className="k-tabela__titulo">{u.nome}{u.id === eu && <> <Selo tom="neutro" pequeno>você</Selo></>}</span>
                    <Sub>{u.email}</Sub>
                  </th>
                  <td data-rotulo="Perfil">{rotuloPerfil(u.perfil)}</td>
                  <td data-rotulo="Situação">{!u.ativo ? <SeloP tom="neutro">Inativo</SeloP> : u.bloqueado_ate ? (
                    <span className="k-pilha k-pilha--linha k-pilha--2"><Selo tom="alerta">{`Bloqueado até ${fmtHora(u.bloqueado_ate)}`}</Selo>
                      <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={() => setJanela({ tipo: "desbloquear", u })}>Desbloquear</button></span>
                  ) : "Ativo"}</td>
                  <td className="ad-quebra" data-rotulo="Conta Microsoft">{!u.ativo || contas.erro || !contas.dados ? <Traco />
                    : c?.recusada_em ? <><SeloP tom="ruim">Precisa reconectar</SeloP><Sub>{`desde ${diaHora(c.recusada_em).replace(/ às .*/, "")}`}</Sub></>
                    : c?.conectada ? <><SeloP tom="bom">Conectada</SeloP>{c.conta_de && <Sub><SeloP tom="alerta">Conta de outra pessoa</SeloP></Sub>}
                      {c.conta && c.conta !== u.email.toLowerCase() && <Sub>{[c.conta, c.conta_de].filter(Boolean).join(" · ")}</Sub>}{c.token_em && <Sub>{`desde ${diaHora(c.token_em).replace(/ às .*/, "")}`}</Sub>}</>
                      : <SeloP tom="neutro">Não conectada</SeloP>}</td>
                  <td data-rotulo="Último acesso">{u.ultimo_acesso ? (
                    <span className="k-pilha k-pilha--1"><button type="button" className="k-link ad-link-botao" onClick={() => setJanela({ tipo: "acessos", u })}>
                      {diaHora(u.ultimo_acesso.data)}{u.ultimo_acesso.origem && <Sub>{u.ultimo_acesso.origem}</Sub>}</button></span>
                  ) : <Traco />}</td>
                  <td className="k-tabela__acao"><span className="k-tabela__acoes"><MaisAcoes soIcone rotulo={`Ações de ${u.nome}`} itens={itens(u)} /></span></td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}
      {lista && <RodapeTabela esquerda={`${ativos.length} ${ativos.length === 1 ? "conta ativa" : "contas ativas"} · ${inativos} ${inativos === 1 ? "inativa" : "inativas"}`}
        direita={contas.dados ? <>Contas Microsoft conectadas: <strong>{ativos.filter(u => conta.get(u.id)?.conectada && !conta.get(u.id)?.recusada_em).length} de {ativos.length}</strong></> : undefined} />}
      {janela?.tipo === "novo" && <JanelaNovo aoFechar={() => setJanela(null)}
        aoCriar={nome => feito(`Usuário ${nome} criado.`, "A pessoa entra com a senha inicial e conecta a conta Microsoft em Minha conta.")} />}
      {janela?.tipo === "acessos" && <JanelaAcessos u={janela.u} aoFechar={() => setJanela(null)} />}
      {janela && janela.tipo !== "novo" && janela.tipo !== "acessos" && <JanelaConta j={janela} aoFechar={() => setJanela(null)} aoFeito={feito} />}
    </section>
  );
}
