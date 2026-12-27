import { Component, type ReactNode } from "react";
import SemServidor from "./SemServidor";
import { TelaSemConexao, versaoNoAr } from "./sobDemanda";

type Props = { chave: string; children: ReactNode; versao?: typeof versaoNoAr; recarregar?: () => void };
type Estado = { erro: unknown; falhou: boolean; chave: string };

/** Em volta da area da pagina (App.tsx): a tela que nao chegou por falta de conexao nao derruba a moldura. Outro erro segue para o
 *  ErrorBoundary da raiz. `chave`: o endereco; ao ir para outra tela, a falha sai. Fica por fora do <Suspense>: por dentro, a espera da tela
 *  nao grava o endereco novo, e a falha se apagaria sozinha. */
export default class LimiteDaTela extends Component<Props, Estado> {
  state: Estado = { erro: null, falhou: false, chave: this.props.chave };
  static getDerivedStateFromError(erro: unknown): Partial<Estado> { return { erro, falhou: true }; }
  static getDerivedStateFromProps(p: Props, s: Estado): Partial<Estado> | null {
    return p.chave !== s.chave ? { erro: null, falhou: false, chave: p.chave } : null;
  }
  /** O navegador guarda a falha do arquivo: so' a pagina recarregada o pede de novo, no endereco da tela que a pessoa abriu. */
  tentar = async () => {
    const { versao = versaoNoAr, recarregar = () => window.location.reload() } = this.props;
    // `falhou`: enquanto o servidor nao respondia, a pessoa pode ter ido para outra tela
    if (await versao() !== null && this.state.falhou) recarregar();
  };
  render() {
    if (!this.state.falhou) return this.props.children;
    if (!(this.state.erro instanceof TelaSemConexao)) throw this.state.erro;
    return <div className="k-cartao"><SemServidor titulo="Não foi possível abrir a tela" motivo={this.state.erro.message} tentar={this.tentar} /></div>;
  }
}
