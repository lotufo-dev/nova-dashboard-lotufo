/* Pagina da obra (082/2025 · Rodovia MT-388), dado ficticio. As abas sao as de hoje, na ordem de hoje. */
const traco = '<span class="traco">—</span>';
const ICO_BAIXAR = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3.333v9.167M6.25 8.75L10 12.5l3.75-3.75M3.333 13.333v2.5c0 .46.373.834.834.834h11.666c.46 0 .834-.373.834-.834v-2.5"/></svg>';
const tabela = (cab, linhas, pe = "") => '<div class="mini"><table><thead><tr>' + cab.map(([t, c]) => '<th scope="col"' + (c ? ' class="' + c + '"' : "") + ">" + t + "</th>").join("") +
  "</tr></thead><tbody>" + linhas.join("") + "</tbody>" + pe + "</table></div>";

/* ------------------------------------------------------------ Medicoes */
const medLinha = ([med, comp, [estado, tom], ped, apr, custo, ultima, sub]) => '<tr><td class="forte"><a href="#medicao">' + med + '</a><span class="apoio">' + comp + "</span></td>" +
  '<td><span class="selo ' + tom + '">' + estado + '</span></td><td class="dir">' + (ped === null ? traco : brl(ped)) + '</td><td class="dir">' + (apr === null ? traco : brl(apr)) +
  '</td><td class="dir">' + (custo === null ? traco : brl(custo)) + "</td><td>" + ultima + (sub ? '<span class="apoio">' + sub + "</span>" : "") + "</td></tr>";
const MED_CAB = ult => [["Medição"], ["Estado"], ["Pedido", "dir"], ["Aprovado", "dir"], ["Custo lançado no RM", "dir"], [ult]];
const corpoMedicoes = `
  <div class="bloco">
    <div class="bloco__cab"><h3>Em andamento</h3></div>
    ${tabela(MED_CAB("Próximo passo"), [
      ["12ª medição", "10/2026", ["Enviada", "info"], 1284650.40, null, 1102300.18, "Análise do órgão"],
      ["4ª medição de reajuste", "10/2026", ["Pendente", "alerta"], null, null, null, "Planilha e carta"],
    ].map(medLinha))}
  </div>
  <div class="bloco">
    <div class="bloco__cab"><h3>Anteriores</h3>
      <button class="btn btn--contorno btn--peq" type="button">${ICO_BAIXAR}Exportar CSV</button></div>
    ${tabela(MED_CAB("Notas e recebimento"), [
      ["11ª medição", "09/2026", ["Faturada", "info"], 1567210.00, 1567210.00, 1311402.50, "NF 4.812 · em aberto"],
      ["10ª medição", "08/2026", ["Recebida", "bom"], 1402330.10, 1402330.10, 1209880.00, "NF 4.770", "recebida em 28/10/2026"],
      ["3ª medição de reajuste", "08/2026", ["Recebida", "bom"], 412800.00, 409300.12, null, "NF 4.771", "recebida em 28/10/2026"],
      ["9ª medição", "07/2026", ["Recebida", "bom"], 1188420.55, 1150002.00, 1023110.40, "NF 4.722", "recebida em 22/09/2026"],
      ["8ª medição", "06/2026", ["Recebida", "bom"], 1640200.00, 1640200.00, 1388905.10, "NF 4.690", "recebida em 19/08/2026"],
      ["7ª medição", "05/2026", ["Recebida", "bom"], 1320118.30, 1320118.30, 1110230.00, "NF 4.655", "recebida em 21/07/2026"],
    ].map(medLinha))}
    <div class="botoes"><button class="btn btn--contorno btn--peq" type="button">Ver todas as 14</button></div>
  </div>`;

/* ------------------------------------------------------------ Prazos */
const oficio = (titulo, selo, tom, apoio) => '<li><div class="oficio__cab"><p class="oficio__t">' + titulo + '</p><span class="selo ' + tom + '">' + selo + "</span></div>" +
  (apoio ? '<p class="oficio__apoio">' + apoio + "</p>" : "") + "</li>";
