/* Historico de um processo do SIGA: todas as movimentacoes gravadas, a mais recente primeiro, com filtro por tipo e
   busca. A linha destacada e' a entrada no setor atual. Dado ficticio; pessoa vira papel. */
const TIPOS = [["transferencia", "Transferências"], ["recebimento", "Recebimentos"], ["juntada", "Juntadas"], ["marcacao", "Marcações"], ["outras", "Outras"]];
const MOVS = [
  ["24/11/2026 10:12", "recebimento", "Recebimento", "", "GEMED · Fiscal do contrato", "GEMED · Fiscal do contrato", true],
  ["21/11/2026 16:30", "transferencia", "Transferência", "", "PROTOCOLO · Protocolista", "GEMED · Fiscal do contrato"],
  ["19/11/2026 09:02", "marcacao", "Marcação", "Prioridade", "PROTOCOLO · Protocolista", ""],
  ["18/11/2026 14:45", "juntada", "Juntada de documento", "Ofício 245/2026", "PROTOCOLO · Protocolista", ""],
  ["17/11/2026 11:20", "recebimento", "Recebimento", "", "PROTOCOLO · Protocolista", "PROTOCOLO · Protocolista"],
  ["17/11/2026 08:55", "transferencia", "Transferência", "", "SUOB · Superintendente", "PROTOCOLO · Protocolista"],
  ["14/11/2026 15:10", "recebimento", "Recebimento", "", "SUOB · Assessor técnico", "SUOB · Assessor técnico"],
  ["14/11/2026 09:30", "transferencia", "Transferência", "", "PROTOCOLO · Protocolista", "SUOB · Assessor técnico"],
  ["14/11/2026 09:28", "outras", "Autuação", "Processo aberto", "PROTOCOLO · Protocolista", ""],
];
const traco = '<span class="traco">—</span>';
const semAcento = s => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
let tipo = null, texto = "";
const abas = document.getElementById("siga-processo-abas");
function desenharAbas() {
  const itens = [[null, "Todas", MOVS.length], ...TIPOS.map(([id, r]) => [id, r, MOVS.filter(m => m[1] === id).length])];
  abas.innerHTML = itens.map(([id, r, k]) => '<label class="opcao"><input type="radio" name="siga-processo-tipo" value="' + (id ?? "") + '"' + (tipo === id ? " checked" : "") + ">" +
    '<span class="sgp-opcao">' + r + '</span><span class="sgp-opcao__n">' + k + "</span></label>").join("");
  const atual = itens.find(x => x[0] === tipo);
  document.getElementById("siga-processo-tipo-rot").textContent = tipo === null ? "Todas as movimentações" : atual[1];
  document.getElementById("siga-processo-tipo-n").textContent = atual[2];
}
function desenhar() {
  const q = semAcento(texto.trim());
  const ls = MOVS.filter(m => (tipo === null || m[1] === tipo) && (!q || semAcento(m.slice(2, 6).join(" ")).includes(q)));
  document.getElementById("siga-processo-linhas").innerHTML = ls.length ? ls.map(([data, , evento, doc, de, para, atual]) =>
    "<tr" + (atual ? ' class="sgp-atual" aria-current="true"' : "") + '><td class="sgp-data">' + data + "</td>" +
    '<td class="forte">' + esc(evento) + (doc ? '<span class="sgp-doc">' + esc(doc) + "</span>" : "") + "</td>" +
    "<td>" + (de ? esc(de) : traco) + "</td><td>" + (para ? esc(para) : traco) + "</td></tr>").join("")
    : '<tr><td colspan="4" class="sgp-vazio">Nenhuma movimentação encontrada.</td></tr>';
  document.getElementById("siga-processo-rodape").textContent = "Mostrando " + ls.length + " de " + ls.length;
}
abas.addEventListener("change", ev => { tipo = ev.target.value || null; desenharAbas(); desenhar(); });
const abreTipo = document.getElementById("siga-processo-abre-tipo"), painelTipo = document.getElementById("siga-processo-tipos");
function tipos(aberto) { painelTipo.hidden = !aberto; abreTipo.setAttribute("aria-expanded", String(aberto)); }
abreTipo.addEventListener("click", () => tipos(painelTipo.hidden));
document.addEventListener("mousedown", ev => { if (!painelTipo.hidden && !ev.target.closest("#pg-siga-processo .filtro")) tipos(false); });
document.getElementById("siga-processo-busca").addEventListener("input", ev => { texto = ev.target.value; desenhar(); });
document.getElementById("siga-processo-abrir").addEventListener("click", ev => ev.preventDefault());
const ler = document.getElementById("siga-processo-ler");
ler.addEventListener("click", () => { ler.disabled = true; ler.textContent = "Na fila"; });

/* "Mais acoes" */
const abre = document.getElementById("siga-processo-abre-acoes"), lista = document.getElementById("siga-processo-lista-acoes");
function acoes(aberto) { lista.hidden = !aberto; abre.setAttribute("aria-expanded", String(aberto)); }
abre.addEventListener("click", () => acoes(lista.hidden));
document.addEventListener("mousedown", ev => { if (!lista.hidden && !ev.target.closest("#pg-siga-processo .menu-acoes")) acoes(false); });
document.addEventListener("keydown", ev => {
  if (ev.key !== "Escape") return;
  if (!lista.hidden) { acoes(false); abre.focus(); }
  if (!painelTipo.hidden) { tipos(false); abreTipo.focus(); }
});
desenharAbas(); desenhar();
