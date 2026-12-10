'use strict';

const { Op, literal } = require('sequelize');
const MovVeiculo = require('./orm/MovVeiculo');
const { sequelizeGestao, sequelizeDw, schemaGestao } = require('../config/sequelize');
const regras = require('./portariaPlacas');

const JANELA_ESTADO_DIAS = 30;     // movimentos olhados para saber quem está no pátio
const JANELA_TURNO_HORAS = 12;     // "últimos movimentos do turno"
const LIMITE_ULTIMOS = 40;

const dialeto = () => sequelizeGestao.getDialect();
const gen = () => sequelizeGestao.getQueryInterface().queryGenerator;
const q = (nome) => gen().quoteIdentifier(nome);
const tabela = () => (schemaGestao ? `${q(schemaGestao)}.${q('MOV_VEICULO')}` : q('MOV_VEICULO'));

// Hora do servidor de banco (relógio de parede, campos UTC).
async function agoraDoBanco(transaction) {
  const [linha] = await sequelizeGestao.query('SELECT GETDATE() AS agora', { type: 'SELECT', transaction });
  return regras.parseRelogio(linha.agora || linha.AGORA);
}

const desdeDias = (agora, dias) => new Date(agora.getTime() - dias * 86400000);
// ISO com "T": independe do DATEFORMAT da sessão do SQL Server.
const formatarParaSql = (dt) => regras.formatarRelogio(dt).replace(' ', 'T');
// O driver do SQL Server manda Date com "+00:00", que o tipo datetime recusa: no SQL Server vai literal ISO
// (só dígitos, vindo de formatarRelogio); no PostgreSQL vai o Date já ajustado ao fuso.
const valorData = (dt) => (dialeto() === 'postgres' ? regras.dataParaGravacao(dt, 'postgres') : literal(`CAST('${formatarParaSql(dt)}' AS datetime)`));

function paraJson(m, agora) {
  const dt = regras.parseRelogio(m.DT_EVENTO);
  return {
    id: m.ID,
    placa: m.PLACA,
    sentido: m.SENTIDO,
    local: m.LOCAL,
    tipo: m.TIPO,
    nome: m.NOME || null,
    documento: m.DOCUMENTO || null,
    obs: m.OBS || null,
    usuario: m.USUARIO || null,
    dt_evento: regras.formatarRelogio(dt),
    cancelado: Number(m.CANCELADO) === 1 || m.CANCELADO === true,
    cancelado_por: m.CANCELADO_POR || null,
    cancelado_em: m.CANCELADO_EM ? regras.formatarRelogio(m.CANCELADO_EM) : null,
    cancelado_motivo: m.CANCELADO_MOTIVO || null,
    permanencia: agora && m.SENTIDO === 'ENTROU' ? regras.formatarPermanencia(agora.getTime() - dt.getTime()) : null,
  };
}

async function movimentosDaPlaca(placa, agora, transaction) {
  return MovVeiculo.findAll({
    transaction,
    where: { PLACA: placa, CANCELADO: 0, DT_EVENTO: { [Op.gte]: valorData(desdeDias(agora, JANELA_ESTADO_DIAS)) } },
    order: [['DT_EVENTO', 'ASC'], ['ID', 'ASC']],
    raw: true,
  });
}

// Motorista/veículo conhecidos (só conforto): última carga da placa em dw.V_CARGAS. Falha = sem sugestão.
async function placasConhecidas(placas) {
  const lista = [...new Set((placas || []).filter(Boolean))];
  const mapa = {};
  if (!lista.length) return mapa;
  try {
    const linhas = await sequelizeDw.query(
      `SELECT placa, motorista FROM (
         SELECT UPPER(REPLACE(PLACA, '-', '')) AS placa, MOTORISTA AS motorista,
                ROW_NUMBER() OVER (PARTITION BY UPPER(REPLACE(PLACA, '-', '')) ORDER BY DT_ENTREG DESC) AS rn
         FROM dbo.V_CARGAS WHERE UPPER(REPLACE(PLACA, '-', '')) IN (:placas) AND MOTORISTA IS NOT NULL AND MOTORISTA <> ''
       ) x WHERE rn = 1`,
      { replacements: { placas: lista }, type: 'SELECT' }
    );
    for (const l of linhas) mapa[l.placa || l.PLACA] = { motorista: String(l.motorista || l.MOTORISTA).trim() };
  } catch (e) {
    console.error('movVeiculoModel.placasConhecidas:', e && e.message ? e.message : e);
  }
  return mapa;
}

