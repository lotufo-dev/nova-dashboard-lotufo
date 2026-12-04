import { Selo } from "./pecasKit";
import { fmtDataHora } from "./tempo";

// #418: um acesso e' um login certo ou uma tentativa recusada. `data` e' o instante UTC (a tela mostra Cuiaba); origem,
// local e navegador vem nulos nos eventos gravados antes do registro de acesso. Administracao › Usuarios le `origem`
// (o endereco completo); Minha conta le `local` (decisao 7 do dono, 03/12/2026: "escritorio" ou "fora", pela faixa da
// rede do escritorio configurada no servidor), e o servidor nem manda a origem para ela.
export type Acesso = {
  data: string; sucesso: boolean; navegador: string | null;
  origem?: string | null; local?: "escritorio" | "fora" | null;
};

const LOCAL: Record<string, string> = { escritorio: "Escritório", fora: "Fora do escritório" };

/** As entradas recusadas, para o aviso acima da tabela de Minha conta. */
export function recusadas(acessos: readonly Acesso[]): Acesso[] {
  return acessos.filter(a => !a.sucesso);
}

/** A tabela dos ultimos acessos de Minha conta (prototipo aprovado): Data e hora, Local, Navegador e Resultado
 *  ("Aceita", ou o selo "Recusada", a excecao). Rola dentro do proprio cartao no celular. */
export function TabelaAcessos({ acessos }: { acessos: readonly Acesso[] }) {
  return (
    <div className="k-cartao k-cartao--sem-recuo">
      <div className="k-cartao__rolagem" tabIndex={0} role="region" aria-label="Os 10 últimos acessos">
        <table className="k-tabela k-tabela--compacta conta-tabela">
          <caption className="k-so-leitor">Os 10 últimos acessos com a sua conta, do mais recente ao mais antigo</caption>
          <thead className="k-tabela__cabeca">
            <tr><th scope="col">Data e hora (Cuiabá)</th><th scope="col">Local</th><th scope="col">Navegador</th><th scope="col">Resultado</th></tr>
          </thead>
          <tbody>
            {acessos.map((a, i) => (
              <tr key={`${a.data}-${i}`} className="k-tabela__linha">
                <td><span className="k-num">{fmtDataHora(a.data)}</span></td>
                <td>{a.local === "escritorio" ? <span className="k-texto-fraco">{LOCAL.escritorio}</span>
                  : a.local ? LOCAL[a.local] ?? a.local : <span className="k-vazio-valor">—</span>}</td>
                <td>{a.navegador ?? <span className="k-vazio-valor">—</span>}</td>
                <td>{a.sucesso ? "Aceita" : <Selo tom="alerta" pequeno>Recusada</Selo>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
