/* ------------------------------------------------ abas: a aba vai no endereco (#admin?aba=usuarios); Saude e' a padrao */
const ABAS = [["saude", "Saúde"], ["reconciliacao", "Reconciliação"], ["usuarios", "Usuários"], ["auditoria", "Auditoria"], ["pendencias", "Pendências de cadastro"]];
const abas = document.getElementById("admin-abas");
abas.innerHTML = ABAS.map(([id, rot]) => '<button type="button" role="tab" id="admin-a-' + id + '" aria-controls="admin-p-' + id + '" aria-selected="false" tabindex="-1" data-aba="' + id + '">' + rot + "</button>").join("");
const abaDoEndereco = () => { const m = location.hash.match(/[?&]aba=([a-z]+)/); return m && ABAS.some(a => a[0] === m[1]) ? m[1] : "saude"; };
function mostrar(id, foco) {
  ABAS.forEach(([a]) => {
    const b = document.getElementById("admin-a-" + a), sel = a === id;
    b.setAttribute("aria-selected", String(sel)); b.tabIndex = sel ? 0 : -1;
    document.getElementById("admin-p-" + a).hidden = !sel;
  });
  if (foco) document.getElementById("admin-a-" + id).focus();
}
const irPara = id => { location.hash = id === "saude" ? "admin" : "admin?aba=" + id; };
abas.addEventListener("click", ev => { const b = ev.target.closest("[data-aba]"); if (b) irPara(b.dataset.aba); });
abas.addEventListener("keydown", ev => {
  const i = ABAS.findIndex(a => a[0] === abaDoEndereco());
  if (ev.key === "ArrowRight") { irPara(ABAS[(i + 1) % ABAS.length][0]); }
  if (ev.key === "ArrowLeft") { irPara(ABAS[(i + ABAS.length - 1) % ABAS.length][0]); }
});
AO_ABRIR["admin"] = () => mostrar(abaDoEndereco(), document.activeElement?.closest?.("#admin-abas"));

/* ------------------------------------------------------------------ tabela de cartao (API Keys) */
// cols: [rotulo, classe]; linhas: listas de celulas em HTML; a classe "num" alinha o algarismo
function tabela(legenda, cols, linhas, extra) {
  return '<table class="adm-tabela' + (extra ? " " + extra : "") + '"><caption class="so-leitor">' + legenda + "</caption><thead><tr>" +
    cols.map(([t, c]) => '<th scope="col"' + (c ? ' class="' + c + '"' : "") + ">" + t + "</th>").join("") + "</tr></thead><tbody>" +
    linhas.map(l => "<tr>" + l.map((v, i) => "<td" + (cols[i][1] ? ' class="' + cols[i][1] + '"' : "") + ">" + v + "</td>").join("") + "</tr>").join("") +
    "</tbody></table>";
}
const obra = (n, nome) => '<a class="adm-obra" href="#obra"><span class="n">' + n + "</span> · " + nome + "</a>";
const med = t => '<a class="adm-link" href="#medicao">' + t + "</a>";
const selo = (cls, t) => '<span class="selo ' + cls + '">' + t + "</span>";

/* ------------------------------------------------------------------------------------------ Saude */
const SITS = [
  ["Último backup", "01/12/2026 10:00", "bom", "Em dia", ""],
  ["Última cópia externa dos arquivos", "01/12/2026 03:00", "bom", "Em dia", ""],
  ["Sincronização com o RM", "01/12/2026 09:30", "bom", "Em dia", ""],
  ["Monitor do SIGA", "01/12/2026 09:45", "bom", "Em dia", "38 processos"],
  ["Radar de licitações", "01/12/2026 06:00", "alerta", "Com problema", "2 fontes com problema"],
];
document.getElementById("admin-sits").innerHTML = SITS.map(([t, v, c, p, nota]) =>
  '<li class="adm-sit"><h2 class="adm-sit__titulo">' + t + '</h2><p class="adm-sit__valor">' + v + '</p><div class="adm-sit__pe">' + selo(c, p) +
  (nota ? '<span class="adm-sit__nota">' + nota + "</span>" : "") + "</div></li>").join("");

