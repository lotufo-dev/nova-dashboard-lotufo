import { partesDaObra, SEPARADOR_DA_OBRA } from "./listaObras";

/** O nome da obra como a tela o desenha (decisao do dono de 30/11/2026): o numero curto do contrato em cinza e o tipo
 *  e o nome em destaque, "082/2025 · Rodovia MT-388". As duas partes vem do servidor (`app/nome_obra.py`): `obra` e' o
 *  nome inteiro, que serve a texto corrido, busca e ordem; `obra_numero` e' a parte dele que vai em cinza, nula na obra
 *  sem nome de exibicao no cadastro. A tela nao monta o nome nem adivinha o numero pelo texto. */
export default function NomeObra({ obra, numero }: { obra: string; numero?: string | null }) {
  const p = partesDaObra(obra, numero);
  if (p.numero === null) return <>{obra}</>;
  // o espaco depois do ponto fica fora do <span>: dentro dele, o nome acessivel do link sai "082/2025 ·Rodovia"
  return <><span className="nome-obra__numero">{p.numero}{SEPARADOR_DA_OBRA.trimEnd()}</span>{` ${p.nome}`}</>;
}
