// Issue #1016: o corpo da resposta por e-mail com as quebras de linha de quem escreveu. O servidor manda o texto ja'
// limpo (sem imagem da assinatura, endereco repetido e e-mail citado); a linha em branco separa paragrafos, cada um
// num .k-texto (como pede .k-mensagem__corpo), e a quebra simples vira <br> dentro do paragrafo.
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
