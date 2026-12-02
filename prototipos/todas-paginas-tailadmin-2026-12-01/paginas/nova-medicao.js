/* Nova medicao: o primeiro passo da medicao que ainda nao existe, a "Nova planilha/carta". Os campos e a area de
   soltar arquivo sao os de Add Product da referencia; o saldo ao lado, o "Order summary" de Create Invoice. Registrada,
   a pagina da medicao abre (#medicao). Valores fictícios. */
const PASSOS = ["Planilha e carta", "Análise do órgão", "Espelhos", "Notas", "Envio da nota"];
const SALDO = 9137695.82;
const SOBE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4 M7 9l5-5 5 5 M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3"/></svg>';
const ARQUIVO = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H6v18h12V7z M14 3v4h4 M9 13h6 M9 17h6"/></svg>';

const campo = (id, rot, html, cls) => '<div class="nmd-campo' + (cls ? " " + cls : "") + '"><label for="nova-medicao-' + id + '">' + rot + "</label>" + html + "</div>";
const entrada = (id, valor, extra) => '<input id="nova-medicao-' + id + '" name="' + id + '" autocomplete="off" value="' + valor + '"' + (extra || "") + ">";
const soltar = (id, rot, aceita, arquivo) => '<div class="nmd-campo"><span class="nmd-rotulo" id="nova-medicao-' + id + '-rotulo">' + rot + "</span>" +
  '<label class="nmd-soltar' + (arquivo ? " nmd-soltar--com" : "") + '" for="nova-medicao-' + id + '">' +
  (arquivo
    ? '<span class="nmd-soltar__arquivo"><span class="nmd-soltar__tipo">' + ARQUIVO + '</span><span><span class="nmd-soltar__nome">' + arquivo[0] + '</span><span class="nmd-soltar__tam">' + arquivo[1] + '</span></span></span><span class="btn btn--contorno btn--peq">Trocar</span>'
    : '<span class="nmd-soltar__icone">' + SOBE + '</span><span class="nmd-soltar__texto"><strong>Escolher arquivo</strong> ou arrastar aqui</span><span class="nmd-soltar__formato">' + aceita + "</span>") +
  '<input id="nova-medicao-' + id + '" type="file" class="so-leitor" aria-labelledby="nova-medicao-' + id + '-rotulo"></label><p class="nmd-erro" id="nova-medicao-' + id + '-erro" hidden></p></div>';

const formulario = `
  <form class="nmd-form" id="nova-medicao-form" aria-label="Nova planilha/carta" novalidate>
    <div class="bloco">
      <div class="bloco__cab"><h3>Medição</h3></div>
      <div class="nmd-linha nmd-linha--3">
        ${campo("tipo", "Tipo", '<span class="nmd-select"><select id="nova-medicao-tipo" name="tipo"><option>Execução</option><option>Projeto</option></select></span>')}
        ${campo("numero", "Nº da medição", entrada("numero", "13", ' inputmode="numeric" class="nmd-num"'))}
        <div class="nmd-campo"><span class="nmd-rotulo">&nbsp;</span><button type="button" class="nmd-link">Outro número no órgão</button></div>
      </div>
      <div class="nmd-linha nmd-linha--3">
        ${campo("competencia", "Competência", entrada("competencia", "2026-11", ' type="month"'))}
        ${campo("inicio", "Período: de", entrada("inicio", "2026-11-06", ' type="date"'))}
        ${campo("fim", "até", entrada("fim", "2026-11-30", ' type="date"'))}
      </div>
      <div class="nmd-linha nmd-linha--3">
        ${campo("valor", "Valor pedido", '<span class="nmd-moeda"><span aria-hidden="true">R$</span>' + entrada("valor", "1.284.650,40", ' inputmode="numeric" class="nmd-num"') + "</span>")}
      </div>
    </div>
    <div class="bloco">
      <div class="bloco__cab"><h3>Reajuste da mesma competência</h3></div>
      <div class="nmd-linha nmd-linha--3">
        ${campo("reajuste", "Reajuste", '<span class="nmd-moeda"><span aria-hidden="true">R$</span>' + entrada("reajuste", "", ' inputmode="numeric" class="nmd-num" placeholder="0,00"') + "</span>")}
        <div class="nmd-campo"><span class="nmd-rotulo">Data-base</span><p class="nmd-fixo">jan/2025, do contrato</p></div>
      </div>
    </div>
    <div class="bloco">
      <div class="bloco__cab"><h3>Arquivos</h3></div>
      <div class="nmd-linha nmd-linha--2">
        ${soltar("oficio", "Ofício assinado (PDF)", "PDF", ["Oficio 268-2026 MT-388.pdf", "312 KB"])}
        ${soltar("planilha", "Planilha (.xlsx ou PDF)", ".xlsx ou PDF", null)}
      </div>
    </div>
<p class="nmd-dica">O período começa no dia seguinte ao fim da 12ª medição (05/11/2026).</p>
    <div class="nmd-pe"><button class="btn btn--cheio" type="submit">Registrar e abrir a medição</button></div>
  </form>`;

const abas = document.getElementById("nova-medicao-abas"), corpos = document.getElementById("nova-medicao-corpos");
if (abas) abas.innerHTML = PASSOS.map((p, i) => '<button type="button" role="tab" id="nova-medicao-aba-' + i + '" class="' + (i ? "espera" : "atual") + '" aria-controls="nova-medicao-corpo-' + i +
  '" aria-selected="false" tabindex="-1">' + p + '<span class="so-leitor">' + (i ? ", ainda não liberado" : ", passo atual") + "</span></button>").join("");
corpos.innerHTML = formulario;
function abrir(i, foco) {
  (abas ? abas.querySelectorAll("button") : []).forEach((b, j) => { b.setAttribute("aria-selected", String(j === i)); b.tabIndex = j === i ? 0 : -1; });
  
  if (foco) document.getElementById("nova-medicao-aba-" + i).focus();
}
abas && abas.addEventListener("click", ev => { const b = ev.target.closest("button"); if (b) abrir(+b.id.split("-").pop()); });
abas && abas.addEventListener("keydown", ev => {
  const i = [...abas.children].indexOf(document.activeElement);
  if (ev.key === "ArrowRight") abrir((i + 1) % PASSOS.length, true);
  if (ev.key === "ArrowLeft") abrir((i + PASSOS.length - 1) % PASSOS.length, true);
});
abrir(0);

/* o valor entra pela direita, como em caixa registradora; o saldo depois do pedido acompanha */
const valor = document.getElementById("nova-medicao-valor"), depois = document.getElementById("nova-medicao-depois");
function digitos(input) {
  const d = input.value.replace(/\D/g, "").replace(/^0+/, "").slice(0, 13);
  input.value = d ? (Number(d) / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2 }) : "";
  return d ? Number(d) / 100 : 0;
}
valor.addEventListener("input", () => {
  const resto = SALDO - digitos(valor);
  depois.textContent = brl(resto);
  depois.classList.toggle("nmd-negativo", resto < 0);
});
document.getElementById("nova-medicao-reajuste").addEventListener("input", ev => digitos(ev.target));
document.getElementById("nova-medicao-form").addEventListener("submit", ev => {
  ev.preventDefault();
  const erro = document.getElementById("nova-medicao-planilha-erro"), campo = document.getElementById("nova-medicao-planilha");
  erro.textContent = "Anexe a planilha."; erro.hidden = false;
  campo.setAttribute("aria-invalid", "true"); campo.setAttribute("aria-describedby", erro.id); campo.focus();
});
