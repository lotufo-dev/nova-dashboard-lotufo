"""Para e Cc da previa de um envio ao orgao a partir do ultimo envio do mesmo contrato e da mesma etapa (issue #993,
P37 da #950): o que a pessoa trocou no e-mail anterior vale para o proximo. Sem envio anterior feito pelo sistema,
fica a sugestao do cadastro (protocolo do orgao, fiscal vigente e os extras do contrato), como antes.

O cadastro que mudou depois do ultimo envio nao se perde (decisao registrada em docs/adr/0002, emenda de 16/12/2026):
- o fiscal trocado (o vigente hoje nao e' o vigente na data do ultimo envio) sai do Para e do Cc, e o novo entra no Para;
  o fiscal que nao trocou segue o ultimo envio (a pessoa que o tirou continua sem ele);
- o outro endereco do cadastro (protocolo do orgao, copias, extras do contrato) que nunca esteve num envio desta etapa
  do contrato entra na lista, no lugar que o cadastro da' a ele (a copia nova da obra no Cc, o protocolo novo no Para).
O cadastro nao guarda a data de cada endereco; o endereco que a pessoa tira desde o primeiro envio volta a cada
previa, como antes desta regra. Tirar um endereco de vez e' no cadastro, que e' do dono."""
import datetime
import json

from app import carta, tempo


def _envios(conn, sql: str, args: tuple) -> list[dict]:
    return [dict(r) for r in conn.execute(sql, args)]


def da_planilha(conn, contrato_id: int) -> list[dict]:
    """Os e-mails da etapa "planilha e carta" do contrato que o sistema mandou: a planilha/carta (a 1a versao ou
    a revisao) ou o complemento, de qualquer medicao do contrato. Do mais novo ao mais antigo."""
    return _envios(conn, """
        SELECT e.id, e.para, e.copia, e.enviado_em FROM envios e WHERE e.id IN (
            SELECT x.envio_id FROM medicao_planilha_envios x JOIN medicoes m ON m.id=x.medicao_id
             WHERE m.contrato_id=? AND x.envio_id IS NOT NULL
            UNION ALL
            SELECT x.envio_id FROM medicao_complemento_envios x JOIN medicoes m ON m.id=x.medicao_id
             WHERE m.contrato_id=? AND x.envio_id IS NOT NULL)
        ORDER BY e.id DESC""", (contrato_id, contrato_id))


def do_protocolo(conn, contrato_id: int, etapa: str) -> list[dict]:
    """Os e-mails do protocolo desta etapa do contrato (a nota, o protocolo unico, a medicao assinada da SINFRA)
    que o sistema mandou. Do mais novo ao mais antigo."""
    return _envios(conn, """
        SELECT e.id, e.para, e.copia, e.enviado_em FROM envios e
          JOIN protocolos p ON p.envio_id=e.id
         WHERE p.contrato_id=? AND p.etapa=?
         ORDER BY e.id DESC""", (contrato_id, etapa))


def _email_do_fiscal(conn, contrato_id: int, dia: datetime.date) -> str | None:
    f = carta.fiscal_vigente(conn, contrato_id, dia.isoformat())
    return (f["email"] or "").strip().lower() or None if f else None


def _lista(texto: str | None) -> list[str]:
    return [str(x) for x in json.loads(texto or "[]")]


def com_o_ultimo(conn, sugestao: tuple[list[str], list[str]], envios: list[dict], contrato_id: int,
                 hoje: datetime.date) -> tuple[list[str], list[str]]:
    """O Para e o Cc do ultimo dos `envios` (do mais novo ao mais antigo), com o que o cadastro tem de novo (ver o
    topo). Sem envio, a `sugestao` do cadastro."""
    if not envios:
        return sugestao
    ultimo = envios[0]
    para, copia = _lista(ultimo["para"]), _lista(ultimo["copia"])
    dia = tempo.para_local(datetime.datetime.fromisoformat(ultimo["enviado_em"])).date()
    antes, agora = _email_do_fiscal(conn, contrato_id, dia), _email_do_fiscal(conn, contrato_id, hoje)
    trocou = antes != agora
    if trocou and antes:        # o fiscal trocou depois do ultimo envio: o antigo nao recebe mais
        para = [x for x in para if x.lower() != antes]
        copia = [x for x in copia if x.lower() != antes]
    vistos = {x.lower() for e in envios for x in _lista(e["para"]) + _lista(e["copia"])}
    ja = {x.lower() for x in para + copia}

    def novo(x: str) -> bool:
        k = x.lower()
        if k in ja:
            return False
        return trocou if k == agora else k not in vistos

    for lista, sugeridos in ((para, sugestao[0]), (copia, sugestao[1])):
        for x in sugeridos:
            if novo(x):
                lista.append(x)
                ja.add(x.lower())
    return para, copia
