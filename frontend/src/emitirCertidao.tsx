import { useCallback } from "react";
import { cnpjBR, copiarTexto } from "./documentosDados";
import { IconeKit } from "./iconesKit";
import { useMensagem } from "./mensagemFlutuante";

// Emitir (decisao do dono na tela Documentos, 03/12/2026): o botao abre o site do emissor numa aba nova e, no mesmo
// clique, copia o CNPJ da empresa, para a pessoa so' colar. A mensagem flutuante confirma ("CNPJ copiado · <empresa> ·
// <CNPJ>. Cole no site do emissor."); se a copia falhar, diz o numero para digitar, num alerta que so' sai no X (a
// pessoa esta' na aba do emissor e volta para ler o numero). Obra, Inicio e Envio da nota usam a mesma peca.

/** Copia o CNPJ e mostra a mensagem do Emitir. Devolve se copiou. */
export function useCopiarAoEmitir() {
  const mostrar = useMensagem();
  return useCallback(async (empresa: string, cnpj: string) => {
    const numero = cnpjBR(cnpj.replace(/\D/g, ""));
    const ok = await copiarTexto(numero);
    mostrar(ok
      ? { titulo: "CNPJ copiado", texto: `${empresa} · ${numero}. Cole no site do emissor.`, icone: "feito" }
      : { titulo: "Não foi possível copiar o CNPJ", texto: `${empresa} · ${numero}. Digite o número no site do emissor.`, tom: "alerta", permanente: true });
    return ok;
  }, [mostrar]);
}

/** O botao Emitir: link para o site do emissor (aba nova) que copia o CNPJ no mesmo clique. `cheio` quando a linha e'
 *  da fila "A renovar agora"; senao, texto em marca. */
export function BotaoEmitir({ link, empresa, cnpj, certidao, cheio, className, rotulo = "Emitir" }: {
  link: string; empresa: string; cnpj: string; certidao: string; cheio?: boolean; className?: string; rotulo?: string;
}) {
  const copiar = useCopiarAoEmitir();
  return (
    <a className={`k-botao ${cheio ? "k-botao--cheio" : "k-botao--texto-marca"} k-botao--pequeno${className ? ` ${className}` : ""}`}
      href={link} target="_blank" rel="noopener noreferrer"
      aria-label={`Emitir ${certidao} de ${empresa} (abre o site do emissor e copia o CNPJ)`}
      onClick={() => { void copiar(empresa, cnpj); }}>
      <IconeKit nome="externo" className="k-icone--16" />{rotulo}
    </a>
  );
}
