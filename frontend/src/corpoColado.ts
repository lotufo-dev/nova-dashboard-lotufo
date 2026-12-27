import { useRef, useState, type ClipboardEvent, type DragEvent, type RefObject } from "react";
import { limparHtml } from "./htmlEmail";

// O que se cola e se solta no corpo do e-mail, nos dois editores (EmailEnvio, no kit, e EditorCorpo): passa pela lista fechada do
// servidor ali mesmo, e o que a pessoa ve no editor e' o que o orgao recebe. A imagem nao vai no corpo, e a tela diz.

export const SEM_IMAGEM = "Imagem não vai no corpo do e-mail. Para mandar, anexe o arquivo.";

type Dados = Pick<DataTransfer, "getData"> & Partial<Pick<DataTransfer, "files">>;

/** `aoMudar`: o corpo mudou (o `insertHTML` nem sempre avisa pelo `input`). */
export function useCorpoColado(editor: RefObject<HTMLElement | null>, aoMudar: () => void) {
  const [imagemFora, setImagemFora] = useState(false);
  function inserir(dados: Dados) {
    const html = dados.getData("text/html"), texto = dados.getData("text/plain");
    const vai = html ? limparHtml(html) : "";
    if (vai) document.execCommand("insertHTML", false, vai);
    else if (texto) document.execCommand("insertText", false, texto);
    // o Excel manda junto uma foto da tabela: com texto, so' a imagem que esta' no meio dele conta
    setImagemFora(/<(img|v:imagedata)\b/i.test(html) || (!html && !texto && [...(dados.files ?? [])].some(f => f.type.startsWith("image/"))));
    aoMudar();
  }
  function colar(e: ClipboardEvent<HTMLElement>) {
    if (!e.clipboardData || typeof document.execCommand !== "function") return;
    e.preventDefault();
    inserir(e.clipboardData);
  }
  // arrastar um trecho de dentro do proprio corpo (mover) fica com o navegador
  const deDentro = useRef(false);
  function soltar(e: DragEvent<HTMLElement>) {
    // a marca se le' e se zera aqui (o drop vem antes do dragend): movendo uma linha inteira, o navegador apaga o
    // no' de origem e o dragend nao chega, e a marca ligada deixaria todo soltar de fora entrar sem limpeza
    const interno = deDentro.current;
    deDentro.current = false;
    if (interno || !e.dataTransfer || typeof document.execCommand !== "function") return;
    e.preventDefault();
    const d = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
    let ponto: Range | null = null;
    if (typeof document.caretRangeFromPoint === "function") ponto = document.caretRangeFromPoint(e.clientX, e.clientY);
    else if (typeof d.caretPositionFromPoint === "function") {
      const p = d.caretPositionFromPoint(e.clientX, e.clientY);
      if (p) { ponto = document.createRange(); ponto.setStart(p.offsetNode, p.offset); }
    }
    const s = document.getSelection();
    if (ponto && s && editor.current?.contains(ponto.startContainer)) { s.removeAllRanges(); s.addRange(ponto); }
    else editor.current?.focus();
    inserir(e.dataTransfer);
  }
  return {
    imagemFora, esquecerImagem: () => setImagemFora(false),
    noEditor: { onPaste: colar, onDrop: soltar, onDragStart: () => { deDentro.current = true; }, onDragEnd: () => { deDentro.current = false; } },
  };
}