const corpoPrazos = `
  <div class="bloco">
    <div class="bloco__cab"><h3>Situação do prazo</h3><a class="link" href="#obra" data-ir-aba="contrato">Abrir os instrumentos</a></div>
    <dl class="fatos">
      <div><dt>Execução até</dt><dd>31/03/2027</dd></div>
      <div><dt>Vigência até</dt><dd>30/06/2027</dd></div>
      <div><dt>Folga entre execução e vigência</dt><dd>91 dias</dd></div>
      <div><dt>Endosso do seguro-garantia</dt><dd>3º TA<span class="selo bom">endosso registrado</span></dd></div>
      <div><dt>Pedido de prorrogação</dt><dd><a href="#obra">Ofício 231/2026</a><span class="selo alerta">sem instrumento há 41 dias</span></dd></div>
    </dl>
  </div>
  <div class="bloco">
    <div class="bloco__cab"><h3>Pedidos e cartas</h3><button class="btn btn--cheio btn--peq" type="button">Pedir prorrogação</button></div>
    <details class="historico"><summary>Histórico do contrato</summary>
      <p>Contrato assinado em 20/02/2025, ordem de serviço em 01/04/2025, prazo de execução de 540 dias.</p>
      <p>1º TA de 18/04/2025: prorrogação de 90 dias. 2º TA de 30/06/2025: acréscimo de valor. 3º TA de 14/08/2026: prorrogação de 120 dias.</p></details>
    <ul class="oficios">
      ${oficio("Pedido de prorrogação · 231/2026", "sem instrumento há 41 dias", "alerta", "enviado em 21/10/2026")}
      ${oficio("Pedido de prorrogação · 142/2026", "atendido pelo 3º TA", "bom", "enviado em 02/06/2026")}
      ${oficio('Pedido de valor 140/2026 de 10/08/2026, <span class="num">R$ 2.140.000,00</span>', "sem resposta", "alerta", "")}
      ${oficio("Pedido de prorrogação · 031/2025", "atendido pelo 1º TA", "bom", "enviado em 04/03/2025")}
    </ul>
  </div>`;

/* ------------------------------------------------------------ Reajuste */
const REAJ = [
  ["01/2026", 380000.00, 412800.00, 409300.12, 409300.12, 409300.12, "28/10/2026", ["Recebida", "bom"]],
  ["02/2026", 372000.00, 398220.40, 398220.40, 398220.40, 398220.40, "22/09/2026", ["Recebida", "bom"]],
  ["03/2026", 365500.00, 401900.00, 401900.00, null, 401900.00, null, ["Faturada", "info"]],
  ["04/2026", 358000.00, 386100.80, 386100.80, null, null, null, ["Aprovada", "info"]],
  ["05/2026", 350000.00, 382500.10, null, null, null, null, ["Pedida", "alerta"]],
];
const v = x => (x === null ? traco : brl(x));
const corpoReajuste = `
  <div class="bloco">
    <div class="bloco__cab"><h3>Data-base 01/2025 · INCC <span class="selo alerta">Apostilamento pendente</span></h3>
      <button class="btn btn--contorno btn--peq" type="button">Registrar resposta do órgão</button></div>
    <p class="linha-ciclo">Ciclo de 2026 · aniversário em 01/01/2026 · pleito 188/2026 enviado em 20/01/2026</p>
    ${tabela([["Competência"], ["Previsto", "dir"], ["Pedido", "dir"], ["Aprovado", "dir"], ["Previsto no apostilamento", "dir"], ["Nota", "dir"], ["Recebido"], ["Situação"]],
      REAJ.map(([c, prev, ped, apr, apo, nota, rec, [sit, tom]]) => '<tr><td class="forte">' + c + '</td><td class="dir">' + v(prev) + '</td><td class="dir">' + v(ped) +
        '</td><td class="dir">' + v(apr) + '</td><td class="dir">' + v(apo) + '</td><td class="dir">' + v(nota) + "</td><td>" + (rec ?? traco) + '</td><td><span class="selo ' + tom + '">' + sit + "</span></td></tr>"),
      '<tfoot><tr><th scope="row">Total</th><td class="dir">' + brl(1825500) + '</td><td class="dir">' + brl(1981521.30) + '</td><td class="dir">' + brl(1595521.32) +
      '</td><td class="dir">' + brl(807520.52) + '</td><td class="dir">' + brl(1209420.52) + "</td><td></td><td></td></tr></tfoot>")}
  </div>
  <div class="bloco">
    <div class="bloco__cab"><h3>Linha do tempo do ciclo</h3></div>
    <ol class="ciclo">
      <li><time>20/01/2026</time><span>Pleito 188/2026 enviado</span></li>
      <li><time>14/08/2026</time><span>Aditivo de prazo 3º TA assinado</span></li>
      <li><time>02/09/2026</time><span>Reemissão do cronograma 201/2026 enviada</span></li>
    </ol>
  </div>
  <details class="bloco anteriores"><summary>Ciclos anteriores</summary><p class="linha-ciclo">Ciclo de 2025 · apostilado pelo 1º apostilamento, de 12/09/2025</p></details>`;

