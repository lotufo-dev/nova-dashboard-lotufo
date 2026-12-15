import type { DicaDoAviso } from "./Moldura";
import type { AbaAdmin, Busca } from "./rota";

// Fora de Admin.tsx (#1008): o App le' a dica ao recusar a Administracao, e importar o Admin so' por ela traria a tela
// inteira para o pacote de entrada, que agora a carrega sob demanda.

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