async function consultarPlaca(valorPlaca, local) {
  const v = regras.validarPlaca(valorPlaca);
  const agora = await agoraDoBanco();
  if (!v.ok) return { valido: false, placa: v.placa, erro: v.erro, agora: regras.formatarRelogio(agora) };
  const movs = await movimentosDaPlaca(v.placa, agora);
  const est = regras.estadoDaPlaca(movs, local);
  const conhecidas = await placasConhecidas([v.placa]);
  const dtDesde = est.desde ? regras.parseRelogio(est.desde) : null;
  return {
    valido: true,
    placa: v.placa,
    formato: v.formato,
    agora: regras.formatarRelogio(agora),
    sugestao: est.sentidoSugerido,
    no_patio: est.noPatio,
    desde: dtDesde ? regras.formatarRelogio(dtDesde) : null,
    permanencia: dtDesde ? regras.formatarPermanencia(agora.getTime() - dtDesde.getTime()) : null,
    em_outro_local: est.emOutroLocal.map((o) => ({ local: o.local, desde: regras.formatarRelogio(o.desde) })),
    conhecida: conhecidas[v.placa] || null,
  };
}

// Trava por placa até o fim da transação: dois registros simultâneos da mesma placa passam um de cada vez,
// então a checagem de duplicidade (SELECT) e o INSERT ficam atômicos.
async function travarPlaca(placa, transaction) {
  if (dialeto() === 'postgres') {
    await sequelizeGestao.query('SELECT pg_advisory_xact_lock(hashtext(:recurso))', { replacements: { recurso: `MOV_VEICULO:${placa}` }, type: 'SELECT', transaction });
    return;
  }
  const [r] = await sequelizeGestao.query(
    "DECLARE @rc int; EXEC @rc = sp_getapplock @Resource = :recurso, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 10000; SELECT @rc AS rc",
    { replacements: { recurso: `MOV_VEICULO:${placa}` }, type: 'SELECT', transaction }
  );
  if (Number(r.rc) < 0) throw new Error(`Não foi possível travar a placa ${placa} (sp_getapplock rc=${r.rc}).`);
}

async function registrar(corpo, { usuario, ip } = {}) {
  const placa = regras.normalizarPlaca(corpo && corpo.placa);
  return sequelizeGestao.transaction(async (transaction) => {
    if (placa) await travarPlaca(placa, transaction);
    const agora = await agoraDoBanco(transaction); // depois da trava: o "agora" nunca fica antes de um registro concorrente
    const r = regras.validarRegistro(corpo, { agora });
    if (!r.ok) return { ok: false, status: 400, erro: r.erro };
    const d = r.dados;
    const movs = await movimentosDaPlaca(d.placa, agora, transaction);
    const est = regras.estadoDaPlaca(movs, d.local);

    // Retroativo não pode ficar antes do último movimento válido da placa (evita permanência negativa).
    if (d.dtEvento && est.ultimo && regras.parseRelogio(est.ultimo.dt_evento).getTime() > d.dtEvento.getTime()) {
      return { ok: false, status: 400, erro: 'O horário retroativo fica antes do último movimento desta placa.' };
    }
    // Toque duplo / reenvio: mesmo sentido, placa e local nos últimos segundos.
    const recente = movs.find((m) => m.LOCAL === d.local && m.SENTIDO === d.sentido
      && agora.getTime() - regras.parseRelogio(m.DT_EVENTO).getTime() < regras.JANELA_DUPLICIDADE_SEG * 1000
      && agora.getTime() >= regras.parseRelogio(m.DT_EVENTO).getTime());
    if (recente && !d.dtEvento) {
      return { ok: false, status: 409, erro: `${d.placa} já foi registrada como ${d.sentido} agora há pouco.`, id: recente.ID };
    }

    const valores = {
      PLACA: d.placa,
      SENTIDO: d.sentido,
      TIPO: d.tipo,
      LOCAL: d.local,
      NOME: d.nome,
      DOCUMENTO: d.documento,
      OBS: d.obs,
      USUARIO: usuario ? String(usuario).slice(0, 250) : null,
      IP: ip ? String(ip).slice(0, 45) : null,
    };
    if (d.dtEvento) valores.DT_EVENTO = valorData(d.dtEvento); // sem horário = DEFAULT do banco (hora do servidor de banco)
    const criado = await MovVeiculo.create(valores, { transaction });
    const linha = await MovVeiculo.findByPk(criado.ID, { raw: true, transaction });
    return {
      ok: true,
      status: 201,
      movimento: paraJson(linha, agora),
      aviso: (d.sentido === 'ENTROU' && est.noPatio) ? 'A placa já constava no pátio (sem SAIU anterior).'
        : (d.sentido === 'SAIU' && !est.noPatio) ? 'A placa não constava no pátio (sem ENTROU anterior).' : null,
    };
  });
}

