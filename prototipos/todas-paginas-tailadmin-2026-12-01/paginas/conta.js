/* os tres campos da senha, com o olho dentro e o erro embaixo */
const OLHO = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M1.667 10S4.583 4.167 10 4.167 18.333 10 18.333 10 15.417 15.833 10 15.833 1.667 10 1.667 10z"/><circle cx="10" cy="10" r="2.5"/></svg>';
const CAMPOS = [
  ["atual", "Senha atual", "current-password", "", "a senha atual"],
  ["nova", "Senha nova", "new-password", "Mínimo de 10 caracteres", "a senha nova"],
  ["confirmar", "Confirmar a senha nova", "new-password", "", "a confirmação"],
];
document.getElementById("conta-campos").innerHTML = CAMPOS.map(([id, rot, auto, ph, olho]) =>
  '<div class="ct-campo"><label for="conta-senha-' + id + '">' + rot + "</label>" +
  '<div class="ct-campo__caixa"><input id="conta-senha-' + id + '" type="password" autocomplete="' + auto + '"' + (ph ? ' placeholder="' + ph + '"' : "") +
  ' aria-describedby="conta-senha-' + id + '-erro">' +
  '<button class="ct-olho" type="button" aria-pressed="false" aria-label="Mostrar ' + olho + '">' + OLHO + "</button></div>" +
  '<p class="ct-erro" id="conta-senha-' + id + '-erro"></p></div>').join("");
document.getElementById("conta-campos").addEventListener("click", ev => {
  const b = ev.target.closest(".ct-olho"); if (!b) return;
  const input = b.previousElementSibling, ver = input.type === "password";
  input.type = ver ? "text" : "password"; b.setAttribute("aria-pressed", String(ver));
});
document.getElementById("conta-form-senha").addEventListener("submit", ev => {
  ev.preventDefault();
  const nova = document.getElementById("conta-senha-nova");
  const erro = document.getElementById("conta-senha-nova-erro");
  const n = [...nova.value].length;
  erro.textContent = n === 0 ? "Digite a senha nova." : n < 10 ? "A senha nova precisa de pelo menos 10 caracteres (tem " + n + ")." : "";
  nova.toggleAttribute("aria-invalid", !!erro.textContent);
});

/* ultimos acessos: lidos so' quando a pessoa abre */
const ACESSOS = [
  ["01/12/2026 08:02", "10.0.0.24", "Chrome no Windows", true],
  ["30/11/2026 17:45", "10.0.0.24", "Chrome no Windows", true],
  ["30/11/2026 17:44", "10.0.0.24", "Chrome no Windows", false],
  ["28/11/2026 09:10", "100.64.0.12", "Safari no macOS", true],
];
document.getElementById("conta-acessos-linhas").innerHTML = ACESSOS.map(([d, o, n, ok]) =>
  '<tr><td class="num">' + d + '</td><td class="num">' + o + "</td><td>" + n + "</td><td>" + (ok ? "Entrou" : '<span class="selo alerta">Recusada</span>') + "</td></tr>").join("");
const abre = document.getElementById("conta-abre-acessos"), acessos = document.getElementById("conta-acessos");
abre.addEventListener("click", () => { acessos.hidden = !acessos.hidden; abre.setAttribute("aria-expanded", String(!acessos.hidden)); });
