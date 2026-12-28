// O Codex manda o patch inteiro em tool_input.command. Os hooks do projeto recebem um arquivo por vez.
// O comando vem do hooks.json. O texto do patch só fornece caminhos e nunca vai para o shell.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const raiz = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const pedido = JSON.parse(readFileSync(0, "utf8"));
const entrada = pedido.tool_input ?? {};
const arquivos = new Set();
const linhas = (entrada.command ?? "").split(/\r?\n/);
const caminhos = entrada.file_path ? [entrada.file_path] : linhas.flatMap((linha, i) => {
  // Na mudança de nome só o destino precisa ser conferido.
  if (linhas[i + 1]?.startsWith("*** Move to: ")) return [];
  return linha.match(/^\*\*\* (?:Add File|Update File|Move to): (.+)$/)?.slice(1) ?? [];
});
for (const nome of caminhos) {
  const alvo = resolve(pedido.cwd || process.cwd(), nome);
  if (!existsSync(alvo)) continue;
  const caminho = realpathSync(alvo);
  const local = relative(raiz, caminho);
  if (local && local !== ".." && !isAbsolute(local) && !local.startsWith(".." + sep)) arquivos.add(caminho);
}

const [comando, ...args] = process.argv.slice(2);
for (const file_path of arquivos) {
  const resultado = spawnSync(comando, args, {
    cwd: raiz, stdio: ["pipe", "inherit", "inherit"],
    input: JSON.stringify({ cwd: raiz, tool_input: { file_path } }),
  });
  if (resultado.error) console.error(resultado.error.message);
  if (resultado.status !== 0) process.exitCode = 2;
}