/* ------------------------------------------------------------ Documentos */
const corpoDocumentos = `
  <div class="bloco">
    <div class="bloco__cab"><h3>Medição</h3><span class="selo bom">Pronto para protocolar</span></div>
  </div>
  <div class="bloco">
    <div class="bloco__cab"><h3>Reajuste</h3><span class="selo ruim">Falta documento para protocolar</span></div>
    <ul class="faltas" aria-label="O que falta: Reajuste">
      <li><span>Certidão negativa estadual</span><a href="#certidoes">Consórcio Rota MT-388</a></li>
      <li><span>Regularidade mensal de 10/2026</span><a href="#regularidade">Lotufo Engenharia</a></li>
    </ul>
  </div>`;

/* ------------------------------------------------------------ Contrato */
const CADASTRO = [["Instrumento", "082/2025"], ["Órgão", "SINFRA"], ["Objeto", "Restauração e aumento de capacidade da Rodovia MT-388, trecho Entr. MT-010 a Entr. MT-240"],
  ["Município", "Rosário Oeste"], ["Lei", "14.133/2021"], ["Processo", "SINFRA-PRO-2024/18872"], ["Centro de custo (RM)", "2.05.082"], ["Início da execução", "01/04/2025"],
  ["Início da vigência", "01/03/2025"], ["Datas-base", "01/2025 (INCC)"], ["Fiscais", "Fiscal do contrato, Portaria 18/2025"]];
const corpoContrato = `
  <div class="bloco">
    <div class="bloco__cab"><h3>Cadastro</h3></div>
    <dl class="pares">${CADASTRO.map(([k, x]) => "<div><dt>" + k + "</dt><dd>" + x + "</dd></div>").join("")}</dl>
  </div>
  <div class="bloco" id="obra-instrumentos">
    <div class="bloco__cab"><h3>Instrumentos</h3></div>
    ${tabela([["Data"], ["Instrumento"], ["Efeito"], ["Δ valor", "dir"], ["Situação"]], [
      ["14/08/2026", "3º TA", "Execução até 31/03/2027 · vigência até 30/06/2027", null, ["Assinado", "bom"]],
      ["12/09/2025", "1º apostilamento", "Reajuste do ciclo de 2025", 1276103.10, ["Assinado", "bom"]],
      ["30/06/2025", "2º TA", "Acréscimo de valor", 1420000.00, ["Assinado", "bom"]],
      ["18/04/2025", "1º TA", "Execução até 30/11/2026", null, ["Assinado", "bom"]],
    ].map(([d, i, e, dv, [s, t]]) => '<tr><td class="num">' + d + '</td><td class="forte">' + i + "</td><td>" + e + '</td><td class="dir">' + (dv === null ? traco : "+ " + brl(dv)) +
      '</td><td><span class="selo ' + t + '">' + s + "</span></td></tr>"))}
  </div>
  <div class="bloco">
    <div class="bloco__cab"><h3>Cronograma</h3></div>
    ${tabela([["Versão"], ["Data"], ["Documento"], ["Competências", "dir"], ["Total previsto", "dir"]], [
      ["3 <span class=\"selo bom\">vigente</span>", "14/08/2026", "Cronograma do 3º TA", 24, 48320115.40],
      ["2", "30/06/2025", "Cronograma do 2º TA", 20, 46900000.00],
      ["1", "20/02/2025", "Cronograma do contrato", 18, 45480000.00],
    ].map(([ver, d, doc, n, t]) => '<tr><td class="forte">' + ver + '</td><td class="num">' + d + "</td><td>" + doc + '</td><td class="dir">' + n + '</td><td class="dir">' + brl(t) + "</td></tr>"))}
  </div>`;

