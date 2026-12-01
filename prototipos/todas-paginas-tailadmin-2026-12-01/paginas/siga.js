/* SIGA: onde esta' cada processo e qual esta' parado ha' mais tempo. Do mais parado ao menos, por categoria. Dado
   ficticio; o "Com quem" vira papel. Hoje = 01/12/2026. */
const CATEGORIAS = [["medicoes", "Medições"], ["aditivos", "Aditivos"], ["indenizatorios", "Indenizatórios"], ["outros", "Outros"]];
/* tom do "Dias sem movimentacao": bom = andou hoje, info = menos de 5 dias uteis, alerta = 5 a 9, ruim = 10 ou mais,
   "" = sobrestado (texto comum) */
const P = (cat, obra, oque, contr, sub, setor, quem, noSetor, sem, tom, ultima, tipo, extra = {}) => ({ cat, obra, oque, contr, sub, setor, quem, noSetor, sem, tom, ultima, tipo, ...extra });
const PROCESSOS = [
  P("medicoes", "082/2025 · Rodovia MT-388", "11ª medição", "SINFRA", "Superintendência de Obras", "Gerência de Medições", "Fiscal do contrato", "16 dias úteis", "14 dias úteis", "ruim", "07/11 10:12", "Recebimento", { prot: "06/11/2026" }),
  P("medicoes", "114/2024 · Ponte sobre o Rio Cuiabá", "8ª medição", "DNIT", "Superintendência MT", "Fiscalização", "Engenheiro fiscal", "11 dias úteis", "11 dias úteis", "ruim", "13/11 15:40", "Transferência", { prot: "10/11/2026", naoLido: "às 07:45: a página não abriu" }),
  P("medicoes", "082/2025 · Rodovia MT-388", "12ª medição", "SINFRA", "Superintendência de Obras", "Gerência de Medições", "Fiscal do contrato", "6 dias úteis", "6 dias úteis", "alerta", "24/11 10:12", "Recebimento", { prot: "14/11/2026" }),
  P("medicoes", "047/2025 · Hospital Regional de Sinop", "5ª medição", "SES", "", "Coordenadoria Financeira", "Analista financeiro", "3 dias úteis", "3 dias úteis", "info", "26/11 09:05", "Juntada", { prot: "18/11/2026", entrada: true }),
  P("medicoes", "031/2026 · Terminal BRT Várzea Grande", "2ª medição", "SINFRA", "Superintendência de Mobilidade", "Protocolo Geral", "—", "2 h", "andou hoje", "bom", "01/12 08:31", "Transferência", { prot: "01/12/2026" }),
  P("medicoes", "059/2025 · Escola Estadual de Tangará", "4ª medição", "SEDUC", "", "Gerência de Pagamentos", "Analista de pagamentos", "1 dia útil", "andou hoje", "bom", "01/12 07:58", "Marcação", { prot: "21/11/2026" }),
  P("aditivos", "114/2024 · Ponte sobre o Rio Cuiabá", "Aditivo de prazo", "DNIT", "Superintendência MT", "Procuradoria Federal", "Procurador", "14 dias úteis", "14 dias úteis", "ruim", "11/11 11:20", "Transferência", { volume: "(2º Volume)" }),
  P("aditivos", "082/2025 · Rodovia MT-388", "Aditivo de valor", "SINFRA", "Superintendência de Obras", "Gerência de Contratos", "Gestor de contratos", "7 dias úteis", "7 dias úteis", "alerta", "21/11 14:02", "Recebimento"),
  P("aditivos", "047/2025 · Hospital Regional de Sinop", "Aditivo de prazo", "SES", "", "Gabinete", "—", "1 h", "andou hoje", "bom", "01/12 09:14", "Transferência"),
  P("indenizatorios", "082/2025 · Rodovia MT-388", "Indenizatório de chuvas", "SINFRA", "Superintendência de Obras", "Comissão de Análise", "Presidente da comissão", "23 dias úteis", "23 dias úteis", "ruim", "30/10 16:10", "Juntada"),
  P("indenizatorios", "114/2024 · Ponte sobre o Rio Cuiabá", "Indenizatório de mobilização", "DNIT", "Superintendência MT", "Divisão de Contratos", "—", "4 dias úteis", "Sobrestado", "", "25/11 10:30", "Marcação"),
  P("outros", "", "Recurso da licitação 12/2026", "", "", "Comissão de Licitação", "Pregoeiro", "2 dias úteis", "2 dias úteis", "info", "27/11 17:22", "Recebimento"),
  P("outros", "031/2026 · Terminal BRT Várzea Grande", "Ordem de serviço", "SINFRA", "Superintendência de Mobilidade", "Gabinete", "—", "8 dias úteis", "8 dias úteis", "alerta", "19/11 13:47", "Transferência"),
];
const ENCERRADOS = [
  ["082/2025 · Rodovia MT-388", "10ª medição", "SINFRA", "Arquivo Geral", "Medição recebida", "", "20/10 09:10", "Arquivamento"],
  ["114/2024 · Ponte sobre o Rio Cuiabá", "7ª medição", "DNIT", "Arquivo", "Arquivado", "", "02/10 16:45", "Arquivamento"],
  ["047/2025 · Hospital Regional de Sinop", "Aditivo de valor", "SES", "Gabinete", "Juntado a outro processo", "", "28/09 11:02", "Juntada"],
  ["", "Consulta de preços 03/2026", "", "Protocolo Geral", "Encerrado", "pedido respondido · Faturamento, 12/11/2026", "05/11 10:20", "Recebimento"],
];