async function cancelar(id, { usuario, motivo } = {}) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return { ok: false, status: 400, erro: 'Lançamento inválido.' };
  const agora = await agoraDoBanco();
  // UPDATE condicional: só um dos cancelamentos simultâneos afeta a linha.
  const [afetadas] = await MovVeiculo.update({
    CANCELADO: 1,
    CANCELADO_POR: String(usuario || 'desconhecido').slice(0, 250),
    CANCELADO_MOTIVO: String(motivo || '').replace(/\s+/g, ' ').trim().slice(0, 200) || null,
    CANCELADO_EM: valorData(agora),
  }, { where: { ID: n, CANCELADO: 0 } });
  if (!afetadas) {
    const existe = await MovVeiculo.findByPk(n, { attributes: ['ID'], raw: true });
    return existe ? { ok: false, status: 409, erro: 'Lançamento já cancelado.' } : { ok: false, status: 404, erro: 'Lançamento não encontrado.' };
  }
  const linha = await MovVeiculo.findByPk(n, { raw: true });
  return { ok: true, status: 200, movimento: paraJson(linha, agora) };
}

// No pátio = último movimento válido da placa, por local, é ENTROU.
async function noPatio() {
  const agora = await agoraDoBanco();
  const linhas = await sequelizeGestao.query(
    `SELECT x.* FROM (
       SELECT m.*, ROW_NUMBER() OVER (PARTITION BY m.${q('PLACA')}, m.${q('LOCAL')} ORDER BY m.${q('DT_EVENTO')} DESC, m.${q('ID')} DESC) AS rn
       FROM ${tabela()} m
       WHERE m.${q('CANCELADO')} = 0 AND m.${q('DT_EVENTO')} >= :desde
     ) x WHERE x.rn = 1 AND x.${q('SENTIDO')} = 'ENTROU'
     ORDER BY x.${q('DT_EVENTO')} ASC`,
    { replacements: { desde: formatarParaSql(desdeDias(agora, JANELA_ESTADO_DIAS)) }, type: 'SELECT' }
  );
  const conhecidas = await placasConhecidas(linhas.map((l) => l.PLACA));
  const porLocal = {};
  for (const l of regras.LOCAIS) porLocal[l] = [];
  for (const l of linhas) {
    const item = paraJson(l, agora);
    item.conhecida = conhecidas[item.placa] || null;
    (porLocal[item.local] = porLocal[item.local] || []).push(item);
  }
  return { agora: regras.formatarRelogio(agora), locais: porLocal };
}

async function ultimos(local) {
  const agora = await agoraDoBanco();
  const where = { DT_EVENTO: { [Op.gte]: valorData(new Date(agora.getTime() - JANELA_TURNO_HORAS * 3600000)) } };
  if (regras.LOCAIS.includes(local)) where.LOCAL = local;
  const linhas = await MovVeiculo.findAll({ where, order: [['DT_EVENTO', 'DESC'], ['ID', 'DESC']], limit: LIMITE_ULTIMOS, raw: true });
  return { agora: regras.formatarRelogio(agora), movimentos: linhas.map((l) => paraJson(l, agora)) };
}

module.exports = {
  agoraDoBanco,
  consultarPlaca,
  registrar,
  cancelar,
  noPatio,
  ultimos,
  placasConhecidas,
  JANELA_TURNO_HORAS,
};