const RODADAS = [
  ["01/12/2026 09:30", "agendada", "2 min 14 s", "OK", 1284, 1102, 37, 2, 14, 18402, 2210],
  ["01/12/2026 06:30", "agendada", "2 min 02 s", "OK", 1281, 1100, 35, 2, 11, 18355, 2198],
  ["01/12/2026 03:30", "agendada", "1 min 58 s", "OK", 1279, 1098, 35, 3, 11, 18330, 2190],
  ["30/11/2026 21:30", "agendada", "0 min 41 s", "falhou", 0, 0, 0, 0, 0, null, null],
  ["30/11/2026 16:12", "manual", "2 min 20 s", "OK", 1276, 1095, 34, 3, 9, 18310, 2187],
];
const n = v => (v === null ? '<span class="traco">—</span>' : v.toLocaleString("pt-BR"));
document.getElementById("admin-rodadas").innerHTML = tabela("Últimas rodadas de sincronização com o RM",
  [["Início", "num"], ["Disparo"], ["Duração", "num"], ["Resultado"], ["NFs", "num"], ["Baixas", "num"], ["Alocadas", "num"], ["Ambíguas", "num"],
    ["Recebidas", "num"], ["Custo por tarefa", "num"], ["Baixa de estoque", "num"]],
  RODADAS.map(([ini, disp, dur, res, ...k]) => [ini, disp, dur,
    res === "OK" ? "OK" : selo("ruim", "Falhou") + '<span class="adm-erro">O RM não respondeu em 30 s.</span>', ...k.map(n)]), "adm-tabela--rodadas");

const CONTAGENS = [[12, "NFs sem medição"], [2, "medições sem NF do RM"], [2, "divergências de valor"], [0, "alocações desfeitas"],
  [2, "notas de medições recebidas sem baixa no RM"], [1, "título baixado no RM por valor menor"]];
document.getElementById("admin-contagens").innerHTML = CONTAGENS.map(([q, r]) =>
  "<li>" + (q ? '<a class="adm-cont" href="#admin?aba=reconciliacao">' : '<div class="adm-cont">') + '<span class="adm-cont__n">' + q + '</span><span class="adm-cont__r">' + r + "</span>" + (q ? "</a>" : "</div>") + "</li>").join("");

/* ---------------------------------------------------------------------------------- Reconciliacao */
const GRUPOS = [
  ["NFs sem medição", 12, [["NF"], ["Coligada", "num"], ["Emissão", "num"], ["Valor", "num"], ["Campo livre 1 (RM)"]], [
    ["4521/1", "1", "27/11/2026", brl(186420.5), "082/2025 MED 12"], ["4519/1", "1", "25/11/2026", brl(94310), "—"], ["4507/1", "2", "18/11/2026", brl(412880.15), "103/2024"]]],
  ["Medições sem NF do RM", 2, [["Obra"], ["Medição"], ["Competência"], ["Situação"], ["Valor", "num"]], [
    [obra("045/2025", "Hospital Regional de Sinop"), med("8ª medição"), "Setembro de 2026", selo("info", "Protocolada"), brl(624118.9)],
    [obra("014/2024", "Ponte sobre o Rio Cuiabá"), med("21ª medição"), "Outubro de 2026", selo("bom", "Recebida"), brl(302450)]]],
  ["Divergências de valor", 2, [["Obra"], ["Medição"], ["Competência"], ["Valor da medição", "num"], ["NFs alocadas", "num"]], [
    [obra("082/2025", "Rodovia MT-388"), med("11ª medição"), "Setembro de 2026", brl(1218400), brl(1218040)],
    [obra("067/2025", "Escola Estadual em Sorriso"), med("5ª medição"), "Outubro de 2026", brl(210330.4), brl(205330.4)]]],
  ["Alocações desfeitas", 0, [], []],
  ["Notas de medições recebidas sem baixa no RM", 2, [["Obra"], ["Medição"], ["Recebida em", "num"], ["NF", "num"], ["No a receber"], ["Em aberto no RM", "num"]], [
    [obra("103/2024", "Terminal BRT Várzea Grande"), med("17ª medição"), "20/11/2026", "4470/1", "sim", brl(518200)],
    [obra("014/2024", "Ponte sobre o Rio Cuiabá"), med("20ª medição"), "14/11/2026", "4452/1", "não: recebimento à mão", brl(289900.75)]]],
  ["Títulos baixados no RM por valor menor", 1, [["Obra"], ["Medição"], ["NF", "num"], ["Baixa em", "num"], ["Valor do título", "num"], ["Valor baixado", "num"], ["Diferença", "num"]], [
    [obra("045/2025", "Hospital Regional de Sinop"), med("7ª medição"), "4398/1", "10/11/2026", brl(598000), brl(596204.6), brl(1795.4)]]],
];
document.getElementById("admin-grupos").innerHTML = GRUPOS.map(([t, q, cols, linhas], i) => q === 0
  ? '<section class="adm-cartao adm-cartao--vazio" aria-labelledby="admin-g-' + i + '"><h2 id="admin-g-' + i + '">' + t + '</h2><p>Nenhuma linha.</p></section>'
  : '<section class="adm-cartao" aria-labelledby="admin-g-' + i + '"><div class="adm-cab"><div class="adm-cab__nome"><h2 id="admin-g-' + i + '">' + t + '</h2><span class="adm-conta">' + q + "</span></div></div>" +
    '<div class="adm-rolagem" tabindex="0" role="region" aria-label="' + t + '">' + tabela(t, cols, linhas) + "</div>" +
    (q > linhas.length ? '<div class="adm-pe"><a class="adm-link" href="#admin?aba=reconciliacao">Ver as ' + q + " linhas</a></div>" : "") + "</section>").join("");

