// Issue #1016: o corpo da resposta por e-mail com as quebras de linha de quem escreveu. O servidor manda o texto ja'
// limpo (sem imagem da assinatura, endereco repetido e e-mail citado); a linha em branco separa paragrafos, cada um
// num .k-texto (como pede .k-mensagem__corpo), e a quebra simples vira <br> dentro do paragrafo.
import { Selo } from "./pecasKit";
import { paragrafos } from "./respostasOrgao";

export function CorpoResposta({ texto }: { texto: string }) {
  return (
    <div className="k-mensagem__corpo">
      {paragrafos(texto).map((linhas, i) => (
        <p key={i} className="k-texto">
          {linhas.map((l, j) => <span key={j}>{j > 0 && <br />}{l}</span>)}
        </p>
      ))}
    </div>
  );
}

/** O aviso do servidor de e-mail (postmaster): ninguem respondeu, entao nao se classifica; o selo diz o que houve. */
export function AvisoDoServidorDeEmail({ aviso }: { aviso: "nao_entregue" | "aviso" }) {
  return (
    <div className="k-mensagem__pe medicao-selos-quebram">
      <Selo tom="alerta" pequeno>{aviso === "nao_entregue" ? "E-mail não entregue" : "Aviso do servidor de e-mail"}</Selo>
      <span className="k-texto k-texto--pequeno">{aviso === "nao_entregue" ? "Confira o endereço do destinatário." : "Confira a entrega."}</span>
    </div>
  );
}