const traco = '<span class="traco">—</span>';
const SETA = '<svg class="sg-seta" viewBox="0 0 20 20" aria-hidden="true"><path d="M7.5 4.5L13 10l-5.5 5.5"/></svg>';
const nomeObra = o => { const i = o.indexOf(" · "); return '<span class="obra__n">' + esc(o.slice(0, i)) + "</span> · " + esc(o.slice(i + 3)); };
const n = v => v.toLocaleString("pt-BR");

function processo(p) {
  const nome = p.obra
    ? '<a class="obra" href="#obra">' + nomeObra(p.obra) + "</a>" + (p.cat === "medicoes" ? '<a class="sg-oque" href="#medicao">' + esc(p.oque) + "</a>" : '<span class="sg-oque">' + esc(p.oque) + "</span>")
    : '<span class="obra">' + esc(p.oque) + "</span>";
  return nome + (p.prot ? '<span class="apoio">protocolado em ' + p.prot + "</span>" : "") +
    (p.naoLido ? '<span class="sg-naolido"><span class="selo alerta">Não lido</span><span class="apoio">' + esc(p.naoLido) + "</span></span>" : "");
}
function linha(p) {
  const sem = p.tom ? '<span class="selo ' + p.tom + '">' + p.sem + "</span>" : '<span class="sg-sobrestado">' + p.sem + "</span>";
  return '<tr class="sg-linha" tabindex="0" data-abre="#siga-processo">' +
    '<th scope="row" class="sg-c-proc"' + (p.contr ? "" : ' colspan="2"') + ">" + processo(p) + "</th>" +
    (p.contr ? "<td>" + esc(p.contr) + (p.sub ? '<span class="apoio">' + esc(p.sub) + "</span>" : "") + "</td>" : "") +
    "<td>" + esc(p.setor) + '<span class="apoio">' + [p.quem === "—" ? "" : esc(p.quem), p.entrada ? "caixa de entrada" : "", p.volume || ""].filter(Boolean).join(" · ") + "</span></td>" +
    '<td class="curto">' + p.noSetor + "</td>" +
    "<td>" + sem + "</td>" +
    '<td class="num">' + p.ultima + '<span class="apoio">' + esc(p.tipo) + "</span></td>" +
    '<td class="c-acao">' + SETA + "</td></tr>";
}