/* --------------------------------------------------------------------------------------- Usuarios */
const ICO = {
  acessos: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 6.667V10l2.083 1.25M17.5 10a7.5 7.5 0 11-15 0 7.5 7.5 0 0115 0z"/></svg>',
  senha: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M12.917 10.833a4.167 4.167 0 10-3.98-2.935L2.5 14.335V17.5h3.167v-1.667h1.666v-1.666H9l1.27-1.27a4.15 4.15 0 002.647.936zM13.75 6.667h.008"/></svg>',
  desativar: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 17.5a7.5 7.5 0 100-15 7.5 7.5 0 000 15zM4.697 4.697l10.606 10.606"/></svg>',
};
const PERFIS = ["Engenharia", "Diretoria", "Administrador"];
const perfil = (nome, p) => '<select class="adm-sel-peq" aria-label="Perfil de ' + nome + '">' + PERFIS.map(x => "<option" + (x === p ? " selected" : "") + ">" + x + "</option>").join("") + "</select>";
const icone = (i, rot, nome) => '<button class="adm-icone" type="button" data-acao="' + i + '" title="' + rot + '" aria-label="' + rot + " de " + nome + '">' + ICO[i] + "</button>";
// [nome, e-mail, perfil, situacao, conta Microsoft, eu]
const USUARIOS = [
  ["Ana Pereira", "ana.pereira@exemplo.com.br", "Administrador", "ativo", "conectada", true],
  ["Bruno Costa", "bruno.costa@exemplo.com.br", "Engenharia", "bloqueado", "conectada"],
  ["Carla Mendes", "carla.mendes@exemplo.com.br", "Engenharia", "ativo", "conectada"],
  ["Diego Rocha", "diego.rocha@exemplo.com.br", "Diretoria", "ativo", "nao"],
  ["Elisa Martins", "elisa.martins@exemplo.com.br", "Engenharia", "inativo", "—"],
];
const usuarios = document.getElementById("admin-usuarios");
usuarios.innerHTML = tabela("Usuários, com o perfil, a situação e a conta Microsoft usada para enviar e-mail",
  [["Nome e e-mail"], ["Perfil"], ["Situação"], ["Conta Microsoft"], ['<span class="so-leitor">Últimos acessos, senha, ativar ou desativar</span>', "adm-c-acoes"]],
  USUARIOS.map(([nome, email, p, sit, ms, eu], i) => [
    '<span class="adm-pessoa">' + nome + '</span><span class="adm-email">' + email + "</span>",
    eu || sit === "inativo" ? p : perfil(nome, p),
    sit === "ativo" ? "Ativo" : sit === "inativo" ? selo("neutro", "Inativo")
      : '<span class="adm-sit-linha">' + selo("alerta", "Bloqueado") + '<span class="num">até 14:30</span><button class="btn btn--contorno btn--peq" type="button">Desbloquear<span class="so-leitor"> ' + nome + "</span></button></span>",
    ms === "conectada" ? selo("bom", "Conectada") : ms === "nao" ? selo("neutro", "Não conectada") : '<span class="traco">—</span>',
    '<div class="adm-acoes" data-linha="' + i + '">' + icone("acessos", "Últimos acessos", nome) +
      (eu ? "" : sit === "inativo" ? '<button class="btn btn--contorno btn--peq" type="button">Reativar<span class="so-leitor"> ' + nome + "</span></button>"
        : icone("senha", "Redefinir senha", nome) + icone("desativar", "Desativar", nome)) + "</div>",
  ]), "adm-tabela--usuarios");

