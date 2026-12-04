import Espelho, { type PropsEspelho, type Referencia } from "./Espelho";

// O passo 3 da pagina da medicao (Espelhos), no kit (prototipo aprovado em 03/12/2026, final-kit/passos.js pEspelhos): o
// corpo que a pagina poe dentro do painel do passo aberto, no lugar das duas partes antigas ("espelho" e "faturamento").
// Formulario, conferencia, a pre-nota com os .docx, "Registrar envio externo" e "Enviar ao faturamento" lado a lado e,
// no passo feito, o "Feito em …". A diretoria so' le: sem formulario e sem botoes (`podeEditar` falso).

export type { Referencia };

export type PropsPassoEspelhos = Omit<PropsEspelho, "parte">;

export function PassoEspelhos(props: PropsPassoEspelhos) {
  return (
    <div className="k-pilha k-pilha--6" id="espelho">
      <Espelho {...props} />
    </div>
  );
}

export default PassoEspelhos;