let categoria = null;
const abas = document.getElementById("siga-abas");
function desenharAbas() {
  const itens = [[null, "Todos", PROCESSOS.length], ...CATEGORIAS.map(([id, r]) => [id, r, PROCESSOS.filter(p => p.cat === id).length])];
  abas.innerHTML = itens.map(([id, r, k]) => '<button type="button" data-cat="' + (id ?? "") + '" aria-pressed="' + (categoria === id) + '">' + r + '<span class="conta">' + n(k) + "</span></button>").join("");
}
function desenhar() {
  const cats = CATEGORIAS.filter(([id]) => categoria === null || id === categoria);
  document.getElementById("siga-linhas").innerHTML = cats.map(([id, rot]) => {
    const ps = PROCESSOS.filter(p => p.cat === id);
    if (!ps.length) return '<tr><td class="vazio" colspan="7">Nenhum processo em andamento em ' + rot + ".</td></tr>";
    const parados = ps.filter(p => p.tom === "ruim").length;
    return '<tr class="sg-grupo"><th scope="colgroup" colspan="7"><span class="sg-grupo__nome">' + rot + '</span><span class="sg-grupo__n">' + n(ps.length) + (ps.length === 1 ? " processo" : " processos") + "</span>" +
      (parados ? '<span class="selo ruim">' + n(parados) + " sem movimentação há 10+ dias úteis</span>" : "") + "</th></tr>" + ps.map(linha).join("");
  }).join("");
}
document.getElementById("siga-encerrados").innerHTML = ENCERRADOS.map(([obra, oque, contr, setor, sit, motivo, ultima, tipo]) =>
  '<tr class="sg-linha" tabindex="0" data-abre="#siga-processo"><th scope="row" class="sg-c-proc"' + (contr ? "" : ' colspan="2"') + ">" +
  (obra ? '<span class="obra">' + nomeObra(obra) + '</span><span class="sg-oque">' + esc(oque) + "</span>" : '<span class="obra">' + esc(oque) + "</span>") + "</th>" +
  (contr ? "<td>" + contr + "</td>" : "") + "<td>" + esc(setor) + "</td>" +
  "<td>" + esc(sit) + (motivo ? '<span class="apoio">' + esc(motivo) + '</span><button type="button" class="acao sg-reabrir">Reabrir</button>' : "") + "</td>" +
  '<td class="num">' + ultima + '<span class="apoio">' + tipo + '</span></td><td class="c-acao">' + SETA + "</td></tr>").join("");

abas.addEventListener("click", ev => { const b = ev.target.closest("button"); if (!b) return; categoria = b.dataset.cat || null; desenharAbas(); desenhar(); });
/* a linha inteira abre o historico; o link da obra ou da medicao e o "Reabrir" agem sozinhos */
const pg = document.getElementById("pg-siga");
pg.addEventListener("click", ev => {
  const tr = ev.target.closest("tr[data-abre]"); if (!tr || ev.target.closest("a, button")) return;
  location.hash = "siga-processo";
});
pg.addEventListener("keydown", ev => {
  if ((ev.key === "Enter" || ev.key === " ") && ev.target.matches("tr[data-abre]")) { ev.preventDefault(); location.hash = "siga-processo"; }
});
const abreNovo = document.getElementById("siga-abre-novo"), novo = document.getElementById("siga-novo");
function formNovo(aberto) { novo.hidden = !aberto; abreNovo.setAttribute("aria-expanded", String(aberto)); if (aberto) document.getElementById("siga-categoria").focus(); }
abreNovo.addEventListener("click", () => formNovo(novo.hidden));
document.getElementById("siga-cancela").addEventListener("click", () => { formNovo(false); abreNovo.focus(); });
novo.addEventListener("submit", ev => { ev.preventDefault(); formNovo(false); });
const ler = document.getElementById("siga-ler");
ler.addEventListener("click", () => { ler.disabled = true; ler.lastChild.textContent = "Na fila"; });
desenharAbas(); desenhar();