// a linha aberta embaixo da pessoa: os ultimos acessos, a senha nova ou a confirmacao da desativacao
const ACESSOS = [["01/12/2026 08:02", "10.0.0.31", "Chrome no Windows", "Entrou"], ["30/11/2026 22:14", "10.0.0.31", "Chrome no Windows", selo("alerta", "Recusada")],
  ["30/11/2026 17:45", "10.0.0.31", "Chrome no Windows", "Entrou"]];
usuarios.addEventListener("click", ev => {
  const b = ev.target.closest("[data-acao]"); if (!b) return;
  const tr = b.closest("tr"), aberta = tr.nextElementSibling?.classList.contains("adm-aberta") ? tr.nextElementSibling : null;
  const igual = aberta && aberta.dataset.acao === b.dataset.acao;
  if (aberta) aberta.remove();
  usuarios.querySelectorAll("[data-acao][aria-expanded]").forEach(x => x.removeAttribute("aria-expanded"));
  if (igual) return;
  const nome = USUARIOS[+b.closest("[data-linha]").dataset.linha][0];
  const corpo = b.dataset.acao === "acessos"
    ? tabela("Últimos acessos de " + nome, [["Data e hora", "num"], ["Origem", "num"], ["Navegador"], ["Resultado"]], ACESSOS, "adm-tabela--dentro")
    : b.dataset.acao === "senha"
      ? '<form class="adm-redefinir" onsubmit="return false"><div class="adm-campo"><label for="admin-senha-nova">Senha nova de ' + nome + '</label><input id="admin-senha-nova" type="password" autocomplete="new-password" placeholder="Mínimo de 10 caracteres"></div>' +
        '<button class="btn btn--cheio" type="submit">Confirmar a senha nova</button><button class="btn btn--contorno" type="button" data-acao="senha">Cancelar</button></form>'
      : '<div class="adm-redefinir"><p>Desativar ' + nome + '?</p><button class="btn adm-perigo" type="button">Confirmar a desativação</button><button class="btn btn--contorno" type="button" data-acao="desativar">Cancelar</button></div>';
  tr.insertAdjacentHTML("afterend", '<tr class="adm-aberta" data-acao="' + b.dataset.acao + '"><td colspan="5">' + corpo + "</td></tr>");
  b.setAttribute("aria-expanded", "true");
  tr.nextElementSibling.querySelector("input, .adm-perigo")?.focus();
});

/* -------------------------------------------------------------------------------------- Auditoria */
const EVENTOS = [
  ["01/12/2026 09:32", "sistema", "Sincronização com o RM", "—"],
  ["01/12/2026 09:10", "Carla Mendes", "Nota enviada", med("12ª medição · 082/2025")],
  ["01/12/2026 08:55", "Ana Pereira", "Perfil alterado", '<a class="adm-link" href="#admin?aba=usuarios">Usuário Diego Rocha</a>'],
  ["01/12/2026 08:02", "Ana Pereira", "Entrada no sistema", "—"],
  ["30/11/2026 18:20", "Bruno Costa", "Medição registrada", med("17ª medição · 103/2024")],
  ["30/11/2026 16:05", "Ana Pereira", "Correção de nota", "NF 4398/1. Motivo: nota cancelada no RM. Fonte: espelho de outubro"],
  ["30/11/2026 02:00", "sistema", "Cópia do dono gerada", "—"],
];
document.getElementById("admin-auditoria").innerHTML = tabela("Eventos de auditoria, do mais recente ao mais antigo",
  [["Data e hora", "num"], ["Quem"], ["Ação"], ["Objeto"]], EVENTOS.map(e => e.map((v, i) => (v === "—" && i === 3 ? '<span class="traco">—</span>' : v))));

/* ------------------------------------------------------------------------------------- Pendencias */
document.getElementById("admin-pendencias").innerHTML = tabela("Pendências de cadastro, por obra", [["Obra"], ["O que falta"], ["Desde", "num"]], [
  [obra("045/2025", "Hospital Regional de Sinop"), "Garantia contratual renovada", "15/11/2026"],
  [obra("082/2025", "Rodovia MT-388"), "Termo de apostilamento do reajuste", "Outubro de 2026"],
  [obra("103/2024", "Terminal BRT Várzea Grande"), "Ordem de serviço do 2º aditivo", "03/11/2026"],
]);
document.getElementById("admin-semdata").innerHTML = tabela("Avisos sem data, por obra", [["Obra"], ["Aviso"]], [
  [obra("014/2024", "Ponte sobre o Rio Cuiabá"), "Prazo do aditivo de prazo sem data de fim no cadastro"],
  ['<span class="traco">—</span>', "Certidão estadual sem data de validade"],
]);