/* ------------------------------------------------------------ as abas */
const ABAS = [["medicoes", "Medições", corpoMedicoes], ["prazos", "Prazos", corpoPrazos], ["reajuste", "Reajuste", corpoReajuste],
  ["documentos", "Documentos", corpoDocumentos], ["contrato", "Contrato", corpoContrato]];
const abas = document.getElementById("obra-abas"), corpos = document.getElementById("obra-corpos");
abas.innerHTML = ABAS.map(([id, rot]) => '<button type="button" role="tab" id="obra-aba-' + id + '" aria-controls="obra-corpo-' + id + '" aria-selected="false" tabindex="-1">' + rot + "</button>").join("");
corpos.innerHTML = ABAS.map(([id, , html]) => '<div class="passo__corpo" role="tabpanel" id="obra-corpo-' + id + '" aria-labelledby="obra-aba-' + id + '" hidden>' + html + "</div>").join("");
const ids = ABAS.map(a => a[0]);
function abrir(id, foco) {
  ids.forEach(i => {
    const b = document.getElementById("obra-aba-" + i);
    b.setAttribute("aria-selected", String(i === id)); b.tabIndex = i === id ? 0 : -1;
    document.getElementById("obra-corpo-" + i).hidden = i !== id;
  });
  if (foco) document.getElementById("obra-aba-" + id).focus();
}
abas.addEventListener("click", ev => { const b = ev.target.closest("button"); if (b) abrir(b.id.replace("obra-aba-", "")); });
abas.addEventListener("keydown", ev => {
  const i = ids.indexOf(document.activeElement.id.replace("obra-aba-", ""));
  if (ev.key === "ArrowRight") abrir(ids[(i + 1) % ids.length], true);
  if (ev.key === "ArrowLeft") abrir(ids[(i + ids.length - 1) % ids.length], true);
});
corpos.addEventListener("click", ev => { const a = ev.target.closest("[data-ir-aba]"); if (a) { ev.preventDefault(); abrir(a.dataset.irAba, true); } });
abrir("medicoes");
/* a captura abre uma aba pelo endereco: #obra?aba=prazos */
AO_ABRIR["obra"] = () => { const m = /aba=(\w+)/.exec(location.hash); abrir(m ? m[1] : "medicoes"); };

/* "Mais acoes" */
const abreAcoes = document.getElementById("obra-abre-acoes"), listaAcoes = document.getElementById("obra-lista-acoes");
function acoes(aberto) { listaAcoes.hidden = !aberto; abreAcoes.setAttribute("aria-expanded", String(aberto)); }
abreAcoes.addEventListener("click", () => acoes(listaAcoes.hidden));
document.addEventListener("mousedown", ev => { if (!listaAcoes.hidden && !ev.target.closest("#pg-obra .menu-acoes")) acoes(false); });
document.addEventListener("keydown", ev => { if (ev.key === "Escape" && !listaAcoes.hidden) { acoes(false); abreAcoes.focus(); } });
