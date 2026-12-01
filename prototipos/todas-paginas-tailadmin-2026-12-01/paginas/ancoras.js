/* os PDFs do pacote, na ordem em que serao juntados (dado de exemplo) */
let arquivos = ["01-boletim-12a-medicao.pdf", "02-memoria-de-calculo.pdf", "03-planilha-de-medicao.pdf", "04-diario-de-obra-outubro.pdf"];
const lista = document.getElementById("ancoras-arquivos-lista");
const PDF = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M11.667 2.5H5.833c-.46 0-.833.373-.833.833v13.334c0 .46.373.833.833.833h8.334c.46 0 .833-.373.833-.833V5.833L11.667 2.5zM11.667 2.5v3.333H15"/></svg>';
function desenharArquivos() {
  lista.innerHTML = arquivos.map((a, i) =>
    '<li><span class="anc-arquivos__ordem">' + (i + 1) + "</span>" + PDF + '<span class="anc-arquivos__nome">' + esc(a) + "</span>" +
    '<button class="btn btn--contorno btn--peq" type="button" data-tirar="' + i + '">Tirar<span class="so-leitor"> ' + esc(a) + "</span></button></li>").join("");
  lista.hidden = arquivos.length === 0;
}
lista.addEventListener("click", ev => {
  const b = ev.target.closest("[data-tirar]"); if (!b) return;
  arquivos = arquivos.filter((_, i) => i !== +b.dataset.tirar); desenharArquivos();
});
const soltar = document.getElementById("ancoras-soltar");
soltar.addEventListener("dragover", ev => { ev.preventDefault(); soltar.classList.add("sobre"); });
soltar.addEventListener("dragleave", () => soltar.classList.remove("sobre"));
soltar.addEventListener("drop", ev => { ev.preventDefault(); soltar.classList.remove("sobre"); });
desenharArquivos();

/* as paginas do pacote: a leitura automatica com as marcacoes da pessoa por cima */
const MOTIVO = { nome: "Nome impresso", diario: "Diário de Obra (rodapé)", rodape: "Rodapé (marcada por você)" };
const PAGINAS = [
  [1, "nome", "Fiscal, Supervisor, Executora"], [2, null], [3, null], [4, "nome", "Fiscal, Executora"],
  [5, "nome", "Fiscal, Supervisor, Executora"], [6, "nome", "Fiscal, Supervisor, Executora"], [7, null],
  [8, "rodape", "Fiscal, Supervisor, Executora"], [9, "diario", "Fiscal, Supervisor, Executora"],
  [10, "diario", "Fiscal, Supervisor, Executora"], [11, "diario", "Fiscal, Supervisor, Executora"], [12, "nome", "Fiscal, Superior"],
];
const com = PAGINAS.filter(p => p[1]).length;
document.getElementById("ancoras-selos").innerHTML =
  '<span class="selo bom">' + com + " com âncora</span>" + '<span class="selo neutro">' + (PAGINAS.length - com) + " sem âncora</span>";
document.getElementById("ancoras-paginas").innerHTML = PAGINAS.map(([n, m, quem]) =>
  "<tr" + (m ? "" : ' class="sem"') + '><td class="num">' + n + "</td><td>" + (m ? MOTIVO[m] : "—") + "</td><td>" + (m ? quem : "—") + "</td>" +
  '<td><input class="anc-caixa" type="checkbox"' + (m ? " checked" : "") + ' aria-label="' +
  (m ? "Manter a âncora da página " : "Pôr âncoras no rodapé da página ") + n + '"></td></tr>').join("");
